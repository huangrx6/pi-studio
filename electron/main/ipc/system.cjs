const { getWindow } = require('../core/state.cjs');
/**
 * IPC：应用级状态。
 * 主题切换、启动时一次性拉取（工作区列表 + 当前模型）。
 */

const { app, clipboard, ipcMain, shell } = require('electron');
const { studioDataDirectory } = require('../core/studio-paths.cjs');
const { databasePath, getStudioDatabase } = require('../core/studio-db.cjs');
const { externalWorktreeStorageRoots } = require('../domains/subagents/index.cjs');
const { createDeviceStorageService, updateCacheDirectory } = require('../domains/storage/device-storage.cjs');
const { getAppLogger } = require('../domains/logs/app-logger.cjs');
const { listWorkspaces, refreshRuntimeState } = require('../runtime/conversations.cjs');
const { DEFAULT_CWD, modelInfo } = require('../domains/models/models.cjs');
const { applyAppearance, isTrustedStudioWebContents, windowState } = require('../services/window/index.cjs');
const { chooseBackgroundMedia, removeBackgroundMedia } = require('../domains/appearance/background.cjs');

async function deviceStorageSources() {
  const sources = {
    studio: studioDataDirectory(), database: databasePath(), client: app.getPath('userData'),
    session: app.getPath('sessionData'), home: app.getPath('home'), appData: app.getPath('appData'),
    projects: [], worktrees: [],
  };
  try {
    const db = getStudioDatabase();
    sources.projects = db.listWorkspaces().map(workspace => workspace.cwd);
    sources.worktrees = externalWorktreeStorageRoots(db);
  } catch { sources.locationsIncomplete = true; }
  if (app.isPackaged && !process.env.PI_STUDIO_USER_DATA) {
    try {
      sources.updates = await updateCacheDirectory(process.resourcesPath);
    } catch { sources.locationsIncomplete = true; }
  }
  return sources;
}

function registerSystemIpc(waitForStartup) {
  for (const method of ['get', 'set']) {
    ipcMain.handle('pi:layout-' + method, async (event, owner, surface, value) => {
      const main = getWindow();
      if (!main || event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame
        || !['center', 'navigation', 'inspector'].includes(surface) || typeof owner !== 'string'
        || (surface === 'inspector' && !owner.startsWith('conversation:'))) throw new Error('无效的布局请求');
      await waitForStartup();
      const db = getStudioDatabase();
      return method === 'get' ? db.getSessionLayout(owner, surface) : db.setSessionLayout(owner, surface, value);
    });
  }

  const storage = createDeviceStorageService({
    shell,
    clipboard,
    getSources: deviceStorageSources,
    getDatabaseStats: () => getStudioDatabase().databaseStorageStats(),
    compactDatabase: () => getStudioDatabase().compactDatabase(),
    getProtectedLogFiles: () => getAppLogger().protectedActiveFiles(),
  });
  ipcMain.handle('pi:device-storage', async () => {
    try { return await storage.snapshot(); }
    catch { throw new Error('无法读取存储用量，请刷新重试。'); }
  });
  ipcMain.handle('pi:device-storage-location', (_event, id, action) => storage.useLocation(id, action));
  ipcMain.handle('pi:device-storage-cleanup', async () => {
    try { return await storage.cleanup(); }
    catch { throw new Error('存储整理未能完成，请稍后重试。'); }
  });
  ipcMain.handle('pi:startup-ready', () => waitForStartup());
  // 渲染进程切换外观（设置页），持久化并同步原生窗口、应用图标与菜单栏。
  ipcMain.handle(
    'pi:set-appearance',
    (_event, theme, palette, radiusStyle, visualStyle) => applyAppearance(theme, palette, radiusStyle, visualStyle),
  );
  ipcMain.handle('pi:set-window-zoom', (event, factor) => {
    const main = getWindow();
    if (!main || main.isDestroyed() || event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) {
      return { zoomFactor: 1 };
    }
    const numeric = Number(factor);
    const clamped = Number.isFinite(numeric) ? Math.min(1.5, Math.max(0.75, Math.round(numeric * 100) / 100)) : 1;
    main.webContents.setZoomFactor(clamped);
    return { zoomFactor: clamped };
  });
  ipcMain.handle('pi:window-state', () => windowState());
  ipcMain.handle('pi:clipboard-read-text', (event) => {
    if (!isTrustedStudioWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('当前窗口无权读取系统剪贴板');
    }
    return clipboard.readText();
  });
  ipcMain.handle('pi:clipboard-write-text', (event, text) => {
    if (!isTrustedStudioWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('当前窗口无权写入系统剪贴板');
    }
    if (typeof text !== 'string' || text.length > 4 * 1024 * 1024) {
      throw new Error('剪贴板内容无效或超出长度限制');
    }
    clipboard.writeText(text);
    return true;
  });
  ipcMain.handle('pi:background-media-choose', (_event, payload) => chooseBackgroundMedia(payload));
  ipcMain.handle('pi:background-media-remove', (_event, url) => removeBackgroundMedia(url));

  ipcMain.handle('pi:save-expanded-projects', (event, value) => {
    const main = getWindow();
    if (!main || event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) throw new Error('无效的布局请求');
    if (!Array.isArray(value) || value.length > 20000 || value.some(key => typeof key !== 'string' || key.length > 8192)) throw new Error('项目展开状态无效');
    getStudioDatabase().setSetting('studio.sidebar.expanded', [...new Set(value)]);
  });
  ipcMain.handle('pi:state', async (_event, cwd) => {
    await waitForStartup();
    await refreshRuntimeState();
    return {
      expandedProjects: getStudioDatabase().getSetting('studio.sidebar.expanded', []),
      workspaces: await listWorkspaces(),
      model: await modelInfo(cwd || DEFAULT_CWD),
      cwd: DEFAULT_CWD,
    };
  });
}

module.exports = { registerSystemIpc };
