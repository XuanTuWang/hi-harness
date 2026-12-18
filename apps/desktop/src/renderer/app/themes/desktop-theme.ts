import { desktopIdentity } from '../../host/account-client.js';
import type { ThemeCatalogItem } from '@hi-harness/contracts';
import { useSyncExternalStore } from 'react';
import {
  saveOverrides,
  releaseImages,
  assetUrl,
  initialSkin,
  loadItem,
  type Skin,
} from './catalog.js';
import { appearance, updateAppearance } from './preferences.js';
import { defaultThemeId, chatWallpaper, singleMode, type Mode } from './theme.js';

let active = initialSkin;
let preview: Skin | undefined;
export function selectedMode() {
  const skin = selected();
  return singleMode((skin.source ?? skin).theme) ?? appearance().mode;
}
let revision = 0;
export function current() {
  return active;
}
export function selected() {
  return preview ?? active;
}
function subscribeSelection(listener: () => void) {
  document.addEventListener('hh-theme-change', listener);
  return () => document.removeEventListener('hh-theme-change', listener);
}
export function useSelectedSkin() {
  return useSyncExternalStore(subscribeSelection, selected);
}
export function previewTheme(skin?: Skin) {
  preview = skin;
  document.dispatchEvent(new Event('hh-theme-change'));
}
// Commit rapid edits in order. A failed write reveals the last successful
// snapshot without undoing a newer edit or switching back to an old theme.
let writes = Promise.resolve();
export function personalize(skin: Skin) {
  const ticket = revision;
  const identity = desktopIdentity();
  if (preview !== skin) previewTheme(skin);
  const write = writes.then(() => saveOverrides(skin, identity));
  writes = write.then(
    () => {},
    () => {},
  );
  return write
    .then((saved) => {
      if (ticket === revision) active = saved;
    })
    .finally(() => {
      if (preview === skin) previewTheme();
      releaseImages([active, selected()]);
    });
}
type CatalogView = { items: ThemeCatalogItem[]; failed: boolean };
const empty: CatalogView = { items: [], failed: false };
let view = empty;

const listeners = new Set<() => void>();
function subscribeCatalog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function showCatalog(next: CatalogView) {
  view = next;
  for (const listener of listeners) listener();
}

export function useThemeCatalog() {
  return useSyncExternalStore(subscribeCatalog, () => view);
}
type ThemeSession = {
  reload: () => Promise<void>;
  change: (action: () => Promise<unknown>, prepared?: Skin) => Promise<void>;
};
let session: ThemeSession | undefined;
export async function changeTheme(action: () => Promise<unknown>, prepared?: Skin) {
  if (!session) throw new Error('theme_unavailable');
  await session.change(action, prepared);
}
export async function refreshThemes() {
  await session?.reload();
}

