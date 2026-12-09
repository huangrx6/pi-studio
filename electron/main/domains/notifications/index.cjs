/**
 * 桌面通知领域统一入口：
 *  - 组装调度器、音效播放、系统权限跳转、健康巡检
 *  - 订阅会话事件、团队指挥台事件、主窗口聚焦事件
 *  - 对外暴露极简接口供 menu-bar、plans、ipc 等领域调用
 */

const os = require('node:os');
const { app, BrowserWindow, Notification, shell } = require('electron');
const { getWindow } = require('../../core/state.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const { showMainWindow } = require('../../services/window/index.cjs');
const { subscribeMenuBarEvent } = require('../../services/menu-bar/events.cjs');
const { getTeamAttentionSnapshot, onTeamStateChanged } = require('../team/index.cjs');
const { listHosts } = require('../remote-hosts/index.cjs');
const {
  getNotificationPreferences,
  saveNotificationPreferences,
  subscribeNotificationPreferences,
} = require('./settings.cjs');
const { listNotificationSounds, playNotificationSound } = require('./sound.cjs');
const { createNotificationDispatcher } = require('./dispatcher.cjs');
const { createNotificationHealthMonitor } = require('./health-monitor.cjs');

const NOTIFICATION_HISTORY_KEY = 'studio.notifications.history';
const NOTIFICATION_GC_GUARD_MS = 60_000;

let initialized = false;
let unsubscribeMenuBar;
let unsubscribeTeam;
let unsubscribePrefs;
let trackedWindow;
let lastTeamNeedsDecision = 0;
let lastTeamInReview = 0;
const runningSessions = new Map();
const activeNotifications = new Set();

function loadPersistedHistory() {
  try {
    const stored = getStudioDatabase().getSetting(NOTIFICATION_HISTORY_KEY, []);
    if (!Array.isArray(stored)) return [];
    return stored.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.title === 'string').slice(0, 30);
  } catch {
    return [];
  }
}

function savePersistedHistory(items) {
  try {
    getStudioDatabase().setSetting(NOTIFICATION_HISTORY_KEY, Array.isArray(items) ? items.slice(0, 30) : []);
  } catch {
    // History persistence is best effort.
  }
}

function isConversationArchived(id) {
  if (typeof id !== 'string' || !id) return false;
  try {
    const db = getStudioDatabase();
    if (typeof db.getConversation === 'function') {
      const conv = db.getConversation(id);
      return Boolean(conv?.archived);
    }
  } catch {
    // Ignore DB lookup errors.
  }
  return false;
}

function broadcastToMain(channel, payload) {
  const win = getWindow();
  if (!win || win.isDestroyed() || win.webContents.isLoading()) return;
  try {
    win.webContents.send(channel, payload);
  } catch {
    // Ignore closed window race.
  }
}

