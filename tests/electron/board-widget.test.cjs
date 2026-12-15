'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { parseBoardWidget, projectBoardWidget } = require('../../electron/main/domains/team/board-widget.cjs');

const widget = html => ({ version: 1, kind: 'widget', alt: '演示参数变化', html });
const script = source => widget('<output id="r"></output><script>' + source + '</script>');
const sample = widget(`
<style>output{color:var(--accent)}</style>
<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg"><circle cx="60" cy="60" r="45" fill="none" stroke="currentColor"/></svg>
<label>角度<input id="x" type="range" min="0" max="360" value="60"></label><output id="result"></output>
<script>const x=document.getElementById('x'), r=document.getElementById('result');
function draw(){ r.textContent=Math.cos(Number(x.value)*Math.PI/180).toFixed(3) }
x.addEventListener('input', draw);draw()</script>`.trim());

test('widgets are cached as a compact fragment and projected with a script-specific CSP', () => {
  assert.deepEqual(parseBoardWidget(JSON.stringify(sample)), sample);
  const projected = projectBoardWidget(sample);
  const { html } = projected;
  assert.deepEqual(projectBoardWidget(sample), projected);
  assert.equal(parseBoardWidget(projected), null, 'the host bootstrap cannot be submitted as a model widget');
  assert.ok(html.startsWith('<!doctype html>'));
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(html.indexOf(csp) < html.indexOf('<svg'));
  for (const type of ['default','connect','worker','frame','object']) assert.ok(csp.includes(type + "-src 'none'"));
  assert.match(csp, /base-uri 'none'; form-action 'none'/);
  assert.match(csp, /script-src-attr 'none'/);
  const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const checksum = createHash('sha256').update(js).digest('base64');
  assert.ok(csp.includes("script-src 'sha256-" + checksum + "'"));
  assert.match(js, /pi-widget:theme/);
  assert.match(js, /pi-widget:height/);
  assert.match(js, /event.source !== parent/);
  const modified = projectBoardWidget(widget(sample.html.replace('toFixed(3)', 'toFixed(1)')));
  assert.ok(!modified.html.includes(checksum));
});

test('widget size counts UTF-8 bytes and rejects extra data and hidden credentials', () => {
  const pad = '<p></p><script>void 0</script>';
  const limit = 24 * 1024 - Buffer.byteLength(pad);
  assert.ok(parseBoardWidget(widget('a'.repeat(limit) + pad)));
  for (const invalid of [
    widget('a'.repeat(limit - 1) + '角' + pad), widget('<p>static</p>'), widget(''),
    null, [], '{}', { ...sample, version: 2 }, { ...sample, action: 'store' },
    { ...sample, alt: ' ' }, { ...sample, alt: 'https://invalid.local' },
    script('const token = "{{secret:provider}}"'), script('console.log('),
  ]) assert.equal(parseBoardWidget(invalid), null);
});

test('widget validation strips document policy overrides and refuses navigation, scripts and outbound requests', () => {
  const cleansed = parseBoardWidget(widget('<base href="https://invalid.local"><meta http-equiv="refresh" content="0">' + sample.html));
  assert.deepEqual(cleansed, sample);
  for (const markup of [
    '<a href="page">link</a>', '<img src="file:///example.png">', '<iframe></iframe>',
    '<object></object>', '<form></form>', '<input type="file">', '<script src="/script.js"></script>',
    '<svg><use href="#icon"/></svg>', '<style>p{background:url(//example.invalid)}</style>',
    '<button onclick="test()">go</button>', '<svg/onload="test()">', '<foreignObject/>',
    '<div style="color:#123456"></div>', '<link rel="preload">', '<script>void 0</script>',
  ]) assert.equal(projectBoardWidget(widget(markup + sample.html)), null, markup);
  for (const source of [
    'fetch("/")', 'new XMLHttpRequest()', 'new WebSocket("/")', 'new Worker("/")', 'new RTCPeerConnection()',
    'navigator.sendBeacon("/")', 'parent.postMessage({}, "*")', 'document.cookie', 'document.write("test")',
    'document.body.innerHTML = ""', 'window.piApi', 'require("electron")', 'localStorage.clear()',
    'sessionStorage.clear()', 'indexedDB.open("db")', 'import("x")', 'eval("x")', 'alert(1)',
    'location.href="/"', 'while (true) {}', 'for (;;) {}', 'const t="https://example.invalid"',
  ]) assert.equal(parseBoardWidget(script(source)), null, source);
});

test('widget projection keeps numeric controls and guards nested loop bodies', () => {
  const sorting = script('const a=[4,2,3];for(let i=0;i<a.length;i++) for(const n of a) {a[i]+=n;}');
  const projected = projectBoardWidget(sorting);
  assert.equal((projected.html.match(/__piTick\(\);/g) || []).length, 2);
  const amount = widget('<input type="number" value="120" id="amt"><output id="out"></output>' +
    '<script>const a=document.getElementById("amt");a.oninput=()=>document.getElementById("out").textContent=Number(a.value)*1.1**2;a.oninput()</script>');
  assert.deepEqual(parseBoardWidget(amount), amount);
});

test('Track C open generative SVG works without script and bridges data-scene-label clicks', () => {
  const staticSvg = widget(
    '<style>svg{width:100%;height:auto}</style>' +
    '<svg viewBox="0 0 600 320" xmlns="http://www.w3.org/2000/svg">' +
    '<defs><linearGradient id="g1"><stop offset="0%" stop-color="var(--accent)"/><stop offset="100%" stop-color="var(--surface)"/></linearGradient></defs>' +
    '<g id="lens" data-scene-label="凸透镜"><ellipse cx="300" cy="160" rx="22" ry="110" fill="url(#g1)" stroke="var(--accent)"/></g>' +
    '</svg>',
  );
  assert.deepEqual(parseBoardWidget(staticSvg), staticSvg);
  const projected = projectBoardWidget(staticSvg);
  assert.ok(projected);
  assert.match(projected.html, /pi-widget:select/);
  assert.match(projected.html, /data-scene-label/);
  // Plain non-SVG static HTML without script must still be rejected.
  assert.equal(parseBoardWidget(widget('<div><p>plain text only</p></div>')), null);
});
