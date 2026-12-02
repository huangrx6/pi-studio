/**
 * 桌面通知偏好的归一化与 SQLite 持久化。
 *
 * 所有值在读写边界都做严格校验，确保损坏或过时的配置不会影响通知调度。
 */

const { getStudioDatabase } = require('../../core/studio-db.cjs');

const NOTIFICATION_SETTINGS_KEY = 'studio.notifications.preferences';

const VALID_COMPLETED_MODES = new Set(['all', 'errors-only']);
const VALID_FOCUS_MODES = new Set(['active-item', 'window']);
const VALID_SOUNDS = new Set([
  'system',
  'none',
  'Glass',
  'Ping',
  'Pop',
  'Tink',
  'Hero',
  'Submarine',
  'Purr',
  'Bottle',
  'Funk',
  'Basso',
]);
const VALID_URGENT_SOUNDS = new Set(['same', ...VALID_SOUNDS]);
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  enabled: true,
  agentCompleted: true,
  agentCompletedMode: 'all',
  agentNeedsInput: true,
  terminalBell: true,
  scheduledPlans: true,
  teamUpdates: true,
  notifyHiddenWorkspaces: false,
  enabledSources: Object.freeze({}),
  sound: 'Glass',
  urgentSound: 'Ping',
  suppressWhenFocused: true,
  focusSuppressionMode: 'active-item',
  quietHoursEnabled: false,
  quietHoursStart: '23:00',
  quietHoursEnd: '08:00',
  quietHoursAllowUrgent: true,
  dockBounce: true,
  dockBadge: true,
  privacyMode: false,
  lowDiskSpace: true,
  lowDiskThresholdGb: 5,
  hiddenBrowserTabs: true,
  hiddenBrowserTabsThreshold: 8,
});

function normalizeBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeTime(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return TIME_PATTERN.test(trimmed) ? trimmed : fallback;
}

function normalizeEnabledSources(value, fallback = {}) {
  const result = {};
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  for (const [key, flag] of Object.entries(source)) {
    const id = String(key || '').trim();
    if (!id || id.length > 128) continue;
    if (typeof flag === 'boolean') result[id] = flag;
  }
  return result;
}

function normalizeNotificationPreferences(raw, base = DEFAULT_NOTIFICATION_PREFERENCES) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const fallback = base && typeof base === 'object' ? base : DEFAULT_NOTIFICATION_PREFERENCES;

  const sound = typeof input.sound === 'string' && VALID_SOUNDS.has(input.sound)
    ? input.sound
    : (VALID_SOUNDS.has(fallback.sound) ? fallback.sound : DEFAULT_NOTIFICATION_PREFERENCES.sound);

  const urgentSound = typeof input.urgentSound === 'string' && VALID_URGENT_SOUNDS.has(input.urgentSound)
    ? input.urgentSound
    : (VALID_URGENT_SOUNDS.has(fallback.urgentSound) ? fallback.urgentSound : DEFAULT_NOTIFICATION_PREFERENCES.urgentSound);

  const mergedSources = input.enabledSources !== undefined
    ? normalizeEnabledSources(input.enabledSources)
    : normalizeEnabledSources(fallback.enabledSources);

  return {
    enabled: normalizeBoolean(input.enabled, fallback.enabled),
    agentCompleted: normalizeBoolean(input.agentCompleted, fallback.agentCompleted),
    agentCompletedMode: VALID_COMPLETED_MODES.has(input.agentCompletedMode)
      ? input.agentCompletedMode
      : fallback.agentCompletedMode,
    agentNeedsInput: normalizeBoolean(input.agentNeedsInput, fallback.agentNeedsInput),
    terminalBell: normalizeBoolean(input.terminalBell, fallback.terminalBell),
    scheduledPlans: normalizeBoolean(input.scheduledPlans, fallback.scheduledPlans),
    teamUpdates: normalizeBoolean(input.teamUpdates, fallback.teamUpdates),
    notifyHiddenWorkspaces: normalizeBoolean(input.notifyHiddenWorkspaces, fallback.notifyHiddenWorkspaces),
    enabledSources: mergedSources,
    sound,
    urgentSound,
    suppressWhenFocused: normalizeBoolean(input.suppressWhenFocused, fallback.suppressWhenFocused),
    focusSuppressionMode: VALID_FOCUS_MODES.has(input.focusSuppressionMode)
      ? input.focusSuppressionMode
      : fallback.focusSuppressionMode,
    quietHoursEnabled: normalizeBoolean(input.quietHoursEnabled, fallback.quietHoursEnabled),
    quietHoursStart: normalizeTime(input.quietHoursStart, fallback.quietHoursStart),
    quietHoursEnd: normalizeTime(input.quietHoursEnd, fallback.quietHoursEnd),
    quietHoursAllowUrgent: normalizeBoolean(input.quietHoursAllowUrgent, fallback.quietHoursAllowUrgent),
    dockBounce: normalizeBoolean(input.dockBounce, fallback.dockBounce),
    dockBadge: normalizeBoolean(input.dockBadge, fallback.dockBadge),
    privacyMode: normalizeBoolean(input.privacyMode, fallback.privacyMode),
    lowDiskSpace: normalizeBoolean(input.lowDiskSpace, fallback.lowDiskSpace),
    lowDiskThresholdGb: normalizeInt(input.lowDiskThresholdGb, fallback.lowDiskThresholdGb, 1, 50),
    hiddenBrowserTabs: normalizeBoolean(input.hiddenBrowserTabs, fallback.hiddenBrowserTabs),
    hiddenBrowserTabsThreshold: normalizeInt(input.hiddenBrowserTabsThreshold, fallback.hiddenBrowserTabsThreshold, 3, 30),
  };
}

const listeners = new Set();

function getNotificationPreferences(db = getStudioDatabase()) {
  try {
    const stored = db.getSetting(NOTIFICATION_SETTINGS_KEY, undefined);
    return normalizeNotificationPreferences(stored, DEFAULT_NOTIFICATION_PREFERENCES);
  } catch {
    return normalizeNotificationPreferences(undefined, DEFAULT_NOTIFICATION_PREFERENCES);
  }
}

function saveNotificationPreferences(patch, db = getStudioDatabase()) {
  const current = getNotificationPreferences(db);
  const input = patch && typeof patch === 'object' ? patch : {};
  const nextSources = input.enabledSources && typeof input.enabledSources === 'object'
    ? { ...current.enabledSources, ...normalizeEnabledSources(input.enabledSources) }
    : current.enabledSources;
  const next = normalizeNotificationPreferences({ ...current, ...input, enabledSources: nextSources }, current);
  db.setSetting(NOTIFICATION_SETTINGS_KEY, next);
  for (const listener of listeners) {
    try { listener(next); } catch { /* ignore subscriber errors */ }
  }
  return next;
}

function subscribeNotificationPreferences(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

module.exports = {
  NOTIFICATION_SETTINGS_KEY,
  DEFAULT_NOTIFICATION_PREFERENCES,
  VALID_SOUNDS,
  VALID_URGENT_SOUNDS,
  normalizeNotificationPreferences,
  getNotificationPreferences,
  saveNotificationPreferences,
  subscribeNotificationPreferences,
};
