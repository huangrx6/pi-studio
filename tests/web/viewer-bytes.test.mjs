import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampZoom,
  dataUrlToArrayBuffer,
  dataUrlToUint8Array,
  formatZoomPercent,
} from '../../web/src/shared/files/viewers/viewer-bytes.ts';

test('viewer byte decoders convert base64 and percent-encoded data URLs without fetch', () => {
  const bytes = dataUrlToUint8Array('data:application/pdf;base64,JVBERi0xLjQK');
  assert.equal(new TextDecoder().decode(bytes), '%PDF-1.4\n');

  const buf = dataUrlToArrayBuffer('data:text/plain;charset=utf-8,hello%20world');
  assert.equal(new TextDecoder().decode(new Uint8Array(buf)), 'hello world');

  assert.throws(() => dataUrlToUint8Array('not-a-data-url'), /无效的文件数据格式/);
});

test('viewer zoom helpers clamp bounds and format stable percentages', () => {
  assert.equal(clampZoom(0.1, 0.4, 3), 0.4);
  assert.equal(clampZoom(5, 0.4, 3), 3);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(formatZoomPercent(1.254), '125%');
});
