import {
  desktopAccent,
  desktopAccents,
  type DesktopAccent,
  systemMode,
  subscribeAppearance,
} from './themes/preferences.js';
import { resolveTheme, type HhTheme } from '@hi-harness/design-tokens';
import { applyThemeAssets, selected, selectedMode } from './themes/desktop-theme.js';
import { useSyncExternalStore } from 'react';
import { applyDesktopTheme } from './theme-style.js';

export type DesktopColorMode = 'light' | 'dark';
export const workbenchColorModeRequest = 'hh-workbench-color-mode-request';
const colorModeChange = 'hh-desktop-color-mode-change';

export function isWorkbenchPagePreview() {
  return (
    import.meta.env.DEV &&
    window.top !== window &&
    new URLSearchParams(window.location.search).get('ui-workbench-preview') === '1'
  );
}

export function readAppliedDesktopColorMode(target: Document = document): DesktopColorMode {
  const root = target.documentElement;
  return root.classList.contains('dark') || root.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function applyDesktopColorMode(
  mode: DesktopColorMode,
  theme: HhTheme = resolveTheme(selected().theme, mode),
  target: Document = document,
) {
  const changed = readAppliedDesktopColorMode(target) !== mode;
  const root = target.documentElement;
  root.classList.toggle('dark', mode === 'dark');
  root.classList.toggle('light', mode === 'light');
  root.dataset.theme = mode === 'dark' ? 'dark' : 'default';
  root.style.colorScheme = mode;
  applyDesktopTheme(theme, target);
  applyThemeAssets(mode, selected(), target);
  if (!root.dataset.desktopAccent || root.dataset.desktopAccent === 'theme') {
    if (theme.colors.blue.startsWith('#'))
      root.style.setProperty('--accent-foreground', theme.colors['hh-primary-foreground']);
    else root.style.removeProperty('--accent-foreground');
  }
  const themeAccent = root.style.getPropertyValue('--accent') || 'var(--desktop-preset-blue)';
  root.style.setProperty('--accent', `var(--desktop-accent-color, ${themeAccent})`);
  root.style.setProperty('--blue', 'var(--accent)');
  for (const [property, override] of [
    ['hh-primary-background', 'color'],
    ['hh-primary-border', 'color'],
    ['hh-primary-foreground', 'foreground'],
  ] as const) {
    root.style.setProperty(
      `--${property}`,
      `var(--desktop-accent-${override}, ${theme.colors[property]})`,
    );
  }
  if (changed) target.dispatchEvent(new Event(colorModeChange));
}

function applyDesktopAccent(accent: DesktopAccent) {
  const root = document.documentElement;
  root.dataset.desktopAccent = accent;
  const [color, foreground] = desktopAccents[accent];
  if (accent === 'theme') {
    root.style.removeProperty('--desktop-accent-color');
    root.style.removeProperty('--desktop-accent-foreground');
    root.style.removeProperty('--accent-foreground');
  } else {
    root.style.setProperty('--desktop-accent-color', `var(--${color})`);
    root.style.setProperty('--desktop-accent-foreground', `var(--${foreground})`);
    root.style.setProperty('--accent-foreground', 'var(--desktop-accent-foreground)');
  }
  document.dispatchEvent(new Event(colorModeChange));
}

export function initializeDesktopColorMode() {
  const render = () => {
    const mode = selectedMode();
    const skin = selected();
    const accent = skin.theme.appearance?.accent;
    applyDesktopAccent(desktopAccent(accent));
    applyDesktopColorMode(mode === 'system' ? systemMode() : mode);
  };
  subscribeAppearance(render);
  document.addEventListener('hh-theme-change', render);
  render();
}

export function requestWorkbenchMode(mode: DesktopColorMode | 'system') {
  if (mode !== 'system' && isWorkbenchPagePreview())
    document.dispatchEvent(new CustomEvent(workbenchColorModeRequest, { detail: mode }));
}

function subscribe(onChange: () => void) {
  document.addEventListener(colorModeChange, onChange);
  return () => document.removeEventListener(colorModeChange, onChange);
}

export function useDesktopColorMode() {
  return useSyncExternalStore(subscribe, readAppliedDesktopColorMode);
}
