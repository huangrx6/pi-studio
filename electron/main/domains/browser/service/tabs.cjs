/**
 * Registry of guest tabs that belong to the in-app browser partition.
 *
 * Renderer owns the <webview> elements and reports webContents IDs after
 * dom-ready. Agent tools and IPC then operate on those guests from main.
 */
const { AsyncLocalStorage } = require('node:async_hooks');
const { webContents } = require('electron');
const { clearLocalHtmlRoot, isManagedBrowserSession } = require('./session.cjs');
const { attachWebContentsTelemetry } = require('./telemetry.cjs');
const { clearTabOutline } = require('./snapshot.cjs');
const { releaseBrowserTabControl } = require('./queue.cjs');

/** @type {Map<string, object>} */
const tabs = new Map();
const browserOwner = new AsyncLocalStorage();
const agentActiveByOwner = new Map();
const renderingLeases = new WeakMap();

function withBrowserOwner(owner, action) {
  const scope = { owner, guests: new Set(), finished: false };
  return browserOwner.run(scope, async () => {
    try {
      return await action();
    } finally {
      scope.finished = true;
      for (const guest of scope.guests) {
        const lease = renderingLeases.get(guest);
        if (--lease.users > 0) continue;
        renderingLeases.delete(guest);
        if (!guest.isDestroyed()) guest.backgroundThrottling = lease.previous;
      }
    }
  });
}

function currentBrowserOwner() { return browserOwner.getStore()?.owner; }

function keepGuestRendering(contents) {
  const scope = browserOwner.getStore();
  if (!scope || scope.finished || scope.guests.has(contents) || typeof contents.backgroundThrottling !== 'boolean') return;
  let lease = renderingLeases.get(contents);
  if (!lease) {
    lease = { users: 0, previous: contents.backgroundThrottling };
    contents.backgroundThrottling = false;
    renderingLeases.set(contents, lease);
  }
  lease.users++;
  scope.guests.add(contents);
}

function ownerMatches(tab) {
  const owner = currentBrowserOwner();
  return tab && (!owner || tab.ownerKey === owner.key);
}
/** @type {Map<number, string>} */
const byWebContentsId = new Map();
/** @type {Set<number>} */
const agentWebContentsIds = new Set();
/** @type {Set<(payload: object) => void>} */
const listeners = new Set();
let activeId = '';
let sequence = 0;

function isAgentStageHost(contents) {
  try {
    const hostUrl = contents?.hostWebContents?.getURL?.() || '';
    return hostUrl.includes('mode=browser-stage');
  } catch {
    return false;
  }
}

function isAgentBrowserWebContents(contentsOrId) {
  if (contentsOrId == null) return false;
  if (typeof contentsOrId === 'number') return agentWebContentsIds.has(contentsOrId);
  const id = Number(contentsOrId.id);
  if (Number.isSafeInteger(id) && agentWebContentsIds.has(id)) return true;
  if (isAgentStageHost(contentsOrId)) {
    if (Number.isSafeInteger(id) && id > 0) agentWebContentsIds.add(id);
    return true;
  }
  return false;
}

function nextGuestId() {
  sequence += 1;
  return `guest_${Date.now().toString(36)}_${sequence}`;
}

function projectTab(entry, selectedId = currentBrowserOwner() ? activeBrowserTab()?.id : activeId) {
  return {
    id: entry.id,
    url: entry.url || 'about:blank',
    title: entry.title || '',
    active: entry.id === selectedId,
    loading: Boolean(entry.loading),
    webContentsId: entry.webContentsId || null,
    isAgentTab: Boolean(entry.isAgentTab),
    muted: Boolean(entry.muted),
  };
}

function emit(type, entry) {
  const payload = { type, tab: entry ? projectTab(entry) : null, tabs: listBrowserTabs() };
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch {
      // Ignore bad subscribers.
    }
  }
}

function listBrowserTabs() {
  const selectedId = currentBrowserOwner() ? activeBrowserTab()?.id : activeId;
  return [...tabs.values()]
    .filter(ownerMatches)
    .sort((left, right) => left.createdAt - right.createdAt)
    .map(tab => projectTab(tab, selectedId));
}

function getBrowserTab(id) {
  const tab = tabs.get(String(id || ''));
  return ownerMatches(tab) ? tab : null;
}

function activeBrowserTab() {
  return getBrowserTab(agentActiveByOwner.get(currentBrowserOwner()?.key)) || getBrowserTab(activeId) || [...tabs.values()].filter(ownerMatches)
    .sort((left, right) => right.lastActivated - left.lastActivated)[0] || null;
}

function resolveBrowserTab(id) {
  if (id) {
    const tab = getBrowserTab(id);
    if (!tab) throw new Error(`找不到浏览器标签：${id}`);
    return tab;
  }
  const active = activeBrowserTab();
  if (!active) throw new Error('当前没有打开的浏览器标签');
  return active;
}

