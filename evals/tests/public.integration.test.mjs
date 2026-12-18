import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import test from 'node:test';
import { root, read } from '../core/files.mjs';

async function suite(t, filters, env = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-eval-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'run');
  const command = [join(root, 'run.mjs')];
  const exec = promisify(execFile);
  await exec(process.execPath, [...command, 'suite', ...filters, '--parallel', '2', '--out', out], {
    env: { PATH: process.env.PATH, ...env },
    timeout: 90000,
  });
  const { stdout } = await exec(process.execPath, [...command, 'score', '--out', out], { env: {} });
  assert.equal(stdout, await readFile(join(out, 'report.json'), 'utf8'));
  const { stdout: trace } = await exec(process.execPath, [...command, 'trace', '--out', out], {
    env: {},
  });
  return { ...(await read(join(out, 'report.json'))), trace: JSON.parse(trace).trials };
}

test('public Goal API, event inbox, attention and memory run offline and replay exactly', async (t) => {
  const report = await suite(t, ['--suite', 'offline']);
  for (const trial of report.trials) {
    const { events, evidence } = report.trace.find((t) => t.attemptId === trial.attemptId);
    assert.equal(evidence, trial.evidence);
    assert.ok(events.every((event, i) => event.trialId === trial.trialId && event.seq === i + 1));
    assert.equal(events[0].kind, 'attempt.queued');
    assert.equal(events.at(-1).kind, 'attempt.finished');
    assert.ok(events.some((e) => e.channel === 'agent'));
    assert.ok(events.some((e) => e.kind === 'cleanup.finished'));
  }
  const delivery = report.trace.find(
    (t) => t.caseId === 'events.delivery' && t.sampleId === 'payments',
  );
  const find = (kind) => delivery.events.find((e) => e.kind === kind);
  assert.equal(find('route.decision').fields.source, 'fixed-actions');
  assert.equal(find('receiver.accepted').fields.target, 'payments');
  assert.equal(find('receiver.accepted').fields.requestId, find('event.ingested').fields.requestId);
  assert.ok(find('observation.captured').seq < find('observation.final').seq);
  assert.doesNotMatch(
    JSON.stringify(report.trace),
    /R-42|juniper|Alice|authorization|expected|grader/,
  );
  assert.ok(report.trials.length > 0);
  assert.equal(report.counts.pass, report.trials.length);
  const delivered = report.metrics.find((m) => m.stage === 'event-delivery');
  assert.ok(delivered.TP > 0 && delivered.TN > 0);
  assert.ok(report.metrics.some((m) => m.scope === 'e2e' && m.stage === 'task' && m.TP));
  assert.ok(report.metrics.some((m) => m.stage === 'memory-recall' && m.TN));
});

test('public Event Judge uses a local provider and measures do, wait and record separately', async (t) => {
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const buffer of req) raw += buffer;
    const { questions, state } = JSON.parse(raw);
    const payments = JSON.stringify(state).includes('new payments callback interface draft');
    const answers = Object.fromEntries(
      Object.keys(questions).map((id, i) => [
        id,
        { type: 'choice', choice: (i === 0) === payments ? 'do' : 'record' },
      ]),
    );
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ answers }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const report = await suite(t, ['--stage', 'event-judge'], {
    HH_EVAL_JEV_URL: 'http://127.0.0.1:' + server.address().port + '/judge',
  });
  for (const { events } of report.trace) {
    assert.equal(events.filter((e) => e.kind === 'judge.question').length, 2);
    assert.equal(events.filter((e) => e.kind === 'judge.answer').length, 2);
    assert.equal(events.filter((e) => e.kind === 'judge.decision').length, 2);
  }
  assert.equal(report.metrics.find((m) => m.predicate === 'wait').precision, null);
  assert.ok(report.metrics.find((m) => m.predicate === 'do').TP > 0);
});

