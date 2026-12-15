import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreBlockKeys, zoomAt, worldPoint, strokePath, moveMark, putMark } from '../../web/src/features/team/whiteboard.ts';

test('zoom preserves the cursor anchor under translation and at either bound', () => {
  const original = { x: -16, y: 29, zoom: .75 };
  for (const factor of [100, .01, 1.25, .8]) {
    const cursor = [678, 153];
    const camera = zoomAt(original, cursor, factor);
    assert.ok(camera.zoom <= 4 && camera.zoom >= .12);
    const before = worldPoint(original, cursor);
    const after = worldPoint(camera, cursor);
    assert.ok(after.every((n, i) => Math.abs(before[i] - n) < 1e-8));
  }
});

test('move and replace a mark without mutating undo state or the rest of the document', () => {
  const note = { id: 'n', kind: 'note', text: '一个想法', x: 20, y: 50, color: 'blue' };
  const circle = { id: 'c', kind: 'ellipse', x: 0, y: 1, color: 'red', points: [[-20, 100]] };
  const doc = { version: 1, marks: [note, circle], offsets: { intro: [3, -4] }, width: 600 };
  const moved = putMark(doc, moveMark(note, -100.123, 80));
  assert.deepEqual(moved.marks, [{ ...note, x: -80.1, y: 130 }, circle]);
  assert.equal(doc.marks[0].x, 20);
  assert.equal(moved.offsets, doc.offsets);
  assert.match(strokePath(circle), /A10 50 /);
  assert.equal(strokePath({ kind: 'box', points: [[-1, -2]] }), 'M0 0H-1V-2H0Z');
  assert.match(strokePath({ kind: 'arrow', points: [[120, -10]] }), /^M0 0L120,-10M/);
  assert.match(strokePath({ kind: 'pen', points: [[0, 0], [2, 1], [5, 6]] }), /Q2,1 3.5 3.5L5,6/);
});

test('legacy whiteboard keys retain pins, marks and offsets on the same blocks', () => {
  const legacy = { offsets: { foo: [2, 4] }, pins: { intro: 1, 'blk-intro': 2, foo: 3 }, marks: [{ anchor: 'foo' }], hiddenByUser: ['foo'] };
  const doc = restoreBlockKeys(legacy);
  assert.deepEqual(doc.pins, { 'sys-intro': 1, 'blk-intro': 2, 'blk-foo': 3 });
  assert.deepEqual(doc.offsets['blk-foo'], [2, 4]);
  assert.equal(doc.marks[0].anchor, 'blk-foo');
  assert.deepEqual(doc.hiddenByUser, ['blk-foo']);
  assert.deepEqual(restoreBlockKeys(doc), doc);
});
