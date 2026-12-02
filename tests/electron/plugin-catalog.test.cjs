const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
installElectronSafeStorage({ after });

const repoRoot = path.resolve(__dirname, '../..');
// Minimal valid 1x1 PNG (> 33 bytes, valid signature + IHDR) for icon extraction tests.
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function createFixtureRegistry(baseDir) {
  const { walkFiles, treeSha256 } = require('../../electron/main/domains/plugins/plugin-package.cjs');
  const pkgDir = path.join(baseDir, 'packages', 'demo-board');
  fs.mkdirSync(path.join(pkgDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, 'extension', 'ui'), { recursive: true });
  fs.mkdirSync(path.join(pkgDir, 'skills', 'demo-reporting'), { recursive: true });

  fs.writeFileSync(path.join(pkgDir, 'assets', 'icon.png'), SAMPLE_PNG);
  fs.writeFileSync(path.join(pkgDir, 'extension', 'ui', 'index.html'), '<!doctype html><html><body>Demo</body></html>\n');
  fs.writeFileSync(path.join(pkgDir, 'skills', 'demo-reporting', 'SKILL.md'), [
    '---',
    'name: demo-reporting',
    'description: Summarize demo board items cleanly.',
    '---',
    '# Demo Reporting',
  ].join('\n'));
  fs.writeFileSync(path.join(pkgDir, 'pi-studio.plugin.json'), JSON.stringify({
    format: 1,
    kind: 'plugin',
    id: 'studio.demo-board',
    name: '示例看板',
    version: '1.2.0',
    publisher: 'Pi Studio',
    description: '自包含测试用示例看板插件。',
    category: 'productivity',
    icon: 'assets/icon.png',
    provides: {
      extension: { path: 'extension' },
      skills: [{ path: 'skills/demo-reporting' }],
    },
  }, null, 2));
  fs.writeFileSync(path.join(pkgDir, 'extension', 'pi-studio.extension.json'), JSON.stringify({
    format: 1,
    id: 'studio.demo-board',
    name: '示例看板',
    version: '1.2.0',
    author: 'Pi Studio',
    publisher: 'Pi Studio',
    license: 'MIT',
    engines: { piStudio: '>=0.0.13' },
    description: '测试用全局沙箱视图插件。',
    permissions: ['agent.tools', 'ui.panels', 'ui.data', 'ui.commands'],
    runtime: { durableEntry: 'extension.mjs' },
    contributes: {
      tools: [
        { name: 'demo_board_list', description: '查询示例看板条目。' },
        { name: 'demo_board_create', description: '新增示例看板条目。' },
      ],
      panels: [
        {
          id: 'board',
          title: '示例看板',
          slot: 'tool.view',
          description: '跨工作区共享示例看板。',
          view: { entry: 'ui/index.html', sourceId: 'board-data', scope: 'global' },
        },
      ],
      commands: [
        {
          id: 'demoboard',
          title: '打开示例看板',
          description: '打开示例看板视图。',
          placement: 'composer',
          action: { kind: 'openPanel', panelId: 'board' },
        },
      ],
      dataSources: [{ id: 'board-data', title: '示例数据' }],
    },
  }, null, 2));
  fs.writeFileSync(path.join(pkgDir, 'extension', 'extension.mjs'), `
export function activate({ dataDirectory }) {
  return {
    durableExtension: {
      name: 'studio.demo-board',
      tools: [
        { name: 'demo_board_list', description: 'List items', replay: 'safe', parameters: { type: 'object', properties: {} }, async execute() { return { output: [{ type: 'text', text: JSON.stringify({ dataDirectory }) }] }; } },
        { name: 'demo_board_create', description: 'Create item', parameters: { type: 'object', properties: {} }, async execute() { return { output: [{ type: 'text', text: '{}' }] }; } },
      ],
    },
    dataSources: {
      'board-data': {
        read: () => ({ viewData: { total: 0 } }),
        invoke: () => ({ ok: true }),
      },
    },
    cleanup() {},
  };
}
`);

  const hash = treeSha256(walkFiles(pkgDir).files);
  const registry = {
    schemaVersion: 1,
    name: '测试官方插件源',
    updatedAt: '2026-12-02T00:00:00.000Z',
    plugins: [
      {
        id: 'studio.demo-board',
        name: '示例看板',
        publisher: 'Pi Studio',
        summary: '用于验证市场安装与沙箱加载。',
        description: '完整支持工具、技能与沙箱视图。',
        category: 'productivity',
        icon: 'assets/icon.png',
        keywords: ['kanban', 'mermaid', 'demo'],
        provides: { skills: ['demo-reporting'], extension: true },
        versions: [
          {
            version: '1.2.0',
            packagePath: 'packages/demo-board',
            sha256: hash,
            publishedAt: '2026-12-02T00:00:00.000Z',
          },
        ],
      },
    ],
  };
  fs.writeFileSync(path.join(baseDir, 'registry.json'), JSON.stringify(registry, null, 2));
  return { registryRoot: baseDir, pkgDir };
}

