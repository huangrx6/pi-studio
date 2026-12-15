const { getStudioDatabase } = require('../studio-db.cjs');
const { KEYS, readSettingWithRecovery } = require('./store.cjs');

const LOG_RETENTION_DAYS = Object.freeze([7, 14, 30]);
const LOG_MAX_TOTAL_MB = Object.freeze([50, 100, 250, 500]);
const MAX_DEBUG_DURATION_MS = 30 * 60_000;
const DEFAULT_LOGGING_SETTINGS = Object.freeze({
  level: 'info',
  debugUntil: null,
  retentionDays: 14,
  maxTotalMb: 100,
});

function normalizeLoggingSettings(raw, { now = Date.now(), strict = false } = {}) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const currentNow = Number.isFinite(now) ? now : Date.now();
  let retentionDays = DEFAULT_LOGGING_SETTINGS.retentionDays;
  if (source.retentionDays !== undefined) {
    const candidate = Number(source.retentionDays);
    if (LOG_RETENTION_DAYS.includes(candidate)) {
      retentionDays = candidate;
    } else if (strict) {
      throw new Error(`日志保留天数仅支持 ${LOG_RETENTION_DAYS.join(' / ')} 天`);
    }
  }
  let maxTotalMb = DEFAULT_LOGGING_SETTINGS.maxTotalMb;
  if (source.maxTotalMb !== undefined) {
    const candidate = Number(source.maxTotalMb);
    if (LOG_MAX_TOTAL_MB.includes(candidate)) {
      maxTotalMb = candidate;
    } else if (strict) {
      throw new Error(`日志总容量上限仅支持 ${LOG_MAX_TOTAL_MB.join(' / ')} MB`);
    }
  }
  let level = source.level === 'debug' ? 'debug' : 'info';
  if (strict && source.level !== undefined && !['info', 'debug'].includes(source.level)) {
    throw new Error('日志级别仅支持 info 或 debug');
  }
  let debugUntil = null;
  if (level === 'debug') {
    const rawUntil = source.debugUntil === null || source.debugUntil === undefined
      ? NaN
      : Number(source.debugUntil);
    if (!Number.isFinite(rawUntil) || rawUntil <= currentNow) {
      level = 'info';
      debugUntil = null;
    } else {
      // Guard against system clock rollbacks extending debug mode beyond 30 minutes.
      debugUntil = Math.min(Math.trunc(rawUntil), currentNow + MAX_DEBUG_DURATION_MS);
    }
  }
  return {
    level,
    debugUntil,
    retentionDays,
    maxTotalMb,
  };
}

function getLoggingSettings({ now = Date.now() } = {}) {
  const currentNow = Number.isFinite(now) ? now : Date.now();
  const normalized = readSettingWithRecovery(
    KEYS.logging,
    { ...DEFAULT_LOGGING_SETTINGS },
    (value) => normalizeLoggingSettings(value, { now: currentNow, strict: false }),
  );
  return normalized;
}

function saveLoggingSettings(input = {}, { now = Date.now() } = {}) {
  const currentNow = Number.isFinite(now) ? now : Date.now();
  const patch = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const current = getLoggingSettings({ now: currentNow });
  const next = { ...current };
  if (Object.hasOwn(patch, 'retentionDays')) next.retentionDays = patch.retentionDays;
  if (Object.hasOwn(patch, 'maxTotalMb')) next.maxTotalMb = patch.maxTotalMb;
  if (Object.hasOwn(patch, 'debugEnabled')) {
    if (patch.debugEnabled) {
      next.level = 'debug';
      next.debugUntil = currentNow + MAX_DEBUG_DURATION_MS;
    } else {
      next.level = 'info';
      next.debugUntil = null;
    }
  } else if (Object.hasOwn(patch, 'level')) {
    next.level = patch.level;
    if (patch.level === 'debug') {
      const requested = patch.debugUntil !== undefined ? Number(patch.debugUntil) : currentNow + MAX_DEBUG_DURATION_MS;
      next.debugUntil = Number.isFinite(requested)
        ? Math.min(Math.trunc(requested), currentNow + MAX_DEBUG_DURATION_MS)
        : currentNow + MAX_DEBUG_DURATION_MS;
    } else {
      next.debugUntil = null;
    }
  } else if (Object.hasOwn(patch, 'debugUntil') && next.level === 'debug') {
    next.debugUntil = patch.debugUntil;
  }
  const normalized = normalizeLoggingSettings(next, { now: currentNow, strict: true });
  getStudioDatabase().setSetting(KEYS.logging, normalized);
  return normalized;
}

module.exports = {
  DEFAULT_LOGGING_SETTINGS,
  LOG_MAX_TOTAL_MB,
  LOG_RETENTION_DAYS,
  MAX_DEBUG_DURATION_MS,
  getLoggingSettings,
  normalizeLoggingSettings,
  saveLoggingSettings,
};
