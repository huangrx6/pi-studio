const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { installApplicationShutdown } = require('../../electron/main/core/app-lifecycle.cjs');

function fixture(overrides = {}) {
  const app = new EventEmitter();
  let exit;
  const exited = new Promise(resolve => { exit = resolve; });
  const codes = [];
  app.exit = code => { codes.push(code); exit(); };
  const calls = [];
  installApplicationShutdown({ app, updaterOwnsQuit: () => false,
    stopUi: () => calls.push('ui'), report: () => {}, steps: [], ...overrides });
  const quit = () => {
    let prevented = false;
    app.emit('before-quit', { preventDefault: () => { prevented = true; } });
    return prevented;
  };
  return { app, exited, codes, calls, quit };
}

test('quit is marked before cleanup, repeated requests finish once, final native phase is not blocked', async () => {
  let release;
  const cleanup = new Promise(resolve => { release = resolve; });
  const f = fixture({ steps: [[{ label: 'runtime', run: () => cleanup, timeoutMs: 500 }]] });
  assert.equal(f.quit(), true);
  assert.equal(f.app.isQuitting, true);
  await Promise.resolve();
  assert.deepEqual(f.calls, ['ui']);
  assert.equal(f.quit(), true);
  assert.equal(f.app.listenerCount('will-quit'), 0);
  release();
  await f.exited;
  assert.deepEqual(f.codes, [0]);
});

test('failed or hung service cannot prevent the rest of cleanup or process exit', async () => {
  const calls = [];
  const f = fixture({ steps: [
    [{ label: 'hung', run: () => new Promise(() => {}), timeoutMs: 10 },
      { label: 'failed', run: () => { throw Error('failed'); }, timeoutMs: 10 }],
    [{ label: 'storage', run: () => calls.push('storage'), timeoutMs: 10 }],
  ] });
  f.quit();
  await f.exited;
  assert.deepEqual(calls, ['storage']);
  assert.deepEqual(f.codes, [0]);
});

test('updater-owned quit remains native and does not destroy its install flow', () => {
  const f = fixture({ updaterOwnsQuit: () => true });
  assert.equal(f.quit(), false);
  assert.equal(f.app.isQuitting, true);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.codes, []);
});

test('UI teardown failure still terminates the process', async () => {
  const f = fixture({ stopUi: () => { throw Error('destroyed tray'); } });
  f.quit();
  await f.exited;
  assert.deepEqual(f.codes, [0]);
});

test('confirmQuit can cancel quit cleanly and allow a subsequent confirmed quit with onConfirmed hook', async () => {
  let promptCalls = 0;
  let releaseFirst;
  const firstPrompt = new Promise(resolve => { releaseFirst = resolve; });
  const f = fixture({
    confirmQuit: async () => {
      promptCalls += 1;
      if (promptCalls === 1) return firstPrompt;
      return { proceed: true, onConfirmed: () => f.calls.push('clear-tabs') };
    },
  });
  assert.equal(f.quit(), true);
  // Repeated quit while confirmation dialog is open must not open a second dialog.
  assert.equal(f.quit(), true);
  assert.equal(promptCalls, 1);
  releaseFirst({ proceed: false });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.app.isQuitting, false);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.codes, []);

  assert.equal(f.quit(), true);
  await f.exited;
  assert.equal(promptCalls, 2);
  assert.deepEqual(f.calls, ['clear-tabs', 'ui']);
  assert.deepEqual(f.codes, [0]);
});
