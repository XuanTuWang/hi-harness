import type { ThemeCatalogItem, ThemePreferences } from '@hi-harness/contracts';
import { transferArchive } from '../../host/asset-archive.js';
import { desktopIdentity } from '../../host/account-client.js';

import {
  withWallpaper,
  chatWallpaper,
  themeResources,
  standard,
  themeSchema,
  type ThemePluginManifest,
} from './theme.js';

export type PersonalColors = NonNullable<ThemePluginManifest['appearance']>;
export const themeColors: PersonalColors = { accent: 'theme', mainChatCardColor: 'default' };
export type Skin = {
  theme: ThemePluginManifest;
  files: Record<string, Blob>;
  source?: Skin;
  item?: ThemeCatalogItem;
};
export const initialSkin: Skin = { theme: standard, files: {} };
const reduced = globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)');
reduced?.addEventListener('change', () => {
  releaseImages([]);
  document.dispatchEvent(new Event('hh-theme-change'));
});

// Decode one frame only for reduced motion. Keep the original file for export.
async function stillFrame(blob: Blob) {
  const frame = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  canvas.getContext('2d')!.drawImage(frame, 0, 0);
  frame.close();
  canvas.toBlob((image) => {
    if (!image || localUrls.get(blob) !== '') return;
    localUrls.set(blob, URL.createObjectURL(image));
    document.dispatchEvent(new Event('hh-theme-change'));
  });
}
export function assetUrl(skin: Skin, path: string) {
  const blob = skin.files[path];
  if (!blob) return;
  let url = localUrls.get(blob);
  if (url === undefined) {
    if (reduced?.matches && (blob.type === 'image/webp' || blob.type === 'image/gif')) {
      localUrls.set(blob, '');
      void stillFrame(blob).catch(() => {
        /* Leave the wallpaper hidden if the decoder fails. */
      });
      return;
    }
    url = URL.createObjectURL(blob);
    localUrls.set(blob, url);
  }
  return url;
}
const localUrls = new Map<Blob, string>();
export function releaseImages(keep: Skin[]) {
  const live = new Set(keep.flatMap((s) => Object.values(s.files)));
  for (const [file, url] of localUrls)
    if (!live.has(file)) {
      URL.revokeObjectURL(url);
      localUrls.delete(file);
    }
}

export function customWallpaper(skin: Skin, mode: 'light' | 'dark', image: Blob): Skin {
  const source = skin.source ?? skin;
  const ext = image.type.split('/')[1];
  let path = 'assets/custom-' + mode + '.' + ext;
  for (let i = 1; source.files[path]; i++) path = 'assets/custom-' + mode + '-' + i + '.' + ext;
  const theme = withWallpaper(skin.theme, mode, {
    ...chatWallpaper(skin.theme, mode),
    image: path,
  });
  return { ...skin, source, theme, files: { ...skin.files, [path]: image } };
}
export async function saveOverrides(skin: Skin, identity: string | null) {
  const { item, source, theme } = skin;
  if (!item) throw new Error('theme_unavailable');
  const patch: ThemePreferences = { id: theme.id, contentDigest: item.contentDigest };
  const files: Skin['files'] = {};
  if (source) {
    for (const mode of ['light', 'dark'] as const) {
      const layer = theme[mode]?.backgrounds?.chat;
      if (
        layer === undefined ||
        JSON.stringify(layer) === JSON.stringify(source.theme[mode]?.backgrounds?.chat)
      )
        continue;
      patch[mode] = layer;
      if (layer && !source.files[layer.image]) files[layer.image] = skin.files[layer.image]!;
    }
    if (source.theme.decorations && !theme.decorations) patch.hideDecoration = true;
    const original = source.theme.appearance ?? themeColors;
    const colors = theme.appearance ?? themeColors;
    if (
      colors.accent !== original.accent ||
      colors.mainChatCardColor !== original.mainChatCardColor
    )
      patch.colors = colors;
  }
  const { packPreferences } = await import('./archive.js');
  const bytes = await packPreferences(patch, files);
  checkSession(identity);
  await transferArchive('theme', 'preferences', bytes);
  if (!source) return skin;
  if (
    !patch.colors &&
    !patch.hideDecoration &&
    patch.light === undefined &&
    patch.dark === undefined
  )
    return source;
  return { ...skin, files: { ...source.files, ...files } };
}
async function withOverrides(source: Skin, identity: string | null): Promise<Skin> {
  const { contentDigest } = source.item!;
  checkSession(identity);
  const response = await transferArchive(
    'theme',
    source.theme.id + '/preferences',
    JSON.stringify({ contentDigest }),
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  checkSession(identity);
  if (!bytes.length) return source;
  const { readPreferences } = await import('./archive.js');
  const saved = await readPreferences(bytes, source).catch(() => undefined);
  if (!saved) return source;
  const { settings, files } = saved;
  let theme = { ...source.theme };
  for (const mode of ['light', 'dark'] as const)
    if (settings[mode] !== undefined) theme = withWallpaper(theme, mode, settings[mode]);
  if (settings.colors) theme.appearance = settings.colors;
  if (settings.hideDecoration) delete theme.decorations;
  return { ...source, source, theme, files: { ...source.files, ...files } };
}
function checkSession(identity: string | null) {
  if (!identity || identity !== desktopIdentity()) throw new Error('identity_changed');
}
export async function installSkin(skin: Skin, identity: string | null): Promise<Skin> {
  const { packSkin } = await import('./archive.js');
  const bytes = await packSkin(skin);
  checkSession(identity);
  const response = await transferArchive('theme', 'import', bytes, 'none');
  const item: ThemeCatalogItem = await response.json();
  checkSession(identity);
  return { ...skin, item };
}
export async function removeSkin(item: ThemeCatalogItem, confirmed: Skin['item']) {
  if (item !== confirmed) throw new Error('theme_changed');
  if (item.builtin) throw new Error('reserved_theme');
  const { client } = await import('../../host/chat-client.js');
  await client.deleteTheme(item.manifest.id, item.contentDigest);
}
export async function loadItem(item: ThemeCatalogItem, identity: string | null) {
  const key = JSON.stringify([identity, item.manifest.id, item.contentDigest]);
  const existing = inflight.get(key);
  if (existing) return existing;
  const request = fetchItem(item, identity);
  inflight.set(key, request);
  try {
    return await request;
  } finally {
    inflight.delete(key);
  }
}
const inflight = new Map<string, Promise<Skin>>();
async function fetchItem(item: ThemeCatalogItem, identity: string | null) {
  checkSession(identity);
  if (!themeResources(item.manifest).size) {
    const theme = themeSchema.parse(item.manifest);
    return withOverrides({ theme, files: {}, item }, identity);
  }
  const response = await transferArchive(
    'theme',
    item.manifest.id + '/export',
    JSON.stringify({ contentDigest: item.contentDigest }),
  );
  const { readPackage } = await import('./archive.js');
  const data = await readPackage(new File([await response.blob()], 'theme.zip'));
  checkSession(identity);
  if (data.theme.id !== item.manifest.id) throw new Error('invalid_theme');
  return withOverrides({ ...data, item }, identity);
}
