/**
 * 终端配色主题与背景组合。
 *
 * 颜色本身写在 styles/palette.css 的 `[data-terminal-theme]` 段里；这里保留
 * 主题清单，并在需要时把那组 CSS 变量读成 xterm 能用的具体色值。xterm 不认
 * color-mix()，所以不能像界面其他地方那样直接传 var()。
 *
 * 支持把背景与内容配色解耦：
 * - `theme`：整体跟随所选主题；
 * - `system`：背景跟随 Weave 当前明暗 / 系统外观，内容文本与 ANSI 配色仍用所选主题；
 * - `custom`：背景使用自定义十六进制颜色，内容文本与 ANSI 配色仍用所选主题。
 */

import type { ITheme } from '@xterm/xterm';
import type {
  CustomTerminalTheme,
  TerminalContrastMode,
  TerminalThemeMode,
} from '../../shared/lib/preferences.ts';

/** 默认主题：跟随界面明暗，颜色从 palette.css 的语义 token 读。 */
export const STUDIO_TERMINAL_THEME = 'studio';

export type TerminalBackgroundMode = 'theme' | 'system' | 'custom';
export type TerminalThemeTone = 'dark' | 'light';
export type TerminalThemeDefinition = { id: string; label: string; tone: TerminalThemeTone };

export const TERMINAL_THEMES: TerminalThemeDefinition[] = [
  { id: 'catppuccin-mocha', label: 'Catppuccin Mocha', tone: 'dark' },
  { id: 'tokyo-night', label: 'Tokyo Night', tone: 'dark' },
  { id: 'dracula', label: 'Dracula', tone: 'dark' },
  { id: 'nord', label: 'Nord', tone: 'dark' },
  { id: 'one-dark', label: 'One Dark', tone: 'dark' },
  { id: 'gruvbox-dark', label: 'Gruvbox Dark', tone: 'dark' },
  { id: 'github-dark', label: 'GitHub Dark', tone: 'dark' },
  { id: 'rose-pine', label: 'Rosé Pine', tone: 'dark' },
  { id: 'kanagawa', label: 'Kanagawa', tone: 'dark' },
  { id: 'monokai-pro', label: 'Monokai Pro', tone: 'dark' },
  { id: 'solarized-dark', label: 'Solarized Dark', tone: 'dark' },
  { id: 'catppuccin-latte', label: 'Catppuccin Latte', tone: 'light' },
  { id: 'github-light', label: 'GitHub Light', tone: 'light' },
  { id: 'tokyo-night-day', label: 'Tokyo Night Day', tone: 'light' },
  { id: 'solarized-light', label: 'Solarized Light', tone: 'light' },
  { id: 'rose-pine-dawn', label: 'Rosé Pine Dawn', tone: 'light' },
];

/** xterm 的 ITheme 字段与 CSS 变量的对应关系；只列主题要覆盖的那部分。 */
const THEME_VARS = {
  background: '--terminal-bg',
  foreground: '--terminal-fg',
  cursor: '--terminal-cursor',
  cursorAccent: '--terminal-cursor-accent',
  selection: '--terminal-selection',
  black: '--terminal-black',
  red: '--terminal-red',
  green: '--terminal-green',
  yellow: '--terminal-yellow',
  blue: '--terminal-blue',
  magenta: '--terminal-magenta',
  cyan: '--terminal-cyan',
  white: '--terminal-white',
  brightBlack: '--terminal-bright-black',
  brightRed: '--terminal-bright-red',
  brightGreen: '--terminal-bright-green',
  brightYellow: '--terminal-bright-yellow',
  brightBlue: '--terminal-bright-blue',
  brightMagenta: '--terminal-bright-magenta',
  brightCyan: '--terminal-bright-cyan',
  brightWhite: '--terminal-bright-white',
} as const;

const MIN_READABLE_CONTRAST = 4.5;
const MIXED_ANSI_MIN_CONTRAST = 2.2;

