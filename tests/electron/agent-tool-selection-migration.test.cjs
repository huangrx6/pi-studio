const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

installElectronSafeStorage(test);

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-tools-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  DEFAULT_AGENT_TOOLS,
  enabledMcpMethodNames,
  readAgentToolSelection,
  saveInstalledToolSelection,
} = require('../../electron/main/domains/tools/tool-selection.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('defaults include browser act tools', () => {
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_tabs'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_click'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_type'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_wait'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_inspect'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_extract'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_extract_pages'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_batch'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_highlight'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('browser_ask_user'));
  assert.ok(DEFAULT_AGENT_TOOLS.includes('workbench_refresh'));
  assert.ok(!DEFAULT_AGENT_TOOLS.includes('browser_evaluate'));
});

test('version 3 selections migrate through browser act tools', () => {
  const db = getStudioDatabase();
  db.setSetting('studio.agent.tools', {
    enabled: ['read', 'write', 'todo', 'mcp__*'],
    sources: {},
  });
  db.setSetting('studio.agent.tools.version', 3);
  const next = readAgentToolSelection(db);
  for (const name of [
    'browser_tabs', 'browser_open', 'browser_navigate', 'browser_snapshot', 'browser_screenshot',
    'browser_click', 'browser_hover', 'browser_type', 'browser_press', 'browser_drag',
    'browser_scroll', 'browser_wait', 'browser_select', 'browser_batch', 'browser_viewport',
    'browser_inspect', 'browser_extract', 'browser_discover_fields', 'browser_extract_pages', 'browser_console', 'browser_network',
    'browser_dialog', 'browser_download', 'browser_highlight', 'browser_ask_user', 'workbench_refresh',
    'desktop_status', 'desktop_apps', 'desktop_windows', 'desktop_launch', 'desktop_act', 'desktop_snapshot', 'desktop_screenshot',
    'desktop_click', 'desktop_type', 'desktop_scroll', 'desktop_drag', 'desktop_hotkey',
  ]) {
    assert.ok(next.enabled.includes(name), `missing ${name}`);
  }
  assert.ok(!next.enabled.includes('browser_evaluate'), 'evaluate must not auto-enable');
  assert.equal(db.getSetting('studio.agent.tools.version'), 18);
});

test('browser tool migrations respect default selections and leave custom profiles alone', () => {
  const db = getStudioDatabase();
  const profiles = 'studio.agent.toolProfiles.v1';
  const selected = 'studio.agent.tools';
  try {
    const cases = [
      [14, ['read'], []],
      [14, ['browser_snapshot'], ['browser_extract', 'browser_discover_fields']],
      [14, ['browser_*'], []],
      [15, ['browser_snapshot'], []],
      [15, ['browser_extract'], ['browser_discover_fields']],
      [16, ['browser_extract', 'browser_discover_fields'], []],
      [16, ['browser_extract', 'browser_click'], ['browser_extract_pages']],
      [16, ['browser_extract', 'browser_batch'], ['browser_extract_pages']],
      [16, ['browser_click'], []],
      [17, ['browser_open'], ['browser_ask_user']],
      [17, ['browser_click'], []],
    ];
    for (const [version, enabled, additions] of cases) {
      db.setSetting(selected, { enabled, sources: {} });
      db.setSetting(profiles, { profiles: { 'main-default': { enabled }, custom: { enabled: ['browser_snapshot'] } } });
      db.setSetting('studio.agent.tools.version', version);
      const expected = [...enabled, ...additions];
      assert.deepEqual(readAgentToolSelection(db).enabled, expected);
      assert.deepEqual(db.getSetting(profiles).profiles['main-default'].enabled, expected);
      assert.deepEqual(db.getSetting(profiles).profiles.custom.enabled, ['browser_snapshot']);
    }
  } finally {
    db.deleteSetting(profiles);
  }
});

