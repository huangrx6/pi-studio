import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_OPEN_ROOM_TABS,
  closeRoomTab,
  ensureRoomTabOpen,
  pruneDeletedRoomTabs,
  reorderRoomTabs,
  resolveRoomTabShortcut,
  resolveRoomViewMode,
} from '../../web/src/features/team/team-room-tabs.ts';
import {
  MAX_WEBGL_LEASES,
  createWebglFocusPool,
  resolveWallGridLayout,
} from '../../web/src/features/team/team-webgl-pool.ts';

test('team-room-tabs manages multi-room tabs, closing adjacency, pruning, and shortcuts', () => {
  const valid = ['r1', 'r2', 'r3', 'r4'];
  let open = ensureRoomTabOpen([], 'r2', valid);
  assert.deepEqual(open, ['r2']);

  open = ensureRoomTabOpen(open, 'r1', valid);
  open = ensureRoomTabOpen(open, 'r3', valid);
  assert.deepEqual(open, ['r2', 'r1', 'r3']);

  // Duplicate open preserves order.
  open = ensureRoomTabOpen(open, 'r1', valid);
  assert.deepEqual(open, ['r2', 'r1', 'r3']);

  // Reorder moves tab cleanly.
  open = reorderRoomTabs(open, 2, 0);
  assert.deepEqual(open, ['r3', 'r2', 'r1']);

  // Cmd+1..9 shortcuts.
  assert.equal(resolveRoomTabShortcut(open, '1'), 'r3');
  assert.equal(resolveRoomTabShortcut(open, '2'), 'r2');
  assert.equal(resolveRoomTabShortcut(open, '3'), 'r1');
  assert.equal(resolveRoomTabShortcut(open, '4'), null);

  // Close active middle tab -> selects right neighbor.
  const closed = closeRoomTab(open, 'r2', 'r2');
  assert.deepEqual(closed.nextOpenIds, ['r3', 'r1']);
  assert.equal(closed.nextActiveId, 'r1');

  // Close non-active tab -> preserves current active tab.
  const closedOther = closeRoomTab(['r3', 'r1'], 'r3', 'r1');
  assert.deepEqual(closedOther.nextOpenIds, ['r1']);
  assert.equal(closedOther.nextActiveId, 'r1');

  // Prune deleted rooms & cap at MAX_OPEN_ROOM_TABS.
  const manyValid = Array.from({ length: 16 }, (_, i) => `room-${i}`);
  let capped = [];
  for (const id of manyValid) {
    capped = ensureRoomTabOpen(capped, id, manyValid);
  }
  assert.equal(capped.length, MAX_OPEN_ROOM_TABS);
  assert.equal(pruneDeletedRoomTabs(['r1', 'ghost', 'r3'], ['r1', 'r2']).join(','), 'r1');

  // View mode resolution respects per-room override and default fallback.
  assert.equal(resolveRoomViewMode('r1', { r1: 'cli-wall' }, 'chat'), 'cli-wall');
  assert.equal(resolveRoomViewMode('r2', { r1: 'cli-wall' }, 'cli-wall'), 'cli-wall');
  assert.equal(resolveRoomViewMode('r2', {}, 'chat'), 'chat');
});

test('team-webgl-pool enforces <= 2 active leases with LRU eviction and clean release', () => {
  assert.equal(MAX_WEBGL_LEASES, 2);
  const released = [];
  const pool = createWebglFocusPool(2);

  pool.acquire('p1', { release: () => released.push('p1') });
  pool.acquire('p2', { release: () => released.push('p2') });
  assert.equal(pool.size(), 2);
  assert.deepEqual(pool.activeIds(), ['p1', 'p2']);

  // Touch p1 so p2 becomes least-recently-used.
  pool.acquire('p1', { release: () => released.push('p1-v2') });
  pool.acquire('p3', { release: () => released.push('p3') });
  assert.equal(pool.size(), 2);
  assert.deepEqual(released, ['p2']);
  assert.deepEqual(pool.activeIds(), ['p1', 'p3']);

  pool.releaseAll();
  assert.equal(pool.size(), 0);
  assert.deepEqual(released, ['p2', 'p1-v2', 'p3']);
});

test('resolveWallGridLayout defaults to single-pane tabs and caps split mode at 2 side-by-side panes', () => {
  assert.deepEqual(resolveWallGridLayout(1, 1400), { columns: 1, rows: 1, maxVisible: 1, isNarrow: false });
  assert.deepEqual(resolveWallGridLayout(2, 1400), { columns: 1, rows: 1, maxVisible: 1, isNarrow: false });
  assert.deepEqual(resolveWallGridLayout(6, 1400), { columns: 1, rows: 1, maxVisible: 1, isNarrow: false });
  assert.deepEqual(resolveWallGridLayout(2, 1400, 'split'), { columns: 2, rows: 1, maxVisible: 2, isNarrow: false });
  assert.deepEqual(resolveWallGridLayout(6, 1400, 'split'), { columns: 2, rows: 1, maxVisible: 2, isNarrow: false });
  assert.deepEqual(resolveWallGridLayout(1, 1400, 'split'), { columns: 1, rows: 1, maxVisible: 1, isNarrow: false });
  assert.deepEqual(resolveWallGridLayout(4, 780, 'split'), { columns: 1, rows: 1, maxVisible: 1, isNarrow: true });
});