/** 主题 id 是否可用；未知 id 一律退回 Studio 默认配色。 */
export function isTerminalTheme(
  id: string | undefined,
  customThemes?: Record<string, CustomTerminalTheme>,
): boolean {
  if (typeof id !== 'string' || !id || id === STUDIO_TERMINAL_THEME) return false;
  if (TERMINAL_THEMES.some((theme) => theme.id === id)) return true;
  return Boolean(customThemes && Object.prototype.hasOwnProperty.call(customThemes, id));
}

export function isBuiltinTerminalTheme(id: string | undefined): boolean {
  return typeof id === 'string' && id !== STUDIO_TERMINAL_THEME && TERMINAL_THEMES.some((theme) => theme.id === id);
}

export function terminalThemeTone(
  id: string | undefined,
  customThemes?: Record<string, CustomTerminalTheme>,
): TerminalThemeTone | null {
  if (!isTerminalTheme(id, customThemes)) return null;
  const builtin = TERMINAL_THEMES.find((theme) => theme.id === id);
  if (builtin) return builtin.tone;
  return customThemes?.[id as string]?.tone ?? null;
}

export function resolveEffectiveTerminalThemeId({
  themeMode = 'follow',
  darkTheme,
  lightTheme,
  legacyTheme,
  appTone,
}: {
  themeMode?: TerminalThemeMode;
  darkTheme?: string;
  lightTheme?: string;
  legacyTheme?: string;
  appTone: TerminalThemeTone;
}): string {
  const effectiveTone: TerminalThemeTone = themeMode === 'dark'
    ? 'dark'
    : themeMode === 'light'
      ? 'light'
      : appTone;
  if (effectiveTone === 'dark') {
    return darkTheme || legacyTheme || STUDIO_TERMINAL_THEME;
  }
  return lightTheme || STUDIO_TERMINAL_THEME;
}

export function customThemeCssVariables(custom: CustomTerminalTheme | undefined): Record<string, string> {
  if (!custom?.colors) return {};
  const vars: Record<string, string> = {};
  for (const [field, cssVar] of Object.entries(THEME_VARS)) {
    const key = field === 'selection' ? 'selectionBackground' : field;
    const value = custom.colors[key];
    if (value) vars[cssVar] = value;
  }
  return vars;
}

/** 规范化自定义背景色为 `#rrggbb`（小写）；非法输入返回空串。 */
export function normalizeHexColor(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase();
  if (/^#[\da-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[\da-f]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`;
  }
  return '';
}

function rgbChannelsToHex([r, g, b]: [number, number, number]): string {
  const clamp = (value: number) => Math.min(255, Math.max(0, Math.round(value)));
  return `#${[r, g, b].map((channel) => clamp(channel).toString(16).padStart(2, '0')).join('')}`;
}

