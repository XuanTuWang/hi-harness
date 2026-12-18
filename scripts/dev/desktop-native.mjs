import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, realpath, rename, rm, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createRestartLoop,
  devSettings,
  handleShutdown,
  runCommand,
  startProcess,
  stopProcess,
  watchFiles,
  watchSources,
} from './watch.mjs';
import { editionSource, nativeChannels } from '../build/macos-distribution.mjs';
import { root } from './workspaces.mjs';
import { distribution, distributionRoot } from './distribution.mjs';
import { startMacApplication, assertMacApplicationStopped } from './macos-app.mjs';
import { desktopMode, desktopSource, desktopStateDirectory } from './desktop-options.mjs';

if (process.platform !== 'darwin') throw new Error('desktop:native:dev requires macOS');
const mode = desktopMode(process.argv.slice(2));
const log = (message) => console.info(`[desktop:native:dev] ${message}`);
const directory = join(root, '.runtime/desktop-dev');
const app = join(directory, 'HHDevelopment.app');
const staging = join(directory, 'staging/HHDevelopment.app');
const binary = 'Contents/MacOS/HHCollector';
const configFile = join(directory, 'desktop.json');
const hashFile = join(directory, 'native-build.sha256');
const tsc = join(root, 'node_modules/typescript/bin/tsc');
const nativeDirectories = ['apps/desktop/native'].map((path) => join(root, path));
const brandingSources = ['apps/desktop/public/hh-app-icon.png'].map((path) => join(root, path));
const nativeSources = [
  'apps/desktop/native/CollectorApp.swift',
  'apps/desktop/native/DesktopCollector.swift',
  'apps/desktop/native/CollectorQueue.swift',
  'apps/desktop/native/DesktopWindow.swift',
  'apps/desktop/native/DesktopWebContentRecovery.swift',
  'apps/desktop/native/DesktopLanguage.swift',
  'apps/desktop/native/DesktopAttachments.swift',
  'apps/desktop/native/CompanionState.swift',
  'apps/desktop/native/CompanionUsage.swift',
  'apps/desktop/native/DesktopCompanion.swift',
  'apps/desktop/native/CompanionView.swift',
  'apps/desktop/native/CompanionSprite.swift',
  'apps/desktop/native/PetDefinition.swift',
  'apps/desktop/native/DesktopPets.swift',
  'apps/desktop/public/hh-companion-still.png',
  'apps/desktop/native/DesktopIdentity.swift',
  'apps/desktop/native/DesktopAccounts.swift',
  'apps/desktop/native/DesktopSync.swift',
  'apps/desktop/native/DesktopLocation.swift',
  'apps/desktop/native/DesktopCommand.swift',
  'apps/desktop/native/BundledRuntime.swift',
  'apps/desktop/native/RuntimeLog.swift',
  'apps/desktop/native/DesktopStorage.swift',
  'apps/desktop/native/InstalledSetup.swift',
  'apps/desktop/native/DesktopUpdates.swift',
  'apps/desktop/native/EgoLiteInstaller.swift',
  'apps/desktop/native/NotificationSource.swift',
  'apps/desktop/native/NotificationSubscriptions.swift',
  'scripts/build/macos-collector.mjs',
].map((path) => join(root, path));
const catalogFile = join(distributionRoot, 'dist/plugin-catalog.json');
nativeSources.push(catalogFile, editionSource, ...nativeChannels.map((channel) => channel.source));
nativeDirectories.push(...nativeChannels.map((channel) => dirname(channel.source)));
nativeSources.push(...brandingSources);
let vite;
let compiler;
let closeConfigWatch = () => {};
let closeSourceWatch = () => {};
let stopped = false;
let stagedHash;
let connection;
let source;
let stateDirectory;
let channelDirectories;
let connectionDigest;
let catalogDigest;
let devEnvironmentSnapshotPath;
let writePrivateTextFile;
let codexIsolation;
let energyPidFile;

