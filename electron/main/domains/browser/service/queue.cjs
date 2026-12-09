/**
 * Serial per-tab action queue with user takeover pause, continuous session
 * lifecycle tracking, and live activity broadcast.
 *
 * A browser session spans from the first browser_* tool call in a conversation
 * run until the run completes (`afterRun`), is aborted, or the user clicks Stop.
 * That keeps the live frame, Stop button, and virtual cursor steady across LLM
 * thinking gaps instead of flickering disconnect/reconnect between tool calls.
 */
/** @type {Map<string, Promise<unknown>>} */
const tails = new Map();
/** @type {Set<string>} */
const pausedTabs = new Set();
let globalPaused = false;
/** @type {Set<(state: object) => void>} */
const listeners = new Set();
/** @type {Map<number, { tabId: string, action: string, label: string, step?: number, total?: number, startedAt: number }>} */
const activeOps = new Map();
/** @type {Map<string, { tabId: string, tabIds: Set<string>, startedAt: number, timer: NodeJS.Timeout | null }>} */
const activeSessions = new Map();
/**
 * Per-tab rich agent state projection (Section 3.8):
 * `{ state, step, total, action, label, needsYou, error, updatedAt }`
 * @type {Map<string, { state: string, step: number, total: number, action: string, label: string, needsYou: string, error: string, updatedAt: number }>}
 */
const tabStates = new Map();
const SESSION_SAFETY_TTL_MS = 120_000;
let opSequence = 0;
let idleTimer = null;
let appNapBlockerId = null;
let powerSaveBlockerOverride = null;
let lastActivity = {
  active: false,
  thinking: false,
  tabId: '',
  action: '',
  label: '',
  startedAt: 0,
};

function resolvePowerSaveBlocker() {
  if (powerSaveBlockerOverride !== null) return powerSaveBlockerOverride;
  try {
    return require('electron')?.powerSaveBlocker || null;
  } catch {
    return null;
  }
}

/**
 * Hold macOS App Nap suspension blocker while any AI browser session/action is
 * active so backgrounded tabs stay responsive; release immediately when idle.
 */
function syncPowerSaveBlocker() {
  const blocker = resolvePowerSaveBlocker();
  if (!blocker || typeof blocker.start !== 'function' || typeof blocker.stop !== 'function') return;
  const shouldHold = hasActiveBrowserSession();
  if (shouldHold && appNapBlockerId === null) {
    try {
      appNapBlockerId = blocker.start('prevent-app-suspension');
    } catch {
      appNapBlockerId = null;
    }
  } else if (!shouldHold && appNapBlockerId !== null) {
    const id = appNapBlockerId;
    appNapBlockerId = null;
    try {
      if (typeof blocker.isStarted !== 'function' || blocker.isStarted(id)) {
        blocker.stop(id);
      }
    } catch {
      // Best effort.
    }
  }
}

function isPowerSaveBlockerActive() {
  return appNapBlockerId !== null;
}

function _setPowerSaveBlockerForTest(mock) {
  if (appNapBlockerId !== null) {
    const prev = resolvePowerSaveBlocker();
    try { prev?.stop?.(appNapBlockerId); } catch { /* ignore */ }
    appNapBlockerId = null;
  }
  powerSaveBlockerOverride = mock === undefined ? null : mock;
}

function notify(payload) {
  for (const listener of listeners) {
    try { listener(payload); } catch { /* ignore */ }
  }
}