test('official registry installs workbench plugins and loads their declared UI and AI tools', async (t) => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-fixture-official-'));
  const { registryRoot } = createFixtureRegistry(fixtureRoot);
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = registryRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-market-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });

  const {
    pluginMarketSnapshot,
    resolveMarketInstallSource,
    officialPluginsRoot,
  } = require('../../electron/main/domains/plugins/plugin-catalog.cjs');
  const {
    preparePluginInstall,
    installPreparedPlugin,
    uninstallPlugin,
  } = require('../../electron/main/domains/plugins/plugin-distribution.cjs');

  assert.equal(officialPluginsRoot(), registryRoot);
  const snapshot = await pluginMarketSnapshot();
  assert.ok(snapshot.sources.some((item) => item.id === 'official'));
  const item = snapshot.plugins.find(plugin => plugin.id === 'studio.demo-board');
  assert.ok(item);
  assert.equal(item.provides.mcp, 0);
  assert.equal(item.provides.extension, true);
  assert.match(item.iconDataUrl, /^data:image\/png;base64,/);
  assert.equal(item.installed, false);

  const resolved = await resolveMarketInstallSource(item.id);
  assert.ok(fs.existsSync(resolved.source));
  assert.match(resolved.expectedSha256, /^[a-f0-9]{64}$/);
  const preview = await preparePluginInstall(resolved.source, { expectedSha256: resolved.expectedSha256 });
  assert.equal(preview.version, resolved.version);
  assert.equal(preview.canInstall, true);
  const installed = installPreparedPlugin(preview.token, { confirmExecution: () => true });
  assert.equal(installed.plugin.id, item.id);
  assert.deepEqual(installed.installed.extension, ['user:studio.demo-board']);

  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { loadRuntimeExtension } = require('../../electron/main/domains/extensions/studio-extensions.cjs');
  const { readAgentToolSelection } = require('../../electron/main/domains/tools/tool-selection.cjs');
  const db = getStudioDatabase();
  const row = db.getExtension('user:studio.demo-board');
  assert.ok(row.source.endsWith('/extension/pi-studio.extension.json'));
  assert.equal(row.manifest.contributes.panels[0].view.sourceId, 'user:studio.demo-board/board-data');
  assert.equal(row.manifest.contributes.panels[0].view.entry, 'ui/index.html');
  assert.equal(row.manifest.contributes.panels[0].view.scope, 'global');
  const active = await loadRuntimeExtension(row, directory);
  try {
    assert.deepEqual(active.extension.tools.map(tool => tool.name), ['demo_board_list', 'demo_board_create']);
    assert.deepEqual(
      active.extension.tools.filter(tool => tool.replay === 'safe').map(tool => tool.name),
      ['demo_board_list'],
    );
    assert.equal(typeof active.dataSources.get('board-data').invoke, 'function');
    assert.ok(readAgentToolSelection(db).enabled.includes('demo_board_list'));
  } finally {
    await active.cleanup();
  }

  const afterInstall = await pluginMarketSnapshot({ query: 'demo' });
  const listed = afterInstall.plugins.find((plugin) => plugin.id === item.id);
  assert.equal(listed.installed, true);

  uninstallPlugin(item.id);
  assert.equal(db.getExtension(row.id), undefined);
  assert.ok(!readAgentToolSelection(db).enabled.includes('demo_board_list'));
});

test('directory source lists nested plugin packages', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-dir-src-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = path.join(directory, 'empty-official');
  fs.mkdirSync(process.env.PI_STUDIO_OFFICIAL_PLUGINS, { recursive: true });
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const {
    addPluginSource,
    pluginMarketSnapshot,
  } = require('../../electron/main/domains/plugins/plugin-catalog.cjs');

  const examples = path.join(repoRoot, 'examples/plugins');
  addPluginSource({
    name: 'Examples',
    type: 'directory',
    location: examples,
  });
  const snapshot = await pluginMarketSnapshot({ query: 'starter' });
  assert.ok(snapshot.plugins.some((item) => item.id === 'example.toolkit-starter'));
});

