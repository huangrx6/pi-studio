const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-logs-ipc-'));
test.after(() => {
  fs.rmSync(temporary, { recursive: true, force: true });
});

const { DEFAULT_LOGGING_SETTINGS } = require('../../electron/main/core/app-settings.cjs');
const { allowExtensionSubframeNavigation } = require('../../electron/main/domains/extensions/extension-view.cjs');
const {
  createRendererLogIntake,
  extractExtensionIdFromFrameUrl,
} = require('../../electron/main/domains/logs/renderer-log-intake.cjs');
const { createAppLogger } = require('../../electron/main/domains/logs/app-logger.cjs');
const {
  createLogsIpcHandlers,
  normalizeQueryParams,
  registerLogsIpc,
} = require('../../electron/main/domains/logs/ipc.cjs');

function freshDir(label) {
  const dir = path.join(temporary, `${label}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makeTestLogger(dir, overrides = {}) {
  return createAppLogger({
    logsDir: dir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    foldWindowMs: 0,
    homeDirs: ['/Users/alice'],
    platform: 'darwin',
    isSecretCacheReady: () => true,
    getSecretValues: () => ['MY_VAULT_SECRET_999888'],
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    ...overrides,
  });
}

test('renderer intake rejects malformed, oversized, deeply nested, circular, and forbidden-level payloads', () => {
  const dir = freshDir('intake-validation');
  const logger = makeTestLogger(dir);
  const intake = createRendererLogIntake({ getLogger: () => logger });

  try {
    assert.deepEqual(intake.ingest(null), { accepted: false, reason: 'invalid_payload' });
    assert.deepEqual(intake.ingest(['not', 'object']), { accepted: false, reason: 'invalid_payload' });
    assert.deepEqual(intake.ingest('raw string'), { accepted: false, reason: 'invalid_payload' });

    // Oversized (> 16 KiB) rejected before serialization.
    const huge = {
      level: 'error',
      event: 'renderer.error',
      msg: 'x'.repeat(20_000),
    };
    assert.deepEqual(intake.ingest(huge), { accepted: false, reason: 'payload_too_large' });

    // Deeply nested (> 6 levels) rejected.
    let nested = { leaf: 'a' };
    for (let i = 0; i < 8; i += 1) nested = { child: nested };
    assert.deepEqual(
      intake.ingest({ level: 'error', event: 'renderer.error', msg: 'deep', meta: nested }),
      { accepted: false, reason: 'depth_exceeded' },
    );

    // Circular object rejected without crashing.
    const cyclic = { level: 'error', event: 'renderer.error', msg: 'loop' };
    cyclic.self = cyclic;
    assert.deepEqual(intake.ingest(cyclic), { accepted: false, reason: 'circular_payload' });

    // Only error and warn are permitted from renderer.
    assert.deepEqual(
      intake.ingest({ level: 'debug', event: 'renderer.error', msg: 'no debug' }),
      { accepted: false, reason: 'invalid_level' },
    );
    assert.deepEqual(
      intake.ingest({ level: 'info', event: 'renderer.error', msg: 'no info' }),
      { accepted: false, reason: 'invalid_level' },
    );

    // Missing/invalid event or empty msg rejected.
    assert.deepEqual(
      intake.ingest({ level: 'error', event: 'BAD EVENT!', msg: 'boom' }),
      { accepted: false, reason: 'invalid_event' },
    );
    assert.deepEqual(
      intake.ingest({ level: 'error', event: 'renderer.error', msg: '   ' }),
      { accepted: false, reason: 'invalid_msg' },
    );
  } finally {
    logger.close();
  }
});

test('renderer intake prevents scope/event/fatal spoofing and attributes plugin & pi-ext frame reports', async () => {
  const dir = freshDir('intake-attribution');
  const logger = makeTestLogger(dir);
  const intake = createRendererLogIntake({ getLogger: () => logger });

  try {
    // 1. Host renderer cannot spoof main-process scopes or events.
    assert.deepEqual(
      intake.ingest({ level: 'error', scope: 'app', event: 'renderer.error', msg: 'spoof scope' }),
      { accepted: false, reason: 'forbidden_scope' },
    );
    assert.deepEqual(
      intake.ingest({ level: 'error', event: 'app.boot_failed', msg: 'spoof app event' }),
      { accepted: false, reason: 'forbidden_event' },
    );
    assert.deepEqual(
      intake.ingest({ level: 'error', event: 'crash.uncaught_exception', msg: 'spoof crash' }),
      { accepted: false, reason: 'forbidden_event' },
    );
    assert.deepEqual(
      intake.ingest({ level: 'error', scope: 'plugins', event: 'plugin.error', msg: 'no id' }),
      { accepted: false, reason: 'missing_plugin_id' },
    );

    // 2. Host renderer valid error: fatal is stripped, forbidden ctx keys stripped, secrets/paths redacted.
    const hostRes = intake.ingest(
      {
        level: 'error',
        fatal: true,
        event: 'renderer.react_error_boundary',
        msg: 'Crash at /Users/alice/app.tsx with MY_VAULT_SECRET_999888 and sk-secret1234567890',
        ctx: {
          sessionId: 'sess-1',
          channel: 'pi:forged-channel',
          serverName: 'forged-mcp',
          provider: 'forged-provider',
        },
        err: {
          name: 'TypeError',
          message: 'Cannot read property x with Bearer abcdefghijklmnop',
          stack: 'TypeError: fail\n    at /Users/alice/src/App.tsx:12:4',
        },
      },
      { senderId: 7, senderFrameUrl: 'http://127.0.0.1:5180/' },
    );
    assert.equal(hostRes.accepted, true);
    assert.equal(hostRes.scope, 'renderer');

    // 3. Plugin report with pluginId cannot emit renderer.* events or spoof scope: 'app'.
    assert.deepEqual(
      intake.ingest({ level: 'error', pluginId: 'acme/board', event: 'renderer.error', msg: 'wrong prefix' }),
      { accepted: false, reason: 'forbidden_event' },
    );
    const pluginRes = intake.ingest({
      level: 'warn',
      pluginId: 'acme/board',
      event: 'plugin.render_failed',
      msg: 'Widget render failed',
    });
    assert.equal(pluginRes.accepted, true);
    assert.equal(pluginRes.scope, 'plugins');

    // 4. Sandboxed `pi-ext://view/<scope>/<manifestId>/...` frame URL forcibly attributes canonical extensionId,
    //    rejects malformed `pi-ext:` URLs fail-closed, and overrides payload spoofing.
    const validExtFrameUrl = 'pi-ext://view/user/task-board/index.html';
    assert.equal(extractExtensionIdFromFrameUrl(validExtFrameUrl), 'user:task-board');
    assert.deepEqual(
      intake.ingest(
        { level: 'error', event: 'extension.ui_error', msg: 'malformed frame' },
        { senderId: 7, senderFrameUrl: 'pi-ext://evil-host/index.html' },
      ),
      { accepted: false, reason: 'invalid_extension_frame' },
    );
    assert.deepEqual(
      intake.ingest(
        { level: 'error', event: 'renderer.error', msg: 'iframe trying to spoof host' },
        { senderId: 7, senderFrameUrl: validExtFrameUrl },
      ),
      { accepted: false, reason: 'forbidden_event' },
    );
    const frameRes = intake.ingest(
      {
        level: 'error',
        extensionId: 'user:other-victim-ext',
        event: 'extension.ui_error',
        msg: 'Sandbox view failed',
      },
      { senderId: 7, senderFrameUrl: validExtFrameUrl },
    );
    assert.equal(frameRes.accepted, true);
    assert.equal(frameRes.scope, 'plugins');

    await logger.flush();
    const raw = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8');
    assert.ok(!raw.includes('MY_VAULT_SECRET_999888'), 'vault secret must be redacted');
    assert.ok(!raw.includes('sk-secret1234567890'), 'token must be redacted');
    assert.ok(!raw.includes('abcdefghijklmnop'), 'bearer token must be redacted');
    assert.ok(!raw.includes('/Users/alice'), 'home directory must be anonymized');

    const records = raw.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(records.length, 3);

    const [hostRec, pluginRec, frameRec] = records;
    assert.equal(hostRec.process, 'renderer');
    assert.equal(hostRec.scope, 'renderer');
    assert.equal(hostRec.fatal, undefined, 'renderer must never set fatal: true');
    assert.deepEqual(hostRec.ctx, { sessionId: 'sess-1' }, 'forbidden ctx keys must be stripped');

    assert.equal(pluginRec.process, 'renderer');
    assert.equal(pluginRec.scope, 'plugins');
    assert.equal(pluginRec.ctx?.pluginId, 'acme/board');

    assert.equal(frameRec.process, 'renderer');
    assert.equal(frameRec.scope, 'plugins');
    assert.equal(frameRec.ctx?.extensionId, 'user:task-board', 'pi-ext frame URL must override claimed extensionId');
  } finally {
    logger.close();
  }
});

