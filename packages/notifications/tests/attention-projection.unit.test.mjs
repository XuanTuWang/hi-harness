import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectAttention } from '../dist/index.js';

function fixture() {
  return {
    cursor: 'cursor-1',
    conversations: [
      { conversationId: 'main', title: '主聊', purpose: 'main' },
      { conversationId: 'goal-chat', goalId: 'g1', title: '整理周报', purpose: 'goal' },
    ],
    messages: [],
    turns: [],
    runtimeRuns: [],
  };
}
function run(
  snapshot,
  {
    id = 'r1',
    conversationId = 'main',
    state = 'succeeded',
    trigger = { kind: 'human', messageId: 'input-' + id },
    answer = '草稿已整理',
    events = [],
    seq = snapshot.turns.length + 1,
  } = {},
) {
  snapshot.messages.push({
    messageId: 'input-' + id,
    conversationId,
    role: 'user',
    seq,
    text: '整理一下',
    createdAt: '2026-11-04T10:00:00Z',
  });
  snapshot.turns.push({
    turnId: 't-' + id,
    conversationId,
    messageId: 'input-' + id,
    runId: id,
    state,
    updatedAt: '2026-11-04T10:01:00Z',
  });
  snapshot.runtimeRuns.push({
    run: {
      runId: id,
      conversationId,
      status: state,
      trigger,
      startedAt: '2026-11-04T10:00:00Z',
      endedAt: '2026-11-04T10:01:00Z',
      messages: answer
        ? [{ role: 'assistant', phase: 'final_answer', content: [{ type: 'text', text: answer }] }]
        : [],
    },
    events,
  });
}

test('attention reports completed human replies, not tool steps, raw events or automatic session paraphrases', () => {
  const s = fixture();
  run(s);
  run(s, { id: 'event', trigger: { kind: 'event', sourceId: 'batch' } });
  run(s, { id: 'session', trigger: { kind: 'session', conversationId: 'goal-chat' } });
  run(s, {
    id: 'tool',
    state: 'running',
    events: [{ type: 'tool_completed', failed: true }],
    answer: '',
  });
  run(s, { id: 'queued', state: 'queued', answer: '' });
  const result = projectAttention(s);
  assert.equal(result.runningCount, 1);
  assert.equal(result.queuedCount, 1);
  assert.deepEqual(
    result.items.map((i) => i.key),
    ['result:r1'],
  );
  assert.equal(result.items[0].title, '回复已准备好');
  assert.equal(result.items[0].sourceLabel, '主聊');
  assert.deepEqual(result.items[0].presentation, { source: 'main', variant: 'reply' });
  assert.equal(result.items[0].summary, '草稿已整理');
  assert.equal(result.items[0].systemNotification, true);
});

test('a hidden final blocks raw text fallback but still allows a visible speak message', () => {
  const s = fixture();
  run(s, { answer: 'Internal draft' });
  s.messages.push({
    messageId: 'hidden',
    conversationId: 'main',
    role: 'assistant',
    originRunId: 'r1',
    seq: 2,
    text: 'Internal draft',
    displayText: '',
  });
  assert.deepEqual(projectAttention(s).items, []);

  s.messages.push({
    messageId: 'spoken',
    conversationId: 'main',
    sourceRef: 'speak:main:r1',
    seq: 3,
    text: 'Published answer',
  });
  const [item] = projectAttention(s).items;
  assert.equal(item.messageId, 'spoken');
  assert.equal(item.summary, 'Published answer');
});

