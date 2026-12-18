import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as presentation from '../../web/src/features/usage/usage-presentation.ts';

const require = createRequire(import.meta.url);

function compile(path) {
  const source = fs.readFileSync(new URL(`../../web/src/features/usage/${path}`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const context = { exports: {}, require: (id) => (id === './usage-presentation' ? presentation : require(id)) };
  vm.runInNewContext(compiled, context);
  return context.exports;
}

const { UsageSparkline } = compile('UsageSparkline.tsx');
const generatedAt = new Date(2026, 0, 10, 12).getTime();
const day = (offset, totalTokens) => ({ day: presentation.dayFromToday(offset, generatedAt), totalTokens, requests: 1 });
const render = daily => renderToStaticMarkup(React.createElement(UsageSparkline, { daily, generatedAt }));

test('sparkline keeps calendar gaps and labels the peak within 30 local days', () => {
  const html = render([day(-30, 9999), day(-29, 1200), day(-4, 4800), day(-2, 2400)]);
  assert.match(html, /class="usage-sparkline"/);
  assert.match(html, /viewBox="0 0 100 40"/);
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="近 30 天每日 Token 趋势，峰值 4,800"/);
  const points = html.match(/<polyline points="([^"]+)"/)[1].split(' ');
  assert.equal(points.length, 30);
  assert.equal(points[0], '0.00,29.50');
  assert.equal(points[25].split(',')[1], '4.00');
  assert.equal(points[26].split(',')[1], '38.00');
  assert.equal(points[29], '100.00,38.00');
});

test('sparse or flat usage leaves the full width for token composition', () => {
  assert.equal(render([]), '');
  assert.equal(render([day(-1, 5)]), '');
  assert.equal(render([day(-32, 12), day(-2, 13000), day(-1, 69000), day(0, 0)]), '');
  assert.equal(render(Array.from({ length: 30 }, (_, i) => day(-i, 500))), '');
});
