import { cp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { petManifestSchema, petGrids, themeSchema, themeResources } from '@hi-harness/contracts';
import { assetContentDigest, validatePetAtlas } from '@hi-harness/plugin-sdk';
import { readPackageAsset } from '@hi-harness/fs';
import { distributionRoot } from '../dev/distribution.mjs';
import { root as workspaceRoot } from '../dev/workspaces.mjs';

export async function readEditionAssetPlugin(entry) {
  const root = join(distributionRoot, 'node_modules', entry.module);
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const exported = pkg.exports[entry.manifestExport];
  if (
    pkg.hhPlugin?.kind !== entry.kind ||
    typeof exported !== 'string' ||
    !/^\.\/[a-zA-Z0-9_-]+\.json$/.test(exported)
  )
    throw new Error('Asset plugin requires a public JSON manifest export');
  const manifest = (entry.kind === 'theme' ? themeSchema : petManifestSchema).parse(
    JSON.parse(
      await readPackageAsset(root, exported.slice(2)).then((bytes) =>
        Buffer.from(bytes).toString('utf8'),
      ),
    ),
  );
  const files = [];
  const grids =
    manifest.kind === 'theme'
      ? [...themeResources(manifest)].map((atlas) => ({ atlas }))
      : petGrids(manifest.pet);
  for (const grid of grids) {
    const bytes = await readPackageAsset(root, grid.atlas);
    if (manifest.kind === 'pet') validatePetAtlas(bytes, { ...manifest.pet, ...grid });
    files.push({ path: grid.atlas, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return {
    manifest,
    assets: '../node_modules/' + entry.module,
    files,
    contentDigest: assetContentDigest(manifest, files),
  };
}
export async function installEditionAssets(product) {
  const composition = JSON.parse(
    await readFile(join(distributionRoot, 'plugin-packages.json'), 'utf8'),
  );
  const additional = [];
  for (const entry of composition.packages.filter((item) => ['pet', 'theme'].includes(item.kind))) {
    const plugin = await readEditionAssetPlugin(entry);
    const packageRoot = join(distributionRoot, 'node_modules', entry.module);
    const pkg = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
    const destination = join(product, 'node_modules', entry.module);
    for (const asset of [
      'package.json',
      pkg.exports[entry.manifestExport].slice(2),
      ...plugin.files.map((file) => file.path),
    ]) {
      await mkdir(dirname(join(destination, asset)), { recursive: true });
      await cp(join(packageRoot, asset), join(destination, asset));
    }
    additional.push(entry.module);
  }
  return additional;
}

export async function prepareDefaultPet(available) {
  const composition = JSON.parse(
    await readFile(join(distributionRoot, 'plugin-packages.json'), 'utf8'),
  );
  const pets =
    available ??
    (await Promise.all(
      composition.packages.filter((entry) => entry.kind === 'pet').map(readEditionAssetPlugin),
    ));
  const defaultPet = pets.find((entry) => entry.manifest.id === composition.desktop?.defaultPetId);
  if (!defaultPet) throw new Error('Distribution must select a valid default Pet for Desktop');
  const { id, name, version, description, localization, translations, pet } = defaultPet.manifest;
  const publicPet = join(workspaceRoot, 'apps/desktop/public/hh-default-pet');
  await rm(publicPet, { recursive: true, force: true });
  for (const file of defaultPet.files) {
    const bytes = await readPackageAsset(
      join(distributionRoot, 'dist', defaultPet.assets),
      file.path,
    );
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256)
      throw new Error('Default Pet changed during build');
    await mkdir(dirname(join(publicPet, file.path)), { recursive: true });
    await writeFile(join(publicPet, file.path), bytes);
  }
  await writeFile(
    join(publicPet, 'pet.json'),
    JSON.stringify({
      id,
      name,
      version,
      description,
      localization,
      translations,
      definition: pet,
      status: 'available',
      files: defaultPet.files,
      contentDigest: defaultPet.contentDigest,
    }) + '\n',
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await prepareDefaultPet();
