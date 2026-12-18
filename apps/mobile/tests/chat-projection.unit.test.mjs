import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheImage, cachedImage } from '../dist/features/chat/image-preview-cache.js';
import { safeExportFilename } from '../dist/features/artifacts/export-filename.js';
import {
  derivePendingApprovals,
  deriveRunHistory,
  deriveRunSteps,
  deriveStreamingText,
  formatRuntimeApproval,
  harnessSubtitle,
  runLinks,
  visibleReplyIds,
  mergeEarlierMessages,
  mergeRunSummaries,
  sanitizeReferenceTitle,
  selectHistoryPageCursor,
  snapshotMatchesTarget,
  visibleChatMessages,
} from '../dist/features/chat/chat-projection.js';

test('message targets require the matching side chat, goal or current main conversation', () => {
  const main = { kind: 'main' };
  const goal = { kind: 'goal', goalId: 'g2' };
  const side = { kind: 'conversation', conversationId: 'chat-b' };
  const history = { purpose: 'history', conversationId: 'chat-a' };
  const goalChat = { purpose: 'goal', goalId: 'g1', conversationId: 'goal-chat' };
  assert.equal(snapshotMatchesTarget(main, history), false);
  assert.equal(snapshotMatchesTarget(main, goalChat), false);
  assert.equal(snapshotMatchesTarget(main, { conversationId: 'legacy-main' }), true);
  assert.equal(snapshotMatchesTarget(main, { conversationId: 'm', purpose: 'main' }), true);
  assert.equal(snapshotMatchesTarget(goal, goalChat), false);
  assert.equal(snapshotMatchesTarget(goal, { ...goalChat, goalId: 'g2' }), true);
  assert.equal(snapshotMatchesTarget(side, history), false);
  assert.equal(snapshotMatchesTarget(side, { ...history, conversationId: 'chat-b' }), true);
});

test('run history keeps older pages, uses the refreshed status and opens the originating conversation', () => {
  const first = {
    runId: 'one',
    trigger: { kind: 'human', messageId: 'q1' },
    startedAt: '2026-01-01',
    status: 'cancelled',
  };
  const last = {
    runId: 'two',
    trigger: { kind: 'human', messageId: 'q2' },
    startedAt: '2026-01-03',
    status: 'running',
  };
  const automatic = {
    runId: 'automatic',
    trigger: { kind: 'event', summary: 'Webhook' },
    startedAt: '2026-01-02',
    status: 'failed',
  };
  const chat = {
    conversationId: 'main',
    runs: mergeRunSummaries([first, automatic, last], [{ ...last, status: 'succeeded' }]),
    messages: [
      { id: 'q1', role: 'user', text: 'Older question\nMore text' },
      { id: 'q2', role: 'user', text: 'Newest question' },
      ...['Draft', 'Published'].map((text) => ({
        role: 'assistant',
        text,
        createdAt: '2026-01-04',
        source: { kind: 'goal', conversationId: 'goal', runId: 'report' },
      })),
    ],
  };
  const t = (key) => key;
  assert.deepEqual(
    deriveRunHistory(chat, 'human', t).map((row) => [row.title, row.status]),
    [
      ['Newest question', 'chat.completed'],
      ['Older question', 'chat.cancelled'],
    ],
  );
  assert.deepEqual(
    deriveRunHistory(chat, 'all', t).map((row) => [row.runId, row.conversationId]),
    [
      ['report', 'goal'],
      ['two', 'main'],
      ['automatic', 'main'],
      ['one', 'main'],
    ],
  );
});
import { resolveComposerAction } from '../dist/features/chat/composer-action.js';

test('one detail link per run uses the last delivered reply or the unanswered question', () => {
  const links = runLinks([
    { id: 'q', role: 'user', runId: 'one' },
    { id: 'draft', role: 'assistant', source: { runId: 'one' } },
    { id: 'answer', role: 'assistant', source: { runId: 'one' } },
    { id: 'side', role: 'assistant', runId: 'two' },
    { id: 'stopped', role: 'user', runId: 'three' },
    { id: 'unrelated', role: 'assistant' },
  ]);
  assert.deepEqual(
    [...links],
    [
      ['answer', 'one'],
      ['side', 'two'],
      ['stopped', 'three'],
    ],
  );
});

