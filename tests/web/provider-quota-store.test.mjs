import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderQuotaStore } from '../../web/src/features/models/provider-quota-store.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test('caches provider quota per providerId within TTL and deduplicates concurrent reads', async () => {
  let now = 1_000;
  let calls = 0;
  let pending = deferred();

  const store = createProviderQuotaStore({
    clock: () => now,
    freshMs: 60_000,
    fetchQuota: () => {
      calls += 1;
      return pending.promise;
    },
  });

  const unsub = store.subscribe('opencode', () => {});
  const p1 = store.read('opencode');
  const p2 = store.read('opencode');
  assert.equal(calls, 1);
  assert.equal(store.getSnapshot('opencode').busy, true);

  pending.resolve({ status: 'ready', metrics: [{ label: '5h', value: '1%', summary: true, percent: 1 }], updatedAt: now });
  await Promise.all([p1, p2]);
  assert.equal(store.getSnapshot('opencode').busy, false);
  assert.equal(store.getSnapshot('opencode').snapshot?.metrics[0]?.value, '1%');

  // Within TTL: zero extra fetch
  now += 30_000;
  await store.read('opencode');
  assert.equal(calls, 1);

  // Explicit force refresh bypasses TTL
  pending = deferred();
  const forcePromise = store.read('opencode', { refresh: true });
  assert.equal(calls, 2);
  pending.resolve({ status: 'ready', metrics: [{ label: '5h', value: '5%', summary: true, percent: 5 }], updatedAt: now });
  await forcePromise;
  assert.equal(store.getSnapshot('opencode').snapshot?.metrics[0]?.value, '5%');

  // After TTL expires, next read refreshes
  now += 61_000;
  pending = deferred();
  const stalePromise = store.read('opencode');
  assert.equal(calls, 3);
  pending.resolve({ status: 'ready', metrics: [{ label: '5h', value: '9%', summary: true, percent: 9 }], updatedAt: now });
  await stalePromise;
  assert.equal(store.getSnapshot('opencode').snapshot?.metrics[0]?.value, '9%');

  unsub();
});

test('invalidation clears cache and only refetches providers with active subscribers', async () => {
  let invalidate = null;
  let activeSubCount = 0;
  const fetched = [];

  const store = createProviderQuotaStore({
    fetchQuota: async (providerId) => {
      fetched.push(providerId);
      return { status: 'ready', metrics: [{ label: '5h', value: '2%', summary: true, percent: 2 }], updatedAt: Date.now() };
    },
    subscribeInvalidated: (listener) => {
      activeSubCount += 1;
      invalidate = listener;
      return () => {
        activeSubCount -= 1;
        invalidate = null;
      };
    },
  });

  const unsubA = store.subscribe('p-a', () => {});
  const unsubB = store.subscribe('p-b', () => {});
  assert.equal(activeSubCount, 1);

  await store.read('p-a');
  await store.read('p-b');
  assert.deepEqual(fetched, ['p-a', 'p-b']);

  unsubB();
  // Invalidate inactive p-b: clears snapshot without refetching
  invalidate('p-b');
  assert.equal(store.getSnapshot('p-b').snapshot, null);
  assert.deepEqual(fetched, ['p-a', 'p-b']);

  // Invalidate active p-a: clears and immediately refetches
  invalidate('p-a');
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(fetched, ['p-a', 'p-b', 'p-a']);

  unsubA();
  assert.equal(activeSubCount, 0);
});
