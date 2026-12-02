const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  TOOL_SHORTCUT_DEFAULTS,
  comboFromElectronInput,
  matchToolWindowShortcut,
  normalizeToolShortcuts,
} = require('../../electron/main/services/tool-window/shortcuts.cjs');

const input = (key, overrides = {}) => ({
  type: 'keyDown',
  key,
  meta: false,
  control: false,
  alt: false,
  shift: false,
  isComposing: false,
  isAutoRepeat: false,
  ...overrides,
});

test('tool-window shortcuts match defaults on both macOS and Windows/Linux', () => {
  assert.equal(matchToolWindowShortcut(input('\\', { meta: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('\\', { control: true }), TOOL_SHORTCUT_DEFAULTS, 'win32'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('m', { meta: true, shift: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'toggleToolWindowMaximize');
  assert.equal(matchToolWindowShortcut(input('M', { control: true, shift: true }), TOOL_SHORTCUT_DEFAULTS, 'win32'), 'toggleToolWindowMaximize');
  assert.equal(matchToolWindowShortcut(input('t', { meta: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'newToolTerminal');
  assert.equal(matchToolWindowShortcut(input('b', { control: true, shift: true }), TOOL_SHORTCUT_DEFAULTS, 'linux'), 'openBrowser');
  assert.equal(matchToolWindowShortcut(input('`', { meta: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'openTerminal');
});

test('tool-window shortcuts respect custom bindings and reject wrong modifiers or IME', () => {
  const custom = normalizeToolShortcuts({
    toggleToolWindow: 'Mod+Alt+T',
    toggleToolWindowMaximize: 'shift+mod+x',
    newToolTerminal: 'invalid',
  });
  assert.equal(custom.toggleToolWindow, 'Mod+Alt+T');
  assert.equal(custom.toggleToolWindowMaximize, 'Mod+Shift+X');
  assert.equal(custom.newToolTerminal, TOOL_SHORTCUT_DEFAULTS.newToolTerminal);

  assert.equal(matchToolWindowShortcut(input('t', { control: true, alt: true }), custom, 'win32'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('†', { meta: true, alt: true, code: 'KeyT' }), custom, 'darwin'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('\\', { control: true }), custom, 'win32'), null);
  assert.equal(matchToolWindowShortcut(input('x', { meta: true, shift: true }), custom, 'darwin'), 'toggleToolWindowMaximize');
  assert.equal(comboFromElectronInput(input('t', { control: true }), 'darwin'), '');
  assert.equal(comboFromElectronInput(input('t', { meta: true }), 'win32'), '');
  assert.equal(comboFromElectronInput(input('t', { meta: true, isComposing: true }), 'darwin'), '');
});