test('only replies at least half in view count, including a reply taller than the screen', () => {
  const frames = new Map([
    ['above', { y: 0, height: 105 }],
    ['short', { y: 105, height: 32 }],
    ['long', { y: 137, height: 600 }],
    ['below', { y: 737, height: 90 }],
  ]);
  assert.deepEqual(visibleReplyIds(frames, 100, 300), ['short', 'long']);
  assert.deepEqual(visibleReplyIds(frames, 0, 0), []);
});

test('Harness subtitle omits a duplicate ID and keeps distinct accounts and errors', () => {
  const p = { kind: 'codex', profileId: 'codex', availability: 'ready' };
  assert.equal(harnessSubtitle(p), undefined);
  assert.equal(harnessSubtitle({ ...p, profileId: 'work' }), 'work');
  assert.equal(harnessSubtitle({ ...p, profileId: 'work', availability: 'unavailable' }), 'work');
  assert.equal(
    harnessSubtitle({ ...p, availability: 'unavailable', unavailableReason: 'offline' }),
    'offline',
  );
});

test('derivePendingApprovals tracks unresolved approval_required events for active run only', () => {
  const snapshot = {
    conversationId: 'c1',
    profileId: 'codex',
    kind: 'codex',
    nativeSessionId: 's1',
    messages: [],
    status: 'awaiting_approval',
    runId: 'run-2',
    canSend: false,
    events: [
      {
        runId: 'run-1',
        event: {
          nativeRunId: null,
          sequence: 1,
          type: 'approval_required',
          approvalRef: 'old-ref',
          request: {
            id: 'old-ref',
            source: 'native',
            scope: 'run',
            continuation: 'same-run',
            kind: 'command',
            details: { command: 'echo old' },
          },
        },
      },
      {
        runId: 'run-2',
        event: {
          nativeRunId: null,
          sequence: 2,
          type: 'approval_required',
          approvalRef: 'a1',
          request: {
            id: 'a1',
            source: 'native',
            scope: 'session',
            continuation: 'same-run',
            kind: 'file-change',
            details: { files: ['README.md'], directory: '/repo' },
          },
        },
      },
      {
        runId: 'run-2',
        event: {
          nativeRunId: null,
          sequence: 3,
          type: 'approval_required',
          approvalRef: 'a2',
          request: {
            id: 'a2',
            source: 'tool',
            scope: 'run',
            continuation: 'same-run',
            kind: 'command',
            details: { command: 'pnpm test' },
          },
        },
      },
      {
        runId: 'run-2',
        event: {
          nativeRunId: null,
          sequence: 4,
          type: 'approval_resolved',
          approvalRef: 'a1',
          decision: 'allow',
        },
      },
    ],
  };

  const pending = derivePendingApprovals(snapshot);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, 'a2');
  const formatted = formatRuntimeApproval(pending[0]);
  assert.equal(formatted.command, 'pnpm test');
  assert.equal(formatted.primaryText, 'pnpm test');
  assert.equal(formatted.isMonospace, true);
  assert.equal(formatted.canAllowAlways, false);
});

test('UI-05: formatRuntimeApproval prioritizes concrete command/files over rationale', () => {
  const withReason = formatRuntimeApproval({
    id: 'a-cmd',
    source: 'native',
    scope: 'session',
    continuation: 'same-run',
    kind: 'command',
    details: {
      command: 'git status --short',
      reason: 'Check modified files before committing',
      cwd: 'workspace',
    },
  });
  assert.equal(withReason.primaryText, 'git status --short');
  assert.equal(withReason.reason, 'Check modified files before committing');
  assert.equal(withReason.isMonospace, true);
  assert.equal(withReason.canAllowAlways, true);

  const filesOnly = formatRuntimeApproval({
    id: 'a-files',
    source: 'host',
    scope: 'once',
    continuation: 'same-run',
    kind: 'file-change',
    details: {
      files: ['src/App.tsx', 'src/ui/Screen.tsx'],
      reason: 'Update layout',
    },
  });
  assert.equal(filesOnly.primaryText, 'src/App.tsx, src/ui/Screen.tsx');
  assert.equal(filesOnly.reason, 'Update layout');
  assert.equal(filesOnly.canAllowAlways, false);
});

