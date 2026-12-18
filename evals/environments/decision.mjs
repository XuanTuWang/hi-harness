import { createJevDecisionProvider } from '@hi-harness/jev-client';
import { join } from 'node:path';
import { root } from '../core/files.mjs';

export async function configuredDecisionProvider(file) {
  const { installedPlugins, loadDecisionProvider } = await import('@hi-harness/runtime-service');
  const installed = await installedPlugins(
    join(root, '../distributions/public/dist/plugin-catalog.json'),
  );
  return loadDecisionProvider(file, {}, installed);
}

export async function open({ snapshot }) {
  const file = process.env.HH_EVAL_DECISION_CONFIG;
  if (file) return { snapshot, provider: await configuredDecisionProvider(file) };
  const endpoint = process.env.HH_EVAL_JEV_URL;
  if (!endpoint) return { unsupported: 'HH_EVAL_JEV_URL is required' };
  return { snapshot, provider: createJevDecisionProvider({ endpoint }) };
}
