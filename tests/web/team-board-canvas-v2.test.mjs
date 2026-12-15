import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as layout from '../../web/src/features/team/board-canvas-layout.ts';

const { CANVAS, canvasArrow, canvasBounds, canvasPath, fitCanvasText, imageBounds, textUnits } = layout;
const require = createRequire(import.meta.url);
const schema = require('../../electron/main/domains/team/board-scene.v2.schema.json');

test('canvas annotations share the contained image rectangle in all four aspect ratios', () => {
  assert.deepEqual(imageBounds('16:9'), CANVAS);
  assert.deepEqual(imageBounds('4:3'), { x: 120, y: 0, w: 720, h: 540 });
  assert.deepEqual(imageBounds('3:4'), { x: 277.5, y: 0, w: 405, h: 540 });
  const square = imageBounds('1:1');
  assert.deepEqual(imageBounds([1024, 1024]), square);
  assert.deepEqual(imageBounds([1536, 1024]), { x: 75, y: 0, w: 810, h: 540 });
  assert.deepEqual(square, { x: 210, y: 0, w: 540, h: 540 });
  const bounds = canvasBounds({ x: .25, y: .5, w: .5, h: .25 }, square);
  assert.deepEqual(bounds, { x: 345, y: 270, w: 270, h: 135 });
  const { d, to } = canvasArrow({ from: [0, 0], to: [.25, .5] }, square);
  assert.equal(d, 'M210,0L345,270');
  assert.deepEqual(to, [bounds.x, bounds.y]);
});

test('measured widths guide wrapping and keep combined glyphs together', () => {
  const word = '👩🏽‍💻';
  const measure = text => text.split(word).length - 1 + text.replaceAll(word, '').length;
  assert.deepEqual(fitCanvasText(word.repeat(3), 22, 90, 22, measure).lines, [word,word,word]);
  const arrow = {from:[.1,.1], to:[.9,.1], label:'同样的文字'};
  assert.ok(canvasArrow(arrow, CANVAS, () => 8).label.w > canvasArrow(arrow, CANVAS, () => 3).label.w);
});

test('arrowheads follow the final tangent and short links retain a visible arrowhead', () => {
  const { middle, angle } = canvasArrow({ from: [0, 0], via: [1, 0], to: [1, 1] });
  assert.deepEqual(middle, [720, 135]);
  assert.equal(angle, 90);
  // Short final control arm (e.g. cached Dagre fan-out elbow) follows the actual incoming curve chord instead of snapping to 90°.
  const elbow = canvasArrow({ from: [.46, .3], route: [[.18, .42]], to: [.18, .48] });
  assert.ok(elbow.angle > 105 && elbow.angle < 165, `expected diagonal incoming angle, got ${elbow.angle}`);
  assert.equal(canvasArrow({ from: [1, 0], via: [0, 0], to: [0, 0] }).angle, 180);
  for (const [from, to] of [[[0, 0], [.03, 0]], [[.9, 1], [1, 1]], [[1, .1], [1, .06]]]) {
    const area = imageBounds('3:4');
    const { to: [x, y], label } = canvasArrow({ from, to, label: '访问令牌' }, area);
    assert.ok(label.x >= area.x && label.y >= area.y);
    assert.ok(label.x + label.w <= area.x + area.w && label.y + label.h <= area.y + area.h);
    assert.ok(x < label.x || x > label.x + label.w || y < label.y || y > label.y + label.h);
  }
});

test('label placement clears text and adjacent captions without changing the route', () => {
  const arrow = { kind:'arrow',id:'a',from:[.12,.5],to:[.88,.5],label:'请求' };
  const obstacle = { kind:'text',id:'title',x:.42,y:.46,w:.16,h:.08,text:'重要的说明' };
  const original = canvasArrow(arrow);
  const result = layout.layoutArrows([arrow,obstacle,{...arrow,id:'b'}]);
  const a = result.get('a'), b = result.get('b');
  assert.equal(a.d,original.d);
  assert.deepEqual(a.to,original.to);
  const separate = (a,b) => a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y;
  assert.ok(separate(a.label,canvasBounds(obstacle)));
  assert.ok(separate(b.label,canvasBounds(obstacle)));
  assert.ok(separate(a.label,b.label));
  const bent = canvasArrow({...arrow,route:[[.22,.2],[.7,.2],[.88,.25]]});
  assert.equal(bent.angle,90);
  assert.match(bent.d,/^M.*Q.*Q.*Q/);
});

test('polyline, smoothed loops and chained cubic curves use the same normalized coordinates', () => {
  const points = [[0, 0], [.25, .5], [1, 1]];
  assert.equal(canvasPath({ points }), 'M0,0 L240,270 L960,540');
  const loop = canvasPath({ points, curve: 'smooth', closed: true });
  assert.equal(loop.match(/C/g).length, 3);
  assert.match(loop, / 240,270 C.* 960,540 C.* 0,0 Z$/);
  const cubic = canvasPath({ points: [...points, [.5, .5], ...points], curve: 'bezier' });
  assert.equal(cubic, 'M0,0 C240,270 960,540 480,270 C0,0 240,270 960,540');
});