function projectTabState(tabId) {
  const key = String(tabId || '');
  if (!key) return null;
  const stored = tabStates.get(key);
  let activeOp = null;
  for (const op of activeOps.values()) {
    if (op.tabId === key) activeOp = op;
  }
  const hasSessionForTab = [...activeSessions.values()].some(
    (s) => s.tabId === key || s.tabIds?.has(key),
  );
  if (globalPaused || pausedTabs.has(key)) {
    return {
      state: 'paused',
      step: activeOp?.step ?? stored?.step ?? 0,
      total: activeOp?.total ?? stored?.total ?? 0,
      action: activeOp?.action || stored?.action || '',
      label: stored?.label || activeOp?.label || '已接管此页',
      needsYou: '',
      error: '',
      updatedAt: stored?.updatedAt || Date.now(),
    };
  }
  if (stored?.state === 'needs_you') {
    return {
      state: 'needs_you',
      step: stored.step || 0,
      total: stored.total || 0,
      action: stored.action || 'ask_user',
      label: stored.label || stored.needsYou || '需要你处理',
      needsYou: stored.needsYou || stored.label || '需要你处理',
      error: '',
      updatedAt: stored.updatedAt,
    };
  }
  if (stored?.state === 'error' && !activeOp) {
    return {
      state: 'error',
      step: stored.step || 0,
      total: stored.total || 0,
      action: stored.action || '',
      label: stored.label || stored.error || '任务出错',
      needsYou: '',
      error: stored.error || stored.label || '任务出错',
      updatedAt: stored.updatedAt,
    };
  }
  if (activeOp) {
    return {
      state: 'running',
      step: activeOp.step || stored?.step || 0,
      total: activeOp.total || stored?.total || 0,
      action: activeOp.action,
      label: activeOp.label,
      needsYou: '',
      error: '',
      updatedAt: activeOp.startedAt,
    };
  }
  if (hasSessionForTab) {
    return {
      state: 'running',
      step: stored?.step || 0,
      total: stored?.total || 0,
      action: 'thinking',
      label: stored?.label || 'AI 思考下一步…',
      needsYou: '',
      error: '',
      updatedAt: stored?.updatedAt || Date.now(),
    };
  }
  if (stored) {
    return {
      state: stored.state || 'idle',
      step: stored.step || 0,
      total: stored.total || 0,
      action: stored.action || '',
      label: stored.label || '',
      needsYou: stored.needsYou || '',
      error: stored.error || '',
      updatedAt: stored.updatedAt,
    };
  }
  return null;
}

function getBrowserTabStates() {
  const keys = new Set(tabStates.keys());
  for (const op of activeOps.values()) if (op.tabId) keys.add(op.tabId);
  for (const tabId of pausedTabs) if (tabId) keys.add(tabId);
  for (const session of activeSessions.values()) {
    if (session.tabId) keys.add(session.tabId);
    if (session.tabIds) for (const id of session.tabIds) keys.add(id);
  }
  const result = {};
  for (const key of keys) {
    const projected = projectTabState(key);
    if (projected) result[key] = projected;
  }
  return result;
}

function setBrowserTabStepProgress(tabId, { step = 0, total = 0, action = '', label = '' } = {}) {
  const key = String(tabId || '');
  if (!key) return;
  const prev = tabStates.get(key) || {};
  tabStates.set(key, {
    state: 'running',
    step: Number(step) || 0,
    total: Number(total) || 0,
    action: String(action || prev.action || ''),
    label: String(label || prev.label || '').slice(0, 140),
    needsYou: '',
    error: '',
    updatedAt: Date.now(),
  });
  emit();
}

function setBrowserTabAttention(tabId, { state = 'idle', label = '', needsYou = '', error = '', action = '' } = {}) {
  const key = String(tabId || '');
  if (!key) return;
  const normalized = ['idle', 'running', 'paused', 'needs_you', 'done', 'error'].includes(state) ? state : 'idle';
  const prev = tabStates.get(key) || {};
  tabStates.set(key, {
    state: normalized,
    step: normalized === 'idle' || normalized === 'done' ? 0 : (prev.step || 0),
    total: normalized === 'idle' || normalized === 'done' ? 0 : (prev.total || 0),
    action: String(action || prev.action || ''),
    label: String(label || needsYou || error || '').slice(0, 140),
    needsYou: normalized === 'needs_you' ? String(needsYou || label || '需要你处理').slice(0, 200) : '',
    error: normalized === 'error' ? String(error || label || '任务出错').slice(0, 200) : '',
    updatedAt: Date.now(),
  });
  emit();
}

function emit() {
  syncPowerSaveBlocker();
  notify({
    type: 'control',
    paused: globalPaused,
    pausedTabs: [...pausedTabs],
    activity: getBrowserActivityState(),
    tabStates: getBrowserTabStates(),
  });
}

function emitActivity() {
  syncPowerSaveBlocker();
  notify({
    type: 'activity',
    ...getBrowserActivityState(),
    tabStates: getBrowserTabStates(),
  });
}

