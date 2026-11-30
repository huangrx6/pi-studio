/**
 * Security gatekeeper for untrusted renderer error/warning log reports.
 *
 * Renderer views and plugin UIs share the renderer boundary, so every incoming
 * payload is treated as untrusted input:
 * - Strict schema + early-abort UTF-8 size/depth/key limits before serialization.
 * - Anti-spoofing scope/event attribution:
 *   - Sandboxed `pi-ext://<extensionId>/...` frames are forcibly attributed to
 *     their frame extensionId (cannot spoof host renderer or another plugin).
 *   - Plugin/extension reports are forced to `scope: 'plugins'` and may only
 *     use `plugin.*` or `extension.*` events.
 *   - Host renderer reports are forced to `scope: 'renderer'` and may only use
 *     `renderer.*` events (never `app`, `crash`, `logger`, `ipc`, or `fatal`).
 * - Per-source rate limiting (isolated per pluginId/extensionId and per host
 *   senderId, with a bounded bucket table + overflow bucket so a single plugin
 *   or rotating fake pluginIds can never starve host logs or other plugins).
 * - Per-source burst deduplication within a short window, bounded in memory.
 */

const {
  MAX_CTX_VALUE_BYTES,
  MAX_ERROR_MESSAGE_BYTES,
  MAX_ERROR_STACK_BYTES,
  MAX_META_VALUE_BYTES,
  MAX_MSG_BYTES,
  normalizeEvent,
  truncateUtf8,
} = require('./log-redaction.cjs');
const { parseExtensionViewUrl } = require('../extensions/extension-view.cjs');

const ALLOWED_RENDERER_LEVELS = Object.freeze(new Set(['error', 'warn']));
const ALLOWED_RENDERER_CTX_KEYS = Object.freeze(new Set([
  'sessionId',
  'pluginId',
  'extensionId',
  'worktreeId',
  'planId',
  'action',
]));

const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
const MAX_INTAKE_PAYLOAD_BYTES = 16 * 1024;
const MAX_INTAKE_DEPTH = 6;
const MAX_INTAKE_NODES = 128;
const MAX_RENDERER_META_KEYS = 8;
const MAX_RENDERER_META_BYTES = 512;

const DEFAULT_RATE_WINDOW_MS = 10_000;
const DEFAULT_MAX_CALLS_PER_WINDOW = 60;
const DEFAULT_MAX_UNIQUE_PER_WINDOW = 20;
const DEFAULT_OVERFLOW_MAX_CALLS_PER_WINDOW = 20;
const DEFAULT_OVERFLOW_MAX_UNIQUE_PER_WINDOW = 8;
const DEFAULT_MAX_PLUGIN_BUCKETS = 128;
const DEFAULT_MAX_HOST_BUCKETS = 32;
const DEFAULT_DEDUPE_WINDOW_MS = 5_000;
const DEFAULT_MAX_DEDUPE_KEYS = 256;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Early-abort UTF-8 byte / depth / node-count bound check on untrusted IPC objects
 * without calling `JSON.stringify` on potentially massive or cyclic inputs.
 */
