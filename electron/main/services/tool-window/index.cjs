const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { app, BaseWindow, Menu, WebContentsView, dialog, ipcMain, powerMonitor, screen, shell } = require('electron');
const { DEV, getWindow } = require('../../core/state.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { resolveBrowserOpenUrl } = require('../../domains/browser/index.cjs');
const { normalizeExternalHttpUrl } = require('../../core/external-url.cjs');
const { isAllowedLocalHtmlUrl } = require('../../domains/browser/index.cjs');
const { installRendererSecurity, showMainWindow } = require('../window/index.cjs');
const {
  fitToolBounds, dragToolBounds, placementForBounds, detachedToolBounds, restoreDetachedToolBounds, MIN_WIDTH, MIN_HEIGHT,
} = require('./bounds.cjs');
const { TOOL_SHORTCUT_DEFAULTS, matchToolWindowShortcut, matchToolWindowTabAction, normalizeToolShortcuts } = require('./shortcuts.cjs');
const {
  clearSavedToolPlacement,
  getFloatingWorkspacePreferences,
  loadSavedToolPlacement,
  loadDetachedToolBoundsForDisplay,
  saveToolPlacement,
  saveDetachedToolBoundsForDisplay,
  setFloatingWorkspacePreferences,
} = require('./settings.cjs');

const groups = new Set();
let context = { key: 'studio', title: 'Weave' };
let activeKey = context.key;
let toolView;
let host;
let browserStageWindow;
let visibleBrowserStage;
// The agent stage mounted over the panel's content slot; hidden only while a tool-view overlay is open.
let contentStage;
let contentStageAnchor;
let contentStageHidden = false;
let contentStageHideRequested = false;
let contentStageFreezeAck = null;
const browserStages = new Map();
const browserStageHosts = new WeakSet();
const MAX_ACTIVE_AGENT_STAGES = 4;
let detachedWindow;
let windowModeOverride;
let loading;
let pendingReveal = false;
const anchors = new WeakMap();
let embedded = false;
let maximized = false;
let placement = { offsetX: 0, offsetY: 0 };
let placementLoaded = false;
let defaultMaximizedApplied = false;
let drag;
let toolShortcuts = { ...TOOL_SHORTCUT_DEFAULTS };
let pendingQuitConfirm = null;
let browserControlUnsub = null;
let systemLayoutSyncInstalled = false;
const dragHandles = new Set(['move', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']);
const visibilityEvents = ['show', 'hide', 'minimize', 'restore'];

function ensurePlacementLoaded() {
  if (placementLoaded) return;
  placementLoaded = true;
  const prefs = getFloatingWorkspacePreferences();
  if (prefs.rememberPlacement) {
    placement = loadSavedToolPlacement();
  }
  if (prefs.defaultSizePreset === 'maximized' && !defaultMaximizedApplied) {
    maximized = true;
    defaultMaximizedApplied = true;
  }
}

function effectiveOwner(owner = context) {
  const prefs = getFloatingWorkspacePreferences();
  if (prefs.scopeMode === 'global') {
    return {
      key: 'studio',
      title: '浮动工作区',
      cwd: owner?.cwd || context.cwd,
      sessionId: owner?.sessionId || context.sessionId,
      workspaces: owner?.workspaces || context.workspaces,
    };
  }
  return owner;
}

function broadcastFloatingWorkspacePreferences(prefs) {
  const win = getWindow();
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('pi:floating-workspace-changed', prefs);
  }
}

function resetToolWindowPlacement() {
  drag = undefined;
  maximized = false;
  defaultMaximizedApplied = true;
  placementLoaded = true;
  placement = { offsetX: 0, offsetY: 0 };
  clearSavedToolPlacement();
  saveDetachedToolBoundsForDisplay(null, null);
  if (detachedWindow && !detachedWindow.isDestroyed?.()) {
    if (detachedWindow.isMaximized?.()) detachedWindow.unmaximize();
    if (host && !host.isDestroyed?.()) {
      detachedWindow.setBounds(defaultDetachedPlacement().bounds);
    }
  }
  fitView();
  if (toolView) publish();
}

function toolContents() {
  const contents = toolView?.webContents;
  return contents && !contents.isDestroyed() ? contents : undefined;
}

function browserStageFor(contents) {
  return [...browserStages.values()].find(stage => stage.view.webContents === contents);
}

function isBrowserToolContents(contents) {
  return Boolean(contents && (contents === toolContents() || browserStageFor(contents)));
}

function browserToolContents() {
  return [toolContents(), ...[...browserStages.values()].map(stage => stage.view.webContents)]
    .filter(contents => contents && !contents.isDestroyed());
}

function assertSender(event, contents) {
  if (!contents || contents.isDestroyed() || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
    throw new Error('工具面板请求来源无效');
  }
}

function visible() {
  const window = detachedWindow || (embedded ? host : undefined);
  return Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
}

function stageMountState(stage) {
  if (!stage) return 'parked';
  if (contentStage?.stage === stage) return 'slot';
  if (
    visibleBrowserStage === stage
    && Boolean(browserStageWindow && !browserStageWindow.isDestroyed?.() && browserStageWindow.isVisible?.() && !browserStageWindow.isMinimized?.())
  ) {
    return 'window';
  }
  return 'parked';
}

function projectAgentStageMountStates() {
  const result = {};
  for (const [tabId, stage] of browserStages.entries()) {
    const next = stageMountState(stage);
    stage.mountState = next;
    result[tabId] = next;
  }
  return result;
}

function projectAgentTabStates() {
  try {
    return require('../../domains/browser/index.cjs').getBrowserTabStates?.() || {};
  } catch {
    return {};
  }
}

function ensureSystemLayoutSync() {
  if (systemLayoutSyncInstalled) return;
  systemLayoutSyncInstalled = true;
  const resyncLayout = () => {
    if (detachedWindow && !detachedWindow.isDestroyed?.()) {
      const current = detachedWindow.getNormalBounds?.() || detachedWindow.getBounds?.();
      const displays = screen?.getAllDisplays?.() || [];
      const intersectsAny = current && displays.some((d) => {
        const a = d.workArea;
        return current.x < a.x + a.width && current.x + current.width > a.x
          && current.y < a.y + a.height && current.y + current.height > a.y;
      });
      if (current && !intersectsAny && displays.length > 0) {
        const primary = screen.getPrimaryDisplay?.() || displays[0];
        const clamped = restoreDetachedToolBounds(
          {
            x: primary.workArea.x + 24,
            y: primary.workArea.y + 24,
            width: Math.min(current.width, primary.workArea.width),
            height: Math.min(current.height, primary.workArea.height),
          },
          primary.workArea,
        );
        if (clamped) detachedWindow.setBounds(clamped);
      }
      const [w, h] = detachedWindow.getContentSize();
      toolView?.setBounds({ x: 0, y: 0, width: w, height: h });
      fitContentStage();
      return;
    }
    fitView();
  };
  for (const eventName of ['display-added', 'display-removed', 'display-metrics-changed']) {
    try { screen?.on?.(eventName, resyncLayout); } catch { /* ignore in unit tests */ }
  }
  try { powerMonitor?.on?.('resume', resyncLayout); } catch { /* ignore in unit tests */ }
}

function ensureBrowserControlSubscription() {
  if (browserControlUnsub) return;
  try {
    const { subscribeBrowserControl } = require('../../domains/browser/index.cjs');
    if (typeof subscribeBrowserControl === 'function') {
      browserControlUnsub = subscribeBrowserControl(() => {
        if (toolView || browserStages.size > 0) publish();
      });
    }
  } catch { /* ignore */ }
}

function projectGlobalPaused() {
  try {
    return Boolean(require('../../domains/browser/index.cjs').isBrowserControlPaused?.());
  } catch {
    return false;
  }
}

function state() {
  return {
    groups: [...groups],
    key: activeKey,
    detached: Boolean(detachedWindow),
    alwaysOnTop: Boolean(getFloatingWorkspacePreferences().alwaysOnTop),
    globalPaused: projectGlobalPaused(),
    maximized,
    visible: visible(),
    agentStageStates: projectAgentStageMountStates(),
    agentTabStates: projectAgentTabStates(),
  };
}

function publish() {
  syncContentStage();
  toolContents()?.send('pi:tool-window-state-changed', state());
  for (const stage of browserStages.values()) {
    if (!stage.view.webContents.isDestroyed()) stage.view.webContents.send('pi:tool-window-state-changed', browserStageState(stage));
  }
}

function publishVisibility() {
  publish();
  if (host && !host.isDestroyed() && !host.webContents.isDestroyed()) {
    const isVisible = visible();
    host.webContents.send('pi:tool-window-visibility', isVisible, isVisible && embedded);
  }
}

function browserUrl(value, cwd) {
  if (!value || value === 'about:blank') return 'about:blank';
  const url = resolveBrowserOpenUrl(value, cwd);
  if (isAllowedLocalHtmlUrl(url)) return url;
  return normalizeExternalHttpUrl(url, 65536);
}

function groupByKey(key) {
  for (const group of groups) if (group.context.key === key) return group;
}

function groupFor(owner) {
  let group = groupByKey(owner.key);
  if (!group) {
    const saved = getStudioDatabase().getSessionLayout(owner.key, 'tools');
    const tabs = (Array.isArray(saved?.tabs) ? saved.tabs : [])
      .filter(tab => tab && typeof tab.id === 'string' && ['terminal', 'browser', 'extension'].includes(tab.kind))
      .map(tab => {
        const customTitle = typeof tab.customTitle === 'string' && tab.customTitle.trim()
          ? tab.customTitle.trim().slice(0, 80)
          : undefined;
        return {
          ...tab,
          ...(customTitle ? { customTitle } : {}),
          ...(tab.agentOwnerKey ? { interrupted: true } : {}),
          suspended: true,
        };
      });
    const manual = tabs.filter(tab => !tab.agentOwnerKey);
    const active = saved?.active === '' || manual.some(tab => tab.id === saved?.active) ? saved.active : manual[0]?.id || '';
    group = { mountId: randomUUID(), context: owner, tabs, active };
    groups.add(group);
  } else {
    group.context = owner;
  }
  return group;
}

function resolveWorkspaceName(cwd, workspaces) {
  const cleanCwd = typeof cwd === 'string' ? cwd.trim() : '';
  if (!cleanCwd) return undefined;
  if (Array.isArray(workspaces)) {
    const matched = workspaces.find((item) => item && item.path === cleanCwd && typeof item.name === 'string' && item.name.trim());
    if (matched) return matched.name.trim().slice(0, 60);
  }
  const base = path.basename(cleanCwd.replace(/[\\/]+$/, ''));
  return base ? base.slice(0, 60) : undefined;
}

function normalizeOriginMeta(origin) {
  if (!origin || typeof origin !== 'object') return {};
  const originKey = typeof origin.key === 'string' && origin.key && origin.key !== 'studio'
    ? origin.key.slice(0, 512)
    : undefined;
  const originTitle = typeof origin.title === 'string' && origin.title.trim() && origin.title !== 'Weave' && origin.title !== '浮动工作区'
    ? origin.title.trim().slice(0, 120)
    : undefined;
  const originCwd = typeof origin.cwd === 'string' && origin.cwd.trim()
    ? origin.cwd.trim().slice(0, 2048)
    : undefined;
  const originSessionId = typeof origin.sessionId === 'string' && origin.sessionId.trim()
    ? origin.sessionId.trim().slice(0, 256)
    : undefined;
  const originWorkspaceName = resolveWorkspaceName(originCwd, origin.workspaces || context.workspaces);
  return {
    ...(originKey ? { originKey } : {}),
    ...(originTitle ? { originTitle } : {}),
    ...(originCwd ? { originCwd } : {}),
    ...(originSessionId ? { originSessionId } : {}),
    ...(originWorkspaceName ? { originWorkspaceName } : {}),
  };
}

function save(group) {
  getStudioDatabase().setSessionLayout(group.context.key, 'tools', {
    active: group.active,
    tabs: group.tabs.map(({
      id,
      kind,
      title,
      customTitle,
      url,
      panelId,
      remoteHostId,
      originKey,
      originTitle,
      originCwd,
      originSessionId,
      originWorkspaceName,
      contextLocked,
      agentOwnerKey,
    }) => ({
      id,
      kind,
      title,
      ...(customTitle ? { customTitle } : {}),
      url,
      panelId,
      ...(remoteHostId ? { remoteHostId } : {}),
      ...(originKey ? { originKey } : {}),
      ...(originTitle ? { originTitle } : {}),
      ...(originCwd ? { originCwd } : {}),
      ...(originSessionId ? { originSessionId } : {}),
      ...(originWorkspaceName ? { originWorkspaceName } : {}),
      ...(contextLocked ? { contextLocked: true } : {}),
      ...(agentOwnerKey ? { agentOwnerKey } : {}),
    })),
  });
}

function openTab(group, request, { agentOwnerKey, origin } = {}) {
  if (!request || !['browser', 'terminal', 'extension'].includes(request.kind)) throw new Error('未知工具');
  let tab;
  const { kind } = request;
  const originMeta = normalizeOriginMeta(origin || group.context);
  if (typeof request.tabId === 'string' && request.tabId) {
    tab = group.tabs.find(item => item.id === request.tabId);
  }
  if (!tab && kind === 'extension') {
    if (typeof request.panelId !== 'string' || !request.panelId || request.panelId.length > 300) throw new Error('请选择插件');
    tab = group.tabs.find(item => item.kind === kind && item.panelId === request.panelId);
  }
  let requestedUrl = request.url;
  if (kind === 'browser' && !requestedUrl && !request.library) {
    try {
      const { getBrowserPreferences } = require('../../domains/browser/index.cjs');
      const homepage = getBrowserPreferences().defaultHomepage;
      if (homepage) requestedUrl = homepage;
    } catch {
      // Fallback to about:blank.
    }
  }
  const url = kind === 'browser' ? browserUrl(requestedUrl, originMeta.originCwd || group.context.cwd) : undefined;
  if (!tab && kind === 'browser' && !request.newTab) {
    tab = group.tabs.find(item => item.kind === 'browser' && item.agentOwnerKey === agentOwnerKey
      && (item.url === url || (!request.url && request.library)));
  }
  if (!tab) {
    const customTitle = typeof request.title === 'string' && request.title.trim() ? request.title.trim().slice(0, 160) : '';
    const titles = {
      terminal: customTitle || '终端',
      browser: url === 'about:blank' ? '新标签页' : '浏览器',
      extension: customTitle || '插件',
    };
    tab = { id: randomUUID(), kind, title: titles[kind], ...originMeta };
    if (kind === 'terminal' && typeof request.remoteHostId === 'string' && request.remoteHostId.trim()) {
      tab.remoteHostId = request.remoteHostId.trim().slice(0, 128);
    }
    if (kind === 'browser') tab.url = url;
    if (kind === 'extension') tab.panelId = request.panelId;
    group.tabs.push(tab);
  } else if (kind === 'extension' && !tab.contextLocked && originMeta.originCwd) {
    // Refresh unlocked extension tab's fallback origin when explicitly opened from a workspace.
    Object.assign(tab, originMeta);
  }
  delete tab.suspended;
  if (request.loadGuest || request.background) tab.loadGuest = true;
  if (agentOwnerKey) {
    delete tab.interrupted;
    tab.agentOwnerKey = agentOwnerKey;
    tab.loadRequest = randomUUID();
  }
  if (request.library === 'history' || request.library === 'downloads') tab.libraryRequest = { id: randomUUID(), view: request.library };
  const keepCurrentActive = Boolean(request.background) && Boolean(group.active) && group.tabs.some(item => item.id === group.active);
  if (!agentOwnerKey && !keepCurrentActive) {
    group.active = tab.id;
  }
  save(group);
  return tab;
}

function viewArea() {
  const [width, height] = host.getContentSize();
  const zoom = host.webContents.getZoomFactor();
  const anchor = anchors.get(host);
  const x = Math.max(0, Math.min(width - 1, Math.round((anchor?.x ?? 0) * zoom)));
  const y = Math.max(0, Math.min(height - 1, Math.round((anchor?.y ?? 0) * zoom)));
  return { x, y, zoom,
    width: Math.max(1, Math.min(width - x, Math.round((anchor?.width ?? width / zoom) * zoom))),
    height: Math.max(1, Math.min(height - y, Math.round((anchor?.height ?? height / zoom) * zoom))),
  };
}

function sameBounds(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function fitView() {
  if (!toolView || detachedWindow || !host || host.isDestroyed()) return;
  ensurePlacementLoaded();
  const area = viewArea();
  if (drag && (drag.area.zoom !== area.zoom || !sameBounds(drag.area, area))) drag = undefined;
  const prefs = getFloatingWorkspacePreferences();
  const preset = prefs.defaultSizePreset === 'maximized' ? 'standard' : prefs.defaultSizePreset;
  const bounds = fitToolBounds(area, placement, maximized, preset);
  if (!sameBounds(toolView.getBounds(), bounds)) toolView.setBounds(bounds);
  fitContentStage();
}

function dragView({ phase, handle, x, y }) {
  if (!embedded || !dragHandles.has(handle) || !Number.isFinite(x) || !Number.isFinite(y)) return;
  if (phase === 'start') {
    if (!maximized || handle !== 'move') drag = { handle, x, y, area: viewArea(), bounds: toolView.getBounds(), placement, maximized };
    return;
  }
  if (!drag || drag.handle !== handle) return;
  const start = drag;
  if (phase === 'end' || phase === 'cancel') drag = undefined;
  if (phase !== 'update' && phase !== 'end') return;
  // Use the original bounds so hitting a limit and reversing tracks the pointer.
  const bounds = dragToolBounds(start.area, start.bounds, handle, Math.round(x - start.x), Math.round(y - start.y));
  const atStart = sameBounds(bounds, start.bounds);
  placement = atStart ? start.placement : placementForBounds(start.area, bounds, start.placement, handle);
  const wasMaximized = maximized;
  maximized = atStart && start.maximized;
  if (!sameBounds(toolView.getBounds(), bounds)) toolView.setBounds(bounds);
  fitContentStage();
  if (phase === 'end' && getFloatingWorkspacePreferences().rememberPlacement) {
    saveToolPlacement(placement);
  }
  if (maximized !== wasMaximized) publish();
}

function hideTools({ overlayOnly = false } = {}) {
  if (overlayOnly && detachedWindow) return;
  pendingReveal = false;
  drag = undefined;
  if (detachedWindow) {
    detachedWindow.hide();
    return;
  }
  if (!embedded || !host || host.isDestroyed()) return;
  embedded = false;
  syncContentStage();
  host.contentView.removeChildView(toolView);
  if (host.isFocused()) host.webContents.focus();
  publishVisibility();
}

function defaultDetachedPlacement() {
  const mainBounds = host.getBounds();
  const { workArea } = screen.getDisplayMatching(mainBounds);
  const prefs = getFloatingWorkspacePreferences();
  const panelBounds = fitToolBounds(viewArea(), placement, false, prefs.defaultSizePreset);
  return { workArea, bounds: detachedToolBounds(workArea, mainBounds, panelBounds) };
}

function recordDetachedPlacement(window) {
  if (!window.isDestroyed() && getFloatingWorkspacePreferences().rememberPlacement) {
    const bounds = window.getNormalBounds();
    const display = screen?.getDisplayMatching?.(bounds);
    saveDetachedToolBoundsForDisplay(display, bounds);
  }
}

function createDetachedWindow(prefs) {
  const initial = defaultDetachedPlacement();
  const mainDisplay = screen.getDisplayMatching(host.getBounds());
  const saved = prefs.rememberPlacement ? loadDetachedToolBoundsForDisplay(mainDisplay) : null;
  const display = saved && screen.getDisplayMatching(saved);
  const restored = display && restoreDetachedToolBounds(saved, display.workArea);
  const area = restored ? display.workArea : initial.workArea;
  const window = new BaseWindow({
    ...(restored || initial.bounds),
    minWidth: Math.min(MIN_WIDTH, area.width),
    minHeight: Math.min(MIN_HEIGHT, area.height),
    title: '浮动工作区 · Weave',
    backgroundColor: host.getBackgroundColor(),
    autoHideMenuBar: true,
    show: false,
  });
  if (typeof window.setAlwaysOnTop === 'function') {
    window.setAlwaysOnTop(Boolean(prefs.alwaysOnTop));
  }
  const view = toolView;
  const fitDetachedView = () => {
    const [width, height] = window.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
    fitContentStage();
  };
  let placementTimer;
  const savePlacement = () => {
    clearTimeout(placementTimer);
    recordDetachedPlacement(window);
  };
  const schedulePlacement = () => {
    clearTimeout(placementTimer);
    placementTimer = setTimeout(savePlacement, 300);
  };
  for (const event of visibilityEvents) window.on(event, publishVisibility);
  window.on('resize', fitDetachedView);
  window.on('resize', schedulePlacement);
  window.on('move', schedulePlacement);
  window.on('hide', savePlacement);
  window.on('close', event => {
    if (app.isQuitting) { savePlacement(); return; }
    event.preventDefault();
    hideTools();
  });
  window.on('closed', () => {
    clearTimeout(placementTimer);
    if (detachedWindow !== window) return;
    detachedWindow = undefined;
    publishVisibility();
  });
  // Move the existing view so native browser guests and running terminals keep their owners.
  drag = undefined;
  if (embedded) host.contentView.removeChildView(view);
  embedded = false;
  detachedWindow = window;
  window.contentView.addChildView(view);
  fitDetachedView();
}

function closeDetachedWindow() {
  if (!detachedWindow) return;
  const window = detachedWindow;
  recordDetachedPlacement(window);
  detachedWindow = undefined;
  syncContentStage();
  if (!window.isDestroyed?.()) {
    try { window.contentView.removeChildView(toolView); } catch { /* already detached */ }
    window.destroy();
  }
}

function changeWindowMode(mode) {
  windowModeOverride = mode;
  return reveal();
}

function toggleMaximized() {
  if (detachedWindow) {
    if (detachedWindow.isMaximized()) detachedWindow.unmaximize();
    else detachedWindow.maximize();
    return;
  }
  drag = undefined;
  maximized = !maximized;
  fitView();
  publish();
}

function createToolView(browserStage = false) {
  const view = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, '../../../preload/tool-window.cjs'),
    sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true, webviewTag: true,
    focusOnNavigation: false,
  } });
  const source = DEV ? 'http://127.0.0.1:5180/tools.html' : pathToFileURL(path.join(__dirname, '../../../../dist/renderer/tools.html')).href;
  const url = browserStage ? source + '?mode=browser-stage' : source;
  installRendererSecurity(view.webContents, url);
  return { view, url };
}