const loop = createRestartLoop({
  log,
  async build() {
    const settings = await devSettings();
    energyPidFile = settings.runtimeStateFile + '.energy-pid';
    devEnvironmentSnapshotPath = join(
      settings.configDirectory,
      '.runtime/desktop-environment.json',
    );
    codexIsolation = undefined;
    const runtimeDirectory = join(root, '.runtime');
    if (
      process.env.HH_DEV_OWNS_RUNTIME === '1' &&
      settings.runtimeFile?.startsWith(runtimeDirectory + '/')
    ) {
      const localDirectory = await realpath(runtimeDirectory);
      const profileFile = await realpath(settings.runtimeFile).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (profileFile?.startsWith(localDirectory + '/')) {
        codexIsolation = {
          profileFile,
          runtimeStateFile: settings.runtimeStateFile,
          codexHome: join(localDirectory, 'codex-home'),
          canSetIsolation: !process.env.CODEX_HOME,
        };
      }
    }
    closeConfigWatch();
    closeConfigWatch = watchFiles(
      [
        ...settings.files,
        settings.connectionFile,
        catalogFile,
        ...brandingSources,
        join(root, 'scripts/build/macos-collector.mjs'),
      ],
      async (file) => {
        // The Runtime watcher applies Profile changes. Keep the window and its
        // pending switch open unless the connection itself changes.
        if (codexIsolation && file === settings.runtimeFile) return;
        if (file === settings.connectionFile || file === catalogFile) {
          try {
            const digest = createHash('sha256')
              .update(await readFile(file))
              .digest('hex');
            if (digest === (file === catalogFile ? catalogDigest : connectionDigest)) return;
          } catch {
            /* The next build reports a missing/replaced connection or catalog. */
          }
        }
        loop.request();
      },
    );
    try {
      source = await desktopSource(settings, mode);
    } catch (error) {
      const code = [
        'desktop_ingestion_configuration_required',
        'desktop_macos_source_required',
      ].includes(error.message)
        ? error.message
        : 'invalid_configuration';
      log(
        `采集配置未就绪（${code}）；配置 hh.json 的 ingestionConfigPath 和 macos 来源，或使用 --chat-only。`,
      );
      return false;
    }
    const text = await readFile(settings.connectionFile, 'utf8');
    connection = JSON.parse(text);
    const url = new URL(connection.url);
    if (
      url.protocol !== 'http:' ||
      !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username ||
      url.password ||
      typeof connection.token !== 'string' ||
      connection.token.length < 16 ||
      (connection.agentId !== undefined && !/^[A-Za-z0-9_.:-]{1,160}$/.test(connection.agentId))
    )
      throw new Error('invalid_desktop_connection');
    stateDirectory = desktopStateDirectory(directory, connection, source);
    const ingestion = settings.ingestionFile
      ? JSON.parse(await readFile(settings.ingestionFile, 'utf8'))
      : {};
    channelDirectories = Object.fromEntries(
      nativeChannels
        .filter(({ id }) => ingestion[id]?.directory)
        .map(({ id }) => [id, resolve(dirname(settings.ingestionFile), ingestion[id].directory)]),
    );
    connectionDigest = createHash('sha256').update(text).digest('hex');
    const hash = createHash('sha256');
    for (const file of nativeSources) {
      const content = await readFile(file);
      hash.update(content);
      if (file === catalogFile) catalogDigest = createHash('sha256').update(content).digest('hex');
    }
    const digest = hash.digest('hex');
    try {
      await access(join(app, binary));
      if ((await readFile(hashFile, 'utf8')).trim() === digest) {
        stagedHash = undefined;
        return true;
      }
    } catch {
      /* First build or manually removed development bundle. */
    }
    log('编译 Swift 开发壳；前端资源直接由 Vite 提供。');
    if (
      !(await runCommand(process.execPath, [
        'scripts/build/macos-collector.mjs',
        staging,
        '-',
        '--development',
        '--dev-server',
      ]))
    )
      return false;
    stagedHash = digest;
    return true;
  },
  async start() {
    try {
      await assertMacApplicationStopped(app);
    } catch (error) {
      log('HHDevelopment 已在运行，请退出旧窗口后重新启动本命令。');
      throw error;
    }
    if (stagedHash) {
      await rm(app, { recursive: true, force: true });
      await rename(staging, app);
      await writePrivateTextFile(hashFile, stagedHash);
    }
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
    for (const [id, channelDirectory] of Object.entries(channelDirectories)) {
      if (channelDirectory === join(stateDirectory, id)) continue;
      // 首次升级开发环境时沿用原生窗口已有的会话。
      try {
        await access(channelDirectory);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        try {
          await rename(join(stateDirectory, id), channelDirectory);
        } catch (moveError) {
          if (moveError.code !== 'ENOENT') throw moveError;
        }
      }
    }
    await writePrivateTextFile(
      configFile,
      JSON.stringify({
        url: connection.url,
        token: connection.token,
        ...(connection.agentId === undefined ? {} : { agentId: connection.agentId }),
        ...source,
        devEnvironmentSnapshotPath,
        channelDirectories,
        ...(codexIsolation ? { devCodexIsolation: codexIsolation } : {}),

        queuePath: join(stateDirectory, 'queue.sqlite'),
        statusPath: join(stateDirectory, 'status.json'),
        controlPath: join(stateDirectory, 'control'),
      }),
    );
    await writePrivateTextFile(join(stateDirectory, 'control'), 'run');
    await rm(join(stateDirectory, 'status.json'), { force: true });
    log(
      `打开 macOS 窗口（${mode === 'collect' ? '默认采集' : '仅主聊'}）；React/CSS 热更新，Swift 修改后自动重启窗口。`,
    );
    try {
      const launched = await startMacApplication(app, [
        '--config',
        configFile,
        mode === 'collect' ? '--ui' : '--chat-only',
        '--dev-url',
        'http://127.0.0.1:4318',
      ]);
      // The development Runtime and native window are sibling processes.
      if (energyPidFile) {
        await writePrivateTextFile(energyPidFile, String(launched.pid)).catch((error) => {
          log(`Could not share the development window PID for local diagnostics: ${error.message}`);
        });
      }
      return launched;
    } catch (error) {
      log(
        error.message === 'desktop_already_running'
          ? 'HHDevelopment 已在运行，请先退出旧窗口，再保存配置或重新启动本命令。'
          : 'macOS 应用启动失败，请检查本机图形会话。',
      );
      throw error;
    }
  },
});

