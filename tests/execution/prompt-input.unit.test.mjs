import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  attachmentMarkdown,
  extractAttachmentLinks,
} from '../../packages/contracts/dist/chat-attachment.js';
import { preparePromptInput } from '../../packages/execution/dist/prompt-input.js';

test('preparePromptInput gates image resource links on imageResourceLinks capability', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-prompt-input-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const attachmentDir = join(workspace, '.hh-attachments', 'a1');
  await mkdir(attachmentDir, { recursive: true });
  const pngFile = join(attachmentDir, 'shot.png');
  await writeFile(pngFile, Buffer.from('89504e470d0a1a0a', 'hex'));

  const instruction =
    'Check image\n\n' + attachmentMarkdown({ path: pngFile, name: 'shot.png', kind: 'image' });

  const pack = {
    instruction,
    agentDefinition: { workspace },
    historyUserRange: { start: 0, length: instruction.length },
    turnAttachments: extractAttachmentLinks(instruction).attachments,
  };
  const baseInfo = {
    name: 'custom-acp',
    version: '1.0',
    availability: 'ready',
    capabilities: {
      events: true,
      interrupt: true,
      steer: false,
      nativeApprovals: 'run',
      tools: true,
      systemPrompt: true,
      resume: true,
      resourceLinks: true,
      imageInput: false,
      imageResourceLinks: false,
    },
  };

  const rejected = await preparePromptInput(pack, baseInfo);
  assert.deepEqual(rejected, { kind: 'rejected', failureReason: 'image_input_unsupported' });

  const accepted = await preparePromptInput(pack, {
    ...baseInfo,
    capabilities: { ...baseInfo.capabilities, imageResourceLinks: true },
  });
  assert.equal(accepted.kind, 'blocks');
  assert.equal(accepted.blocks[0]?.text, 'Check image');
  assert.equal(accepted.blocks[1]?.type, 'resource_link');
  assert.equal(accepted.blocks[1]?.mimeType, 'image/png');
});

test('only nominated images are read, even when history repeats a deleted link', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-inline-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const directory = join(workspace, '.hh-attachments', 'a1');
  await mkdir(directory, { recursive: true });
  const image = (name) => ({ kind: 'image', name, path: join(directory, name) });
  const current = image('current.png');
  const old = attachmentMarkdown(image('missing.png'));
  const history = old + '\n<system-reminder>\n' + old + '\n</system-reminder>\n';
  const user = 'check\n' + attachmentMarkdown(current);
  const pack = {
    agentDefinition: { workspace },
    instruction: history + user,
    historyUserRange: { start: history.length, length: user.length },
  };
  const info = { capabilities: { imageInput: true } };
  assert.deepEqual(await preparePromptInput(pack, info), { kind: 'plain' });
  await writeFile(current.path, 'pixels');
  const result = await preparePromptInput({ ...pack, turnAttachments: [current, current] }, info);
  assert.equal(result.kind, 'blocks');
  assert.equal(result.blocks.length, 2);
  assert.equal(result.blocks[0].text, history + 'check');
  assert.equal(result.blocks[1].data, Buffer.from('pixels').toString('base64'));
});

test('image count and inline byte limits are applied after deduplication', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-inline-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const directory = join(workspace, '.hh-attachments', 'a1');
  await mkdir(directory, { recursive: true });
  const images = [];
  for (let i = 0; i < 9; i++) {
    const name = i + '.png';
    const path = join(directory, name);
    await writeFile(path, 'a');
    images.push({ name, path, kind: 'image' });
  }
  const prepare = (turnAttachments, capabilities = { imageInput: true }) =>
    preparePromptInput(
      { instruction: 'check', agentDefinition: { workspace }, turnAttachments },
      { capabilities },
    );
  const limit = { kind: 'rejected', failureReason: 'image_input_limit' };
  assert.deepEqual(await prepare(images), limit);
  assert.equal((await prepare([...images.slice(0, 8), images[0]])).blocks.length, 9);
  const large = images.slice(0, 3);
  for (const image of large.slice(0, 2)) await truncate(image.path, 20 * 1024 * 1024);
  assert.equal((await prepare(large.slice(0, 2))).kind, 'blocks');
  assert.deepEqual(await prepare(large), limit);
  assert.equal(
    (await prepare(large, { resourceLinks: true, imageResourceLinks: true })).kind,
    'blocks',
  );
});

test('missing nominated image returns image_input_unavailable and undelivered non-image markdown stays intact', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hh-inline-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const directory = join(workspace, '.hh-attachments', 'a1');
  await mkdir(directory, { recursive: true });
  const missing = { kind: 'image', name: 'gone.png', path: join(directory, 'gone.png') };
  assert.deepEqual(
    await preparePromptInput(
      { instruction: 'check', agentDefinition: { workspace }, turnAttachments: [missing] },
      { capabilities: { imageInput: true } },
    ),
    { kind: 'rejected', failureReason: 'image_input_unavailable' },
  );

  const img = { kind: 'image', name: 'ok.png', path: join(directory, 'ok.png') };
  const doc = { kind: 'file', name: 'notes.md', path: join(directory, 'notes.md') };
  await writeFile(img.path, 'pixels');
  await writeFile(doc.path, '# notes');
  const user = `check\n${attachmentMarkdown(img)}\n${attachmentMarkdown(doc)}`;
  const mixed = await preparePromptInput(
    {
      instruction: user,
      agentDefinition: { workspace },
      historyUserRange: { start: 0, length: user.length },
      turnAttachments: [img, doc],
    },
    { capabilities: { imageInput: true, resourceLinks: false } },
  );
  assert.equal(mixed.kind, 'blocks');
  assert.equal(mixed.blocks.length, 2);
  assert.equal(mixed.blocks[0].text, user);
  assert.equal(mixed.blocks[1].type, 'image');
});