test('Event Judge loads Gemini Decisions from a local config without archiving its key', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-judge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'provider.json');
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { model, questions, input } = JSON.parse(raw);
    requests.push([model, typeof input, req.headers['x-goog-api-key']]);
    const payments = input.includes('new payments callback interface draft');
    const answers = Object.fromEntries(
      Object.keys(questions).map((id, i) => {
        if ('trash' in questions[id].criteria) {
          const keep = i === 0 || i === 3;
          return [
            id,
            {
              type: 'choice',
              choice: keep ? 'record' : 'trash',
              confidence: 1,
              probabilities: { record: Number(keep), trash: Number(!keep) },
            },
          ];
        }
        const act = (i === 0) === payments;
        return [
          id,
          {
            type: 'choice',
            choice: act ? 'do' : 'record',
            confidence: 1,
            probabilities: { do: Number(act), wait: 0, record: Number(!act) },
          },
        ];
      }),
    );
    res.end(
      JSON.stringify({ answers, usage: { total_input_tokens: 321, total_output_tokens: 0 } }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const token = 'local-judge-test-key';
  await writeFile(
    file,
    JSON.stringify({
      provider: 'gemini-decisions',
      token,
      endpoint: 'http://127.0.0.1:' + server.address().port + '/v1beta/decisions',
    }),
    { mode: 0o600 },
  );
  const report = await suite(t, ['--stage', 'event-judge'], { HH_EVAL_DECISION_CONFIG: file });
  const before = requests.length;
  assert.ok(before > 0);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(root, '../packages/memory/evals/decision-admission.mjs')],
    { env: { PATH: process.env.PATH, HH_EVAL_DECISION_CONFIG: file }, timeout: 30000 },
  );
  const { correct, total, elapsedMs, tokens } = JSON.parse(stdout);
  assert.equal(correct, 4);
  assert.equal(total, 4);
  assert.ok(elapsedMs >= 0);
  assert.deepEqual(tokens, { inputTokens: 321, outputTokens: 0 });
  assert.equal(requests.length, before + 1);
  for (const fields of requests) assert.deepEqual(fields, ['gemini-decision-2', 'string', token]);
  assert.ok(report.trace.every(({ events }) => events.some((e) => e.kind === 'judge.decision')));
  assert.ok(report.metrics.find((m) => m.predicate === 'do').TP > 0);
  assert.ok(!JSON.stringify(report).includes(token));
  assert.ok(!JSON.stringify(report).includes(file));
});

test('Main Goal adapter correlates the human turn and excludes unrelated usage', async (t) => {
  const { execute } = await import('../adapters/main-goal.mjs');
  let submitted = false;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const data of req) raw += data;
    const input = raw ? JSON.parse(raw) : null;
    const usage = { inputTokens: 21, outputTokens: 4 };
    const send = (value) => res.end(JSON.stringify(value));
    if (req.url.startsWith('/v1/goals?') && req.method === 'GET')
      return send({ items: submitted ? [{ goalId: 'new', title: 'R-42 release review' }] : [] });
    if (req.url === '/v1/chat/conversations/main' && req.method === 'POST')
      return send({ conversationId: 'thread' });
    if (req.url === '/v1/chat/conversations/thread/messages' && input?.text === 'Create a goal') {
      submitted = true;
      return send({ messages: [{ id: 'user', clientMessageId: input.clientMessageId }] });
    }
    if (req.url === '/v1/chat/conversations/thread')
      return send({
        runs: ['peer', 'user'].map((id) => ({
          trigger: { kind: 'human', messageId: id },
          status: 'succeeded',
          runId: id,
          toolCalls: 1,
          endedAt: new Date().toISOString(),
        })),
      });
    if (req.url === '/v1/chat/conversations/thread/runs/user')
      return send({
        conversationId: 'thread',
        runId: 'user',
        trigger: { kind: 'human', messageId: 'user' },
        endedAt: new Date().toISOString(),
        recalledMemories: [{ memoryId: 'note', excerpt: 'private' }],
        messages: [
          {
            seq: 1,
            id: 'a',
            role: 'assistant',
            content: [
              { type: 'tool_call', name: 'goals_create', callId: 'tc', arguments: 'private' },
            ],
          },
          {
            seq: 2,
            id: 'b',
            role: 'tool',
            content: [
              {
                type: 'tool_result',
                name: 'goals_create',
                callId: 'tc',
                isError: false,
                content: 'private',
              },
            ],
          },
        ],
      });
    if (req.url === '/v1/model-usage/operations')
      return send({
        hasMore: false,
        items: ['run:peer', 'run:user'].map((id) => ({
          id,
          usage,
          calls: [{ id: 'call', usage }],
        })),
      });
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const signal = new AbortController().signal;
  const events = [];
  const { observation, usage } = await execute(
    {
      url: 'http://127.0.0.1:' + server.address().port,
      token: 'fixture',
      profileId: 'local',
      signal,
    },
    { text: 'Create a goal' },
    {
      window: { deadlineMs: 2000, observeUntilMs: 2000 },
      signal,
      capture() {},
      trace: (kind, fields) => events.push({ kind, ...fields }),
    },
  );
  assert.doesNotMatch(JSON.stringify(events), /peer|private|fixture|Create a goal/);
  assert.equal(events.find((e) => e.kind === 'memory.injected').memoryId, 'note');
  assert.equal(events.find((e) => e.kind === 'tool.called').callId, 'tc');
  assert.equal(events.find((e) => e.kind === 'tool.result').status, 'ok');
  assert.equal(events.find((e) => e.kind === 'model.call').inputTokens, 21);
  assert.equal(events.find((e) => e.kind === 'run.detail').complete, true);
  assert.equal(observation.runId, 'user');
  assert.equal(observation.goals[0].goalId, 'new');
  assert.deepEqual(
    usage.operations.map((op) => op.id),
    ['run:user'],
  );
});