function sendRouteToMain(route) {
  const win = showMainWindow();
  if (!win || win.isDestroyed()) return;
  const send = () => {
    if (!win.isDestroyed()) {
      win.webContents.send('pi:notification-navigate', route);
    }
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

function isMainWindowFocused() {
  try {
    // 任意 Pi Studio 窗口（主窗口或浮动工作区窗口）处于前台聚焦状态
    const focused = BrowserWindow.getFocusedWindow?.();
    if (focused && !focused.isDestroyed()) return true;
  } catch {
    // Fallback to main window check.
  }
  const win = getWindow();
  if (!win || win.isDestroyed()) return false;
  try {
    return Boolean(win.isVisible() && win.isFocused());
  } catch {
    return false;
  }
}

function formatDeliveryError(rawError) {
  const text = typeof rawError === 'string' ? rawError.trim() : '';
  if (process.platform === 'darwin' && /UNErrorDomain.*1\b|NotificationsNotAllowed/i.test(text)) {
    const targetApp = app.isPackaged ? 'Pi Studio' : 'Electron';
    return app.isPackaged
      ? `macOS 未授予「${targetApp}」通知权限（UNErrorDomain 1）。请点击右侧「打开系统设置」，在通知列表中开启「${targetApp}」的允许通知。`
      : `macOS 未授予开发宿主进程「${targetApp}」通知权限（UNErrorDomain 1）。开发模式下请在「系统设置 → 通知」中搜索并开启「${targetApp}」的允许通知（正式打包版显示为 Pi Studio）。`;
  }
  return text || '系统未允许送达通知，请在系统设置中开启通知权限。';
}

function deliverElectronNotification({ title, body, silent, urgent, onClick, onShow, onFailed }) {
  if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) {
    return { shown: false };
  }
  const options = {
    title,
    body,
    silent: Boolean(silent),
  };
  if (process.platform === 'linux' && urgent) {
    options.urgency = 'critical';
  }
  const notification = new Notification(options);
  activeNotifications.add(notification);
  const release = () => {
    clearTimeout(guardTimer);
    activeNotifications.delete(notification);
  };
  const guardTimer = setTimeout(release, NOTIFICATION_GC_GUARD_MS);
  guardTimer.unref?.();

  notification.on('click', () => {
    release();
    if (typeof onClick === 'function') onClick();
  });
  notification.on('close', release);
  if (typeof onShow === 'function') notification.on('show', onShow);
  notification.on('failed', (_event, error) => {
    release();
    if (typeof onFailed === 'function') {
      onFailed(formatDeliveryError(error));
    }
  });
  notification.show();
  return { shown: true };
}

function updateAppBadge(count) {
  try {
    if (process.platform === 'darwin' && app.dock && typeof app.dock.setBadge === 'function') {
      app.dock.setBadge(count > 0 ? String(count > 99 ? '99+' : count) : '');
    } else if (typeof app.setBadgeCount === 'function') {
      app.setBadgeCount(count);
    }
  } catch {
    // Badge API optional across platforms.
  }
}

function triggerAttentionBounce(level) {
  try {
    if (process.platform === 'darwin' && app.dock && typeof app.dock.bounce === 'function') {
      app.dock.bounce(level === 'critical' ? 'critical' : 'informational');
      return;
    }
    const win = getWindow();
    if (win && !win.isDestroyed() && typeof win.flashFrame === 'function') {
      win.flashFrame(true);
    }
  } catch {
    // Ignore platform bounce failures.
  }
}

const dispatcher = createNotificationDispatcher({
  getPreferences: () => getNotificationPreferences(),
  isSupported: () => Boolean(Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()),
  isWindowFocused: isMainWindowFocused,
  deliverNative: deliverElectronNotification,
  playSound: (soundId, options) => playNotificationSound(soundId, {
    ...options,
    beep: () => shell.beep(),
  }),
  onBadgeChange: updateAppBadge,
  onBounce: triggerAttentionBounce,
  onNavigate: sendRouteToMain,
  initialHistory: loadPersistedHistory(),
  onHistoryChange: (items) => {
    savePersistedHistory(items);
    broadcastToMain('pi:notifications-history-changed', items);
  },
  onStatusChange: (status) => {
    broadcastToMain('pi:notifications-status-changed', status);
  },
});

const healthMonitor = createNotificationHealthMonitor({
  getTargetPath: () => studioDataDirectory(),
  getPreferences: () => getNotificationPreferences(),
  dispatch: (event) => dispatcher.dispatch(event),
});

function listNotificationSources() {
  const localName = os.hostname() || '本机';
  const sources = [
    {
      id: 'local',
      label: `本机（${localName}）`,
      kind: 'local',
      detail: process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux',
    },
  ];
  try {
    const hosts = typeof listHosts === 'function' ? listHosts() : [];
    for (const host of hosts) {
      if (!host?.id) continue;
      sources.push({
        id: `host:${host.id}`,
        label: host.name || host.host || host.id,
        kind: 'remote-host',
        detail: [host.username, host.host].filter(Boolean).join('@') || 'SSH 远程主机',
      });
    }
  } catch {
    // Remote host store unavailable during minimal startup.
  }
  return sources;
}

function getNotificationsSnapshot() {
  return {
    preferences: getNotificationPreferences(),
    status: dispatcher.getStatus(),
    sounds: listNotificationSounds(),
    sources: listNotificationSources(),
    history: dispatcher.getHistory(),
    health: healthMonitor.getHealthSummary(),
    platform: process.platform,
  };
}

async function openSystemNotificationSettings() {
  if (process.platform === 'darwin') {
    try {
      await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension');
      return true;
    } catch {
      try {
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.notifications');
        return true;
      } catch {
        return false;
      }
    }
  }
  if (process.platform === 'win32') {
    try {
      await shell.openExternal('ms-settings:notifications');
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function sendTestNotification(kind = 'completed') {
  const prefs = getNotificationPreferences();
  const isUrgent = kind === 'input';
  const soundId = isUrgent && prefs.urgentSound && prefs.urgentSound !== 'same'
    ? prefs.urgentSound
    : prefs.sound;
  return dispatcher.dispatch({
    category: 'test',
    urgent: isUrgent,
    soundOverride: soundId,
    title: isUrgent ? 'Pi Studio · 等待你的确认（测试）' : 'Pi Studio · 任务已完成（测试）',
    body: isUrgent
      ? '这是一条模拟审批 / 输入请求的测试通知，点击可唤起 Pi Studio。'
      : '桌面通知与提示音工作正常，后台任务完成时会通过这里提醒你。',
    route: { kind: 'settings', tab: 'notifications' },
  });
}

function previewNotificationSound(soundId) {
  return playNotificationSound(soundId, {
    force: true,
    beep: () => shell.beep(),
  });
}

function notifyPlanEvent({ kind, planId, planName, title, body, urgent = false } = {}) {
  return dispatcher.dispatch({
    category: 'plan',
    urgent: Boolean(urgent || kind === 'plan_needs_confirmation'),
    dedupeKey: `plan:${planId || planName || title || 'default'}:${kind || 'event'}`,
    title: title || (planName ? `计划「${planName}」已更新` : 'Pi Studio 计划提醒'),
    body: body || '',
    route: { kind: 'plans', planId: planId || '' },
  });
}

function notifyTerminalBell(payload = {}) {
  return dispatcher.dispatch({
    category: 'terminal-bell',
    terminalId: typeof payload.terminalId === 'string' ? payload.terminalId : '',
    terminalFocused: Boolean(payload.focused),
    cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
    sourceId: typeof payload.hostId === 'string' && payload.hostId ? `host:${payload.hostId}` : 'local',
    sourceLabel: typeof payload.hostName === 'string' && payload.hostName ? payload.hostName : '本机',
    title: payload.title ? `终端响铃 · ${payload.title}` : '后台终端触发响铃',
    body: payload.cwd ? `工作目录：${payload.cwd}` : '点击返回查看终端输出。',
    route: {
      kind: 'terminal',
      terminalId: typeof payload.terminalId === 'string' ? payload.terminalId : '',
    },
  });
}

function attachMainWindowFocusListener() {
  const win = getWindow();
  if (!win || win.isDestroyed() || win === trackedWindow) return;
  trackedWindow = win;
  win.on('focus', () => {
    dispatcher.clearUnreadBadge();
    try {
      if (typeof win.flashFrame === 'function') win.flashFrame(false);
    } catch { /* ignore */ }
  });
}

function handleSessionEvent(event) {
  if (!event || typeof event !== 'object') return;
  if (event.type === 'started' && event.id) {
    runningSessions.set(event.id, {
      id: event.id,
      title: event.title || '会话',
      cwd: event.cwd || '',
      hiddenWorkspace: Boolean(event.hiddenWorkspace),
    });
    return;
  }
  if (event.type === 'title' && event.id) {
    const existing = runningSessions.get(event.id);
    if (existing) existing.title = event.title || existing.title;
    return;
  }
  if (event.type === 'attention' && event.id) {
    if (app.isQuitting) return;
    const session = runningSessions.get(event.id);
    const titleText = event.title || session?.title || '智能体会话';
    const isApproval = event.kind !== 'input';
    const hiddenWorkspace = Boolean(event.hiddenWorkspace || session?.hiddenWorkspace || isConversationArchived(event.id));
    dispatcher.dispatch({
      category: 'agent-input',
      urgent: true,
      conversationId: event.id,
      cwd: event.cwd || session?.cwd || '',
      hiddenWorkspace,
      dedupeKey: `agent-input:${event.id}:${event.kind || 'approval'}`,
      title: isApproval ? `等待权限审批 · ${titleText}` : `智能体需要输入 · ${titleText}`,
      body: event.label || (isApproval ? '有工具调用需要你确认后才能继续。' : '智能体提出了问题，等你回复。'),
      route: { kind: 'session', id: event.id, cwd: event.cwd || session?.cwd || '', title: titleText },
    });
    return;
  }
  if (event.type === 'finished' && event.id) {
    const session = runningSessions.get(event.id);
    runningSessions.delete(event.id);
    if (app.isQuitting || event.status === 'cancelled') return;
    const failed = event.status === 'error';
    const titleText = event.title || session?.title || '智能体会话';
    const hiddenWorkspace = Boolean(event.hiddenWorkspace || session?.hiddenWorkspace || isConversationArchived(event.id));
    dispatcher.dispatch({
      category: failed ? 'agent-error' : 'agent-completed',
      urgent: failed,
      conversationId: event.id,
      cwd: event.cwd || session?.cwd || '',
      hiddenWorkspace,
      dedupeKey: `agent-finished:${event.id}`,
      title: failed ? `任务运行出错 · ${titleText}` : `任务已完成 · ${titleText}`,
      body: failed ? '智能体执行遇到错误，点击返回查看详情。' : '后台智能体已完成本轮工作。',
      route: { kind: 'session', id: event.id, cwd: event.cwd || session?.cwd || '', title: titleText },
    });
  }
}

function handleTeamChange() {
  if (app.isQuitting) return;
  try {
    const counts = getTeamAttentionSnapshot()?.counts || {};
    const needsDecision = Number(counts.needsDecision || 0);
    const inReview = Number(counts.inReview || 0);
    if (needsDecision > lastTeamNeedsDecision) {
      dispatcher.dispatch({
        category: 'team',
        urgent: true,
        dedupeKey: 'team:needs-decision',
        title: '团队指挥台有新决策待确认',
        body: `当前共有 ${needsDecision} 项协作任务等待你的决定。`,
        route: { kind: 'team', view: 'inbox' },
      });
    } else if (inReview > lastTeamInReview) {
      dispatcher.dispatch({
        category: 'team',
        dedupeKey: 'team:in-review',
        title: '团队任务已提交，等待验收',
        body: `当前共有 ${inReview} 项任务处于待验收状态。`,
        route: { kind: 'team', view: 'board' },
      });
    }
    lastTeamNeedsDecision = needsDecision;
    lastTeamInReview = inReview;
  } catch {
    // Ignore team snapshot errors.
  }
}

function initializeNotifications() {
  if (initialized) return;
  initialized = true;
  attachMainWindowFocusListener();
  try {
    const counts = getTeamAttentionSnapshot()?.counts || {};
    lastTeamNeedsDecision = Number(counts.needsDecision || 0);
    lastTeamInReview = Number(counts.inReview || 0);
  } catch { /* ignore */ }

  unsubscribeMenuBar = subscribeMenuBarEvent(handleSessionEvent);
  unsubscribeTeam = onTeamStateChanged(handleTeamChange);
  unsubscribePrefs = subscribeNotificationPreferences((next) => {
    if (!next.enabled || !next.dockBadge) dispatcher.clearUnreadBadge();
    broadcastToMain('pi:notifications-changed', next);
  });
  healthMonitor.start();
}

function shutdownNotifications() {
  initialized = false;
  healthMonitor.stop();
  unsubscribeMenuBar?.();
  unsubscribeMenuBar = undefined;
  unsubscribeTeam?.();
  unsubscribeTeam = undefined;
  unsubscribePrefs?.();
  unsubscribePrefs = undefined;
  runningSessions.clear();
  dispatcher.clearUnreadBadge();
}

function notifyBrowserAttention({ tabId = '', title = '', body = '', kind = 'needs_you' } = {}) {
  if (app.isQuitting) return { shown: false, reason: 'quitting' };
  // Invariant 3.6: only send system notification when Studio is NOT in the foreground.
  if (isMainWindowFocused()) return { shown: false, reason: 'focused' };
  const prefs = getNotificationPreferences();
  if (prefs && prefs.enabled === false) return { shown: false, reason: 'disabled' };
  const cleanTabId = String(tabId || '');
  const isError = kind === 'error';
  const finalTitle = String(title || (isError ? 'AI 浏览器任务出错' : 'AI 浏览器需要你处理')).slice(0, 120);
  const finalBody = String(body || (isError ? '任务执行遇到错误，点击查看详情。' : '需要你完成登录、验证或确认，点击切到该页面。')).slice(0, 240);
  // Strictly silent: never ring, never bounce Dock, never flashFrame, never focus until clicked.
  return deliverElectronNotification({
    title: finalTitle,
    body: finalBody,
    silent: true,
    urgent: false,
    onClick: () => {
      sendRouteToMain({ kind: 'browser', tabId: cleanTabId });
    },
  });
}

module.exports = {
  initializeNotifications,
  shutdownNotifications,
  getNotificationPreferences,
  saveNotificationPreferences,
  getNotificationsSnapshot,
  openSystemNotificationSettings,
  sendTestNotification,
  previewNotificationSound,
  notifyBrowserAttention,
  notifyPlanEvent,
  notifyTerminalBell,
  reportBrowserTabsState: (report) => healthMonitor.reportBrowserTabsState(report),
  checkDiskSpaceNow: () => healthMonitor.checkDiskSpace(),
  setActiveNotificationContext: (ctx) => {
    attachMainWindowFocusListener();
    dispatcher.setActiveContext(ctx);
  },
  clearNotificationHistory: () => dispatcher.clearHistory(),
  markNotificationItemRead: (id) => dispatcher.markItemRead(id),
  markAllNotificationsRead: () => dispatcher.markAllRead(),
  navigateNotificationRoute: (route, itemId) => {
    if (typeof itemId === 'string' && itemId) dispatcher.markItemRead(itemId);
    if (route && typeof route === 'object') sendRouteToMain(route);
  },
  dispatcher,
};