test('side chat results and pending approvals keep their own notification destination', () => {
  const s = fixture();
  s.conversations.push({ conversationId: 'side', title: '整理思路', purpose: 'history' });
  run(s, { id: 'side-result', conversationId: 'side' });
  run(s, {
    id: 'side-approval',
    conversationId: 'side',
    state: 'awaiting_approval',
    answer: '',
    events: [{ type: 'approval_required', approvalRef: 'native-ref', request: { id: 'a1' } }],
  });
  run(s, { id: 'main-result' });

  const items = projectAttention(s).items;
  assert.equal(items.length, 3);
  for (const key of ['result:side-result', 'approval:side-approval:a1']) {
    const item = items.find((item) => item.key === key);
    assert.equal(item.conversationId, 'side');
    assert.equal(item.conversationPurpose, 'history');
    assert.equal(item.sourceLabel, '旁聊：整理思路');
    assert.deepEqual(item.presentation, {
      source: 'side',
      conversationTitle: '整理思路',
      variant: key.startsWith('approval:') ? 'approval' : 'reply',
    });
  }
  const main = items.find((item) => item.key === 'result:main-result');
  assert.equal(main.conversationId, 'main');
  assert.equal(main.conversationPurpose, undefined);
});

test('Goal reports notify only when Main has finished and posted a visible reply', () => {
  const s = fixture();
  const report = {
    messageId: 'report',
    conversationId: 'main',
    seq: 1,
    text: '给主聊的内部材料',
    createdAt: '2026-11-04T10:02:00Z',
    sourceRef: 'goal:g1:goal-chat:source-run',
  };
  s.messages.push(report);
  assert.deepEqual(projectAttention(s).items, []); // wake=next / held
  run(s, {
    id: 'main-reply',
    state: 'running',
    trigger: { kind: 'session', conversationId: 'goal-chat', runId: 'source-run' },
  });
  s.turns[0].messageId = report.messageId;
  assert.deepEqual(projectAttention(s).items, []);
  s.messages.push({
    messageId: 'spoken-reply',
    conversationId: 'main',
    seq: 3,
    text: '周报草稿已准备好',
    createdAt: '2026-11-04T10:03:00Z',
    sourceRef: 'speak:main:main-reply',
  });
  assert.deepEqual(projectAttention(s).items, []); // speak occurred mid-run
  s.turns[0].state = 'succeeded';
  s.runtimeRuns[0].run.status = 'succeeded';
  const [item] = projectAttention(s).items;
  assert.equal(item.key, 'result:source-run');
  assert.equal(item.runId, 'main-reply');
  assert.equal(item.summary, '周报草稿已准备好');
  assert.equal(item.conversationId, 'main');
  assert.equal(item.messageId, 'spoken-reply');
  assert.equal(item.sourceLabel, 'Goal：整理周报');
  assert.equal(item.goalId, undefined);
  assert.equal(item.systemNotification, false);
  s.messages.pop();
  assert.deepEqual(projectAttention(s).items, []); // Main stayed silent
});

test('approval identity changes for successive requests and disappears after resolution', () => {
  const s = fixture();
  run(s, {
    state: 'awaiting_approval',
    answer: '',
    events: [{ type: 'approval_required', approvalRef: 'a1', request: { id: 'a1' } }],
  });
  const first = projectAttention(s).items[0];
  assert.equal(first.kind, 'approval');
  assert.equal(first.requiresAction, true);
  s.runtimeRuns[0].events.push(
    { type: 'approval_resolved', approvalRef: 'a1' },
    { type: 'approval_required', approvalRef: 'a2', request: { id: 'a2' } },
  );
  assert.notEqual(projectAttention(s).items[0].key, first.key);
  s.turns[0].state = 'running';
  assert.deepEqual(projectAttention(s).items, []);
});

test('unconfirmed execution appears as an error; older failures do not outlive later work', () => {
  const s = fixture();
  run(s, { id: 'old-failure', state: 'failed', answer: '', seq: 1 });
  run(s, { id: 'new-run', state: 'running', answer: '', seq: 2 });
  run(s, {
    id: 'unknown',
    conversationId: 'goal-chat',
    state: 'failed',
    answer: '',
    trigger: { kind: 'event', sourceId: 'batch' },
  });
  s.runtimeRuns.at(-1).run.status = 'unknown_outcome';
  s.turns.reverse();
  const result = projectAttention(s);
  assert.deepEqual(
    result.items.map((i) => i.kind),
    ['failed'],
  );
  assert.match(result.items[0].summary, /查看原因/);
});
