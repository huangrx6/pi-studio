const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const vm = require('node:vm');
const { test } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

test('migration requires new consent for previously trusted executable extensions', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-trust-migration-'));
  const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const file = path.join(root, 'studio.sqlite');
  let db = new StudioDatabase(file);
  t.after(() => {
    if (db.isOpen()) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const [id, scope, executable] of [
    ['user:code', 'user', true], ['project:code', 'project', true],
    ['user:ui', 'user', false], ['builtin:code', 'builtin', true],
  ]) {
    const manifest = executable ? { runtime: { durableEntry: 'extension.mjs' } } : {};
    db.upsertExtension({ id, scope, source: path.join(root, id), name: id, version: '1.0.0', manifest, enabled: true, trusted: true });
  }
  db.db.exec('DROP TABLE studio_extension_trust; PRAGMA user_version = 35');
  db.close();
  db = new StudioDatabase(file);
  assert.equal(db.getExtension('user:code').trusted, false);
  assert.equal(db.getExtension('project:code').trusted, false);
  assert.equal(db.getExtension('user:ui').trusted, true);
  assert.equal(db.getExtension('builtin:code').trusted, true);
  assert.equal(db.getExtension('user:code').enabled, true);
});

test('plugin and extension installation require trusted consent before importing code', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-extension-consent-'));
  process.env.PI_STUDIO_USER_DATA = root;
  process.env.PI_STUDIO_DB = path.join(root, 'studio.sqlite');
  const originalLoad = Module._load;
  const dbSafeStorage = installElectronSafeStorage(t);
  const channels = new Map(), consents = [], pluginReviews = [];
  const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: {}, isDestroyed: () => false });
  const main = { webContents: sender, isDestroyed: () => false, getContentSize: () => [1100, 760] };
  const source = path.join(root, 'package'), marker = path.join(root, 'activations');
  let response = 0, onPrompt;
  class ReviewWindow extends EventEmitter {
    constructor(options) {
      super();
      assert.equal(options.parent, main);
      assert.equal(options.modal, true);
      assert.equal(options.frame, false);
      assert.equal(options.webPreferences.sandbox, true);
      assert.equal(options.webPreferences.contextIsolation, true);
      assert.equal(options.webPreferences.nodeIntegration, false);
      const channels = this.channels = new Map();
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {},
        session: { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} },
        ipc: { handle(name, handler) { channels.set(name, handler); } },
      });
    }
    async loadURL(url) {
      this.webContents.mainFrame.url = url;
      const frame = { sender: this.webContents, senderFrame: this.webContents.mainFrame };
      const isConsent = this.channels.has('pi:extension-consent-read');
      const read = this.channels.get(isConsent ? 'pi:extension-consent-read' : 'pi:plugin-review-read');
      const ready = this.channels.get(isConsent ? 'pi:extension-consent-ready' : 'pi:plugin-review-ready');
      const respond = this.channels.get(isConsent ? 'pi:extension-consent-respond' : 'pi:plugin-review-respond');
      assert.throws(() => read({ sender, senderFrame: sender.mainFrame }), /来源无效/);
      assert.throws(() => ready({ sender, senderFrame: sender.mainFrame }), /来源无效/);
      assert.throws(() => ready({ ...frame, senderFrame: { url } }), /来源无效/);
      this.showCalls = 0;
      this.show = () => { this.showCalls += 1; };
      this.emit('ready-to-show');
      assert.equal(this.showCalls, 0, 'modal window must stay hidden until renderer content is painted');
      respond({ sender, senderFrame: sender.mainFrame }, true);
      respond({ ...frame, senderFrame: { url } }, true);
      assert.equal(this.isDestroyed(), false);
      const data = read(frame);
      ready(frame);
      assert.equal(this.showCalls, 1, 'modal window should show once after ready-to-show and renderer ready');
      ready(frame);
      assert.equal(this.showCalls, 1);
      if (isConsent) {
        consents.push(data);
        onPrompt?.();
      } else {
        assert.equal(Object.hasOwn(data.preview, 'token'), false);
        pluginReviews.push(data);
      }
      respond(frame, response === 1);
    }
    isDestroyed() { return this.closed === true; }
    close() { this.closed = true; this.emit('closed'); }
    destroy() { this.close(); }
  }
  const electron = {
    BrowserWindow: ReviewWindow,
    nativeTheme: { shouldUseDarkColors: true },
    safeStorage: dbSafeStorage,
    app: { getPath: () => root },
    ipcMain: { handle: (name, handler) => channels.set(name, handler) },
    webContents: { getAllWebContents: () => [] },
    dialog: {
      showOpenDialog: async () => ({ filePaths: [source] }),
      showMessageBoxSync() {
        throw new Error('extension consent must not fall back to native OS alert');
      },
    },
  };
  Module._load = function(request, ...args) {
    return request === 'electron' ? electron : originalLoad.call(this, request, ...args);
  };
  const studio = require('../../electron/main/domains/extensions/studio-extensions.cjs');
  const state = require('../../electron/main/core/state.cjs');
  const db = require('../../electron/main/core/studio-db.cjs').getStudioDatabase();
  db.setSetting('studio.app.palette', 'rose');
  db.setSetting('studio.app.radiusStyle', 'soft');
  db.setSetting('studio.app.visualStyle', 'pop3d');
  state.setWindow(main);
  t.after(async () => {
    await studio.uninstallStudioExtensions();
    state.setWindow(undefined);
    Module._load = originalLoad;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const runtime = { registry: { install() {}, uninstall() {} } };
  const filename = require.resolve('../../electron/main/ipc/settings.cjs');
  const fromIpc = Module.createRequire(filename);
  const entry = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: entry, exports: entry.exports,
    require(id) {
      if (id === '../runtime/durable-runtime.cjs') return { refreshExtensionRuntime: cwd => studio.reloadStudioExtensions(runtime, cwd) };
      if (id === '../services/settings.cjs') return { settingsSnapshot: () => studio.extensionHostSnapshot() };
      if (id === '../domains/conversation/ipc-sessions.cjs') return { closeExtensionDataViews() {}, closeReloadableExtensionDataViews() {} };
      if (id.startsWith('node:') || id === 'electron' || id === '../core/state.cjs' || id === '../core/studio-db.cjs'
        || /domains\/(extensions|plugins)\/(studio-extensions|extension-consent|extension-install-recovery|extension-mutation-recovery|plugin-distribution|plugin-install-review)\.cjs$/.test(id)) return fromIpc(id);
      return {};
    },
  });
  entry.exports.registerSettingsIpc();
  const invoke = (name, payload, frame = sender.mainFrame) => channels.get(name)({ sender, senderFrame: frame }, payload);
  fs.mkdirSync(source);
  const manifest = { format: 1, id: 'test.consent', name: 'Consent fixture', version: '1.0.0', publisher: 'Studio',
    license: 'MIT', permissions: ['ui.commands'], runtime: { durableEntry: 'extension.mjs' },
    contributes: { commands: [{ id: 'hello', title: 'Hello' }] } };
  fs.writeFileSync(path.join(source, studio.MANIFEST_NAME), JSON.stringify(manifest));
  fs.writeFileSync(path.join(source, 'extension.mjs'), `import fs from 'node:fs';
    fs.appendFileSync(${JSON.stringify(marker)}, 'import\\n');
    export function activate() {
      fs.appendFileSync(${JSON.stringify(marker)}, 'activate\\n');
      return { commands: { hello: () => 'hello' } };
    }`);
  const service = studio.extensionDistributionService();
  const preview = await service.prepare(source, { scope: 'user' });
  const payload = { scope: 'user', token: preview.token, cwd: root, acceptedExecution: true,
    acceptedPermissions: ['ui.commands'], trusted: true, trustSource: 'install', executable: false };
  await assert.rejects(invoke('pi:extension-install', payload), /已取消/);
  await assert.rejects(invoke('pi:add-extension', payload), /已取消/);
  const bundle = path.join(root, 'bundle');
  fs.cpSync(source, path.join(bundle, 'extension'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'pi-studio.plugin.json'), JSON.stringify({
    format: 1, kind: 'plugin', id: 'test.bundle', name: 'Plugin fixture', version: '1.0.0',
    publisher: 'Studio', provides: { extension: { path: 'extension' } },
  }));
  const plugin = await invoke('pi:plugin-prepare', { source: bundle });
  assert.equal((await invoke('pi:plugin-install', { ...payload, token: plugin.token })).cancelled, true);
  assert.equal(db.getPlugin('test.bundle'), undefined);
  assert.equal(consents.length, 2);
  assert.equal(consents[0].theme, 'dark');
  assert.equal(consents[0].palette, 'rose');
  assert.equal(consents[0].radiusStyle, 'soft');
  assert.equal(consents[0].visualStyle, 'pop3d');
  assert.equal(pluginReviews.length, 1);
  assert.equal(pluginReviews[0].theme, 'dark');
  assert.equal(pluginReviews[0].palette, 'rose');
  assert.equal(pluginReviews[0].radiusStyle, 'soft');
  assert.equal(pluginReviews[0].visualStyle, 'pop3d');
  assert.equal(pluginReviews[0].execution.contentHash, plugin.provides.extension.treeSha256 ?? preview.treeSha256);
  assert.equal(service.getInstalled(manifest.id, 'user'), undefined);
  await studio.reloadStudioExtensions(runtime, root);
  assert.equal(fs.existsSync(marker), false);

  response = 1;
  const failedWrite = t.mock.method(db, 'recordExtensionTrust', () => { throw new Error('授权写入失败'); });
  await assert.rejects(invoke('pi:extension-install', payload), /授权写入失败/);
  assert.equal(service.getInstalled(manifest.id, 'user'), undefined);
  assert.equal(fs.existsSync(marker), false);
  failedWrite.mock.restore();
  const installed = await invoke('pi:extension-install', payload);
  assert.equal(installed.projection.status, 'ready');
  const stableId = 'user:' + manifest.id;
  const row = db.getExtension(stableId);
  assert.equal(db.extensionTrust(stableId, row.source).source, 'install');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'import\nactivate\n');
  assert.equal(consents.at(-1).contentHash, preview.treeSha256);
  assert.equal(consents.at(-1).grant, '安装并信任');
  assert.equal(consents.at(-1).executable, true);

  // A discovered project copy has its own identity and has never been imported.
  const projectCode = path.join(root, '.pi-studio', 'extensions', manifest.id);
  fs.cpSync(source, projectCode, { recursive: true });
  const projectId = 'project:' + manifest.id;
  const request = { id: projectId, cwd: root, trusted: true, acceptedExecution: true, trustSource: 'install' };
  await assert.rejects(invoke('pi:extensions-trust', request, {}), /非主窗口|主窗口/);
  response = 0;
  await assert.rejects(invoke('pi:extensions-trust', request), /已取消/);
  await invoke('pi:extensions-enable', { ...request, enabled: true });
  await studio.reloadStudioExtensions(runtime, root);
  const project = db.getExtension(projectId);
  assert.equal(db.extensionTrust(projectId, project.source, root), undefined);
  assert.equal(project.trusted, false);
  assert.equal(fs.readFileSync(marker, 'utf8').match(/import/g).length, 1);

  response = 1;
  onPrompt = () => fs.appendFileSync(path.join(projectCode, 'extension.mjs'), '\n// updated during review');
  await assert.rejects(invoke('pi:extensions-trust', request), /确认后发生变化/);
  assert.equal(db.extensionTrust(projectId, project.source, root), undefined);
  onPrompt = undefined;
  await invoke('pi:extensions-trust', request);
  const grant = db.extensionTrust(projectId, project.source, root);
  assert.equal(grant.source, 'settings');
  assert.ok(grant.grantedAt > 0);
  assert.equal(db.extensionTrust(projectId, project.source, source), undefined);
  assert.equal(fs.readFileSync(marker, 'utf8').match(/import/g).length, 2);
  await invoke('pi:extensions-trust', { ...request, trusted: false });
  assert.equal(db.extensionTrust(projectId, project.source, root), undefined);
  await assert.rejects(studio.loadRuntimeExtension({ ...project, trusted: true }, root), /尚未获得主进程授权/);

  // An upgrade's new native grant must survive recovery of the install result.
  const workspace = path.join(root, 'managed-project');
  fs.mkdirSync(workspace);
  const installInProject = async () => {
    const preview = await service.prepare(source, { scope: 'project', cwd: workspace });
    return invoke('pi:extension-install', { ...payload, token: preview.token, scope: 'project', cwd: workspace });
  };
  await installInProject();
  fs.writeFileSync(path.join(source, studio.MANIFEST_NAME), JSON.stringify({ ...manifest, version: '2.0.0' }));
  const upgrade = await installInProject();
  assert.equal(upgrade.projection.status, 'ready');
  assert.equal(upgrade.installed.trustRevoked, false);
  const updated = db.getExtension(projectId);
  assert.equal(updated.version, '2.0.0');
  assert.equal(db.extensionTrust(projectId, updated.source, workspace).source, 'install');
});
