import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hhTheme } from '@hi-harness/design-tokens';
import { packSkin, readPackage } from './archive.js';
import {
  singleMode,
  withWallpaper,
  resolveTheme,
  themeResources,
  standard,
  themeSchema,
} from './theme.js';

test('skin overrides are scoped to their own mode and never mutate the base', () => {
  const skin = themeSchema.parse({
    ...standard,
    id: 'test',
    light: { colors: { userBubble: '#eefaff' } },
    dark: { colors: { background: '#002233' } },
    shape: { messageRadius: 0 },
  });
  const light = resolveTheme(skin, 'light');
  assert.equal(light.colors.user, '#eefaff');
  assert.equal(light.metrics['hh-message-radius'], '0px');
  const dark = resolveTheme(skin, 'dark');
  assert.equal(dark.colors['app-dark'], '#002233');
  assert.equal(dark.colors.user, hhTheme.colors.user);
  assert.deepEqual(resolveTheme(standard, 'light'), hhTheme);
});
test('shared assets are counted once and only bounded local styles are accepted', () => {
  const image = 'assets/ocean.webp';
  const variant = { backgrounds: { chat: { image } } };
  assert.deepEqual(
    [...themeResources(themeSchema.parse({ ...standard, light: variant, dark: variant }))],
    [image],
  );
  for (const invalid of [
    { preview: '../file.png' },
    { preview: 'https://example.org/picture.png' },
    { light: { colors: { accent: 'url(external)' } } },
    { shape: { messageRadius: -1 } },
    { dark: { backgrounds: { chat: { image, blur: 99 } } } },
    { script: 'alert(1)' },
    { contractVersion: 2 },
  ])
    assert.equal(themeSchema.safeParse({ ...standard, ...invalid }).success, false);
});

test('mode choices are determined by the declared palettes, independent of plugin ID', () => {
  assert.equal(singleMode({ light: {}, dark: {} }), undefined);
  assert.equal(singleMode({}), undefined);
  assert.equal(singleMode({ light: {} }), 'light');
  assert.equal(singleMode({ dark: {} }), 'dark');
});

test('adding a wallpaper preserves all supported modes through export and import', async () => {
  const chat = { image: 'assets/cloud.webp' };
  const changed = withWallpaper(standard, 'light', chat);
  assert.equal(singleMode(changed), undefined);
  assert.deepEqual(changed.dark, {});
  assert.equal(standard.light, undefined);
  assert.equal(singleMode(withWallpaper({ ...standard, light: {} }, 'light', chat)), 'light');
  const theme = withWallpaper(changed, 'light', null);
  const colors = { accent: 'blue', mainChatCardColor: '#EDF4FC' } as const;
  const bytes = await packSkin({ theme: { ...theme, appearance: colors }, files: {} });
  const restored = await readPackage(new File([bytes], 'theme.zip'));
  assert.deepEqual(restored.theme.appearance, colors);
  assert.equal(restored.theme.light?.backgrounds?.chat, null);
  assert.equal(singleMode(restored.theme), undefined);
  assert.equal(theme.appearance, undefined);
});