/** Tool shortcuts and tab actions work from the panel renderer and from any guest that holds focus, including agent stages. */
function attachToolShortcuts(contents) {
  const handleShortcut = (event, input, source = contents) => {
    const stageWinVisible = Boolean(
      browserStageWindow && !browserStageWindow.isDestroyed?.() && browserStageWindow.isVisible?.() && !browserStageWindow.isMinimized?.(),
    );
    if ((!visible() && !stageWinVisible) || !source.isFocused()) return;
    const action = matchToolWindowShortcut(input, toolShortcuts, process.platform);
    if (action) {
      event.preventDefault();
      if (input.isAutoRepeat) return;
      if (action === 'toggleToolWindow') return hideTools();
      if (action === 'toggleToolWindowMaximize') return toggleMaximized();
      if (action === 'newToolTerminal' || action === 'openTerminal') {
        openTab(groupFor(effectiveOwner(context)), { kind: 'terminal' }, { origin: context });
        toolContents()?.focus();
        publish();
        return;
      }
      if (action === 'openBrowser') {
        openTab(groupFor(effectiveOwner(context)), { kind: 'browser', newTab: true }, { origin: context });
        toolContents()?.focus();
        publish();
      }
      return;
    }
    const tabAction = matchToolWindowTabAction(input, process.platform);
    if (!tabAction) return;
    event.preventDefault();
    if (input.isAutoRepeat) return;
    const group = groupFor(effectiveOwner(context));
    if (tabAction.type === 'close-active') {
      if (group.active) {
        closeTabs(group, [group.active]);
      } else {
        hideTools();
      }
      return;
    }
    if (tabAction.type === 'select-index') {
      if (group.tabs.length === 0) return;
      const target = tabAction.index === 8
        ? group.tabs[group.tabs.length - 1]
        : group.tabs[tabAction.index];
      if (!target) return;
      activateToolTab(group, target);
      save(group);
      publish();
      return;
    }
    if (tabAction.type === 'cycle-tab') {
      const manual = group.tabs.filter(item => !item.agentOwnerKey);
      const pool = manual.length > 0 ? manual : group.tabs;
      if (pool.length <= 1) return;
      const currentIdx = pool.findIndex(item => item.id === group.active);
      const nextIdx = currentIdx < 0
        ? (tabAction.delta > 0 ? 0 : pool.length - 1)
        : (currentIdx + tabAction.delta + pool.length) % pool.length;
      const target = pool[nextIdx];
      if (!target) return;
      activateToolTab(group, target);
      save(group);
      publish();
    }
  };
  contents.on('before-input-event', handleShortcut);
  contents.on('did-attach-webview', (_event, guest) => {
    guest.on('before-input-event', (event, input) => handleShortcut(event, input, guest));
  });
}