test('pi-ext subframe navigation guard blocks cross-extension navigation so senderFrameUrl attribution cannot be forged', async () => {
  const dir = freshDir('intake-frame-nav');
  const logger = makeTestLogger(dir);
  const intake = createRendererLogIntake({ getLogger: () => logger });

  try {
    const plugAIndex = 'pi-ext://view/user/plug-a/index.html';
    const plugADetail = 'pi-ext://view/user/plug-a/detail.html';
    const plugBIndex = 'pi-ext://view/user/plug-b/index.html';

    // Host mounting an initial extension frame or FilePreview frame is allowed.
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: '', targetUrl: plugAIndex }), true);
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: 'about:blank', targetUrl: plugAIndex }), true);
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: '', targetUrl: 'about:srcdoc' }), true);
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: '', targetUrl: 'pi-ext://evil/a.html' }), false);

    // Same-extension navigation inside the iframe is allowed.
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: plugAIndex, targetUrl: plugADetail }), true);

    // Cross-extension navigation and scheme escapes are blocked.
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: plugAIndex, targetUrl: plugBIndex }), false);
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: plugAIndex, targetUrl: 'https://example.com/' }), false);
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: plugAIndex, targetUrl: 'file:///etc/passwd' }), false);
    assert.equal(allowExtensionSubframeNavigation({ currentUrl: plugAIndex, targetUrl: 'about:blank' }), false);

    // End-to-end simulation: plug-a frame attempts to navigate to plug-b; guard denies it so
    // frame.url remains on plug-a and any subsequent report stays attributed to `user:plug-a`.
    let currentFrameUrl = plugAIndex;
    let prevented = false;
    if (!allowExtensionSubframeNavigation({ currentUrl: currentFrameUrl, targetUrl: plugBIndex })) {
      prevented = true;
    } else {
      currentFrameUrl = plugBIndex;
    }
    assert.equal(prevented, true);
    assert.equal(currentFrameUrl, plugAIndex);

    const res = intake.ingest(
      {
        level: 'error',
        extensionId: 'user:plug-b',
        event: 'extension.ui_error',
        msg: 'Attempted cross-extension attribution',
      },
      { senderId: 9, senderFrameUrl: currentFrameUrl },
    );
    assert.equal(res.accepted, true);
    await logger.flush();
    const records = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 1);
    assert.equal(records[0].ctx?.extensionId, 'user:plug-a');
  } finally {
    logger.close();
  }
});