export function connectThemes({
  client,
  subscribeThemeChanges,
  runtimeConnection,
}: Pick<
  typeof import('../../host/chat-client.js'),
  'client' | 'subscribeThemeChanges' | 'runtimeConnection'
>) {
  let catalogRevision = 0;
  let changing = false;
  // Every notification supersedes pending reads, including a startup read.
  async function reload(prepared?: Skin) {
    const ticket = ++catalogRevision;
    const identity = desktopIdentity();
    const valid = () => ticket === catalogRevision && identity === desktopIdentity();
    try {
      const { items, currentId } = await client.themes();
      if (!valid()) return;
      showCatalog({ items, failed: false });
      const item = items.find((entry) => !entry.invalid && entry.manifest.id === currentId);
      if (!item) throw new Error('theme_unavailable');
      if (active.item?.contentDigest === item.contentDigest) return;
      let next: Skin;
      try {
        next =
          prepared?.item?.contentDigest === item.contentDigest
            ? prepared
            : await loadItem(item, identity);
      } catch (error) {
        if (!valid()) return;
        const fallback = items.find((entry) => entry.manifest.id === defaultThemeId);
        if (
          !fallback ||
          currentId === defaultThemeId ||
          !(error instanceof (await import('./archive.js')).InvalidThemeImage)
        )
          throw error;
        if (!valid()) return;
        await client.applyTheme(defaultThemeId, fallback.contentDigest, item.contentDigest);
        if (valid()) await reload();
        return;
      }
      if (!valid()) return;
      const legacy = appearance().legacyColors;
      if (legacy && currentId === defaultThemeId && !next.source) {
        next = {
          ...next,
          source: next,
          theme: {
            ...next.theme,
            appearance: legacy,
          },
        };
        const saved = await saveOverrides(next, identity).then(
          () => true,
          () => false,
        );
        if (!valid()) return;
        if (saved) {
          try {
            updateAppearance({ legacyColors: undefined });
          } catch {
            // Keep applying the migrated theme even if localStorage is read-only.
          }
        }
      }
      revision++;
      active = next;
      previewTheme();
      releaseImages([next]);
    } catch {
      if (!valid()) return;
      showCatalog({ ...view, failed: true });
    }
  }
  session = {
    reload,
    async change(action, prepared) {
      // Coalesce the local write and its notification, reusing the decoded package.
      changing = true;
      try {
        await action();
      } finally {
        changing = false;
        if (session?.reload === reload) await reload(prepared);
      }
    },
  };
  const stop = subscribeThemeChanges(() => {
    if (!changing) void reload();
  });
  const reconnect = runtimeConnection.subscribe(() => {
    if (!runtimeConnection.getSnapshot().reconnecting) void reload();
  });
  void reload();
  return () => {
    catalogRevision++;
    stop();
    reconnect();
    session = undefined;
    revision++;
    active = initialSkin;
    showCatalog(empty);
    previewTheme();
    releaseImages([]);
  };
}

export function applyThemeAssets(mode: Mode, skin: Skin, target: Document) {
  const { theme } = skin;
  const root = target.documentElement;
  root.dataset.skin = theme.id;
  root.toggleAttribute('data-custom-theme', !!(theme.shape || theme.typography));
  const values: Record<string, string> = {};
  const backgrounds = theme[mode]?.backgrounds;
  for (const [area, item] of Object.entries({ ...backgrounds, chat: chatWallpaper(theme, mode) })) {
    if (!item) continue;
    const url = assetUrl(skin, item.image);
    if (!url) continue;
    values[area + '-image'] = 'url("' + url + '")';
    values[area + '-opacity'] = String(item.opacity ?? 0.35);
    if (item.blur) values[area + '-filter'] = 'blur(' + item.blur + 'px)';
    values[area + '-position'] = item.position ?? 'center';
    values[area + '-fit'] = item.fit ?? 'cover';
  }
  const decoration = theme.decorations?.chatBottomRight;
  if (decoration) {
    const url = assetUrl(skin, decoration.image);
    if (url) {
      values.motif = 'url("' + url + '")';
      values.width = (decoration.width ?? 100) + 'px';
      values.opacity = String(decoration.opacity ?? 1);
    }
  }
  const shape = theme.shape;
  if (shape?.shadow === 'soft') values.shadow = '0 4px 16px #15152212';
  if (shape?.borderWidth) values.border = shape.borderWidth + 'px solid var(--line)';
  if (shape?.glassBlur) values.glass = 'blur(' + shape.glassBlur + 'px)';
  if (theme.typography?.family) values.font = theme.typography.family;
  if (theme.typography?.size) values.size = theme.typography.size + 'px';
  if (theme.typography?.lineHeight) values.leading = String(theme.typography.lineHeight);
  for (const name of previous.get(target) ?? []) root.style.removeProperty('--skin-' + name);
  for (const [name, value] of Object.entries(values))
    root.style.setProperty('--skin-' + name, value);
  const names = Object.keys(values);
  previous.set(target, names);
  root.toggleAttribute('data-wallpaper', !!values['chat-image']);
  root.toggleAttribute('data-motif', !!values.motif);
}
const previous = new WeakMap<Document, string[]>();
