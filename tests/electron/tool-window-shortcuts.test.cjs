const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  TOOL_SHORTCUT_DEFAULTS,
  comboFromElectronInput,
  matchToolWindowShortcut,
  matchToolWindowTabAction,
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
  assert.equal(matchToolWindowShortcut(input('\\', { meta: true, alt: true, code: 'Backslash' }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('\\', { control: true, alt: true }), TOOL_SHORTCUT_DEFAULTS, 'win32'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('m', { meta: true, shift: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), null);
  assert.equal(matchToolWindowShortcut(input('M', { control: true, shift: true }), TOOL_SHORTCUT_DEFAULTS, 'win32'), null);
  assert.equal(matchToolWindowShortcut(input('t', { meta: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'newToolTerminal');
  assert.equal(matchToolWindowShortcut(input('b', { control: true, shift: true }), TOOL_SHORTCUT_DEFAULTS, 'linux'), 'openBrowser');
  assert.equal(matchToolWindowShortcut(input('`', { meta: true }), TOOL_SHORTCUT_DEFAULTS, 'darwin'), 'openTerminal');
});

test('tool-window shortcuts respect custom bindings and reject wrong modifiers or IME', () => {
  const custom = normalizeToolShortcuts({
    toggleToolWindow: 'Mod+Alt+T',
    openBrowser: 'shift+mod+x',
    newToolTerminal: 'invalid',
  });
  assert.equal(custom.toggleToolWindow, 'Mod+Alt+T');
  assert.equal(custom.openBrowser, 'Mod+Shift+X');
  assert.equal(custom.newToolTerminal, TOOL_SHORTCUT_DEFAULTS.newToolTerminal);

  assert.equal(matchToolWindowShortcut(input('t', { control: true, alt: true }), custom, 'win32'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('†', { meta: true, alt: true, code: 'KeyT' }), custom, 'darwin'), 'toggleToolWindow');
  assert.equal(matchToolWindowShortcut(input('\\', { control: true }), custom, 'win32'), null);
  assert.equal(matchToolWindowShortcut(input('x', { meta: true, shift: true }), custom, 'darwin'), 'openBrowser');
  assert.equal(comboFromElectronInput(input('t', { control: true }), 'darwin'), '');
  assert.equal(comboFromElectronInput(input('t', { meta: true }), 'win32'), '');
  assert.equal(comboFromElectronInput(input('t', { meta: true, isComposing: true }), 'darwin'), '');
});

test('tool-window tab shortcuts support close, direct digit jump, and cycling safely across platforms', () => {
  assert.deepEqual(matchToolWindowTabAction(input('w', { meta: true }), 'darwin'), { type: 'close-active' });
  // Ctrl+W must pass through to bash/xterm on both platforms.
  assert.equal(matchToolWindowTabAction(input('w', { control: true }), 'darwin'), null);
  assert.equal(matchToolWindowTabAction(input('w', { control: true }), 'win32'), null);
  assert.deepEqual(matchToolWindowTabAction(input('W', { control: true, shift: true }), 'win32'), { type: 'close-active' });

  assert.deepEqual(matchToolWindowTabAction(input('1', { meta: true }), 'darwin'), { type: 'select-index', index: 0 });
  assert.deepEqual(matchToolWindowTabAction(input('9', { control: true }), 'linux'), { type: 'select-index', index: 8 });
  assert.equal(matchToolWindowTabAction(input('0', { meta: true }), 'darwin'), null);

  assert.deepEqual(matchToolWindowTabAction(input('Tab', { control: true }), 'darwin'), { type: 'cycle-tab', delta: 1 });
  assert.deepEqual(matchToolWindowTabAction(input('Tab', { control: true, shift: true }), 'win32'), { type: 'cycle-tab', delta: -1 });
  assert.deepEqual(matchToolWindowTabAction(input('{', { meta: true, shift: true }), 'darwin'), { type: 'cycle-tab', delta: -1 });
  assert.deepEqual(matchToolWindowTabAction(input('}', { meta: true, shift: true }), 'darwin'), { type: 'cycle-tab', delta: 1 });
});

test('native tool shortcuts use exactly the bindings shown in settings', async () => {
  const { SHORTCUT_ACTIONS } = await import('../../web/src/shared/lib/shortcuts.ts');
  const bindings = SHORTCUT_ACTIONS.filter(item => item.group === 'toolWindow');
  assert.deepEqual(TOOL_SHORTCUT_DEFAULTS, Object.fromEntries(bindings.map(item => [item.id, item.default])));
});
