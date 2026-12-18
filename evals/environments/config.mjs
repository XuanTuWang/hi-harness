import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { digest } from '../core/files.mjs';

// Keep credentials and local paths outside both plans. Each worker receives only
// the settings needed to acquire its own resources.
export async function configure(selected) {
  const metadata = {};
  if (
    process.env.HH_EVAL_RUNTIME_CONFIG &&
    selected.some((c) => c.environment.builder === 'main')
  ) {
    metadata.profile = process.env.HH_EVAL_PROFILE;
    metadata.runtimeConfigHash = digest(
      await readFile(resolve(process.env.HH_EVAL_RUNTIME_CONFIG)),
    );
  }
  const decisionConfig = process.env.HH_EVAL_DECISION_CONFIG;
  if (selected.some((c) => c.environment.builder === 'decision')) {
    if (decisionConfig)
      metadata.decisionConfigHash = digest(await readFile(resolve(decisionConfig)));
    else if (process.env.HH_EVAL_JEV_URL)
      metadata.decisionEndpointHash = digest(process.env.HH_EVAL_JEV_URL);
  }
  function environmentFor({ environment }) {
    if (environment.builder === 'main' && process.env.HH_EVAL_RUNTIME_CONFIG)
      return {
        HH_EVAL_PROFILE: process.env.HH_EVAL_PROFILE,
        HH_EVAL_RUNTIME_CONFIG: resolve(process.env.HH_EVAL_RUNTIME_CONFIG),
      };
    if (environment.builder === 'decision')
      return decisionConfig
        ? { HH_EVAL_DECISION_CONFIG: resolve(decisionConfig) }
        : { HH_EVAL_JEV_URL: process.env.HH_EVAL_JEV_URL };
    return {};
  }

  return { metadata, environmentFor };
}