async function close() {
  stopped = true;
  closeConfigWatch();
  closeSourceWatch();
  await Promise.allSettled([loop.close(), stopProcess(compiler, log), vite?.close()]);
  closeConfigWatch();
  closeSourceWatch();
}
handleShutdown(close);
try {
  if (
    !(await runCommand(process.execPath, ['scripts/build/harness-adapter.mjs', '--compile'])) ||
    !(await runCommand(process.execPath, [tsc, '--build', 'apps/desktop']))
  )
    throw new Error('desktop_build_failed');
  if (!stopped) {
    ({ writePrivateTextFile } = await import('../../packages/fs/dist/index.js'));
    await mkdir(directory, { recursive: true });
    const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
    const { createServer } = await import(pathToFileURL(require.resolve('vite')).href);
    // Native authentication stays in Swift. Do not expose a browser API proxy.
    process.env.HH_DESKTOP_NATIVE_DEV = '1';
    vite = await createServer({
      root: join(root, 'apps/desktop'),
      configFile: join(root, 'apps/desktop/vite.config.ts'),
    });
    await vite.listen();
    compiler = startProcess(process.execPath, [
      tsc,
      '--build',
      'apps/desktop',
      '--watch',
      '--preserveWatchOutput',
    ]);
    closeSourceWatch = watchSources(
      nativeDirectories,
      () => loop.request(),
      (file) => file.endsWith('.swift'),
    );
    const settings = await devSettings();
    closeConfigWatch = watchFiles(
      [
        ...settings.files,
        settings.connectionFile,
        catalogFile,
        ...brandingSources,
        join(root, 'scripts/build/macos-collector.mjs'),
      ],
      () => loop.request(),
    );
    log('Vite 就绪：http://127.0.0.1:4318；Ctrl+C 停止窗口、Vite 和编译监听。');
    loop.request();
  }
} catch {
  console.error(
    '[desktop:native:dev] 启动失败；确认 Runtime Service 已生成连接文件、4318 端口空闲且已安装 Xcode Command Line Tools。',
  );
  process.exitCode = 1;
  await close();
}
// A signal can arrive while the initial compiler or Vite startup is awaiting.
if (stopped) await close();