test('search filters by category and keyword', async (t) => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-fixture-search-'));
  const { registryRoot } = createFixtureRegistry(fixtureRoot);
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = registryRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-search-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });
  const { pluginMarketSnapshot } = require('../../electron/main/domains/plugins/plugin-catalog.cjs');
  const hit = await pluginMarketSnapshot({ query: 'mermaid' });
  assert.ok(hit.plugins.some((item) => item.id === 'studio.demo-board'));
  const miss = await pluginMarketSnapshot({ category: 'nonexistent-category' });
  assert.equal(miss.plugins.length, 0);
});

test('remote catalog reads share a request, expire, retain offline results and invalidate removed sources', async t => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-fixture-cache-'));
  const { registryRoot } = createFixtureRegistry(fixtureRoot);
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = registryRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-catalog-cache-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });
  const modulePath = require.resolve('../../electron/main/domains/plugins/plugin-catalog.cjs');
  let market = require(modulePath);
  const registry = { plugins: [{
    id: 'unit.example', name: 'Example', publisher: 'test', versions: [{ version: '1.0.0', download: './one.zip' }],
  }] };
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let requests = 0;
  let offline = false;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    if (offline) throw new Error('offline');
    return new Response(JSON.stringify(registry));
  });
  const input = { name: 'Cache Test', type: 'registry', location: 'https://plugins.example.org/registry.json' };
  const { id: sourceId } = market.addPluginSource(input);
  const local = await market.pluginMarketSnapshot({ localOnly: true });
  assert.ok(local.plugins.some(item => item.sourceId === 'official'));
  assert.ok(local.sources.some(item => item.id === sourceId));
  assert.ok(!local.catalogs.some(item => item.source.id === sourceId));
  assert.equal(requests, 0);
  const read = (options = {}) => market.pluginMarketSnapshot({ sourceId, ...options });
  const [first, filtered] = await Promise.all([read(), read({ query: 'missing' })]);
  assert.equal(first.plugins[0].id, 'unit.example');
  assert.equal(filtered.plugins.length, 0);
  now += 4 * 60_000;
  assert.equal((await read()).expiresAt, first.expiresAt, 'opening the directory does not renew the TTL');
  assert.equal(requests, 1);
  now = first.expiresAt;
  registry.plugins[0].name = 'Updated example';
  assert.equal((await read()).plugins[0].name, 'Updated example');
  assert.equal(requests, 2);
  // Reloading the service discards all in-memory entries, as on application restart.
  delete require.cache[modulePath];
  market = require(modulePath);
  offline = true;
  assert.equal((await read()).plugins[0].name, 'Updated example');
  assert.equal(requests, 2, 'a fresh disk snapshot opens without a network request');
  now += 5 * 60_000 + 1;
  const preview = await read({ cachedOnly: true });
  assert.equal(preview.plugins[0].name, 'Updated example');
  assert.ok(preview.expiresAt < now);
  assert.equal(requests, 2, 'show expired disk contents before attempting to connect');
  const fallback = await read();
  assert.equal(fallback.plugins[0].name, 'Updated example');
  assert.match(fallback.errors[0].message, /上次.*offline/);
  await assert.rejects(market.resolveMarketInstallSource('unit.example', { sourceId }), /无法确认插件源中的安装版本/);
  await read();
  assert.equal(requests, 3);
  market.removePluginSource(sourceId);
  assert.equal(market.addPluginSource(input).id, sourceId);
  assert.equal((await read()).plugins.length, 0);
  assert.equal(requests, 4);
  offline = false;
  assert.deepEqual((await read({ refresh: true })).errors, []);
});

