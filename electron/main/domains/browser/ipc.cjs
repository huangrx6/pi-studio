/**
 * IPC surface for the in-app browser shell.
 */
const fs = require('node:fs');
const { assertToolTab, browserToolContents, isBrowserToolContents } = require('../../services/tool-window/index.cjs');
const { getWindow } = require('../../core/state.cjs');
const { dialog, ipcMain, shell, webContents } = require('electron');
const { readBatchTimeline, subscribeBatchTimeline } = require('./service/batch-timeline.cjs');
const { getBrowserTab, getTabWebContents } = require('./service/tabs.cjs');
const {
  autofillBrowserPassword,
  cancelBrowserDownload,
  clearAllBrowserPasswords,
  clearBrowserCookies,
  clearBrowserData,
  clearBrowserDownload,
  clearBrowserDownloads,
  createBrowserProfile,
  defaultChromePickerDirectory,
  downloadsDirectory,
  ensureBrowserPartitionReady,
  getBrowserControlState,
  getBrowserCookieStats,
  importBrowserCookies,
  importBrowserPasswordsCsv,
  installChromeWebStoreExtension,
  listBrowserDownloads,
  listBrowserExtensions,
  listBrowserPasswords,
  listBrowserTabs,
  listExternalChromeTargets,
  attachExternalChromeTarget,
  detachExternalChrome,
  listExternalChromeSessions,
  loadBrowserExtension,
  openBrowserDownload,
  openBrowserDownloadsFolder,
  getBrowserAdvancedSettings,
  readSitePolicies,
  registerBrowserTab,
  removeBrowserExtension,
  removeBrowserPassword,
  removeBrowserProfile,
  removeSitePolicy,
  resolveProfilePartition,
  resolveSiteAction,
  revealBrowserDownload,
  revealBrowserPassword,
  scanLocalChromeExtensions,
  setBrowserControlPaused,
  setBrowserEvaluateEnabled,
  setBrowserExtensionsEnabled,
  setBrowserPreferences,
  setBrowserTabMuted,
  subscribeBrowserControl,
  subscribeBrowserDownloads,
  subscribeBrowserPreferences,
  subscribeBrowserTabs,
  subscribeExternalChromeSessions,
  toggleBrowserExtension,
  unregisterBrowserTab,
  updateBrowserTab,
  upsertBrowserPassword,
  upsertSitePolicy,
} = require('./service/index.cjs');

function assertBrowserHost(event) {
  const win = getWindow();
  if (!win || win.isDestroyed() || event.senderFrame !== event.sender.mainFrame ||
      (event.sender !== win.webContents && !isBrowserToolContents(event.sender))) throw new Error('浏览器请求来源无效');
  return win;
}

