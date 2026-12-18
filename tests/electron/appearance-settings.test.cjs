const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-appearance-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const {
  KEYS,
  RADIUS_PRESETS,
  getRadiusPreset,
  getRadiusStyle,
  normalizeRadiusStyle,
} = require('../../electron/main/core/app-settings.cjs');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('the Studio radius preset is persisted for native surfaces and menu-bar UI', () => {
  assert.equal(normalizeRadiusStyle('invalid'), 'standard');
  assert.deepEqual(RADIUS_PRESETS.standard, {
    tag: 3,
    control: 6,
    card: 10,
    panel: 12,
    round: 999,
  });

  getStudioDatabase().setSetting(KEYS.radiusStyle, 'soft');
  assert.equal(getRadiusStyle(), 'soft');
  assert.deepEqual(getRadiusPreset(), {
    tag: 4,
    control: 8,
    card: 12,
    panel: 16,
    round: 999,
  });

  getStudioDatabase().setSetting(KEYS.radiusStyle, 'not-a-style');
  assert.equal(getRadiusStyle(), 'standard');
  assert.deepEqual(getRadiusPreset('square'), {
    tag: 0,
    control: 0,
    card: 0,
    panel: 0,
    round: 0,
  });
});

function mockWindowService(t) {
  const { EventEmitter } = require('node:events');
  const Module = require('node:module');
  const nativeTheme = new EventEmitter();
  nativeTheme.shouldUseDarkColors = false;
  const received = [];
  const app = { isPackaged: false, dock: { setIcon: file => received.push(path.basename(file)) } };
  const modulePath = require.resolve('../../electron/main/services/window/index.cjs');
  const originalLoad = Module._load;
  const stub = t.mock.method(Module, '_load', function(request, parent, isMain) {
    if (request === 'electron' && parent?.filename === modulePath) return { app, nativeTheme };
    return originalLoad.call(this, request, parent, isMain);
  });
  const service = require(modulePath);
  t.after(() => { delete require.cache[modulePath]; });
  stub.mock.restore();
  return { app, nativeTheme, received, ...service };
}

test('all radius presets match the renderer, menu bar and standalone windows', async t => {
  const { RADIUS_PRESETS: rendererPresets, normalizePreferences } = await import('../../web/src/shared/lib/preferences.ts');
  const { resolveWindowAppearance } = require('../../electron/main/domains/appearance/theme.cjs');
  const { applyAppearance, nativeTheme } = mockWindowService(t);
  nativeTheme.themeSource = 'light';
  assert.deepEqual(rendererPresets, RADIUS_PRESETS);
  assert.deepEqual(RADIUS_PRESETS.rounded, { tag: 5, control: 10, card: 16, panel: 20, round: 999 });
  for (const [radiusStyle, preset] of Object.entries(rendererPresets)) {
    assert.equal(normalizePreferences({ radiusStyle }).radiusStyle, radiusStyle);
    applyAppearance('light', 'ocean', radiusStyle);
    assert.equal(getRadiusStyle(), radiusStyle);
    assert.deepEqual(getRadiusPreset(), preset);
    assert.equal(resolveWindowAppearance(nativeTheme).radiusStyle, radiusStyle);
  }
  assert.throws(() => applyAppearance('light', 'ocean', 10), /无效的圆角风格/);
});

test('Dock follows appearance changes and lets a native icon catalog take over on macOS 26+', t => {
  const { app, nativeTheme, received, watchSystemTheme } = mockWindowService(t);

  function switchThemes() {
    nativeTheme.removeAllListeners('updated');
    nativeTheme.shouldUseDarkColors = false;
    received.length = 0;
    watchSystemTheme();
    nativeTheme.emit('updated');
    nativeTheme.shouldUseDarkColors = true;
    nativeTheme.emit('updated');
    return [...received];
  }
  const fallback = ['icon-light.png', 'icon.png'];
  assert.deepEqual(switchThemes(), fallback);
  app.isPackaged = true;
  process.resourcesPath = temporary;
  process.getSystemVersion = () => '26.0';
  t.after(() => { delete process.resourcesPath; delete process.getSystemVersion; });
  assert.deepEqual(switchThemes(), fallback);
  fs.writeFileSync(path.join(temporary, 'Assets.car'), '');
  assert.deepEqual(switchThemes(), []);
  process.getSystemVersion = () => '15.7';
  assert.deepEqual(switchThemes(), fallback);
  app.dock = undefined;
  assert.deepEqual(switchThemes(), []);
});

test('theme changes restore macOS buttons synchronously and coalesce pending Dock work', t => {
  const { setWindow } = require('../../electron/main/core/state.cjs');
  const { nativeTheme, received, watchSystemTheme, applyAppearance } = mockWindowService(t);
  const positions = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  setWindow({
    isDestroyed: () => false,
    isVisible: () => true,
    isFullScreen: () => false,
    setWindowButtonPosition: value => positions.push(value),
    setBackgroundColor() {},
    setIcon() {},
  });
  t.after(() => setWindow(null));
  nativeTheme.themeSource = 'light';
  watchSystemTheme();
  positions.length = 0;
  nativeTheme.shouldUseDarkColors = true;
  applyAppearance('dark');
  if (process.platform === 'darwin') assert.deepEqual(positions, [{ x: 16, y: 17 }]);
  assert.deepEqual(received, ['icon-light.png']);
  nativeTheme.shouldUseDarkColors = false;
  applyAppearance('light');
  t.mock.timers.runAll();
  assert.deepEqual(received, ['icon-light.png']);
  nativeTheme.shouldUseDarkColors = true;
  nativeTheme.emit('updated');
  t.mock.timers.runAll();
  assert.deepEqual(received, ['icon-light.png', 'icon.png']);
});

test('detached tool chrome stays in sync until the window closes', t => {
  const { EventEmitter } = require('node:events');
  const { trackCompanionWindow, nativeTheme, watchSystemTheme } = mockWindowService(t);
  const win = new EventEmitter();
  const positions = [];
  let backgrounds = 0;
  Object.assign(win, {
    isDestroyed: () => false,
    isFullScreen: () => false,
    setWindowButtonPosition: value => positions.push(value),
    setBackgroundColor: () => backgrounds++,
  });
  trackCompanionWindow(win);
  watchSystemTheme();
  win.isFullScreen = () => true;
  nativeTheme.emit('updated');
  win.emit('closed');
  nativeTheme.emit('updated');
  assert.equal(backgrounds, 2);
  if (process.platform === 'darwin') assert.deepEqual(positions, [{ x: 16, y: 17 }]);
});
