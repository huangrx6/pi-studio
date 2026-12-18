import test from 'node:test';
import assert from 'node:assert/strict';
import { panelDimensions, normalizePanelWidth } from '../../web/src/shared/ui/panel-width.ts';

test('saved widths stay in pixels, invalid or reset preferences follow the workspace', () => {
  assert.equal(normalizePanelWidth(700), 700);
  assert.equal(normalizePanelWidth(430.4), 430);
  assert.equal(normalizePanelWidth(320), 340);
  for (const value of [null, undefined, '700', -10, 0, NaN, Infinity, {}, []]) {
    assert.equal(normalizePanelWidth(value), null);
  }
  assert.equal(panelDimensions(1000, null).panelWidth, 460);
  assert.equal(panelDimensions(1200, null).panelWidth, 552);
  assert.equal(panelDimensions(1200, 420).panelWidth, 420);
});

test('narrow workspaces switch to one page without overwriting the preferred width', () => {
  assert.deepEqual(panelDimensions(780, 600), { compact: false, panelWidth: 390, panelMaxWidth: 390 });
  assert.equal(panelDimensions(1000, 600).panelWidth, 560);
  for (const width of [779, 420, 320, 0]) {
    assert.deepEqual(panelDimensions(width, 600), { compact: true, panelWidth: width, panelMaxWidth: width });
  }
  assert.equal(panelDimensions(1200, 600).panelWidth, 600);
});