function loadView() {
  if (toolView) return loading;
  ensureSystemLayoutSync();
  ensureBrowserControlSubscription();
  const main = getWindow();
  if (!main || main.isDestroyed()) throw new Error('主窗口不可用');
  const { view, url } = createToolView();
  toolView = view;
  host = main;
  const contents = view.webContents;
  view.setBackgroundColor('#00000000');
  attachToolShortcuts(contents);
  fitView();
  for (const event of visibilityEvents) main.on(event, publishVisibility);
  main.on('resize', fitView);
  const close = () => { if (!contents.isDestroyed()) contents.close(); };
  contents.once('render-process-gone', close);
  main.once('closed', close);
  contents.once('destroyed', () => {
    for (const event of visibilityEvents) main.removeListener(event, publishVisibility);
    main.removeListener('resize', fitView);
    main.removeListener('closed', close);
    if (toolView !== view) return;
    if (embedded && !main.isDestroyed()) main.contentView.removeChildView(view);
    closeDetachedWindow();
    toolView = undefined;
    host = undefined;
    loading = undefined;
    embedded = false;
    syncContentStage();
    windowModeOverride = undefined;
    pendingReveal = false;
    maximized = false;
    placement = { offsetX: 0, offsetY: 0 };
    placementLoaded = false;
    defaultMaximizedApplied = false;
    drag = undefined;
    for (const group of groups) {
      if (main.isDestroyed() || !group.tabs.some(tab => browserStages.has(tab.id))) groups.delete(group);
      else for (const tab of group.tabs) {
        if (tab.agentOwnerKey) continue;
        tab.suspended = true;
        delete tab.loadGuest;
      }
    }
    if (!main.isDestroyed() && !main.webContents.isDestroyed()) main.webContents.send('pi:tool-window-visibility', false, false);
  });
  loading = contents.loadURL(url).catch(error => { close(); throw error; });
  return loading;
}