test('UI-02: resolveComposerAction enforces single source of truth across idle, running, attachment, and offline states', () => {
  // 1. Idle + empty -> disabled send
  const idleEmpty = resolveComposerAction({
    text: '   ',
    isRunning: false,
    hasAttachments: false,
    hasReferences: false,
    uploading: false,
    offline: false,
  });
  assert.equal(idleEmpty.kind, 'disabled');
  assert.equal(idleEmpty.disabled, true);
  assert.equal(idleEmpty.icon, 'arrow-up');

  // 2. Idle + attachment only -> enabled send
  const idleAtt = resolveComposerAction({
    text: '',
    isRunning: false,
    hasAttachments: true,
    hasReferences: false,
    uploading: false,
    offline: false,
  });
  assert.equal(idleAtt.kind, 'send');
  assert.equal(idleAtt.disabled, false);
  assert.equal(idleAtt.icon, 'arrow-up');

  // 3. Running + empty -> enabled stop
  const runningEmpty = resolveComposerAction({
    text: '',
    isRunning: true,
    hasAttachments: false,
    hasReferences: false,
    uploading: false,
    offline: false,
  });
  assert.equal(runningEmpty.kind, 'stop');
  assert.equal(runningEmpty.disabled, false);
  assert.equal(runningEmpty.icon, 'stop');

  // 4. Running + plain text -> enabled steer
  const runningText = resolveComposerAction({
    text: 'Focus on Android',
    isRunning: true,
    hasAttachments: false,
    hasReferences: false,
    uploading: false,
    offline: false,
  });
  assert.equal(runningText.kind, 'steer');
  assert.equal(runningText.disabled, false);
  assert.equal(runningText.icon, 'arrow-up');
  assert.equal(runningText.blockedReasonKey, undefined);

  // 5. Running + empty text + uploaded attachment -> MUST be stop with steerTextOnlyHint, NEVER send!
  const runningAttachment = resolveComposerAction({
    text: '',
    isRunning: true,
    hasAttachments: true,
    hasReferences: false,
    uploading: false,
    offline: false,
  });
  assert.equal(runningAttachment.kind, 'stop');
  assert.equal(runningAttachment.disabled, false);
  assert.equal(runningAttachment.icon, 'stop');
  assert.equal(runningAttachment.blockedReasonKey, 'chat.steerTextOnlyHint');

  // 6. Running + text + reference -> MUST stay stop with hint
  const runningRef = resolveComposerAction({
    text: 'Compare with previous chat',
    isRunning: true,
    hasAttachments: false,
    hasReferences: true,
    uploading: false,
    offline: false,
  });
  assert.equal(runningRef.kind, 'stop');
  assert.equal(runningRef.blockedReasonKey, 'chat.steerTextOnlyHint');

  const runningQuote = resolveComposerAction({
    text: 'Explain this message',
    isRunning: true,
    hasAttachments: false,
    hasReferences: false,
    hasQuote: true,
    uploading: false,
    offline: false,
  });
  assert.equal(runningQuote.kind, 'stop');
  assert.equal(runningQuote.blockedReasonKey, 'chat.steerTextOnlyHint');

  // 7. Offline / uploading / submitting -> disabled
  assert.equal(
    resolveComposerAction({
      text: 'Hi',
      isRunning: false,
      hasAttachments: false,
      hasReferences: false,
      uploading: false,
      offline: true,
    }).disabled,
    true,
  );
  assert.equal(
    resolveComposerAction({
      text: 'Hi',
      isRunning: false,
      hasAttachments: true,
      hasReferences: false,
      uploading: true,
      offline: false,
    }).disabled,
    true,
  );
});