function getBrowserActivityState() {
  const current = [...activeOps.values()].at(-1);
  if (current) {
    return {
      active: true,
      thinking: false,
      tabId: current.tabId,
      action: current.action,
      label: current.label,
      startedAt: current.startedAt,
    };
  }
  if (!globalPaused && activeSessions.size > 0) {
    const session = [...activeSessions.values()].at(-1);
    return {
      active: true,
      thinking: true,
      tabId: lastActivity.tabId || session?.tabId || '',
      action: 'thinking',
      label: 'AI 思考下一步…',
      startedAt: session?.startedAt || lastActivity.startedAt || Date.now(),
    };
  }
  return { ...lastActivity, active: false, thinking: false };
}

function hasActiveBrowserSession() {
  return !globalPaused && (activeOps.size > 0 || activeSessions.size > 0);
}

function beginBrowserSession(sessionId, { tabId = '', ownerKey = '' } = {}) {
  const key = String(sessionId || '__default__');
  const existing = activeSessions.get(key);
  if (existing?.timer) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    endBrowserSession(key);
  }, SESSION_SAFETY_TTL_MS);
  timer.unref?.();
  const tabIds = existing?.tabIds ? new Set(existing.tabIds) : new Set();
  const resolvedTabId = String(tabId || existing?.tabId || '');
  if (resolvedTabId) tabIds.add(resolvedTabId);
  const entry = {
    tabId: resolvedTabId,
    tabIds,
    ownerKey: String(ownerKey || existing?.ownerKey || ''),
    startedAt: existing?.startedAt || Date.now(),
    timer,
  };
  activeSessions.set(key, entry);
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  emitActivity();
  return key;
}

function endBrowserSession(sessionId) {
  const endingTabIds = new Set();
  if (sessionId === undefined || sessionId === null) {
    for (const entry of activeSessions.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.tabId) endingTabIds.add(entry.tabId);
      if (entry.tabIds) for (const id of entry.tabIds) endingTabIds.add(id);
    }
    activeSessions.clear();
  } else {
    const key = String(sessionId);
    const matchingKeys = [];
    if (activeSessions.has(key)) {
      matchingKeys.push(key);
    } else {
      for (const [candidateKey, entry] of activeSessions.entries()) {
        if (entry.ownerKey && entry.ownerKey === key) matchingKeys.push(candidateKey);
      }
    }
    if (matchingKeys.length === 0) return;
    for (const matchKey of matchingKeys) {
      const existing = activeSessions.get(matchKey);
      if (!existing) continue;
      if (existing.timer) clearTimeout(existing.timer);
      if (existing.tabId) endingTabIds.add(existing.tabId);
      if (existing.tabIds) for (const id of existing.tabIds) endingTabIds.add(id);
      activeSessions.delete(matchKey);
    }
  }
  for (const tabId of endingTabIds) {
    const cur = tabStates.get(tabId);
    if (cur && cur.state === 'running') {
      tabStates.set(tabId, {
        ...cur,
        state: 'done',
        step: 0,
        total: 0,
        label: cur.label || '已完成',
        updatedAt: Date.now(),
      });
    }
  }
  if (activeOps.size === 0 && activeSessions.size === 0) {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    lastActivity = { ...lastActivity, active: false, thinking: false };
  }
  emitActivity();
}

function beginBrowserActivity({ tabId = '', action = 'act', label = '', step = 0, total = 0 } = {}) {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const cleanTabId = String(tabId || '');
  // Refresh active session safety timers without overwriting other concurrent tabs' ownership.
  for (const [key, session] of activeSessions.entries()) {
    if (cleanTabId && (!session.tabId || session.tabIds?.has(cleanTabId) || activeSessions.size === 1)) {
      session.tabId = cleanTabId;
      session.tabIds?.add(cleanTabId);
    }
    if (session.timer) clearTimeout(session.timer);
    const timer = setTimeout(() => endBrowserSession(key), SESSION_SAFETY_TTL_MS);
    timer.unref?.();
    session.timer = timer;
  }
  opSequence += 1;
  const token = opSequence;
  const prevState = cleanTabId ? tabStates.get(cleanTabId) : null;
  const resolvedStep = Number(step) || prevState?.step || 0;
  const resolvedTotal = Number(total) || prevState?.total || 0;
  const entry = {
    tabId: cleanTabId,
    action: String(action || 'act'),
    label: String(label || '').slice(0, 140),
    step: resolvedStep,
    total: resolvedTotal,
    startedAt: Date.now(),
  };
  activeOps.set(token, entry);
  if (cleanTabId) {
    tabStates.set(cleanTabId, {
      state: 'running',
      step: resolvedStep,
      total: resolvedTotal,
      action: entry.action,
      label: entry.label,
      needsYou: '',
      error: '',
      updatedAt: entry.startedAt,
    });
  }
  lastActivity = { ...entry, active: true, thinking: false };
  emitActivity();
  return token;
}

