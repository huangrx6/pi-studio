/**
 * Terminal theme importer supporting:
 * 1. Warp YAML themes (`name`, `accent`, `background`, `foreground`, `details`, `terminal_colors.normal/bright`)
 * 2. Ghostty theme files (`background = #...`, `foreground = #...`, `palette = 0=#...`)
 * 3. JSON themes (xterm ITheme or Windows Terminal JSON scheme)
 */

import type { CustomTerminalTheme } from '../../shared/lib/preferences.ts';

const ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

function normalizeHex(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '').trim().toLowerCase();
  const withHash = cleaned.startsWith('#') ? cleaned : (/^[\da-f]{6}$|^[\da-f]{3}$/.test(cleaned) ? `#${cleaned}` : '');
  if (/^#[\da-f]{6}$/.test(withHash)) return withHash;
  if (/^#[\da-f]{3}$/.test(withHash)) {
    return `#${withHash[1]}${withHash[1]}${withHash[2]}${withHash[2]}${withHash[3]}${withHash[3]}`;
  }
  return '';
}

function inferTone(bgHex: string): 'dark' | 'light' {
  const hex = normalizeHex(bgHex);
  if (!hex) return 'dark';
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
  return lum >= 0.35 ? 'light' : 'dark';
}

function slugifyId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return `custom:${slug || 'theme'}`;
}

function stripFilename(filename?: string): string {
  if (!filename) return '';
  const base = filename.split(/[\\/]/).pop() || '';
  return base.replace(/\.(ya?ml|json|conf|theme|txt)$/i, '').replace(/[_-]+/g, ' ').trim();
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  // Strip inline YAML comment outside quotes
  const hashIndex = trimmed.indexOf(' #');
  return (hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed).trim();
}

function parseJsonTheme(raw: string, filename?: string): CustomTerminalTheme | null {
  let parsed: Record<string, unknown>;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    parsed = obj as Record<string, unknown>;
  } catch {
    return null;
  }

  const background = normalizeHex(parsed.background);
  const foreground = normalizeHex(parsed.foreground);
  if (!background || !foreground) return null;

  const label = (typeof parsed.name === 'string' && parsed.name.trim())
    || (typeof parsed.label === 'string' && parsed.label.trim())
    || stripFilename(filename)
    || '自定义主题';

  const colors: Record<string, string> = { background, foreground };
  const cursor = normalizeHex(parsed.cursor || parsed.cursorColor || parsed.accent);
  if (cursor) colors.cursor = cursor;
  const cursorAccent = normalizeHex(parsed.cursorAccent);
  if (cursorAccent) colors.cursorAccent = cursorAccent;
  const selectionBackground = normalizeHex(parsed.selectionBackground || parsed.selection);
  if (selectionBackground) colors.selectionBackground = selectionBackground;

  for (const key of ANSI_KEYS) {
    const val = normalizeHex(parsed[key]);
    if (val) colors[key] = val;
  }

  const tone = parsed.tone === 'light' || parsed.tone === 'dark'
    ? parsed.tone
    : inferTone(background);

  return {
    id: slugifyId(label),
    label: label.slice(0, 64),
    tone,
    colors,
  };
}

function parseGhosttyTheme(raw: string, filename?: string): CustomTerminalTheme | null {
  const colors: Record<string, string> = {};
  let label = stripFilename(filename);
  const lines = raw.split(/\r?\n/);
  let matchedAny = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = unquote(line.slice(eq + 1));

    if (key === 'palette') {
      const palMatch = /^(\d{1,2})\s*=\s*(.+)$/.exec(val);
      if (palMatch) {
        const idx = Number(palMatch[1]);
        const hex = normalizeHex(palMatch[2]);
        if (idx >= 0 && idx < ANSI_KEYS.length && hex) {
          colors[ANSI_KEYS[idx]] = hex;
          matchedAny = true;
        }
      }
      continue;
    }

    const hex = normalizeHex(val);
    if (!hex) {
      if (key === 'name' && val) label = val;
      continue;
    }
    if (key === 'background') { colors.background = hex; matchedAny = true; }
    else if (key === 'foreground') { colors.foreground = hex; matchedAny = true; }
    else if (key === 'cursor-color' || key === 'cursor') { colors.cursor = hex; matchedAny = true; }
    else if (key === 'cursor-text') { colors.cursorAccent = hex; matchedAny = true; }
    else if (key === 'selection-background') { colors.selectionBackground = hex; matchedAny = true; }
  }

  if (!matchedAny || !colors.background || !colors.foreground) return null;
  const finalLabel = (label || 'Ghostty 主题').slice(0, 64);
  return {
    id: slugifyId(finalLabel),
    label: finalLabel,
    tone: inferTone(colors.background),
    colors,
  };
}

function parseWarpYamlTheme(raw: string, filename?: string): CustomTerminalTheme | null {
  const colors: Record<string, string> = {};
  let label = stripFilename(filename);
  let detailsTone: 'dark' | 'light' | null = null;
  let section: '' | 'normal' | 'bright' = '';

  const lines = raw.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;

    const key = trimmed.slice(0, colon).trim().toLowerCase();
    const val = unquote(trimmed.slice(colon + 1));

    if (indent === 0) {
      section = '';
      if (key === 'name' && val) label = val;
      else if (key === 'details') {
        if (val.toLowerCase().includes('light')) detailsTone = 'light';
        else if (val.toLowerCase().includes('dark')) detailsTone = 'dark';
      } else if (key === 'background') {
        const hex = normalizeHex(val);
        if (hex) colors.background = hex;
      } else if (key === 'foreground') {
        const hex = normalizeHex(val);
        if (hex) colors.foreground = hex;
      } else if (key === 'accent' || key === 'cursor') {
        const hex = normalizeHex(val);
        if (hex) colors.cursor = hex;
      }
      continue;
    }

    if (key === 'normal' && !val) { section = 'normal'; continue; }
    if (key === 'bright' && !val) { section = 'bright'; continue; }

    const hex = normalizeHex(val);
    if (!hex) continue;

    if (section === 'normal' && ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].includes(key)) {
      colors[key] = hex;
    } else if (section === 'bright' && ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].includes(key)) {
      const brightKey = `bright${key[0].toUpperCase()}${key.slice(1)}`;
      colors[brightKey] = hex;
    }
  }

  if (!colors.background || !colors.foreground) return null;
  const finalLabel = (label || 'Warp 主题').slice(0, 64);
  return {
    id: slugifyId(finalLabel),
    label: finalLabel,
    tone: detailsTone ?? inferTone(colors.background),
    colors,
  };
}

/**
 * Parse a Warp YAML, Ghostty config, or JSON terminal theme file into a normalized CustomTerminalTheme.
 * Throws a human-readable error if required colors (`background` and `foreground`) cannot be extracted.
 */
export function parseImportedTerminalTheme(content: string, filename?: string): CustomTerminalTheme {
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) throw new Error('主题文件内容为空');

  const parsed = (text.startsWith('{') ? parseJsonTheme(text, filename) : null)
    || parseWarpYamlTheme(text, filename)
    || parseGhosttyTheme(text, filename)
    || parseJsonTheme(text, filename);

  if (!parsed) {
    throw new Error('未能识别主题格式（支持 Warp YAML、Ghostty 配置或 JSON，且需包含 background 与 foreground 色值）');
  }
  return parsed;
}