test('text fitting respects explicit lines, English words, mixed CJK and tiny fractional rectangles', () => {
  assert.deepEqual(fitCanvasText('hello world\n你好', 95, 120, 22).lines, ['hello', 'world', '你好']);
  const fit = fitCanvasText('从主进程读取 WebSocket 配置并刷新窗口', 98.8, 36, 21.4);
  assert.ok(fit.lines.length * fit.leading <= 36);
  assert.ok(fit.lines.every(line => textUnits(line) * fit.size <= 98.8));
  assert.match(fit.lines.at(-1), /…$/);
  assert.deepEqual(fitCanvasText('微小标注', .1, .1, 19).lines, []);
});

function compile(file, imports = {}) {
  const src = readFileSync(new URL('../../web/src/features/team/' + file, import.meta.url), 'utf8');
  const context = { exports: {}, require: id => id.endsWith('.css') ? {} : imports[id] ?? require(id) };
  runInNewContext(ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}

function render(scene, style = 'sketch', images) {
  const { BoardCanvasV2 } = compile('BoardCanvasV2.tsx', {
    './BoardSceneParts': compile('BoardSceneParts.tsx', { react: { ...React, useLayoutEffect: React.useEffect } }),
    './board-canvas-layout': layout, '../../shared/sketch/useCanvasStyle': { useCanvasStyle: () => style },
  });
  return renderToStaticMarkup(React.createElement(BoardCanvasV2, { scene, images, selectedId: 'note', onSelect() {} }));
}
const rect = { x: .25, y: .5, w: .5, h: .25 };
const scene = { version: 2, kind: 'canvas', alt: '图解', elements: [
  { kind: 'zone', id: 'zone', ...rect, label: '分组' },
  ...schema.$defs.box.properties.shape.enum.map(shape => ({ kind: 'box', id: shape, shape, label: shape, ...(shape === 'symbol' && { icon:'sun' }), ...rect })),
  { kind: 'ellipse', id: 'ellipse', cx: .2, cy: .2, rx: .12, ry: .18, label: '太阳' },
  { kind: 'path', id: 'orbit', curve: 'smooth', points: [[0, 0], [.25, .5], [1, 1]] },
  { kind: 'arrow', id: 'arrow', from: [.1, .3], via: [.4, .4], to: [.8, .3], label: '公转' },
  { kind: 'text', id: 'title', text: '<script>标题</script>', ...rect },
  { kind: 'formula', id: 'speed', tex: 'v=rω', ...rect },
  { kind: 'table', id: 'units', columns: ['量', '单位'], rows: [['角度', '弧度']], ...rect },
  { kind: 'callout', id: 'note', style: 'circle', text: '注意', ...rect },
  { kind: 'icon', id: 'sun', name: 'sun', ...rect },
  { kind: 'image', id: 'photo', assetId: 'asset_1', alt: '星空', ...rect },
] };

test('all eleven atoms render without HTML injection, with keyboard targets and deterministic sketch strokes', () => {
  const html = render(scene);
  assert.equal(render(scene), html);
  const clean = render(scene, 'minimal');
  assert.notEqual(clean, html);
  assert.ok(clean.includes('d="' + layout.boxShape('diamond', 480, 135).d + '" stroke='));
  for (const markup of [html, clean]) {
    assert.equal(markup.match(/role="button"/g).length, scene.elements.length);
    assert.equal(markup.match(/aria-pressed="true"/g).length, 1);
    assert.equal(new Set(markup.match(/data-kind="\w+"/g)).size, 11);
    assert.match(markup, /<table .*?<th .*?单位.*?<td>.*?弧度/);
    assert.match(markup, /&lt;script&gt;/);
    assert.doesNotMatch(markup, /<script|NaN|Infinity/);
  }
});

test('every icon advertised by the host is a local SVG', () => {
  const elements = schema.$defs.iconName.enum.map(name => ({ kind: 'icon', id: name, name, ...rect }));
  const html = render({ ...scene, elements });
  assert.equal(html.match(/class="lucide /g).length, elements.length);
  assert.equal(html.match(/width="135" height="135" viewBox="0 0 24 24"/g).length, elements.length);
  assert.doesNotMatch(html, /<image/);
});

test('an image slot keeps the sketch until host pixels arrive, then switches to image-relative annotations', () => {
  const imageSlot = { assetId: 'asset_2', caption: '月球', prompt: '月球表面', aspectRatio: '1:1', annotations: [
    { kind: 'callout', id: 'crater', style: 'sticky', text: '环形山', ...rect },
  ] };
  for (const asset_2 of [undefined, 'https://example.invalid/a.png', 'data:image/svg+xml;base64,PHN2Zz4=']) {
    const html = render({ ...scene, imageSlot }, 'sketch', { asset_2 });
    assert.match(html, /data-illustrated="false"/);
    assert.match(html, /data-scene-element="sun"/);
    assert.doesNotMatch(html, /<image|环形山/);
  }
  const html = render({ ...scene, imageSlot }, 'sketch', { asset_2: 'data:image/png;base64,iVBORw0KGgo=' });
  assert.match(html, /data-illustrated="true"/);
  assert.match(html, /<image .*?x="210" y="0" width="540" height="540"/);
  assert.match(html, /data-scene-element="crater".*?translate\(345 270\)/);
  assert.doesNotMatch(html, /data-scene-element="sun"/);
});
