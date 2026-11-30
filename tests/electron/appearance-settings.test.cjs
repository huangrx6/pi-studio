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
    tag: 4,
    control: 8,
    card: 12,
    panel: 16,
    round: 999,
  });

  getStudioDatabase().setSetting(KEYS.radiusStyle, 'soft');
  assert.equal(getRadiusStyle(), 'soft');
  assert.deepEqual(getRadiusPreset(), {
    tag: 6,
    control: 10,
    card: 16,
    panel: 22,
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

test('Dock follows appearance changes and lets a native icon catalog take over on macOS 26+', t => {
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
  const { watchSystemTheme } = require(modulePath);
  stub.mock.restore();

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