function registerBrowserIpc() {
  ipcMain.handle('pi:browser-downloads', (event) => {
    assertBrowserHost(event);
    return {
      downloads: listBrowserDownloads(),
      directory: downloadsDirectory(),
    };
  });

  ipcMain.handle('pi:browser-download-cancel', (event, id) => {
    assertBrowserHost(event);
    return cancelBrowserDownload(id);
  });

  ipcMain.handle('pi:browser-download-clear', (event, id) => {
    assertBrowserHost(event);
    if (id) return clearBrowserDownload(id);
    return clearBrowserDownloads({ onlyFinished: true });
  });

  ipcMain.handle('pi:browser-download-reveal', async (event, id) => {
    assertBrowserHost(event);
    return revealBrowserDownload(id);
  });

  ipcMain.handle('pi:browser-download-open', async (event, id) => {
    assertBrowserHost(event);
    return openBrowserDownload(id);
  });

  ipcMain.handle('pi:browser-downloads-folder', async (event) => {
    assertBrowserHost(event);
    return openBrowserDownloadsFolder();
  });

  ipcMain.handle('pi:browser-pick-download-directory', async (event) => {
    const win = assertBrowserHost(event);
    const result = await dialog.showOpenDialog(win, {
      title: '选择下载保存目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths?.[0]) return { ok: false, cancelled: true };
    const preferences = setBrowserPreferences({ downloadDirectory: result.filePaths[0] });
    return { ok: true, path: preferences.downloadDirectory, preferences: getBrowserAdvancedSettings() };
  });

  ipcMain.handle('pi:browser-clear-data', async (event, payload) => {
    assertBrowserHost(event);
    const partition = payload?.partition || (payload?.profileId ? resolveProfilePartition(payload.profileId) : undefined);
    return clearBrowserData(partition);
  });

  ipcMain.handle('pi:browser-partition-prepare', (event, payload = {}) => {
    assertBrowserHost(event);
    const partition = payload?.partition || resolveProfilePartition(payload?.profileId);
    ensureBrowserPartitionReady(partition);
    return { ok: true, partition };
  });

  ipcMain.handle('pi:browser-profile-create', (event, payload = {}) => {
    assertBrowserHost(event);
    const result = createBrowserProfile(payload?.name);
    ensureBrowserPartitionReady(result.profile.partition);
    return { ok: true, profile: result.profile, preferences: getBrowserAdvancedSettings() };
  });

  ipcMain.handle('pi:browser-profile-remove', async (event, payload = {}) => {
    assertBrowserHost(event);
    const result = removeBrowserProfile(payload?.id);
    if (result.removed?.partition) {
      await clearBrowserData(result.removed.partition).catch(() => {});
    }
    return { ok: true, preferences: getBrowserAdvancedSettings() };
  });

  ipcMain.handle('pi:browser-cookies-stats', async (event, payload = {}) => {
    assertBrowserHost(event);
    const partition = payload?.partition || resolveProfilePartition(payload?.profileId);
    const stats = await getBrowserCookieStats(partition);
    return { ok: true, partition, ...stats };
  });

  ipcMain.handle('pi:browser-cookies-clear', async (event, payload = {}) => {
    assertBrowserHost(event);
    const partition = payload?.partition || resolveProfilePartition(payload?.profileId);
    const result = await clearBrowserCookies(partition);
    return { ...result, partition };
  });

  ipcMain.handle('pi:browser-cookies-import', async (event, payload = {}) => {
    const win = assertBrowserHost(event);
    const partition = payload?.partition || resolveProfilePartition(payload?.profileId);
    let rawText = typeof payload?.text === 'string' ? payload.text : '';
    if (!rawText) {
      const picked = await dialog.showOpenDialog(win, {
        title: '选择要导入的 Cookie 文件（JSON 或 cookies.txt）',
        properties: ['openFile'],
        filters: [
          { name: 'Cookie 文件', extensions: ['json', 'txt'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, cancelled: true };
      rawText = fs.readFileSync(picked.filePaths[0], 'utf8');
    }
    ensureBrowserPartitionReady(partition);
    return importBrowserCookies(rawText, partition);
  });

  ipcMain.handle('pi:browser-tabs', (event) => {
    assertBrowserHost(event);
    return { tabs: listBrowserTabs() };
  });

  ipcMain.handle('pi:browser-tab-register', (event, payload) => {
    const win = assertBrowserHost(event);
    const owner = assertToolTab(event, payload?.id, 'browser');
    const guest = webContents.fromId(Number(payload.webContentsId));
    if (guest?.getType() !== 'webview' || guest.hostWebContents !== event.sender) throw new Error('浏览器页签来源无效');
    const tab = registerBrowserTab({
      ...(payload && typeof payload === 'object' ? payload : {}),
      windowId: win.id,
      ownerKey: owner.key,
      isAgentTab: Boolean(owner.isAgentTab),
    });
    return { ok: true, tab };
  });

  ipcMain.handle('pi:browser-tab-mute', (event, payload) => {
    assertBrowserHost(event);
    const id = payload?.id;
    if (!id) return { ok: false, error: '缺少标签 id' };
    const tab = setBrowserTabMuted(id, Boolean(payload?.muted));
    return { ok: Boolean(tab), tab };
  });

  ipcMain.handle('pi:browser-tab-update', (event, payload) => {
    assertBrowserHost(event);
    const id = payload?.id;
    if (!id) return { ok: false, error: '缺少标签 id' };
    const tab = updateBrowserTab(id, payload || {});
    return { ok: Boolean(tab), tab };
  });

  ipcMain.handle('pi:browser-tab-unregister', (event, id) => {
    assertBrowserHost(event);
    return { ok: unregisterBrowserTab(id) };
  });

  ipcMain.handle('pi:browser-control-state', (event) => {
    assertBrowserHost(event);
    return getBrowserControlState();
  });

  ipcMain.handle('pi:browser-batch-timeline', (event, tabId) => {
    const owner = assertToolTab(event, tabId, 'browser');
    const entry = getBrowserTab(tabId);
    if (entry?.ownerKey !== owner.key) return null;
    const contents = getTabWebContents(entry);
    if (!contents || contents.hostWebContents !== event.sender) return null;
    return { webContentsId: contents.id, batches: readBatchTimeline(contents, tabId) };
  });

  ipcMain.handle('pi:browser-control-pause', (event, payload) => {
    assertBrowserHost(event);
    const paused = payload?.paused !== false;
    return setBrowserControlPaused(paused, payload?.tabId);
  });

  ipcMain.handle('pi:browser-site-policies', (event) => {
    assertBrowserHost(event);
    return { policies: readSitePolicies() };
  });

  ipcMain.handle('pi:browser-site-policy-upsert', (event, payload) => {
    assertBrowserHost(event);
    return { policies: upsertSitePolicy(payload || {}) };
  });

  ipcMain.handle('pi:browser-site-policy-remove', (event, payload) => {
    assertBrowserHost(event);
    return {
      policies: removeSitePolicy(payload?.id || payload?.originPattern, payload?.actionClass),
    };
  });

  ipcMain.handle('pi:browser-site-policy-resolve', (event, payload) => {
    assertBrowserHost(event);
    return resolveSiteAction(payload?.url, payload?.actionClass);
  });

  ipcMain.handle('pi:browser-advanced-settings', (event) => {
    assertBrowserHost(event);
    return getBrowserAdvancedSettings();
  });

  ipcMain.handle('pi:browser-set-evaluate-enabled', (event, payload = {}) => {
    assertBrowserHost(event);
    const enabled = setBrowserEvaluateEnabled(Boolean(payload.enabled));
    return { evaluateEnabled: enabled, ...getBrowserAdvancedSettings() };
  });

  ipcMain.handle('pi:browser-set-preferences', async (event, payload = {}) => {
    assertBrowserHost(event);
    const input = payload && typeof payload === 'object' ? payload : {};
    const preferences = setBrowserPreferences(input);
    if (typeof input.extensionsEnabled === 'boolean') {
      await setBrowserExtensionsEnabled(preferences.extensionsEnabled).catch(() => {});
    }
    return { ok: true, preferences: getBrowserAdvancedSettings(), ...getBrowserAdvancedSettings() };
  });

  ipcMain.handle('pi:browser-passwords', async (event) => {
    assertBrowserHost(event);
    return listBrowserPasswords();
  });
  ipcMain.handle('pi:browser-password-upsert', async (event, payload = {}) => {
    assertBrowserHost(event);
    const res = await upsertBrowserPassword(payload);
    broadcast({ type: 'passwords' });
    return res;
  });
  ipcMain.handle('pi:browser-password-remove', async (event, payload = {}) => {
    assertBrowserHost(event);
    const res = await removeBrowserPassword(payload.id);
    broadcast({ type: 'passwords' });
    return res;
  });
  ipcMain.handle('pi:browser-passwords-clear-all', async (event) => {
    assertBrowserHost(event);
    const res = await clearAllBrowserPasswords();
    broadcast({ type: 'passwords' });
    return res;
  });
  ipcMain.handle('pi:browser-passwords-import-csv', async (event, payload = {}) => {
    const win = assertBrowserHost(event);
    let csvText = typeof payload?.csv === 'string' ? payload.csv : '';
    if (!csvText) {
      const picked = await dialog.showOpenDialog(win, {
        title: '选择密码 CSV 文件（Chrome / Edge / Safari / 1Password）',
        properties: ['openFile'],
        filters: [
          { name: 'CSV 文件', extensions: ['csv'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, cancelled: true };
      csvText = fs.readFileSync(picked.filePaths[0], 'utf8');
    }
    const res = await importBrowserPasswordsCsv(csvText);
    broadcast({ type: 'passwords' });
    return res;
  });
  ipcMain.handle('pi:browser-password-reveal', async (event, payload = {}) => {
    assertBrowserHost(event);
    return revealBrowserPassword(payload.id);
  });
  ipcMain.handle('pi:browser-password-autofill', async (event, payload = {}) => {
    assertBrowserHost(event);
    const owner = assertToolTab(event, payload?.tabId, 'browser');
    const entry = getBrowserTab(payload?.tabId);
    if (!entry || entry.ownerKey !== owner.key) throw new Error('找不到目标浏览器标签');
    const contents = getTabWebContents(entry);
    if (!contents || contents.hostWebContents !== event.sender) throw new Error('浏览器标签来源无效');
    return autofillBrowserPassword(payload?.id, contents);
  });
  ipcMain.handle('pi:browser-extensions', (event) => {
    assertBrowserHost(event);
    return listBrowserExtensions();
  });
  ipcMain.handle('pi:browser-extension-load', async (event, payload = {}) => {
    const win = assertBrowserHost(event);
    let target = typeof payload.path === 'string' ? payload.path : '';
    if (!target) {
      const picked = await dialog.showOpenDialog(win, {
        title: '选择解压后的扩展目录',
        properties: ['openDirectory'],
      });
      if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, cancelled: true };
      target = picked.filePaths[0];
    }
    return loadBrowserExtension(target);
  });
  ipcMain.handle('pi:browser-extension-toggle', async (event, payload = {}) => {
    assertBrowserHost(event);
    return toggleBrowserExtension(payload.id || payload.path, payload.enabled);
  });
  ipcMain.handle('pi:browser-extension-scan-chrome', async (event, payload = {}) => {
    const win = assertBrowserHost(event);
    if (payload?.pickDirectory) {
      const picked = await dialog.showOpenDialog(win, {
        title: '选择 Chrome / Edge 用户数据或 Extensions 扩展目录',
        defaultPath: defaultChromePickerDirectory(),
        properties: ['openDirectory', 'showHiddenFiles'],
      });
      if (picked.canceled || !picked.filePaths?.[0]) {
        return { ok: true, cancelled: true, extensions: [], permissionDenied: [] };
      }
      return scanLocalChromeExtensions({ customDir: picked.filePaths[0] });
    }
    return scanLocalChromeExtensions();
  });
  ipcMain.handle('pi:browser-extension-open-privacy', async (event) => {
    assertBrowserHost(event);
    if (process.platform === 'darwin') {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
      return { ok: true };
    }
    return { ok: false };
  });
  ipcMain.handle('pi:browser-extension-install-store', async (event, payload = {}) => {
    assertBrowserHost(event);
    return installChromeWebStoreExtension(payload.input || payload.id || payload.url);
  });
  ipcMain.handle('pi:browser-extension-remove', (event, payload = {}) => {
    assertBrowserHost(event);
    return removeBrowserExtension(payload.id || payload.path);
  });


  ipcMain.handle('pi:browser-external-targets', async (event) => {
    assertBrowserHost(event);
    return listExternalChromeTargets();
  });

  ipcMain.handle('pi:browser-external-attach', async (event, payload = {}) => {
    assertBrowserHost(event);
    return attachExternalChromeTarget(payload.targetId);
  });

  ipcMain.handle('pi:browser-external-detach', (event, payload = {}) => {
    assertBrowserHost(event);
    return detachExternalChrome(payload.sessionId);
  });

  ipcMain.handle('pi:browser-external-sessions', (event) => {
    assertBrowserHost(event);
    return { sessions: listExternalChromeSessions() };
  });

  function broadcast(payload) {
    const main = getWindow();
    if (main && !main.isDestroyed() && !main.webContents.isDestroyed()) {
      main.webContents.send('pi:browser-event', payload);
    }
    for (const host of browserToolContents()) {
      if (!host.isDestroyed()) host.send('pi:browser-event', payload);
    }
  }
  subscribeBrowserDownloads(broadcast);
  subscribeBrowserTabs(payload => broadcast({ ...payload, type: payload.type || 'tab' }));
  subscribeBatchTimeline((contents, tabId) => {
    const host = contents.hostWebContents;
    if (!host || host.isDestroyed() || !isBrowserToolContents(host) || getBrowserTab(tabId)?.webContentsId !== contents.id) return;
    const [latest] = readBatchTimeline(contents, tabId);
    host.send('pi:browser-event', { type: 'batch-timeline', tabId, webContentsId: contents.id, batchStatus: latest?.status });
  });
  subscribeBrowserControl(broadcast);
  subscribeBrowserPreferences(preferences => broadcast({ type: 'preferences', preferences }));
  subscribeExternalChromeSessions(broadcast);
}

module.exports = { registerBrowserIpc };
