const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { compileFunction } = require('node:vm');
const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

const filename = path.resolve(__dirname, '../../electron/main/services/tool-window/index.cjs');
const load = compileFunction(readFileSync(filename, 'utf8'), ['require', 'module', '__dirname'], { filename });
const requireFromService = createRequire(filename);
const owner = { key: 'draft:/restore-fixture', title: 'Restore fixture' };

function createToolWindow() {
  const handlers = new Map();
  const makeContents = () => Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false, focus() {}, send() {}, getZoomFactor: () => 1,
  });
  const host = Object.assign(new EventEmitter(), {
    webContents: makeContents(),
    contentView: { addChildView() {}, removeChildView() {} },
    getContentSize: () => [1200, 800], isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
  });
  class ToolView {
    webContents = Object.assign(makeContents(), { loadURL: async () => {} });
    setBounds() {}
    getBounds() { return {}; }
    setBackgroundColor() {}
  }
  const module = { exports: {} };
  load(request => {
    if (request === 'electron') return { WebContentsView: ToolView, ipcMain: { handle: (name, fn) => handlers.set(name, fn) } };
    if (request === '../../core/state.cjs') return { getWindow: () => host };
    if (request === '../window/index.cjs') return { showMainWindow: () => host, installRendererSecurity() {} };
    return requireFromService(request);
  }, module, path.dirname(filename));
  const service = module.exports;
  service.registerToolWindowIpc();
  const invoke = (sender, name, ...args) => handlers.get(`pi:tool-window-${name}`)({ sender, senderFrame: sender.mainFrame }, ...args);
  return {
    open: request => invoke(host.webContents, 'open', request),
    setOwner: next => invoke(host.webContents, 'context', next),
    hide: () => invoke(host.webContents, 'hide'),
    group: () => {
      const { groups, key } = invoke(service.toolContents(), 'state');
      return structuredClone(groups.find(group => group.context.key === key));
    },
    command: value => invoke(service.toolContents(), 'command', owner.key, value),
  };
}

test('cold tool panel restores all saved tabs without opening content, even for the selected tab', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pi-studio-tool-window-restore-'));
  const originalDatabase = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = path.join(directory, 'studio.sqlite');
  t.after(() => {
    closeStudioDatabase();
    if (originalDatabase === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = originalDatabase;
    rmSync(directory, { recursive: true, force: true });
  });
  const initial = createToolWindow();
  initial.setOwner(owner);
  const terminal = await initial.open({ kind: 'terminal', remoteHostId: 'qa-host' });
  const browser = await initial.open({ kind: 'browser', url: 'https://example.test/saved' });
  const extension = await initial.open({ kind: 'extension', panelId: 'qa.panel' });
  await initial.command({ kind: 'rename', id: browser, title: 'Saved page' });
  await initial.command({ kind: 'activate', id: browser });
  closeStudioDatabase();

  const restored = createToolWindow();
  restored.setOwner(owner);
  await restored.open();
  const group = restored.group();
  assert.equal(group.active, browser);
  assert.deepEqual(group.tabs.map(tab => [tab.id, tab.kind, tab.suspended]), [
    [terminal, 'terminal', true], [browser, 'browser', true], [extension, 'extension', true],
  ]);
  assert.equal(group.tabs[0].remoteHostId, 'qa-host');
  assert.equal(group.tabs[1].url, 'https://example.test/saved');
  assert.equal(group.tabs[1].customTitle, 'Saved page');
  assert.equal(group.tabs[2].panelId, 'qa.panel');

  await restored.command({ kind: 'activate', id: browser });
  assert.deepEqual(restored.group().tabs.map(tab => tab.suspended), [true, undefined, true]);
  restored.hide();
  await restored.open();
  assert.equal(restored.group().mountId, group.mountId);
  assert.deepEqual(restored.group().tabs.map(tab => tab.suspended), [true, undefined, true]);

  assert.equal(await restored.open({ kind: 'terminal', tabId: terminal }), terminal);
  assert.equal(restored.group().active, terminal);
  assert.deepEqual(restored.group().tabs.map(tab => tab.suspended), [undefined, undefined, true]);
  const saved = getStudioDatabase().getSessionLayout(owner.key, 'tools');
  assert.equal(saved.active, terminal);
  assert.deepEqual(saved.tabs.map(tab => tab.id), [terminal, browser, extension]);
  assert.ok(saved.tabs.every(tab => !Object.hasOwn(tab, 'suspended')));
});
