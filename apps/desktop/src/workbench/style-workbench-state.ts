import { localizePluginDisplay } from '@hi-harness/plugin-sdk/browser';
import { desktopLanguage } from '../renderer/i18n/locale.js';
import { previewTheme } from '../renderer/app/themes/desktop-theme.js';
import { releaseImages, type Skin } from '../renderer/app/themes/catalog.js';
import { standard, themeSchema, resolveTheme } from '../renderer/app/themes/theme.js';
import { hhTheme, type HhTheme } from '@hi-harness/design-tokens';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { wbText } from './style-workbench-copy.js';
import {
  applyWorkbenchMode,
  persistWorkbenchMode,
  readWorkbenchMode,
  workbenchModeStorageKey,
  type WorkbenchMode,
} from './style-workbench-mode.js';

type ThemeSnapshot = { theme: HhTheme; revision: string; canSave: boolean; source: string };

export function applyWorkbenchTheme(theme: HhTheme, mode: WorkbenchMode) {
  applyWorkbenchMode(mode, theme);
}

export function useWorkbenchTheme() {
  const [mode, setModeState] = useState<WorkbenchMode>(readWorkbenchMode);
  const [plugin, setPlugin] = useState<Skin>();
  const [edits, setEdits] = useState<Partial<Record<WorkbenchMode, HhTheme>>>({});
  const [base, setTheme] = useState<HhTheme>(() => structuredClone(hhTheme));
  const theme = useMemo(
    () => edits[mode] ?? (plugin ? resolveTheme(plugin.theme, mode, base) : base),
    [mode, plugin, edits, base],
  );
  const [saved, setSaved] = useState<HhTheme>(() => structuredClone(hhTheme));
  const [snapshot, setSnapshot] = useState<ThemeSnapshot>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void fetch('/__ui-workbench/tokens', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(wbText('loadError'));
        const next = (await response.json()) as ThemeSnapshot;
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setTheme(structuredClone(next.theme));
        setSaved(structuredClone(next.theme));
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : wbText('loadError'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reload]);
  useLayoutEffect(() => {
    previewTheme(plugin);
    applyWorkbenchTheme(theme, mode);
  }, [theme, mode, plugin]);
  useLayoutEffect(
    () => () => {
      previewTheme();
      releaseImages([]);
    },
    [plugin],
  );
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === workbenchModeStorageKey || event.key === null)
        setModeState(readWorkbenchMode());
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  const changed =
    Object.entries(theme.colors).filter(
      ([key, value]) => value !== saved.colors[key as keyof HhTheme['colors']],
    ).length +
    Object.entries(theme.metrics).filter(
      ([key, value]) => value !== saved.metrics[key as keyof HhTheme['metrics']],
    ).length;

  function update(group: 'colors' | 'metrics', key: string, value: string) {
    setNotice('');
    if (plugin) {
      setEdits((current) => ({
        ...current,
        [mode]: { ...theme, [group]: { ...theme[group], [key]: value } },
      }));
      return;
    }
    setTheme((current) => ({ ...current, [group]: { ...current[group], [key]: value } }));
  }

  async function save() {
    if (plugin || !snapshot?.canSave || saving) return;
    if (Object.values(theme.colors).some((value) => !CSS.supports('color', value))) {
      setError(wbText('invalid'));
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/__ui-workbench/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hh-style-workbench': '1' },
        body: JSON.stringify({ theme, revision: snapshot.revision }),
      });
      if (response.status === 409) throw new Error(wbText('conflict'));
      if (!response.ok) throw new Error(wbText('saveError'));
      const next = (await response.json()) as ThemeSnapshot;
      setSnapshot(next);
      setTheme(structuredClone(next.theme));
      setSaved(structuredClone(next.theme));
      setNotice(wbText('savedHint'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : wbText('saveError'));
    } finally {
      setSaving(false);
    }
  }

  return {
    theme,
    mode,
    loading,
    saving,
    error,
    notice,
    changed,
    update,
    save,
    setMode(next: WorkbenchMode) {
      persistWorkbenchMode(next);
      setModeState(next);
    },
    canSave: !plugin && !!snapshot?.canSave,
    pluginName: plugin && localizePluginDisplay(plugin.theme, desktopLanguage()).name,
    async importPackage(file: File) {
      try {
        const { readPackage } = await import('../renderer/app/themes/archive.js');
        const skin = await readPackage(file);
        setEdits({});
        setPlugin(skin);
        setError('');
        setNotice('');
      } catch {
        setError(wbText('invalid'));
      }
    },
    async exportPackage() {
      try {
        const { downloadSkin } = await import('../renderer/app/themes/archive.js');
        const manifest = structuredClone(plugin?.theme ?? standard);
        for (const key of ['light', 'dark'] as const) {
          const next = plugin ? edits[key] : base;
          if (!next) continue;
          const original = plugin ? resolveTheme(plugin.theme, key, base) : saved;
          const section = (manifest[key] ??= {});
          const tokens = (section.tokens ??= {});
          for (const group of ['colors', 'metrics'] as const) {
            const diff = (tokens[group] ??= {});
            for (const [name, value] of Object.entries(next[group])) {
              if (value !== Reflect.get(original[group], name)) diff[name] = value;
            }
          }
        }
        await downloadSkin({ theme: themeSchema.parse(manifest), files: plugin?.files ?? {} });
        setError('');
      } catch {
        setError(wbText('invalid'));
      }
    },
    source: snapshot?.source ?? 'packages/design-tokens/src/theme.ts',
    reset() {
      if (plugin) {
        setPlugin(undefined);
        setEdits({});
        setError('');
        return;
      }
      setTheme(structuredClone(saved));
      setError('');
      setNotice('');
    },
    refresh() {
      setReload((value) => value + 1);
      setNotice('');
    },
  };
}