test('ExtensionViewPanel iframe sandbox never grants allow-same-origin (preserves opaque origin isolation for pi-ext://view)', () => {
  const panelPath = path.resolve(__dirname, '../../web/src/features/extensions/ExtensionViewPanel.tsx');
  const src = fs.readFileSync(panelPath, 'utf8');
  const matches = [...src.matchAll(/sandbox\s*=\s*["']([^"']*)["']/g)];
  assert.ok(matches.length >= 1, 'ExtensionViewPanel.tsx must explicitly set iframe sandbox attribute');
  for (const match of matches) {
    assert.ok(
      !match[1].split(/\s+/).includes('allow-same-origin'),
      `ExtensionViewPanel iframe sandbox must NEVER include allow-same-origin (found: "${match[1]}")`,
    );
  }
});

test('per-source rate limiting isolates rogue plugins from other plugins, host renderer, and fake-pluginId floods', async () => {
  const dir = freshDir('intake-ratelimit');
  let clock = 1_000;
  const logger = makeTestLogger(dir);
  const intake = createRendererLogIntake({
    getLogger: () => logger,
    now: () => clock,
    rateWindowMs: 10_000,
    maxCallsPerWindow: 10,
    maxUniquePerWindow: 4,
    overflowMaxCallsPerWindow: 6,
    overflowMaxUniquePerWindow: 3,
    maxPluginBuckets: 5,
    dedupeWindowMs: 5_000,
  });

  try {
    // 1. Rogue plugin A floods 6 distinct errors -> first 4 pass, #5 and #6 are rate_limited.
    for (let i = 0; i < 4; i += 1) {
      const res = intake.ingest({
        level: 'error',
        pluginId: 'rogue-a',
        event: 'plugin.error',
        msg: `Rogue distinct error ${i}`,
      });
      assert.equal(res.accepted, true);
    }
    const throttledA = intake.ingest({
      level: 'error',
      pluginId: 'rogue-a',
      event: 'plugin.error',
      msg: 'Rogue distinct error 4',
    });
    assert.equal(throttledA.accepted, false);
    assert.equal(throttledA.reason, 'rate_limited');
    assert.ok(throttledA.retryAfterMs > 0);

    // 2. Innocent plugin B and host renderer MUST remain 100% unaffected.
    const okB = intake.ingest({
      level: 'error',
      pluginId: 'good-b',
      event: 'plugin.error',
      msg: 'Good plugin error',
    });
    assert.equal(okB.accepted, true);

    const okHost = intake.ingest(
      { level: 'error', event: 'renderer.error', msg: 'Host renderer error' },
      { senderId: 1 },
    );
    assert.equal(okHost.accepted, true);

    // 3. Rotating fake pluginId attack cannot OOM bucket map or bypass rate limit,
    //    and cannot starve existing good-b or host renderer.
    let overflowAccepted = 0;
    let overflowRejected = 0;
    for (let i = 0; i < 30; i += 1) {
      const res = intake.ingest({
        level: 'error',
        pluginId: `fake-rotating-${i}`,
        event: 'plugin.error',
        msg: `Rotating flood ${i}`,
      });
      if (res.accepted) overflowAccepted += 1;
      else if (res.reason === 'rate_limited') overflowRejected += 1;
    }
    assert.equal(intake.stats().pluginBucketCount, 5, 'plugin buckets must stay capped at maxPluginBuckets');
    assert.ok(overflowRejected >= 20, `expected rotating fake pluginIds to hit overflow limit, got rejected=${overflowRejected}`);
    assert.ok(overflowAccepted <= 15, `expected bounded acceptance, got accepted=${overflowAccepted}`);

    // Existing good-b and host renderer STILL work despite rotating-ID flood.
    assert.equal(
      intake.ingest({ level: 'error', pluginId: 'good-b', event: 'plugin.error', msg: 'Good plugin error 2' }).accepted,
      true,
    );
    assert.equal(
      intake.ingest({ level: 'error', event: 'renderer.error', msg: 'Host renderer error 2' }, { senderId: 1 }).accepted,
      true,
    );

    // 4. Hard call cap throttles identical-error spam flood from good-b without affecting host.
    let spamRejected = 0;
    for (let i = 0; i < 15; i += 1) {
      const res = intake.ingest({
        level: 'error',
        pluginId: 'good-b',
        event: 'plugin.error',
        msg: 'Identical spam burst',
      });
      if (res.reason === 'rate_limited') spamRejected += 1;
    }
    assert.ok(spamRejected > 0, 'identical-error flood must hit hard call ceiling');
    assert.equal(
      intake.ingest({ level: 'error', event: 'renderer.error', msg: 'Host renderer error 3' }, { senderId: 1 }).accepted,
      true,
    );

    // 5. After rate window elapses, rogue-a recovers cleanly.
    clock += 10_001;
    assert.equal(
      intake.ingest({ level: 'error', pluginId: 'rogue-a', event: 'plugin.error', msg: 'Recovered error' }).accepted,
      true,
    );

    await logger.flush();
    const records = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    // Verify at most one rate_limited warning per window for rogue-a (no amplification).
    const rogueNotices = records.filter((r) => r.event === 'plugin.log_rate_limited' && r.ctx?.pluginId === 'rogue-a');
    assert.equal(rogueNotices.length, 1);
  } finally {
    logger.close();
  }
});

