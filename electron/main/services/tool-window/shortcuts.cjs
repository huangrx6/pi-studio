'use strict';

/**
 * Pure shortcut normalization & matching for Electron `before-input-event`
 * inside the native Tool Window (`WebContentsView` + embedded `<webview>`).
 *
 * Uses the exact same canonical combo grammar (`Mod+Alt+Shift+<key>`) as
 * `web/src/shared/lib/shortcuts.ts` so user customizations in Settings → 快捷键
 * work identically on macOS (⌘) and Windows/Linux (Ctrl).
 */

const NAMED_KEYS = new Set([
  'Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown', '/', '\\', ',', '.', ';', "'", '[', ']', '`', '-', '=',
]);

const MOD_ORDER = ['Mod', 'Alt', 'Shift'];
const CODE_KEYS = Object.freeze({
  Backquote: '`', Backslash: '\\', BracketLeft: '[', BracketRight: ']',
  Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=',
});

function keyFromCode(code) {
  if (typeof code !== 'string' || !code) return '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return CODE_KEYS[code] || '';
}

const TOOL_SHORTCUT_DEFAULTS = Object.freeze({
  toggleToolWindow: 'Mod+Alt+\\',
  toggleToolWindowMaximize: 'Mod+Shift+M',
  openTerminal: 'Mod+`',
  openBrowser: 'Mod+Shift+B',
  newToolTerminal: 'Mod+T',
});

const TOOL_SHORTCUT_IDS = Object.freeze(Object.keys(TOOL_SHORTCUT_DEFAULTS));

function normalizeKey(key) {
  if (typeof key !== 'string' || !key) return '';
  if (key === ' ' || key === 'Spacebar') return 'Space';
  if (key === 'Esc') return 'Escape';
  if (NAMED_KEYS.has(key)) return key;
  if (key.length === 1) return key.toUpperCase();
  return '';
}

function normalizeCombo(combo) {
  if (typeof combo !== 'string' || !combo.trim()) return '';
  const parts = combo.split('+').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return '';
  const key = parts.pop() || '';
  const modifiers = new Set(parts.map((part) => part.toLowerCase()));
  const ordered = MOD_ORDER.filter((mod) => modifiers.has(mod.toLowerCase()));
  if (ordered.length !== parts.length) return '';
  const normalizedKey = normalizeKey(key);
  if (!normalizedKey) return '';
  return [...ordered, normalizedKey].join('+');
}

function normalizeToolShortcuts(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const next = {};
  for (const id of TOOL_SHORTCUT_IDS) {
    next[id] = normalizeCombo(source[id]) || TOOL_SHORTCUT_DEFAULTS[id];
  }
  return next;
}

function comboFromElectronInput(input, platform = process.platform) {
  if (!input || input.type !== 'keyDown' || input.isComposing) return '';
  const isMac = platform === 'darwin';
  // Reject secondary platform modifier to stay aligned with renderer shortcuts.
  if (isMac ? input.control : input.meta) return '';
  let key = normalizeKey(input.key);
  if (input.alt && (!key || (key.length === 1 && key.charCodeAt(0) > 127))) {
    const fromCode = keyFromCode(input.code);
    if (fromCode) key = fromCode;
  }
  if (!key || key === '+' || key === 'Control' || key === 'Meta' || key === 'Alt' || key === 'Shift') return '';
  const parts = [];
  if (isMac ? input.meta : input.control) parts.push('Mod');
  if (input.alt) parts.push('Alt');
  if (input.shift) parts.push('Shift');
  if (parts.length === 0) return '';
  parts.push(key);
  return parts.join('+');
}

/**
 * Match an Electron `before-input-event` input against the active tool-window
 * shortcut bindings. Returns the matching action id or `null`.
 */
function matchToolWindowShortcut(input, bindings = TOOL_SHORTCUT_DEFAULTS, platform = process.platform) {
  const combo = comboFromElectronInput(input, platform);
  if (!combo) return null;
  for (const id of TOOL_SHORTCUT_IDS) {
    if (normalizeCombo(bindings[id]) === combo) return id;
  }
  return null;
}

/**
 * Match built-in tab navigation shortcuts inside the focused tool window:
 * - Close active tab: Cmd+W (macOS) / Ctrl+Shift+W (Win/Linux, avoids bash Ctrl+W)
 * - Direct tab jump: Mod+1..9 (9 selects the last tab)
 * - Cycle tabs: Ctrl+Tab / Ctrl+Shift+Tab (all platforms) and Cmd+Shift+[ / ] (macOS)
 */
function matchToolWindowTabAction(input, platform = process.platform) {
  if (!input || input.type !== 'keyDown' || input.isComposing) return null;
  const isMac = platform === 'darwin';
  if (input.control && !input.meta && !input.alt && input.key === 'Tab') {
    return { type: 'cycle-tab', delta: input.shift ? -1 : 1 };
  }
  const combo = comboFromElectronInput(input, platform);
  if (!combo) return null;
  if ((isMac && combo === 'Mod+W') || (!isMac && combo === 'Mod+Shift+W')) {
    return { type: 'close-active' };
  }
  if (isMac && (combo === 'Mod+Shift+[' || combo === 'Mod+Shift+{')) {
    return { type: 'cycle-tab', delta: -1 };
  }
  if (isMac && (combo === 'Mod+Shift+]' || combo === 'Mod+Shift+}')) {
    return { type: 'cycle-tab', delta: 1 };
  }
  const digitMatch = /^Mod\+([1-9])$/.exec(combo);
  if (digitMatch) {
    return { type: 'select-index', index: Number(digitMatch[1]) - 1 };
  }
  return null;
}

module.exports = {
  TOOL_SHORTCUT_DEFAULTS,
  TOOL_SHORTCUT_IDS,
  comboFromElectronInput,
  matchToolWindowShortcut,
  matchToolWindowTabAction,
  normalizeCombo,
  normalizeToolShortcuts,
};
