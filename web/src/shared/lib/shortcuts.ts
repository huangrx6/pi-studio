/**
 * Keyboard shortcut registry.
 *
 * One source of truth for the bindings the shell exposes: the default table,
 * canonical combo strings, matching against a KeyboardEvent, pretty printing
 * for the UI, and conflict detection when a user records a new key.
 *
 * Combo grammar: `Mod+Alt+Shift+<key>` where Mod is ⌘ on macOS and Ctrl
 * elsewhere. `<key>` is a single printable character (letters upper-case) or
 * one of the named keys below. Modifiers always appear in that order so two
 * equal shortcuts always have one string representation.
 */

import { desktopPlatform } from './desktop-platform.ts';

/** Named keys we accept in a binding. Anything else must be one character. */
export const NAMED_KEYS = new Set([
  'Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown', '/', '\\', ',', '.', ';', "'", '[', ']', '`', '-', '=',
]);

export type ShortcutGroupId = 'general' | 'toolWindow';

export const SHORTCUT_GROUPS: ReadonlyArray<{ id: ShortcutGroupId; label: string }> = [
  { id: 'general', label: '通用与导航' },
  { id: 'toolWindow', label: '工具面板' },
];

/** Actions the shell can dispatch. `default` is the shipped binding. */
export const SHORTCUT_ACTIONS = [
  { id: 'palette', label: '搜索项目或画板', default: 'Mod+K', group: 'general' as ShortcutGroupId },
  { id: 'settings', label: '打开设置', default: 'Mod+,', group: 'general' as ShortcutGroupId },
  { id: 'toggleSidebar', label: '快速切换抽屉', default: 'Mod+\\', group: 'general' as ShortcutGroupId },
  { id: 'togglePanel', label: '折叠 / 展开右侧面板', default: 'Mod+J', group: 'general' as ShortcutGroupId },
  { id: 'scratchpad', label: '打开草稿纸', default: 'Mod+Shift+N', group: 'general' as ShortcutGroupId },
  { id: 'newChat', label: '新建画板', default: 'Mod+N', group: 'general' as ShortcutGroupId },
  { id: 'prevSession', label: '上一个会话', default: 'Mod+Shift+[', group: 'general' as ShortcutGroupId },
  { id: 'nextSession', label: '下一个会话', default: 'Mod+Shift+]', group: 'general' as ShortcutGroupId },
  { id: 'stopGeneration', label: '停止当前生成', default: 'Mod+.', group: 'general' as ShortcutGroupId },
  { id: 'speechDictation', label: '语音听写', default: 'Mod+E', group: 'general' as ShortcutGroupId },
  { id: 'toggleToolWindow', label: '打开 / 收起工具面板', default: 'Mod+Alt+\\', group: 'toolWindow' as ShortcutGroupId },
  { id: 'toggleToolWindowMaximize', label: '放大 / 还原工具面板', default: 'Mod+Shift+M', group: 'toolWindow' as ShortcutGroupId },
  { id: 'openTerminal', label: '在工具面板打开终端', default: 'Mod+`', group: 'toolWindow' as ShortcutGroupId },
  { id: 'openBrowser', label: '在工具面板打开浏览器', default: 'Mod+Shift+B', group: 'toolWindow' as ShortcutGroupId },
  { id: 'newToolTerminal', label: '工具面板新建终端标签页', default: 'Mod+T', group: 'toolWindow' as ShortcutGroupId },
];

export const SHORTCUT_IDS = SHORTCUT_ACTIONS.map((action) => action.id);

/** Shipped bindings as a plain map. */
export const DEFAULT_SHORTCUTS = Object.fromEntries(
  SHORTCUT_ACTIONS.map((action) => [action.id, action.default]),
);

const MOD_ORDER = ['Mod', 'Alt', 'Shift'];
const CODE_KEYS: Record<string, string> = {
  Backquote: '`', Backslash: '\\', BracketLeft: '[', BracketRight: ']',
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=',
};

function keyFromCode(code: unknown) {
  if (typeof code !== 'string' || !code) return '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return CODE_KEYS[code] ?? '';
}

function normalizeKey(key: unknown) {
  if (typeof key !== 'string' || !key) return '';
  if (key === ' ' || key === 'Spacebar') return 'Space';
  if (key === 'Esc') return 'Escape';
  if (NAMED_KEYS.has(key)) return key;
  if (key.length === 1) return key.toUpperCase();
  return '';
}

function resolveEventKey(event: KeyboardEvent) {
  const direct = normalizeKey(event.key);
  // On macOS, Option+letter produces non-ASCII glyphs (e.g. Option+L -> '¬').
  // Fall back to physical key `code` so Alt/Option shortcuts stay ASCII & portable.
  if (event.altKey && (!direct || (direct.length === 1 && direct.charCodeAt(0) > 127))) {
    const fromCode = keyFromCode(event.code);
    if (fromCode) return fromCode;
  }
  return direct;
}

