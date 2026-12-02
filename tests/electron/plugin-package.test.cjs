const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
installElectronSafeStorage({ after });
const { validatePluginDirectory } = require('../../electron/main/domains/plugins/plugin-package.cjs');
const {
  preparePluginInstall,
  installPreparedPlugin,
  uninstallPlugin,
  pluginPathEnvPrefixes,
  listInstalledPlugins,
} = require('../../electron/main/domains/plugins/plugin-distribution.cjs');

const example = path.resolve(__dirname, '../../examples/plugins/toolkit-starter');

test('plugin preview reports the installed Studio version before parsing newer panel fields', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-compatibility-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const previousUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_USER_DATA = path.join(directory, 'profile');
  t.after(() => {
    if (previousUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = previousUserData;
  });
  const pluginDirectory = path.join(directory, 'plugin');
  fs.mkdirSync(path.join(pluginDirectory, 'extension', 'ui'), { recursive: true });
  fs.writeFileSync(path.join(pluginDirectory, 'extension', 'ui', 'index.html'), '<!doctype html><html></html>\n');
  fs.writeFileSync(path.join(pluginDirectory, 'extension', 'extension.mjs'), 'export function activate() { return {}; }\n');
  fs.writeFileSync(path.join(pluginDirectory, 'pi-studio.plugin.json'), JSON.stringify({
    format: 1,
    kind: 'plugin',
    id: 'studio.future-canvas',
    name: 'Future Canvas',
    version: '2.0.0',
    publisher: 'Pi Studio',
    description: 'Requires a future Pi Studio version.',
    provides: { extension: { path: 'extension' } },
  }));
  fs.writeFileSync(path.join(pluginDirectory, 'extension', 'pi-studio.extension.json'), JSON.stringify({
    format: 1,
    id: 'studio.future-canvas',
    name: 'Future Canvas',
    version: '2.0.0',
    author: 'Pi Studio',
    publisher: 'Pi Studio',
    license: 'MIT',
    engines: { piStudio: '>=100.0.0' },
    description: 'Future extension.',
    permissions: ['ui.panels'],
    runtime: { durableEntry: 'extension.mjs' },
    contributes: {
      panels: [
        {
          id: 'main',
          title: 'Future Canvas',
          slot: 'tool.view',
          futurePanelField: true,
          view: { entry: 'ui/index.html', sourceId: 'scene', scope: 'session' },
        },
      ],
      dataSources: [{ id: 'scene', title: 'Scene' }],
    },
  }));

  await assert.rejects(preparePluginInstall(pluginDirectory), {
    code: 'INCOMPATIBLE_EXTENSION',
    message: `Future Canvas 需要 Pi Studio >=100.0.0，当前版本为 ${require('../../package.json').version}。`,
  });
  assert.equal(fs.existsSync(path.join(process.env.PI_STUDIO_USER_DATA, 'cache', 'quarantine', 'plugins')), false);
});

test('example toolkit-starter plugin validates', () => {
  const result = validatePluginDirectory(example);
  assert.equal(result.manifest.id, 'example.toolkit-starter');
  assert.ok(result.manifest.provides.mcp.length >= 1);
  assert.ok(result.manifest.provides.skills.length >= 1);
  assert.ok(result.manifest.provides.cli.length >= 1);
  assert.ok(result.contentHash);
});