test('version 12 removes the retired desktop tool from selections and every stored profile', () => {
  const db = getStudioDatabase();
  const key = 'studio.agent.tools';
  const profiles = 'studio.agent.toolProfiles.v1';
  const retired = 'desktop_search_chat';
  const keep = { source: 'builtin', label: 'Desktop', scope: 'builtin' };
  for (const withSelection of [true, false]) {
    const enabled = ['read', retired, 'desktop_*'];
    const sources = { read: keep, [retired]: keep };
    const store = { profiles: {
      'main-default': { enabled, sources },
      'temporary-default': { enabled: [retired] },
      custom: { enabled: ['read'], sources },
    }, workspaceProfiles: { '/project': 'custom' } };
    db.setSetting(profiles, store);
    db.setSetting('studio.agent.tools.version', 12);
    if (withSelection) db.setSetting(key, { enabled, sources });
    else db.deleteSetting(key);
    readAgentToolSelection(db);
    const after = db.getSetting(profiles);
    assert.deepEqual(after.profiles['main-default'], { enabled: ['read', 'desktop_*'], sources: { read: keep } });
    assert.deepEqual(after.profiles['temporary-default'], { enabled: [] });
    assert.deepEqual(after.profiles.custom, { enabled: ['read'], sources: { read: keep } });
    assert.deepEqual(after.workspaceProfiles, store.workspaceProfiles);
    if (withSelection) assert.deepEqual(db.getSetting(key).enabled, ['read', 'desktop_*']);
    else assert.equal(Object.hasOwn(db.getSettings(), key), false);
    readAgentToolSelection(db);
    assert.deepEqual(db.getSetting(profiles), after);
  }
  db.deleteSetting(profiles);
});

test('local saves preserve legacy MCP choices, including overlapping wildcards and offline methods', () => {
  const db = getStudioDatabase();
  const legacy = { enabled: ['read', 'mcp__docs__*', '*__inspect', 'mcp__offline__fetch'], sources: {} };
  db.setSetting('studio.agent.tools', legacy);
  const methods = ['mcp__docs__read', 'mcp__other__inspect', 'mcp__other__write', 'mcp__offline__fetch'].map(name => ({ name }));
  const effective = () => [...enabledMcpMethodNames(methods, readAgentToolSelection(db), db)];
  const expected = [methods[0].name, methods[1].name, methods[3].name];
  assert.deepEqual(effective(), expected);
  for (const local of [['*'], [], ['read', 'write']]) {
    saveInstalledToolSelection(local, db);
    assert.deepEqual(effective(), expected);
  }
  methods[0].enabledOverride = false;
  methods[2].enabledOverride = true;
  assert.deepEqual(effective(), [methods[1].name, methods[2].name, methods[3].name]);
  assert.deepEqual(saveInstalledToolSelection(['read', 'mcp__*'], db).enabled, ['read']);
  assert.deepEqual(effective(), [methods[1].name, methods[2].name, methods[3].name]);
});

test('method overrides survive independent writes, connection edits and a server rename', async () => {
  const db = getStudioDatabase();
  const server = { name: 'docs', transport: 'stdio', command: 'node', args: [] };
  db.upsertMcpServer(server);
  db.setMcpMethodEnabled('docs', 'docs.read', false);
  db.setMcpMethodEnabled('docs', 'docs_read', true);
  db.upsertMcpServer({ ...server, description: 'Updated' });
  const overrides = { 'docs.read': false, docs_read: true };
  assert.deepEqual((await db.getMcpServerAsync('docs')).methodAccess, overrides);
  db.db.exec("CREATE TRIGGER block_rename BEFORE DELETE ON weave_mcp_servers BEGIN SELECT RAISE(ABORT, 'interrupted rename'); END");
  await assert.rejects(db.upsertMcpServerAsync({ ...server, name: 'renamed' }, 'docs'), /interrupted rename/);
  assert.equal(db.getMcpServer('renamed'), undefined);
  assert.deepEqual(db.getMcpServer('docs').methodAccess, overrides);
  db.db.exec('DROP TRIGGER block_rename');
  await db.upsertMcpServerAsync({ ...server, name: 'renamed' }, 'docs');
  assert.deepEqual(db.getMcpServer('renamed').methodAccess, overrides);
  assert.equal(db.getMcpServer('docs'), undefined);
});