/** 'mac' when the primary modifier is ⌘, otherwise 'other' (Ctrl). */
export function resolvePlatform(platform?: string) {
  if (platform === 'mac' || platform === 'other') return platform;
  return desktopPlatform() === 'darwin' ? 'mac' : 'other';
}

/** True when the platform's primary modifier is pressed. */
function hasMod(event: KeyboardEvent, platform?: string) {
  return resolvePlatform(platform) === 'mac' ? event.metaKey : event.ctrlKey;
}

/** Build a canonical combo from a KeyboardEvent; '' when unusable. */
export function comboFromEvent(event: KeyboardEvent, platform?: string) {
  if (!event || event.isComposing || event.keyCode === 229) return '';
  // The grammar cannot encode the secondary platform modifier or AltGraph.
  // Reject these rather than silently recording a different combination.
  if (event.getModifierState?.('AltGraph')) return '';
  if (resolvePlatform(platform) === 'mac' ? event.ctrlKey : event.metaKey) return '';
  const key = resolveEventKey(event);
  if (!key || key === '+' || key === 'Control' || key === 'Meta' || key === 'Alt' || key === 'Shift') return '';
  const parts = [];
  if (hasMod(event, platform)) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  // A bare letter would hijack typing, so a binding always needs a modifier.
  if (parts.length === 0) return '';
  parts.push(key);
  return parts.join('+');
}

/** Canonical combo for a stored value, or '' when it cannot be understood. */
export function normalizeCombo(combo: unknown) {
  if (typeof combo !== 'string' || !combo.trim()) return '';
  const parts = combo.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return '';
  const key = parts.pop() ?? '';
  const modifiers = new Set(parts.map((part) => part.toLowerCase()));
  const ordered = MOD_ORDER.filter((mod) => modifiers.has(mod.toLowerCase()));
  // Unknown modifier names make the binding ambiguous: reject instead of guessing.
  if (ordered.length !== parts.length) return '';
  const normalizedKey = normalizeKey(key);
  if (!normalizedKey) return '';
  return [...ordered, normalizedKey].join('+');
}

/** Match a live event against a stored combo. */
export function matchesShortcut(event: KeyboardEvent, combo: string, platform?: string) {
  if (!event || event.repeat) return false;
  if (event.isComposing) return false;
  const expected = normalizeCombo(combo);
  if (!expected) return false;
  return comboFromEvent(event, platform) === expected;
}

const MOD_LABEL_MAC: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧' };
const MOD_LABEL_OTHER: Record<string, string> = { Mod: 'Ctrl', Alt: 'Alt', Shift: 'Shift' };

/** Pretty-print a combo for the settings UI. */
export function formatShortcut(combo: string, platform?: boolean) {
  const normalized = normalizeCombo(combo);
  if (!normalized) return '未设置';
  const isMac = platform ?? (resolvePlatform() === 'mac');
  const labels = isMac ? MOD_LABEL_MAC : MOD_LABEL_OTHER;
  const parts = normalized.split('+');
  const key = parts.pop() ?? '';
  const modifiers = parts.map((part) => labels[part] ?? part);
  return isMac ? `${modifiers.join('')}${key}` : [...modifiers, key].join('+');
}

/**
 * 逐键标签，供键帽渲染使用（`formatShortcut` 仍是唯一的纯文本形式）。
 * 返回修饰键在前、主键在后的顺序；组合非法时返回空数组。
 */
export function formatShortcutParts(combo: string, platform?: boolean) {
  const normalized = normalizeCombo(combo);
  if (!normalized) return [];
  const isMac = platform ?? (resolvePlatform() === 'mac');
  const labels = isMac ? MOD_LABEL_MAC : MOD_LABEL_OTHER;
  const parts = normalized.split('+');
  const key = parts.pop() ?? '';
  return [...parts.map((part) => labels[part] ?? part), key];
}

/**
 * Merge stored bindings over the defaults: unknown actions are dropped and
 * unparsable values fall back to the shipped key.
 */
export function normalizeShortcuts(stored: unknown) {
  const source: Record<string, unknown> = stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.fromEntries(Object.entries(stored)) : {};
  const next: Record<string, string> = {};
  for (const action of SHORTCUT_ACTIONS) {
    const candidate = normalizeCombo(source[action.id]);
    next[action.id] = candidate || action.default;
  }
  return next;
}

/** The action that already owns this combo, ignoring `exceptId`. */
export function shortcutConflict(shortcuts: Record<string, string>, exceptId: string, combo: string) {
  const normalized = normalizeCombo(combo);
  if (!normalized) return undefined;
  return SHORTCUT_ACTIONS
    .map((action) => action.id)
    .find((id) => id !== exceptId && normalizeCombo(shortcuts[id]) === normalized);
}

/** True when the event target is a text entry where bare keys must pass through. */
export function isTextEntry(target: EventTarget | null) {
  if (!target || typeof target !== 'object') return false;
  const element = target as Partial<HTMLElement>;
  const tag = String(element.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(element.isContentEditable);
}