function parseRgbChannels(value: string | undefined): [number, number, number] | null {
  if (!value) return null;
  const trimmed = value.trim();
  const hex = normalizeHexColor(trimmed);
  if (hex) {
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }
  const rgb = /^rgba?\(\s*(\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(\d{1,3}(?:\.\d+)?)/i.exec(trimmed);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  const srgb = /^color\(\s*srgb\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s+([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(?:\s*\/\s*[\d.]+%?)?\s*\)$/i.exec(trimmed);
  if (srgb) {
    return [
      Math.round(Math.min(1, Math.max(0, Number(srgb[1]))) * 255),
      Math.round(Math.min(1, Math.max(0, Number(srgb[2]))) * 255),
      Math.round(Math.min(1, Math.max(0, Number(srgb[3]))) * 255),
    ];
  }
  return null;
}

/**
 * 把 CSS 颜色值或表达式（如 `var(--studio-chrome)` / `color-mix(...)`）解析为 `#rrggbb`，
 * 避免直接传给 xterm 或 `<input type="color">` 时不被识别。
 */
export function resolveCssColorToHex(cssValue: string, fallback = ''): string {
  const trimmed = cssValue.trim();
  if (!trimmed) return fallback;
  const direct = parseRgbChannels(trimmed);
  if (direct) return rgbChannelsToHex(direct);
  if (typeof document === 'undefined' || !document.body) return fallback;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;pointer-events:none;';
  probe.style.backgroundColor = trimmed;
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).backgroundColor;
  probe.remove();
  const parsed = parseRgbChannels(computed);
  return parsed ? rgbChannelsToHex(parsed) : fallback;
}

function relativeLuminance(channels: [number, number, number]): number {
  const [r, g, b] = channels.map((channel) => {
    const normalized = Math.min(255, Math.max(0, channel)) / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export function colorContrastRatio(first: string | undefined, second: string | undefined): number | null {
  const a = parseRgbChannels(first);
  const b = parseRgbChannels(second);
  if (!a || !b) return null;
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

export function colorTone(value: string | undefined): TerminalThemeTone | null {
  const channels = parseRgbChannels(value);
  if (!channels) return null;
  return relativeLuminance(channels) >= 0.35 ? 'light' : 'dark';
}

function pickReadableColor(
  preferred: string | undefined,
  background: string | undefined,
  candidates: readonly (string | undefined)[],
): { color: string | undefined; adjusted: boolean } {
  const preferredRatio = colorContrastRatio(preferred, background);
  if (preferredRatio === null || preferredRatio >= MIN_READABLE_CONTRAST) {
    return { color: preferred, adjusted: false };
  }
  let best = preferred;
  let bestRatio = preferredRatio;
  for (const candidate of candidates) {
    const ratio = colorContrastRatio(candidate, background);
    if (ratio !== null && ratio > bestRatio) {
      best = candidate;
      bestRatio = ratio;
    }
  }
  return { color: best, adjusted: best !== preferred };
}

/**
 * 组合终端主题与背景模式。
 *
 * - `theme`：直接使用所选主题（含背景与文本）；
 * - `system`：保留 Weave 当前界面的背景与选区，文本/光标/ANSI 采用所选主题；
 * - `custom`：使用自定义背景色，文本/光标/ANSI 采用所选主题（或 Studio 语义色）。
 *
 * 当背景明暗与文本主题相反（例如浅色界面配深色文本主题）时，自动把前景回退到
 * 满足对比度的颜色并抬高 `minimumContrastRatio`，避免文字与高亮难以辨认。
 */
export function composeTerminalColors({
  theme,
  baseTheme,
  backgroundMode = 'theme',
  customBackground = '',
  baseMinimumContrast = 1,
  contrastMode = 'auto',
  contrastRatio = 4.5,
}: {
  theme: ITheme | null;
  baseTheme: ITheme;
  backgroundMode?: TerminalBackgroundMode;
  customBackground?: string;
  baseMinimumContrast?: number;
  contrastMode?: TerminalContrastMode;
  contrastRatio?: number;
}): { theme: ITheme; minimumContrastRatio: number; foregroundAdjusted: boolean } {
  const source = theme ?? baseTheme;
  const resolveFinalContrast = (computed: number) => {
    if (contrastMode === 'off') return 1;
    if (contrastMode === 'custom') {
      const clamped = Number.isFinite(contrastRatio) ? Math.min(21, Math.max(1, contrastRatio)) : 4.5;
      return clamped;
    }
    return computed;
  };
  const safeBaseContrast = Number.isFinite(baseMinimumContrast) && baseMinimumContrast > 0
    ? baseMinimumContrast
    : 1;
  if (backgroundMode === 'theme') {
    return { theme: source, minimumContrastRatio: resolveFinalContrast(safeBaseContrast), foregroundAdjusted: false };
  }

  const normalizedCustom = normalizeHexColor(customBackground);
  const background = backgroundMode === 'custom' && normalizedCustom
    ? normalizedCustom
    : baseTheme.background;
  const fallbackCandidates = [
    baseTheme.foreground,
    baseTheme.brightWhite,
    baseTheme.black,
    source.brightWhite,
    source.black,
  ];
  const fg = pickReadableColor(source.foreground, background, fallbackCandidates);
  const cursor = pickReadableColor(source.cursor ?? fg.color, background, [
    baseTheme.cursor,
    fg.color,
    ...fallbackCandidates,
  ]);
  const bgTone = colorTone(background);
  const sourceTone = colorTone(source.background);
  const toneClashes = Boolean(bgTone && sourceTone && bgTone !== sourceTone);
  const selectionBackground = backgroundMode === 'system'
    ? baseTheme.selectionBackground
    : (toneClashes ? baseTheme.selectionBackground : source.selectionBackground ?? baseTheme.selectionBackground);

  const minimumContrastRatio = theme
    ? (toneClashes ? Math.max(safeBaseContrast, MIXED_ANSI_MIN_CONTRAST) : safeBaseContrast)
    : (fg.adjusted || toneClashes ? Math.max(safeBaseContrast, MIN_READABLE_CONTRAST) : safeBaseContrast);

  return {
    theme: {
      ...source,
      background,
      foreground: fg.color,
      cursor: cursor.color,
      cursorAccent: background,
      selectionBackground,
    },
    minimumContrastRatio: resolveFinalContrast(minimumContrastRatio),
    foregroundAdjusted: fg.adjusted || toneClashes,
  };
}

export function studioTerminalTheme(): ITheme {
  const rootStyle = getComputedStyle(document.documentElement);
  const token = (name: string) => rootStyle.getPropertyValue(name).trim();
  const background = resolveCssColorToHex('var(--studio-chrome)', token('--surface'));
  return {
    background,
    foreground: token('--text'),
    cursor: token('--accent'),
    cursorAccent: background,
    selectionBackground: token('--surface-active'),
    black: token('--terminal-ansi-black'),
    red: token('--terminal-ansi-red'),
    green: token('--terminal-ansi-green'),
    yellow: token('--terminal-ansi-yellow'),
    blue: token('--terminal-ansi-blue'),
    magenta: token('--terminal-ansi-magenta'),
    cyan: token('--terminal-ansi-cyan'),
    white: token('--terminal-ansi-white'),
    brightBlack: token('--terminal-ansi-bright-black'),
    brightRed: token('--terminal-ansi-bright-red'),
    brightGreen: token('--terminal-ansi-bright-green'),
    brightYellow: token('--terminal-ansi-bright-yellow'),
    brightBlue: token('--terminal-ansi-bright-blue'),
    brightMagenta: token('--terminal-ansi-bright-magenta'),
    brightCyan: token('--terminal-ansi-bright-cyan'),
    brightWhite: token('--terminal-ansi-bright-white'),
  };
}

const paletteCache = new Map<string, ITheme | null>();

/**
 * 读取某个主题在 xterm 里的 ITheme（支持内置主题与用户导入的自定义主题）。
 */
export function terminalTheme(
  id: string | undefined,
  customThemes?: Record<string, CustomTerminalTheme>,
): ITheme | null {
  if (!isTerminalTheme(id, customThemes)) return null;
  const key = id as string;
  if (customThemes && Object.prototype.hasOwnProperty.call(customThemes, key)) {
    const custom = customThemes[key];
    if (custom?.colors?.background) {
      return { ...custom.colors } as ITheme;
    }
  }
  if (paletteCache.has(key)) return paletteCache.get(key) ?? null;
  if (typeof document === 'undefined' || !document.body) return null;
  const probe = document.createElement('div');
  probe.dataset.terminalTheme = key;
  probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:0;height:0;pointer-events:none;';
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const theme: ITheme = {};
  for (const [field, cssVar] of Object.entries(THEME_VARS)) {
    const value = style.getPropertyValue(cssVar).trim();
    if (value) (theme as Record<string, string>)[field === 'selection' ? 'selectionBackground' : field] = value;
  }
  probe.remove();
  const resolved = theme.background ? theme : null;
  paletteCache.set(key, resolved);
  return resolved;
}
