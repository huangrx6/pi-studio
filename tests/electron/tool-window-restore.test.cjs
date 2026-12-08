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

function createToolWindow({ zoom = 1, captureEmpty = false } = {}) {
  const handlers = new Map();
  const windows = [];
  const views = [];
  const contentView = () => ({
    children: [],
    addChildView(view) { this.children.push(view); },
    removeChildView(view) { this.children = this.children.filter(child => child !== view); },
  });
  const sent = [];
  const makeContents = () => Object.assign(new EventEmitter(), {
    mainFrame: {}, isDestroyed: () => false, focus() {}, send(channel, ...args) { sent.push({ channel, args }); },
    getZoomFactor: () => zoom, close() { this.closed = true; },
    capturePage: async () => ({ isEmpty: () => captureEmpty, toDataURL: () => 'data:image/png;base64,freeze' }),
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
    constructor() { views.push(this); }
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
    host, windows, sent, views,
    openAgent: (targetOwner = owner) => service.dispatchBrowserCommand({ type: 'open', owner: targetOwner, url: 'https://example.test/agent' }),
    stageCommand: (stage, value, targetKey = owner.key) => invoke(stage.webContents, 'command', targetKey, value),
    stageAnchor: rect => invoke(service.toolContents(), 'stage-anchor', rect),
    freezeAck: () => invoke(service.toolContents(), 'stage-frozen'),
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

const mountedChildren = workbench => workbench.host.contentView.children;
const freezeFrames = workbench => workbench.sent.filter(item => item.channel === 'pi:tool-window-stage-freeze').map(item => item.args[0]);

async function openPanelWithAgent(workbench, options = {}) {
  workbench.setSettings({ scopeMode: 'per-session' });
  workbench.setOwner(owner);
  const manual = await workbench.open({ kind: 'browser', url: 'https://example.test/manual' });
  const agent = await workbench.openAgent();
  return { manual, agent, stage: workbench.views.at(-1) };
}

test('activating an agent tab mounts its stage over the panel content slot and unmounts it without reloading on leave', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { manual, agent, stage } = await openPanelWithAgent(workbench);
  assert.equal(workbench.windows.length, 0, 'a background open never creates a window');
  assert.ok(!mountedChildren(workbench).includes(stage));

  await workbench.command({ kind: 'activate', id: agent });
  assert.equal(workbench.windows.length, 0, 'activation must not open a separate window');
  assert.equal(mountedChildren(workbench).at(-1), stage, 'the stage is mounted above the panel renderer');
  assert.equal(workbench.group().active, agent);

  await workbench.command({ kind: 'activate', id: manual });
  assert.ok(!mountedChildren(workbench).includes(stage), 'leaving the agent tab unmounts the stage');
  assert.equal(stage.loads, 1, 'the guest renderer stays alive in the background');

  await workbench.command({ kind: 'activate', id: agent });
  assert.ok(mountedChildren(workbench).includes(stage));
  assert.equal(stage.loads, 1);
});

test('the mounted stage follows the slot rect and zoom reported by the panel renderer', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow({ zoom: 1.25 });
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  const base = workbench.views[0].getBounds();
  workbench.stageAnchor({ x: 12, y: 48, width: 600, height: 300 });
  assert.deepEqual(stage.bounds, { x: base.x + 15, y: base.y + 60, width: 750, height: 375 });
});

test('a tool-view overlay hides the mounted stage behind a freeze frame and restores it when closed', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });

  const hiding = workbench.command({ kind: 'overlay', open: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(freezeFrames(workbench), ['data:image/png;base64,freeze'], 'the last painted frame is shown before hiding');
  assert.ok(mountedChildren(workbench).includes(stage), 'the stage stays until the renderer acknowledged the frame');
  await workbench.freezeAck();
  await hiding;
  assert.ok(!mountedChildren(workbench).includes(stage), 'the stage is detached while the overlay is open');

  await workbench.command({ kind: 'overlay', open: false });
  assert.ok(mountedChildren(workbench).includes(stage));
  assert.equal(freezeFrames(workbench).at(-1), null, 'the freeze frame is cleared once the stage is back');
  assert.equal(stage.loads, 1);
});

test('an empty capture (undrawn or blank guest) hides the stage without a freeze frame', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow({ captureEmpty: true });
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  await workbench.command({ kind: 'overlay', open: true });
  assert.ok(!mountedChildren(workbench).includes(stage), 'the stage still hides');
  assert.equal(freezeFrames(workbench).length, 0, 'no frame is sent for an empty capture');
  await workbench.command({ kind: 'overlay', open: false });
  assert.ok(mountedChildren(workbench).includes(stage));
});

test('the mounted stage unmounts for another workspace or a hidden panel and remounts without reload', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  workbench.setOwner({ key: 'draft:/second', title: 'Other workspace' });
  assert.ok(!mountedChildren(workbench).includes(stage), 'another workspace never shows this stage');
  await assert.rejects(workbench.stageCommand(stage, { kind: 'hide' }, 'draft:/second'), /已切换/);

  workbench.setOwner(owner);
  assert.ok(mountedChildren(workbench).includes(stage), 'returning to the owning workspace remounts the still-active tab');
  workbench.hide();
  assert.ok(!mountedChildren(workbench).includes(stage), 'hiding the panel unmounts the stage');
  await workbench.open();
  assert.ok(mountedChildren(workbench).includes(stage), 'showing the panel remounts it');
  assert.equal(stage.loads, 1);
});

test('the standalone window is an explicit alternative that borrows the stage; selecting the panel tab takes it back', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  const loads = stage.loads;

  await workbench.command({ kind: 'open-stage-window', id: agent });
  const [viewer] = workbench.windows;
  assert.ok(viewer, 'only the explicit command opens a standalone window');
  assert.equal(viewer.isVisible(), true);
  assert.deepEqual(viewer.contentView.children, [stage], 'the same stage view moves into the window');
  assert.ok(!mountedChildren(workbench).includes(stage), 'it is no longer mounted in the panel');
  assert.equal(stage.loads, loads, 'moving the stage never reloads the guest');

  await workbench.command({ kind: 'activate', id: agent });
  assert.ok(mountedChildren(workbench).includes(stage), 'selecting the tab takes the stage back');
  assert.equal(viewer.isVisible(), false);
  assert.equal(stage.loads, loads);
});

test('closing the agent tab destroys its stage', async t => {
  isolateToolDatabase(t);
  const workbench = createToolWindow();
  const { agent, stage } = await openPanelWithAgent(workbench);
  await workbench.command({ kind: 'activate', id: agent });
  await workbench.command({ kind: 'close', id: agent });
  assert.ok(!mountedChildren(workbench).includes(stage));
  assert.equal(stage.webContents.closed, true);
});

test('a cold restore never selects an agent tab and creates no stage renderer until it is activated', async t => {
  isolateToolDatabase(t);
  const initial = createToolWindow();
  const { manual, agent } = await openPanelWithAgent(initial);
  await initial.command({ kind: 'activate', id: agent });
  closeStudioDatabase();

  const restored = createToolWindow();
  restored.setOwner(owner);
  await restored.open();
  assert.equal(restored.group().active, manual);
  assert.equal(restored.views.length, 1, 'only the panel renderer exists after a cold restore');
  await restored.command({ kind: 'activate', id: agent });
  assert.equal(mountedChildren(restored).at(-1), restored.views.at(-1));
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
