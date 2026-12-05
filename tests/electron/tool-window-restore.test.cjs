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
  const windows = [];
  const contentView = () => ({
    children: [],
    addChildView(view) { this.children.push(view); },
    removeChildView(view) { this.children = this.children.filter(child => child !== view); },
  });
  const sent = [];
  const makeContents = () => Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false, focus() {}, send(channel, ...args) { sent.push({ channel, args }); }, getZoomFactor: () => 1,
  });
  const host = Object.assign(new EventEmitter(), {
    webContents: makeContents(),
    contentView: contentView(), getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
    getContentSize: () => [1200, 800], isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true,
  });
  class StageWindow extends EventEmitter {
    contentView = contentView();
    visible = false;
    constructor() { super(); windows.push(this); }
    getContentSize() { return [1000, 720]; }
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    showInactive() { this.visible = true; this.emit('show'); }
    hide() { this.visible = false; this.emit('hide'); }
  }
  class ToolView {
    loads = 0;
    webContents = Object.assign(makeContents(), { loadURL: async () => { this.loads++; } });
    setBounds(bounds) { this.bounds = bounds; }
    getBounds() { return this.bounds || {}; }
    setBackgroundColor() {}
  }
  const module = { exports: {} };
  load(request => {
    if (request === 'electron') return { BaseWindow: StageWindow, WebContentsView: ToolView,
      screen: { getDisplayMatching: () => ({ workArea: host.getBounds() }) },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) } };
    if (request === '../../core/state.cjs') return { getWindow: () => host };
    if (request === '../window/index.cjs') return { showMainWindow: () => host, installRendererSecurity() {} };
    return requireFromService(request);
  }, module, path.dirname(filename));
  const service = module.exports;
  service.registerToolWindowIpc();
  const invoke = (sender, name, ...args) => handlers.get(`pi:tool-window-${name}`)({ sender, senderFrame: sender.mainFrame }, ...args);
  return {
    host, windows, sent,
    openAgent: (targetOwner = owner) => service.dispatchBrowserCommand({ type: 'open', owner: targetOwner, url: 'https://example.test/agent' }),
    stageCommand: (stage, value, targetKey = owner.key) => invoke(stage.webContents, 'command', targetKey, value),
    open: request => invoke(host.webContents, 'open', request),
    setOwner: next => invoke(host.webContents, 'context', next),
    setSettings: patch => handlers.get('pi:floating-workspace-set-settings')({ sender: host.webContents, senderFrame: host.webContents.mainFrame }, patch),
    hide: () => invoke(host.webContents, 'hide'),
    group: () => {
      const { groups, key } = invoke(service.toolContents(), 'state');
      return structuredClone(groups.find(group => group.context.key === key));
    },
    command: (value, targetKey) => {
      const { key } = invoke(service.toolContents(), 'state');
      return invoke(service.toolContents(), 'command', targetKey ?? key, value);
    },
  };
}

function isolateToolDatabase(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'pi-studio-tool-window-'));
  const originalDatabase = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = path.join(directory, 'studio.sqlite');
  t.after(() => {
    closeStudioDatabase();
    if (originalDatabase === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = originalDatabase;
    rmSync(directory, { recursive: true, force: true });
  });
}

test('docking a live stage follows its workspace and rejects late placement commands from parked stages', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  workbench.setSettings({ scopeMode: 'per-session' });
  workbench.setOwner(owner);
  const manual = await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });
  const agent = await workbench.openAgent();
  await workbench.command({ kind: 'activate', id: agent });
  const [viewer] = workbench.windows;
  const [stage] = viewer.contentView.children;
  const move = kind => workbench.stageCommand(stage, { kind });
  workbench.setOwner({ key: 'draft:/second', title: 'Other workspace' });
  await move('embed');
  await move('detach');
  assert.equal(viewer.isVisible(), false);
  assert.ok(!workbench.host.contentView.children.includes(stage));

  workbench.setOwner(owner);
  assert.equal(workbench.host.contentView.children.at(-1), stage);
  assert.equal(workbench.group().active, manual);
  await move('embed');
  await move('detach');
  await move('detach');
  assert.deepEqual(viewer.contentView.children, [stage]);
  assert.ok(!workbench.host.contentView.children.includes(stage));
  await move('embed');
  await move('return-to-tabs');
  await move('detach');
  assert.equal(viewer.isVisible(), false);
  assert.ok(!workbench.host.contentView.children.includes(stage));
  assert.equal(stage.loads, 1);
  assert.equal(getStudioDatabase().getSessionLayout(owner.key, 'tools').active, manual);
});

