/**
 * Bounded, single-writer application logger for Pi Studio.
 *
 * Design highlights:
 * - One Studio data root (`~/.pi-studio`, `~/.pi-studio-dev`, or `PI_STUDIO_USER_DATA`)
 *   has a single owning main process enforced by Electron's single-instance lock.
 * - Writes sequential JSONL files under `<data-root>/logs/app-YYYY-MM-DD[.<seq>].jsonl`
 *   using local calendar dates for filenames and UTC ISO-8601 for `ts` (`0o600` in `0o700`).
 * - Clamps `ts = max(now, lastEmittedMs)` on write so every file is monotonically
 *   non-decreasing and `queryLogs` paginates in exact reverse order with `{ file, offset }`.
 * - Enforces a unified 50 MiB daily budget partitioned into:
 *     - 0 .. 45 MiB: all levels (`normalDailyLimit`)
 *     - 45 .. 49.75 MiB: `error` and `fatal` (`errorDailyLimit`)
 *     - 49.75 .. 50 MiB: dedicated 256 KiB reserve for `fatal` crash records only
 * - Uses a fail-closed secret cache with a standalone unref'd warmup timer (30s default)
 *   that transitions to skeleton mode (`redaction: 'skeleton'`) even with zero new log calls.
 * - Enforces debug mode expiry with a monotonic clock (`process.hrtime.bigint()`) while
 *   running, plus persisted `debugUntil` clamped on read/write across restarts.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { isDevDataRoot, logsDirectory } = require('../../core/studio-paths.cjs');
const {
  DEFAULT_LOGGING_SETTINGS,
  MAX_DEBUG_DURATION_MS,
  getLoggingSettings,
  saveLoggingSettings,
} = require('../../core/app-settings.cjs');
const {
  LOG_LEVELS,
  MAX_ERROR_MESSAGE_BYTES,
  MAX_ERROR_STACK_BYTES,
  MAX_LINE_BYTES,
  MAX_MSG_BYTES,
  buildHomeMatchers,
  formatLogEntry,
  normalizeEvent,
  normalizeLevel,
  normalizeScope,
  redactExportValue,
  redactString,
  truncateUtf8,
} = require('./log-redaction.cjs');
const {
  getCachedSecretValues,
  getLastSecretWarmupDurationMs,
  isSecretRedactionCacheFailed,
  isSecretRedactionCacheReady,
} = require('../secrets/secret-vault.cjs');

const LEVEL_RANK = Object.freeze({
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
});

const LOG_FILE_PATTERN = /^app-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.jsonl$/;
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_DAILY_BYTES = 50 * 1024 * 1024;
const DEFAULT_DAILY_ERROR_RESERVE_BYTES = 5 * 1024 * 1024;
const DEFAULT_DAILY_FATAL_RESERVE_BYTES = 256 * 1024;
const DEFAULT_MAX_DAILY_FILES = 16;
const DEFAULT_SECRET_WARMUP_TIMEOUT_MS = 30_000;
const DEFAULT_PENDING_SECRET_ENTRIES = 256;
const DEFAULT_PENDING_SECRET_BYTES = 512 * 1024;
const DEFAULT_RING_ENTRIES = 500;
const DEFAULT_RING_BYTES = 2 * 1024 * 1024;
const DEFAULT_QUEUE_ENTRIES = 1_000;
const DEFAULT_QUEUE_BYTES = 2 * 1024 * 1024;
const DEFAULT_ERROR_QUEUE_ENTRIES = 500;
const DEFAULT_BATCH_SIZE = 32;
const DEFAULT_FLUSH_INTERVAL_MS = 250;
const DEFAULT_FOLD_WINDOW_MS = 5_000;
const DEFAULT_FOLD_THRESHOLD = 5;
const DEFAULT_MAX_FOLD_KEYS = 256;
const DEFAULT_FOLD_BYTES = 512 * 1024;
const DEFAULT_PRUNE_INTERVAL_MS = 6 * 60 * 60_000;
const DEFAULT_QUERY_LIMIT = 200;
const MAX_QUERY_LIMIT = 500;
const DEFAULT_QUERY_MAX_SCAN_BYTES = 10 * 1024 * 1024;
const DEFAULT_QUERY_MAX_SCAN_LINES = 20_000;
const READ_CHUNK_BYTES = 16 * 1024;

function formatLocalDate(timestamp, timeZone) {
  const date = new Date(timestamp);
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftLocalDate(dateString, deltaDays) {
  const [year, month, day] = dateString.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day + deltaDays);
  const shifted = new Date(utc);
  return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

function parseLogFilename(name) {
  const match = LOG_FILE_PATTERN.exec(String(name || ''));
  if (!match) return null;
  return {
    name,
    date: match[1],
    seq: match[2] ? Number(match[2]) : 0,
  };
}

function logFilename(date, seq = 0) {
  return seq > 0 ? `app-${date}.${seq}.jsonl` : `app-${date}.jsonl`;
}

function fingerprintFor(record) {
  const ctx = record.ctx || {};
  return [
    record.level,
    record.fatal ? '1' : '0',
    record.scope,
    record.event,
    record.msg,
    ctx.sessionId || '',
    ctx.serverName || '',
    ctx.pluginId || '',
    ctx.childId || '',
  ].join('|');
}

function defaultConsoleMirrorEnabled() {
  if (process.env.PI_STUDIO_LOG_CONSOLE === '0') return false;
  if (process.env.PI_STUDIO_LOG_CONSOLE === '1') return true;
  if (process.env.NODE_TEST_CONTEXT) return false;
  return isDevDataRoot();
}

function formatConsoleLine(record) {
  const parts = [`[pi-studio:${record.scope}]`, record.event];
  if (record.msg) parts.push(record.msg);
  if (record.err?.message) {
    parts.push(`| ${record.err.name || 'Error'}: ${record.err.message}`);
  } else if (record.err?.code) {
    parts.push(`| ${record.err.name || 'Error'} [${record.err.code}]`);
  }
  if (record.redaction === 'skeleton') parts.push('[skeleton]');
  if (record.repeated) parts.push(`(x${record.repeated})`);
  return parts.join(' ');
}

function createAppLogger(options = {}) {
  const getLogsDir = typeof options.logsDir === 'function'
    ? options.logsDir
    : () => options.logsDir || logsDirectory();
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const monotonicNowMs = typeof options.monotonicNowMs === 'function'
    ? options.monotonicNowMs
    : () => Number(process.hrtime.bigint() / 1_000_000n);
  const timeZone = options.timeZone;
  const fsSync = options.fsSync || fs;
  const fsAsync = options.fsAsync || fsp;
  const readSettings = typeof options.getSettings === 'function'
    ? options.getSettings
    : () => {
      try {
        return getLoggingSettings({ now: now() });
      } catch {
        return { ...DEFAULT_LOGGING_SETTINGS };
      }
    };
  const writeSettings = typeof options.saveSettings === 'function'
    ? options.saveSettings
    : (patch) => saveLoggingSettings(patch, { now: now() });
  const hasCustomSecrets = typeof options.getSecretValues === 'function';
  const getSecretValues = hasCustomSecrets
    ? options.getSecretValues
    : getCachedSecretValues;
  const isSecretCacheReady = typeof options.isSecretCacheReady === 'function'
    ? options.isSecretCacheReady
    : (hasCustomSecrets ? () => true : isSecretRedactionCacheReady);
  const isSecretCacheFailed = typeof options.isSecretCacheFailed === 'function'
    ? options.isSecretCacheFailed
    : ((hasCustomSecrets || typeof options.isSecretCacheReady === 'function')
      ? () => false
      : isSecretRedactionCacheFailed);
  const getSecretWarmupDurationMs = typeof options.getSecretWarmupDurationMs === 'function'
    ? options.getSecretWarmupDurationMs
    : ((hasCustomSecrets || typeof options.isSecretCacheReady === 'function')
      ? () => 0
      : getLastSecretWarmupDurationMs);
  const homeMatchers = options.homeDirs || options.platform
    ? buildHomeMatchers({ homeDirs: options.homeDirs, platform: options.platform })
    : undefined;

  const maxLineBytes = Math.max(256, Number(options.maxLineBytes) || MAX_LINE_BYTES);
  const maxDailyFiles = Math.max(1, Number(options.maxDailyFiles) || DEFAULT_MAX_DAILY_FILES);
  const maxDailyBytes = Math.max(
    maxLineBytes,
    Number(options.maxDailyBytes) || DEFAULT_MAX_DAILY_BYTES,
  );
  const maxFileBytes = Math.min(
    maxDailyBytes,
    Math.max(1_024, Number(options.maxFileBytes) || DEFAULT_MAX_FILE_BYTES),
  );
  const requestedErrorReserve = options.dailyErrorReserveBytes ?? options.maxDailyErrorReserveBytes;
  const dailyErrorReserveBytes = requestedErrorReserve !== undefined
    ? Math.max(0, Math.min(maxDailyBytes, Number(requestedErrorReserve) || 0))
    : Math.min(DEFAULT_DAILY_ERROR_RESERVE_BYTES, Math.floor(maxDailyBytes / 5));
  const requestedFatalReserve = options.dailyFatalReserveBytes;
  const dailyFatalReserveBytes = requestedFatalReserve !== undefined
    ? Math.max(0, Math.min(dailyErrorReserveBytes, Number(requestedFatalReserve) || 0))
    : Math.min(DEFAULT_DAILY_FATAL_RESERVE_BYTES, Math.floor(dailyErrorReserveBytes / 4));
  const normalDailyLimit = Math.max(0, maxDailyBytes - dailyErrorReserveBytes);
  const errorDailyLimit = Math.max(normalDailyLimit, maxDailyBytes - dailyFatalReserveBytes);
  const secretWarmupTimeoutMs = Math.max(20, Number(options.secretWarmupTimeoutMs) || DEFAULT_SECRET_WARMUP_TIMEOUT_MS);
  const maxPendingSecretEntries = Math.max(4, Number(options.maxPendingSecretEntries) || DEFAULT_PENDING_SECRET_ENTRIES);
  const maxPendingSecretBytes = Math.max(4_096, Number(options.maxPendingSecretBytes) || DEFAULT_PENDING_SECRET_BYTES);
  const maxRingEntries = Math.max(1, Number(options.maxRingEntries) || DEFAULT_RING_ENTRIES);
  const maxRingBytes = Math.max(4_096, Number(options.maxRingBytes) || DEFAULT_RING_BYTES);
  const maxQueueEntries = Math.max(4, Number(options.maxQueueEntries) || DEFAULT_QUEUE_ENTRIES);
  const maxQueueBytes = Math.max(4_096, Number(options.maxQueueBytes) || DEFAULT_QUEUE_BYTES);
  const maxErrorQueueEntries = Math.max(2, Math.min(maxQueueEntries, Number(options.maxErrorQueueEntries) || DEFAULT_ERROR_QUEUE_ENTRIES));
  const batchSize = Math.max(1, Number(options.batchSize) || DEFAULT_BATCH_SIZE);
  const flushIntervalMs = Math.max(10, Number(options.flushIntervalMs) || DEFAULT_FLUSH_INTERVAL_MS);
  const foldWindowMs = Math.max(0, options.foldWindowMs ?? DEFAULT_FOLD_WINDOW_MS);
  const foldThreshold = Math.max(1, Number(options.foldThreshold) || DEFAULT_FOLD_THRESHOLD);
  const maxFoldKeys = Math.max(8, Number(options.maxFoldKeys) || DEFAULT_MAX_FOLD_KEYS);
  const maxFoldBytes = Math.max(4_096, Number(options.maxFoldBytes) || DEFAULT_FOLD_BYTES);
  const pruneIntervalMs = Math.max(1_000, Number(options.pruneIntervalMs) || DEFAULT_PRUNE_INTERVAL_MS);
  const consoleMirror = options.consoleMirror !== undefined
    ? Boolean(options.consoleMirror)
    : defaultConsoleMirrorEnabled();
  const consoleWriter = options.consoleWriter || console;

  let consolePipeBroken = false;
  let fileEnabled = options.fileEnabled !== false;
  let closed = false;
  let ring = [];
  let ringBytes = 0;
  let writeQueue = [];
  let writeQueueBytes = 0;
  let pendingBeforeSecrets = [];
  let pendingBeforeSecretsBytes = 0;
  let foldBytes = 0;
  let unreadErrorCount = 0;
  let writeErrorCount = 0;
  let lastWriteErrorAt = 0;
  let activeDate = '';
  let activeSeq = 0;
  let activeFileBytes = 0;
  let dailyBytesWritten = 0;
  let dailyQuotaReachedDate = '';
  let flushTimer;
  let pruneTimer;
  let secretWarmupTimer;
  let flushPromise = null;
  let overflowNoticePending = false;
  let debugMonotonicDeadlineMs = null;
  let lastObservedDebugUntil = null;
  let lastEmittedMs = 0;
  let lastPendingCapturedMs = 0;
  const warmupStartedMonotonicMs = monotonicNowMs();
  let secretCacheMode = isSecretCacheReady() ? 'ready' : 'warming';
  let slowNoticeEmitted = false;
  const dropped = { debug: 0, info: 0, warn: 0, error: 0 };
  const pendingDropped = { debug: 0, info: 0, warn: 0, error: 0 };
  const foldMap = new Map();
  const listeners = new Set();

  function capturePendingTimestampMs(rawTimestamp) {
    const candidate = Number.isFinite(rawTimestamp) ? rawTimestamp : now();
    const clamped = Math.max(candidate, lastPendingCapturedMs, lastEmittedMs);
    lastPendingCapturedMs = clamped;
    return clamped;
  }

  function nextEmittedTimestampMs(rawTimestamp) {
    const candidate = Number.isFinite(rawTimestamp) ? rawTimestamp : now();
    const clamped = candidate < lastEmittedMs ? lastEmittedMs : candidate;
    lastEmittedMs = clamped;
    if (lastPendingCapturedMs < clamped) lastPendingCapturedMs = clamped;
    return clamped;
  }

  function estimatePendingBytes(entry) {
    let total = 96;
    if (typeof entry.msg === 'string') total += Buffer.byteLength(entry.msg, 'utf8');
    if (typeof entry.event === 'string') total += Buffer.byteLength(entry.event, 'utf8');
    if (entry.ctx && typeof entry.ctx === 'object') {
      try { total += Buffer.byteLength(JSON.stringify(entry.ctx), 'utf8'); } catch { total += 256; }
    }
    if (entry.meta && typeof entry.meta === 'object') {
      try { total += Buffer.byteLength(JSON.stringify(entry.meta), 'utf8'); } catch { total += 512; }
    }
    if (entry.err) {
      if (typeof entry.err === 'string') total += Buffer.byteLength(entry.err, 'utf8');
      else {
        if (typeof entry.err.message === 'string') total += Buffer.byteLength(entry.err.message, 'utf8');
        if (typeof entry.err.stack === 'string') total += Buffer.byteLength(entry.err.stack, 'utf8');
      }
    }
    return Math.min(maxLineBytes, total);
  }

  function formatOptions() {
    let secretValues = [];
    try {
      secretValues = getSecretValues() || [];
    } catch {
      secretValues = [];
    }
    return {
      maxLineBytes,
      secretValues,
      ...(homeMatchers ? { homeMatchers } : {}),
    };
  }

  function currentSettings() {
    let settings;
    try {
      settings = readSettings() || { ...DEFAULT_LOGGING_SETTINGS };
    } catch {
      return { ...DEFAULT_LOGGING_SETTINGS };
    }
    if (settings.level !== 'debug' || !Number.isFinite(settings.debugUntil)) {
      debugMonotonicDeadlineMs = null;
      lastObservedDebugUntil = null;
      return { ...settings, level: 'info', debugUntil: null };
    }
    const wallNow = now();
    const monoNow = monotonicNowMs();
    const wallRemaining = Math.min(settings.debugUntil - wallNow, MAX_DEBUG_DURATION_MS);
    if (wallRemaining <= 0) {
      debugMonotonicDeadlineMs = null;
      lastObservedDebugUntil = null;
      try { writeSettings({ debugEnabled: false }); } catch { /* best effort */ }
      return { ...settings, level: 'info', debugUntil: null };
    }
    if (debugMonotonicDeadlineMs === null || settings.debugUntil !== lastObservedDebugUntil) {
      const candidate = monoNow + wallRemaining;
      debugMonotonicDeadlineMs = (debugMonotonicDeadlineMs === null || settings.debugUntil > (lastObservedDebugUntil ?? 0))
        ? candidate
        : Math.min(debugMonotonicDeadlineMs, candidate);
      lastObservedDebugUntil = settings.debugUntil;
    }
    if (monoNow >= debugMonotonicDeadlineMs) {
      debugMonotonicDeadlineMs = null;
      lastObservedDebugUntil = null;
      try { writeSettings({ debugEnabled: false }); } catch { /* best effort */ }
      return { ...settings, level: 'info', debugUntil: null };
    }
    const effectiveRemaining = Math.min(wallRemaining, debugMonotonicDeadlineMs - monoNow);
    return {
      ...settings,
      level: 'debug',
      debugUntil: Math.trunc(wallNow + effectiveRemaining),
    };
  }

  function shouldAcceptLevel(level) {
    const settings = currentSettings();
    const effective = settings.level === 'debug' ? 'debug' : 'info';
    return LEVEL_RANK[level] <= LEVEL_RANK[effective];
  }

  function ensureLogsDirectorySync() {
    const dir = getLogsDir();
    fsSync.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fsSync.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Log directory must be a regular directory');
    }
    if (process.platform !== 'win32') {
      try { fsSync.chmodSync(dir, 0o700); } catch { /* best effort */ }
    }
    return dir;
  }

  function activeFileName() {
    if (!activeDate) return '';
    return logFilename(activeDate, activeSeq);
  }

  function measureDayFilesSync(dir, date) {
    let total = 0;
    const files = [];
    try {
      const entries = fsSync.readdirSync(dir)
        .map(parseLogFilename)
        .filter((entry) => entry && entry.date === date);
      for (const entry of entries) {
        try {
          const size = fsSync.statSync(path.join(dir, entry.name)).size;
          total += size;
          files.push({ ...entry, size });
        } catch {
          // Ignore transient disappearance.
        }
      }
    } catch {
      return { total: 0, files: [] };
    }
    files.sort((left, right) => left.seq - right.seq);
    return { total, files };
  }

  function selectActiveFileSync(date) {
    const dir = ensureLogsDirectorySync();
    if (activeDate === date) {
      return path.join(dir, logFilename(date, activeSeq));
    }
    // Single-writer model: scan today's files once on startup or local midnight rollover,
    // then maintain exact `dailyBytesWritten` in memory.
    const { total, files } = measureDayFilesSync(dir, date);
    dailyBytesWritten = total;
    dailyQuotaReachedDate = total > normalDailyLimit ? date : '';
    activeDate = date;
    activeSeq = 0;
    activeFileBytes = 0;
    if (files.length > 0) {
      const latest = files[files.length - 1];
      if (latest.size < maxFileBytes || latest.seq + 1 >= maxDailyFiles) {
        activeSeq = latest.seq;
        activeFileBytes = latest.size;
      } else {
        activeSeq = latest.seq + 1;
        activeFileBytes = 0;
      }
    }
    return path.join(dir, logFilename(date, activeSeq));
  }

  function pushRing(record, bytes) {
    ring.push({ record, bytes });
    ringBytes += bytes;
    while (ring.length > maxRingEntries || (ringBytes > maxRingBytes && ring.length > 1)) {
      const oldest = ring.shift();
      ringBytes -= oldest.bytes;
    }
    if (record.level === 'error') {
      unreadErrorCount += 1;
    }
    for (const listener of listeners) {
      try {
        listener(record);
      } catch {
        // Observer errors must never disrupt logging.
      }
    }
  }

  function removeQueueItemAt(index) {
    const [removed] = writeQueue.splice(index, 1);
    if (removed) writeQueueBytes -= removed.bytes;
    return removed;
  }

  function evictLowestLevel(targetLevel) {
    const index = writeQueue.findIndex((item) => item.level === targetLevel && !item.fatal);
    if (index === -1) return false;
    removeQueueItemAt(index);
    dropped[targetLevel] += 1;
    return true;
  }

  function enqueueForDisk(entry) {
    if (!fileEnabled) return;

    while (
      writeQueue.length >= maxQueueEntries
      || (writeQueueBytes + entry.bytes > maxQueueBytes && writeQueue.length > 0)
    ) {
      if (evictLowestLevel('debug')) continue;
      if (evictLowestLevel('info')) continue;

      const existingIndex = writeQueue.findIndex((item) => item.fingerprint === entry.fingerprint);
      if (existingIndex !== -1) {
        const target = writeQueue[existingIndex];
        const nextRepeated = (target.repeated || 1) + (entry.repeated || 1);
        let baseRecord = null;
        try {
          baseRecord = JSON.parse(target.line);
        } catch {
          baseRecord = null;
        }
        if (baseRecord) {
          const updated = formatLogEntry(
            {
              timestamp: target.timestampMs,
              level: baseRecord.level,
              fatal: baseRecord.fatal === true,
              process: baseRecord.process,
              scope: baseRecord.scope,
              event: baseRecord.event,
              msg: baseRecord.msg,
              redaction: baseRecord.redaction,
              ctx: baseRecord.ctx,
              meta: baseRecord.meta,
              err: baseRecord.err,
              repeated: nextRepeated,
            },
            formatOptions(),
          );
          writeQueueBytes = writeQueueBytes - target.bytes + updated.bytes;
          target.line = updated.line;
          target.bytes = updated.bytes;
          target.repeated = nextRepeated;
        }
        return;
      }

      if (entry.fatal) {
        // Fatal crash entries can evict a non-fatal warn/error entry to guarantee room.
        const evictableHigh = writeQueue.findIndex((item) => !item.fatal);
        if (evictableHigh !== -1) {
          const evicted = removeQueueItemAt(evictableHigh);
          if (evicted) dropped[evicted.level] += 1;
          continue;
        }
      }

      const highCount = writeQueue.filter(
        (item) => item.level === 'error' || item.level === 'warn',
      ).length;
      if (highCount >= maxErrorQueueEntries || writeQueueBytes + entry.bytes > maxQueueBytes) {
        dropped[entry.level] += 1;
        return;
      }
      break;
    }

    writeQueue.push(entry);
    writeQueueBytes += entry.bytes;
    scheduleFlush();
  }

  function deleteFoldBucket(key) {
    const existing = foldMap.get(key);
    if (!existing) return undefined;
    foldMap.delete(key);
    foldBytes = Math.max(0, foldBytes - existing.bytes);
    return existing;
  }

  function emitFormatted(formatted, timestampMs, { skipFold = false } = {}) {
    const fingerprint = fingerprintFor(formatted.record);
    const date = formatLocalDate(timestampMs, timeZone);

    if (!skipFold && foldWindowMs > 0) {
      flushExpiredFolds(timestampMs);
      const bucket = foldMap.get(fingerprint);
      if (bucket && timestampMs - bucket.startedAt < foldWindowMs) {
        bucket.count += 1;
        if (bucket.count > foldThreshold) {
          bucket.suppressed += 1;
          bucket.lastTimestamp = timestampMs;
          foldBytes = Math.max(0, foldBytes - bucket.bytes) + formatted.bytes;
          bucket.bytes = formatted.bytes;
          bucket.lastRecord = formatted.record;
          return formatted.record;
        }
      } else {
        if (bucket) {
          deleteFoldBucket(fingerprint);
          emitFoldBucket(bucket);
        }
        while (
          foldMap.size >= maxFoldKeys
          || (foldBytes + formatted.bytes > maxFoldBytes && foldMap.size > 0)
        ) {
          const oldestKey = foldMap.keys().next().value;
          const oldestBucket = deleteFoldBucket(oldestKey);
          if (oldestBucket) emitFoldBucket(oldestBucket);
        }
        foldMap.set(fingerprint, {
          fingerprint,
          startedAt: timestampMs,
          lastTimestamp: timestampMs,
          count: 1,
          suppressed: 0,
          lastRecord: formatted.record,
          bytes: formatted.bytes,
        });
        foldBytes += formatted.bytes;
      }
    }

    pushRing(formatted.record, formatted.bytes);
    if (consoleMirror && !consolePipeBroken) {
      try {
        const line = formatConsoleLine(formatted.record);
        const method = formatted.record.level === 'error'
          ? consoleWriter.error
          : formatted.record.level === 'warn'
            ? consoleWriter.warn
            : formatted.record.level === 'debug'
              ? (consoleWriter.debug || consoleWriter.log)
              : (consoleWriter.info || consoleWriter.log);
        method?.call(consoleWriter, line);
      } catch (err) {
        if (err?.code === 'EPIPE' || err?.code === 'ERR_STREAM_DESTROYED') {
          consolePipeBroken = true;
        }
        // Console mirroring is strictly best effort and must never disrupt logging.
      }
    }
    enqueueForDisk({
      line: formatted.line,
      bytes: formatted.bytes,
      level: formatted.record.level,
      fatal: formatted.record.fatal === true,
      timestampMs,
      fingerprint,
      date,
      repeated: formatted.record.repeated || 1,
    });
    return formatted.record;
  }

  function emitEntry(rawInput, { skipFold = false, failClosed = false } = {}) {
    const timestampMs = nextEmittedTimestampMs(rawInput.timestamp);
    const fatal = rawInput.fatal === true;
    const formatted = failClosed
      ? formatLogEntry(
        {
          timestamp: timestampMs,
          level: rawInput.level,
          fatal,
          process: rawInput.process,
          scope: rawInput.scope,
          event: rawInput.event,
          msg: '',
          redaction: 'skeleton',
        },
        { maxLineBytes },
      )
      : formatLogEntry({ ...rawInput, fatal, timestamp: timestampMs }, formatOptions());
    return emitFormatted(formatted, timestampMs, { skipFold: skipFold || fatal });
  }

  function emitFoldBucket(bucket) {
    if (!bucket || bucket.suppressed <= 0) return;
    emitEntry(
      {
        timestamp: bucket.lastTimestamp,
        level: bucket.lastRecord.level,
        fatal: bucket.lastRecord.fatal === true,
        process: bucket.lastRecord.process,
        scope: bucket.lastRecord.scope,
        event: bucket.lastRecord.event,
        msg: bucket.lastRecord.msg,
        redaction: bucket.lastRecord.redaction,
        ctx: bucket.lastRecord.ctx,
        meta: bucket.lastRecord.meta,
        err: bucket.lastRecord.err,
        repeated: bucket.suppressed,
      },
      { skipFold: true },
    );
  }

  function flushExpiredFolds(currentNow = now()) {
    if (foldMap.size === 0) return;
    for (const [key, bucket] of [...foldMap.entries()]) {
      if (currentNow - bucket.startedAt >= foldWindowMs) {
        deleteFoldBucket(key);
        emitFoldBucket(bucket);
      }
    }
  }

  function flushAllFolds() {
    if (foldMap.size === 0) return;
    const buckets = [...foldMap.values()];
    foldMap.clear();
    foldBytes = 0;
    for (const bucket of buckets) emitFoldBucket(bucket);
  }

  function maybeEmitOverflowNotice() {
    if (overflowNoticePending) return;
    const totalDropped = dropped.debug + dropped.info + dropped.warn + dropped.error;
    if (totalDropped === 0) return;
    if (writeQueue.length > Math.floor(maxQueueEntries / 2)) return;
    overflowNoticePending = true;
    const snapshot = { ...dropped };
    dropped.debug = 0;
    dropped.info = 0;
    dropped.warn = 0;
    dropped.error = 0;
    try {
      emitEntry(
        {
          timestamp: now(),
          level: 'warn',
          scope: 'app',
          event: 'logger.overflow',
          msg: 'Log write queue overflowed; some entries were dropped',
          meta: snapshot,
        },
        { skipFold: true },
      );
    } finally {
      overflowNoticePending = false;
    }
  }

  function scheduleFlush() {
    if (!fileEnabled || closed) return;
    if (writeQueue.length >= batchSize) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      void flush();
      return;
    }
    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = undefined;
        flushExpiredFolds(now());
        void flush();
      }, flushIntervalMs);
      flushTimer.unref?.();
    }
  }

  function appendFileSyncSecure(filePath, content) {
    const fd = fsSync.openSync(filePath, 'a', 0o600);
    try {
      fsSync.writeSync(fd, content, undefined, 'utf8');
    } finally {
      fsSync.closeSync(fd);
    }
    if (process.platform !== 'win32') {
      try { fsSync.chmodSync(filePath, 0o600); } catch { /* best effort */ }
    }
  }

  async function appendFileAsyncSecure(filePath, content) {
    const handle = await fsAsync.open(filePath, 'a', 0o600);
    try {
      await handle.writeFile(content, 'utf8');
    } finally {
      await handle.close();
    }
    if (process.platform !== 'win32') {
      try { await fsAsync.chmod(filePath, 0o600); } catch { /* best effort */ }
    }
  }

  function buildQuotaReachedLine(targetDate, entryTimestampMs) {
    const tsMs = Number.isFinite(entryTimestampMs) ? entryTimestampMs : now();
    const notice = formatLogEntry(
      {
        timestamp: tsMs,
        level: 'warn',
        scope: 'app',
        event: 'logger.quota_reached',
        msg: 'Daily log quota reached; switching to error-only disk logging',
        meta: {
          date: targetDate,
          normalDailyLimit,
          errorDailyLimit,
          maxDailyBytes,
        },
      },
      formatOptions(),
    );
    pushRing(notice.record, notice.bytes);
    const lineWithNewline = `${notice.line}\n`;
    return {
      line: lineWithNewline,
      bytes: Buffer.byteLength(lineWithNewline, 'utf8'),
    };
  }

  function dailyCeilingForEntry(entry) {
    if (entry.fatal) return maxDailyBytes;
    if (entry.level === 'error') return errorDailyLimit;
    return normalDailyLimit;
  }

  function writeChunkSync(entries) {
    if (!fileEnabled || entries.length === 0) return { rotated: false, dateChanged: false };
    let rotated = false;
    let dateChanged = false;

    let index = 0;
    while (index < entries.length) {
      const targetDate = entries[index].date;
      if (activeDate && activeDate !== targetDate) dateChanged = true;
      let filePath = selectActiveFileSync(targetDate);

      let chunk = '';
      let chunkBytes = 0;
      while (index < entries.length && entries[index].date === targetDate) {
        const entry = entries[index];
        const lineWithNewline = `${entry.line}\n`;
        const lineBytes = Buffer.byteLength(lineWithNewline, 'utf8');
        const ceiling = dailyCeilingForEntry(entry);

        const normalExceeded = dailyQuotaReachedDate === targetDate
          || dailyBytesWritten + chunkBytes + lineBytes > normalDailyLimit;

        if (normalExceeded) {
          if (dailyQuotaReachedDate !== targetDate) {
            dailyQuotaReachedDate = targetDate;
            const notice = buildQuotaReachedLine(targetDate, entry.timestampMs);
            if (dailyBytesWritten + chunkBytes + notice.bytes <= errorDailyLimit) {
              chunk += notice.line;
              chunkBytes += notice.bytes;
            }
          }
          if (entry.level !== 'error' || dailyBytesWritten + chunkBytes + lineBytes > ceiling) {
            index += 1;
            continue;
          }
        }

        if (dailyBytesWritten + chunkBytes + lineBytes > ceiling) {
          index += 1;
          continue;
        }

        if (activeFileBytes + chunkBytes > 0 && activeFileBytes + chunkBytes + lineBytes > maxFileBytes) {
          if (chunkBytes > 0) {
            appendFileSyncSecure(filePath, chunk);
            activeFileBytes += chunkBytes;
            dailyBytesWritten += chunkBytes;
            chunk = '';
            chunkBytes = 0;
          }
          if (activeSeq + 1 < maxDailyFiles) {
            activeSeq += 1;
            activeFileBytes = 0;
            rotated = true;
            filePath = path.join(getLogsDir(), logFilename(targetDate, activeSeq));
          }
        }

        chunk += lineWithNewline;
        chunkBytes += lineBytes;
        index += 1;
      }

      if (chunk.length > 0) {
        appendFileSyncSecure(filePath, chunk);
        activeFileBytes += chunkBytes;
        dailyBytesWritten += chunkBytes;
      }
    }
    return { rotated, dateChanged };
  }

  async function writeChunkAsync(entries) {
    if (!fileEnabled || entries.length === 0) return { rotated: false, dateChanged: false };
    let rotated = false;
    let dateChanged = false;

    let index = 0;
    while (index < entries.length) {
      const targetDate = entries[index].date;
      if (activeDate && activeDate !== targetDate) dateChanged = true;
      let filePath = selectActiveFileSync(targetDate);

      let chunk = '';
      let chunkBytes = 0;
      while (index < entries.length && entries[index].date === targetDate) {
        const entry = entries[index];
        const lineWithNewline = `${entry.line}\n`;
        const lineBytes = Buffer.byteLength(lineWithNewline, 'utf8');
        const ceiling = dailyCeilingForEntry(entry);

        const normalExceeded = dailyQuotaReachedDate === targetDate
          || dailyBytesWritten + chunkBytes + lineBytes > normalDailyLimit;

        if (normalExceeded) {
          if (dailyQuotaReachedDate !== targetDate) {
            dailyQuotaReachedDate = targetDate;
            const notice = buildQuotaReachedLine(targetDate, entry.timestampMs);
            if (dailyBytesWritten + chunkBytes + notice.bytes <= errorDailyLimit) {
              chunk += notice.line;
              chunkBytes += notice.bytes;
            }
          }
          if (entry.level !== 'error' || dailyBytesWritten + chunkBytes + lineBytes > ceiling) {
            index += 1;
            continue;
          }
        }

        if (dailyBytesWritten + chunkBytes + lineBytes > ceiling) {
          index += 1;
          continue;
        }

        if (activeFileBytes + chunkBytes > 0 && activeFileBytes + chunkBytes + lineBytes > maxFileBytes) {
          if (chunkBytes > 0) {
            await appendFileAsyncSecure(filePath, chunk);
            activeFileBytes += chunkBytes;
            dailyBytesWritten += chunkBytes;
            chunk = '';
            chunkBytes = 0;
          }
          if (activeSeq + 1 < maxDailyFiles) {
            activeSeq += 1;
            activeFileBytes = 0;
            rotated = true;
            filePath = path.join(getLogsDir(), logFilename(targetDate, activeSeq));
          }
        }

        chunk += lineWithNewline;
        chunkBytes += lineBytes;
        index += 1;
      }

      if (chunk.length > 0) {
        await appendFileAsyncSecure(filePath, chunk);
        activeFileBytes += chunkBytes;
        dailyBytesWritten += chunkBytes;
      }
    }
    return { rotated, dateChanged };
  }

  function removePendingItemAt(index) {
    const [removed] = pendingBeforeSecrets.splice(index, 1);
    if (removed) {
      pendingBeforeSecretsBytes = Math.max(0, pendingBeforeSecretsBytes - removed.estimatedBytes);
      pendingDropped[removed.level] += 1;
    }
    return removed;
  }

  function bufferBeforeSecretsReady(entry) {
    const estimatedBytes = estimatePendingBytes(entry);
    while (
      pendingBeforeSecrets.length >= maxPendingSecretEntries
      || (pendingBeforeSecretsBytes + estimatedBytes > maxPendingSecretBytes && pendingBeforeSecrets.length > 0)
    ) {
      const debugIdx = pendingBeforeSecrets.findIndex((item) => item.level === 'debug' && !item.fatal);
      if (debugIdx !== -1) {
        removePendingItemAt(debugIdx);
        continue;
      }
      const infoIdx = pendingBeforeSecrets.findIndex((item) => item.level === 'info' && !item.fatal);
      if (infoIdx !== -1) {
        removePendingItemAt(infoIdx);
        continue;
      }
      const nonFatalIdx = pendingBeforeSecrets.findIndex((item) => !item.fatal);
      removePendingItemAt(nonFatalIdx !== -1 ? nonFatalIdx : 0);
    }
    pendingBeforeSecrets.push({ ...entry, estimatedBytes });
    pendingBeforeSecretsBytes += estimatedBytes;
  }

  function emitPendingDroppedNotice(mode) {
    const total = pendingDropped.debug + pendingDropped.info + pendingDropped.warn + pendingDropped.error;
    if (total === 0) return;
    const snapshot = { ...pendingDropped, total, mode };
    pendingDropped.debug = 0;
    pendingDropped.info = 0;
    pendingDropped.warn = 0;
    pendingDropped.error = 0;
    emitEntry(
      {
        timestamp: now(),
        level: 'warn',
        scope: 'app',
        event: 'logger.pending_dropped',
        msg: 'Pre-warmup log buffer overflowed; some early entries were dropped',
        meta: snapshot,
      },
      { skipFold: true },
    );
  }

  function drainPendingBeforeSecrets({ failClosed = false } = {}) {
    if (pendingBeforeSecrets.length === 0) return;
    const batch = pendingBeforeSecrets.splice(0, pendingBeforeSecrets.length);
    pendingBeforeSecretsBytes = 0;
    for (const item of batch) {
      emitEntry(item, { skipFold: failClosed, failClosed });
    }
  }

  function clearSecretWarmupTimer() {
    if (secretWarmupTimer) {
      clearTimeout(secretWarmupTimer);
      secretWarmupTimer = undefined;
    }
  }

  function evaluateSecretCacheState({ forceTimeout = false } = {}) {
    if (isSecretCacheReady()) {
      clearSecretWarmupTimer();
      const wasReady = secretCacheMode === 'ready';
      secretCacheMode = 'ready';
      if (pendingBeforeSecrets.length > 0) {
        drainPendingBeforeSecrets({ failClosed: false });
      }
      if (!wasReady && !slowNoticeEmitted) {
        const elapsedMs = Math.max(
          Number(getSecretWarmupDurationMs()) || 0,
          monotonicNowMs() - warmupStartedMonotonicMs,
        );
        if (elapsedMs >= secretWarmupTimeoutMs) {
          slowNoticeEmitted = true;
          emitEntry(
            {
              timestamp: now(),
              level: 'warn',
              scope: 'app',
              event: 'logger.secret_cache_slow',
              msg: 'Secret redaction cache warmup completed slowly',
              meta: { durationMs: Math.round(elapsedMs), timeoutMs: secretWarmupTimeoutMs },
            },
            { skipFold: true },
          );
        }
      }
      emitPendingDroppedNotice('ready');
      return 'ready';
    }
    const failedExplicitly = isSecretCacheFailed();
    if (secretCacheMode === 'failed' || failedExplicitly) {
      clearSecretWarmupTimer();
      if (secretCacheMode !== 'failed') {
        secretCacheMode = 'failed';
        drainPendingBeforeSecrets({ failClosed: true });
        emitEntry(
          {
            timestamp: now(),
            level: 'warn',
            scope: 'app',
            event: 'logger.secret_cache_failed',
            msg: 'Secret redaction cache unavailable; staying fail-closed in skeleton mode',
            meta: { reason: 'load_failed' },
          },
          { skipFold: true },
        );
        emitPendingDroppedNotice('fail_closed');
      }
      return 'failed';
    }
    const timedOut = forceTimeout || (monotonicNowMs() - warmupStartedMonotonicMs >= secretWarmupTimeoutMs);
    if (secretCacheMode === 'slow' || timedOut) {
      clearSecretWarmupTimer();
      if (secretCacheMode !== 'slow') {
        secretCacheMode = 'slow';
        slowNoticeEmitted = true;
        emitEntry(
          {
            timestamp: now(),
            level: 'warn',
            scope: 'app',
            event: 'logger.secret_cache_slow',
            msg: 'Secret redaction cache warmup is taking longer than expected',
            meta: { timeoutMs: secretWarmupTimeoutMs },
          },
          { skipFold: true },
        );
      }
      return 'slow';
    }
    return 'warming';
  }

  // Drive secret warmup timeout independently via an unref'd timer so startup
  // keychain failures surface even if no further log() calls happen.
  if (secretCacheMode === 'warming' && !closed) {
    secretWarmupTimer = setTimeout(() => {
      secretWarmupTimer = undefined;
      if (closed) return;
      evaluateSecretCacheState({ forceTimeout: true });
    }, secretWarmupTimeoutMs);
    secretWarmupTimer.unref?.();
  }

  async function flush() {
    evaluateSecretCacheState();
    if (writeQueue.length === 0 || !fileEnabled) return flushPromise || undefined;
    if (flushPromise) return flushPromise;
    let settled = false;
    const run = (async () => {
      try {
        while (writeQueue.length > 0 && fileEnabled) {
          const batch = writeQueue.splice(0, Math.max(batchSize, 64));
          for (const item of batch) writeQueueBytes -= item.bytes;
          if (writeQueueBytes < 0) writeQueueBytes = 0;
          try {
            const { rotated, dateChanged } = await writeChunkAsync(batch);
            if (rotated || dateChanged) {
              await pruneLogs().catch(() => {});
            }
          } catch {
            writeErrorCount += 1;
            lastWriteErrorAt = now();
          }
          maybeEmitOverflowNotice();
        }
      } finally {
        settled = true;
        if (flushPromise === run) flushPromise = null;
      }
    })();
    if (!settled) flushPromise = run;
    return run;
  }

  function flushSync() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const mode = evaluateSecretCacheState();
    if (pendingBeforeSecrets.length > 0) {
      drainPendingBeforeSecrets({ failClosed: mode !== 'ready' });
      emitPendingDroppedNotice(mode === 'ready' ? 'ready' : 'fail_closed');
    }
    flushAllFolds();
    if (!fileEnabled || writeQueue.length === 0) return;
    const batch = writeQueue.splice(0, writeQueue.length);
    writeQueueBytes = 0;
    try {
      writeChunkSync(batch);
    } catch {
      writeErrorCount += 1;
      lastWriteErrorAt = now();
    }
  }

  function log(input = {}) {
    try {
      const level = input.fatal === true ? 'error' : normalizeLevel(input.level);
      if (!shouldAcceptLevel(level)) return undefined;
      // Validate event format at entry so invalid caller strings never enter pending or skeleton logs.
      const event = normalizeEvent(input.event);
      const sanitizedInput = { ...input, level, event, fatal: input.fatal === true };
      const mode = evaluateSecretCacheState();
      if (mode === 'warming' || mode === 'slow') {
        const timestamp = capturePendingTimestampMs(input.timestamp);
        bufferBeforeSecretsReady({ ...sanitizedInput, timestamp });
        return undefined;
      }
      if (mode === 'failed') {
        return emitEntry(sanitizedInput, { skipFold: true, failClosed: true });
      }
      return emitEntry(sanitizedInput);
    } catch {
      return undefined;
    }
  }

  function child(defaults = {}) {
    const scope = defaults.scope;
    const baseCtx = defaults.ctx && typeof defaults.ctx === 'object' ? defaults.ctx : undefined;
    const write = (level, event, msg, extra = {}) => log({
      level,
      fatal: extra.fatal === true,
      scope: extra.scope || scope,
      event,
      msg,
      process: extra.process || defaults.process,
      ctx: baseCtx || extra.ctx ? { ...baseCtx, ...extra.ctx } : undefined,
      meta: extra.meta,
      err: extra.err,
      isProviderError: extra.isProviderError,
      timestamp: extra.timestamp,
    });
    return {
      fatal: (event, msg, extra) => write('error', event, msg, { ...extra, fatal: true }),
      error: (event, msg, extra) => write('error', event, msg, extra),
      warn: (event, msg, extra) => write('warn', event, msg, extra),
      info: (event, msg, extra) => write('info', event, msg, extra),
      debug: (event, msg, extra) => write('debug', event, msg, extra),
      child: (nested = {}) => child({
        scope: nested.scope || scope,
        process: nested.process || defaults.process,
        ctx: { ...baseCtx, ...(nested.ctx || {}) },
      }),
    };
  }

  async function listLogFiles() {
    const dir = getLogsDir();
    let names;
    try {
      const stat = await fsAsync.lstat(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
      names = await fsAsync.readdir(dir);
    } catch {
      return [];
    }
    const files = [];
    for (const name of names) {
      const parsed = parseLogFilename(name);
      if (!parsed) continue;
      const fullPath = path.join(dir, name);
      try {
        const stat = await fsAsync.lstat(fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        files.push({
          ...parsed,
          path: fullPath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      } catch {
        // Ignore vanished file.
      }
    }
    return files;
  }

  function protectedActiveFiles() {
    const protectedNames = new Set();
    const currentActive = activeFileName();
    if (currentActive) protectedNames.add(currentActive);
    return protectedNames;
  }

  async function safeUnlink(filePath) {
    try {
      await fsAsync.unlink(filePath);
      return { ok: true, busy: false };
    } catch (error) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) {
        return { ok: false, busy: true };
      }
      return { ok: false, busy: false };
    }
  }

  async function pruneLogs({ nowMs = now(), retentionDays, maxTotalMb } = {}) {
    const settings = currentSettings();
    const keepDays = Math.max(1, Number(retentionDays ?? settings.retentionDays) || DEFAULT_LOGGING_SETTINGS.retentionDays);
    const maxBytes = Math.max(1, Number(maxTotalMb ?? settings.maxTotalMb) || DEFAULT_LOGGING_SETTINGS.maxTotalMb) * 1024 * 1024;
    const today = formatLocalDate(nowMs, timeZone);
    const cutoffDate = shiftLocalDate(today, -(keepDays - 1));

    const files = await listLogFiles();
    const protectedNames = protectedActiveFiles();
    const removed = [];
    const busyFiles = new Set();
    let freedBytes = 0;

    // Step 1: remove files strictly older than retention window (except current active file).
    const survivors = [];
    for (const file of files) {
      if (!protectedNames.has(file.name) && file.date < cutoffDate) {
        const res = await safeUnlink(file.path);
        if (res.ok) {
          removed.push(file.name);
          freedBytes += file.size;
          continue;
        }
        if (res.busy) busyFiles.add(file.name);
      }
      survivors.push(file);
    }

    // Step 2: enforce total size cap by evicting oldest non-protected files first.
    let totalBytes = survivors.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > maxBytes) {
      const evictable = survivors
        .filter((file) => !protectedNames.has(file.name) && !busyFiles.has(file.name))
        .sort((left, right) => (
          left.date.localeCompare(right.date)
          || left.seq - right.seq
          || left.mtimeMs - right.mtimeMs
        ));
      for (const file of evictable) {
        if (totalBytes <= maxBytes) break;
        const res = await safeUnlink(file.path);
        if (res.ok) {
          removed.push(file.name);
          freedBytes += file.size;
          totalBytes -= file.size;
        } else if (res.busy) {
          busyFiles.add(file.name);
        }
      }
    }

    const busySkippedCount = busyFiles.size;
    if (totalBytes > maxBytes) {
      log({
        level: 'warn',
        scope: 'app',
        event: 'logger.quota_protected',
        msg: 'Total log size remains above quota because remaining files are active or locked',
        meta: {
          remainingBytes: totalBytes,
          maxBytes,
          protectedCount: protectedNames.size,
          busySkippedCount,
        },
      });
    }

    return {
      removedCount: removed.length,
      removed,
      freedBytes,
      remainingBytes: totalBytes,
      protectedCount: protectedNames.size,
      busySkippedCount,
    };
  }

  async function clearLogs({ keepToday = false, nowMs = now() } = {}) {
    await flush();
    const today = formatLocalDate(nowMs, timeZone);
    const currentActive = activeFileName();
    const files = await listLogFiles();
    let removedCount = 0;
    let freedBytes = 0;
    let busySkippedCount = 0;
    for (const file of files) {
      if (keepToday && file.date >= today) continue;
      const res = await safeUnlink(file.path);
      if (res.ok) {
        removedCount += 1;
        freedBytes += file.size;
        if (file.name === currentActive) {
          activeFileBytes = 0;
          dailyBytesWritten = 0;
          dailyQuotaReachedDate = '';
        }
      } else if (res.busy) {
        busySkippedCount += 1;
      }
    }
    if (!keepToday) {
      ring = [];
      ringBytes = 0;
      unreadErrorCount = 0;
      activeDate = '';
      activeSeq = 0;
      activeFileBytes = 0;
      dailyBytesWritten = 0;
      dailyQuotaReachedDate = '';
    }
    return { removedCount, freedBytes, busySkippedCount };
  }

  async function storageStats() {
    const files = await listLogFiles();
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const dates = files.map((file) => file.date).sort();
    return {
      directory: getLogsDir(),
      fileCount: files.length,
      totalBytes,
      oldestDate: dates[0] || null,
      newestDate: dates[dates.length - 1] || null,
    };
  }

  function matchesQuery(record, filters) {
    if (filters.levels && !filters.levels.has(record.level)) return false;
    if (filters.scopes && !filters.scopes.has(record.scope)) return false;
    if (filters.sessionId && record.ctx?.sessionId !== filters.sessionId) return false;
    if (filters.serverName && record.ctx?.serverName !== filters.serverName) return false;
    if (filters.pluginId && record.ctx?.pluginId !== filters.pluginId) return false;
    if (filters.query) {
      const haystack = [
        record.msg,
        record.event,
        record.scope,
        record.err?.message,
        record.err?.code,
        record.ctx ? Object.values(record.ctx).join(' ') : '',
      ].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(filters.query)) return false;
    }
    return true;
  }

  function sanitizeQueriedRecord(rawRecord, readOptions, secretsReady) {
    if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) return null;
    const ts = typeof rawRecord.ts === 'string' && rawRecord.ts.length <= 64 ? rawRecord.ts : '';
    const level = normalizeLevel(rawRecord.level);
    const proc = rawRecord.process === 'renderer' || rawRecord.process === 'worker' ? rawRecord.process : 'main';
    const scope = normalizeScope(rawRecord.scope);
    const event = normalizeEvent(rawRecord.event);
    const fatal = rawRecord.fatal === true ? true : undefined;
    const repeated = Number.isInteger(rawRecord.repeated) && rawRecord.repeated > 1 ? rawRecord.repeated : undefined;

    // Fail-closed on read: if the secret cache is not ready (warming/slow/failed),
    // never return or search free text from JSONL files (which could be manually edited).
    if (!secretsReady) {
      return {
        ts,
        level,
        process: proc,
        scope,
        event,
        msg: '',
        redaction: 'skeleton',
        ...(fatal ? { fatal } : {}),
        ...(repeated ? { repeated } : {}),
      };
    }

    const msg = truncateUtf8(redactString(rawRecord.msg ?? '', readOptions), MAX_MSG_BYTES);
    const redaction = rawRecord.redaction === 'skeleton' ? 'skeleton' : undefined;
    const ctx = rawRecord.ctx && typeof rawRecord.ctx === 'object' && !Array.isArray(rawRecord.ctx)
      ? redactExportValue(rawRecord.ctx, readOptions)
      : undefined;
    const meta = rawRecord.meta && typeof rawRecord.meta === 'object' && !Array.isArray(rawRecord.meta)
      ? redactExportValue(rawRecord.meta, readOptions)
      : undefined;
    let err;
    if (rawRecord.err && typeof rawRecord.err === 'object' && !Array.isArray(rawRecord.err)) {
      const redactedErr = redactExportValue(rawRecord.err, readOptions);
      if (redactedErr && typeof redactedErr === 'object') {
        if (typeof redactedErr.message === 'string') {
          redactedErr.message = truncateUtf8(redactedErr.message, MAX_ERROR_MESSAGE_BYTES);
        }
        if (typeof redactedErr.stack === 'string') {
          redactedErr.stack = truncateUtf8(redactedErr.stack, MAX_ERROR_STACK_BYTES);
        }
        err = redactedErr;
      }
    }

    return {
      ts,
      level,
      process: proc,
      scope,
      event,
      msg,
      ...(fatal ? { fatal } : {}),
      ...(redaction ? { redaction } : {}),
      ...(ctx && Object.keys(ctx).length > 0 ? { ctx } : {}),
      ...(meta && Object.keys(meta).length > 0 ? { meta } : {}),
      ...(err && Object.keys(err).length > 0 ? { err } : {}),
      ...(repeated ? { repeated } : {}),
    };
  }

  /**
   * Reverse chronological bounded query across sequential single-writer files
   * (`date DESC, seq DESC`) using byte-offset cursor `{ file, offset }`.
   * Re-redacts every parsed record on read before filtering/returning so
   * manually edited JSONL files can never leak secrets or serve as a search oracle.
   */
  async function queryLogs(params = {}) {
    await flush();
    const secretsReady = evaluateSecretCacheState() === 'ready';
    const readOptions = formatOptions();
    const limit = Math.max(1, Math.min(MAX_QUERY_LIMIT, Number(params.limit) || DEFAULT_QUERY_LIMIT));
    const maxScanBytes = Math.max(4_096, Number(params.maxScanBytes) || DEFAULT_QUERY_MAX_SCAN_BYTES);
    const maxScanLines = Math.max(10, Number(params.maxScanLines) || DEFAULT_QUERY_MAX_SCAN_LINES);
    const today = formatLocalDate(now(), timeZone);
    const days = params.days === undefined ? 1 : Number(params.days);
    const fromDate = typeof params.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.fromDate)
      ? params.fromDate
      : (Number.isInteger(days) && days > 0 ? shiftLocalDate(today, -(days - 1)) : '');
    const toDate = typeof params.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(params.toDate)
      ? params.toDate
      : '';

    const filters = {
      levels: Array.isArray(params.levels) && params.levels.length > 0 ? new Set(params.levels) : null,
      scopes: Array.isArray(params.scopes) && params.scopes.length > 0 ? new Set(params.scopes) : null,
      sessionId: typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : '',
      serverName: typeof params.serverName === 'string' && params.serverName ? params.serverName : '',
      pluginId: typeof params.pluginId === 'string' && params.pluginId ? params.pluginId : '',
      query: typeof params.query === 'string' && params.query.trim() ? params.query.trim().toLowerCase() : '',
    };

    const allFiles = (await listLogFiles())
      .filter((file) => (!fromDate || file.date >= fromDate) && (!toDate || file.date <= toDate))
      .sort((left, right) => (
        right.date.localeCompare(left.date)
        || right.seq - left.seq
      ));

    let startIndex = 0;
    let startOffset = null;
    if (params.cursor && typeof params.cursor.file === 'string') {
      const idx = allFiles.findIndex((file) => file.name === params.cursor.file);
      if (idx === -1) {
        return {
          items: [],
          nextCursor: null,
          truncatedByScanLimit: false,
          scannedBytes: 0,
          scannedLines: 0,
          secretCacheState: secretCacheMode,
        };
      }
      startIndex = idx;
      const requested = Number(params.cursor.offset);
      startOffset = Number.isFinite(requested) ? Math.max(0, Math.trunc(requested)) : allFiles[idx].size;
    }

    const items = [];
    let nextCursor = null;
    let scannedBytes = 0;
    let scannedLines = 0;
    let truncatedByScanLimit = false;
    let stopped = false;

    for (let fileIndex = startIndex; fileIndex < allFiles.length && !stopped; fileIndex += 1) {
      const file = allFiles[fileIndex];
      let position = fileIndex === startIndex && startOffset !== null
        ? Math.min(file.size, startOffset)
        : file.size;
      if (position <= 0) continue;

      const handle = await fsAsync.open(file.path, 'r');
      let trailing = Buffer.alloc(0);
      try {
        while (position > 0 && !stopped) {
          const readSize = Math.min(READ_CHUNK_BYTES, position);
          const start = position - readSize;
          const chunk = Buffer.allocUnsafe(readSize);
          const { bytesRead } = await handle.read(chunk, 0, readSize, start);
          const slice = bytesRead === readSize ? chunk : chunk.subarray(0, bytesRead);
          const combined = trailing.length > 0 ? Buffer.concat([slice, trailing]) : slice;

          const firstNewline = combined.indexOf(0x0a);
          if (firstNewline === -1) {
            trailing = combined;
            position = start;
            continue;
          }

          trailing = combined.subarray(0, firstNewline);
          const lines = [];
          let cursor = firstNewline + 1;
          while (cursor < combined.length) {
            const nextNewline = combined.indexOf(0x0a, cursor);
            const lineEnd = nextNewline === -1 ? combined.length : nextNewline;
            const lineBuf = combined.subarray(cursor, lineEnd);
            if (lineBuf.length > 0) {
              lines.push({
                buf: lineBuf,
                lineStartOffset: start + cursor,
                lineEndOffset: start + lineEnd,
              });
            }
            if (nextNewline === -1) break;
            cursor = nextNewline + 1;
          }

          for (let i = lines.length - 1; i >= 0; i -= 1) {
            const line = lines[i];
            const lineBytes = line.buf.length + 1;
            if (scannedBytes + lineBytes > maxScanBytes || scannedLines + 1 > maxScanLines) {
              truncatedByScanLimit = true;
              nextCursor = { file: file.name, offset: line.lineEndOffset };
              stopped = true;
              break;
            }
            scannedBytes += lineBytes;
            scannedLines += 1;

            let rawRecord = null;
            try {
              rawRecord = JSON.parse(line.buf.toString('utf8'));
            } catch {
              continue;
            }
            const record = sanitizeQueriedRecord(rawRecord, readOptions, secretsReady);
            if (record && matchesQuery(record, filters)) {
              items.push(record);
              if (items.length >= limit) {
                if (line.lineStartOffset > 0) {
                  nextCursor = { file: file.name, offset: line.lineStartOffset };
                } else if (fileIndex + 1 < allFiles.length) {
                  nextCursor = { file: allFiles[fileIndex + 1].name, offset: allFiles[fileIndex + 1].size };
                }
                stopped = true;
                break;
              }
            }
          }
          position = start;
        }

        if (!stopped && position === 0 && trailing.length > 0) {
          const lineBytes = trailing.length + 1;
          if (scannedBytes + lineBytes > maxScanBytes || scannedLines + 1 > maxScanLines) {
            truncatedByScanLimit = true;
            nextCursor = { file: file.name, offset: trailing.length };
            stopped = true;
          } else {
            scannedBytes += lineBytes;
            scannedLines += 1;
            let rawRecord = null;
            try {
              rawRecord = JSON.parse(trailing.toString('utf8'));
            } catch {
              rawRecord = null;
            }
            const record = sanitizeQueriedRecord(rawRecord, readOptions, secretsReady);
            if (record && matchesQuery(record, filters)) {
              items.push(record);
              if (items.length >= limit) {
                if (fileIndex + 1 < allFiles.length) {
                  nextCursor = { file: allFiles[fileIndex + 1].name, offset: allFiles[fileIndex + 1].size };
                }
                stopped = true;
              }
            }
          }
        }
      } finally {
        await handle.close().catch(() => {});
      }
    }

    return {
      items,
      nextCursor,
      truncatedByScanLimit,
      scannedBytes,
      scannedLines,
      secretCacheState: secretCacheMode,
    };
  }

  function startBackgroundMaintenance() {
    if (pruneTimer || closed) return;
    void pruneLogs().catch(() => {});
    pruneTimer = setInterval(() => {
      currentSettings();
      evaluateSecretCacheState();
      void pruneLogs().catch(() => {});
    }, pruneIntervalMs);
    pruneTimer.unref?.();
  }

  function close() {
    closed = true;
    clearTimeout(flushTimer);
    flushTimer = undefined;
    clearInterval(pruneTimer);
    pruneTimer = undefined;
    clearSecretWarmupTimer();
    flushSync();
    listeners.clear();
  }

  return {
    log,
    child,
    fatal: (scope, event, msg, extra) => log({ level: 'error', fatal: true, scope, event, msg, ...extra }),
    error: (scope, event, msg, extra) => log({ level: 'error', scope, event, msg, ...extra }),
    warn: (scope, event, msg, extra) => log({ level: 'warn', scope, event, msg, ...extra }),
    info: (scope, event, msg, extra) => log({ level: 'info', scope, event, msg, ...extra }),
    debug: (scope, event, msg, extra) => log({ level: 'debug', scope, event, msg, ...extra }),
    flush,
    flushSync,
    flushPendingSecrets: () => evaluateSecretCacheState(),
    flushExpiredFolds,
    pruneLogs,
    clearLogs,
    queryLogs,
    storageStats,
    protectedActiveFiles,
    startBackgroundMaintenance,
    close,
    setFileEnabled(enabled) { fileEnabled = Boolean(enabled); },
    getSettings: currentSettings,
    saveSettings: (patch) => {
      const saved = writeSettings(patch);
      if (saved.level === 'debug' && Number.isFinite(saved.debugUntil)) {
        const remaining = Math.max(0, Math.min(saved.debugUntil - now(), MAX_DEBUG_DURATION_MS));
        debugMonotonicDeadlineMs = monotonicNowMs() + remaining;
        lastObservedDebugUntil = saved.debugUntil;
      } else {
        debugMonotonicDeadlineMs = null;
        lastObservedDebugUntil = null;
      }
      return saved;
    },
    recent: (limit = maxRingEntries) => ring.slice(-Math.max(0, limit)).map((entry) => entry.record),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getUnreadErrorCount: () => unreadErrorCount,
    markErrorsRead: () => { unreadErrorCount = 0; },
    stats: () => ({
      ringEntries: ring.length,
      ringBytes,
      queueEntries: writeQueue.length,
      queueBytes: writeQueueBytes,
      pendingBeforeSecrets: pendingBeforeSecrets.length,
      pendingBeforeSecretsBytes,
      foldKeys: foldMap.size,
      foldBytes,
      totalTrackedBytes: ringBytes + writeQueueBytes + pendingBeforeSecretsBytes + foldBytes,
      secretCacheState: secretCacheMode,
      unreadErrorCount,
      writeErrorCount,
      lastWriteErrorAt,
      activeFile: activeFileName(),
      dailyBytesWritten,
      normalDailyLimit,
      errorDailyLimit,
      maxDailyBytes,
      dailyQuotaReached: Boolean(dailyQuotaReachedDate && dailyQuotaReachedDate === activeDate),
      dropped: { ...dropped },
      pendingDropped: { ...pendingDropped },
    }),
  };
}

let sharedLogger;

function getAppLogger() {
  if (!sharedLogger) {
    sharedLogger = createAppLogger();
  }
  return sharedLogger;
}

function resetAppLoggerForTests() {
  if (sharedLogger) {
    sharedLogger.close();
    sharedLogger = undefined;
  }
}

module.exports = {
  DEFAULT_DAILY_ERROR_RESERVE_BYTES,
  DEFAULT_DAILY_FATAL_RESERVE_BYTES,
  DEFAULT_FOLD_BYTES,
  DEFAULT_MAX_DAILY_BYTES,
  DEFAULT_MAX_DAILY_FILES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_PENDING_SECRET_BYTES,
  DEFAULT_PENDING_SECRET_ENTRIES,
  DEFAULT_QUEUE_BYTES,
  DEFAULT_QUEUE_ENTRIES,
  DEFAULT_RING_BYTES,
  DEFAULT_RING_ENTRIES,
  DEFAULT_SECRET_WARMUP_TIMEOUT_MS,
  LOG_FILE_PATTERN,
  LOG_LEVELS,
  createAppLogger,
  formatLocalDate,
  getAppLogger,
  logFilename,
  parseLogFilename,
  resetAppLoggerForTests,
  shiftLocalDate,
};