function getTabWebContents(entry) {
  if (!entry?.webContentsId) return null;
  try {
    const contents = webContents.fromId(entry.webContentsId);
    if (!contents || contents.isDestroyed()) return null;
    keepGuestRendering(contents);
    return contents;
  } catch {
    return null;
  }
}

function registerBrowserTab(input = {}) {
  const webContentsId = Number(input.webContentsId);
  if (!Number.isSafeInteger(webContentsId) || webContentsId <= 0) {
    throw new Error('浏览器标签需要有效的 webContentsId');
  }
  const existingByContents = byWebContentsId.get(webContentsId);
  const id = String(input.id || existingByContents || nextGuestId());
  const previous = tabs.get(id);
  if (previous && previous.webContentsId && previous.webContentsId !== webContentsId) {
    byWebContentsId.delete(previous.webContentsId);
    agentWebContentsIds.delete(previous.webContentsId);
  }
  if (existingByContents && existingByContents !== id) {
    const stale = tabs.get(existingByContents);
    if (stale) {
      tabs.delete(existingByContents);
      if (agentActiveByOwner.get(stale.ownerKey) === existingByContents) {
        agentActiveByOwner.delete(stale.ownerKey);
      }
      clearTabOutline(existingByContents);
      releaseBrowserTabControl(existingByContents);
      if (activeId === existingByContents) activeId = '';
      byWebContentsId.delete(webContentsId);
    }
  }
  let liveContents = null;
  try {
    liveContents = webContents?.fromId?.(webContentsId) || null;
  } catch {
    liveContents = null;
  }
  const isAgentTab = Boolean(
    input.isAgentTab !== undefined
      ? input.isAgentTab
      : (previous?.isAgentTab || agentWebContentsIds.has(webContentsId) || isAgentStageHost(liveContents)),
  );
  const muted = input.muted !== undefined
    ? Boolean(input.muted)
    : (previous?.muted !== undefined ? Boolean(previous.muted) : isAgentTab);
  const entry = {
    id,
    ownerKey: input.ownerKey,
    isAgentTab,
    muted,
    lastActivated: previous?.lastActivated || 0,
    webContentsId,
    url: typeof input.url === 'string' && input.url ? input.url : previous?.url || 'about:blank',
    title: typeof input.title === 'string' ? input.title : previous?.title || '',
    loading: Boolean(input.loading),
    windowId: Number.isSafeInteger(Number(input.windowId)) ? Number(input.windowId) : previous?.windowId || 0,
    createdAt: previous?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
  tabs.set(id, entry);
  byWebContentsId.set(webContentsId, id);
  if (isAgentTab) {
    agentWebContentsIds.add(webContentsId);
    try {
      if (liveContents && !liveContents.isDestroyed?.()) liveContents.setAudioMuted?.(muted);
    } catch { /* ignore */ }
  }
  if (liveContents && !liveContents.isDestroyed?.()) {
    applyBrowserAppearanceToWebContents(liveContents, id);
  }
  if (!activeId || input.active === true) activeId = id;
  emit('tab', entry);
  return projectTab(entry);
}

function applyBrowserAppearanceToWebContents(contents, tabId, appearance) {
  if (!contents || contents.isDestroyed?.()) return;
  let mode = appearance;
  if (!mode) {
    try {
      mode = require('./settings.cjs').getBrowserPreferences().browserAppearance || 'system';
    } catch {
      mode = 'system';
    }
  }
  const desired = mode === 'light' || mode === 'dark' ? mode : '';
  try {
    const { getTabMediaEmulation, setTabMediaEmulation } = require('./cdp.cjs');
    const current = getTabMediaEmulation(tabId);
    if (!desired && !current.colorScheme) return;
    if (desired && current.colorScheme === desired) return;
    void setTabMediaEmulation(contents, tabId, { colorScheme: desired }).catch(() => {});
  } catch {
    // Ignore outside Electron or before CDP is ready.
  }
}

function syncBrowserAppearanceToAllTabs(appearance) {
  for (const entry of tabs.values()) {
    const contents = getTabWebContents(entry);
    if (contents) applyBrowserAppearanceToWebContents(contents, entry.id, appearance);
  }
}

function updateBrowserTab(id, patch = {}) {
  const entry = getBrowserTab(id);
  if (!entry) return null;
  if (typeof patch.url === 'string' && patch.url) entry.url = patch.url;
  if (typeof patch.title === 'string') entry.title = patch.title;
  if (patch.loading !== undefined) entry.loading = Boolean(patch.loading);
  if (patch.active === true) { activeId = entry.id; entry.lastActivated = Date.now(); }
  entry.updatedAt = Date.now();
  emit('tab', entry);
  return projectTab(entry);
}

function adoptBrowserTabs(oldKey, newKey) {
  for (const tab of tabs.values()) {
    if (tab.ownerKey === oldKey) tab.ownerKey = newKey;
  }
  if (agentActiveByOwner.has(oldKey)) {
    agentActiveByOwner.set(newKey, agentActiveByOwner.get(oldKey));
    agentActiveByOwner.delete(oldKey);
  }
}

function unregisterBrowserTab(id) {
  const entry = getBrowserTab(id);
  if (!entry) return false;
  tabs.delete(entry.id);
  if (agentActiveByOwner.get(entry.ownerKey) === entry.id) agentActiveByOwner.delete(entry.ownerKey);
  clearTabOutline(entry.id);
  releaseBrowserTabControl(entry.id);
  if (entry.webContentsId) {
    byWebContentsId.delete(entry.webContentsId);
    agentWebContentsIds.delete(entry.webContentsId);
  }
  if (activeId === entry.id) {
    activeId = tabs.keys().next().value || '';
  }
  emit('closed', entry);
  return true;
}

function unregisterByWebContentsId(webContentsId) {
  const id = byWebContentsId.get(Number(webContentsId));
  if (!id) return false;
  return unregisterBrowserTab(id);
}

function setActiveBrowserTab(id) {
  const entry = resolveBrowserTab(id);
  const owner = currentBrowserOwner();
  if (owner) {
    agentActiveByOwner.set(owner.key, entry.id);
    return projectTab(entry);
  }
  activeId = entry.id;
  entry.lastActivated = Date.now();
  emit('tab', entry);
  return projectTab(entry);
}

async function navigateBrowserTab(id, url) {
  const entry = resolveBrowserTab(id);
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target) && target !== 'about:blank' && !/^file:\/\//i.test(target)) {
    throw new Error('只支持 http(s)、本地 HTML 或 about:blank');
  }
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  entry.loading = true;
  entry.url = target;
  emit('tab', entry);
  try {
    await contents.loadURL(target);
    try {
      entry.url = contents.getURL() || target;
      entry.title = contents.getTitle() || entry.title;
    } catch {
      // Navigation may have replaced the guest.
    }
  } finally {
    entry.loading = false;
    entry.updatedAt = Date.now();
    emit('tab', entry);
  }
  return projectTab(entry);
}


