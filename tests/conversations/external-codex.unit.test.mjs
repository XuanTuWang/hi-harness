import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createExternalCodexReader } from '../../packages/conversations/dist/external-codex.js';

test('external Codex reader derives status from current time even when file mtime is unchanged across the 15-minute cutoff', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'ext-codex-cutoff-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const sessionsDir = path.join(home, 'sessions', '2026', '12', '17');
  mkdirSync(sessionsDir, { recursive: true });
  const rolloutPath = path.join(sessionsDir, 'rollout-1.jsonl');
  const lines = [
    JSON.stringify({
      type: 'session_meta',
      payload: { id: 'sess-cutoff', cwd: '/tmp/repo-a', originator: 'codex-cli' },
    }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }),
    JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'Run build' }],
      },
    }),
  ];
  writeFileSync(rolloutPath, lines.join('\n') + '\n', 'utf8');

  const fixedMtimeMs = Date.parse('2026-12-17T10:00:00.000Z');
  utimesSync(rolloutPath, fixedMtimeMs / 1000, fixedMtimeMs / 1000);

  t.mock.timers.enable({ apis: ['Date'], now: fixedMtimeMs + 5 * 60_000 });
  const reader = createExternalCodexReader(home, 'codex-profile');

  // At +5m, active task is still within the 15-minute running window.
  const first = await reader.list();
  assert.equal(first.length, 1);
  assert.equal(first[0].status, 'running');

  // Advance wall clock past the 15-minute cutoff without modifying the file.
  t.mock.timers.setTime(fixedMtimeMs + 20 * 60_000);
  const second = await reader.list();
  assert.equal(second.length, 1);
  assert.equal(second[0].status, 'done');
});
