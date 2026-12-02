const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
installElectronSafeStorage({ after });

const repoRoot = path.resolve(__dirname, '../..');
const officialRoot = path.join(repoRoot, 'assets/official-plugins');

test('official registry installs workbench plugins and loads their declared UI and AI tools', async (t) => {
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = officialRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-market-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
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

  assert.equal(officialPluginsRoot(), officialRoot);
  const snapshot = await pluginMarketSnapshot();
  assert.ok(snapshot.sources.some((item) => item.id === 'official'));
  const item = snapshot.plugins.find(plugin => plugin.id === 'studio.excalidraw');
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
  assert.deepEqual(installed.installed.extension, ['user:studio.excalidraw']);
  const { getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const { loadRuntimeExtension } = require('../../electron/main/domains/extensions/studio-extensions.cjs');
  const { readAgentToolSelection } = require('../../electron/main/domains/tools/tool-selection.cjs');
  const db = getStudioDatabase();
  const row = db.getExtension('user:studio.excalidraw');
  assert.ok(row.source.endsWith('/extension/pi-studio.extension.json'));
  assert.equal(row.manifest.contributes.panels[0].view.sourceId, 'user:studio.excalidraw/scene');
  assert.equal(row.manifest.contributes.panels[0].view.entry, 'ui/index.html');
  assert.equal(row.manifest.contributes.panels[0].view.scope, 'session');
  const active = await loadRuntimeExtension(row, directory);
  assert.deepEqual(active.extension.tools.map(tool => tool.name), ['excalidraw_draw', 'excalidraw_read']);
  assert.equal(typeof active.dataSources.get('scene').invoke, 'function');
  assert.ok(readAgentToolSelection(db).enabled.includes('excalidraw_draw'));

  const afterInstall = await pluginMarketSnapshot({ query: 'excalidraw' });
  const listed = afterInstall.plugins.find((plugin) => plugin.id === item.id);
  assert.equal(listed.installed, true);

  uninstallPlugin(item.id);
  assert.equal(db.getExtension(row.id), undefined);
  assert.ok(!readAgentToolSelection(db).enabled.includes('excalidraw_draw'));

  const taskBoard = snapshot.plugins.find(plugin => plugin.id === 'studio.task-board');
  assert.ok(taskBoard);
  const taskSource = await resolveMarketInstallSource(taskBoard.id);
  const taskPreview = await preparePluginInstall(taskSource.source, { expectedSha256: taskSource.expectedSha256 });
  assert.deepEqual(installPreparedPlugin(taskPreview.token, { confirmExecution: () => true }).installed.extension, ['user:studio.task-board']);
  const taskRow = db.getExtension('user:studio.task-board');
  assert.equal(taskRow.manifest.contributes.panels[0].view.sourceId, 'user:studio.task-board/board-data');
  assert.equal(taskRow.manifest.contributes.panels[0].view.scope, 'global');
  const taskRuntime = await loadRuntimeExtension(taskRow, directory);
  try {
    const provider = taskRuntime.dataSources.get('board-data');
    assert.equal(typeof provider.invoke, 'function');
    assert.deepEqual(
      taskRuntime.extension.tools.map(tool => tool.name),
      [
        'task_board_list',
        'task_board_get',
        'task_board_summary',
        'task_board_create',
        'task_board_update',
        'task_board_add_note',
        'task_board_archive',
      ],
    );
    assert.deepEqual(
      taskRuntime.extension.tools.filter(tool => tool.replay === 'safe').map(tool => tool.name),
      ['task_board_list', 'task_board_get', 'task_board_summary'],
    );
    assert.ok(fs.existsSync(path.join(directory, 'data', 'plugin-data', taskBoard.id, taskBoard.id, 'tasks.sqlite')));
  } finally {
    await taskRuntime.cleanup();
  }
  const notes = snapshot.plugins.find(plugin => plugin.id === 'studio.notes-library');
  assert.ok(notes);
  assert.equal(notes.name, '知识库');
  const notesSource = await resolveMarketInstallSource(notes.id);
  const notesPreview = await preparePluginInstall(notesSource.source, { expectedSha256: notesSource.expectedSha256 });
  assert.deepEqual(installPreparedPlugin(notesPreview.token, { confirmExecution: () => true }).installed.extension, ['user:studio.notes-library']);
  const notesRow = db.getExtension('user:studio.notes-library');
  assert.equal(notesRow.manifest.name, '知识库');
  assert.equal(notesRow.manifest.contributes.panels[0].title, '知识库');
  assert.equal(notesRow.manifest.contributes.panels[0].view.scope, 'global');
  assert.equal(notesRow.manifest.contributes.panels[0].slot, 'tool.view');
  const notesRuntime = await loadRuntimeExtension(notesRow, directory);
  try {
    assert.equal(notesRuntime.dataSources.get('library-data').read().viewData.library, null);
    assert.deepEqual(notesRuntime.extension.tools.map(tool => tool.name),
      ['notes_library_list', 'notes_library_search', 'notes_library_read', 'notes_library_write']);
  } finally {
    await notesRuntime.cleanup();
  }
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
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = officialRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plugin-search-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const { pluginMarketSnapshot } = require('../../electron/main/domains/plugins/plugin-catalog.cjs');
  const hit = await pluginMarketSnapshot({ query: 'mermaid' });
  assert.ok(hit.plugins.some((item) => item.id === 'studio.excalidraw'));
  const miss = await pluginMarketSnapshot({ category: 'nonexistent-category' });
  assert.equal(miss.plugins.length, 0);
});

test('remote catalog reads share a request, expire, retain offline results and invalidate removed sources', async t => {
  process.env.PI_STUDIO_OFFICIAL_PLUGINS = officialRoot;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-catalog-cache-'));
  process.env.PI_STUDIO_USER_DATA = directory;
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_OFFICIAL_PLUGINS;
    fs.rmSync(directory, { recursive: true, force: true });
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
  const crypto = require('node:crypto');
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

  // Pack the example toolkit-starter plugin into a deterministic ZIP to serve from the mocked official HTTPS source.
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

  // localOnly skips the remote official source.
  const localOnly = await market.pluginMarketSnapshot({ localOnly: true });
  assert.equal(localOnly.plugins.length, 0);

  // Remote official source resolves relative icon URL and installs downloaded ZIP with sha256 check.
  const snap = await market.pluginMarketSnapshot({ refresh: true });
  assert.equal(snap.errors.length, 0);
  const starter = snap.plugins.find(item => item.id === 'example.toolkit-starter');
  assert.ok(starter);
  assert.equal(starter.iconDataUrl, 'https://huangrx6.github.io/pi-studio-plugins/icons/example.toolkit-starter.png');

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

  // A user-configured source with a newer version overrides builtin official instead of being shadowed.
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