test('default official source uses remote GitHub registry, installs downloaded ZIP with sha256, resolves remote icons, and prefers higher/user versions', async t => {
  const { createZipArchive } = require('../../electron/main/domains/extensions/extension-archive.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-remote-official-'));
  delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const starterDir = path.join(repoRoot, 'examples/plugins/toolkit-starter');
  const entries = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        entries.push({
          path: path.relative(starterDir, full).split(path.sep).join('/'),
          content: fs.readFileSync(full),
        });
      }
    }
  };
  walk(starterDir);
  const zipBytes = createZipArchive(entries);
  const zipSha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');

  const officialRegistry = {
    schemaVersion: 1,
    name: 'Pi Studio 官方插件',
    updatedAt: '2026-12-02T00:00:00.000Z',
    plugins: [
      {
        id: 'example.toolkit-starter',
        name: 'Toolkit Starter',
        publisher: 'Pi Studio',
        summary: 'Remote official package',
        icon: 'icons/example.toolkit-starter.png',
        media: {
          cover: { dark: 'previews/starter-cover-dark.webp', light: 'previews/starter-cover-light.webp' },
          preview: { dark: 'previews/starter-preview-dark.webp', light: 'previews/starter-preview-light.webp' },
          alt: 'Starter preview',
          example: 'Try starter command',
        },
        provides: {
          skills: ['toolkit-demo'],
          skillDetails: [{ path: 'skills/toolkit-demo', name: 'toolkit-demo', description: 'Demo skill' }],
          extension: true,
          extensionDetails: {
            path: 'extension',
            tools: ['demo_tool'],
            toolDetails: [{ name: 'demo_tool', description: 'Demo tool' }],
            panels: [{ id: 'main', title: 'Demo Panel', scope: 'global' }],
            commands: [{ id: 'demo', title: 'Open Demo' }],
          },
        },
        versions: [
          {
            version: '0.1.0',
            download: 'dist/example.toolkit-starter-0.1.0.zip',
            sha256: zipSha256,
            size: zipBytes.length,
          },
        ],
      },
    ],
  };

  const modulePath = require.resolve('../../electron/main/domains/plugins/plugin-catalog.cjs');
  delete require.cache[modulePath];
  const market = require(modulePath);
  const {
    preparePluginInstall,
    installPreparedPlugin,
    uninstallPlugin,
  } = require('../../electron/main/domains/plugins/plugin-distribution.cjs');

  assert.equal(market.DEFAULT_OFFICIAL_REGISTRY_URL, 'https://huangrx6.github.io/pi-studio-plugins/registry.json');
  assert.equal(market.listPluginSources()[0].location, market.DEFAULT_OFFICIAL_REGISTRY_URL);

  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href === market.DEFAULT_OFFICIAL_REGISTRY_URL) {
      return new Response(JSON.stringify(officialRegistry), { status: 200 });
    }
    if (href === 'https://huangrx6.github.io/pi-studio-plugins/dist/example.toolkit-starter-0.1.0.zip') {
      return new Response(zipBytes, { status: 200 });
    }
    if (href === 'https://custom.example.org/registry.json') {
      return new Response(JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: 'example.toolkit-starter',
            name: 'Toolkit Starter Custom',
            publisher: 'Custom',
            versions: [{ version: '0.2.0', download: './starter-0.2.0.zip' }],
          },
        ],
      }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  });

  const localOnly = await market.pluginMarketSnapshot({ localOnly: true });
  assert.equal(localOnly.plugins.length, 0);

  const snap = await market.pluginMarketSnapshot({ refresh: true });
  assert.equal(snap.errors.length, 0);
  const starter = snap.plugins.find(item => item.id === 'example.toolkit-starter');
  assert.ok(starter);
  assert.equal(starter.iconDataUrl, 'https://huangrx6.github.io/pi-studio-plugins/icons/example.toolkit-starter.png');
  assert.equal(starter.media?.art?.dark, 'https://huangrx6.github.io/pi-studio-plugins/previews/starter-cover-dark.webp');
  assert.equal(starter.media?.image?.light, 'https://huangrx6.github.io/pi-studio-plugins/previews/starter-preview-light.webp');
  assert.equal(starter.media?.example, 'Try starter command');
  assert.equal(starter.provides.skillDetails?.[0]?.description, 'Demo skill');
  assert.equal(starter.provides.extensionDetails?.panels?.[0]?.title, 'Demo Panel');

  const resolved = await market.resolveMarketInstallSource('example.toolkit-starter');
  assert.equal(resolved.kind, 'downloaded-archive');
  assert.equal(resolved.expectedSha256, zipSha256);
  try {
    const preview = await preparePluginInstall(resolved.source, { expectedSha256: resolved.expectedSha256 });
    assert.equal(preview.canInstall, true);
    assert.equal(preview.version, '0.1.0');
    const installed = installPreparedPlugin(preview.token, { confirmExecution: () => true });
    assert.equal(installed.plugin.id, 'example.toolkit-starter');
    uninstallPlugin('example.toolkit-starter');
  } finally {
    if (resolved.cleanup) fs.rmSync(resolved.cleanup, { recursive: true, force: true });
  }

  market.addPluginSource({
    name: 'Custom Mirror',
    type: 'registry',
    location: 'https://custom.example.org/registry.json',
  });
  const merged = await market.pluginMarketSnapshot({ refresh: true });
  const winner = merged.plugins.find(item => item.id === 'example.toolkit-starter');
  assert.equal(winner.latestVersion, '0.2.0');
  assert.equal(winner.name, 'Toolkit Starter Custom');
});