function inspectPayloadBounds(value, maxBytes = MAX_INTAKE_PAYLOAD_BYTES) {
  let bytes = 0;
  let nodes = 0;
  const active = new WeakSet();

  function walk(current, depth) {
    if (depth > MAX_INTAKE_DEPTH) return 'depth_exceeded';
    nodes += 1;
    if (nodes > MAX_INTAKE_NODES) return 'payload_too_large';
    if (current === null || current === undefined) {
      bytes += 4;
      return bytes > maxBytes ? 'payload_too_large' : null;
    }
    const kind = typeof current;
    if (kind === 'string') {
      bytes += Buffer.byteLength(current, 'utf8') + 2;
      return bytes > maxBytes ? 'payload_too_large' : null;
    }
    if (kind === 'number' || kind === 'boolean') {
      bytes += 8;
      return bytes > maxBytes ? 'payload_too_large' : null;
    }
    if (kind !== 'object') {
      return 'invalid_payload';
    }
    if (active.has(current)) return 'circular_payload';
    active.add(current);
    try {
      if (Array.isArray(current)) {
        bytes += 2;
        if (bytes > maxBytes) return 'payload_too_large';
        for (let i = 0; i < current.length; i += 1) {
          const err = walk(current[i], depth + 1);
          if (err) return err;
        }
        return null;
      }
      if (!isPlainObject(current)) return 'invalid_payload';
      bytes += 2;
      for (const [key, entry] of Object.entries(current)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          return 'invalid_payload';
        }
        bytes += Buffer.byteLength(key, 'utf8') + 4;
        if (bytes > maxBytes) return 'payload_too_large';
        const err = walk(entry, depth + 1);
        if (err) return err;
      }
      return null;
    } finally {
      active.delete(current);
    }
  }

  return walk(value, 0);
}

function normalizeSourceIdentifier(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('..') || !SOURCE_ID_PATTERN.test(trimmed)) return '';
  return trimmed;
}

function isExtensionFrameUrl(frameUrl) {
  return typeof frameUrl === 'string' && /^pi-ext:/i.test(frameUrl.trim());
}

function extractExtensionIdFromFrameUrl(frameUrl) {
  if (!isExtensionFrameUrl(frameUrl)) return '';
  try {
    const parsed = parseExtensionViewUrl(frameUrl.trim());
    return normalizeSourceIdentifier(parsed.extensionId);
  } catch {
    return '';
  }
}

function sanitizeRendererErr(rawErr) {
  if (rawErr === undefined || rawErr === null) return undefined;
  if (typeof rawErr === 'string') {
    const msg = truncateUtf8(rawErr, MAX_ERROR_MESSAGE_BYTES);
    return msg ? { name: 'Error', message: msg } : undefined;
  }
  if (!isPlainObject(rawErr)) return null; // signal schema error
  const name = typeof rawErr.name === 'string' && rawErr.name.trim()
    ? truncateUtf8(rawErr.name.trim(), 64)
    : 'Error';
  const code = typeof rawErr.code === 'string' || typeof rawErr.code === 'number'
    ? String(rawErr.code).trim()
    : '';
  const safeCode = code && code.length <= 64 && !/\s/.test(code) ? code : undefined;
  const message = typeof rawErr.message === 'string'
    ? truncateUtf8(rawErr.message, MAX_ERROR_MESSAGE_BYTES)
    : '';
  const stack = typeof rawErr.stack === 'string' && rawErr.stack.trim()
    ? truncateUtf8(rawErr.stack, MAX_ERROR_STACK_BYTES)
    : undefined;
  return {
    name,
    ...(safeCode ? { code: safeCode } : {}),
    ...(message ? { message } : {}),
    ...(stack ? { stack } : {}),
  };
}

