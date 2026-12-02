/**
 * 桌面通知统一调度器（纯逻辑可测试内核 + 原生送达适配）。
 *
 * 负责：
 *  1. 总开关 / 分类开关 / 来源主机过滤 / 隐藏工作区过滤
 *  2. 专注时抑制（支持按会话/终端精细抑制，或按主窗口级抑制）
 *  3. 免打扰时段（含跨午夜时段 + 紧急审批/出错突破选项）
 *  4. 节流去重（避免终端 BEL 或批量事件刷屏）
 *  5. 隐私模式脱敏（会议/投屏不暴露会话标题与命令）
 *  6. 声音调度、Dock 弹跳/角标、点击直达路由与通知历史记录
 */

const { randomUUID } = require('node:crypto');
const { DEFAULT_NOTIFICATION_PREFERENCES } = require('./settings.cjs');

const MAX_HISTORY_ITEMS = 30;

const DEFAULT_COOLDOWN_MS = Object.freeze({
  'agent-completed': 1_200,
  'agent-error': 1_200,
  'agent-input': 1_500,
  'terminal-bell': 3_500,
  plan: 2_000,
  team: 5_000,
  'disk-space': 24 * 60 * 60 * 1000,
  'browser-tabs': 6 * 60 * 60 * 1000,
  test: 0,
});

const PRIVACY_COPY = Object.freeze({
  'agent-completed': { title: 'Pi Studio 任务已完成', body: '一项后台任务已完成，点击返回查看。' },
  'agent-error': { title: 'Pi Studio 任务异常', body: '一项后台任务运行出错，点击返回查看。' },
  'agent-input': { title: 'Pi Studio 等待你的确认', body: '有智能体需要审批或输入，点击返回处理。' },
  'terminal-bell': { title: 'Pi Studio 终端提醒', body: '后台终端触发了响铃，点击切换查看。' },
  plan: { title: 'Pi Studio 计划提醒', body: '定时计划有新的执行状态，点击查看详情。' },
  team: { title: 'Pi Studio 团队协作提醒', body: '指挥台有新的协作事项待处理。' },
  'disk-space': { title: 'Pi Studio 存储空间不足', body: '磁盘可用空间偏低，建议前往存储空间清理。' },
  'browser-tabs': { title: 'Pi Studio 浏览器内存建议', body: '后台打开了较多浏览器标签页，建议开启内存节省。' },
  test: { title: 'Pi Studio 测试通知', body: '通知系统已就绪（当前已开启隐私模式）。' },
});