function endBrowserActivity(token) {
  if (!activeOps.has(token)) return;
  activeOps.delete(token);
  if (activeOps.size > 0) {
    emitActivity();
    return;
  }
  if (activeSessions.size > 0 && !globalPaused) {
    // Stay active in "thinking" state until the conversation run finishes.
    emitActivity();
    return;
  }
  if (idleTimer) clearTimeout(idleTimer);
  // Keep the Stop pill steady across rapid consecutive tool calls without flickering.
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (activeOps.size === 0 && activeSessions.size === 0) {
      lastActivity = { ...lastActivity, active: false, thinking: false };
      emitActivity();
    }
  }, 650);
  idleTimer.unref?.();
}

function isBrowserControlPaused(tabId) {
  if (globalPaused) return true;
  if (tabId && pausedTabs.has(String(tabId))) return true;
  return false;
}

function setBrowserControlPaused(paused, tabId) {
  if (tabId) {
    if (paused) pausedTabs.add(String(tabId));
    else pausedTabs.delete(String(tabId));
  } else {
    globalPaused = Boolean(paused);
    if (!paused) pausedTabs.clear();
  }
  if (paused && activeOps.size === 0) {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    lastActivity = { ...lastActivity, active: false, thinking: false };
  }
  emit();
  return getBrowserControlState();
}

function getBrowserControlState() {
  return {
    paused: globalPaused,
    pausedTabs: [...pausedTabs],
    activity: getBrowserActivityState(),
    tabStates: getBrowserTabStates(),
  };
}

/** Drop a closing tab from the per-tab pause and state projections without touching global pause. */
function releaseBrowserTabControl(tabId) {
  const key = String(tabId || '');
  const hadPause = pausedTabs.delete(key);
  const hadState = tabStates.delete(key);
  for (const session of activeSessions.values()) {
    session.tabIds?.delete(key);
    if (session.tabId === key) session.tabId = '';
  }
  if (!hadPause && !hadState) return false;
  emit();
  return true;
}

function subscribeBrowserControl(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function assertNotPaused(tabId) {
  if (isBrowserControlPaused(tabId)) {
    const error = new Error('用户已接管浏览器，Agent 操作已暂停');
    error.code = 'paused_by_user';
    throw error;
  }
}

function enqueueBrowserAction(tabId, work) {
  const key = String(tabId || '__none__');
  const previous = tails.get(key) || Promise.resolve();
  let release = () => {};
  const gate = new Promise((resolve) => { release = resolve; });
  const next = previous
    .catch(() => {})
    .then(async () => {
      assertNotPaused(tabId);
      return work();
    })
    .finally(() => {
      release();
    });
  const tail = gate.then(() => next).catch(() => {});
  tails.set(key, tail);
  void tail.finally(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return next;
}

module.exports = {
  _setPowerSaveBlockerForTest,
  assertNotPaused,
  beginBrowserActivity,
  beginBrowserSession,
  endBrowserActivity,
  endBrowserSession,
  enqueueBrowserAction,
  getBrowserActivityState,
  getBrowserControlState,
  getBrowserTabStates,
  hasActiveBrowserSession,
  isBrowserControlPaused,
  isPowerSaveBlockerActive,
  releaseBrowserTabControl,
  setBrowserControlPaused,
  setBrowserTabAttention,
  setBrowserTabStepProgress,
  subscribeBrowserControl,
};
