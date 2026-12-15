/**
 * Pure log sanitization, strict allowlist filtering, path anonymization,
 * and UTF-8 byte-bounded serialization for Pi Studio logs and diagnostic exports.
 */

const fs = require('node:fs');
const os = require('node:os');

const LOG_LEVELS = Object.freeze(['error', 'warn', 'info', 'debug']);
const LOG_SCOPES = Object.freeze([
  'app',
  'durable',
  'model',
  'conversation',
  'subagents',
  'permissions',
  'worktree',
  'mcp',
  'plugins',
  'skills',
  'browser',
  'desktop-control',
  'terminal',
  'git',
  'plans',
  'updater',
  'ipc',
  'renderer',
]);

const ALLOWED_CTX_KEYS = Object.freeze(new Set([
  'sessionId',
  'childId',
  'runId',
  'requestId',
  'taskId',
  'channel',
  'pluginId',
  'extensionId',
  'serverName',
  'provider',
  'model',
  'worktreeId',
  'planId',
  'action',
]));

const MAX_LINE_BYTES = 4_096;
const MAX_MSG_BYTES = 512;
const MAX_ERROR_MESSAGE_BYTES = 512;
const MAX_ERROR_STACK_BYTES = 2_048;
const MAX_META_BYTES = 1_536;
const MAX_META_VALUE_BYTES = 256;
const MAX_CTX_VALUE_BYTES = 160;
const MAX_META_KEYS = 24;
const MAX_META_ARRAY_ITEMS = 12;

const SENSITIVE_KEY_PATTERN = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|bearer|token|client[-_]?secret|private[-_]?key|password|passwd|secret|credential|session[-_]?secret)s?$/i;

const SENSITIVE_TEXT_KEY_LIST = 'authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|id[-_ ]?token|auth[-_ ]?token|client[-_ ]?secret|private[-_ ]?key|session[-_ ]?secret|password|passwd|secret|credential';
const sensitiveField = new RegExp(
  '(?:(["\'])(?:' + SENSITIVE_TEXT_KEY_LIST + '|token|bearer)s?\\\\*\\1|\\b(?:' +
  SENSITIVE_TEXT_KEY_LIST + '|token)s?)\\s*[:=]\\s*|--?(?:api[-_]?key|token|secret|password|passwd)(?:=|\\s+)', 'gi',
);

// Each layer of JSON adds one level of escaping. A closing quote has
// 0, 1, 3, ... slashes. Never match only the suffix of an escaped quote.
function quotedEnd(text, start, quote, depth) {
  let slashes = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') { slashes++; continue; }
    if (text[i] === quote && slashes % (2 * (depth + 1)) === depth) return i - depth;
    slashes = 0;
  }
  return text.length; // An incomplete response may end inside the secret.
}

