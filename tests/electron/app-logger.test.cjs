const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

installElectronSafeStorage(test);

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-app-logger-'));
process.env.PI_STUDIO_USER_DATA = path.join(temporary, 'studio-home');
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { logsDirectory } = require('../../electron/main/core/studio-paths.cjs');
const {
  clearSecretRedactionCache,
  getCachedSecretValues,
  isSecretRedactionCacheReady,
  refreshSecretRedactionCache,
  removeSecret,
  writeSecret,
} = require('../../electron/main/domains/secrets/secret-vault.cjs');
const {
  DEFAULT_LOGGING_SETTINGS,
  MAX_DEBUG_DURATION_MS,
  getLoggingSettings,
  normalizeLoggingSettings,
  saveLoggingSettings,
} = require('../../electron/main/core/app-settings.cjs');
const {
  MAX_ERROR_MESSAGE_BYTES,
  MAX_LINE_BYTES,
  anonymizeHomePaths,
  buildHomeMatchers,
  formatLogEntry,
  normalizeEvent,
  redactExportValue,
  sanitizeProviderError,
  truncateUtf8,
} = require('../../electron/main/domains/logs/log-redaction.cjs');
const {
  createAppLogger,
  formatLocalDate,
  parseLogFilename,
} = require('../../electron/main/domains/logs/app-logger.cjs');

test.before(async () => {
  await refreshSecretRedactionCache();
});

