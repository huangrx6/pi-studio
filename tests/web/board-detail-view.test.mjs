import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOARD_DETAIL_VIEW_ORDER,
  resolveBoardDetailInitialView,
} from '../../web/src/features/team/board-detail-view.ts';

test('detail view tab order is fixed and deterministic', () => {
  assert.deepEqual(BOARD_DETAIL_VIEW_ORDER, ['diagram', 'trace', 'full']);
});

test('resolveBoardDetailInitialView enforces strict priority: attention/blueprint -> visual diagram -> active drawing trace -> full text', () => {
  // 1. Pending human decision or blueprint always opens full view so action controls are immediately reachable.
  assert.equal(resolveBoardDetailInitialView({ needsAttention: true, hasVisual: true, isDrawing: true }), 'full');
  assert.equal(resolveBoardDetailInitialView({ blueprint: true, hasVisual: true, isDrawing: false }), 'full');

  // 2. When visual content exists (sketch, interactive widget, or illustration), always open diagram first.
  assert.equal(resolveBoardDetailInitialView({ hasVisual: true, isDrawing: false }), 'diagram');
  assert.equal(resolveBoardDetailInitialView({ hasVisual: true, isDrawing: true }), 'diagram');

  // 3. No visual yet, but drawing is actively running -> open drawing trace to show live progress.
  assert.equal(resolveBoardDetailInitialView({ hasVisual: false, isDrawing: true }), 'trace');

  // 4. Pure text turn or failed/skipped drawing with no visual -> open full answer directly.
  assert.equal(resolveBoardDetailInitialView({ hasVisual: false, isDrawing: false }), 'full');
});