function redactFields(text) {
  // Decode only sensitive JSON keys, leaving ordinary code examples untouched.
  if (text.includes('\\u')) {
    text = text.replace(/(["'])([a-z0-9_\\ -]{1,256})\1(?=\s*[:=])/gi, (original, quote, key) => {
      const decoded = key.replace(/\\+u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      return SENSITIVE_KEY_PATTERN.test(decoded.replace(/\\+$/, '')) ? quote + decoded + quote : original;
    });
  }
  let output = '';
  let cursor = 0;
  sensitiveField.lastIndex = 0;
  for (let match; (match = sensitiveField.exec(text));) {
    let start = sensitiveField.lastIndex;
    if (/authorization\s*[:=]/i.test(match[0])) {
      const scheme = /^(?:Basic|Bearer)[ \t]+/i.exec(text.slice(start, start + 64));
      if (scheme) start += scheme[0].length;
    }
    let i = start;
    while (text[i] === '\\') i++;
    let end;
    if (text[i] === '"' || text[i] === "'") {
      const depth = i - start;
      start = i + 1;
      end = quotedEnd(text, start, text[i], depth);
      sensitiveField.lastIndex = end + depth + 1;
    } else if (text[start] === '[' || text[start] === '{') {
      let nesting = 0;
      for (; i < text.length; i++) {
        if (text[i] === '"' || text[i] === "'") {
          let depth = 0;
          while (text[i - depth - 1] === '\\') depth++;
          i = quotedEnd(text, i + 1, text[i], depth) + depth;
        } else if ('[{'.includes(text[i])) nesting++;
        else if (']}'.includes(text[i]) && --nesting === 0) { i++; break; }
      }
      end = Math.min(i, text.length);
      sensitiveField.lastIndex = end;
    } else {
      end = start;
      const delimiter = match[0].startsWith('-') ? /\s/
        : /[?&]/.test(text[match.index - 1] || '') ? /[\s&#"']/ : /[\s,;'"}\]]/;
      while (end < text.length && !delimiter.test(text[end])) end++;
      sensitiveField.lastIndex = end;
    }
    output += text.slice(cursor, start) + '[REDACTED]';
    cursor = end;
  }
  return output + text.slice(cursor);
}

const SENSITIVE_TEXT_PATTERNS = Object.freeze([
  // Basic auth in URLs: https://user:pass@host -> https://[REDACTED]:[REDACTED]@host
  [/(\bhttps?:\/\/)([^:@\s/]+):([^@\s/]+)@/gi, '$1[REDACTED]:[REDACTED]@'],
  // Authorization Bearer tokens
  [/(\bbearer\s+)[a-z0-9._~+/=-]{10,}/gi, '$1[REDACTED]'],
  // JWT tokens
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]'],
  // Common provider / VCS / SaaS key prefixes
  [/\b(?:sk-[a-z0-9_-]{12,}|sk-ant-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9_]{12,}|github_pat_[a-z0-9_]{12,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/gi, '[REDACTED]'],
  // Sensitive URL query parameters
  [/([?&](?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|secret|key|password|passwd|signature|sig|auth)=)([^&#\s"']+)/gi, '$1[REDACTED]'],
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Truncate a string to at most `maxBytes` UTF-8 bytes without splitting
 * multi-byte UTF-8 sequences or UTF-16 surrogate pairs.
 * Uses pure ASCII `...` (3 bytes) rather than `…` (U+2026) so truncated
 * ASCII stack traces stay V8 SeqOneByteString instead of doubling to UTF-16.
 */
function truncateUtf8(value, maxBytes, suffix = '...') {
  const text = String(value ?? '');
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBytes);
  if (budget === 0) {
    const raw = Buffer.from(suffix, 'utf8');
    return raw.subarray(0, maxBytes).toString('utf8');
  }
  const buffer = Buffer.from(text, 'utf8');
  let end = budget;
  // Walk back past UTF-8 continuation bytes (10xxxxxx).
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  // Verify the lead byte at `end` isn't part of an incomplete sequence before `budget`.
  if (end > 0) {
    let lead = end - 1;
    while (lead > 0 && (buffer[lead] & 0xc0) === 0x80) lead -= 1;
    const first = buffer[lead];
    const seqLen = (first & 0x80) === 0 ? 1
      : (first & 0xe0) === 0xc0 ? 2
        : (first & 0xf0) === 0xe0 ? 3
          : 4;
    if (lead + seqLen > end) end = lead;
  }
  let sliced = buffer.subarray(0, end).toString('utf8');
  // Strip any trailing lone high surrogate just in case.
  if (sliced.length > 0) {
    const lastCode = sliced.charCodeAt(sliced.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      sliced = sliced.slice(0, -1);
    }
  }
  return sliced + suffix;
}

/**
 * Build path matchers for the user's home directory, including `fs.realpathSync`
 * aliases (e.g., macOS `/var` -> `/private/var`) and Windows drive-letter /
 * separator / case variations.
 */
function buildHomeMatchers({ homeDirs, platform = process.platform } = {}) {
  const raw = Array.isArray(homeDirs) && homeDirs.length > 0
    ? homeDirs
    : [os.homedir()];
  const candidates = new Set();
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim().replace(/[\\/]+$/, '');
    if (!trimmed || trimmed === '/' || /^[A-Za-z]:$/.test(trimmed)) continue;
    candidates.add(trimmed);
    try {
      const real = fs.realpathSync(trimmed).replace(/[\\/]+$/, '');
      if (real && real !== '/' && !/^[A-Za-z]:$/.test(real)) candidates.add(real);
    } catch {
      // Directory may not exist in unit tests simulating another OS.
    }
  }

  // Sort longest first so more specific prefixes match before shorter aliases.
  const ordered = [...candidates].sort((left, right) => right.length - left.length);
  const matchers = [];
  for (const home of ordered) {
    const windowsLike = platform === 'win32' || /^[A-Za-z]:[\\/]/.test(home);
    if (windowsLike) {
      // Match both `\` and `/` separators, case-insensitively, at path boundaries.
      const parts = home.split(/[\\/]+/).filter(Boolean).map(escapeRegExp);
      const regex = new RegExp(
        `(?<![A-Za-z0-9_])(?:${parts.join('[\\\\/]+')})(?=$|[\\\\/\\s:'")\\],;])`,
        'gi',
      );
      matchers.push(regex);
    } else {
      const escaped = escapeRegExp(home);
      const flags = platform === 'darwin' ? 'gi' : 'g';
      const regex = new RegExp(
        `(?<![A-Za-z0-9_/-])${escaped}(?=$|[/\\s:'")\\],;])`,
        flags,
      );
      matchers.push(regex);
    }
  }
  return matchers;
}

const DEFAULT_HOME_MATCHERS = buildHomeMatchers();

function anonymizeHomePaths(text, homeMatchers = DEFAULT_HOME_MATCHERS) {
  let result = String(text ?? '');
  for (const matcher of homeMatchers) {
    matcher.lastIndex = 0;
    result = result.replace(matcher, '~');
  }
  return result;
}

function redactSecretValuesInString(text, secretValues) {
  if (!Array.isArray(secretValues) || secretValues.length === 0) return text;
  let result = text;
  const sorted = secretValues
    .filter((value) => typeof value === 'string' && value.length >= 6)
    .sort((left, right) => right.length - left.length);
  for (const secret of sorted) {
    if (result.includes(secret)) {
      result = result.split(secret).join('[REDACTED]');
    }
  }
  return result;
}

function redactString(value, options = {}) {
  let text = String(value ?? '');
  if (!text) return '';
  text = redactSecretValuesInString(text, options.secretValues);
  // Mask structured fields first. URL/flag replacements may otherwise
  // swallow the closing quote and alter where a secret ends.
  text = redactFields(text);
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, replacement);
  }
  text = anonymizeHomePaths(text, options.homeMatchers || DEFAULT_HOME_MATCHERS);
  return text;
}

function sanitizeScalar(value, maxBytes, options) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return truncateUtf8(String(value), maxBytes);
  if (typeof value === 'string') return truncateUtf8(redactString(value, options), maxBytes);
  return undefined;
}

function sanitizeCtx(ctx, options = {}) {
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) return undefined;
  const output = {};
  let count = 0;
  for (const [key, value] of Object.entries(ctx)) {
    if (!ALLOWED_CTX_KEYS.has(key)) continue;
    const clean = sanitizeScalar(value, MAX_CTX_VALUE_BYTES, options);
    if (clean === undefined || clean === '') continue;
    output[key] = clean;
    count += 1;
  }
  return count > 0 ? output : undefined;
}

function sanitizeMeta(meta, options = {}) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const output = {};
  let keys = 0;
  for (const [key, value] of Object.entries(meta)) {
    if (keys >= MAX_META_KEYS) break;
    if (typeof key !== 'string' || !key || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = '[REDACTED]';
      keys += 1;
      continue;
    }
    let clean;
    if (Array.isArray(value)) {
      clean = value
        .slice(0, MAX_META_ARRAY_ITEMS)
        .map((item) => sanitizeScalar(item, MAX_META_VALUE_BYTES, options))
        .filter((item) => item !== undefined);
    } else if (value && typeof value === 'object') {
      clean = '[Object]';
    } else {
      clean = sanitizeScalar(value, MAX_META_VALUE_BYTES, options);
    }
    if (clean === undefined) continue;
    output[key] = clean;
    keys += 1;
    if (Buffer.byteLength(JSON.stringify(output), 'utf8') > MAX_META_BYTES) {
      delete output[key];
      break;
    }
  }
  return Object.keys(output).length > 0 ? output : undefined;
}

function extractHttpStatus(error) {
  if (!error || typeof error !== 'object') return undefined;
  const candidates = [error.status, error.statusCode, error.response?.status];
  for (const candidate of candidates) {
    const number = Number(candidate);
    if (Number.isInteger(number) && number >= 100 && number <= 599) return number;
  }
  return undefined;
}

function extractErrorCode(error) {
  if (!error || typeof error !== 'object') return undefined;
  const raw = error.code ?? error.error?.code ?? error.error?.type ?? error.type;
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const text = String(raw).trim();
  if (!text || text.length > 64 || /\s/.test(text)) return undefined;
  return text;
}

/**
 * Model provider errors often embed request bodies or user prompts verbatim in
 * `error.message`. Preserve only HTTP status and structured error code.
 */
function sanitizeProviderError(error) {
  if (!error) return undefined;
  const name = typeof error === 'object' && typeof error.name === 'string' && error.name.trim()
    ? truncateUtf8(error.name.trim(), 64)
    : 'ProviderError';
  const status = extractHttpStatus(error);
  const code = extractErrorCode(error);
  const parts = ['Provider request failed'];
  if (status !== undefined) parts.push(`(HTTP ${status})`);
  if (code) parts.push(`[${code}]`);
  return {
    name,
    ...(status !== undefined ? { status } : {}),
    ...(code ? { code } : {}),
    message: parts.join(' '),
  };
}

function sanitizeError(error, options = {}) {
  if (!error) return undefined;
  if (options.isProviderError) return sanitizeProviderError(error);
  if (typeof error === 'string') {
    return {
      name: 'Error',
      message: truncateUtf8(redactString(error, options), MAX_ERROR_MESSAGE_BYTES),
    };
  }
  if (typeof error !== 'object') {
    return {
      name: 'Error',
      message: truncateUtf8(redactString(String(error), options), MAX_ERROR_MESSAGE_BYTES),
    };
  }
  const name = typeof error.name === 'string' && error.name.trim()
    ? truncateUtf8(redactString(error.name.trim(), options), 64)
    : 'Error';
  const code = extractErrorCode(error);
  const status = extractHttpStatus(error);
  const message = truncateUtf8(
    redactString(error.message ?? '', options),
    MAX_ERROR_MESSAGE_BYTES,
  );
  const stack = typeof error.stack === 'string' && error.stack.trim()
    ? truncateUtf8(redactString(error.stack, options), MAX_ERROR_STACK_BYTES)
    : undefined;
  return {
    name,
    ...(code ? { code } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(message ? { message } : {}),
    ...(stack ? { stack } : {}),
  };
}

function normalizeLevel(level) {
  return LOG_LEVELS.includes(level) ? level : 'info';
}

function normalizeScope(scope) {
  if (typeof scope !== 'string') return 'app';
  const trimmed = scope.trim().toLowerCase();
  return LOG_SCOPES.includes(trimmed) ? trimmed : 'app';
}

const VALID_EVENT_PATTERN = /^[a-z]+(?:\.[a-z0-9_]+)+$/;
const MAX_EVENT_CHARS = 64;
const INVALID_EVENT_FALLBACK = 'invalid.event';

function normalizeEvent(event) {
  if (typeof event !== 'string') return INVALID_EVENT_FALLBACK;
  const trimmed = event.trim();
  if (!trimmed || !VALID_EVENT_PATTERN.test(trimmed)) return INVALID_EVENT_FALLBACK;
  if (trimmed.length <= MAX_EVENT_CHARS) return trimmed;
  const clipped = trimmed.slice(0, MAX_EVENT_CHARS).replace(/\.+$/, '');
  return VALID_EVENT_PATTERN.test(clipped) ? clipped : INVALID_EVENT_FALLBACK;
}

/**
 * Produce a sanitized, UTF-8 byte-bounded log record and its JSONL line.
 * Guarantees `Buffer.byteLength(line, 'utf8') <= maxLineBytes`.
 */
function formatLogEntry(input = {}, options = {}) {
  const maxLineBytes = Math.max(256, Number(options.maxLineBytes) || MAX_LINE_BYTES);
  const now = Number.isFinite(input.timestamp) ? input.timestamp : Date.now();
  const level = normalizeLevel(input.level);
  const scope = normalizeScope(input.scope);
  const event = normalizeEvent(input.event);
  const proc = input.process === 'renderer' || input.process === 'worker' ? input.process : 'main';
  const msg = truncateUtf8(redactString(input.msg ?? '', options), MAX_MSG_BYTES);
  const ctx = sanitizeCtx(input.ctx, options);
  const meta = sanitizeMeta(input.meta, options);
  const isProviderError = Boolean(input.isProviderError || (scope === 'model' && input.err && extractHttpStatus(input.err) !== undefined));
  const err = input.err ? sanitizeError(input.err, { ...options, isProviderError }) : undefined;
  const repeated = Number.isInteger(input.repeated) && input.repeated > 1 ? input.repeated : undefined;
  const redaction = input.redaction === 'skeleton' ? 'skeleton' : undefined;
  const fatal = input.fatal === true ? true : undefined;

  const record = {
    ts: new Date(now).toISOString(),
    level,
    process: proc,
    scope,
    event,
    msg,
    ...(fatal ? { fatal } : {}),
    ...(redaction ? { redaction } : {}),
    ...(ctx ? { ctx } : {}),
    ...(meta ? { meta } : {}),
    ...(err ? { err } : {}),
    ...(repeated ? { repeated } : {}),
  };

  let line = JSON.stringify(record);
  let bytes = Buffer.byteLength(line, 'utf8');

  if (bytes > maxLineBytes && record.err?.stack) {
    const excess = bytes - maxLineBytes;
    const stackBytes = Buffer.byteLength(record.err.stack, 'utf8');
    if (stackBytes > excess + 32) {
      record.err.stack = truncateUtf8(record.err.stack, stackBytes - excess - 16);
    } else {
      delete record.err.stack;
    }
    line = JSON.stringify(record);
    bytes = Buffer.byteLength(line, 'utf8');
  }
  if (bytes > maxLineBytes && record.meta) {
    delete record.meta;
    line = JSON.stringify(record);
    bytes = Buffer.byteLength(line, 'utf8');
  }
  if (bytes > maxLineBytes && record.err?.message) {
    const excess = bytes - maxLineBytes;
    const msgBytes = Buffer.byteLength(record.err.message, 'utf8');
    record.err.message = truncateUtf8(record.err.message, Math.max(0, msgBytes - excess - 16));
    line = JSON.stringify(record);
    bytes = Buffer.byteLength(line, 'utf8');
  }
  if (bytes > maxLineBytes && record.msg) {
    const excess = bytes - maxLineBytes;
    const msgBytes = Buffer.byteLength(record.msg, 'utf8');
    record.msg = truncateUtf8(record.msg, Math.max(0, msgBytes - excess - 16));
    line = JSON.stringify(record);
    bytes = Buffer.byteLength(line, 'utf8');
  }
  if (bytes > maxLineBytes && record.ctx) {
    delete record.ctx;
    line = JSON.stringify(record);
    bytes = Buffer.byteLength(line, 'utf8');
  }

  return { record, line, bytes };
}

/**
 * Second-pass deep redaction for diagnostic exports (Phase 3), guaranteeing
 * that even manually edited or legacy log lines never leak credentials or home paths.
 */
function redactExportValue(value, options = {}, depth = 0, seen = new WeakSet()) {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return redactString(value, options);
  if (depth >= 12 || typeof value !== 'object') return undefined;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    const result = value
      .map((item) => redactExportValue(item, options, depth + 1, seen))
      .filter((item) => item !== undefined);
    seen.delete(value);
    return result;
  }
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = '[REDACTED]';
      continue;
    }
    const clean = redactExportValue(item, options, depth + 1, seen);
    if (clean !== undefined) output[key] = clean;
  }
  seen.delete(value);
  return output;
}

module.exports = {
  ALLOWED_CTX_KEYS,
  LOG_LEVELS,
  LOG_SCOPES,
  MAX_CTX_VALUE_BYTES,
  MAX_ERROR_MESSAGE_BYTES,
  MAX_ERROR_STACK_BYTES,
  MAX_LINE_BYTES,
  MAX_META_ARRAY_ITEMS,
  MAX_META_BYTES,
  MAX_META_KEYS,
  MAX_META_VALUE_BYTES,
  MAX_MSG_BYTES,
  anonymizeHomePaths,
  buildHomeMatchers,
  formatLogEntry,
  normalizeEvent,
  normalizeLevel,
  normalizeScope,
  redactExportValue,
  redactString,
  sanitizeCtx,
  sanitizeError,
  sanitizeMeta,
  sanitizeProviderError,
  truncateUtf8,
};