test('cold tool panel restores all saved tabs without opening content, even for the selected tab', async t => {
  isolateToolDatabase(t);
  const initial = createToolWindow();
  initial.setSettings({ scopeMode: 'per-session' });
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

test('unified global floating panel preserves tabs and origin metadata across menus and conversations', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const projectA = {
    key: 'conversation:conv-a',
    title: '文析演示',
    cwd: '/tmp/project-alpha',
    sessionId: 'conv-a',
    workspaces: [{ name: '文析', path: '/tmp/project-alpha' }, { name: 'Pi Studio', path: '/tmp/project-beta' }],
  };
  const projectB = {
    key: 'conversation:conv-b',
    title: '重构面板',
    cwd: '/tmp/project-beta',
    sessionId: 'conv-b',
    workspaces: projectA.workspaces,
  };

  workbench.setOwner(projectA);
  const pptTabId = await workbench.open({ kind: 'extension', panelId: 'studio.ppt-studio:view', title: 'PPT 工坊' });
  const termAId = await workbench.open({ kind: 'terminal' });
  const aiTabId = await workbench.openAgent(projectA);

  // Switch to another menu (studio, no cwd) and another project: all tabs stay intact.
  workbench.setOwner({ key: 'studio', title: 'Pi Studio', workspaces: projectA.workspaces });
  let group = workbench.group();
  assert.equal(group.context.key, 'studio');
  assert.deepEqual(group.tabs.map(tab => tab.id), [pptTabId, termAId, aiTabId]);
  assert.equal(group.active, termAId); // AI tab must not steal active focus

  const pptTab = group.tabs.find(tab => tab.id === pptTabId);
  const termATab = group.tabs.find(tab => tab.id === termAId);
  const aiTab = group.tabs.find(tab => tab.id === aiTabId);
  assert.equal(pptTab.originCwd, '/tmp/project-alpha');
  assert.equal(pptTab.originWorkspaceName, '文析');
  assert.equal(termATab.originCwd, '/tmp/project-alpha');
  assert.equal(termATab.originWorkspaceName, '文析');
  assert.equal(aiTab.originTitle, '文析演示');
  assert.equal(aiTab.originWorkspaceName, '文析');

  // Lock PPT tab to Project A, then switch to Project B and open a second terminal.
  await workbench.command({ kind: 'toggle-context-lock', id: pptTabId });
  assert.equal(workbench.group().tabs.find(tab => tab.id === pptTabId).contextLocked, true);

  workbench.setOwner(projectB);
  const termBId = await workbench.open({ kind: 'terminal' });
  // Re-opening PPT singleton while locked keeps Project A origin intact.
  assert.equal(await workbench.open({ kind: 'extension', panelId: 'studio.ppt-studio:view', title: 'PPT 工坊' }), pptTabId);
  group = workbench.group();
  assert.equal(group.tabs.find(tab => tab.id === pptTabId).originCwd, '/tmp/project-alpha');
  assert.equal(group.tabs.find(tab => tab.id === termBId).originCwd, '/tmp/project-beta');
  assert.equal(group.tabs.find(tab => tab.id === termBId).originWorkspaceName, 'Pi Studio');

  // Persist and restore across cold restart.
  closeStudioDatabase();
  const restored = createToolWindow();
  restored.setOwner(projectB);
  await restored.open();
  const restoredGroup = restored.group();
  assert.equal(restoredGroup.context.key, 'studio');
  assert.equal(restoredGroup.tabs.find(tab => tab.id === pptTabId).contextLocked, true);
  assert.equal(restoredGroup.tabs.find(tab => tab.id === pptTabId).originWorkspaceName, '文析');
  assert.equal(restoredGroup.tabs.find(tab => tab.id === termBId).originWorkspaceName, 'Pi Studio');

  // Jump-to-origin-session action forwards targetOwnerKey from global panel even on non-conversation menus.
  restored.setOwner({ key: 'studio', title: 'Pi Studio', workspaces: projectA.workspaces });
  await restored.command({ kind: 'action', action: { kind: 'focus-owner', targetOwnerKey: 'conversation:conv-a', cwd: '/tmp/project-alpha' } });
  const focusEvent = restored.sent.find(item => item.channel === 'pi:tool-window-action' && item.args[0]?.kind === 'focus-owner');
  assert.deepEqual(focusEvent?.args[0], {
    kind: 'focus-owner',
    targetOwnerKey: 'conversation:conv-a',
    cwd: '/tmp/project-alpha',
    ownerKey: 'studio',
  });
});
