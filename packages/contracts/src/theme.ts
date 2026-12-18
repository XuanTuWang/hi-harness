import { z } from 'zod';
import { pluginDisplayLocalizationSchema, type PluginDisplayLocalization } from './plugin.js';

export const themeImagePath = /^assets\/[\w-]{1,80}\.(?:png|webp|jpe?g|gif)$/;
export function themeImageType(bytes: Uint8Array) {
  const tag = String.fromCharCode(...bytes.subarray(0, 12));
  if (tag.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (tag.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (bytes.length >= 12 && tag.startsWith('RIFF') && tag.endsWith('WEBP')) return 'webp';
  if (/^GIF8[79]a/.test(tag)) return 'gif';
  return undefined;
}
const image = z.string().regex(themeImagePath);
const color = z.string().regex(/^#[\da-f]{6}(?:[\da-f]{2})?$/i);
const opacity = z.number().min(0).max(1);
const blur = z.number().min(0).max(20);
const radius = z.number().min(0).max(40);
const layer = z.strictObject({
  image,
  opacity: opacity.optional(),
  blur: blur.optional(),
  fit: z.enum(['cover', 'contain']).optional(),
  position: z.enum(['center', 'left', 'right', 'top', 'bottom']).optional(),
});
const tokenName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const metric = z.union([
  z.string().regex(/^(?:\d{1,3}|1[01]\d{2}|1200)(?:\.\d{1,3})?(?:px)?$/),
  z.enum([
    'none',
    'var(--field-shadow)',
    'var(--surface-shadow)',
    'var(--overlay-shadow)',
    '0 0 0 1px var(--focus)',
  ]),
]);
const variant = z.strictObject({
  tokens: z
    .strictObject({ colors: z.record(tokenName, color), metrics: z.record(tokenName, metric) })
    .partial()
    .optional(),
  colors: z
    .strictObject({
      background: color,
      foreground: color,
      sidebar: color,
      accent: color,
      userBubble: color,
      assistantBubble: color,
      border: color,
      muted: color,
    })
    .partial()
    .optional(),
  backgrounds: z
    .strictObject({ chat: layer.nullable(), sidebar: layer, window: layer })
    .partial()
    .optional(),
});
const manifest = z.strictObject({
  kind: z.literal('theme').default('theme'),
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  contractVersion: z.literal(1),
  name: z.string().trim().min(1).max(64),
  localization: pluginDisplayLocalizationSchema.optional(),
  appearance: z
    .strictObject({
      accent: z.enum(['theme', 'default', 'blue', 'green', 'amber', 'red']),
      mainChatCardColor: z.union([z.literal('default'), z.string().regex(/^#[a-f0-9]{6}$/i)]),
    })
    .optional(),
  preview: image.optional(),
  light: variant.optional(),
  dark: variant.optional(),
  shape: z
    .strictObject({
      messageRadius: radius,
      controlRadius: radius,
      shadow: z.enum(['soft', 'none']),
      borderWidth: z.number().min(0).max(2),
      glassBlur: blur,
    })
    .partial()
    .optional(),
  typography: z
    .strictObject({
      family: z.enum(['system-ui', 'serif', 'monospace']),
      size: z.number().min(12).max(22),
      lineHeight: z.number().min(1.25).max(2),
    })
    .partial()
    .optional(),
  decorations: z
    .strictObject({
      chatBottomRight: z.strictObject({
        image,
        width: z.number().min(20).max(240).optional(),
        opacity: opacity.optional(),
      }),
    })
    .optional(),
  recommendations: z.strictObject({ pet: z.string().max(64) }).optional(),
});
export type ThemePluginManifest = Omit<z.infer<typeof manifest>, 'localization'> & {
  localization?: PluginDisplayLocalization;
};
export const themePreferencesSchema = z.strictObject({
  id: manifest.shape.id,
  contentDigest: z.string().regex(/^[a-f0-9]{64}$/),
  colors: manifest.shape.appearance,
  hideDecoration: z.literal(true).optional(),
  light: layer.nullable().optional(),
  dark: layer.nullable().optional(),
});
export type ThemePreferences = z.infer<typeof themePreferencesSchema>;
export const themeSchema = manifest.transform((value) => value as ThemePluginManifest);
export function themeResources(theme: ThemePluginManifest) {
  const paths = new Set<string>();
  if (theme.preview) paths.add(theme.preview);
  if (theme.decorations) paths.add(theme.decorations.chatBottomRight.image);
  for (const variant of [theme.light, theme.dark])
    for (const item of Object.values(variant?.backgrounds ?? {})) if (item) paths.add(item.image);
  return paths;
}

// Three surfaces in each mode, plus preview and decoration.
export const themeMaxImages = 8;
export function validThemeDimensions(width: number, height: number) {
  return width > 0 && height > 0 && Math.max(width, height) <= 8192 && width * height <= 16777216;
}
export const themeZipMaxBytes = 16 * 1024 * 1024;
export interface ThemeCatalogItem {
  manifest: ThemePluginManifest;
  contentDigest: string;
  builtin: boolean;
  previewUrl?: string;
  invalid?: boolean;
}

export const defaultThemeId = 'official-default';
export interface ThemeCatalog {
  items: ThemeCatalogItem[];
  currentId: string;
}
export interface ThemeCatalogEvent {
  type: 'theme.catalog';
}
