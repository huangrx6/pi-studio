const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const {
  DEFAULT_FLOATING_WORKSPACE_PREFERENCES,
  expandHomePath,
  getFloatingWorkspacePreferences,
  loadDetachedToolBounds,
  normalizeFloatingWorkspacePreferences,
  resolveTerminalStartCwd,
  saveDetachedToolBounds,
  setFloatingWorkspacePreferences,
  subscribeFloatingWorkspacePreferences,
} = require('../../electron/main/services/tool-window/settings.cjs');

function createMockDb() {
  const store = new Map();
  return {
    getSetting(key) {
      return store.has(key) ? store.get(key) : null;
    },
    getSettingWithRecovery(key, _fallback, normalize) {
      const value = store.has(key) ? store.get(key) : null;
      return normalize ? normalize(value) : value;
    },
    setSetting(key, value) {
      store.set(key, value);
    },
  };
}

test('normalizeFloatingWorkspacePreferences applies defaults and rejects invalid values', () => {
  assert.deepEqual(normalizeFloatingWorkspacePreferences(null), DEFAULT_FLOATING_WORKSPACE_PREFERENCES);
  assert.equal(DEFAULT_FLOATING_WORKSPACE_PREFERENCES.scopeMode, 'global');
  assert.deepEqual(normalizeFloatingWorkspacePreferences({
    enabled: false,
    launcherPosition: 'floating',
    defaultTerminalCwd: '~/projects',
    terminalCwdPolicy: 'always-default',
    emptyPanelAction: 'terminal',
    defaultWindowMode: 'DETACHED',
    // A retired size setting in an older profile must not reach the UI.
    defaultSizePreset: 'large',
    rememberPlacement: false,
    alwaysOnTop: true,
    scopeMode: 'per-session',
    autoHideOnDialog: false,
    quitPolicy: 'clear',
  }), {
    enabled: false,
    launcherPosition: 'floating',
    defaultTerminalCwd: '~/projects',
    terminalCwdPolicy: 'always-default',
    emptyPanelAction: 'terminal',
    defaultWindowMode: 'detached',
    rememberPlacement: false,
    alwaysOnTop: true,
    scopeMode: 'per-session',
    autoHideOnDialog: false,
    quitPolicy: 'clear',
  });

  const recovered = normalizeFloatingWorkspacePreferences({
    launcherPosition: 'invalid',
    defaultTerminalCwd: 'relative/path',
    defaultWindowMode: 'outside',
    terminalCwdPolicy: 'bogus',
    emptyPanelAction: 'unknown',
    scopeMode: 'multi',
    quitPolicy: 'panic',
  });
  assert.deepEqual(recovered, DEFAULT_FLOATING_WORKSPACE_PREFERENCES);
});

test('expandHomePath and resolveTerminalStartCwd honor workspace-first vs always-default policies', () => {
  const home = os.homedir();
  assert.equal(expandHomePath('~'), home);
  assert.equal(expandHomePath('~/Documents'), path.join(home, 'Documents'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-fw-cwd-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-fw-ws-'));
  try {
    const prefsWorkspaceFirst = normalizeFloatingWorkspacePreferences({
      defaultTerminalCwd: tmpDir,
      terminalCwdPolicy: 'workspace-first',
    });
    assert.equal(resolveTerminalStartCwd(wsDir, prefsWorkspaceFirst), wsDir);
    assert.equal(resolveTerminalStartCwd('', prefsWorkspaceFirst), tmpDir);
    assert.equal(resolveTerminalStartCwd('/path/does/not/exist', prefsWorkspaceFirst), tmpDir);

    const prefsAlwaysDefault = normalizeFloatingWorkspacePreferences({
      defaultTerminalCwd: tmpDir,
      terminalCwdPolicy: 'always-default',
    });
    assert.equal(resolveTerminalStartCwd(wsDir, prefsAlwaysDefault), tmpDir);

    const prefsMissingDefault = normalizeFloatingWorkspacePreferences({
      defaultTerminalCwd: path.join(tmpDir, 'missing-subdir'),
      terminalCwdPolicy: 'always-default',
    });
    assert.equal(resolveTerminalStartCwd(wsDir, prefsMissingDefault), home);
    const file = path.join(tmpDir, 'file.txt');
    fs.writeFileSync(file, '');
    assert.equal(resolveTerminalStartCwd(file, prefsWorkspaceFirst), tmpDir);
    const db = createMockDb();
    setFloatingWorkspacePreferences({ defaultTerminalCwd: tmpDir }, db);
    assert.throws(() => setFloatingWorkspacePreferences({ defaultTerminalCwd: 'relative/path' }, db), /绝对路径/);
    assert.throws(() => setFloatingWorkspacePreferences({ defaultTerminalCwd: file }, db), /文件夹/);
    assert.equal(getFloatingWorkspacePreferences(db).defaultTerminalCwd, tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('settings persistence, subscribers, and placement save/clear roundtrip', () => {
  const db = createMockDb();
  const seen = [];
  const off = subscribeFloatingWorkspacePreferences((next) => seen.push(next));
  try {
    assert.deepEqual(getFloatingWorkspacePreferences(db), DEFAULT_FLOATING_WORKSPACE_PREFERENCES);
    const updated = setFloatingWorkspacePreferences({
      launcherPosition: 'both',
      scopeMode: 'per-session',
      quitPolicy: 'keep',
    }, db);
    assert.equal(updated.launcherPosition, 'both');
    assert.equal(updated.scopeMode, 'per-session');
    assert.equal(updated.quitPolicy, 'keep');
    assert.equal(seen.length, 1);
    assert.deepEqual(getFloatingWorkspacePreferences(db), updated);

    // One-time migration upgrades legacy default per-session to global, while honoring explicit per-session after.
    const legacyDb = createMockDb();
    legacyDb.setSetting('studio.floatingWorkspace.preferences', { ...DEFAULT_FLOATING_WORKSPACE_PREFERENCES, scopeMode: 'per-session' });
    assert.equal(getFloatingWorkspacePreferences(legacyDb).scopeMode, 'global');
    setFloatingWorkspacePreferences({ scopeMode: 'per-session' }, legacyDb);
    assert.equal(getFloatingWorkspacePreferences(legacyDb).scopeMode, 'per-session');

    assert.equal(loadDetachedToolBounds(db), null);
    const detached = { x: -720, y: 70, width: 640, height: 440 };
    saveDetachedToolBounds(detached, db);
    assert.deepEqual(loadDetachedToolBounds(db), detached);
    saveDetachedToolBounds(null, db);
    assert.equal(loadDetachedToolBounds(db), null);
  } finally {
    off();
  }
});
