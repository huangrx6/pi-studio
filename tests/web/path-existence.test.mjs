/**
 * Chat markdown only links path candidates the main process confirmed on disk.
 * The store batches those confirmations and caches them; these cases pin the
 * batching, the cache, the stale-while-recheck behaviour and the expiry that
 * lets files created mid-turn start linking on a later render.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const {
  PATH_INSPECT_BATCH,
  getPathExistence,
  resetPathExistence,
  setPathInspectTransport,
  subscribePathExistence,
} = await import('../../web/src/shared/files/path-existence.ts');

/** The store coalesces through a real setTimeout(0); give the fake IPC a turn to answer. */
const settle = () => new Promise(resolve => setTimeout(resolve, 15));

function fakeMain(onInspect) {
  const calls = [];
  setPathInspectTransport(async (payload) => {
    calls.push(payload);
    return onInspect ? onInspect(payload) : payload.paths.map(() => ({ exists: false }));
  });
  return calls;
}

test.afterEach(() => resetPathExistence());

test('candidates raised in the same tick share one IPC call and are cached afterwards', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const calls = fakeMain(payload => payload.paths.map(target => (
    target.endsWith('/') ? { exists: true, kind: 'directory' }
      : target.includes('real') ? { exists: true, kind: 'file' }
        : { exists: false })));
  const notified = [];
  const stops = [
    subscribePathExistence('/w', '/w/real.md', () => notified.push('file')),
    subscribePathExistence('/w', '/w/dir/', () => notified.push('dir')),
    subscribePathExistence('/w', '/eval', () => notified.push('eval')),
  ];
  // Nothing is confirmed yet: every candidate must still render as plain text.
  assert.equal(getPathExistence('/w', '/eval').state, 'unknown');
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { cwd: '/w', paths: ['/w/real.md', '/w/dir/', '/eval'] });
  assert.deepEqual(getPathExistence('/w', '/w/real.md'), { state: 'exists', kind: 'file' });
  assert.deepEqual(getPathExistence('/w', '/w/dir/'), { state: 'exists', kind: 'directory' });
  // `/eval` has the shape of a path but is a URL fragment: it stays plain text.
  assert.deepEqual(getPathExistence('/w', '/eval'), { state: 'missing' });
  assert.deepEqual(notified.sort(), ['dir', 'eval', 'file']);
  stops.forEach(stop => stop());
  // Cached: a later render of the same paths costs no IPC.
  const stop = subscribePathExistence('/w', '/eval', () => {});
  await settle();
  assert.equal(calls.length, 1);
  // Misses expire quickly, so a file the model creates mid-turn links on a later render.
  t.mock.timers.setTime(1_000_000 + 15_000);
  stop();
  const refreshed = [];
  const stop2 = subscribePathExistence('/w', '/eval', () => refreshed.push('again'));
  await settle();
  assert.equal(calls.length, 2);
  // Confirmed entries outlive misses: the real file was not re-requested.
  assert.deepEqual(calls[1].paths, ['/eval']);
  assert.deepEqual(refreshed, ['again']);
  stop2();
});

test('batches larger than the main-process limit are split into chunks', async () => {
  const calls = fakeMain();
  const stops = Array.from({ length: PATH_INSPECT_BATCH + 5 }, (_, index) => (
    subscribePathExistence('/w', `/w/${index}.md`, () => {})
  ));
  await settle();
  assert.deepEqual(calls.map(call => call.paths.length), [PATH_INSPECT_BATCH, 5]);
  stops.forEach(stop => stop());
});

test('candidates from different workspaces are requested with their own cwd', async () => {
  const calls = fakeMain();
  const stops = [
    subscribePathExistence('/a', '/a/x.md', () => {}),
    subscribePathExistence('/b', '/b/y.md', () => {}),
    subscribePathExistence(undefined, 'relative.md', () => {}),
  ];
  await settle();
  assert.deepEqual(calls.map(call => call.cwd ?? null).sort(), ['/a', '/b', null]);
  stops.forEach(stop => stop());
});

