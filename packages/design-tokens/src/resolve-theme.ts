import { hhTheme, type HhTheme } from './theme.js';
import type { ThemePluginManifest as Theme } from '@hi-harness/contracts';
type Mode = 'light' | 'dark';
export function resolveTheme(theme: Theme, mode: Mode, base: HhTheme = hhTheme): HhTheme {
  const colors = { ...base.colors } as HhTheme['colors'];
  const metrics = { ...base.metrics } as HhTheme['metrics'];
  const c = theme[mode]?.colors;
  const dark = mode === 'dark';
  if (c?.background) colors[dark ? 'app-dark' : 'app'] = c.background;
  if (c?.foreground) colors[dark ? 'ink-dark' : 'ink'] = c.foreground;
  if (c?.sidebar) colors[dark ? 'navigation-dark' : 'navigation'] = c.sidebar;
  if (c?.userBubble) colors[dark ? 'user-dark' : 'user'] = c.userBubble;
  if (c?.assistantBubble) colors[dark ? 'bubble-dark' : 'bubble'] = c.assistantBubble;
  if (c?.border) colors.line = c.border;
  if (c?.muted) colors.muted = c.muted;
  if (c?.accent) {
    colors.blue = c.accent;
    colors['hh-primary-background'] = colors['hh-primary-border'] = c.accent;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.accent!.slice(i, i + 2), 16));
    colors['hh-primary-foreground'] =
      r! * 0.299 + g! * 0.587 + b! * 0.114 > 150 ? '#171717' : '#ffffff';
  }
  const shape = theme.shape;
  if (shape?.messageRadius !== undefined) {
    metrics['hh-message-radius'] = metrics['hh-user-message-multiline-radius'] =
      shape.messageRadius + 'px';
    metrics['hh-message-corner-radius'] = Math.min(shape.messageRadius, 6) + 'px';
  }
  if (shape?.controlRadius !== undefined)
    metrics['hh-button-radius'] = metrics['hh-control-radius'] = shape.controlRadius + 'px';
  if (theme.typography?.size) metrics['hh-font-size-base'] = theme.typography.size + 'px';
  if (theme.typography?.lineHeight)
    metrics['hh-message-line-height'] = String(theme.typography.lineHeight);
  const tokens = theme[mode]?.tokens;
  for (const [name, value] of Object.entries(tokens?.colors ?? {})) {
    if (Object.hasOwn(colors, name)) colors[name as keyof typeof colors] = value;
  }
  for (const [name, value] of Object.entries(tokens?.metrics ?? {})) {
    if (Object.hasOwn(metrics, name)) metrics[name as keyof typeof metrics] = value;
  }
  return { colors, metrics };
}