function browserStageState(stage) {
  const context = { ...stage.group.context, key: stage.tab.agentOwnerKey };
  const mountState = stageMountState(stage);
  stage.mountState = mountState;
  const inPanel = mountState === 'slot';
  return {
    groups: [{ mountId: stage.tab.id, context, tabs: [stage.tab], active: stage.tab.id }],
    key: context.key, browserStage: true, stageInPanel: inPanel, mountState, detached: true, maximized: false,
    visible: mountState !== 'parked',
  };
}

/** Map the renderer-reported content slot (tool view CSS px) onto the parent window's view coordinates. */
function fitContentStage() {
  if (!contentStage || contentStageHidden || !contentStageAnchor || !toolContents()) return;
  const zoom = toolView.webContents.getZoomFactor();
  const base = toolView.getBounds();
  const { x, y, width, height } = contentStageAnchor;
  contentStage.stage.view.setBounds({
    x: base.x + Math.round(x * zoom),
    y: base.y + Math.round(y * zoom),
    width: Math.max(1, Math.round(width * zoom)),
    height: Math.max(1, Math.round(height * zoom)),
  });
}

function unmountContentStage() {
  if (!contentStage) return;
  const { stage, parent } = contentStage;
  const wasHiding = contentStageHidden || contentStageHideRequested;
  contentStage = undefined;
  contentStageHidden = false;
  contentStageHideRequested = false;
  stage.mountState = stageMountState(stage);
  if (!parent.isDestroyed?.() && !stage.view.webContents.isDestroyed?.()) {
    try { parent.contentView.removeChildView(stage.view); } catch { /* already detached */ }
  }
  if (wasHiding) toolContents()?.send('pi:tool-window-stage-freeze', null);
}

/** Mount the active agent tab's stage over the panel content slot; unmount whenever it stops being the active tab. */
function syncContentStage() {
  const group = groupByKey(activeKey);
  const tab = group && group.tabs.find(item => item.id === group.active);
  const stage = tab?.agentOwnerKey ? browserStages.get(tab.id) : undefined;
  const parent = stage && toolContents() && visible() ? (detachedWindow || host) : undefined;
  if (contentStage && (contentStage.stage !== stage || contentStage.parent !== parent)) unmountContentStage();
  if (!stage || !parent || contentStage) return;
  // A stage shown in its standalone window stays there until the tab is explicitly selected again.
  if (visibleBrowserStage === stage) return;
  contentStage = { stage, parent };
  contentStageHidden = false;
  stage.mountState = 'slot';
  parent.contentView.addChildView(stage.view);
  fitContentStage();
}

/** Hide/show the mounted stage only on menu open/close boundaries; the stage state projection stays "visible".
 * Before hiding, freeze the last painted frame into the DOM slot so the page appears paused instead of gone. */
async function setContentStageHidden(hidden) {
  contentStageHideRequested = hidden;
  if (!contentStage) {
    if (!hidden) toolContents()?.send('pi:tool-window-stage-freeze', null);
    return;
  }
  if (contentStageHidden === hidden) {
    if (!hidden) toolContents()?.send('pi:tool-window-stage-freeze', null);
    return;
  }
  const { stage, parent } = contentStage;
  if (hidden) {
    // An undrawn or blank guest yields an empty image; fall back to hiding without a freeze frame.
    const snapshot = await stage.view.webContents.capturePage().then(image => image.isEmpty() ? null : image.toDataURL()).catch(() => null);
    if (!contentStageHideRequested || !contentStage || contentStage.stage !== stage || contentStage.parent !== parent) {
      return;
    }
    if (snapshot) {
      await new Promise(resolve => {
        const timer = setTimeout(() => { contentStageFreezeAck = null; resolve(); }, 120);
        contentStageFreezeAck = () => { clearTimeout(timer); contentStageFreezeAck = null; resolve(); };
        toolContents()?.send('pi:tool-window-stage-freeze', snapshot);
      });
      if (!contentStageHideRequested || !contentStage || contentStage.stage !== stage || contentStage.parent !== parent) {
        toolContents()?.send('pi:tool-window-stage-freeze', null);
        return;
      }
    }
    contentStageHidden = true;
    if (!parent.isDestroyed?.() && !stage.view.webContents.isDestroyed?.()) {
      try { parent.contentView.removeChildView(stage.view); } catch { /* already detached */ }
    }
  } else {
    contentStageHidden = false;
    if (!parent.isDestroyed?.() && !stage.view.webContents.isDestroyed?.()) {
      parent.contentView.addChildView(stage.view);
      fitContentStage();
    }
    toolContents()?.send('pi:tool-window-stage-freeze', null);
  }
}

function activateToolTab(group, tab) {
  const previousTab = group.tabs.find(item => item.id === group.active);
  if (previousTab && !previousTab.agentOwnerKey && tab.agentOwnerKey) {
    group.lastManualActive = previousTab.id;
  }
  delete tab.suspended;
  delete tab.interrupted;
  group.active = tab.id;
  if (!tab.agentOwnerKey) {
    // Leaving an agent tab only unmounts its stage; the guest keeps running in the background.
    syncContentStage();
    return;
  }
  tab.loadGuest = true;
  const stage = loadBrowserStage(group, tab);
  void stage.loading.then(() => {
    if (group.active !== tab.id) return;
    // Selecting the tab is the explicit gesture that takes the stage back from its standalone window.
    if (visibleBrowserStage === stage) {
      visibleBrowserStage = undefined;
      if (browserStageWindow && !browserStageWindow.isDestroyed?.()) {
        try { browserStageWindow.contentView.removeChildView(stage.view); } catch { /* ignore */ }
        browserStageWindow.hide();
      }
    }
    syncContentStage();
    publish();
  }).catch(() => {});
}

function evictIdleParkedStages(excludeTabId) {
  if (browserStages.size < MAX_ACTIVE_AGENT_STAGES) return;
  const states = projectAgentTabStates();
  const protectedStates = new Set(['running', 'paused', 'needs_you']);
  const candidates = [...browserStages.values()]
    .filter(stage => stage.tab.id !== excludeTabId
      && stageMountState(stage) === 'parked'
      && !protectedStates.has(states[stage.tab.id]?.state))
    .sort((a, b) => (a.lastActiveAt || 0) - (b.lastActiveAt || 0));
  for (const victim of candidates) {
    if (browserStages.size < MAX_ACTIVE_AGENT_STAGES) break;
    victim.tab.suspended = true;
    closeBrowserStage(victim.tab.id);
  }
}

function loadBrowserStage(group, tab) {
  const existing = browserStages.get(tab.id);
  if (existing) {
    existing.lastActiveAt = Date.now();
    return existing;
  }
  const main = getWindow();
  if (!main || main.isDestroyed()) throw new Error('主窗口不可用');
  evictIdleParkedStages(tab.id);
  const { view, url } = createToolView(true);
  view.setBackgroundColor('#00000000');
  view.setBounds({ x: 0, y: 0, width: 960, height: 680 });
  const stage = { group, tab, view, main, mountState: 'parked', lastActiveAt: Date.now() };
  browserStages.set(tab.id, stage);
  const close = () => closeBrowserStage(tab.id);
  attachToolShortcuts(view.webContents);
  if (!browserStageHosts.has(main)) {
    browserStageHosts.add(main);
    main.once('closed', () => {
      for (const item of browserStages.values()) if (item.main === main) closeBrowserStage(item.tab.id);
    });
  }
  view.webContents.once('render-process-gone', close);
  view.webContents.once('destroyed', () => {
    if (browserStages.get(tab.id) === stage) close();
  });
  stage.loading = view.webContents.loadURL(url).catch(error => { close(); throw error; });
  return stage;
}