test('failed personalization rolls back without reverting a concurrent mode change', async () => {
  const { personalize, selected, selectedMode } = await import('./desktop-theme.js');
  const { updateAppearance, appearance } = await import('./preferences.js');
  const previous = appearance();
  const base = selected();
  const globals = {
    window: new EventTarget(),
    document: new EventTarget(),
    localStorage: { setItem() {} },
  };
  const old = Object.getOwnPropertyDescriptors(globalThis);
  try {
    for (const [key, value] of Object.entries(globals))
      Object.defineProperty(globalThis, key, { value, configurable: true });
    const pending = personalize({
      ...base,
      source: base,
      theme: { ...base.theme, appearance: { accent: 'red', mainChatCardColor: 'default' } },
    });
    assert.equal(selected().theme.appearance?.accent, 'red');
    updateAppearance({ mode: 'dark' });
    await assert.rejects(pending, /theme_unavailable/);
    assert.equal(selected(), base);
    assert.equal(selectedMode(), 'dark');
  } finally {
    updateAppearance(previous);
    for (const key of Object.keys(globals)) {
      const descriptor = old[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('animated and static wallpapers share one image field and deduplicate across surfaces', () => {
  for (const image of ['assets/rain.webp', 'assets/rain.gif', 'assets/cloud.png']) {
    const light = { backgrounds: { chat: { image }, sidebar: { image } } };
    const theme = themeSchema.parse({ ...standard, light, dark: light });
    assert.deepEqual([...themeResources(theme)], [image]);
    const changed = withWallpaper(theme, 'light', { image: 'assets/new.webp' });
    assert.deepEqual([...themeResources(changed)], ['assets/new.webp', image]);
  }
});

test('custom wallpaper never overwrites shared assets in a reimported theme', async () => {
  const { customWallpaper } = await import('./catalog.js');
  const path = 'assets/custom-light.webp';
  const original = new Blob(['original'], { type: 'image/webp' });
  const image = new Blob(['new'], { type: 'image/webp' });
  const shared = { image: path };
  const theme = themeSchema.parse({
    ...standard,
    light: { backgrounds: { chat: shared, sidebar: shared } },
    dark: { backgrounds: { chat: shared } },
  });
  const skin = customWallpaper({ theme, files: { [path]: original } }, 'light', image);
  const next = skin.theme.light!.backgrounds!.chat!.image;
  assert.notEqual(next, path);
  assert.equal(skin.files[next], image);
  assert.equal(skin.files[path], original);
  assert.equal(skin.theme.dark?.backgrounds?.chat?.image, path);
  const restored = withWallpaper(skin.theme, 'light', shared);
  assert.deepEqual([...themeResources(restored)], [path]);
  assert.equal(skin.files[restored.light!.backgrounds!.chat!.image], original);
});

test('removal confirmation is valid only for the exact selected package', async () => {
  const { removeSkin } = await import('./catalog.js');
  const item = { manifest: standard, contentDigest: 'a'.repeat(64), builtin: false };
  await assert.rejects(removeSkin(item, undefined), /theme_changed/);
  await assert.rejects(
    removeSkin(item, { ...item, manifest: { ...standard, id: 'other' } }),
    /theme_changed/,
  );
  await assert.rejects(
    removeSkin(item, { ...item, contentDigest: 'b'.repeat(64) }),
    /theme_changed/,
  );
  const builtin = { ...item, builtin: true };
  await assert.rejects(removeSkin(builtin, builtin), /reserved_theme/);
});

test('catalog notifications do not reapply colors and local writes refresh once', async () => {
  const { connectThemes, changeTheme } = await import('./desktop-theme.js');
  const old = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const doc = new EventTarget();
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });
  let renders = 0,
    reads = 0;
  doc.addEventListener('hh-theme-change', () => renders++);
  let notify = () => {};
  const stop = connectThemes({
    client: {
      themes: async () => {
        reads++;
        return { items: [], currentId: 'official-default' };
      },
    },
    subscribeThemeChanges: (listener: () => void) => {
      notify = listener;
      return () => {};
    },
    runtimeConnection: { subscribe: () => () => {} },
  } as unknown as Parameters<typeof connectThemes>[0]);
  try {
    await Promise.resolve();
    await changeTheme(async () => {
      notify();
    });
    assert.equal(reads, 2);
    assert.equal(renders, 0);
  } finally {
    stop();
    if (old) Object.defineProperty(globalThis, 'document', old);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('themeImageType rejects short RIFFWEBP buffers and mainChatColorStyle handles uppercase hex', async () => {
  const { themeImageType } = await import('@hi-harness/contracts');
  const { mainChatColorStyle } = await import('../../pages/settings/main-chat-appearance.js');
  assert.equal(themeImageType(new TextEncoder().encode('RIFFWEBP')), undefined);
  const style = mainChatColorStyle('#EDF4FC') as Record<string, string>;
  assert.equal(style['--main-chat-color-light'], '#edf4fc');
  assert.equal(style['--main-chat-color-dark'], '#27364a');
});

test('transferArchive extracts Gateway ApiErrorFilter codes and dispatches session expiration', async () => {
  const { transferArchive } = await import('../../host/asset-archive.js');
  const old = Object.getOwnPropertyDescriptors(globalThis);
  const win = new EventTarget();
  let expired = 0;
  win.addEventListener('hh-session-expired', () => expired++);
  try {
    Object.defineProperty(globalThis, 'window', { value: win, configurable: true });
    Object.defineProperty(globalThis, 'fetch', {
      value: async () =>
        new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'Expired' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
      configurable: true,
    });
    await assert.rejects(transferArchive('theme', 'import', new Uint8Array([1]), 'none'), {
      message: 'unauthenticated',
    });
    assert.equal(expired, 1);

    Object.defineProperty(globalThis, 'fetch', {
      value: async () =>
        new Response(JSON.stringify({ error: { code: 'too_large', message: 'Too large' } }), {
          status: 413,
          headers: { 'content-type': 'application/json' },
        }),
      configurable: true,
    });
    await assert.rejects(transferArchive('theme', 'import', new Uint8Array([1]), 'none'), {
      message: 'too_large',
    });
    assert.equal(expired, 1);
  } finally {
    for (const key of ['window', 'fetch']) {
      const descriptor = old[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