test('B2: selectHistoryPageCursor picks exactly one mutually exclusive cursor across product and native boundaries', () => {
  // Product conversation page with firstSeq > 1 -> beforeSeq ONLY
  assert.deepEqual(
    selectHistoryPageCursor({
      hasEarlier: true,
      messageWindow: { firstSeq: 47, lastSeq: 86 },
      messages: [{ id: 'm47', role: 'user', text: 'hi', createdAt: '2026-01-01T00:00:00Z' }],
    }),
    { paged: true, source: 'conversation', beforeSeq: 47 },
  );

  // Boundary at firstSeq === 1 with hasEarlier === true -> transition to native source
  assert.deepEqual(
    selectHistoryPageCursor({
      hasEarlier: true,
      messageWindow: { firstSeq: 1, lastSeq: 40 },
      messages: [{ id: 'm1', role: 'user', text: 'hi', createdAt: '2026-01-01T00:00:00Z' }],
    }),
    { paged: true, source: 'native' },
  );

  // Inside native window -> nativeCursor ONLY
  assert.deepEqual(
    selectHistoryPageCursor({
      hasEarlier: true,
      messageWindow: { firstSeq: 1, lastSeq: 40 },
      nativeWindow: { next: 'cursor-native-2' },
      messages: [{ id: 'n1', role: 'user', text: 'hi', createdAt: '2026-01-01T00:00:00Z' }],
    }),
    { paged: true, source: 'native', nativeCursor: 'cursor-native-2' },
  );

  // Fallback without messageWindow -> beforeMessageId ONLY
  assert.deepEqual(
    selectHistoryPageCursor({
      hasEarlier: true,
      messages: [{ id: 'm-oldest', role: 'user', text: 'hi', createdAt: '2026-01-01T00:00:00Z' }],
    }),
    { paged: true, beforeMessageId: 'm-oldest' },
  );

  // hasEarlier === false -> null
  assert.equal(
    selectHistoryPageCursor({
      hasEarlier: false,
      messageWindow: { firstSeq: 1, lastSeq: 10 },
      messages: [{ id: 'm1', role: 'user', text: 'hi', createdAt: '2026-01-01T00:00:00Z' }],
    }),
    null,
  );
});

test('B10: sanitizeReferenceTitle strips <system-reminder> and internal XML tags cleanly', () => {
  assert.equal(
    sanitizeReferenceTitle(
      '<system-reminder>\nUser language: en\n</system-reminder> Fix mobile paging',
      'fallback',
    ),
    'Fix mobile paging',
  );
  assert.equal(
    sanitizeReferenceTitle('<system-reminder>only internal</system-reminder>', 'Untitled'),
    'Untitled',
  );
});

test('deriveStreamingText handles append and replace modes in item order', () => {
  const snapshot = {
    conversationId: 'c1',
    profileId: 'codex',
    kind: 'codex',
    nativeSessionId: 's1',
    messages: [],
    status: 'running',
    runId: 'run-9',
    canSend: false,
    events: [
      {
        runId: 'run-9',
        event: {
          nativeRunId: null,
          sequence: 1,
          type: 'text',
          itemId: 'i1',
          mode: 'append',
          text: 'Hello ',
        },
      },
      {
        runId: 'run-9',
        event: {
          nativeRunId: null,
          sequence: 2,
          type: 'text',
          itemId: 'i1',
          mode: 'append',
          text: 'world',
        },
      },
      {
        runId: 'run-9',
        event: {
          nativeRunId: null,
          sequence: 3,
          type: 'text',
          itemId: 'i2',
          mode: 'replace',
          text: '!',
        },
      },
    ],
  };
  assert.equal(deriveStreamingText(snapshot), 'Hello world!');
});