function closeBrowserStage(tabId) {
  const stage = browserStages.get(tabId);
  if (!stage) return;
  browserStages.delete(tabId);
  if (contentStage?.stage === stage) unmountContentStage();
  if (visibleBrowserStage === stage) {
    visibleBrowserStage = undefined;
    if (browserStageWindow && !browserStageWindow.isDestroyed?.()) {
      try { browserStageWindow.contentView.removeChildView(stage.view); } catch { /* ignore */ }
      browserStageWindow.hide();
    }
  }
  if (!stage.view.webContents.isDestroyed()) stage.view.webContents.close();
  if (!browserStages.size && browserStageWindow && !browserStageWindow.isDestroyed?.()) {
    browserStageWindow.destroy();
  }
}

/** Open the agent tab's stage in its own window; the in-panel mount remains the default presentation. */
async function openBrowserStage(group, tab) {
  delete tab.suspended;
  tab.loadGuest = true;
  // A stage that already runs in the panel must not reload just because it moves to its own window.
  if (!browserStages.has(tab.id)) tab.loadRequest = randomUUID();
  const stage = loadBrowserStage(group, tab);
  await stage.loading;
  if (browserStages.get(tab.id) !== stage) return;
  showBrowserStageWindow(stage);
}

function showBrowserStageWindow(stage) {
  if (contentStage?.stage === stage) unmountContentStage();
  if (!browserStageWindow) {
    const mainWin = getWindow();
    const refBounds = mainWin && !mainWin.isDestroyed?.() ? mainWin.getBounds() : { x: 0, y: 0, width: 1200, height: 800 };
    const area = screen.getDisplayMatching(refBounds).workArea;
    const window = new BaseWindow({ show: false, title: 'AI 浏览器 · Weave', autoHideMenuBar: true,
      width: Math.min(area.width, 1000), height: Math.min(area.height, 720) });
    browserStageWindow = window;
    const fit = () => {
      const [width, height] = window.getContentSize();
      visibleBrowserStage?.view.setBounds({ x: 0, y: 0, width, height });
    };
    window.on('resize', fit);
    for (const event of visibilityEvents) window.on(event, publish);
    window.on('close', event => {
      if (app.isQuitting) return;
      event.preventDefault();
      window.hide();
    });
    window.on('closed', () => { browserStageWindow = undefined; visibleBrowserStage = undefined; publish(); });
  }
  if (visibleBrowserStage !== stage) {
    if (visibleBrowserStage) browserStageWindow.contentView.removeChildView(visibleBrowserStage.view);
    visibleBrowserStage = stage;
    browserStageWindow.contentView.addChildView(stage.view);
  }
  const [width, height] = browserStageWindow.getContentSize();
  stage.view.setBounds({ x: 0, y: 0, width, height });
  browserStageWindow.showInactive();
  publish();
}

async function browserStageCommand(stage, key, value) {
  if (key !== stage.tab.agentOwnerKey) throw new Error('浏览器工作区已切换');
  if (value.kind === 'update' && value.id === stage.tab.id) return command(stage.group.context.key, value);
  const presentation = browserStageState(stage);
  if (!presentation.visible) return;
  if (value.kind === 'hide') {
    if (presentation.mountState === 'window' && browserStageWindow && !browserStageWindow.isDestroyed?.()) {
      return browserStageWindow.hide();
    }
    return hideTools();
  }
  if (value.kind === 'close' && value.id === stage.tab.id) return closeTabs(stage.group, [stage.tab.id]);
  if (value.kind === 'action' && value.action?.kind === 'settings' && value.action.page === 'browser') {
    if (presentation.mountState === 'window' && browserStageWindow && !browserStageWindow.isDestroyed?.()) {
      browserStageWindow.hide();
    } else {
      hideTools({ overlayOnly: true });
    }
    showMainWindow().webContents.send('pi:tool-window-action', { ...value.action, ownerKey: context.key });
  }
  if (value.kind === 'action' && value.action?.kind === 'focus-owner') {
    showMainWindow().webContents.send('pi:tool-window-action', { ...value.action, ownerKey: context.key });
    return;
  }
  if (value.kind === 'open' && value.request?.kind === 'browser') {
    const tab = openTab(stage.group, { kind: 'browser', url: value.request.url, newTab: true, background: true }, {
      agentOwnerKey: stage.tab.agentOwnerKey,
      origin: {
        key: stage.tab.originKey || stage.tab.agentOwnerKey,
        title: stage.tab.originTitle,
        cwd: stage.tab.originCwd,
        sessionId: stage.tab.originSessionId,
      },
    });
    return openBrowserStage(stage.group, tab);
  }
}

async function reveal({ activate = true } = {}) {
  ensurePlacementLoaded();
  pendingReveal = true;
  await loadView();
  if (!pendingReveal || !toolContents() || host.isDestroyed()) return;
  pendingReveal = false;
  const prefs = getFloatingWorkspacePreferences();
  if ((windowModeOverride || prefs.defaultWindowMode) === 'detached') {
    if (!detachedWindow) createDetachedWindow(prefs);
    if (activate) {
      if (detachedWindow.isMinimized()) detachedWindow.restore();
      detachedWindow.show();
    } else if (!detachedWindow.isVisible()) detachedWindow.showInactive();
  } else {
    closeDetachedWindow();
    if (activate) showMainWindow();
    else if (!host.isVisible()) host.showInactive();
    if (!embedded) {
      fitView();
      host.contentView.addChildView(toolView);
      embedded = true;
      fitView();
    }
  }
  publishVisibility();
  if (activate) toolContents()?.focus();
}

async function openTools(request, owner = context, options = {}) {
  const prefs = getFloatingWorkspacePreferences();
  if (!prefs.enabled && !options.allowWhenDisabled) return undefined;
  const targetOwner = effectiveOwner(owner);
  const group = groupFor(targetOwner);
  let effectiveRequest = request;
  if (!effectiveRequest && group.tabs.length === 0 && prefs.emptyPanelAction !== 'picker') {
    effectiveRequest = { kind: prefs.emptyPanelAction };
  }
  if (effectiveRequest?.kind === 'browser' && typeof effectiveRequest.tabId === 'string' && effectiveRequest.tabId) {
    const existing = group.tabs.find(item => item.id === effectiveRequest.tabId)
      || findToolTab(effectiveRequest.tabId)?.tab;
    if (existing) {
      const targetGroup = findToolTab(existing.id)?.group || group;
      activateToolTab(targetGroup, existing);
      save(targetGroup);
      const currentOwner = effectiveOwner(context);
      if (targetGroup.context.key === currentOwner.key) {
        activeKey = targetGroup.context.key;
        await reveal();
      } else {
        groupFor(currentOwner);
        await loadView();
        publish();
      }
      return existing.id;
    }
  }
  const tab = effectiveRequest ? openTab(group, effectiveRequest, { origin: owner }) : null;
  if (effectiveRequest?.background) {
    await loadView();
    publish();
    return tab?.id;
  }
  const currentOwner = effectiveOwner(context);
  if (targetOwner.key === currentOwner.key) {
    activeKey = targetOwner.key;
    await reveal();
  } else {
    groupFor(currentOwner);
    await loadView();
    publish();
  }
  return tab?.id;
}

function findToolTab(id) {
  for (const group of groups.values()) {
    const tab = group.tabs.find(item => item.id === id);
    if (tab) return { group, tab };
  }
}

function closeTabs(group, ids, keepId) {
  if (keepId !== undefined && !group.tabs.some(tab => tab.id === keepId)) return;
  const closing = new Set(ids);
  closing.delete(keepId);
  const previous = group.tabs;
  const tabs = previous.filter(tab => !closing.has(tab.id));
  if (tabs.length === previous.length) return;
  let active = group.active;
  if (closing.has(active)) {
    const index = previous.findIndex(tab => tab.id === active);
    active = previous.slice(0, index).findLast(tab => !closing.has(tab.id) && !tab.agentOwnerKey)?.id
      ?? tabs.find(tab => !tab.agentOwnerKey)?.id ?? '';
  }
  // A failed layout write must leave the user's running terminals available for a retry.
  save({ ...group, tabs, active });
  Object.assign(group, { tabs, active });
  for (const tab of previous) {
    if (tab.agentOwnerKey && closing.has(tab.id)) closeBrowserStage(tab.id);
    if (toolView && tab.kind === 'terminal' && closing.has(tab.id)) {
      require('../../domains/terminal/index.cjs').closeTerminalForOwner(toolView.webContents.id, tab.id);
    }
  }
  publish();
}

