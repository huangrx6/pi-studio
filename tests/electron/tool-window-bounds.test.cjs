const { test } = require('node:test');
const assert = require('node:assert/strict');
const { detachedToolBounds, embeddedToolBounds, restoreDetachedToolBounds } = require('../../electron/main/services/tool-window/bounds.cjs');

test('embedded tools fill the reported workspace, including narrow hosts and fractional zoom', () => {
  const anchor = { x: 8, y: 46, width: 964, height: 562 };
  assert.deepEqual(embeddedToolBounds([980, 640], 1, anchor), anchor);
  assert.deepEqual(embeddedToolBounds([1225, 800], 1.25, anchor), { x: 10, y: 58, width: 1205, height: 702 });
  assert.deepEqual(embeddedToolBounds([720, 480], 1, anchor), { x: 8, y: 46, width: 712, height: 434 });
  assert.deepEqual(embeddedToolBounds([980, 640], 1), { x: 0, y: 0, width: 980, height: 640 });
});

test('the detached window uses the space beside the main window when available', () => {
  const display = { x: -2160, y: 30, width: 2160, height: 1020 };
  const main = { x: -2160, y: 60, width: 1040, height: 760 };
  assert.deepEqual(detachedToolBounds(display, main), { x: -1108, y: 120, width: 960, height: 640 });
  assert.equal(detachedToolBounds(display, { ...main, x: -1040 }).x, -2012);
  const small = { x: 0, y: 32, width: 840, height: 560 };
  assert.deepEqual(detachedToolBounds(small, small), small);
});

test('detached placement fits the current display and discards bounds from a removed display', () => {
  const area = { x: 0, y: 30, width: 1200, height: 750 };
  assert.deepEqual(restoreDetachedToolBounds({ x: 780, y: 20, width: 600, height: 422 }, area),
    { x: 600, y: 30, width: 600, height: 422 });
  assert.equal(restoreDetachedToolBounds({ x: -720, y: 140, width: 600, height: 422 }, area), null);
});