function sanitizeRendererCtx(rawCtx, { pluginId, extensionId }) {
  const out = {};
  if (rawCtx !== undefined && rawCtx !== null) {
    if (!isPlainObject(rawCtx)) return null;
    for (const [key, value] of Object.entries(rawCtx)) {
      if (!ALLOWED_RENDERER_CTX_KEYS.has(key)) continue;
      if (key === 'pluginId' || key === 'extensionId') continue;
      if (typeof value !== 'string') continue;
      const trimmed = truncateUtf8(value.trim(), MAX_CTX_VALUE_BYTES);
      if (trimmed) out[key] = trimmed;
    }
  }
  if (pluginId) out.pluginId = pluginId;
  if (extensionId) out.extensionId = extensionId;
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeRendererMeta(rawMeta) {
  if (rawMeta === undefined || rawMeta === null) return undefined;
  if (!isPlainObject(rawMeta)) return null;
  const out = {};
  let keys = 0;
  for (const [key, value] of Object.entries(rawMeta)) {
    if (keys >= MAX_RENDERER_META_KEYS) break;
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    let clean;
    if (value === null || typeof value === 'boolean') {
      clean = value;
    } else if (typeof value === 'number') {
      clean = Number.isFinite(value) ? value : null;
    } else if (typeof value === 'string') {
      clean = truncateUtf8(value, MAX_META_VALUE_BYTES);
    } else {
      continue;
    }
    out[key] = clean;
    keys += 1;
    if (Buffer.byteLength(JSON.stringify(out), 'utf8') > MAX_RENDERER_META_BYTES) {
      delete out[key];
      break;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function firstStackFrame(stack) {
  if (typeof stack !== 'string' || !stack) return '';
  const lines = stack.split('\n').map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    if (line.startsWith('at ') || line.includes('@')) {
      return line.slice(0, 160);
    }
  }
  return (lines[0] || '').slice(0, 160);
}

function createRendererLogIntake({
  getLogger,
  now = () => Number(process.hrtime.bigint() / 1_000_000n),
  rateWindowMs = DEFAULT_RATE_WINDOW_MS,
  maxCallsPerWindow = DEFAULT_MAX_CALLS_PER_WINDOW,
  maxUniquePerWindow = DEFAULT_MAX_UNIQUE_PER_WINDOW,
  overflowMaxCallsPerWindow = DEFAULT_OVERFLOW_MAX_CALLS_PER_WINDOW,
  overflowMaxUniquePerWindow = DEFAULT_OVERFLOW_MAX_UNIQUE_PER_WINDOW,
  maxPluginBuckets = DEFAULT_MAX_PLUGIN_BUCKETS,
  maxHostBuckets = DEFAULT_MAX_HOST_BUCKETS,
  dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS,
  maxDedupeKeys = DEFAULT_MAX_DEDUPE_KEYS,
} = {}) {
  const pluginBuckets = new Map();
  const hostBuckets = new Map();
  const overflowBucket = {
    windowStart: 0,
    calls: 0,
    unique: 0,
    noticeSentInWindow: false,
  };
  const dedupeMap = new Map();

  function getOrCreateBucket(map, key, maxSize, currentNow, limits) {
    const existing = map.get(key);
    if (existing) {
      // Refresh LRU position.
      map.delete(key);
      map.set(key, existing);
      if (currentNow - existing.windowStart >= rateWindowMs) {
        existing.windowStart = currentNow;
        existing.calls = 0;
        existing.unique = 0;
        existing.noticeSentInWindow = false;
      }
      return { bucket: existing, limits, isOverflow: false };
    }

    // Evict expired buckets first so legitimate plugins are not prematurely forced to overflow.
    if (map.size >= maxSize) {
      for (const [candidateKey, candidate] of map.entries()) {
        if (currentNow - candidate.windowStart >= rateWindowMs) {
          map.delete(candidateKey);
        }
        if (map.size < maxSize) break;
      }
    }

    if (map.size >= maxSize) {
      if (map === pluginBuckets) {
        if (currentNow - overflowBucket.windowStart >= rateWindowMs) {
          overflowBucket.windowStart = currentNow;
          overflowBucket.calls = 0;
          overflowBucket.unique = 0;
          overflowBucket.noticeSentInWindow = false;
        }
        return {
          bucket: overflowBucket,
          limits: {
            maxCalls: overflowMaxCallsPerWindow,
            maxUnique: overflowMaxUniquePerWindow,
          },
          isOverflow: true,
        };
      }
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) map.delete(oldestKey);
    }

    const fresh = {
      windowStart: currentNow,
      calls: 0,
      unique: 0,
      noticeSentInWindow: false,
    };
    map.set(key, fresh);
    return { bucket: fresh, limits, isOverflow: false };
  }

  function pruneDedupe(currentNow) {
    for (const [key, entry] of dedupeMap.entries()) {
      if (currentNow - entry.startedAt >= dedupeWindowMs) {
        dedupeMap.delete(key);
      }
    }
    while (dedupeMap.size > maxDedupeKeys) {
      const oldestKey = dedupeMap.keys().next().value;
      if (oldestKey === undefined) break;
      dedupeMap.delete(oldestKey);
    }
  }

  function emitRateLimitNotice(logger, { sourceKey, isPlugin, pluginId, extensionId, bucket, isOverflow }) {
    if (bucket.noticeSentInWindow) return;
    bucket.noticeSentInWindow = true;
    try {
      logger?.warn?.(
        isPlugin ? 'plugins' : 'renderer',
        isPlugin ? 'plugin.log_rate_limited' : 'renderer.log_rate_limited',
        'Renderer log source exceeded rate limit; suppressing further reports in current window',
        {
          process: 'renderer',
          ctx: {
            ...(pluginId ? { pluginId } : {}),
            ...(extensionId ? { extensionId } : {}),
          },
          meta: {
            source: isOverflow ? 'plugin:__overflow__' : sourceKey,
            windowMs: rateWindowMs,
          },
        },
      );
    } catch {
      // Never throw back to IPC caller.
    }
  }

  function ingest(payload, senderContext = {}) {
    if (!isPlainObject(payload)) {
      return { accepted: false, reason: 'invalid_payload' };
    }
    const boundsError = inspectPayloadBounds(payload);
    if (boundsError) {
      return { accepted: false, reason: boundsError };
    }

    const level = typeof payload.level === 'string' ? payload.level.trim().toLowerCase() : '';
    if (!ALLOWED_RENDERER_LEVELS.has(level)) {
      return { accepted: false, reason: 'invalid_level' };
    }

    // Reject explicit attempts to spoof main-process scopes (e.g., 'app', 'ipc', 'durable').
    if (payload.scope !== undefined) {
      if (typeof payload.scope !== 'string') {
        return { accepted: false, reason: 'invalid_scope' };
      }
      const requestedScope = payload.scope.trim().toLowerCase();
      if (requestedScope && requestedScope !== 'renderer' && requestedScope !== 'plugins') {
        return { accepted: false, reason: 'forbidden_scope' };
      }
    }

    // Determine source identity & attribution.
    // Trusted `senderFrameUrl` (`pi-ext://view/<scope>/<manifestId>/...`) always overrides payload claims.
    const senderFrameIsExt = isExtensionFrameUrl(senderContext.senderFrameUrl);
    const frameExtensionId = extractExtensionIdFromFrameUrl(senderContext.senderFrameUrl);
    if (senderFrameIsExt && !frameExtensionId) {
      return { accepted: false, reason: 'invalid_extension_frame' };
    }
    const rawPluginId = payload.pluginId ?? payload.ctx?.pluginId;
    const rawExtensionId = payload.extensionId ?? payload.ctx?.extensionId;

    if (rawPluginId !== undefined && typeof rawPluginId !== 'string') {
      return { accepted: false, reason: 'invalid_plugin_id' };
    }
    if (rawExtensionId !== undefined && typeof rawExtensionId !== 'string') {
      return { accepted: false, reason: 'invalid_extension_id' };
    }

    const claimedPluginId = rawPluginId ? normalizeSourceIdentifier(rawPluginId) : '';
    const claimedExtensionId = rawExtensionId ? normalizeSourceIdentifier(rawExtensionId) : '';
    if (rawPluginId && !claimedPluginId) {
      return { accepted: false, reason: 'invalid_plugin_id' };
    }
    if (rawExtensionId && !claimedExtensionId) {
      return { accepted: false, reason: 'invalid_extension_id' };
    }

    // If the report originates from a sandboxed extension frame, prevent spoofing another extension.
    const extensionId = frameExtensionId || claimedExtensionId;
    const pluginId = frameExtensionId
      ? (claimedPluginId || '')
      : claimedPluginId;
    const isPlugin = Boolean(frameExtensionId || pluginId || extensionId);

    if (!isPlugin && payload.scope && payload.scope.trim().toLowerCase() === 'plugins') {
      return { accepted: false, reason: 'missing_plugin_id' };
    }

    // Validate `event` against strict prefix allowlist for the resolved source category.
    const rawEvent = typeof payload.event === 'string' ? payload.event.trim() : '';
    const normalizedEvent = normalizeEvent(rawEvent);
    if (!rawEvent || normalizedEvent === 'invalid.event' || normalizedEvent !== rawEvent) {
      return { accepted: false, reason: 'invalid_event' };
    }
    if (isPlugin) {
      if (!normalizedEvent.startsWith('plugin.') && !normalizedEvent.startsWith('extension.')) {
        return { accepted: false, reason: 'forbidden_event' };
      }
    } else if (!normalizedEvent.startsWith('renderer.')) {
      return { accepted: false, reason: 'forbidden_event' };
    }

    const err = sanitizeRendererErr(payload.err);
    if (err === null) {
      return { accepted: false, reason: 'invalid_err' };
    }

    const rawMsg = typeof payload.msg === 'string'
      ? payload.msg.trim()
      : (err?.message || '');
    if (!rawMsg) {
      return { accepted: false, reason: 'invalid_msg' };
    }
    const msg = truncateUtf8(rawMsg, MAX_MSG_BYTES);

    const ctx = sanitizeRendererCtx(payload.ctx, { pluginId, extensionId });
    if (ctx === null) {
      return { accepted: false, reason: 'invalid_ctx' };
    }

    const meta = sanitizeRendererMeta(payload.meta);
    if (meta === null) {
      return { accepted: false, reason: 'invalid_meta' };
    }

    const currentNow = now();
    const senderId = Number.isInteger(senderContext.senderId) && senderContext.senderId >= 0
      ? String(senderContext.senderId)
      : 'default';
    const sourceKey = isPlugin
      ? (pluginId ? `plugin:${pluginId}` : `ext:${extensionId}`)
      : `renderer:${senderId}`;

    const targetMap = isPlugin ? pluginBuckets : hostBuckets;
    const targetMaxSize = isPlugin ? maxPluginBuckets : maxHostBuckets;
    const { bucket, limits, isOverflow } = getOrCreateBucket(
      targetMap,
      sourceKey,
      targetMaxSize,
      currentNow,
      { maxCalls: maxCallsPerWindow, maxUnique: maxUniquePerWindow },
    );

    const logger = typeof getLogger === 'function' ? getLogger() : null;

    // 1. Hard per-source call ceiling protects CPU even against identical-error floods.
    if (bucket.calls >= limits.maxCalls) {
      const retryAfterMs = Math.max(1, rateWindowMs - (currentNow - bucket.windowStart));
      emitRateLimitNotice(logger, { sourceKey, isPlugin, pluginId, extensionId, bucket, isOverflow });
      return { accepted: false, reason: 'rate_limited', retryAfterMs };
    }
    bucket.calls += 1;

    // 2. Per-source burst deduplication (before unique-entry quota so benign duplicate bursts
    //    do not starve distinct errors from the same source).
    const dedupeKey = [
      isOverflow ? 'plugin:__overflow__' : sourceKey,
      level,
      normalizedEvent,
      msg.slice(0, 160),
      err?.name || '',
      err?.code || '',
      firstStackFrame(err?.stack),
    ].join('|');

    let previouslySuppressed = 0;
    const existingDedupe = dedupeMap.get(dedupeKey);
    if (existingDedupe) {
      if (currentNow - existingDedupe.startedAt < dedupeWindowMs) {
        existingDedupe.suppressed += 1;
        // Refresh LRU order.
        dedupeMap.delete(dedupeKey);
        dedupeMap.set(dedupeKey, existingDedupe);
        return {
          accepted: true,
          deduplicated: true,
          suppressedCount: existingDedupe.suppressed,
        };
      }
      previouslySuppressed = existingDedupe.suppressed;
    }

    // 3. Per-source unique-entry ceiling (checked before clearing expired dedupe entry
    //    so a rate-limited retry does not lose `previouslySuppressed`).
    if (bucket.unique >= limits.maxUnique) {
      const retryAfterMs = Math.max(1, rateWindowMs - (currentNow - bucket.windowStart));
      emitRateLimitNotice(logger, { sourceKey, isPlugin, pluginId, extensionId, bucket, isOverflow });
      return { accepted: false, reason: 'rate_limited', retryAfterMs };
    }
    bucket.unique += 1;

    if (existingDedupe) dedupeMap.delete(dedupeKey);

    // Track this fingerprint in bounded dedupeMap.
    if (dedupeMap.size >= maxDedupeKeys) {
      pruneDedupe(currentNow);
    }
    if (dedupeMap.size >= maxDedupeKeys) {
      const oldestKey = dedupeMap.keys().next().value;
      if (oldestKey !== undefined) dedupeMap.delete(oldestKey);
    }
    dedupeMap.set(dedupeKey, { startedAt: currentNow, suppressed: 0 });

    const finalMeta = previouslySuppressed > 0
      ? { ...(meta || {}), deduplicatedCount: previouslySuppressed }
      : meta;

    try {
      logger?.log?.({
        level,
        fatal: false, // Renderer is never allowed to consume the main-process fatal reserve.
        process: 'renderer',
        scope: isPlugin ? 'plugins' : 'renderer',
        event: normalizedEvent,
        msg,
        ...(ctx ? { ctx } : {}),
        ...(finalMeta ? { meta: finalMeta } : {}),
        ...(err ? { err } : {}),
      });
    } catch {
      return { accepted: false, reason: 'logger_error' };
    }

    return {
      accepted: true,
      deduplicated: false,
      scope: isPlugin ? 'plugins' : 'renderer',
      ...(previouslySuppressed > 0 ? { deduplicatedCount: previouslySuppressed } : {}),
    };
  }

  function stats() {
    return {
      pluginBucketCount: pluginBuckets.size,
      hostBucketCount: hostBuckets.size,
      dedupeKeyCount: dedupeMap.size,
      overflowCalls: overflowBucket.calls,
      overflowUnique: overflowBucket.unique,
    };
  }

  function reset() {
    pluginBuckets.clear();
    hostBuckets.clear();
    dedupeMap.clear();
    overflowBucket.windowStart = 0;
    overflowBucket.calls = 0;
    overflowBucket.unique = 0;
    overflowBucket.noticeSentInWindow = false;
  }

  return {
    ingest,
    stats,
    reset,
  };
}

module.exports = {
  ALLOWED_RENDERER_CTX_KEYS,
  ALLOWED_RENDERER_LEVELS,
  DEFAULT_DEDUPE_WINDOW_MS,
  DEFAULT_MAX_CALLS_PER_WINDOW,
  DEFAULT_MAX_DEDUPE_KEYS,
  DEFAULT_MAX_HOST_BUCKETS,
  DEFAULT_MAX_PLUGIN_BUCKETS,
  DEFAULT_MAX_UNIQUE_PER_WINDOW,
  DEFAULT_OVERFLOW_MAX_CALLS_PER_WINDOW,
  DEFAULT_OVERFLOW_MAX_UNIQUE_PER_WINDOW,
  DEFAULT_RATE_WINDOW_MS,
  MAX_INTAKE_DEPTH,
  MAX_INTAKE_NODES,
  MAX_INTAKE_PAYLOAD_BYTES,
  MAX_RENDERER_META_BYTES,
  MAX_RENDERER_META_KEYS,
  createRendererLogIntake,
  extractExtensionIdFromFrameUrl,
  inspectPayloadBounds,
};