async function command(key, value) {
  const group = groupByKey(key);
  if (!group) {
    if (value.kind === 'update') return;
    throw new Error('工具所属的会话已变更，请重新执行操作');
  }
  if (value.kind === 'update') {
    const tab = group.tabs.find(item => item.id === value.id);
    if (!tab) return;
    const title = String(value.title ?? tab.title).slice(0, 160);
    const url = tab.kind === 'browser' && value.url !== undefined ? browserUrl(value.url) : tab.url;
    if (tab.title === title && tab.url === url && !value.acknowledged) return;
    Object.assign(tab, { title, url });
    if (value.acknowledged === tab.libraryRequest?.id) delete tab.libraryRequest;
  } else {
    if (key !== activeKey) throw new Error('工具面板已切换到另一个会话');
    if (value.kind === 'overlay') return setContentStageHidden(value.open === true);
    if (value.kind === 'open') {
      openTab(group, { ...value.request, newTab: value.request?.kind === 'browser' && !value.request?.url }, { origin: context });
      publish();
      return;
    }
    if (value.kind === 'start') {
      group.active = '';
    } else if (value.kind === 'open-stage-window') {
      const tab = group.tabs.find(item => item.id === value.id);
      if (tab?.agentOwnerKey) return openBrowserStage(group, tab);
    } else if (value.kind === 'activate') {
      const tab = group.tabs.find(item => item.id === value.id);
      if (!tab) return;
      activateToolTab(group, tab);
    } else if (value.kind === 'rename') {
      const tab = group.tabs.find(item => item.id === value.id);
      if (!tab) return;
      const nextCustom = typeof value.title === 'string' ? value.title.trim().slice(0, 80) : '';
      if ((tab.customTitle || '') === nextCustom) return;
      if (nextCustom) tab.customTitle = nextCustom;
      else delete tab.customTitle;
    } else if (value.kind === 'toggle-context-lock') {
      const tab = group.tabs.find(item => item.id === value.id && item.kind === 'extension');
      if (!tab) return;
      if (tab.contextLocked) {
        delete tab.contextLocked;
      } else {
        const originMeta = normalizeOriginMeta(context);
        if (originMeta.originCwd) Object.assign(tab, originMeta);
        if (!tab.originCwd) return;
        tab.contextLocked = true;
      }
    } else if (value.kind === 'close') return closeTabs(group, [value.id]);
    else if (value.kind === 'close-tabs' && Array.isArray(value.ids)) return closeTabs(group, value.ids, value.keepId);
    else if (value.kind === 'restart') {
      const tab = group.tabs.find(item => item.kind === 'terminal' && item.id === value.id);
      if (!tab) return;
      require('../../domains/terminal/index.cjs').closeTerminalForOwner(toolView.webContents.id, tab.id);
      tab.id = randomUUID();
      group.active = tab.id;
    } else if (value.kind === 'hide') { hideTools(); return; }
    else if (value.kind === 'maximize') return toggleMaximized();
    else if (value.kind === 'detach') return changeWindowMode('detached');
    else if (value.kind === 'embed') return changeWindowMode('embedded');
    else if (value.kind === 'toggle-always-on-top') {
      const next = setFloatingWorkspacePreferences({ alwaysOnTop: !getFloatingWorkspacePreferences().alwaysOnTop });
      if (detachedWindow && !detachedWindow.isDestroyed?.() && typeof detachedWindow.setAlwaysOnTop === 'function') {
        detachedWindow.setAlwaysOnTop(Boolean(next.alwaysOnTop));
      }
      broadcastFloatingWorkspacePreferences(next);
      publish();
      return;
    }
    else if (value.kind === 'status-detail') {
      if (key !== effectiveOwner(context).key) throw new Error('请先切回此工具所属的对话');
      hideTools({ overlayOnly: true });
      showMainWindow().webContents.send('pi:extension-panel-requested', { panelId: value.panelId, ownerKey: context.key, sessionId: context.sessionId });
      return;
    } else if (value.kind === 'action') {
      if (key !== effectiveOwner(context).key) throw new Error('请先切回此工具所属的对话');
      const targetKey = context.key;
      if (targetKey === 'studio' && ['prompt', 'file'].includes(value.action?.kind)) throw new Error('请先选择要接收内容的对话');
      if (targetKey.startsWith('room:') && value.action?.kind === 'prompt') throw new Error('团队群聊暂不支持从工具面板发送提示词');
      hideTools({ overlayOnly: true });
      const win = showMainWindow();
      win.webContents.send('pi:tool-window-action', { ...value.action, ownerKey: targetKey });
      return;
    } else return;
  }
  save(group);
  publish();
}

async function dispatchBrowserCommand(command) {
  if (command.type === 'open') {
    const owner = command.owner ? (groupByKey(command.owner.key)?.context || command.owner) : context;
    const target = effectiveOwner(owner);
    const group = groupFor(target.key === 'studio' ? effectiveOwner(context) : target);
    const tab = openTab(
      group,
      { kind: 'browser', url: command.url, newTab: command.newTab, background: true },
      { agentOwnerKey: owner.key, origin: owner },
    );
    const stage = loadBrowserStage(group, tab);
    await stage.loading;
    publish();
    return tab.id;
  }
  const match = findToolTab(command.tabId);
  if (!match) return;
  if (command.type === 'close-tab') return closeTabs(match.group, [match.tab.id]);
  let stage = browserStages.get(match.tab.id);
  if (!stage && match.tab.agentOwnerKey) {
    stage = loadBrowserStage(match.group, match.tab);
    await stage.loading;
  }
  if (stage) stage.lastActiveAt = Date.now();
  const targetContents = stage?.view.webContents && !stage.view.webContents.isDestroyed?.()
    ? stage.view.webContents
    : toolContents();
  targetContents?.send('pi:browser-command', command);
}

function browserConversationOwner(id, temporary) {
  const db = getStudioDatabase();
  if (temporary) {
    const row = db.db.prepare('SELECT id, title FROM weave_temporary_chats WHERE durable_id = ?').get(id);
    if (row) return { key: 'temporary:' + row.id, title: row.title };
  } else {
    const row = db.getConversation(String(id));
    if (row) return { key: 'conversation:' + row.publicId, title: row.title, cwd: row.workspace, sessionId: row.publicId };
  }
  throw new Error('无法确定浏览器标签所属的会话');
}

function assertToolTab(event, id, kind) {
  const match = findToolTab(id);
  if (!match || match.tab.kind !== kind) throw new Error('工具标签已关闭');
  assertSender(event, match.tab.agentOwnerKey ? browserStages.get(id)?.view.webContents : toolContents());
  const { agentOwnerKey } = match.tab;
  return agentOwnerKey
    ? { ...match.group.context, key: agentOwnerKey, isAgentTab: true }
    : { ...match.group.context, isAgentTab: false };
}

// A draft becomes the new conversation while its native guests and PTYs stay mounted.
function adoptDraftTools(cwd, publicId, title) {
  const oldKey = 'draft:' + cwd;
  const key = 'conversation:' + publicId;
  const group = groupByKey(oldKey);
  if (group) {
    // Keep the native webview's ancestor in the same DOM position. Reordering
    // a mounted webview in Chromium destroys and recreates its guest.
    group.context = { ...group.context, key, cwd, sessionId: publicId, title };
    require('../../domains/browser/index.cjs').adoptBrowserTabs(oldKey, key);
  }
  const globalGroup = groupByKey('studio');
  if (globalGroup) {
    let changed = false;
    for (const tab of globalGroup.tabs) {
      if (tab.originKey === oldKey) {
        tab.originKey = key;
        tab.originSessionId = publicId;
        if (title) tab.originTitle = title;
        changed = true;
      }
      if (tab.agentOwnerKey === oldKey) {
        tab.agentOwnerKey = key;
        changed = true;
      }
    }
    if (changed) {
      require('../../domains/browser/index.cjs').adoptBrowserTabs(oldKey, key);
      save(globalGroup);
    }
  }
  if (context.key === oldKey) context = { ...context, key, cwd, sessionId: publicId, title };
  if (activeKey === oldKey) activeKey = key;
  if (toolView) publish();
}

