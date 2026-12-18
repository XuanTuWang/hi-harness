import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createGeminiDecisionProvider } from '../../plugins/decisions/gemini/dist/index.js';
import { createEventDecisionService } from '../../packages/events/dist/index.js';
import { createModelUsageService } from '../../packages/model-usage/dist/index.js';
import {
  createDecisionModelSettings,
  installedPlugins,
} from '../../apps/runtime-service/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createFileSecretStore } from '../../packages/credentials/dist/index.js';

const context = {
  scope: { tenantId: 'local', accountId: 'fixture', agentId: 'one' },
  principalId: 'owner',
  requestId: 'test',
};
const sample = JSON.parse(
  await readFile(new URL('../fixtures/decision/input.json', import.meta.url), 'utf8'),
);
const question = { id: 'event/通知:'.repeat(12), instructions: 'Route the event.' };
const input = { state: 'An update', questions: [question] };
const token = 'test-only-key';

function answer(question, choice) {
  const options = Object.keys(question.criteria);
  return {
    type: 'choice',
    choice,
    confidence: 1,
    probabilities: Object.fromEntries(options.map((key) => [key, Number(key === choice)])),
  };
}
async function fixture(t) {
  const requests = [];
  let respond = (body) => ({
    answers: Object.fromEntries(
      Object.entries(body.questions)
        .reverse()
        .map(([key, q]) => [key, answer(q, 'trash' in q.criteria ? 'trash' : 'record')]),
    ),
    usage: { total_input_tokens: 123, total_output_tokens: 0 },
  });
  const server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ raw, body, headers: req.headers, path: req.url });
    const value = respond(body, res);
    if (value !== undefined) res.end(JSON.stringify(value));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/proxy/v1beta/decisions';
  return {
    endpoint,
    requests,
    provider: createGeminiDecisionProvider({ endpoint, token }),
    reply: (fn) => {
      respond = fn;
    },
  };
}

