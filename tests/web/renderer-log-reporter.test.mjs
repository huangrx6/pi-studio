import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRendererLogReporter,
  extractRendererError,
  installGlobalRendererErrorLogging,
} from '../../web/src/shared/lib/renderer-log-reporter.ts';

function createFakeWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
    },
  };
}

test('renderer log reporter enforces re-entrancy guard and swallows sync/async transport failures without recursion', async () => {
  let calls = 0;
  let clock = 1_000;
  let reporter;
  let unhandledCount = 0;
  const onUnhandled = () => { unhandledCount += 1; };
  process.on('unhandledRejection', onUnhandled);

  try {
    // 1. Nested reportError inside transport must be blocked by re-entrancy guard.
    reporter = createRendererLogReporter({
      now: () => clock,
      dedupeWindowMs: 0,
      report: () => {
        calls += 1;
        // Simulate transport synchronously triggering another error report.
        const nested = reporter.reportError({ event: 'renderer.error', msg: 'nested loop' });
        assert.equal(nested, false);
        throw new Error('transport sync crash');
      },
    });
    assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'outer boom' }), false);
    assert.equal(calls, 1);

    // 2. Rejected async IPC promise must be swallowed silently (never trigger unhandledRejection).
    let asyncCalls = 0;
    const asyncReporter = createRendererLogReporter({
      now: () => clock,
      dedupeWindowMs: 0,
      report: async () => {
        asyncCalls += 1;
        throw new Error('IPC channel failed');
      },
    });
    assert.equal(asyncReporter.reportError({ event: 'renderer.error', msg: 'ipc fail test' }), true);
    assert.equal(asyncCalls, 1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(unhandledCount, 0, 'failed logsReport IPC must never cause unhandledRejection');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('renderer log reporter deduplicates rapid bursts and enforces client-side rate window', () => {
  let clock = 10_000;
  const sent = [];
  const reporter = createRendererLogReporter({
    now: () => clock,
    dedupeWindowMs: 3_000,
    rateWindowMs: 10_000,
    maxReportsPerWindow: 3,
    report: (payload) => { sent.push(payload); },
  });

  // Identical bursts within 3s collapse to 1 call.
  assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'same error' }), true);
  clock += 500;
  assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'same error' }), false);
  assert.equal(sent.length, 1);

  // Distinct errors up to maxReportsPerWindow (3) succeed; 4th is dropped until window rolls over.
  assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'error 2' }), true);
  assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'error 3' }), true);
  assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'error 4' }), false);
  assert.equal(sent.length, 3);

  // After rate window elapses, reporting resumes.
  clock += 10_001;
  assert.equal(reporter.reportError({ event: 'renderer.error', msg: 'error 5' }), true);
  assert.equal(sent.length, 4);
});

test('installGlobalRendererErrorLogging forwards window error & unhandledrejection and cleans up on uninstall', () => {
  const fakeWin = createFakeWindow();
  const sent = [];
  const reporter = createRendererLogReporter({
    now: () => 1_000,
    dedupeWindowMs: 0,
    report: (payload) => { sent.push(payload); },
  });

  const uninstall = installGlobalRendererErrorLogging({
    targetWindow: fakeWin,
    reporter,
    sourceLabel: 'main',
  });
  assert.equal(fakeWin.listenerCount('error'), 1);
  assert.equal(fakeWin.listenerCount('unhandledrejection'), 1);

  fakeWin.dispatch('error', {
    message: 'Uncaught ReferenceError: foo is not defined',
    filename: 'http://127.0.0.1:5180/src/App.tsx',
    lineno: 42,
    colno: 7,
    error: new ReferenceError('foo is not defined'),
  });
  fakeWin.dispatch('unhandledrejection', {
    reason: 'string rejection reason',
  });

  assert.equal(sent.length, 2);
  assert.equal(sent[0].event, 'renderer.error');
  assert.equal(sent[0].level, 'error');
  assert.equal(sent[0].err?.name, 'ReferenceError');
  assert.equal(sent[0].meta?.surface, 'main');
  assert.equal(sent[0].meta?.lineno, 42);

  assert.equal(sent[1].event, 'renderer.unhandled_rejection');
  assert.equal(sent[1].err?.message, 'string rejection reason');

  // Hostile getter on an error object never throws.
  const hostile = {};
  Object.defineProperty(hostile, 'message', { get() { throw new Error('getter boom'); } });
  const extracted = extractRendererError(hostile);
  assert.equal(extracted?.name, 'Error');

  uninstall();
  assert.equal(fakeWin.listenerCount('error'), 0);
  assert.equal(fakeWin.listenerCount('unhandledrejection'), 0);
});