function forgetToolWindowOwners(keys) {
  const global = groupByKey('studio');
  if (global && !keys.includes('studio')) {
    closeTabs(global, global.tabs.filter(tab => keys.includes(tab.agentOwnerKey)).map(tab => tab.id));
  }
  for (const key of keys) {
    try { require('../../domains/browser/index.cjs').endBrowserSession(key); } catch { /* ignore */ }
    const group = groupByKey(key);
    if (!group) continue;
    for (const tab of group.tabs) {
      if (tab.kind === 'terminal' && toolView) require('../../domains/terminal/index.cjs').closeTerminalForOwner(toolView.webContents.id, tab.id);
      if (tab.kind === 'browser') {
        closeBrowserStage(tab.id);
        try { require('../../domains/browser/index.cjs').unregisterBrowserTab(tab.id); } catch { /* ignore */ }
      }
    }
    groups.delete(group);
    if (key === context.key) {
      context = { key: 'studio', title: 'Weave' };
      activeKey = effectiveOwner(context).key;
    }
  }
  if (toolView) { groupFor(effectiveOwner(context)); publish(); }
}

async function toggleMaximizeTools() {
  const prefs = getFloatingWorkspacePreferences();
  if (!prefs.enabled) {
    hideTools();
    return;
  }
  if (detachedWindow || (!embedded && (windowModeOverride || prefs.defaultWindowMode) === 'detached')) {
    if (!visible()) await openTools();
    if (detachedWindow && visible()) toggleMaximized();
    return;
  }
  if (!embedded) {
    maximized = true;
    defaultMaximizedApplied = true;
    await openTools();
    return;
  }
  toggleMaximized();
}

function detectChildCommandsByPpid(pids) {
  const targetPids = new Set(pids.filter(pid => Number.isInteger(pid) && pid > 1));
  if (targetPids.size === 0 || process.platform === 'win32') return Promise.resolve(new Map());
  return new Promise((resolve) => {
    execFile('ps', ['-eo', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 1_500, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      const result = new Map();
      if (err || !stdout) {
        resolve(result);
        return;
      }
      const childrenByParent = new Map();
      for (const line of String(stdout).split(/\r?\n/)) {
        const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        const ppid = Number(match[2]);
        const comm = path.basename(match[3].trim());
        if (!Number.isInteger(pid) || !Number.isInteger(ppid) || !comm) continue;
        const list = childrenByParent.get(ppid) || [];
        list.push({ pid, comm });
        childrenByParent.set(ppid, list);
      }
      for (const rootPid of targetPids) {
        const found = [];
        const queue = [...(childrenByParent.get(rootPid) || [])];
        const visited = new Set([rootPid]);
        while (queue.length > 0 && found.length < 4) {
          const item = queue.shift();
          if (visited.has(item.pid)) continue;
          visited.add(item.pid);
          if (!found.includes(item.comm)) found.push(item.comm);
          const next = childrenByParent.get(item.pid);
          if (next) queue.push(...next);
        }
        if (found.length > 0) result.set(rootPid, found);
      }
      resolve(result);
    });
  });
}

async function inspectActiveToolActivity() {
  const localTerminals = require('../../domains/terminal/index.cjs').listRunningLocalTerminals();
  const remoteHosts = require('../../domains/remote-hosts/index.cjs');
  const remoteTerminals = remoteHosts.listRunningRemoteTerminals();
  const tunnelCount = remoteHosts.activeRemoteTunnelCount();
  const childMap = await detectChildCommandsByPpid(localTerminals.map(item => item.pid));

  const terminals = [...localTerminals, ...remoteTerminals].map((session) => {
    const match = findToolTab(session.id);
    const ownerKey = match?.tab?.originKey || match?.group?.context?.key || 'studio';
    const ownerTitle = match?.tab?.originWorkspaceName || match?.tab?.originTitle || match?.group?.context?.title || 'Weave';
    const tabTitle = match?.tab?.customTitle || match?.tab?.title || session.title || '终端';
    const childProcesses = session.pid ? (childMap.get(session.pid) || []) : [];
    const ownerScope = ownerKey === 'studio' && !match?.tab?.originWorkspaceName ? 'studio' : 'session';
    return {
      id: session.id,
      tabTitle,
      ownerKey,
      ownerTitle,
      ownerScope,
      remote: Boolean(session.remote),
      childProcesses,
    };
  });

  const busyTerminalCount = terminals.filter(item => item.remote || item.childProcesses.length > 0).length;
  return {
    panelVisible: visible(),
    terminals,
    totalRunningTerminals: terminals.length,
    busyTerminalCount,
    tunnelCount,
  };
}

function clearTerminalTabsOnQuit() {
  for (const group of groups.values()) {
    const remaining = group.tabs.filter(tab => tab.kind !== 'terminal');
    if (remaining.length === group.tabs.length) continue;
    const nextActive = remaining.some(tab => tab.id === group.active)
      ? group.active
      : (remaining.find(tab => !tab.agentOwnerKey)?.id || '');
    try {
      save({ ...group, tabs: remaining, active: nextActive });
      group.tabs = remaining;
      group.active = nextActive;
    } catch {
      // Never block shutdown if layout persistence fails.
    }
  }
}

async function confirmQuitIfToolsActive() {
  const activity = await inspectActiveToolActivity();
  if (activity.totalRunningTerminals === 0 && activity.tunnelCount === 0) {
    return { proceed: true };
  }

  const quitPolicy = getFloatingWorkspacePreferences().quitPolicy;
  if (quitPolicy === 'keep') {
    return { proceed: true };
  }
  if (quitPolicy === 'clear') {
    return { proceed: true, onConfirmed: clearTerminalTabsOnQuit };
  }

  const mainWin = getWindow();
  if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isDestroyed()) {
    const wasEmbedded = embedded;
    if (wasEmbedded) hideTools();
    if (!mainWin.isVisible() || mainWin.isMinimized()) showMainWindow();
    else mainWin.focus();

    const requestId = randomUUID();
    const action = await new Promise((resolve) => {
      const cleanup = () => {
        if (pendingQuitConfirm?.requestId === requestId) pendingQuitConfirm = null;
        mainWin.removeListener('closed', onClosed);
      };
      const finish = (choice) => {
        cleanup();
        resolve(choice);
      };
      const onClosed = () => finish('cancel');
      pendingQuitConfirm = { requestId, resolve: finish };
      mainWin.once('closed', onClosed);
      try {
        mainWin.webContents.send('pi:quit-confirm-request', { requestId, activity });
      } catch {
        finish('fallback');
      }
    });

    if (action === 'cancel') {
      if (wasEmbedded) void reveal().catch(() => {});
      return { proceed: false };
    }
    if (action === 'quit-clear') {
      return { proceed: true, onConfirmed: clearTerminalTabsOnQuit };
    }
    if (action === 'quit') {
      return { proceed: true };
    }
  }

  // Fallback to native dialog only when main window is unavailable/destroyed.
  const summaryParts = [];
  if (activity.totalRunningTerminals > 0) {
    summaryParts.push(`${activity.totalRunningTerminals} 个工具面板终端仍在运行${activity.panelVisible ? '' : '（面板已收起）'}`);
  }
  if (activity.tunnelCount > 0) {
    summaryParts.push(`${activity.tunnelCount} 条 SSH 端口转发隧道正在运行`);
  }
  const lines = activity.terminals.slice(0, 6).map((item) => {
    const scopePrefix = item.ownerScope === 'session' ? `会话「${item.ownerTitle}」` : '全局工具面板';
    const stateNote = item.remote
      ? 'SSH 远程会话'
      : item.childProcesses.length > 0
        ? `运行中：${item.childProcesses.join(', ')}`
        : 'Shell 空闲';
    return `• [${scopePrefix}] ${item.tabTitle}（${stateNote}）`;
  });
  if (activity.terminals.length > 6) {
    lines.push(`• …以及其余 ${activity.terminals.length - 6} 个运行中终端`);
  }
  const { response } = await dialog.showMessageBox(undefined, {
    type: 'warning',
    title: '确认退出 Weave',
    message: `当前有 ${summaryParts.join('，且有 ')}。是否确认退出？`,
    detail: lines.join('\n'),
    buttons: ['退出并保留标签', '退出并清空终端标签', '取消'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  });
  if (response === 2) {
    if (process.platform !== 'darwin' && (!mainWin || mainWin.isDestroyed())) showMainWindow();
    return { proceed: false };
  }
  if (response === 1) {
    return { proceed: true, onConfirmed: clearTerminalTabsOnQuit };
  }
  return { proceed: true };
}

