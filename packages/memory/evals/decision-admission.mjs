import assert from 'node:assert/strict';
import { createModelUsageService } from '@hi-harness/model-usage';
import { createEventDecisionService } from '@hi-harness/events';
import { configuredDecisionProvider } from '../../../evals/environments/decision.mjs';

// A small, shareable admission probe. Never open or send a conversation archive.
const file = process.env.HH_EVAL_DECISION_CONFIG;
assert(file, 'Set HH_EVAL_DECISION_CONFIG to a dedicated provider configuration file');
const provider = await configuredDecisionProvider(file);
assert(provider.supportsMemoryQuestion, 'This provider cannot evaluate memory questions');
const service = createEventDecisionService(provider);
const samples = [
  ['The payments team decided all callback changes now require a signed replay test.', 'record'],
  ['Good morning!', 'trash'],
  ['Health check succeeded. Status 200.', 'trash'],
  [
    'The reconciliation export owner moved the weekly release cutoff to Thursday at noon.',
    'record',
  ],
];
const timestamp = '2026-10-30T10:00:00Z';
const input = {
  batch_id: 'admission',
  events: samples.map(([text], index) => ({
    receive_timestamp: timestamp,
    event: {
      request_id: String(index),
      timestamp,
      client: { os: 'service', app: 'webhook', detail: {} },
      body: { text },
    },
  })),
  routing_rules: [
    {
      target: { type: 'main_session', id: 'main' },
      title: 'Main',
      description: 'Monitor release checks.',
      progress: '',
      todo: [],
    },
  ],
  subscriptions: { subscribed: [], available: [] },
  user_profile: '',
  memory_profile: 'I own release checks for the payments callback and reconciliation exports.',
};
let tokens = null;
const meter = createModelUsageService({
  store: {
    async upsert(_, row) {
      tokens = row.usage ?? null;
    },
  },
  onError(error) {
    throw error;
  },
});
const started = performance.now();
const result = await meter.observe(
  {
    scope: { tenantId: 'eval', accountId: 'fixture', agentId: 'one' },
    principalId: 'fixture',
    requestId: input.batch_id,
  },
  { id: input.batch_id, scenario: 'event_decision', sessionId: 'main', title: 'Memory admission' },
  () => service.decideMemory(input),
);
const elapsedMs = Math.round(performance.now() - started);
assert.equal(result.status, 'decided', 'Memory admission unavailable');
const answers = new Map(
  result.batch.memory_decisions.map(({ request_id, tag }) => [request_id, tag]),
);
assert.equal(answers.size, samples.length);
const correct = samples.filter(([, expected], i) => answers.get(String(i)) === expected).length;
console.log(JSON.stringify({ correct, total: samples.length, elapsedMs, tokens }));
if (correct !== samples.length) process.exitCode = 1;