function parseMinutes(hhmm) {
  if (typeof hhmm !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isWithinQuietHours(nowMs, startStr, endStr) {
  const start = parseMinutes(startStr);
  const end = parseMinutes(endStr);
  if (start === null || end === null || start === end) return false;
  const date = new Date(nowMs);
  const current = date.getHours() * 60 + date.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  // 跨午夜时段（如 23:00 → 08:00）
  return current >= start || current < end;
}

function cleanText(value, fallback, maxLen = 140) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return (text || fallback).slice(0, maxLen);
}

function isUrgentCategory(category) {
  return category === 'agent-input' || category === 'agent-error';
}

function createNotificationDispatcher({
  getPreferences = () => DEFAULT_NOTIFICATION_PREFERENCES,
  isSupported = () => true,
  isWindowFocused = () => false,
  deliverNative = () => ({ shown: true }),
  playSound = () => false,
  onBadgeChange = () => {},
  onBounce = () => {},
  onNavigate = () => {},
  onHistoryChange = () => {},
  onStatusChange = () => {},
  initialHistory = [],
  now = () => Date.now(),
} = {}) {
  let activeContext = {
    conversationId: '',
    cwd: '',
    terminalId: '',
    section: 'conversations',
    toolWindowVisible: false,
    toolWindowMode: '',
  };
  const cooldowns = new Map();
  let history = Array.isArray(initialHistory)
    ? initialHistory.slice(0, MAX_HISTORY_ITEMS).map((item) => ({ ...item }))
    : [];
  let unreadBadgeCount = history.filter((item) => !item.read).length;

  const deliveryStatus = {
    supported: Boolean(isSupported()),
    state: 'unknown', // 'unknown' | 'delivered' | 'failed' | 'unsupported'
    lastAttemptAt: 0,
    lastDeliveredAt: 0,
    lastError: '',
  };

  function setActiveContext(next = {}) {
    if (!next || typeof next !== 'object') return;
    activeContext = {
      conversationId: typeof next.conversationId === 'string' ? next.conversationId : activeContext.conversationId,
      cwd: typeof next.cwd === 'string' ? next.cwd : activeContext.cwd,
      terminalId: typeof next.terminalId === 'string' ? next.terminalId : activeContext.terminalId,
      section: typeof next.section === 'string' ? next.section : activeContext.section,
      toolWindowVisible: typeof next.toolWindowVisible === 'boolean' ? next.toolWindowVisible : activeContext.toolWindowVisible,
      toolWindowMode: typeof next.toolWindowMode === 'string' ? next.toolWindowMode : activeContext.toolWindowMode,
    };
  }

  function getActiveContext() {
    return { ...activeContext };
  }

  function clearUnreadBadge() {
    if (unreadBadgeCount === 0) return;
    unreadBadgeCount = 0;
    onBadgeChange(0);
  }

  function markItemRead(id) {
    if (typeof id !== 'string' || !id) return false;
    let changed = false;
    history = history.map((item) => {
      if (item.id !== id || item.read) return item;
      changed = true;
      return { ...item, read: true };
    });
    if (changed) {
      unreadBadgeCount = Math.max(0, unreadBadgeCount - 1);
      onBadgeChange(unreadBadgeCount);
      onHistoryChange(getHistory());
    }
    return changed;
  }

  function markAllRead() {
    let changed = false;
    history = history.map((item) => {
      if (item.read) return item;
      changed = true;
      return { ...item, read: true };
    });
    clearUnreadBadge();
    if (changed) onHistoryChange(getHistory());
  }

  function clearHistory() {
    const hadItems = history.length > 0;
    history = [];
    clearUnreadBadge();
    if (hadItems) onHistoryChange([]);
  }

  function getHistory() {
    return history.map((item) => ({ ...item }));
  }

  function getStatus() {
    const supported = Boolean(isSupported());
    return {
      ...deliveryStatus,
      supported,
      state: supported ? deliveryStatus.state : 'unsupported',
      unreadCount: unreadBadgeCount,
    };
  }

  function categoryEnabled(prefs, category) {
    if (category === 'test') return true;
    if (!prefs.enabled) return false;
    switch (category) {
      case 'agent-completed':
        return prefs.agentCompleted && prefs.agentCompletedMode !== 'errors-only';
      case 'agent-error':
        return prefs.agentCompleted;
      case 'agent-input':
        return prefs.agentNeedsInput;
      case 'terminal-bell':
        return prefs.terminalBell;
      case 'plan':
        return prefs.scheduledPlans;
      case 'team':
        return prefs.teamUpdates;
      case 'disk-space':
        return prefs.lowDiskSpace;
      case 'browser-tabs':
        return prefs.hiddenBrowserTabs;
      default:
        return true;
    }
  }

  function isFocusedTarget(prefs, event) {
    if (!prefs.suppressWhenFocused) return false;
    if (event.category === 'test' || event.category === 'disk-space' || event.category === 'browser-tabs') {
      return false;
    }
    // 浮动工作区终端属于独立子窗口：用户正在终端内输入时直接抑制，不依赖主窗口是否聚焦
    if (event.category === 'terminal-bell' && event.terminalFocused === true) {
      return true;
    }
    const windowFocused = Boolean(isWindowFocused());
    if (!windowFocused) return false;
    if (prefs.focusSuppressionMode === 'window') {
      return true;
    }
    // active-item 精细抑制：只有用户正在盯着同一个会话/终端/团队面板时才跳过
    if (event.category === 'terminal-bell') {
      return Boolean(
        activeContext.toolWindowVisible
        && activeContext.toolWindowMode === 'terminal'
        && event.terminalId
        && activeContext.terminalId === event.terminalId,
      );
    }
    if (event.category === 'team') {
      return activeContext.section === 'team';
    }
    if (event.conversationId) {
      return activeContext.section === 'conversations' && activeContext.conversationId === event.conversationId;
    }
    if (event.cwd && activeContext.cwd) {
      return activeContext.section === 'conversations' && activeContext.cwd === event.cwd;
    }
    return false;
  }

  function resolveSound(prefs, urgent) {
    if (urgent && prefs.urgentSound && prefs.urgentSound !== 'same') {
      return prefs.urgentSound;
    }
    return prefs.sound || 'Glass';
  }

  function recordHistory(entry) {
    history = [entry, ...history].slice(0, MAX_HISTORY_ITEMS);
    onHistoryChange(getHistory());
  }

  function dispatch(event = {}) {
    const category = typeof event.category === 'string' ? event.category : 'agent-completed';
    const prefs = getPreferences() || DEFAULT_NOTIFICATION_PREFERENCES;
    const isTest = category === 'test';
    const urgent = Boolean(event.urgent || isUrgentCategory(category));
    const currentNow = now();

    if (!isTest) {
      if (!categoryEnabled(prefs, category)) {
        return { delivered: false, reason: 'disabled' };
      }

      const sourceId = typeof event.sourceId === 'string' && event.sourceId.trim() ? event.sourceId.trim() : 'local';
      if (prefs.enabledSources && prefs.enabledSources[sourceId] === false) {
        return { delivered: false, reason: 'source-muted' };
      }

      if (event.hiddenWorkspace && !prefs.notifyHiddenWorkspaces) {
        return { delivered: false, reason: 'hidden-workspace' };
      }

      if (isFocusedTarget(prefs, event)) {
        return { delivered: false, reason: 'focused' };
      }

      if (prefs.quietHoursEnabled && isWithinQuietHours(currentNow, prefs.quietHoursStart, prefs.quietHoursEnd)) {
        if (!(urgent && prefs.quietHoursAllowUrgent)) {
          return { delivered: false, reason: 'quiet-hours' };
        }
      }

      const cooldownMs = typeof event.cooldownMs === 'number'
        ? event.cooldownMs
        : (DEFAULT_COOLDOWN_MS[category] ?? 1_200);
      if (cooldownMs > 0) {
        const key = event.dedupeKey || `${category}:${event.conversationId || event.terminalId || event.sourceId || 'global'}`;
        const lastAt = cooldowns.get(key) || 0;
        if (currentNow - lastAt < cooldownMs) {
          return { delivered: false, reason: 'throttled' };
        }
        cooldowns.set(key, currentNow);
      }
    }

    const privacyFallback = PRIVACY_COPY[category] || PRIVACY_COPY['agent-completed'];
    const usePrivacy = Boolean(prefs.privacyMode && !isTest);
    const title = usePrivacy
      ? privacyFallback.title
      : cleanText(event.title, privacyFallback.title, 96);
    const body = usePrivacy
      ? privacyFallback.body
      : cleanText(event.body, '', 220);

    const soundId = event.soundOverride || resolveSound(prefs, urgent);
    // 非 system 音效由我们自己的 afplay/beep 统一播放，因此把原生 Notification 设为 silent: true 避免双重声音
    const nativeSilent = soundId !== 'system';

    const route = event.route && typeof event.route === 'object' ? { ...event.route } : null;
    const entry = {
      id: randomUUID(),
      category,
      title,
      body,
      urgent,
      sourceId: typeof event.sourceId === 'string' && event.sourceId ? event.sourceId : 'local',
      sourceLabel: typeof event.sourceLabel === 'string' && event.sourceLabel ? event.sourceLabel : '本机',
      createdAt: currentNow,
      read: Boolean(isTest || isWindowFocused()),
      route,
    };

    const supported = Boolean(isSupported());
    deliveryStatus.supported = supported;
    deliveryStatus.lastAttemptAt = currentNow;

    let shown = false;
    if (supported) {
      try {
        const outcome = deliverNative({
          title,
          body,
          silent: nativeSilent,
          urgent,
          onClick: () => {
            entry.read = true;
            onHistoryChange(getHistory());
            clearUnreadBadge();
            if (route) onNavigate(route);
          },
          onShow: () => {
            deliveryStatus.state = 'delivered';
            deliveryStatus.lastDeliveredAt = now();
            deliveryStatus.lastError = '';
            onStatusChange(getStatus());
          },
          onFailed: (errMsg) => {
            deliveryStatus.state = 'failed';
            deliveryStatus.lastError = typeof errMsg === 'string' && errMsg ? errMsg : '系统阻止或未能送达通知';
            onStatusChange(getStatus());
          },
        });
        shown = outcome?.shown !== false;
        if (shown && deliveryStatus.state === 'unknown') {
          deliveryStatus.state = 'delivered';
          deliveryStatus.lastDeliveredAt = currentNow;
          deliveryStatus.lastError = '';
        }
      } catch (error) {
        deliveryStatus.state = 'failed';
        deliveryStatus.lastError = error instanceof Error ? error.message : String(error || '通知发送失败');
        onStatusChange(getStatus());
      }
    } else {
      deliveryStatus.state = 'unsupported';
      deliveryStatus.lastError = '当前系统环境不支持桌面通知';
      onStatusChange(getStatus());
    }

    if (soundId !== 'none' && soundId !== 'system') {
      try {
        playSound(soundId, { force: isTest });
      } catch {
        // Sound playback failure never interrupts notification delivery.
      }
    }

    if (!isTest) {
      if (!isWindowFocused()) {
        if (prefs.dockBadge) {
          unreadBadgeCount += 1;
          onBadgeChange(unreadBadgeCount);
        }
        if (prefs.dockBounce && urgent) {
          onBounce(urgent ? 'critical' : 'informational');
        }
      }
      recordHistory(entry);
    }

    return {
      delivered: shown,
      reason: shown ? 'delivered' : (supported ? 'delivery-failed' : 'unsupported'),
      entry,
      soundId,
    };
  }

  return {
    dispatch,
    setActiveContext,
    getActiveContext,
    clearUnreadBadge,
    markItemRead,
    markAllRead,
    clearHistory,
    getHistory,
    getStatus,
  };
}

module.exports = {
  isWithinQuietHours,
  createNotificationDispatcher,
};