test('prepare and install plugin registers mcp skill cli with ownership', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  // Reset singleton db if any
  const { closeStudioDatabase, getStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const db = getStudioDatabase();
  assert.equal(db.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(db.listPlugins().length, 0);

  const preview = await preparePluginInstall(example);
  assert.equal(preview.canInstall, true);
  assert.equal(preview.id, 'example.toolkit-starter');
  assert.ok(preview.provides.mcp.some((item) => item.name === 'toolkit-demo'));

  const installed = installPreparedPlugin(preview.token, { confirmExecution: () => true });
  assert.equal(installed.plugin.id, 'example.toolkit-starter');
  assert.deepEqual(installed.installed.mcp, ['toolkit-demo']);
  assert.ok(installed.installed.skills.some((item) => item.name === 'toolkit-demo'));
  assert.deepEqual(installed.installed.cli, ['toolkit']);

  const mcp = db.getMcpServer('toolkit-demo');
  assert.equal(mcp.origin, 'plugin');
  assert.equal(mcp.ownerPluginId, 'example.toolkit-starter');
  assert.equal(mcp.managed, true);
  assert.ok(path.isAbsolute(mcp.args[0]));
  assert.ok(mcp.args[0].endsWith('mcp-server.mjs'));

  const skill = db.listSkillInstallations().find((item) => item.name === 'toolkit-demo');
  assert.equal(skill.origin, 'plugin');
  assert.equal(skill.ownerPluginId, 'example.toolkit-starter');

  const { discoverSkills } = require('../../electron/main/domains/skills/index.cjs');
  const discovered = discoverSkills(directory).skills.find((item) => item.name === 'toolkit-demo');
  assert.ok(discovered);
  assert.equal(discovered.origin, 'plugin');
  assert.equal(discovered.ownerPluginId, 'example.toolkit-starter');
  assert.equal(discovered.managed, true);

  const prefixes = pluginPathEnvPrefixes();
  assert.ok(prefixes.some((item) => item.includes(path.join('plugins', 'example.toolkit-starter'))));

  assert.equal(listInstalledPlugins().length, 1);

  const removed = uninstallPlugin('example.toolkit-starter');
  assert.ok(removed.removed.mcp.includes('toolkit-demo'));
  assert.equal(db.getMcpServer('toolkit-demo'), undefined);
  assert.equal(db.getPlugin('example.toolkit-starter'), undefined);
  assert.equal(listInstalledPlugins().length, 0);
});

test('soft-disable hides plugin skills from discovery but keeps package files', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-disable-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const preview = await preparePluginInstall(example);
  installPreparedPlugin(preview.token, { confirmExecution: () => true });
  const { setPluginEnabled } = require('../../electron/main/domains/plugins/plugin-distribution.cjs');
  setPluginEnabled('example.toolkit-starter', false);

  const mcp = getStudioDatabase().getMcpServer('toolkit-demo');
  assert.equal(mcp.enabled, false);

  const { discoverSkills } = require('../../electron/main/domains/skills/index.cjs');
  const listed = discoverSkills(directory);
  const names = listed.skills.map((item) => item.name);
  assert.ok(!names.includes('toolkit-demo'), `disabled plugin skill still listed: ${JSON.stringify(names)}`);

  // Re-enable restores discovery.
  setPluginEnabled('example.toolkit-starter', true);
  const restored = discoverSkills(directory).skills.map((item) => item.name);
  assert.ok(restored.includes('toolkit-demo'), `re-enabled plugin skill missing: ${JSON.stringify(restored)}`);
});

test('plugin distribution extracts skill descriptions and extension tool/panel/command details', (t) => {
  const { readSkillMeta, readExtensionSummaryFromDisk } = require('../../electron/main/domains/plugins/plugin-distribution.cjs');
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-meta-'));
  t.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(fixtureRoot, 'skills', 'demo-reporting'), { recursive: true });
  fs.mkdirSync(path.join(fixtureRoot, 'extension'), { recursive: true });
  fs.writeFileSync(path.join(fixtureRoot, 'skills', 'demo-reporting', 'SKILL.md'), [
    '---',
    'name: demo-reporting',
    'description: Generate structured progress reports.',
    '---',
    '# Demo Reporting',
  ].join('\n'));
  fs.writeFileSync(path.join(fixtureRoot, 'extension', 'pi-studio.extension.json'), JSON.stringify({
    format: 1,
    id: 'studio.demo-board',
    name: '示例看板',
    version: '1.0.0',
    permissions: ['agent.tools', 'ui.panels', 'ui.data', 'ui.commands'],
    contributes: {
      tools: [
        { name: 'demo_list', description: '列出任务。' },
        { name: 'demo_create', description: '创建任务。' },
      ],
      panels: [
        { id: 'board', title: '示例看板', slot: 'tool.view', view: { entry: 'ui/index.html', sourceId: 'board', scope: 'global' } },
      ],
      commands: [
        { id: 'demoboard', title: '打开示例看板', placement: 'composer', action: { kind: 'openPanel', panelId: 'board' } },
      ],
    },
  }));

  const skill = readSkillMeta(path.join(fixtureRoot, 'skills', 'demo-reporting'));
  assert.equal(skill.name, 'demo-reporting');
  assert.ok(skill.description.length > 0, 'skill description should be extracted');

  const ext = readExtensionSummaryFromDisk(fixtureRoot, 'extension');
  assert.ok(ext, 'extension summary should load');
  assert.equal(ext.panels.length, 1);
  assert.equal(ext.panels[0].title, '示例看板');
  assert.equal(ext.panels[0].scope, 'global');
  assert.equal(ext.commands.length, 1);
  assert.equal(ext.commands[0].id, 'demoboard');
  assert.equal(ext.toolDetails.length, 2);
  assert.ok(ext.toolDetails.every(tool => tool.name && tool.description.length > 0), 'every tool should include its description');
});