test('per-source deduplication suppresses duplicate bursts without starving distinct errors or collapsing across plugins', async () => {
  const dir = freshDir('intake-dedupe');
  let clock = 5_000;
  const logger = makeTestLogger(dir);
  const intake = createRendererLogIntake({
    getLogger: () => logger,
    now: () => clock,
    rateWindowMs: 10_000,
    maxCallsPerWindow: 40,
    maxUniquePerWindow: 4,
    dedupeWindowMs: 5_000,
  });

  try {
    // 10 identical errors within dedupeWindowMs -> only 1 written, 9 deduplicated.
    const first = intake.ingest({
      level: 'error',
      pluginId: 'plug-1',
      event: 'plugin.error',
      msg: 'Repeated render error',
      err: { name: 'TypeError', message: 'boom', stack: 'TypeError: boom\n    at render (a.js:1:1)' },
    });
    assert.equal(first.accepted, true);
    assert.equal(first.deduplicated, false);

    for (let i = 0; i < 9; i += 1) {
      clock += 100;
      const dup = intake.ingest({
        level: 'error',
        pluginId: 'plug-1',
        event: 'plugin.error',
        msg: 'Repeated render error',
        err: { name: 'TypeError', message: 'boom', stack: 'TypeError: boom\n    at render (a.js:1:1)' },
      });
      assert.equal(dup.accepted, true);
      assert.equal(dup.deduplicated, true);
      assert.equal(dup.suppressedCount, i + 1);
    }

    // Distinct errors from the SAME plugin still fit in its remaining unique-entry quota (2 left out of 3).
    assert.equal(
      intake.ingest({ level: 'error', pluginId: 'plug-1', event: 'plugin.error', msg: 'Distinct error A' }).accepted,
      true,
    );
    assert.equal(
      intake.ingest({ level: 'error', pluginId: 'plug-1', event: 'plugin.error', msg: 'Distinct error B' }).accepted,
      true,
    );

    // Same error message from a DIFFERENT plugin is NOT deduplicated against plug-1.
    const otherPlugin = intake.ingest({
      level: 'error',
      pluginId: 'plug-2',
      event: 'plugin.error',
      msg: 'Repeated render error',
      err: { name: 'TypeError', message: 'boom', stack: 'TypeError: boom\n    at render (a.js:1:1)' },
    });
    assert.equal(otherPlugin.accepted, true);
    assert.equal(otherPlugin.deduplicated, false);

    // After dedupe window expires, next occurrence logs with `deduplicatedCount: 9`.
    clock += 6_000;
    const afterWindow = intake.ingest({
      level: 'error',
      pluginId: 'plug-1',
      event: 'plugin.error',
      msg: 'Repeated render error',
      err: { name: 'TypeError', message: 'boom', stack: 'TypeError: boom\n    at render (a.js:1:1)' },
    });
    assert.equal(afterWindow.accepted, true);
    assert.equal(afterWindow.deduplicated, false);
    assert.equal(afterWindow.deduplicatedCount, 9);

    await logger.flush();
    const records = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 5);
    assert.equal(records[4].meta?.deduplicatedCount, 9);
  } finally {
    logger.close();
  }
});

