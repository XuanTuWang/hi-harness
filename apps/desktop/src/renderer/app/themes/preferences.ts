import { useSyncExternalStore } from 'react';
export const desktopAccents = {
  theme: ['blue', 'hh-primary-foreground'],
  default: ['black', 'white'],
  blue: ['desktop-preset-blue', 'snow'],
  green: ['success', 'success-foreground'],
  amber: ['warning', 'warning-foreground'],
  red: ['danger', 'danger-foreground'],
} as const;
export type DesktopAccent = keyof typeof desktopAccents;
export const desktopAccentChoices = Object.keys(desktopAccents) as DesktopAccent[];

export function desktopAccent(value: string | null | undefined): DesktopAccent {
  return desktopAccentChoices.find((choice) => choice === value) ?? 'theme';
}

export interface AppearancePreferences {
  mode: 'light' | 'dark' | 'system';
  legacyColors?: { accent: DesktopAccent; mainChatCardColor: string } | undefined;
}
const key = 'hh.desktop.appearance';
const change = 'hh-appearance-change';
const media = globalThis.window?.matchMedia?.('(prefers-color-scheme: dark)');
export function systemMode() {
  return media?.matches ? 'dark' : 'light';
}
media?.addEventListener('change', () => {
  window.dispatchEvent(new Event(change));
});
function read(): AppearancePreferences {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null') ?? {};
    const rawMode = stored.mode ?? localStorage.getItem('hh.desktop.color-mode');
    const mode = rawMode === 'dark' || rawMode === 'system' ? rawMode : 'light';
    if (stored.migrated && !stored.legacyColors) return { mode };
    const card =
      stored.legacyColors?.mainChatCardColor ?? localStorage.getItem('hh.mainChatCardColor');
    const accent = desktopAccent(
      stored.legacyColors?.accent ?? localStorage.getItem('hh.desktop.accent'),
    );
    const mainChatCardColor = card && /^#[a-f0-9]{6}$/i.test(card) ? card.toLowerCase() : 'default';
    return {
      mode,
      legacyColors:
        accent !== 'theme' || mainChatCardColor !== 'default'
          ? { accent, mainChatCardColor }
          : undefined,
    };
  } catch {
    return {
      mode: 'light',
    };
  }
}
let preferences: AppearancePreferences = typeof window === 'undefined' ? { mode: 'light' } : read();
export function appearance() {
  return preferences;
}
export function updateAppearance(patch: Partial<AppearancePreferences>) {
  const next = { ...preferences, ...patch };
  localStorage.setItem(
    key,
    JSON.stringify({ mode: next.mode, legacyColors: next.legacyColors, migrated: true }),
  );
  preferences = next;
  window.dispatchEvent(new Event(change));
}
export function subscribeAppearance(listener: () => void) {
  window.addEventListener(change, listener);
  return () => window.removeEventListener(change, listener);
}
export function useAppearance() {
  return useSyncExternalStore(subscribeAppearance, appearance);
}
globalThis.window?.addEventListener?.('storage', (event) => {
  if (event.key === key || !event.key) {
    preferences = read();
    window.dispatchEvent(new Event(change));
  }
});