test('visibleChatMessages filters internal event/session triggers and mergeEarlierMessages deduplicates', () => {
  const visible = visibleChatMessages({
    messages: [
      { id: 'm1', role: 'user', text: 'Hi', createdAt: '2026-01-01T00:00:00Z' },
      {
        id: 'm2',
        role: 'user',
        origin: 'event',
        text: 'trigger',
        createdAt: '2026-01-01T00:00:01Z',
      },
      { id: 'm3', role: 'assistant', text: 'Hello!', createdAt: '2026-01-01T00:00:02Z' },
    ],
  });
  assert.deepEqual(
    visible.map((m) => m.id),
    ['m1', 'm3'],
  );

  const merged = mergeEarlierMessages(
    [
      { id: 'm0', role: 'user', text: 'Older', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'm1', role: 'user', text: 'Hi', createdAt: '2026-01-01T00:00:01Z' },
    ],
    visible,
  );
  assert.deepEqual(
    merged.map((m) => m.id),
    ['m0', 'm1', 'm3'],
  );

  const steps = deriveRunSteps(
    {
      runId: 'r1',
      events: [
        { runId: 'r1', event: { nativeRunId: null, sequence: 1, type: 'started' } },
        {
          runId: 'r1',
          event: {
            nativeRunId: null,
            sequence: 2,
            type: 'tool_started',
            callId: 'c1',
            name: 'read_file',
            input: '{"path":"a.ts"}',
          },
        },
        {
          runId: 'r1',
          event: {
            nativeRunId: null,
            sequence: 3,
            type: 'tool_completed',
            callId: 'c1',
            name: 'read_file',
            failed: false,
            output: 'ok',
          },
        },
        {
          runId: 'r1',
          event: { nativeRunId: null, sequence: 4, type: 'terminal', state: 'succeeded' },
        },
      ],
    },
    null,
    'r1',
  );
  assert.equal(steps.length, 3);
  assert.equal(steps[1].status, 'done');
  assert.equal(steps[1].output, 'ok');

  // Historical runs are not in live snapshot.events; returning [] lets the UI offer retry.
  assert.deepEqual(
    deriveRunSteps(
      {
        runId: 'r1',
        events: [
          {
            runId: 'r1',
            event: {
              nativeRunId: null,
              sequence: 1,
              type: 'tool_completed',
              callId: 'c1',
              name: 'read_file',
              failed: false,
            },
          },
        ],
      },
      null,
      'r0',
    ),
    [],
  );

  // Active live fallback without output/result still renders the completed step cleanly.
  const noOutputSteps = deriveRunSteps(
    {
      runId: 'r1',
      events: [
        {
          runId: 'r1',
          event: {
            nativeRunId: null,
            sequence: 1,
            type: 'tool_completed',
            callId: 'c1',
            name: 'read_file',
            failed: false,
          },
        },
      ],
    },
    null,
    'r1',
  );
  assert.equal(noOutputSteps.length, 1);
  assert.equal(noOutputSteps[0].status, 'done');
  assert.equal(noOutputSteps[0].output, undefined);
});

test('image previews stay within a per-transport budget and skip oversized images', () => {
  const a = {};
  const b = {};
  const large = 'a'.repeat(3 * 1024 * 1024);
  cacheImage(a, 'first', large);
  assert.equal(cachedImage(b, 'first'), undefined);
  cacheImage(a, 'second', large);
  assert.equal(cachedImage(a, 'first'), undefined);
  assert.equal(cachedImage(a, 'second'), large);
  cacheImage(a, 'too-large', large + large);
  assert.equal(cachedImage(a, 'too-large'), undefined);
  assert.equal(cachedImage(a, 'second'), large);
  for (let i = 0; i < 64; i++) cacheImage(a, String(i), 'uri');
  assert.equal(cachedImage(a, 'second'), undefined);
  assert.equal(cachedImage(a, '63'), 'uri');
});

test('sharing an SVG uses the image MIME type without duplicating the extension', () => {
  const svg = { kind: 'image', mimeType: 'image/svg+xml', base64: '' };
  assert.equal(safeExportFilename({ title: 'Diagram' }, svg), 'Diagram.svg');
  assert.equal(safeExportFilename({ title: 'Diagram.SVG' }, svg), 'Diagram.SVG');
  assert.equal(
    safeExportFilename({ title: 'Photo' }, { ...svg, mimeType: 'image/jpeg' }),
    'Photo.jpg',
  );
});