test('pi:logs-query performs second-pass redaction on manually edited JSONL, blocks secret search oracle, and fails closed before secret warmup', async () => {
  const dir = freshDir('query-second-pass');
  let secretsReady = true;
  const logger = makeTestLogger(dir, {
    isSecretCacheReady: () => secretsReady,
    getSecretValues: () => (secretsReady ? ['MY_VAULT_SECRET_999888'] : []),
  });

  const registered = new Map();
  const fakeIpcMain = {
    handle(channel, listener) {
      registered.set(channel, listener);
    },
  };
  registerLogsIpc({ ipcMain: fakeIpcMain, getLogger: () => logger });

  try {
    assert.ok(registered.has('pi:logs-report'));
    assert.ok(registered.has('pi:logs-query'));
    assert.ok(registered.has('pi:logs-status'));

    // Write one legitimate log first so today's file exists.
    logger.info('app', 'boot.ready', 'Clean startup entry');
    await logger.flush();

    // Manually tamper with the JSONL file on disk, injecting unredacted secrets,
    // home path, sensitive meta key, and an unknown top-level field.
    const logPath = path.join(dir, 'app-2026-11-29.jsonl');
    const tamperedLine = JSON.stringify({
      ts: '2026-11-29T12:00:01.000Z',
      level: 'error',
      process: 'main',
      scope: 'mcp',
      event: 'mcp.manual_tamper',
      msg: 'Vault MY_VAULT_SECRET_999888 key sk-manualedit1234567890 path /Users/alice/private.pem',
      meta: {
        apiKey: 'plain-meta-secret',
        endpoint: 'https://alice:superpass@example.com/hook',
        ok: true,
      },
      err: {
        name: 'Error',
        message: 'Failed with Bearer tokenvalue1234567890',
        stack: 'Error: fail\n    at /Users/alice/app/mcp.cjs:10:2',
      },
      extraLeak: 'SHOULD_BE_STRIPPED_TOP_LEVEL',
    });
    fs.appendFileSync(logPath, `${tamperedLine}\n`, 'utf8');

    // 1. Normal query re-redacts everything on read and drops unknown top-level keys.
    const queryRes = await registered.get('pi:logs-query')({}, { days: 1, limit: 10 });
    assert.equal(queryRes.secretCacheState, 'ready');
    assert.equal(queryRes.items.length, 2);
    const serialized = JSON.stringify(queryRes.items);
    assert.ok(!serialized.includes('MY_VAULT_SECRET_999888'), 'vault secret must be re-redacted on read');
    assert.ok(!serialized.includes('sk-manualedit1234567890'), 'sk- token must be re-redacted on read');
    assert.ok(!serialized.includes('plain-meta-secret'), 'sensitive meta key must be re-redacted on read');
    assert.ok(!serialized.includes('superpass'), 'URL password must be re-redacted on read');
    assert.ok(!serialized.includes('tokenvalue1234567890'), 'Bearer token must be re-redacted on read');
    assert.ok(!serialized.includes('/Users/alice'), 'home path must be anonymized on read');
    assert.ok(!serialized.includes('SHOULD_BE_STRIPPED_TOP_LEVEL'), 'unknown top-level keys must be stripped');

    const tamperedOut = queryRes.items.find((r) => r.event === 'mcp.manual_tamper');
    assert.equal(tamperedOut.meta.apiKey, '[REDACTED]');
    assert.equal(tamperedOut.meta.ok, true);
    assert.ok(tamperedOut.msg.includes('~/private.pem'));

    // 2. Search-oracle protection: searching for the manually pasted secret returns 0 matches.
    const oracle1 = await registered.get('pi:logs-query')({}, { query: 'MY_VAULT_SECRET_999888' });
    assert.equal(oracle1.items.length, 0, 'keyword search must run AFTER second-pass redaction');
    const oracle2 = await registered.get('pi:logs-query')({}, { query: 'sk-manualedit' });
    assert.equal(oracle2.items.length, 0);

    // 3. Fail-closed read when secret cache is NOT ready: returns skeleton only, zero free text.
    secretsReady = false;
    const coldLogger = makeTestLogger(dir, {
      isSecretCacheReady: () => false,
      getSecretValues: () => [],
    });
    const coldHandlers = createLogsIpcHandlers({ getLogger: () => coldLogger });
    try {
      const coldRes = await coldHandlers.handleQuery({}, { days: 1, limit: 10 });
      assert.equal(coldRes.secretCacheState, 'warming');
      assert.equal(coldRes.items.length, 2);
      for (const item of coldRes.items) {
        assert.equal(item.redaction, 'skeleton');
        assert.equal(item.msg, '');
        assert.equal(item.meta, undefined);
        assert.equal(item.err, undefined);
        assert.equal(item.ctx, undefined);
      }
      const coldSearch = await coldHandlers.handleQuery({}, { query: 'Clean startup' });
      assert.equal(coldSearch.items.length, 0, 'fail-closed read must not search unredacted text');
    } finally {
      coldLogger.close();
    }

    // 4. Query parameter hardening: path-traversal cursor rejected, bounds clamped, status has no paths.
    const badCursorRes = await registered.get('pi:logs-query')({}, {
      cursor: { file: '../pi-studio.sqlite', offset: 100 },
    });
    assert.deepEqual(badCursorRes.items, []);
    assert.equal(badCursorRes.nextCursor, null);

    const normalized = normalizeQueryParams({ days: 9999, limit: 9999, levels: ['error', 'bogus'], scopes: ['mcp', 'evil'] });
    assert.equal(normalized.ok, true);
    assert.equal(normalized.params.days, 30);
    assert.equal(normalized.params.limit, 500);
    assert.deepEqual(normalized.params.levels, ['error']);
    assert.deepEqual(normalized.params.scopes, ['mcp']);

    const status = registered.get('pi:logs-status')({});
    assert.equal(status.secretCacheState, 'ready');
    assert.equal('directory' in status, false, 'status IPC must not expose filesystem paths');
  } finally {
    logger.close();
  }
});