async function controlBrowserTab(id, action) {
  const entry = resolveBrowserTab(id);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  const kind = String(action || '').toLowerCase();
  entry.loading = true;
  emit('tab', entry);
  try {
    if (kind === 'back') {
      if (!contents.canGoBack()) throw new Error('无法后退');
      contents.goBack();
    } else if (kind === 'forward') {
      if (!contents.canGoForward()) throw new Error('无法前进');
      contents.goForward();
    } else if (kind === 'reload') {
      contents.reload();
    } else {
      throw new Error(`不支持的导航动作：${action}`);
    }
  } catch (error) {
    entry.loading = false;
    emit('tab', entry);
    throw error;
  }
  // Give navigation a beat so URL/title settle for the tool result.
  await new Promise((resolve) => setTimeout(resolve, 250));
  try {
    entry.url = contents.getURL() || entry.url;
    entry.title = contents.getTitle() || entry.title;
  } catch {
    // Guest may already be gone.
  }
  entry.loading = false;
  entry.updatedAt = Date.now();
  emit('tab', entry);
  return projectTab(entry);
}

function subscribeBrowserTabs(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setBrowserTabMuted(id, muted) {
  const entry = getBrowserTab(id);
  if (!entry) return null;
  entry.muted = Boolean(muted);
  entry.updatedAt = Date.now();
  const contents = getTabWebContents(entry);
  if (contents) {
    try { contents.setAudioMuted?.(entry.muted); } catch { /* ignore */ }
  }
  emit('tab', entry);
  return projectTab(entry);
}

function installBrowserTabWatchers(app) {
  app.on('web-contents-created', (_event, contents) => {
    if (contents.getType() !== 'webview' || !isManagedBrowserSession(contents.session)) return;
    const id = contents.id;
    // Mute and tag AI browser-stage guests at creation time (before first navigation/audio/permission request).
    if (isAgentStageHost(contents)) {
      agentWebContentsIds.add(id);
      try { contents.setAudioMuted?.(true); } catch { /* ignore */ }
    }
    attachWebContentsTelemetry(contents);
    contents.on('destroyed', () => {
      agentWebContentsIds.delete(id);
      clearLocalHtmlRoot(id);
      unregisterByWebContentsId(id);
    });
  });
}

module.exports = {
  currentBrowserOwner,
  withBrowserOwner,
  activeBrowserTab,
  adoptBrowserTabs,
  controlBrowserTab,
  getBrowserTab,
  getTabWebContents,
  installBrowserTabWatchers,
  isAgentBrowserWebContents,
  listBrowserTabs,
  navigateBrowserTab,
  nextGuestId,
  projectTab,
  registerBrowserTab,
  resolveBrowserTab,
  setActiveBrowserTab,
  setBrowserTabMuted,
  subscribeBrowserTabs,
  syncBrowserAppearanceToAllTabs,
  unregisterBrowserTab,
  unregisterByWebContentsId,
  updateBrowserTab,
};
