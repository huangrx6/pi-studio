const { getStudioDatabase } = require('../studio-db.cjs');
const {
  DEFAULT_AUTO_COMPACT_PERCENT,
  normalizeAutoCompactPercent,
} = require('./compaction.cjs');
const { KEYS, readSettingWithRecovery } = require('./store.cjs');

const TOOL_EXECUTION_MODES = new Set(['parallel', 'sequential']);

const RUNTIME_POLICY_DEFAULTS = Object.freeze({
  version: 1,
  streamTimeoutMs: 0,
  retry: Object.freeze({
    enabled: true,
    maxRetries: 3,
    baseDelayMs: 2_000,
  }),
  compaction: Object.freeze({
    enabled: true,
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
    backgroundTokens: 32_768,
    autoCompactPercent: DEFAULT_AUTO_COMPACT_PERCENT,
  }),
  toolExecution: 'parallel',
  afterFailedRun: 'keep',
  restartLimit: 5,
  longTask: Object.freeze({
    maxContinuations: 32,
    maxStalledContinuations: 3,
  }),
  contextRetentionMs: 90_000,
  documentRetentionMs: 90_000,
});
const AFTER_FAILED_RUN_MODES = new Set(['keep', 'continue', 'withdraw']);

function boundedInteger(value, fallback, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)));
}

function normalizeRuntimePolicy(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const retry = source.retry && typeof source.retry === 'object' && !Array.isArray(source.retry)
    ? source.retry
    : {};
  const compaction = source.compaction
    && typeof source.compaction === 'object'
    && !Array.isArray(source.compaction)
    ? source.compaction
    : {};
  const longTask = source.longTask
    && typeof source.longTask === 'object'
    && !Array.isArray(source.longTask)
    ? source.longTask
    : {};
  const defaults = RUNTIME_POLICY_DEFAULTS;
  return {
    version: 1,
    streamTimeoutMs: boundedInteger(
      source.streamTimeoutMs,
      defaults.streamTimeoutMs,
      0,
      30 * 60_000,
    ),
    retry: {
      enabled: typeof retry.enabled === 'boolean' ? retry.enabled : defaults.retry.enabled,
      maxRetries: boundedInteger(retry.maxRetries, defaults.retry.maxRetries, 0, 10),
      baseDelayMs: boundedInteger(
        retry.baseDelayMs,
        defaults.retry.baseDelayMs,
        100,
        60_000,
      ),
    },
    compaction: {
      enabled: typeof compaction.enabled === 'boolean'
        ? compaction.enabled
        : defaults.compaction.enabled,
      reserveTokens: boundedInteger(
        compaction.reserveTokens,
        defaults.compaction.reserveTokens,
        1_024,
        262_144,
      ),
      keepRecentTokens: boundedInteger(
        compaction.keepRecentTokens,
        defaults.compaction.keepRecentTokens,
        0,
        262_144,
      ),
      backgroundTokens: boundedInteger(
        compaction.backgroundTokens,
        defaults.compaction.backgroundTokens,
        0,
        262_144,
      ),
      // 百分比阈值只影响“何时自动压缩”；下面的 token 字段仍决定摘要保留量。
      autoCompactPercent: typeof compaction.autoCompactPercent === 'number'
        && Number.isFinite(compaction.autoCompactPercent)
        ? normalizeAutoCompactPercent(compaction.autoCompactPercent)
        : defaults.compaction.autoCompactPercent,
    },
    toolExecution: TOOL_EXECUTION_MODES.has(source.toolExecution)
      ? source.toolExecution
      : defaults.toolExecution,
    afterFailedRun: AFTER_FAILED_RUN_MODES.has(source.afterFailedRun)
      ? source.afterFailedRun
      : defaults.afterFailedRun,
    restartLimit: boundedInteger(source.restartLimit, defaults.restartLimit, 1, 50),
    longTask: {
      maxContinuations: boundedInteger(
        longTask.maxContinuations,
        defaults.longTask.maxContinuations,
        1,
        500,
      ),
      maxStalledContinuations: boundedInteger(
        longTask.maxStalledContinuations,
        defaults.longTask.maxStalledContinuations,
        1,
        50,
      ),
    },
    contextRetentionMs: boundedInteger(
      source.contextRetentionMs,
      defaults.contextRetentionMs,
      0,
      3_600_000,
    ),
    documentRetentionMs: boundedInteger(
      source.documentRetentionMs,
      defaults.documentRetentionMs,
      0,
      3_600_000,
    ),
  };
}

function getRuntimePolicy() {
  return readSettingWithRecovery(
    KEYS.runtimePolicy,
    RUNTIME_POLICY_DEFAULTS,
    normalizeRuntimePolicy,
  );
}

function saveRuntimePolicy(value) {
  const next = normalizeRuntimePolicy(value);
  getStudioDatabase().setSetting(KEYS.runtimePolicy, next);
  return next;
}

module.exports = {
  RUNTIME_POLICY_DEFAULTS,
  getRuntimePolicy,
  normalizeRuntimePolicy,
  saveRuntimePolicy,
};