test.after(() => {
  clearSecretRedactionCache();
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

function freshDir(label) {
  const dir = path.join(temporary, `${label}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('logsDirectory resolves under studio data directory', () => {
  assert.equal(logsDirectory(), path.join(process.env.PI_STUDIO_USER_DATA, 'logs'));
});

test('local date filenames align with Asia/Shanghai, UTC, and America/Los_Angeles while ts remains UTC', async () => {
  const instant = Date.parse('2026-11-29T20:30:12.418Z');
  assert.equal(formatLocalDate(instant, 'Asia/Shanghai'), '2026-11-30');
  assert.equal(formatLocalDate(instant, 'UTC'), '2026-11-29');
  assert.equal(formatLocalDate(instant, 'America/Los_Angeles'), '2026-11-29');

  // Crossing local midnight in Asia/Shanghai (15:59Z -> 16:01Z) rolls to next day's file.
  let clock = Date.parse('2026-11-29T15:59:30.000Z');
  const dir = freshDir('tz-shanghai');
  const logger = createAppLogger({
    logsDir: dir,
    now: () => clock,
    timeZone: 'Asia/Shanghai',
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  try {
    logger.info('app', 'tz.before_midnight', 'Before local midnight');
    clock = Date.parse('2026-11-29T16:01:00.000Z');
    logger.info('app', 'tz.after_midnight', 'After local midnight');
    await logger.flush();

    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort();
    assert.deepEqual(files, ['app-2026-11-29.jsonl', 'app-2026-11-30.jsonl']);
    const afterLine = JSON.parse(fs.readFileSync(path.join(dir, 'app-2026-11-30.jsonl'), 'utf8').trim());
    assert.equal(afterLine.ts, '2026-11-29T16:01:00.000Z');
  } finally {
    logger.close();
  }

  // America/Los_Angeles crossing local midnight (07:59Z -> 08:01Z next UTC day).
  const laDir = freshDir('tz-la');
  let laClock = Date.parse('2026-11-30T07:59:00.000Z');
  const laLogger = createAppLogger({
    logsDir: laDir,
    now: () => laClock,
    timeZone: 'America/Los_Angeles',
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  try {
    laLogger.info('app', 'tz.la_before', 'LA before midnight');
    laClock = Date.parse('2026-11-30T08:01:00.000Z');
    laLogger.info('app', 'tz.la_after', 'LA after midnight');
    await laLogger.flush();
    assert.deepEqual(fs.readdirSync(laDir).filter((name) => name.endsWith('.jsonl')).sort(), [
      'app-2026-11-29.jsonl',
      'app-2026-11-30.jsonl',
    ]);
  } finally {
    laLogger.close();
  }
});

test('redaction enforces ctx allowlist, provider error stripping, secret scrubbing, home realpath + Windows anonymization, and UTF-8 truncation', () => {
  const realHome = path.join(temporary, 'real-home-dir');
  const symlinkHome = path.join(temporary, 'link-home-dir');
  fs.mkdirSync(realHome, { recursive: true });
  fs.symlinkSync(realHome, symlinkHome, 'dir');

  const posixMatchers = buildHomeMatchers({ homeDirs: [symlinkHome], platform: 'darwin' });
  const realResolved = fs.realpathSync(realHome);
  const stackSample = `Error: boom\n  at run (${symlinkHome}/project/a.js:10:2)\n  at exec (${realResolved}/project/b.js:20:4)`;
  const anonymizedPosix = anonymizeHomePaths(stackSample, posixMatchers);
  assert.ok(!anonymizedPosix.includes(symlinkHome));
  assert.ok(!anonymizedPosix.includes(realResolved));
  assert.match(anonymizedPosix, /~\/project\/a\.js:10:2/);
  assert.match(anonymizedPosix, /~\/project\/b\.js:20:4/);

  const winMatchers = buildHomeMatchers({ homeDirs: ['C:\\Users\\Alice'], platform: 'win32' });
  const winText = 'at C:\\Users\\Alice\\repo\\app.js and c:/users/alice/docs/note.md but keep C:\\Users\\Alice2\\keep.js';
  const anonymizedWin = anonymizeHomePaths(winText, winMatchers);
  assert.ok(!/Users\\Alice\\/i.test(anonymizedWin));
  assert.ok(!/users\/alice\//i.test(anonymizedWin));
  assert.ok(anonymizedWin.includes('~\\repo\\app.js'));
  assert.ok(anonymizedWin.includes('~/docs/note.md'));
  assert.ok(anonymizedWin.includes('C:\\Users\\Alice2\\keep.js'));

  const hugeErr = new Error(
    `Request to https://admin:superpass@api.example.com/v1?token=secretQuery123 failed with Bearer tok_abcdefgh123456 and sk-1234567890abcdef and MY_VAULT_SECRET_999 ${'中文错误内容'.repeat(200)}`,
  );
  hugeErr.stack = stackSample;

  const formatted = formatLogEntry({
    level: 'error',
    scope: 'mcp',
    event: 'mcp.call_failed',
    msg: 'MCP request failed with sk-abcdef1234567890',
    ctx: {
      sessionId: 'sess-1',
      serverName: 'github',
      rawPrompt: 'MUST_BE_STRIPPED',
      apiKey: 'MUST_BE_STRIPPED',
    },
    meta: {
      attempt: 2,
      token: 'should-redact',
      nested: { huge: 'body' },
      url: 'https://host.invalid/path?api_key=abc123456',
    },
    err: hugeErr,
  }, {
    secretValues: ['MY_VAULT_SECRET_999'],
    homeMatchers: posixMatchers,
  });

  assert.equal(formatted.record.ctx.sessionId, 'sess-1');
  assert.equal(formatted.record.ctx.serverName, 'github');
  assert.equal(formatted.record.ctx.rawPrompt, undefined);
  assert.equal(formatted.record.ctx.apiKey, undefined);
  assert.equal(formatted.record.meta.token, '[REDACTED]');
  assert.equal(formatted.record.meta.nested, '[Object]');
  assert.ok(!formatted.line.includes('superpass'));
  assert.ok(!formatted.line.includes('secretQuery123'));
  assert.ok(!formatted.line.includes('tok_abcdefgh123456'));
  assert.ok(!formatted.line.includes('sk-1234567890abcdef'));
  assert.ok(!formatted.line.includes('sk-abcdef1234567890'));
  assert.ok(!formatted.line.includes('MY_VAULT_SECRET_999'));
  assert.ok(!formatted.line.includes(symlinkHome));
  assert.ok(!formatted.line.includes(realResolved));
  assert.ok(Buffer.byteLength(formatted.record.err.message, 'utf8') <= MAX_ERROR_MESSAGE_BYTES);
  assert.ok(Buffer.byteLength(formatted.line, 'utf8') <= MAX_LINE_BYTES);
  assert.ok(!formatted.record.err.message.includes('\uFFFD'));

  const providerErr = Object.assign(new Error('Invalid prompt: "secret user prompt text here"'), {
    status: 429,
    code: 'rate_limit_exceeded',
  });
  const sanitizedProvider = sanitizeProviderError(providerErr);
  assert.equal(sanitizedProvider.status, 429);
  assert.equal(sanitizedProvider.code, 'rate_limit_exceeded');
  assert.ok(!sanitizedProvider.message.includes('secret user prompt'));

  const modelEntry = formatLogEntry({
    level: 'error',
    scope: 'model',
    event: 'model.request_failed',
    msg: 'Provider returned an error',
    err: providerErr,
  });
  assert.equal(modelEntry.record.err.status, 429);
  assert.equal(modelEntry.record.err.code, 'rate_limit_exceeded');
  assert.ok(!modelEntry.line.includes('secret user prompt'));

  const mixed = '🚀日志测试'.repeat(30);
  for (const limit of [7, 10, 15, 21, 50]) {
    const cut = truncateUtf8(mixed, limit);
    assert.ok(Buffer.byteLength(cut, 'utf8') <= limit);
    assert.ok(!cut.includes('\uFFFD'));
  }

  const exported = redactExportValue(
    { note: `Leaked Bearer abcdefgh123456 at ${realResolved}/file.txt`, password: 'raw' },
    { homeMatchers: posixMatchers },
  );
  assert.equal(exported.password, '[REDACTED]');
  assert.ok(!exported.note.includes('abcdefgh123456'));
  assert.ok(!exported.note.includes(realResolved));
});

test('event format validation rejects interpolated user input in both normal and fail-closed skeleton logs', async () => {
  assert.equal(normalizeEvent('mcp.connect_failed'), 'mcp.connect_failed');
  assert.equal(normalizeEvent('mcp.Bearer sk-secret-999'), 'invalid.event');
  assert.equal(normalizeEvent('app.用户敏感输入'), 'invalid.event');
  assert.equal(normalizeEvent('singleword'), 'invalid.event');
  assert.equal(normalizeEvent('APP.UPPER'), 'invalid.event');
  assert.equal(normalizeEvent(''), 'invalid.event');
  const longValid = `mcp.${'a'.repeat(100)}`;
  const normalizedLong = normalizeEvent(longValid);
  assert.equal(normalizedLong.length, 64);
  assert.match(normalizedLong, /^[a-z]+(?:\.[a-z0-9_]+)+$/);

  // Verify skeleton mode (pre-warmup crash) cannot leak raw text through event names.
  const dir = freshDir('event-validation-skeleton');
  const logger = createAppLogger({
    logsDir: dir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    isSecretCacheReady: () => false,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  try {
    logger.error('mcp', 'mcp.Bearer sk-live-secret-leak', 'Raw msg sk-live-secret-leak');
    logger.error('app', 'app.Path/Users/alice/secret', 'Raw path');
    logger.flushSync();
    const raw = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8');
    assert.ok(!raw.includes('sk-live-secret-leak'));
    assert.ok(!raw.includes('/Users/alice/secret'));
    const lines = raw.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    for (const line of lines) {
      assert.equal(line.event, 'invalid.event');
      assert.equal(line.redaction, 'skeleton');
      assert.equal(line.msg, '');
    }
  } finally {
    logger.close();
  }
});

test('logging settings persist retention and clamp debugUntil against clock rollback', () => {
  const base = Date.UTC(2026, 10, 29, 12, 0, 0);
  assert.deepEqual(getLoggingSettings({ now: base }), DEFAULT_LOGGING_SETTINGS);

  const enabled = saveLoggingSettings({ debugEnabled: true, retentionDays: 7, maxTotalMb: 250 }, { now: base });
  assert.equal(enabled.level, 'debug');
  assert.equal(enabled.debugUntil, base + MAX_DEBUG_DURATION_MS);
  assert.equal(enabled.retentionDays, 7);
  assert.equal(enabled.maxTotalMb, 250);

  const rolledBack = base - 2 * 60 * 60_000;
  const clamped = getLoggingSettings({ now: rolledBack });
  assert.equal(clamped.level, 'debug');
  assert.equal(clamped.debugUntil, rolledBack + MAX_DEBUG_DURATION_MS);

  const expired = getLoggingSettings({ now: base + MAX_DEBUG_DURATION_MS + 1 });
  assert.equal(expired.level, 'info');
  assert.equal(expired.debugUntil, null);

  assert.throws(() => saveLoggingSettings({ retentionDays: 3 }, { now: base }), /保留天数/);
  assert.throws(() => saveLoggingSettings({ maxTotalMb: 999 }, { now: base }), /总容量/);
  assert.equal(normalizeLoggingSettings({ retentionDays: 3, maxTotalMb: 999 }, { now: base, strict: false }).retentionDays, 14);
});

test('single-writer sequential files enforce 0700/0600 modes, rotate by size, resume on restart, and prune by age and total size', async () => {
  const dir = freshDir('rotation-prune');
  const clock = Date.parse('2026-11-29T10:00:00.000Z');
  const settings = { level: 'info', debugUntil: null, retentionDays: 7, maxTotalMb: 1 };

  const logger = createAppLogger({
    logsDir: dir,
    now: () => clock,
    timeZone: 'UTC',
    maxFileBytes: 1_024,
    maxDailyBytes: 4_096,
    dailyErrorReserveBytes: 512,
    dailyFatalReserveBytes: 128,
    maxDailyFiles: 4,
    foldWindowMs: 0,
    getSettings: () => settings,
  });

  try {
    for (let i = 0; i < 20; i += 1) {
      logger.info('app', 'rot.test', `Entry number ${i} ${'x'.repeat(120)}`);
    }
    await logger.flush();

    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort();
    assert.ok(files.length >= 2 && files.length <= 4, `expected rotated files, got ${files}`);
    assert.ok(files.includes('app-2026-11-29.jsonl'));
    assert.ok(files.includes('app-2026-11-29.1.jsonl'));

    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(path.join(dir, files[0])).mode & 0o777, 0o600);
    }

    // Seed old files for age & total-size pruning tests.
    const oldFile = path.join(dir, 'app-2026-11-10.jsonl');
    const recentLargeA = path.join(dir, 'app-2026-11-25.jsonl');
    const recentLargeB = path.join(dir, 'app-2026-11-26.jsonl');
    fs.writeFileSync(oldFile, `${'a'.repeat(500)}\n`);
    fs.writeFileSync(recentLargeA, `${'b'.repeat(700 * 1024)}\n`);
    fs.writeFileSync(recentLargeB, `${'c'.repeat(700 * 1024)}\n`);

    const pruned = await logger.pruneLogs({ nowMs: clock, retentionDays: 7, maxTotalMb: 1 });
    assert.ok(pruned.removed.includes('app-2026-11-10.jsonl'), 'expired file must be deleted');
    assert.ok(pruned.removed.includes('app-2026-11-25.jsonl'), 'oldest large file must be evicted for total size cap');
    assert.ok(fs.existsSync(recentLargeB), 'newer file within remaining budget should survive');
    assert.ok(pruned.remainingBytes <= 1024 * 1024);
  } finally {
    logger.close();
  }

  // Restarting on the same day resumes appending without overwriting earlier files.
  const resumed = createAppLogger({
    logsDir: dir,
    now: () => clock + 1_000,
    timeZone: 'UTC',
    maxFileBytes: 10_000,
    maxDailyBytes: 50_000,
    foldWindowMs: 0,
    getSettings: () => settings,
  });
  try {
    resumed.info('app', 'rot.resumed', 'Resumed after restart');
    await resumed.flush();
    const res = await resumed.queryLogs({ days: 1, limit: 10 });
    assert.equal(res.items[0].event, 'rot.resumed');
  } finally {
    resumed.close();
  }
});

test('3-tier daily quota stops non-errors at normalDailyLimit, stops ordinary errors at errorDailyLimit, and preserves fatal crashes in dedicated reserve', async () => {
  const dir = freshDir('three-tier-quota');
  const clock = Date.parse('2026-11-29T12:00:00.000Z');
  // Unified 6_000 B exact daily budget:
  // - normal: 0 .. 4_000 B
  // - error-only: 4_000 .. 5_200 B (1_200 B)
  // - fatal-only: 5_200 .. 6_000 B (800 B dedicated to fatal crashes)
  const logger = createAppLogger({
    logsDir: dir,
    now: () => clock,
    timeZone: 'UTC',
    maxFileBytes: 10_000,
    maxDailyBytes: 6_000,
    dailyErrorReserveBytes: 2_000,
    dailyFatalReserveBytes: 800,
    foldWindowMs: 0,
    isSecretCacheReady: () => true,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  try {
    // Tier 1: fill past 4_000 B normalDailyLimit.
    for (let i = 0; i < 20; i += 1) {
      logger.info('app', 'tier.info', `Normal info ${i} ${'i'.repeat(180)}`);
    }
    logger.warn('app', 'tier.warn_dropped', 'Post-quota warn must be dropped');
    // Tier 2: flood ordinary errors until 5_200 B errorDailyLimit is completely exhausted.
    for (let i = 0; i < 15; i += 1) {
      logger.error('app', 'tier.error_storm', `Error storm ${i} ${'e'.repeat(180)}`);
    }
    logger.error('app', 'tier.error_exhausted', 'Ordinary error after errorDailyLimit must be dropped');
    await logger.flush();

    // Tier 3: fatal crash MUST still be persisted inside the dedicated 800 B fatal reserve!
    logger.fatal('app', 'crash.uncaught_exception', 'Fatal process crash preserved');
    logger.flushSync();

    const filePath = path.join(dir, 'app-2026-11-29.jsonl');
    const totalBytes = fs.statSync(filePath).size;
    const records = fs.readFileSync(filePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

    assert.ok(records.some((r) => r.event === 'logger.quota_reached'), 'must emit logger.quota_reached at normalDailyLimit');
    assert.ok(!records.some((r) => r.event === 'tier.warn_dropped'), 'warn after normalDailyLimit must be dropped');
    assert.ok(records.some((r) => r.event === 'tier.error_storm'), 'errors within error reserve must be persisted');
    assert.ok(!records.some((r) => r.event === 'tier.error_exhausted'), 'ordinary error past errorDailyLimit must be dropped');
    const fatalRec = records.find((r) => r.event === 'crash.uncaught_exception');
    assert.ok(fatalRec, 'fatal crash must still persist inside dedicated fatal reserve');
    assert.equal(fatalRec.fatal, true);
    assert.ok(totalBytes <= 6_000, `total daily bytes (${totalBytes}) must stay strictly <= 6_000 B`);
  } finally {
    logger.close();
  }
});

test('spam folding scopes by context and write-queue overflow degrades debug/info before collapsing errors', async () => {
  const dir = freshDir('fold-overflow');
  let clock = Date.parse('2026-11-29T12:00:00.000Z');
  const logger = createAppLogger({
    logsDir: dir,
    now: () => clock,
    timeZone: 'UTC',
    foldWindowMs: 5_000,
    foldThreshold: 2,
    getSettings: () => ({ level: 'debug', debugUntil: clock + 60_000, retentionDays: 14, maxTotalMb: 100 }),
  });

  try {
    for (let i = 0; i < 7; i += 1) {
      logger.error('mcp', 'mcp.timeout', 'Request timed out', { ctx: { sessionId: 'sess-A', serverName: 'docs' } });
    }
    for (let i = 0; i < 2; i += 1) {
      logger.error('mcp', 'mcp.timeout', 'Request timed out', { ctx: { sessionId: 'sess-B', serverName: 'docs' } });
    }
    clock += 6_000;
    logger.flushExpiredFolds(clock);
    await logger.flush();

    const result = await logger.queryLogs({ days: 1, limit: 50 });
    const sessA = result.items.filter((item) => item.ctx?.sessionId === 'sess-A');
    const sessB = result.items.filter((item) => item.ctx?.sessionId === 'sess-B');
    assert.equal(sessA.length, 3);
    assert.equal(sessA[0].repeated, 5);
    assert.equal(sessB.length, 2);
  } finally {
    logger.close();
  }

  const overflowDir = freshDir('queue-overflow');
  const burstLogger = createAppLogger({
    logsDir: overflowDir,
    now: () => clock,
    timeZone: 'UTC',
    foldWindowMs: 0,
    maxQueueEntries: 8,
    maxErrorQueueEntries: 4,
    batchSize: 100,
    flushIntervalMs: 60_000,
    getSettings: () => ({ level: 'debug', debugUntil: clock + 60_000, retentionDays: 14, maxTotalMb: 100 }),
  });
  try {
    for (let i = 0; i < 4; i += 1) burstLogger.debug('app', `d.${i}`, `debug ${i}`);
    for (let i = 0; i < 4; i += 1) burstLogger.info('app', `i.${i}`, `info ${i}`);
    for (let i = 0; i < 4; i += 1) burstLogger.error('app', `e.${i}`, `error ${i}`);
    assert.equal(burstLogger.stats().dropped.debug, 4);
    assert.equal(burstLogger.stats().dropped.info, 0);

    for (let i = 4; i < 8; i += 1) burstLogger.error('app', `e.${i}`, `error ${i}`);
    assert.equal(burstLogger.stats().dropped.info, 4);
    assert.equal(burstLogger.stats().dropped.error, 0);

    burstLogger.error('app', 'e.0', 'error 0');
    assert.equal(burstLogger.stats().dropped.error, 0);

    burstLogger.error('app', 'e.extra1', 'error extra 1');
    burstLogger.error('app', 'e.extra2', 'error extra 2');
    assert.equal(burstLogger.stats().dropped.error, 2);

    await burstLogger.flush();
    await burstLogger.flush();
    const entries = await burstLogger.queryLogs({ days: 1, limit: 50 });
    const overflow = entries.items.find((item) => item.event === 'logger.overflow');
    assert.ok(overflow, 'expected logger.overflow summary after queue drain');
    assert.equal(overflow.meta.debug, 4);
    assert.equal(overflow.meta.info, 4);
    assert.equal(overflow.meta.error, 2);
  } finally {
    burstLogger.close();
  }
});

test('byte-offset cursor pagination returns every rotated entry in exact reverse order including scan-limit resume', async () => {
  const dir = freshDir('pagination');
  const clock = Date.parse('2026-11-29T12:00:00.000Z');
  const logger = createAppLogger({
    logsDir: dir,
    now: () => clock,
    timeZone: 'UTC',
    maxFileBytes: 4_096,
    maxDailyFiles: 8,
    foldWindowMs: 0,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  try {
    const total = 85;
    for (let i = 0; i < total; i += 1) {
      logger.info('conversation', 'conv.step', `Step ${String(i).padStart(3, '0')} 中文内容`, {
        timestamp: clock + i * 10,
        ctx: { sessionId: i % 2 === 0 ? 'even' : 'odd' },
      });
    }
    await logger.flush();

    const collected = [];
    let cursor = null;
    for (let page = 0; page < 20; page += 1) {
      const result = await logger.queryLogs({ days: 1, limit: 17, cursor });
      collected.push(...result.items);
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    assert.equal(collected.length, total);
    assert.deepEqual(
      collected.map((item) => item.msg),
      Array.from({ length: total }, (_, idx) => `Step ${String(total - 1 - idx).padStart(3, '0')} 中文内容`),
    );

    const scanned = [];
    let scanCursor = null;
    let sawTruncation = false;
    for (let page = 0; page < 30; page += 1) {
      const result = await logger.queryLogs({ days: 1, limit: 100, maxScanLines: 15, cursor: scanCursor });
      if (result.truncatedByScanLimit) sawTruncation = true;
      scanned.push(...result.items);
      scanCursor = result.nextCursor;
      if (!scanCursor) break;
    }
    assert.equal(sawTruncation, true);
    assert.equal(scanned.length, total);
  } finally {
    logger.close();
  }
});

test('disk write failures degrade gracefully and pruneLogs protects active file, warns quota_protected, and retries EBUSY', async () => {
  const blocker = path.join(temporary, 'not-a-directory');
  fs.writeFileSync(blocker, 'file');
  const degraded = createAppLogger({
    logsDir: blocker,
    foldWindowMs: 0,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  try {
    assert.doesNotThrow(() => {
      degraded.error('app', 'disk.fail_probe', 'Should survive disk failure');
    });
    await degraded.flush();
    assert.ok(degraded.stats().writeErrorCount >= 1);
    assert.equal(degraded.recent().length, 1);
    assert.equal(degraded.getUnreadErrorCount(), 1);
    degraded.markErrorsRead();
    assert.equal(degraded.getUnreadErrorCount(), 0);
  } finally {
    degraded.close();
  }

  // Active file protection + quota_protected + EBUSY retry on next prune cycle.
  const dir = freshDir('prune-busy');
  const clock = Date.parse('2026-11-29T12:00:00.000Z');
  const busyFile = path.join(dir, 'app-2026-11-01.jsonl');
  const oldEvictable = path.join(dir, 'app-2026-11-02.jsonl');
  fs.writeFileSync(busyFile, `${'L'.repeat(1200 * 1024)}\n`);
  fs.writeFileSync(oldEvictable, `${'E'.repeat(100 * 1024)}\n`);

  let locked = true;
  const logger = createAppLogger({
    logsDir: dir,
    now: () => clock,
    timeZone: 'UTC',
    fsAsync: {
      ...fs.promises,
      unlink: async (target) => {
        if (target === busyFile && locked) {
          const err = new Error('resource busy');
          err.code = 'EBUSY';
          throw err;
        }
        return fs.promises.unlink(target);
      },
    },
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS, maxTotalMb: 1 }),
  });
  try {
    logger.info('app', 'active.entry', 'Keep active file');
    await logger.flush();
    const firstPass = await logger.pruneLogs({ nowMs: clock, retentionDays: 7, maxTotalMb: 1 });
    assert.equal(firstPass.busySkippedCount, 1);
    assert.equal(firstPass.removed.includes('app-2026-11-02.jsonl'), true);
    assert.ok(fs.existsSync(busyFile));
    assert.ok(fs.existsSync(path.join(dir, 'app-2026-11-29.jsonl')));
    assert.ok(logger.recent().some((entry) => entry.event === 'logger.quota_protected'));

    locked = false;
    const secondPass = await logger.pruneLogs({ nowMs: clock, retentionDays: 7, maxTotalMb: 1 });
    assert.equal(secondPass.removed.includes('app-2026-11-01.jsonl'), true);
    assert.ok(!fs.existsSync(busyFile));
  } finally {
    logger.close();
  }
});

test('real secret-vault cache is fail-closed before warmup, redacts after warmup, invalidates on removal, and strips free text on pre-warmup crash', async () => {
  const dir = freshDir('real-vault');
  const secretValue = 'REAL_VAULT_SECRET_TOKEN_778899';
  await writeSecret({ name: 'LOG_CACHE_PROBE', value: secretValue });
  clearSecretRedactionCache();
  assert.equal(isSecretRedactionCacheReady(), false);

  const logger = createAppLogger({
    logsDir: dir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    foldWindowMs: 0,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  try {
    logger.error('model', 'secret.before_warmup', `Early error with ${secretValue}`, {
      meta: { detail: `nested ${secretValue}` },
    });
    await logger.flush();
    assert.equal(logger.stats().pendingBeforeSecrets, 1);
    assert.equal(fs.readdirSync(dir).length, 0);

    await refreshSecretRedactionCache();
    assert.equal(isSecretRedactionCacheReady(), true);
    assert.ok(getCachedSecretValues().includes(secretValue));

    logger.flushPendingSecrets();
    await logger.flush();

    const filePath = path.join(dir, 'app-2026-11-29.jsonl');
    const rawAfterWarmup = fs.readFileSync(filePath, 'utf8');
    assert.ok(!rawAfterWarmup.includes(secretValue));
    assert.ok(rawAfterWarmup.includes('[REDACTED]'));

    removeSecret('LOG_CACHE_PROBE');
    assert.ok(!getCachedSecretValues().includes(secretValue));
  } finally {
    logger.close();
  }

  // Early crash before secret cache warms: flushSync writes fail-closed skeleton only.
  const crashDir = freshDir('early-crash');
  clearSecretRedactionCache();
  const crashLogger = createAppLogger({
    logsDir: crashDir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    foldWindowMs: 0,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  try {
    crashLogger.fatal('app', 'boot.early_crash', `Crash containing ${secretValue}`, {
      meta: { secret: secretValue },
    });
    crashLogger.flushSync();
    const rawCrash = fs.readFileSync(path.join(crashDir, 'app-2026-11-29.jsonl'), 'utf8');
    assert.ok(!rawCrash.includes(secretValue));
    const parsed = JSON.parse(rawCrash.trim());
    assert.equal(parsed.event, 'boot.early_crash');
    assert.equal(parsed.fatal, true);
    assert.equal(parsed.redaction, 'skeleton');
    assert.equal(parsed.msg, '');
    assert.equal(parsed.ctx, undefined);
    assert.equal(parsed.meta, undefined);
    assert.equal(parsed.err, undefined);
  } finally {
    crashLogger.close();
    try { removeSecret('LOG_CACHE_PROBE'); } catch { /* already removed */ }
    await refreshSecretRedactionCache();
  }
});

test('standalone unref timer transitions secretCacheState to slow (not failed) with zero new log calls and recovers when cache warms after timeout', async () => {
  const dir = freshDir('warmup-idle-timer');
  const observed = [];
  let ready = false;
  const logger = createAppLogger({
    logsDir: dir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    secretWarmupTimeoutMs: 40,
    isSecretCacheReady: () => ready,
    getSecretValues: () => ['LATE_KEYCHAIN_SECRET_42'],
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  const unsubscribe = logger.subscribe((record) => observed.push(record));

  try {
    assert.equal(logger.stats().secretCacheState, 'warming');
    logger.info('app', 'early.waiting', 'Buffered while Keychain prompt is open: LATE_KEYCHAIN_SECRET_42');
    // Intentionally emit ZERO new log() calls and wait past warmup timeout.
    await new Promise((resolve) => setTimeout(resolve, 90));
    // Must transition to `slow` (diagnostic only, NOT `failed` banner) while staying fail-closed.
    assert.equal(logger.stats().secretCacheState, 'slow');
    assert.ok(observed.some((r) => r.event === 'logger.secret_cache_slow' && r.meta?.timeoutMs === 40));
    assert.ok(!observed.some((r) => r.event === 'logger.secret_cache_failed'));
    assert.equal(logger.stats().pendingBeforeSecrets, 1);

    // User clicks Allow on Keychain prompt after > timeout -> transitions slow -> ready and drains redacted pending.
    ready = true;
    logger.flushPendingSecrets();
    await logger.flush();
    assert.equal(logger.stats().secretCacheState, 'ready');
    const raw = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8');
    assert.ok(!raw.includes('LATE_KEYCHAIN_SECRET_42'));
    assert.ok(raw.includes('early.waiting'));
    assert.ok(raw.includes('[REDACTED]'));
  } finally {
    unsubscribe();
    logger.close();
  }

  // Synchronous-blocking fallback path: even if main thread was blocked > timeout before
  // timer could fire, `getSecretWarmupDurationMs()` still triggers `logger.secret_cache_slow`.
  const syncDir = freshDir('warmup-sync-slow');
  let syncReady = false;
  let measuredDuration = 0;
  const syncLogger = createAppLogger({
    logsDir: syncDir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    secretWarmupTimeoutMs: 30_000,
    isSecretCacheReady: () => syncReady,
    getSecretWarmupDurationMs: () => measuredDuration,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  try {
    syncReady = true;
    measuredDuration = 35_000;
    syncLogger.flushPendingSecrets();
    await syncLogger.flush();
    assert.equal(syncLogger.stats().secretCacheState, 'ready');
    const records = fs.readFileSync(path.join(syncDir, 'app-2026-11-29.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(records.some((r) => r.event === 'logger.secret_cache_slow' && r.meta?.durationMs >= 35_000));
  } finally {
    syncLogger.close();
  }
});

test('explicit secret-cache failure stays fail-closed in skeleton mode, emits logger.pending_dropped, and recovers when cache warms', async () => {
  const dir = freshDir('secret-warmup-failed');
  let wall = Date.parse('2026-11-29T12:00:00.000Z');
  let mono = 1_000;
  let ready = false;
  let failed = false;

  const logger = createAppLogger({
    logsDir: dir,
    now: () => wall,
    monotonicNowMs: () => mono,
    timeZone: 'UTC',
    foldWindowMs: 0,
    maxPendingSecretEntries: 4,
    secretWarmupTimeoutMs: 30_000,
    isSecretCacheReady: () => ready,
    isSecretCacheFailed: () => failed,
    getSecretValues: () => ['SUPER_SECRET_TOKEN_XYZ'],
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  try {
    for (let i = 0; i < 6; i += 1) {
      logger.info('app', `early.ev_${i}`, `Leak SUPER_SECRET_TOKEN_XYZ #${i}`, { meta: { raw: 'SUPER_SECRET_TOKEN_XYZ' } });
    }
    assert.equal(logger.stats().secretCacheState, 'warming');
    assert.equal(logger.stats().pendingBeforeSecrets, 4);
    assert.equal(logger.stats().pendingDropped.info, 2);

    // Passing 30s without explicit failure -> `slow`, NOT `failed`.
    mono += 31_000;
    wall += 31_000;
    logger.info('app', 'still.waiting', 'Still waiting on Keychain');
    assert.equal(logger.stats().secretCacheState, 'slow');

    // Explicit Keychain denial / safeStorage error -> `failed` skeleton mode.
    failed = true;
    wall += 1_000;
    logger.error('app', 'after.failed', 'Still contains SUPER_SECRET_TOKEN_XYZ');
    await logger.flush();

    assert.equal(logger.stats().secretCacheState, 'failed');
    const filePath = path.join(dir, 'app-2026-11-29.jsonl');
    const rawBeforeRecovery = fs.readFileSync(filePath, 'utf8');
    assert.ok(!rawBeforeRecovery.includes('SUPER_SECRET_TOKEN_XYZ'));

    const linesBefore = rawBeforeRecovery.trim().split('\n').map((line) => JSON.parse(line));
    assert.ok(linesBefore.some((r) => r.event === 'logger.secret_cache_slow'));
    assert.ok(linesBefore.some((r) => r.event === 'logger.secret_cache_failed' && r.meta?.reason === 'load_failed'));
    assert.ok(linesBefore.some((r) => r.event === 'logger.pending_dropped' && r.meta?.total >= 2 && r.meta?.mode === 'fail_closed'));
    const afterFailedLine = linesBefore.find((r) => r.event === 'after.failed');
    assert.equal(afterFailedLine?.redaction, 'skeleton');
    assert.equal(afterFailedLine?.msg, '');

    ready = true;
    failed = false;
    wall += 1_000;
    logger.info('app', 'after.recovery', 'Recovered with SUPER_SECRET_TOKEN_XYZ redacted');
    await logger.flush();

    assert.equal(logger.stats().secretCacheState, 'ready');
    const linesAfter = fs.readFileSync(filePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const recovered = linesAfter.find((r) => r.event === 'after.recovery');
    assert.equal(recovered?.redaction, undefined);
    assert.ok(recovered?.msg.includes('[REDACTED]'));
    assert.ok(!recovered?.msg.includes('SUPER_SECRET_TOKEN_XYZ'));
  } finally {
    logger.close();
  }
});

test('flushSync writes queued and folded entries synchronously and per-process ts stays monotonic across pending drain, clock rollback, and folds', () => {
  const dir = freshDir('monotonic-flush-sync');
  let wall = Date.parse('2026-11-29T12:00:10.000Z');
  let ready = false;
  const logger = createAppLogger({
    logsDir: dir,
    now: () => wall,
    timeZone: 'UTC',
    batchSize: 100,
    flushIntervalMs: 60_000,
    foldWindowMs: 5_000,
    foldThreshold: 1,
    isSecretCacheReady: () => ready,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  try {
    logger.info('app', 'mono.pending_1', 'Pending 1');
    wall += 2_000;
    logger.info('app', 'mono.pending_2', 'Pending 2');

    ready = true;
    wall += 3_000;
    logger.info('app', 'mono.live_after_warmup', 'Live after warmup');

    wall += 1_000;
    logger.error('app', 'crash.repeat', 'Fatal loop');
    logger.error('app', 'crash.repeat', 'Fatal loop');
    logger.error('app', 'crash.repeat', 'Fatal loop');

    wall += 2_000;
    logger.info('app', 'mono.before_rollback', 'Before rollback');
    wall -= 13_000;
    logger.fatal('app', 'crash.final', 'Uncaught fatal exception');
    logger.flushSync();

    const filePath = path.join(dir, 'app-2026-11-29.jsonl');
    const records = fs.readFileSync(filePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const events = records.map((r) => r.event);
    assert.ok(events.indexOf('mono.pending_1') < events.indexOf('mono.pending_2'));
    assert.ok(events.indexOf('mono.pending_2') < events.indexOf('mono.live_after_warmup'));
    assert.ok(records.some((r) => r.event === 'crash.final' && r.fatal === true));
    assert.ok(records.some((r) => r.event === 'crash.repeat' && r.repeated === 2));

    for (let i = 1; i < records.length; i += 1) {
      assert.ok(
        records[i].ts >= records[i - 1].ts,
        `expected monotonic ts inside file at line ${i}: ${records[i].ts} < ${records[i - 1].ts}`,
      );
    }
  } finally {
    logger.close();
  }
});

test('dev consoleMirror emits only redacted or fail-closed skeleton lines after warmup and stays silent when disabled', () => {
  const dir = freshDir('console-mirror');
  let ready = false;
  const lines = [];
  const writer = {
    info: (line) => lines.push(['info', line]),
    warn: (line) => lines.push(['warn', line]),
    error: (line) => lines.push(['error', line]),
    debug: (line) => lines.push(['debug', line]),
  };

  const logger = createAppLogger({
    logsDir: dir,
    fileEnabled: false,
    foldWindowMs: 0,
    homeDirs: ['/Users/alice'],
    platform: 'darwin',
    isSecretCacheReady: () => ready,
    getSecretValues: () => (ready ? ['CONSOLE_VAULT_SECRET_123456'] : []),
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    consoleMirror: true,
    consoleWriter: writer,
  });

  try {
    // Before warmup: buffered in pendingBeforeSecrets, NEVER printed raw to console.
    logger.warn('app', 'mirror.pending', 'Secret CONSOLE_VAULT_SECRET_123456 at /Users/alice/a.txt');
    assert.equal(lines.length, 0, 'pre-warmup log must not print before secret cache is ready');

    // Warmup completes -> buffered entry prints redacted to console.
    ready = true;
    logger.flushPendingSecrets();
    assert.equal(lines.length, 1);
    assert.equal(lines[0][0], 'warn');
    assert.ok(!lines[0][1].includes('CONSOLE_VAULT_SECRET_123456'));
    assert.ok(!lines[0][1].includes('/Users/alice'));
    assert.ok(lines[0][1].includes('[REDACTED]') && lines[0][1].includes('~/a.txt'));

    // Disabled consoleMirror writes zero lines.
    const quietLines = [];
    const prodLogger = createAppLogger({
      logsDir: dir,
      fileEnabled: false,
      isSecretCacheReady: () => true,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
      consoleMirror: false,
      consoleWriter: {
        info: (line) => quietLines.push(line),
        warn: (line) => quietLines.push(line),
        error: (line) => quietLines.push(line),
      },
    });
    prodLogger.error('app', 'mirror.prod_silent', 'Should not echo in production');
    assert.equal(quietLines.length, 0);
    prodLogger.close();
  } finally {
    logger.close();
  }
});

test('monotonic clock prevents wall-clock rollback from extending an active in-process debug session beyond 30 minutes', () => {
  let wall = Date.UTC(2026, 10, 29, 12, 0, 0);
  let mono = 1_000;
  let stored = { ...DEFAULT_LOGGING_SETTINGS };

  const logger = createAppLogger({
    logsDir: freshDir('mono-debug'),
    now: () => wall,
    monotonicNowMs: () => mono,
    fileEnabled: false,
    getSettings: () => stored,
    saveSettings: (patch) => {
      if (patch.debugEnabled) {
        stored = { ...stored, level: 'debug', debugUntil: wall + MAX_DEBUG_DURATION_MS };
      } else {
        stored = { ...stored, level: 'info', debugUntil: null };
      }
      return stored;
    },
  });

  try {
    logger.saveSettings({ debugEnabled: true });
    assert.equal(logger.getSettings().level, 'debug');
    assert.ok(logger.debug('app', 'dbg.active', 'Debug accepted'));

    wall -= 2 * 60 * 60_000;
    mono += MAX_DEBUG_DURATION_MS + 60_000;
    assert.equal(logger.getSettings().level, 'info');
    assert.equal(logger.debug('app', 'dbg.expired', 'Should be dropped'), undefined);
  } finally {
    logger.close();
  }
});

test('500 full 4 KiB Chinese ring-buffer entries stay within 1.25x ringBytes heap delta across 5 --expose-gc runs', (t) => {
  const probeScript = `
    const { createAppLogger } = require(${JSON.stringify(path.resolve(__dirname, '../../electron/main/domains/logs/app-logger.cjs'))});
    const { DEFAULT_LOGGING_SETTINGS } = require(${JSON.stringify(path.resolve(__dirname, '../../electron/main/core/app-settings.cjs'))});
    const chars = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥日志缓存内存测试校验';
    function uniqueChinese(seed, length) {
      let out = '';
      for (let k = 0; k < length; k += 1) out += chars[(seed * 7 + k * 3) % chars.length];
      return out;
    }
    const round = Number(process.argv[1] || 0);
    (() => {
      const warm = createAppLogger({
        fileEnabled: false,
        foldWindowMs: 0,
        isSecretCacheReady: () => true,
        getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
      });
      for (let i = 0; i < 20; i += 1) warm.error('subagents', 'ring.warmup', '预热-' + i + '-' + uniqueChinese(i, 60));
      warm.close();
    })();
    global.gc();
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const logger = createAppLogger({
      fileEnabled: false,
      foldWindowMs: 0,
      isSecretCacheReady: () => true,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    });
    for (let i = 0; i < 600; i += 1) {
      const seed = round * 1000 + i;
      const err = new Error('故障-' + seed + '-' + uniqueChinese(seed + 1, 150));
      err.stack = 'Error: ' + uniqueChinese(seed + 2, 120) + '\\n'
        + Array.from({ length: 18 }, (_, idx) => '    at fn' + idx + '_' + seed + ' (/tmp/路径_' + seed + '_' + uniqueChinese(seed + idx, 14) + '/file' + idx + '.js:' + idx + ':1)').join('\\n');
      logger.error('subagents', 'ring.heap_probe', '条目-' + seed + '-' + uniqueChinese(seed, 220), {
        ctx: { sessionId: 'sess-' + seed, childId: String(seed), requestId: 'req-' + seed },
        meta: {
          a: uniqueChinese(seed + 3, 90),
          b: uniqueChinese(seed + 4, 90),
          c: uniqueChinese(seed + 5, 90),
          d: uniqueChinese(seed + 6, 90),
          e: uniqueChinese(seed + 7, 90),
        },
        err,
      });
    }
    global.gc();
    global.gc();
    const after = process.memoryUsage().heapUsed;
    const stats = logger.stats();
    const retained = logger.recent(600).length;
    logger.close();
    process.stdout.write(JSON.stringify({ ringEntries: stats.ringEntries, ringBytes: stats.ringBytes, retained, heapDelta: after - before }));
  `;
  const samples = [];
  for (let round = 0; round < 5; round += 1) {
    const output = execFileSync(process.execPath, ['--expose-gc', '-e', probeScript, String(round)], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    samples.push(JSON.parse(output));
  }
  const deltas = samples.map((sample) => sample.heapDelta).sort((a, b) => a - b);
  const medianDelta = deltas[2];
  const ringBytes = samples[0].ringBytes;
  const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MiB`;
  t.diagnostic(`ringEntries=${samples[0].ringEntries}, ringBytes=${ringBytes} (${mb(ringBytes)}), rawHeapDeltas=[${samples.map((s) => mb(s.heapDelta)).join(', ')}], median=${mb(medianDelta)} (${(medianDelta / ringBytes).toFixed(2)}x ringBytes)`);

  for (const sample of samples) {
    assert.ok(sample.ringEntries <= 500);
    assert.ok(sample.ringBytes <= 2 * 1024 * 1024);
    assert.ok(sample.ringBytes >= 1.85 * 1024 * 1024);
  }
  assert.ok(medianDelta >= ringBytes * 0.5);
  assert.ok(medianDelta <= ringBytes * 1.25);
});

test('combined worst-case memory (ring + blocked writeQueue + foldMap + pendingBuffer) stays within 5 MiB tracked and 1.25x heap delta', (t) => {
  const probeScript = `
    const { createAppLogger } = require(${JSON.stringify(path.resolve(__dirname, '../../electron/main/domains/logs/app-logger.cjs'))});
    const { DEFAULT_LOGGING_SETTINGS } = require(${JSON.stringify(path.resolve(__dirname, '../../electron/main/core/app-settings.cjs'))});
    const chars = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥日志缓存内存测试校验';
    function uniqueChinese(seed, length) {
      let out = '';
      for (let k = 0; k < length; k += 1) out += chars[(seed * 7 + k * 3) % chars.length];
      return out;
    }
    const round = Number(process.argv[1] || 0);
    (() => {
      const warm = createAppLogger({
        fileEnabled: false,
        foldWindowMs: 60_000,
        isSecretCacheReady: () => true,
        getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
      });
      for (let i = 0; i < 20; i += 1) warm.error('app', 'warm.' + i, uniqueChinese(i, 60));
      warm.close();
    })();
    global.gc();
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const active = createAppLogger({
      logsDir: '/tmp/pi-studio-never-flushed-' + round,
      fileEnabled: true,
      batchSize: 100_000,
      flushIntervalMs: 60_000_000,
      foldWindowMs: 60_000,
      isSecretCacheReady: () => true,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    });
    for (let i = 0; i < 700; i += 1) {
      const seed = round * 2000 + i;
      const err = new Error('混合负载-' + seed + '-' + uniqueChinese(seed + 1, 150));
      err.stack = 'Error: ' + uniqueChinese(seed + 2, 120) + '\\n'
        + Array.from({ length: 18 }, (_, idx) => '    at fn' + idx + '_' + seed + ' (/tmp/路径_' + seed + '_' + uniqueChinese(seed + idx, 14) + '/file' + idx + '.js:' + idx + ':1)').join('\\n');
      active.error('subagents', 'combo.probe_' + (i % 400), '混合-' + seed + '-' + uniqueChinese(seed, 220), {
        ctx: { sessionId: 'sess-' + seed, childId: String(seed), requestId: 'req-' + seed },
        meta: {
          a: uniqueChinese(seed + 3, 90),
          b: uniqueChinese(seed + 4, 90),
          c: uniqueChinese(seed + 5, 90),
          d: uniqueChinese(seed + 6, 90),
          e: uniqueChinese(seed + 7, 90),
        },
        err,
      });
    }
    const warming = createAppLogger({
      fileEnabled: false,
      isSecretCacheReady: () => false,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    });
    for (let i = 0; i < 300; i += 1) {
      const seed = round * 2000 + 1000 + i;
      warming.error('app', 'pending.probe_' + i, '预热队列-' + seed + '-' + uniqueChinese(seed, 600), {
        meta: { detail: uniqueChinese(seed + 1, 300) },
      });
    }
    global.gc();
    global.gc();
    const after = process.memoryUsage().heapUsed;
    const aStats = active.stats();
    const wStats = warming.stats();
    const totalTrackedBytes = aStats.ringBytes + aStats.queueBytes + aStats.foldBytes + wStats.pendingBeforeSecretsBytes;
    active.setFileEnabled(false);
    active.close();
    warming.close();
    process.stdout.write(JSON.stringify({
      ringBytes: aStats.ringBytes,
      queueBytes: aStats.queueBytes,
      foldBytes: aStats.foldBytes,
      pendingBytes: wStats.pendingBeforeSecretsBytes,
      totalTrackedBytes,
      heapDelta: after - before,
    }));
  `;
  const samples = [];
  for (let round = 0; round < 5; round += 1) {
    const output = execFileSync(process.execPath, ['--expose-gc', '-e', probeScript, String(round)], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    samples.push(JSON.parse(output));
  }
  const deltas = samples.map((s) => s.heapDelta).sort((a, b) => a - b);
  const medianDelta = deltas[2];
  const s0 = samples[0];
  const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MiB`;
  t.diagnostic(
    `ring=${mb(s0.ringBytes)}, queue=${mb(s0.queueBytes)}, fold=${mb(s0.foldBytes)}, pending=${mb(s0.pendingBytes)}, totalTracked=${mb(s0.totalTrackedBytes)}, rawHeapDeltas=[${samples.map((s) => mb(s.heapDelta)).join(', ')}], median=${mb(medianDelta)} (${(medianDelta / s0.totalTrackedBytes).toFixed(2)}x tracked)`,
  );

  for (const s of samples) {
    assert.ok(s.ringBytes <= 2 * 1024 * 1024);
    assert.ok(s.queueBytes <= 2 * 1024 * 1024);
    assert.ok(s.foldBytes <= 512 * 1024);
    assert.ok(s.pendingBytes <= 512 * 1024);
    assert.ok(s.totalTrackedBytes <= 5 * 1024 * 1024);
  }
  assert.ok(medianDelta >= s0.totalTrackedBytes * 0.5);
  assert.ok(medianDelta <= s0.totalTrackedBytes * 1.25);
});

test('ASCII long stack traces under heavy same-fingerprint spam folding stay within 1.25x tracked heap delta across 5 --expose-gc runs', (t) => {
  const probeScript = `
    const { createAppLogger } = require(${JSON.stringify(path.resolve(__dirname, '../../electron/main/domains/logs/app-logger.cjs'))});
    const { DEFAULT_LOGGING_SETTINGS } = require(${JSON.stringify(path.resolve(__dirname, '../../electron/main/core/app-settings.cjs'))});
    const round = Number(process.argv[1] || 0);
    (() => {
      const warm = createAppLogger({
        fileEnabled: false,
        foldWindowMs: 60_000,
        foldThreshold: 3,
        isSecretCacheReady: () => true,
        getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
      });
      for (let i = 0; i < 30; i += 1) warm.error('mcp', 'warm.ascii', 'warmup ' + i);
      warm.close();
    })();
    global.gc();
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const logger = createAppLogger({
      logsDir: '/tmp/pi-studio-ascii-never-flushed-' + round,
      fileEnabled: true,
      batchSize: 100_000,
      flushIntervalMs: 60_000_000,
      foldWindowMs: 60_000,
      foldThreshold: 3,
      isSecretCacheReady: () => true,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    });
    // 5,000 bursts across 120 fingerprints with 28-frame ASCII stack traces.
    for (let i = 0; i < 5_000; i += 1) {
      const key = i % 120;
      const err = new Error('Connection reset while calling MCP server_' + key + ' attempt=' + (i % 10));
      err.stack = 'Error: Connection reset on server_' + key + '\\n'
        + Array.from({ length: 28 }, (_, f) => '    at dispatchMcpToolCallFrame_' + f + ' (/opt/workspace/packages/runtime/src/mcp/transport_' + key + '/handler_' + f + '.cjs:' + (100 + f) + ':17)').join('\\n');
      logger.error('mcp', 'mcp.call_failed', 'MCP tool call failed for server_' + key, {
        ctx: { sessionId: 'sess-' + key, serverName: 'server-' + key },
        err,
      });
    }
    global.gc();
    global.gc();
    const after = process.memoryUsage().heapUsed;
    const stats = logger.stats();
    const tracked = stats.ringBytes + stats.queueBytes + stats.foldBytes;
    logger.setFileEnabled(false);
    logger.close();
    process.stdout.write(JSON.stringify({
      ringEntries: stats.ringEntries,
      ringBytes: stats.ringBytes,
      queueBytes: stats.queueBytes,
      foldKeys: stats.foldKeys,
      foldBytes: stats.foldBytes,
      tracked,
      heapDelta: after - before,
    }));
  `;
  const samples = [];
  for (let round = 0; round < 5; round += 1) {
    const output = execFileSync(process.execPath, ['--expose-gc', '-e', probeScript, String(round)], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    samples.push(JSON.parse(output));
  }
  const deltas = samples.map((s) => s.heapDelta).sort((a, b) => a - b);
  const medianDelta = deltas[2];
  const s0 = samples[0];
  const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MiB`;
  t.diagnostic(
    `ASCII+fold: ring=${mb(s0.ringBytes)}, queue=${mb(s0.queueBytes)}, fold=${mb(s0.foldBytes)} (${s0.foldKeys} keys), tracked=${mb(s0.tracked)}, rawHeapDeltas=[${samples.map((s) => mb(s.heapDelta)).join(', ')}], median=${mb(medianDelta)} (${(medianDelta / s0.tracked).toFixed(2)}x tracked)`,
  );

  for (const s of samples) {
    assert.ok(s.ringBytes <= 2 * 1024 * 1024);
    assert.ok(s.queueBytes <= 2 * 1024 * 1024);
    assert.ok(s.foldBytes <= 512 * 1024);
    assert.ok(s.tracked <= 4.5 * 1024 * 1024);
  }
  assert.ok(medianDelta <= Math.max(s0.tracked * 1.25, 256 * 1024));
});
