import { readFile, writeFile, cp, readdir, realpath, rm, mkdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { distributionRoot } from '../dev/distribution.mjs';
import { prepareDefaultPet, readEditionAssetPlugin } from './desktop-assets.mjs';

const runtimeOnly = process.argv[2] === '--runtime';

function resolveSafeRelative(baseDir, relPath, label) {
  if (typeof relPath !== 'string' || !relPath || isAbsolute(relPath)) {
    throw new Error(`Invalid ${label} path: ${String(relPath)}`);
  }
  const target = resolve(baseDir, relPath);
  const rel = relative(baseDir, target);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label} path escapes package root: ${relPath}`);
  }
  return target;
}

const app = distributionRoot;
const output = runtimeOnly ? process.argv[3] : join(app, 'dist/plugin-catalog.json');
const composition = JSON.parse(await readFile(join(app, 'plugin-packages.json'), 'utf8'));
const appPkg = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
if (appPkg.hhPrepareAssets) await import(pathToFileURL(join(app, appPkg.hhPrepareAssets)).href);

const packages = [...composition.packages];
const listedModules = new Set(packages.map((entry) => entry.module));
// Discover any storage plugins declared in distribution dependencies that were not listed explicitly.
for (const depName of Object.keys(appPkg.dependencies ?? {})) {
  if (listedModules.has(depName)) continue;
  const depPkgPath = join(app, 'node_modules', depName, 'package.json');
  let depPkg;
  try {
    depPkg = JSON.parse(await readFile(depPkgPath, 'utf8'));
  } catch {
    continue;
  }
  if (depPkg.hhPlugin?.kind === 'storage') {
    packages.push({
      module: depName,
      export: depPkg.hhPlugin.export ?? 'default',
    });
    listedModules.add(depName);
  }
}

const plugins = [];
for (const entry of packages) {
  const root = join(app, 'node_modules', entry.module);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  if (['pet', 'theme'].includes(entry.kind)) {
    plugins.push(await readEditionAssetPlugin(entry));
    continue;
  }
  const declaredUi = pkg.hhPlugin?.ui;
  const ui =
    declaredUi?.ownerExport && declaredUi.ownerExport !== entry.export ? undefined : declaredUi;
  const main = join(root, pkg.exports['.'].import);
  const distDir = dirname(main);
  if (Array.isArray(pkg.hhPlugin?.workers)) {
    for (const worker of pkg.hhPlugin.workers) {
      const workerEntry = typeof worker === 'string' ? worker : worker?.entry;
      const workerOut =
        typeof worker === 'string' ? worker.replace(/\.ts$/, '.js') : (worker?.out ?? workerEntry);
      const sourcePath = resolveSafeRelative(root, workerEntry, 'plugin worker entry');
      const targetPath = resolveSafeRelative(distDir, workerOut, 'plugin worker output');
      await mkdir(dirname(targetPath), { recursive: true });
      if (sourcePath.endsWith('.ts')) {
        await build({
          entryPoints: [sourcePath],
          outfile: targetPath,
          format: 'esm',
          bundle: true,
          platform: 'node',
          packages: 'external',
          target: 'es2022',
        });
      } else {
        await cp(sourcePath, targetPath);
      }
    }
  }
  if (Array.isArray(pkg.hhPlugin?.files)) {
    for (const asset of pkg.hhPlugin.files) {
      const sourcePath = resolveSafeRelative(root, asset, 'plugin asset');
      const targetPath = resolveSafeRelative(distDir, asset, 'plugin asset output');
      await mkdir(dirname(targetPath), { recursive: true });
      await cp(sourcePath, targetPath, { recursive: true });
    }
  }
  const module = await import(pathToFileURL(main).href);
  const values = Array.isArray(module[entry.export])
    ? module[entry.export]
    : [module[entry.export]];
  for (const value of values) {
    const manifest = structuredClone(entry.manifest ? module[entry.manifest] : value.manifest);
    if (!manifest) throw new Error('Missing plugin manifest: ' + entry.module);
    if (pkg.hhPlugin?.kind === 'storage' && manifest.kind !== 'storage') {
      throw new Error('Storage plugin manifest kind mismatch: ' + entry.module);
    }
    if (ui) {
      await rm(join(dirname(main), 'ui'), { recursive: true, force: true });
      await cp(join(root, 'ui'), join(dirname(main), 'ui'), { recursive: true });
      const output = join(dirname(main), 'ui');
      if (ui.bundleDesktop) {
        if (
          !/^[a-zA-Z0-9_-]+\.tsx$/.test(ui.bundleDesktop) ||
          !/^[a-zA-Z0-9_-]+\.js$/.test(ui.entries.desktop)
        )
          throw Error('Invalid desktop bundle entry');
        await build({
          entryPoints: [join(root, 'ui-src', ui.bundleDesktop)],
          outfile: join(output, ui.entries.desktop),
          format: 'esm',
          bundle: true,
          platform: 'browser',
          jsx: 'automatic',
          target: 'es2022',
          minify: true,
          define: { 'process.env.NODE_ENV': '"production"' },
        });
      }
      for (const filename of ui.promptModules ?? []) {
        if (!/^[a-z0-9-]+\.v[0-9.]+\.md$/.test(filename) || !/^[a-z][a-z0-9-]*$/.test(manifest.id))
          throw Error('Invalid private prompt module');
        const source = join(root, 'prompts', filename);
        const prompt = (await readFile(source, 'utf8')).trim();
        await writeFile(
          join(output, filename.replace(/\.md$/, '.js')),
          'export default ' + JSON.stringify(prompt) + ';\n',
          { flag: 'wx' },
        );
      }
      const files = [];
      async function collect(directory, prefix = '') {
        for (const item of await readdir(directory, { withFileTypes: true })) {
          const name = prefix + item.name;
          if (item.isDirectory()) await collect(join(directory, item.name), name + '/');
          else if (item.isFile()) {
            const bytes = await readFile(join(directory, item.name));
            files.push({ path: name, sha256: createHash('sha256').update(bytes).digest('hex') });
          } else throw new Error('Plugin UI assets must be regular files');
        }
      }
      await collect(output);
      files.sort((a, b) => a.path.localeCompare(b.path));
      const {
        ownerExport: _ownerExport,
        bundleDesktop: _bundleDesktop,
        promptModules: _promptModules,
        ...definition
      } = ui;
      manifest.ui = { ...definition, files };
    }
    plugins.push({
      manifest,
      module:
        '../node_modules/' + entry.module + '/' + pkg.exports['.'].import.replace(/^\.\//, ''),
      export: entry.export,
      ...(manifest.kind === 'extension' && value.tools ? { tools: value.tools } : {}),
      ...(manifest.kind === 'channel' ? { configurationKey: value.id } : {}),
      ...(manifest.kind === 'channel' && value.configurationOptional
        ? { configurationOptional: true }
        : {}),
      ...(manifest.kind === 'channel' && value.desktop ? { desktopSetup: true } : {}),
      ...(manifest.kind === 'decision' && value.desktop ? { desktopDecision: value.desktop } : {}),
      ...(entry.defaults ? { defaults: entry.defaults } : {}),
      ...(entry.grants ? { grants: entry.grants } : {}),
      ...(entry.storageCollections ? { storageCollections: entry.storageCollections } : {}),
      ...(ui ? { assets: './ui' } : {}),
    });
  }
}
if (new Set(plugins.map((entry) => entry.manifest.id)).size !== plugins.length)
  throw new Error('Duplicate installed plugin ID');
if (
  (!runtimeOnly || composition.desktop?.defaultPetId) &&
  !plugins.some(
    (entry) =>
      entry.manifest.kind === 'pet' && entry.manifest.id === composition.desktop?.defaultPetId,
  )
)
  throw new Error('Distribution must select a valid default Pet');
await mkdir(dirname(output), { recursive: true });
await writeFile(
  output,
  JSON.stringify({ version: 1, desktop: composition.desktop, plugins }, null, 2) + '\n',
);
console.info('Installed plugin catalog built: ' + plugins.length);

if (!runtimeOnly) {
  const distDir = dirname(output);
  await writeFile(
    join(distDir, 'bundled-plugin-catalog.txt'),
    relative(await realpath(distDir), await realpath(output)).replaceAll('\\', '/') + '\n',
  );
  await prepareDefaultPet(plugins);
}
