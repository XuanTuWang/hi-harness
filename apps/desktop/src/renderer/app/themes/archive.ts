import { desktopIdentity } from '../../host/account-client.js';
import { desktopBridge } from '../../host/desktop-bridge.js';
import { Unzip, UnzipInflate, strToU8, zipSync } from 'fflate';
import type { Skin } from './catalog.js';
import { themeResources, themeSchema } from './theme.js';

import {
  themeImagePath,
  themePreferencesSchema,
  type ThemePreferences,
  themeImageType,
  themeMaxImages,
  validThemeDimensions,
  themeZipMaxBytes as limit,
} from '@hi-harness/contracts';
export class InvalidThemeImage extends Error {}
function invalid(): never {
  throw new Error('Invalid theme package');
}
export async function validateImage(file: Blob) {
  if (!file.size || file.size > limit) invalid();
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const type = themeImageType(bytes) ?? invalid();
  const blob = file.slice(0, file.size, 'image/' + type);
  const img = new Image();
  const url = URL.createObjectURL(blob);
  try {
    img.src = url;
    await img.decode();
    if (!validThemeDimensions(img.naturalWidth, img.naturalHeight)) invalid();
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function unpack(data: Uint8Array, manifest = 'theme.json') {
  const files = new Map<string, Blob>();
  let remaining = limit;
  const archive = new Unzip((entry) => {
    const name = entry.name;
    if (
      files.has(name) ||
      files.size >= themeMaxImages + 1 ||
      !(name === manifest || themeImagePath.test(name))
    )
      invalid();
    const chunks: Blob[] = [];
    files.set(name, new Blob());
    entry.ondata = (error, bytes, done) => {
      remaining -= bytes.length;
      if (error || remaining < 0) invalid();
      chunks.push(new Blob([bytes.slice()]));
      if (done) files.set(name, new Blob(chunks));
    };
    entry.start();
  });
  archive.register(UnzipInflate);
  for (let i = 0; i < data.length; i += 4096)
    archive.push(data.subarray(i, i + 4096), i + 4096 >= data.length);
  return files;
}

export async function readPackage(file: File): Promise<Skin> {
  if (file.size > limit) invalid();
  const entries = /\.json$/i.test(file.name)
    ? new Map([['theme.json', file as Blob]])
    : unpack(new Uint8Array(await file.arrayBuffer()));
  const manifest = entries.get('theme.json');
  if (!manifest || manifest.size > 65536) invalid();
  const theme = themeSchema.parse(JSON.parse(await manifest.text()));
  const paths = themeResources(theme);
  if (entries.size !== paths.size + 1) invalid();
  const files: Skin['files'] = {};
  for (const path of paths) {
    try {
      files[path] = await validateImage(entries.get(path) ?? invalid());
    } catch {
      throw new InvalidThemeImage();
    }
  }
  return { theme, files };
}

export async function packSkin({ theme, files }: Skin) {
  return pack('theme.json', theme, themeResources(theme), files);
}
export function packPreferences(settings: ThemePreferences, files: Skin['files']) {
  return pack('preferences.json', settings, Object.keys(files), files);
}
export async function readPreferences(bytes: Uint8Array, source: Skin) {
  const entries = unpack(bytes, 'preferences.json');
  const manifest = entries.get('preferences.json');
  if (!manifest || manifest.size > 65536) invalid();
  const settings = themePreferencesSchema.parse(JSON.parse(await manifest.text()));
  if (settings.id !== source.theme.id || settings.contentDigest !== source.item?.contentDigest)
    return;
  const files: Skin['files'] = {};
  for (const layer of [settings.light, settings.dark]) {
    if (layer && !source.files[layer.image])
      files[layer.image] = await validateImage(entries.get(layer.image) ?? invalid());
  }
  return { settings, files };
}
async function pack(
  name: string,
  manifest: unknown,
  paths: Iterable<string>,
  files: Skin['files'],
) {
  const entries: Record<string, Uint8Array> = {
    [name]: strToU8(JSON.stringify(manifest, null, 2)),
  };
  let size = entries[name]!.length;
  if (size > 65536) invalid();
  for (const path of paths) {
    const blob = files[path];
    if (!blob?.size) invalid();
    size += blob.size;
    if (size > limit) invalid();
    entries[path] = new Uint8Array(await blob.arrayBuffer());
  }
  const bytes = zipSync(entries, { level: 0 });
  if (bytes.length > limit) invalid();
  return bytes.slice();
}
export async function downloadSkin(skin: Skin) {
  const theme = { ...skin.theme, id: skin.theme.id.slice(0, 50) + '-' + Date.now() };
  const file = new Blob([await packSkin({ ...skin, theme })], { type: 'application/zip' });
  const bridge = desktopBridge();
  if (bridge) {
    const archive = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]!);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    await bridge.postMessage({
      method: 'themeExport',
      identity: desktopIdentity(),
      id: theme.id,
      archive,
    });
    return;
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = theme.id + '.zip';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