test('a failed inspection keeps candidates as plain text and retries shortly after', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let attempts = 0;
  const calls = [];
  setPathInspectTransport(async (payload) => {
    calls.push(payload);
    attempts += 1;
    if (attempts === 1) throw new Error('ipc down');
    return payload.paths.map(() => ({ exists: true, kind: 'file' }));
  });
  const stop = subscribePathExistence('/w', '/w/x.md', () => {});
  await settle();
  assert.equal(getPathExistence('/w', '/w/x.md').state, 'unknown');
  // Not yet stale: re-rendering must not hammer the channel.
  const stop2 = subscribePathExistence('/w', '/w/x.md', () => {});
  await settle();
  assert.equal(calls.length, 1);
  t.mock.timers.setTime(1_000_000 + 3_000);
  stop();
  stop2();
  const stop3 = subscribePathExistence('/w', '/w/x.md', () => {});
  await settle();
  assert.equal(calls.length, 2);
  assert.deepEqual(getPathExistence('/w', '/w/x.md'), { state: 'exists', kind: 'file' });
  stop3();
});

test('a stale confirmation is served while re-checked, so links never flicker', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let round = 0;
  setPathInspectTransport(async (payload) => {
    round += 1;
    return payload.paths.map(() => ({ exists: round === 1, kind: 'file' }));
  });
  const stop = subscribePathExistence('/w', '/w/x.md', () => {});
  await settle();
  const confirmed = getPathExistence('/w', '/w/x.md');
  assert.equal(confirmed.state, 'exists');
  t.mock.timers.setTime(1_000_000 + 5 * 60_000);
  stop();
  const stop2 = subscribePathExistence('/w', '/w/x.md', () => {});
  // Still linked from the stale entry...
  assert.equal(getPathExistence('/w', '/w/x.md'), confirmed);
  await settle();
  // ...and only downgraded once the main process reports the file is gone.
  assert.equal(getPathExistence('/w', '/w/x.md').state, 'missing');
  stop2();
});

test('candidates nobody renders any more are dropped before the request leaves', async () => {
  const calls = fakeMain();
  subscribePathExistence('/w', '/w/gone.md', () => {})();
  await settle();
  assert.equal(calls.length, 0);
});

test('empty candidates are ignored and never poison valid siblings in the same batch', async () => {
  const calls = fakeMain(payload => {
    if (payload.paths.some(item => !item)) throw new Error('无效的路径列表');
    return payload.paths.map(() => ({ exists: true, kind: 'file' }));
  });
  const stopEmpty = subscribePathExistence('/w', '', () => {});
  const stopValid = subscribePathExistence('/w', '/w/ok.md', () => {});
  assert.deepEqual(getPathExistence('/w', ''), { state: 'missing' });
  await settle();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].paths, ['/w/ok.md']);
  assert.deepEqual(getPathExistence('/w', '/w/ok.md'), { state: 'exists', kind: 'file' });
  stopEmpty();
  stopValid();
});

test('a transient IPC failure during stale re-check preserves the existing confirmed state', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let round = 0;
  setPathInspectTransport(async (payload) => {
    round += 1;
    if (round === 2) throw new Error('transient ipc failure');
    return payload.paths.map(() => ({ exists: true, kind: 'file' }));
  });
  const stop1 = subscribePathExistence('/w', '/w/keep.md', () => {});
  await settle();
  assert.deepEqual(getPathExistence('/w', '/w/keep.md'), { state: 'exists', kind: 'file' });

  // Expire confirmation and trigger a failing re-check: link must stay confirmed without flickering.
  t.mock.timers.setTime(1_000_000 + 5 * 60_000);
  stop1();
  const stop2 = subscribePathExistence('/w', '/w/keep.md', () => {});
  await settle();
  assert.equal(round, 2);
  assert.deepEqual(getPathExistence('/w', '/w/keep.md'), { state: 'exists', kind: 'file' });

  // After the short failure TTL, a subsequent render retries cleanly.
  t.mock.timers.setTime(1_000_000 + 5 * 60_000 + 3_000);
  stop2();
  const stop3 = subscribePathExistence('/w', '/w/keep.md', () => {});
  await settle();
  assert.equal(round, 3);
  assert.deepEqual(getPathExistence('/w', '/w/keep.md'), { state: 'exists', kind: 'file' });
  stop3();
});