function registerToolWindowIpc() {
  ipcMain.handle('pi:tool-window-context', (event, next) => {
    assertSender(event, getWindow()?.webContents);
    if (typeof next?.key !== 'string' || !next.key || next.key.length > 8192) throw new Error('无效会话');
    const previousEffectiveKey = effectiveOwner(context).key;
    context = { key: next.key, title: String(next.title || 'Weave'), cwd: next.cwd, sessionId: next.sessionId, workspaces: next.workspaces };
    const target = effectiveOwner(context);
    if (target.key !== previousEffectiveKey) pendingReveal = false;
    activeKey = target.key;
    if (toolView) {
      groupFor(target);
      publish();
    }
  });
  ipcMain.handle('pi:tool-window-anchor', (event, rect) => {
    const main = getWindow();
    assertSender(event, main?.webContents);
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) throw new Error('无效的工具面板位置');
    anchors.set(main, { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    fitView();
  });
  ipcMain.handle('pi:tool-window-stage-anchor', (event, rect) => {
    assertSender(event, toolContents());
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0) return;
    contentStageAnchor = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    fitContentStage();
  });
  ipcMain.handle('pi:tool-window-stage-frozen', (event) => {
    assertSender(event, toolContents());
    contentStageFreezeAck?.();
  });
  ipcMain.handle('pi:tool-window-popup-menu', (event, payload) => {
    assertSender(event, toolContents());
    const targetWin = detachedWindow && !detachedWindow.isDestroyed?.() ? detachedWindow : host;
    if (!targetWin || targetWin.isDestroyed?.() || !Menu || typeof Menu.buildFromTemplate !== 'function') {
      return { clickedId: null };
    }
    const items = Array.isArray(payload?.items) ? payload.items : [];
    if (items.length === 0) return { clickedId: null };
    const zoom = toolView?.webContents?.getZoomFactor?.() || 1;
    const base = toolView?.getBounds?.() || { x: 0, y: 0 };
    const x = Number.isFinite(payload?.x) ? Math.round(base.x + payload.x * zoom) : undefined;
    const y = Number.isFinite(payload?.y) ? Math.round(base.y + payload.y * zoom) : undefined;
    return new Promise((resolve) => {
      let settled = false;
      const done = (clickedId) => {
        if (settled) return;
        settled = true;
        resolve({ clickedId });
      };
      const template = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (item.dividerBefore && template.length > 0 && template[template.length - 1].type !== 'separator') {
          template.push({ type: 'separator' });
        }
        if (item.type === 'separator') {
          template.push({ type: 'separator' });
          continue;
        }
        const id = String(item.id || '');
        const label = String(item.label || '').slice(0, 120);
        if (!id || !label) continue;
        template.push({
          label,
          enabled: item.disabled ? false : true,
          click: () => done(id),
        });
      }
      if (template.length === 0) {
        done(null);
        return;
      }
      const menu = Menu.buildFromTemplate(template);
      menu.popup({
        window: targetWin,
        ...(x !== undefined && y !== undefined ? { x, y } : {}),
        callback: () => done(null),
      });
    });
  });
  ipcMain.handle('pi:tool-window-open', (event, request) => {
    assertSender(event, getWindow()?.webContents);
    // Focus an already detached workspace without opening another tab or
    // changing the selected group. The keyboard toggle still hides the window.
    if (!request && detachedWindow && visible()) {
      detachedWindow.focus();
      toolContents()?.focus();
      return;
    }
    return openTools(request);
  });
  ipcMain.handle('pi:tool-window-hide', (event, options) => {
    assertSender(event, getWindow()?.webContents);
    hideTools({ overlayOnly: options?.overlayOnly === true });
  });
  ipcMain.handle('pi:tool-window-drag', (event, gesture) => {
    const stage = browserStageFor(event.sender);
    assertSender(event, stage?.view.webContents || toolContents());
    if (stage) return;
    if (gesture) dragView(gesture);
  });
  ipcMain.handle('pi:tool-window-toggle', event => {
    assertSender(event, getWindow()?.webContents);
    if (!getFloatingWorkspacePreferences().enabled) {
      hideTools();
      return;
    }
    return visible() || pendingReveal ? hideTools() : openTools();
  });
  ipcMain.handle('pi:tool-window-maximize', event => {
    assertSender(event, getWindow()?.webContents);
    return toggleMaximizeTools();
  });
  ipcMain.handle('pi:tool-window-shortcuts', (event, next) => {
    assertSender(event, getWindow()?.webContents);
    toolShortcuts = normalizeToolShortcuts(next);
  });
  ipcMain.handle('pi:floating-workspace-settings', event => {
    assertSender(event, getWindow()?.webContents);
    return getFloatingWorkspacePreferences();
  });
  ipcMain.handle('pi:floating-workspace-set-settings', (event, patch = {}) => {
    assertSender(event, getWindow()?.webContents);
    const next = setFloatingWorkspacePreferences(patch);
    if (Object.hasOwn(patch ?? {}, 'defaultWindowMode')) windowModeOverride = undefined;
    if (!next.enabled) {
      hideTools();
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'defaultSizePreset')) {
      if (next.defaultSizePreset === 'maximized') {
        maximized = true;
        defaultMaximizedApplied = true;
      } else {
        maximized = false;
        defaultMaximizedApplied = true;
        placement = { offsetX: placement.offsetX || 0, offsetY: placement.offsetY || 0 };
        if (next.rememberPlacement) saveToolPlacement(placement);
      }
      fitView();
      if (toolView) publish();
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'rememberPlacement')) {
      if (!next.rememberPlacement) {
        clearSavedToolPlacement();
        saveDetachedToolBoundsForDisplay(null, null);
      } else {
        saveToolPlacement(placement);
        if (detachedWindow) recordDetachedPlacement(detachedWindow);
      }
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'alwaysOnTop')) {
      if (detachedWindow && !detachedWindow.isDestroyed?.() && typeof detachedWindow.setAlwaysOnTop === 'function') {
        detachedWindow.setAlwaysOnTop(Boolean(next.alwaysOnTop));
      }
      if (toolView) publish();
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'scopeMode')) {
      const target = effectiveOwner(context);
      activeKey = target.key;
      if (toolView) {
        groupFor(target);
        publish();
      }
    }
    broadcastFloatingWorkspacePreferences(next);
    return next;
  });
  ipcMain.handle('pi:floating-workspace-pick-dir', async (event) => {
    const main = getWindow();
    assertSender(event, main?.webContents);
    const picked = await dialog.showOpenDialog(main, {
      title: '选择默认终端目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths?.[0]) {
      return { cancelled: true, preferences: getFloatingWorkspacePreferences() };
    }
    const next = setFloatingWorkspacePreferences({ defaultTerminalCwd: picked.filePaths[0] });
    broadcastFloatingWorkspacePreferences(next);
    return { cancelled: false, path: picked.filePaths[0], preferences: next };
  });
  ipcMain.handle('pi:floating-workspace-reset-placement', (event) => {
    assertSender(event, getWindow()?.webContents);
    resetToolWindowPlacement();
    return { ok: true };
  });
  ipcMain.handle('pi:quit-confirm-response', (event, payload = {}) => {
    assertSender(event, getWindow()?.webContents);
    const requestId = typeof payload?.requestId === 'string' ? payload.requestId : '';
    const action = ['cancel', 'quit', 'quit-clear'].includes(payload?.action) ? payload.action : 'cancel';
    if (pendingQuitConfirm && pendingQuitConfirm.requestId === requestId) {
      pendingQuitConfirm.resolve(action);
    }
  });
  ipcMain.handle('pi:tool-window-visible', event => {
    assertSender(event, getWindow()?.webContents);
    return visible();
  });
  ipcMain.handle('pi:tool-window-command', (event, key, next) => {
    const stage = browserStageFor(event.sender);
    if (stage) {
      assertSender(event, stage.view.webContents);
      return browserStageCommand(stage, key, next);
    }
    assertSender(event, toolContents());
    return command(key, next);
  });
  ipcMain.handle('pi:tool-window-state', event => {
    const stage = browserStageFor(event.sender);
    assertSender(event, stage?.view.webContents || toolContents());
    return stage ? browserStageState(stage) : state();
  });
  ipcMain.handle('pi:tool-window-external', (event, url) => {
    assertSender(event, browserStageFor(event.sender)?.view.webContents || toolContents());
    return shell.openExternal(normalizeExternalHttpUrl(url));
  });
}

module.exports = {
  MAX_ACTIVE_AGENT_STAGES,
  toolContents,
  browserToolContents,
  isBrowserToolContents,
  registerToolWindowIpc,
  dispatchBrowserCommand,
  browserConversationOwner,
  assertToolTab,
  adoptDraftTools,
  forgetToolWindowOwners,
  inspectActiveToolActivity,
  clearTerminalTabsOnQuit,
  confirmQuitIfToolsActive,
};
