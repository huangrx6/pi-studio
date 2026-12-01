import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOutlineSlots,
  formatClusterMeta,
  OUTLINE_MAX_SLOTS,
} from '../../web/src/features/conversation/outline/outline-clusters.ts';

function assertCoverage(slots, total, activeIndex, maxSlots = OUTLINE_MAX_SLOTS) {
  if (total <= maxSlots) {
    assert.equal(slots.length, total);
  } else {
    assert.equal(slots.length, maxSlots, `expected exactly ${maxSlots} slots for total=${total}, active=${activeIndex}`);
  }
  let cursor = 0;
  let activeIsDot = false;
  for (const slot of slots) {
    if (slot.kind === 'dot') {
      assert.equal(slot.index, cursor, `gap or overlap at dot ${slot.index} (expected ${cursor})`);
      if (slot.index === activeIndex) activeIsDot = true;
      cursor += 1;
    } else {
      assert.equal(slot.startIndex, cursor, `gap or overlap at cluster start ${slot.startIndex} (expected ${cursor})`);
      assert.ok(slot.count >= 2, `cluster must hold >= 2 turns, got ${slot.count} (total=${total}, active=${activeIndex})`);
      assert.equal(slot.endIndex - slot.startIndex + 1, slot.count);
      cursor = slot.endIndex + 1;
    }
  }
  assert.equal(cursor, total, `must cover all ${total} items`);
  if (total > 0) {
    assert.ok(activeIsDot, `activeIndex=${activeIndex} must always be rendered as an individual dot (total=${total})`);
  }
}

test('short conversations render every turn as an individual dot with no clustering', () => {
  assert.deepEqual(buildOutlineSlots(0, 0), []);
  for (const total of [1, 5, 12, OUTLINE_MAX_SLOTS]) {
    const slots = buildOutlineSlots(total, total - 1);
    assertCoverage(slots, total, total - 1);
    assert.ok(slots.every((slot) => slot.kind === 'dot'));
  }
});

test('long conversation at latest turn aggregates top turns into up to 4 bars and keeps 16 bottom dots', () => {
  const slots = buildOutlineSlots(80, 79);
  assertCoverage(slots, 80, 79);
  const clusters = slots.filter((slot) => slot.kind === 'cluster');
  const dots = slots.filter((slot) => slot.kind === 'dot');
  assert.equal(clusters.length, 4);
  assert.equal(dots.length, 16);
  // All 4 clusters sit at the top, followed by 16 dots.
  assert.ok(slots.slice(0, 4).every((slot) => slot.kind === 'cluster'));
  assert.ok(slots.slice(4).every((slot) => slot.kind === 'dot'));
});

test('long conversation at earliest turn aggregates bottom turns only', () => {
  const slots = buildOutlineSlots(80, 0);
  assertCoverage(slots, 80, 0);
  assert.ok(slots.slice(0, 16).every((slot) => slot.kind === 'dot'));
  assert.ok(slots.slice(16).every((slot) => slot.kind === 'cluster'));
});

test('long conversation in middle aggregates both top and bottom while keeping active turn centered', () => {
  const slots = buildOutlineSlots(100, 50);
  assertCoverage(slots, 100, 50);
  assert.equal(slots[0].kind, 'cluster');
  assert.equal(slots[slots.length - 1].kind, 'cluster');
  const dots = slots.filter((slot) => slot.kind === 'dot');
  assert.ok(dots.length >= 14);
});

test('invariants hold across exhaustive total sizes and active positions', () => {
  for (const total of [21, 22, 23, 25, 26, 30, 36, 50, 51, 80, 200]) {
    for (const active of [0, 1, 2, Math.floor(total / 4), Math.floor(total / 2), total - 3, total - 2, total - 1]) {
      const slots = buildOutlineSlots(total, active);
      assertCoverage(slots, total, active);
    }
  }
});

test('formatClusterMeta handles missing and same-day timestamps cleanly', () => {
  assert.equal(formatClusterMeta(undefined, undefined, 12), '12 轮提问');
  const t1 = new Date(2026, 10, 30, 4, 3).getTime();
  const t2 = new Date(2026, 10, 30, 10, 29).getTime();
  const meta = formatClusterMeta(t1, t2, 19);
  assert.match(meta, /04:03 – 10:29 · 19 轮提问$/);
});
