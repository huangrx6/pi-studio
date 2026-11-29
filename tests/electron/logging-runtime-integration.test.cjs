const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-log-1b-'));
test.after(() => {
  fs.rmSync(temporary, { recursive: true, force: true });
});

const { installSingleInstanceGuard } = require('../../electron/main/core/single-instance.cjs');
const { installApplicationShutdown } = require('../../electron/main/core/app-lifecycle.cjs');
const { installCrashLogging } = require('../../electron/main/core/crash-logging.cjs');
const { DEFAULT_LOGGING_SETTINGS } = require('../../electron/main/core/app-settings.cjs');
const { createAppLogger } = require('../../electron/main/services/app-logger.cjs');
const {
  SLOW_CALL_EXCLUDED_CHANNELS,
  classifyIpcChannel,
  installIpcLogging,
  isSlowCallExcluded,
} = require('../../electron/main/ipc/logging-wrapper.cjs');
const { createDurableReportHandler } = require('../../electron/main/runtime/durable-runtime.cjs');
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');

function freshDir(label) {
  const dir = path.join(temporary, `${label}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('IPC logging wrapper records metadata only (never args), respects slow-call exclusions, preserves return/throw, and survives logger errors', async () => {
  const dir = freshDir('ipc-wrapper');
  let clock = 10_000;
  const logger = createAppLogger({
    logsDir: dir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    foldWindowMs: 0,
    isSecretCacheReady: () => true,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  const handlers = new Map();
  const onListeners = new Map();
  const onceListeners = new Map();
  const fakeIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    on(channel, listener) {
      onListeners.set(channel, listener);
    },
    once(channel, listener) {
      onceListeners.set(channel, listener);
    },
  };

  let activeLogger = logger;
  const uninstall = installIpcLogging(fakeIpcMain, {
    getLogger: () => activeLogger,
    slowThresholdMs: 2_000,
    now: () => clock,
  });

  try {
    fakeIpcMain.handle('pi:fast-op', async (_e, arg) => ({ ok: true, echo: arg }));
    const fastRes = await handlers.get('pi:fast-op')({}, 'secret-fast-arg');
    assert.deepEqual(fastRes, { ok: true, echo: 'secret-fast-arg' });

    fakeIpcMain.handle('pi:state', async (_e, payload) => {
      clock += 2_500;
      return { loaded: true, len: payload.length };
    });
    const slowRes = await handlers.get('pi:state')({}, 'SENSITIVE_IPC_ARG_SHOULD_NOT_APPEAR');
    assert.deepEqual(slowRes, { loaded: true, len: 'SENSITIVE_IPC_ARG_SHOULD_NOT_APPEAR'.length });

    assert.equal(isSlowCallExcluded('pi:startup-ready'), true);
    assert.equal(isSlowCallExcluded('pi:pick-worktree-parent'), true);
    assert.equal(isSlowCallExcluded('pi:mcp-oauth-start'), true);
    assert.equal(isSlowCallExcluded('pi:conversation-submit'), true);
    assert.equal(classifyIpcChannel('pi:brand-new-channel'), 'tracked');
    fakeIpcMain.handle('pi:pick-worktree-parent', async () => {
      clock += 5_000;
      return '/picked/dir';
    });
    assert.equal(await handlers.get('pi:pick-worktree-parent')({}), '/picked/dir');

    const originalErr = Object.assign(new Error('Failed with sk-1234567890abcdef token'), { code: 'E_BROKEN' });
    fakeIpcMain.handle('pi:mcp-oauth-start', async () => {
      clock += 100;
      throw originalErr;
    });
    await assert.rejects(
      () => handlers.get('pi:mcp-oauth-start')({}, { apiKey: 'SENSITIVE_FAIL_ARG_999' }),
      (caught) => caught === originalErr,
    );

    const onErr = Object.assign(new Error('Menu bar click failed'), { code: 'E_MENUBAR' });
    fakeIpcMain.on('pi:menu-bar-open-main', () => { throw onErr; });
    assert.throws(() => onListeners.get('pi:menu-bar-open-main')({}, 'SENSITIVE_ON_ARG'), (caught) => caught === onErr);

    const onceErr = Object.assign(new Error('Once listener failed'), { code: 'E_ONCE' });
    fakeIpcMain.once('pi:one-shot-probe', () => { throw onceErr; });
    assert.throws(() => onceListeners.get('pi:one-shot-probe')({}, 'SENSITIVE_ONCE_ARG'), (caught) => caught === onceErr);

    await logger.flush();
    const raw = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8');
    assert.ok(!raw.includes('SENSITIVE_IPC_ARG_SHOULD_NOT_APPEAR'));
    assert.ok(!raw.includes('SENSITIVE_FAIL_ARG_999'));
    assert.ok(!raw.includes('SENSITIVE_ON_ARG'));
    assert.ok(!raw.includes('SENSITIVE_ONCE_ARG'));
    assert.ok(!raw.includes('sk-1234567890abcdef'));

    const records = raw.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(records.filter((r) => r.event === 'ipc.slow_call').length, 1);
    assert.equal(records.find((r) => r.event === 'ipc.slow_call')?.ctx?.channel, 'pi:state');
    assert.equal(records.find((r) => r.event === 'ipc.slow_call')?.meta?.durationMs, 2500);
    const failedChannels = records.filter((r) => r.event === 'ipc.handler_failed').map((r) => r.ctx?.channel);
    assert.deepEqual(failedChannels, ['pi:mcp-oauth-start', 'pi:menu-bar-open-main', 'pi:one-shot-probe']);

    activeLogger = {
      warn() { throw new Error('logger warn crashed'); },
      error() { throw new Error('logger error crashed'); },
    };
    assert.deepEqual(await handlers.get('pi:state')({}, 'ok'), { loaded: true, len: 2 });
    await assert.rejects(
      () => handlers.get('pi:mcp-oauth-start')({}),
      (caught) => caught === originalErr,
    );
  } finally {
    uninstall();
    logger.close();
  }
});

test('every registered ipcMain channel in electron/main is classified and every explicit exclusion matches a real channel', () => {
  const mainRoot = path.resolve(__dirname, '../../electron/main');
  const discovered = new Set();
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.cjs') && !full.endsWith('logging-wrapper.cjs')) {
        const src = fs.readFileSync(full, 'utf8');
        for (const match of src.matchAll(/ipcMain\.(?:handle|on|once)\(\s*['"](pi:[^'"]+)['"]/g)) {
          discovered.add(match[1]);
        }
      }
    }
  }
  walk(mainRoot);
  assert.ok(discovered.size >= 100, `expected >= 100 static IPC channels, found ${discovered.size}`);
  for (const channel of discovered) {
    const category = classifyIpcChannel(channel);
    assert.ok(category === 'tracked' || category === 'slow-excluded', `unclassified channel: ${channel}`);
  }
  for (const excluded of SLOW_CALL_EXCLUDED_CHANNELS) {
    assert.ok(discovered.has(excluded), `stale slow-call exclusion not found in electron/main: ${excluded}`);
  }
});

test('real Pi Durable Harness onReport observer is invisible and normalizes numeric conversationId without changing reports projection', async () => {
  const durable = await import('@earendil-works/pi-durable');
  const piAi = await import('@earendil-works/pi-ai');
  const chordContext = await import('@earendil-works/chord/context');
  const ctx = chordContext.BACKGROUND_CONTEXT;

  async function runRealHarnessWithLogger(logger) {
    const dbFile = path.join(freshDir('durable-report'), 'durable.sqlite');
    const storage = await openDurableStorage(dbFile, { prefix: 'durable_', busyTimeoutMs: 5_000 });
    const reports = [];
    const onReport = createDurableReportHandler({ reports, getLogger: () => logger });
    const harness = await durable.Harness.open(storage, {
      models: () => piAi.createModels([]),
      registry: durable.createRegistry(),
      onReport,
    }, ctx);
    try {
      const conv = await harness.createConversation({ ownership: { kind: 'ownerless' } }, ctx);
      assert.equal(typeof conv.id, 'number', 'Pi Durable conversation IDs are integers');
      const sampleReports = [
        { kind: 'stream_error', conversationId: conv.id, error: new Error('First failure sk-abcdef1234567890') },
        { kind: 'tool_error', conversationId: conv.id, error: new Error('Second failure') },
        { kind: 'runtime_warning', error: 'Plain string warning' },
      ];
      const returnValues = sampleReports.map((r) => onReport(r));
      const fetched = await harness.conversation(conv.id, ctx);
      assert.equal(fetched?.id, conv.id);
      return {
        convId: conv.id,
        returnValues,
        projected: reports.map(({ kind, message, report }) => ({ kind, message, rawKind: report.kind })),
      };
    } finally {
      await harness.close(ctx).catch(() => {});
      await storage.close().catch(() => {});
    }
  }

  const logDir = freshDir('durable-report-logs');
  const realLogger = createAppLogger({
    logsDir: logDir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    foldWindowMs: 0,
    isSecretCacheReady: () => true,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });

  const throwingLogger = {
    error() { throw new Error('Simulated logger failure inside onReport'); },
  };

  try {
    const baseline = await runRealHarnessWithLogger(null);
    const withRealLogger = await runRealHarnessWithLogger(realLogger);
    const withThrowingLogger = await runRealHarnessWithLogger(throwingLogger);

    assert.deepEqual(withThrowingLogger.returnValues, baseline.returnValues);
    assert.deepEqual(withThrowingLogger.projected, baseline.projected);
    assert.deepEqual(withRealLogger.projected, baseline.projected);
    assert.deepEqual(baseline.returnValues, [undefined, undefined, undefined]);

    await realLogger.flush();
    const raw = fs.readFileSync(path.join(logDir, 'app-2026-11-29.jsonl'), 'utf8');
    assert.ok(!raw.includes('sk-abcdef1234567890'));
    const records = raw.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(records.filter((r) => r.event === 'durable.report').length, 3);
    assert.equal(records[0].ctx?.sessionId, String(withRealLogger.convId));
  } finally {
    realLogger.close();
  }
});

test('secondary instance exiting before acquiring single-instance lock creates no logs directory or files', () => {
  const studioRoot = freshDir('second-instance');
  const logsDir = path.join(studioRoot, 'logs');
  let quitCalled = false;
  const fakeApp = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => false,
    getPath: () => studioRoot,
    quit: () => { quitCalled = true; },
  });

  const primary = installSingleInstanceGuard(fakeApp, () => {});
  assert.equal(primary, false);
  assert.equal(quitCalled, true);

  if (primary) {
    const logger = createAppLogger({ logsDir, isSecretCacheReady: () => true });
    logger.info('app', 'boot.primary', 'Should never run on secondary instance');
    logger.close();
  }
  assert.equal(fs.existsSync(logsDir), false, 'secondary instance must never create logs/ directory or files');
});

test('real subprocess uncaughtException preserves non-zero exit & stderr while synchronously flushing crash.uncaught_exception (normal and pre-warmup skeleton)', () => {
  const loggerPath = path.resolve(__dirname, '../../electron/main/services/app-logger.cjs');
  const crashPath = path.resolve(__dirname, '../../electron/main/core/crash-logging.cjs');
  const settingsPath = path.resolve(__dirname, '../../electron/main/core/app-settings.cjs');

  const dirA = freshDir('subprocess-crash-warm');
  const scriptA = `
    const { createAppLogger } = require(${JSON.stringify(loggerPath)});
    const { installCrashLogging } = require(${JSON.stringify(crashPath)});
    const { DEFAULT_LOGGING_SETTINGS } = require(${JSON.stringify(settingsPath)});
    const logger = createAppLogger({
      logsDir: ${JSON.stringify(dirA)},
      now: () => Date.parse('2026-11-29T12:00:00.000Z'),
      timeZone: 'UTC',
      batchSize: 100,
      flushIntervalMs: 60_000,
      isSecretCacheReady: () => true,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    });
    installCrashLogging({ processObj: process, getLogger: () => logger });
    logger.info('app', 'boot.ok', 'Buffered log before crash');
    setTimeout(() => {
      throw new Error('Fatal crash boom with sk-abcdef1234567890');
    }, 5);
  `;
  const resA = spawnSync(process.execPath, ['-e', scriptA], { encoding: 'utf8', timeout: 10_000 });
  assert.notEqual(resA.status, 0);
  assert.match(resA.stderr, /Fatal crash boom/);

  const rawA = fs.readFileSync(path.join(dirA, 'app-2026-11-29.jsonl'), 'utf8');
  assert.ok(!rawA.includes('sk-abcdef1234567890'));
  const linesA = rawA.trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(linesA.some((r) => r.event === 'boot.ok'));
  const crashRecA = linesA.find((r) => r.event === 'crash.uncaught_exception');
  assert.ok(crashRecA);
  assert.equal(crashRecA.fatal, true);

  const dirB = freshDir('subprocess-crash-cold');
  const scriptB = `
    const { createAppLogger } = require(${JSON.stringify(loggerPath)});
    const { installCrashLogging } = require(${JSON.stringify(crashPath)});
    const { DEFAULT_LOGGING_SETTINGS } = require(${JSON.stringify(settingsPath)});
    const logger = createAppLogger({
      logsDir: ${JSON.stringify(dirB)},
      now: () => Date.parse('2026-11-29T12:00:00.000Z'),
      timeZone: 'UTC',
      isSecretCacheReady: () => false,
      getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
    });
    installCrashLogging({ processObj: process, getLogger: () => logger });
    setTimeout(() => {
      throw new Error('Early boot crash containing CUSTOM_RAW_SECRET_999');
    }, 5);
  `;
  const resB = spawnSync(process.execPath, ['-e', scriptB], { encoding: 'utf8', timeout: 10_000 });
  assert.notEqual(resB.status, 0);
  const rawB = fs.readFileSync(path.join(dirB, 'app-2026-11-29.jsonl'), 'utf8');
  assert.ok(!rawB.includes('CUSTOM_RAW_SECRET_999'));
  const linesB = rawB.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(linesB.length, 1);
  assert.equal(linesB[0].event, 'crash.uncaught_exception');
  assert.equal(linesB[0].fatal, true);
  assert.equal(linesB[0].redaction, 'skeleton');
  assert.equal(linesB[0].msg, '');
  assert.equal(linesB[0].err, undefined);
});

test('crash logging handles unhandledRejection (without exit), render-process-gone, child-process-gone, and before-quit flushSync', async () => {
  const dir = freshDir('crash-events-quit');
  const logger = createAppLogger({
    logsDir: dir,
    now: () => Date.parse('2026-11-29T12:00:00.000Z'),
    timeZone: 'UTC',
    batchSize: 100,
    flushIntervalMs: 60_000,
    isSecretCacheReady: () => true,
    getSettings: () => ({ ...DEFAULT_LOGGING_SETTINGS }),
  });
  const fakeProcess = new EventEmitter();
  const fakeApp = Object.assign(new EventEmitter(), {
    isQuitting: false,
    exitedWith: null,
    exit(code) { this.exitedWith = code; },
  });

  const uninstall = installCrashLogging({ processObj: fakeProcess, app: fakeApp, getLogger: () => logger });
  installApplicationShutdown({
    app: fakeApp,
    updaterOwnsQuit: () => false,
    stopUi: () => {},
    steps: [[{ label: 'noop', run: () => {}, timeoutMs: 1_000 }]],
    onBeforeExit: () => logger.flushSync(),
  });

  try {
    fakeProcess.emit('unhandledRejection', new Error('Async boom'));
    assert.equal(fakeApp.exitedWith, null);
    fakeApp.emit('render-process-gone', {}, {}, { reason: 'crashed', exitCode: 139 });
    fakeApp.emit('child-process-gone', {}, { type: 'Utility', reason: 'killed', exitCode: 9, serviceName: 'net' });

    logger.info('app', 'quit.pending', 'Queued right before quit');
    const quitEvent = { prevented: false, preventDefault() { this.prevented = true; } };
    fakeApp.emit('before-quit', quitEvent);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(fakeApp.exitedWith, 0);

    const records = fs.readFileSync(path.join(dir, 'app-2026-11-29.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(records.some((r) => r.event === 'crash.unhandled_rejection'));
    assert.ok(records.some((r) => r.event === 'crash.render_process_gone' && r.fatal === true && r.meta?.reason === 'crashed'));
    assert.ok(records.some((r) => r.event === 'crash.child_process_gone' && r.meta?.serviceName === 'net'));
    assert.ok(records.some((r) => r.event === 'quit.pending'));
  } finally {
    uninstall();
    logger.close();
  }
});
