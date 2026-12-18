export { resolveTheme } from '@hi-harness/design-tokens';
import { themeSchema, type ThemePluginManifest } from '@hi-harness/contracts';
export { themeSchema, themeResources, type ThemePluginManifest } from '@hi-harness/contracts';
export type Mode = 'light' | 'dark';
export { defaultThemeId } from '@hi-harness/contracts';
// A theme with no variants inherits both palettes from the base tokens.
export function singleMode(theme: Pick<ThemePluginManifest, 'light' | 'dark'>): Mode | undefined {
  if (theme.light && !theme.dark) return 'light';
  if (theme.dark && !theme.light) return 'dark';
}
// Neutral values for startup and the workbench, never listed as an installed theme.
export const standard = themeSchema.parse({
  id: 'workbench',
  name: 'Workbench',
  version: '1.0.0',
  contractVersion: 1,
});

export function withWallpaper(
  theme: ThemePluginManifest,
  mode: Mode,
  chat: NonNullable<NonNullable<ThemePluginManifest[Mode]>['backgrounds']>['chat'],
) {
  const copy = structuredClone(theme);
  if (!copy.light && !copy.dark) {
    copy.light = {};
    copy.dark = {};
  }
  const layers = ((copy[mode] ??= {}).backgrounds ??= {});
  // null explicitly hides the window wallpaper. Missing chat inherits it.
  if (chat !== undefined) layers.chat = chat;
  else delete layers.chat;
  return copy;
}

export function chatWallpaper(theme: ThemePluginManifest, mode: Mode) {
  const layers = theme[mode]?.backgrounds;
  return layers?.chat === undefined ? layers?.window : layers.chat;
}
