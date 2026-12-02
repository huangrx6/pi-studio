/**
 * 桌面通知领域 IPC 注册。
 */

const { ipcMain } = require('electron');
const {
  getNotificationsSnapshot,
  saveNotificationPreferences,
  openSystemNotificationSettings,
  sendTestNotification,
  previewNotificationSound,
  notifyTerminalBell,
  reportBrowserTabsState,
  checkDiskSpaceNow,
  setActiveNotificationContext,
  clearNotificationHistory,
  markAllNotificationsRead,
  navigateNotificationRoute,
} = require('./index.cjs');

let registered = false;

function registerNotificationsIpc() {
  if (registered) return;
  registered = true;

  ipcMain.handle('pi:notifications-snapshot', async () => {
    await checkDiskSpaceNow();
    return getNotificationsSnapshot();
  });

  ipcMain.handle('pi:notifications-set-settings', (_event, patch) => {
    const preferences = saveNotificationPreferences(patch);
    return {
      preferences,
      status: getNotificationsSnapshot().status,
    };
  });

  ipcMain.handle('pi:notifications-test', (_event, kind) => {
    const result = sendTestNotification(kind === 'input' ? 'input' : 'completed');
    return {
      ...result,
      status: getNotificationsSnapshot().status,
    };
  });

  ipcMain.handle('pi:notifications-preview-sound', (_event, soundId) => ({
    played: previewNotificationSound(typeof soundId === 'string' ? soundId : 'Glass'),
  }));

  ipcMain.handle('pi:notifications-open-system-settings', async () => ({
    opened: await openSystemNotificationSettings(),
  }));

  ipcMain.handle('pi:notifications-clear-history', () => {
    clearNotificationHistory();
    return { ok: true };
  });

  ipcMain.handle('pi:notifications-mark-all-read', () => {
    markAllNotificationsRead();
    return { ok: true };
  });

  ipcMain.handle('pi:notifications-navigate', (_event, route, itemId) => {
    navigateNotificationRoute(route, itemId);
    return { ok: true };
  });

  ipcMain.on('pi:notifications-active-context', (_event, ctx) => {
    setActiveNotificationContext(ctx);
  });

  ipcMain.on('pi:notifications-terminal-bell', (_event, payload) => {
    notifyTerminalBell(payload);
  });

  ipcMain.on('pi:notifications-browser-tabs-state', (_event, payload) => {
    reportBrowserTabsState(payload);
  });
}

module.exports = { registerNotificationsIpc };
