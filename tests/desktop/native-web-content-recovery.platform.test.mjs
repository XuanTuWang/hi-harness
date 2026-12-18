import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

test(
  'macOS WebContent recovery bounds reloads and preserves companion navigation',
  { skip: process.platform !== 'darwin', timeout: 60_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-web-content-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const binary = join(directory, 'web-content-check');
    const exec = promisify(execFile);
    await exec(
      'xcrun',
      [
        'swiftc',
        'apps/desktop/native/DesktopWebContentRecovery.swift',
        'apps/desktop/native/DesktopLocation.swift',
        'apps/desktop/native/CompanionState.swift',
        'apps/desktop/native/DesktopLanguage.swift',
        'apps/desktop/native/DesktopStorage.swift',
        'apps/desktop/native/DesktopEdition.swift',
        'apps/desktop/native/RuntimeLog.swift',
        'tests/desktop/native-web-content-recovery.swift',
        '-o',
        binary,
      ],
      { signal: t.signal },
    );
    for (const locale of ['en', 'zh-CN']) {
      const { stdout } = await exec(binary, ['-hh.desktop.language', locale], { signal: t.signal });
      assert.match(stdout, /Web content recovery passed/);
    }
  },
);