test('Stage 3 log management IPC supports settings, clear, mark-read, live push, and bounded second-pass redacted diagnostic export', async () => {
  const dir = freshDir('stage3-mgmt-export');
  let storedSettings = { ...DEFAULT_LOGGING_SETTINGS };
  const logger = makeTestLogger(dir, {
    getSettings: () => storedSettings,
    saveSettings: (patch) => {
      storedSettings = {
        ...storedSettings,
        ...(patch.retentionDays ? { retentionDays: Number(patch.retentionDays) } : {}),
        ...(patch.maxTotalMb ? { maxTotalMb: Number(patch.maxTotalMb) } : {}),
        ...(patch.debugEnabled === true
          ? { level: 'debug', debugUntil: Date.parse('2026-11-29T12:30:00.000Z') }
          : patch.debugEnabled === false
            ? { level: 'info', debugUntil: null }
            : {}),
      };
      return storedSettings;
    },
  });

  const sentEvents = [];
  const openedDirs = [];
  const exportTarget = path.join(freshDir('export-out'), 'diag.json');
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send(channel, payload) { sentEvents.push({ channel, payload }); },
    },
  };
  const fakeBrowserWindow = {
    getAllWindows: () => [fakeWindow],
    fromWebContents: () => fakeWindow,
  };

  const registered = new Map();
  const fakeIpcMain = {
    handle(channel, listener) { registered.set(channel, listener); },
  };

  let getLoggerCalls = 0;
  const handlers = registerLogsIpc({
    ipcMain: fakeIpcMain,
    getLogger: () => { getLoggerCalls += 1; return logger; },
    getLogsDir: () => dir,
    app: { getVersion: () => '0.0.20', getPath: () => path.dirname(exportTarget) },
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: exportTarget }) },
    shell: { openPath: async (target) => { openedDirs.push(target); return ''; } },
    BrowserWindow: fakeBrowserWindow,
    livePushIntervalMs: 25,
    exportOptions: {
      now: () => Date.parse('2026-11-29T12:05:00.000Z'),
      timeZone: 'UTC',
      maxEntries: 5,
      getSecretValues: () => ['MY_VAULT_SECRET_999888'],
    },
  });

  try {
    // 0. registerLogsIpc must NOT prematurely call getLogger() before app.whenReady().
    assert.equal(getLoggerCalls, 0, 'registerLogsIpc must remain lazy until attachLivePush or first IPC call');
    handlers.attachLivePush();

    // 1. Live push coalesces bursts into bounded batches (<= 64) + unread error count + mark-read.
    for (let i = 0; i < 8; i += 1) {
      logger.error('mcp', 'mcp.test_err', `Failure ${i} with MY_VAULT_SECRET_999888`);
    }
    await logger.flush();
    handlers.flushLiveBatch();
    assert.ok(
      sentEvents.some((e) => e.channel === 'pi:logs-event' && e.payload.kind === 'batch' && e.payload.records.length === 8),
      'burst logs must coalesce into a single batched pi:logs-event push',
    );
    assert.equal(registered.get('pi:logs-status')({}).unreadErrorCount, 8);

    const afterRead = registered.get('pi:logs-mark-read')({});
    assert.equal(afterRead.unreadErrorCount, 0);

    // 2. Tamper with JSONL on disk and verify export preview + export enforce maxEntries=5 & second-pass redaction.
    const logFile = path.join(dir, 'app-2026-11-29.jsonl');
    fs.appendFileSync(
      logFile,
      `${JSON.stringify({
        ts: '2026-11-29T12:00:09.000Z',
        level: 'error',
        process: 'main',
        scope: 'app',
        event: 'app.tampered_export',
        msg: 'Manual leak MY_VAULT_SECRET_999888 sk-exportleak1234567890 /Users/alice/id_rsa',
      })}\n`,
      'utf8',
    );
    // Also place a 10-day-old file outside the 3-day export window.
    fs.writeFileSync(
      path.join(dir, 'app-2026-11-10.jsonl'),
      `${JSON.stringify({ ts: '2026-11-10T10:00:00.000Z', level: 'info', process: 'main', scope: 'app', event: 'app.ancient', msg: 'Too old' })}\n`,
      'utf8',
    );

    const preview = await registered.get('pi:logs-export-preview')({});
    assert.equal(preview.entryCount, 5, 'export must respect maxEntries cap');
    assert.equal(preview.truncated, true);
    assert.equal(preview.daysIncluded, 3);
    assert.ok(preview.estimatedBytes > 100);
    assert.equal(preview.defaultFilename, 'pi-studio-diagnostics-2026-11-29.json');

    const exported = await registered.get('pi:logs-export')({});
    assert.equal(exported.saved, true);
    assert.equal(exported.entryCount, 5);
    assert.equal(exported.filename, 'diag.json');
    const exportedRaw = fs.readFileSync(exportTarget, 'utf8');
    assert.ok(!exportedRaw.includes('MY_VAULT_SECRET_999888'), 'export must redact vault secret');
    assert.ok(!exportedRaw.includes('sk-exportleak1234567890'), 'export must redact sk- token');
    assert.ok(!exportedRaw.includes('/Users/alice'), 'export must anonymize home paths');
    assert.ok(!exportedRaw.includes('app.ancient'), 'export must exclude logs older than 3 days');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(exportTarget).mode & 0o777, 0o600);
    }

    // 3. Settings save immediately prunes files older than new retentionDays (7d), open-dir, and clear(keepToday).
    const saved = await registered.get('pi:logs-settings-save')({}, { retentionDays: 7, maxTotalMb: 50, debugEnabled: true });
    assert.equal(saved.retentionDays, 7);
    assert.equal(saved.maxTotalMb, 50);
    assert.equal(saved.level, 'debug');
    assert.equal(fs.existsSync(path.join(dir, 'app-2026-11-10.jsonl')), false, 'reducing retentionDays must prune expired files');

    const opened = await registered.get('pi:logs-open-dir')({});
    assert.deepEqual(opened, { ok: true });
    assert.deepEqual(openedDirs, [dir]);

    const recentOld = path.join(dir, 'app-2026-11-27.jsonl');
    fs.writeFileSync(recentOld, `${JSON.stringify({ ts: '2026-11-27T10:00:00.000Z', level: 'info', process: 'main', scope: 'app', event: 'app.prev_day', msg: 'Two days ago' })}\n`, 'utf8');
    const cleared = await registered.get('pi:logs-clear')({}, { keepToday: true });
    assert.equal(cleared.removedCount, 1, 'keepToday must remove non-today files while keeping today');
    assert.equal(fs.existsSync(recentOld), false);
    assert.equal(fs.existsSync(logFile), true);
  } finally {
    handlers.detachLivePush?.();
    logger.close();
  }
});