test('Gemini sends bounded keyed choices, restores host IDs, and records usage without credentials', async (t) => {
  const { provider, requests } = await fixture(t);
  const observed = [];
  const usage = createModelUsageService({
    store: { upsert: async (_, row) => observed.push(row) },
    onError: (e) => {
      throw e;
    },
  });
  const recorded = [];
  const memoryCriteria = { record: 'Keep durable facts.', trash: 'Skip temporary details.' };
  const result = await usage.observe(
    context,
    { id: 'gemini', scenario: 'event_decision', sessionId: 'main', title: 'Route' },
    () =>
      provider.evaluate(
        {
          ...input,
          state: 'Start' + '🧭"'.repeat(32000) + 'End',
          memoryQuestions: [{ id: 'memory:1', instructions: 'Keep this?' }],
          memoryCriteria,
        },
        undefined,
        async (body) => recorded.push(body),
      ),
  );
  assert.deepEqual(result, { [question.id]: 'record', 'memory:1': 'trash' });
  const [{ raw, body, headers, path }] = requests;
  assert.deepEqual(recorded, [raw]);
  assert.ok(raw.length <= 60000 && !raw.includes(token));
  assert.equal(headers['x-goog-api-key'], token);
  assert.equal(headers.authorization, undefined);
  assert.equal(path, '/proxy/v1beta/decisions');
  assert.equal(body.model, 'gemini-decision-2');
  assert.match(body.input, /^Start.*End$/s);
  const entries = Object.entries(body.questions);
  for (const [key, q] of entries) {
    assert.match(key, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(q.type, 'choice');
    assert.ok(JSON.stringify({ ...body, questions: { [key]: q } }).length <= 30000);
  }
  assert.deepEqual(Object.keys(entries[0][1].criteria).sort(), ['do', 'record', 'wait']);
  assert.deepEqual(entries[1][1].criteria, memoryCriteria);
  assert.equal(observed[0].model, body.model);
  assert.equal(observed[0].provider, 'gemini-decisions');
  assert.deepEqual(observed[0].usage, { inputTokens: 123, outputTokens: 0 });
});

test('Gemini keeps incomplete, malformed and cross-family answers out of the event queue', async (t) => {
  const { provider, requests, reply, endpoint } = await fixture(t);
  assert.deepEqual(await provider.evaluate({ state: '', questions: [] }), {});
  await assert.rejects(provider.evaluate({ ...input, questions: [question, question] }), {
    reason: 'invalid_response',
  });
  await assert.rejects(provider.evaluate({ ...input, questions: Array(1001).fill(question) }), {
    reason: 'input_too_large',
  });
  assert.equal(requests.length, 0);
  const valid = {
    type: 'choice',
    choice: 'record',
    confidence: 1,
    probabilities: { do: 0, wait: 0, record: 1 },
  };
  for (const answers of [
    {},
    { different: valid },
    { q0: valid, unexpected: valid },
    ...[
      { type: 'score' },
      { choice: 'trash' },
      { confidence: 2 },
      { probabilities: { record: 1 } },
      { probabilities: { do: -1, wait: 1, record: 1 } },
    ].map((patch) => ({ q0: { ...valid, ...patch } })),
  ]) {
    reply(() => ({ answers }));
    await assert.rejects(provider.evaluate(input), { reason: 'invalid_response' });
  }
  reply(() => ({ answers: { q0: valid } }));
  await assert.rejects(
    provider.evaluate({ state: 'test', questions: [], memoryQuestions: [question] }),
    { reason: 'invalid_response' },
  );
  for (const status of [400, 403, 429, 503]) {
    reply((_, res) => {
      res.writeHead(status);
      return { error: { message: token } };
    });
    await assert.rejects(provider.evaluate(input), {
      reason: 'http_error',
      http_status: status,
      message: 'http_error',
    });
  }
  reply(() => undefined);
  await assert.rejects(
    createGeminiDecisionProvider({ endpoint, token, timeoutMs: 50 }).evaluate(input),
    { reason: 'timeout' },
  );
});

test('Gemini supports combined event and memory questions across target batches', async (t) => {
  const { provider, requests, reply } = await fixture(t);
  const rules = Array.from({ length: 4 }, (_, index) => ({
    ...sample.routing_rules[0],
    target: { type: 'goal_session', id: 'goal-' + index },
  }));
  const batch = { ...sample, events: sample.events.slice(-1), routing_rules: rules };
  const service = createEventDecisionService(provider);
  const run = () => service.decide(batch, context, undefined, async () => '');
  const { batch: result } = await run();
  assert.deepEqual(
    requests.map((r) => Object.keys(r.body.questions).length),
    [3, 2],
  );
  assert.deepEqual(
    result.events.map((e) => e.decision_result.tag),
    Array(4).fill('record'),
  );
  assert.deepEqual(result.memory_decisions, [
    { request_id: batch.events[0].event.request_id, tag: 'trash' },
  ]);
  reply((body, res) => {
    if (Object.keys(body.questions).length === 3)
      return {
        answers: Object.fromEntries(
          Object.entries(body.questions).map(([k, q]) => [k, answer(q, 'do')]),
        ),
      };
    res.writeHead(429);
    return {};
  });
  const pending = await run();
  assert.equal(pending.status, 'pending');
  assert.equal(pending.http_status, 429);
  assert.equal(pending.batch, undefined);
});

test('Gemini is available to desktop settings and never reuses a key across providers or endpoints', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-gemini-decisions-'));
  const storage = await openSqliteStorage({ dataRoot: dir });
  t.after(async () => {
    await storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  const settings = createDecisionModelSettings({
    storage,
    secrets: createFileSecretStore(join(dir, 'credentials.json')),
    installed: await installedPlugins(),
  });
  const { endpoint, requests } = await fixture(t);
  const gemini = (await settings.api.providers()).find((p) => p.providerId === 'gemini-decisions');
  assert.equal(gemini.authentication, 'token');
  assert.equal(
    gemini.defaultEndpoint,
    'https://generativelanguage.googleapis.com/v1beta/decisions',
  );
  assert.equal(gemini.defaultModel, 'gemini-decision-2');
  const draft = {
    provider: gemini.providerId,
    model: gemini.defaultModel,
    endpoint,
    enabled: true,
    expectedRevision: null,
  };
  await assert.rejects(settings.api.test(context, draft), { code: 'invalid_request' });
  assert.deepEqual(await settings.api.test(context, { ...draft, apiKey: token }), { ok: true });
  assert.equal((await settings.api.get(context)).revision, null);
  const saved = await settings.api.save(context, { ...draft, apiKey: token });
  assert.equal(saved.hasApiKey, true);
  assert.ok(!JSON.stringify(saved).includes(token));
  const edit = { ...draft, expectedRevision: saved.revision };
  await settings.api.test(context, edit);
  assert.equal(requests.at(-1).headers['x-goog-api-key'], token);
  const count = requests.length;
  await assert.rejects(settings.api.test(context, { ...edit, endpoint: endpoint + '/other' }), {
    code: 'invalid_request',
  });
  await assert.rejects(
    settings.api.test(context, { ...edit, provider: 'openai-decisions', model: 'gpt-6-luna' }),
    { code: 'invalid_request' },
  );
  assert.equal(requests.length, count);
});
