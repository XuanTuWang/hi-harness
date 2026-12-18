import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { themeResources } from '../../packages/contracts/dist/index.js';
import { distributionRoot } from '../../scripts/dev/distribution.mjs';

test('the built catalog matches the selected plugin packages', async () => {
  const configured = JSON.parse(
    await readFile(join(distributionRoot, 'plugin-packages.json'), 'utf8'),
  );
  const catalog = JSON.parse(
    await readFile(join(distributionRoot, 'dist/plugin-catalog.json'), 'utf8'),
  );
  assert.ok(catalog.plugins.length > 0);
  const modules = new Set(configured.packages.map((p) => p.module));
  for (const entry of catalog.plugins) {
    if (entry.module) {
      const name = entry.module.match(/^\.\.\/node_modules\/(@[^/]+\/[^/]+)\//)?.[1];
      assert.ok(modules.has(name), entry.module);
    } else {
      const pkg = configured.packages.find((p) => entry.assets === '../node_modules/' + p.module);
      assert.equal(pkg?.kind, entry.manifest.kind);
      if (entry.manifest.kind === 'theme') {
        assert.deepEqual(
          new Set(entry.files.map((file) => file.path)),
          themeResources(entry.manifest),
        );
      } else {
        assert.equal(entry.manifest.kind, 'pet');
        assert.ok(entry.files.length);
      }
    }
  }
});

test('skill sync and source operations require a registered distribution source', async () => {
  const { routeRuntime } = await import('../../packages/gateway/dist/runtime-routes.js');
  const calls = [];
  const source = {
    id: 'example',
    sync: async (ctx) => {
      calls.push(ctx);
      return { updated: [] };
    },
  };
  const context = { scope: { tenantId: 't', accountId: 'a', agentId: 'agent' } };
  const response = { writeHead() {}, end() {} };
  const route = (syncedSource, url, method, body = {}) =>
    routeRuntime(
      { skills: { syncedSource } },
      context,
      new URL(url, 'http://localhost'),
      { method },
      response,
      async () => body,
    );
  assert.equal(await route(undefined, '/v1/skills/example-sync', 'POST'), false);
  assert.equal(await route(source, '/v1/skills/other-sync', 'POST'), false);
  assert.deepEqual(calls, []);
  assert.equal(await route(source, '/v1/skills/example-sync', 'POST'), true);
  assert.deepEqual(calls, [context]);
  await assert.rejects(route(undefined, '/v1/skills/test?source=example', 'GET'), /invalid_input/);
  await assert.rejects(
    route(undefined, '/v1/skills/test/delete', 'POST', { source: 'example' }),
    /invalid_input/,
  );
  await assert.rejects(
    route(source, '/v1/skills/test/delete', 'POST', { source: 'builtin' }),
    /invalid_input/,
  );
});
