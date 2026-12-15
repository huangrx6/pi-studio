'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBoardScene, parseBoardSceneWithDiagnostic, parseJsonTolerant } = require('../../electron/main/domains/team/board-scene.cjs');
const { SYSTEM_PROMPT } = require('./helpers/board-legacy/board-director.cjs');
const schema = require('../../electron/main/domains/team/board-scene.v2.schema.json');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const canvas = elements => ({ version:2, kind:'canvas', alt:'画布', elements });
const area = { x:.01,y:.04,w:.9,h:.4 };
const table = { ...area, kind:'table', id:'table', columns:['甲','乙'], rows:[['A','B']] };
const formula = { ...area, kind:'formula', id:'formula', tex:'E=mc^2' };
const assetId = 'asset_12345678-1234-4321-bcde-123456789012';
const picture = { ...area, kind:'image', id:'picture', assetId, alt:'示意图' };

test('director vocabulary and constraints follow the bundled scene schema', () => {
  assert.ok(!SYSTEM_PROMPT.includes('undefined'));
  for (const ref of schema.$defs.element.oneOf) {
    const atom = schema.$defs[ref.$ref.split('/').pop()];
    const line = SYSTEM_PROMPT.split('\n').find(line => line.startsWith(atom.properties.kind.const + ' {'));
    assert.ok(line, atom.properties.kind.const);
    for (const [name, prop] of Object.entries(atom.properties)) {
      if (['id', 'kind', 'tone'].includes(name)) continue;
      assert.ok(line.includes(name + (atom.required.includes(name) ? '(' : '?(')), line);
      if (prop.maxLength) assert.ok(line.includes('≤' + prop.maxLength), name);
      for (const choice of prop.enum || []) assert.ok(line.includes(choice), choice);
    }
  }
});

test('wrappers and structural trailing commas do not alter quoted punctuation or widget strings', () => {
  const alt = '双引号 " 转义 \\ ,] ,} { 结束';
  const html = '<svg><text>},] 和 ,}</text></svg>';
  const obj = { kind: 'widget', version: 1, alt, html };
  const raw = JSON.stringify(obj).slice(0, -1) + ',}';
  assert.deepEqual(parseBoardScene(raw + '\n绘制完成。'), obj);
  assert.deepEqual(parseJsonTolerant('说明\n\x60\x60\x60json\n{"a":[{"b":1,},],}\n\x60\x60\x60'), { a: [{ b: 1 }] });
  for (const bad of [raw + raw, '[' + raw + ']', raw.slice(0, -1), '{"nested":' + raw, '{"k":[,]}']) {
    assert.equal(parseJsonTolerant(bad), null);
  }
  assert.equal(parseBoardScene(raw, { allowMissingImages: true, tolerateMinorOvershoot: true }), null);
});

test('fresh freeform points and table numbers are normalized, then checked using the actual element kind', () => {
  const fresh = { tolerateMinorOvershoot: true };
  const arrow = { kind: 'arrow', id: 'a', from: { x: '0.1', y: 0.6 }, to: ['1.01', '.6'] };
  const raw = canvas([{ ...table, x: '0.01', rows: [['值', 0]] }, arrow]);
  const scene = parseBoardScene(raw, fresh);
  assert.deepEqual(scene.elements[0].rows, [['值', '0']]);
  assert.deepEqual(scene.elements[1].from, [.1, .6]);
  assert.deepEqual(scene.elements[1].to, [1, .6]);
  assert.deepEqual(parseBoardScene(scene, { allowMissingImages: true }), scene);
  assert.equal(parseBoardScene(raw, { ...fresh, allowMissingImages: true }), null);
  const diagnose = item => parseBoardSceneWithDiagnostic(canvas([item]), fresh).rejectReason;
  assert.equal(diagnose({ ...arrow, to: [2, .5] }), 'canvas_schema(/elements/0/to/0:maximum)');
  assert.equal(diagnose({ ...arrow, from: undefined }), 'canvas_schema(/elements/0/from:required)');
  assert.equal(diagnose({ ...table, rows: [['缺了一列']] }), 'canvas_geometry(/elements/0/rows:columns)');
  assert.equal(diagnose({ ...formula, tex: '\\htmlId{bad}{x}' }), 'canvas_geometry(/elements/0/tex:formula)');
  assert.equal(diagnose(picture), 'canvas_geometry(/elements/0/assetId:unbound)');
  assert.equal(diagnose({ ...arrow, ignored: 'https://evil.invalid' }), 'canvas_safe_text');
  assert.equal(parseBoardSceneWithDiagnostic({ kind: 'private text' }, fresh).parsedKind, '');
});

test('only local quoted paint references bypass color checks and widget diagnostics never echo source', () => {
  const input = html => ({ version: 1, kind: 'widget', alt: '图例', html: '<svg>' + html + '</svg>' });
  const fragment = input('<defs><marker id="abc"/></defs><path marker-end="url(\'#abc\')"/>');
  assert.deepEqual(parseBoardScene(fragment), fragment);
  for (const [markup, cause] of [
    ['<path stroke="#abc"/>', 'widget_color'],
    ['<path stroke="url(\'https://invalid.test/#abc\')"/>', 'widget_url_or_control'],
    ['<path onclick="jump()"/>', 'widget_attribute'],
    ['<script>fetch("/test")</script>', 'widget_script'],
  ]) {
    assert.equal(parseBoardSceneWithDiagnostic(input(markup)).rejectReason, cause);
  }
});

test('director fixtures cover all atoms and both cached and unbound illustrations', async () => {
  const group = await import('../../scripts/qa/fixtures/board-scenes.mjs');
  const kinds = new Set();
  for (const scene of [...Object.values(group),canvas([table,formula,picture])]) {
    assert.deepEqual(parseBoardScene(JSON.stringify(scene),{assets:[{assetId}]}),scene);
    for (const el of scene.elements) kinds.add(el.kind);
  }
  assert.equal(kinds.size, schema.$defs.element.oneOf.length);
  const slot = structuredClone(group.illustration);
  slot.imageSlot.assetId = assetId;
  assert.equal(parseBoardScene(slot,{ assets:[{assetId}] }),null);
  assert.deepEqual(parseBoardScene(slot,{assets:[{assetId}],allowMissingImages:true}),slot);
  assert.deepEqual(parseBoardScene(slot,{assets:[],allowMissingImages:true}),group.illustration);
  slot.imageSlot.annotations[0].id=slot.elements[0].id;
  assert.equal(parseBoardScene(slot,{allowMissingImages:true}),null);
  assert.equal(parseBoardScene(canvas([picture])),null);
  for (const name of schema.$defs.iconName.enum) {
    assert.ok(SYSTEM_PROMPT.includes(name));
    assert.ok(parseBoardScene(canvas([{ ...area, kind:'icon',id:'icon',name }])));
  }
});

test('normalized bounds, references, executable content and drawing budgets are checked before IPC', () => {
  const node = {kind:'path', id:'line', points:[[0,0],[1,1]]};
  for (const el of [
    {...table,x:.5}, {...table,x:-.0001}, {...table,y:2}, {...table,h:0}, {...table,rows:[['丢失']]},
    {...table,columns:Array(6).fill('a')}, {...table,rows:Array(7).fill(['a','b'])},
    {...node,curve:'bezier'}, {...node,points:Array(110).fill([.1,.5])},
    {kind:'ellipse',id:'round',cx:.1,cy:.25,rx:.2,ry:.1},
    {kind:'arrow',id:'a',from:[.1,.1],to:[.1,.1]},
    {kind:'text',id:'note',...area,text:'<script>alert()</script>'},
    {kind:'canvas',id:'nested',elements:[formula]}, {...formula,tex:'\\htmlStyle{display:none}{x}'},
    {...formula,tone:'orange'}, {...picture,src:'file:///test'},
  ]) assert.equal(parseBoardScene(canvas([el])),null,el.kind);
  assert.equal(parseBoardScene(canvas([table,table])),null);
  assert.equal(parseBoardScene(canvas([])),null);
  assert.equal(parseBoardScene({...canvas([formula]),action:'open'}),null);
  assert.equal(parseBoardScene(canvas(Array.from({length:6},(_,i)=>({...node,id:'n'+i,points:Array(90).fill([0,1])})))),null);
});

test('director routes interactive examples to validated widgets and keeps network APIs out', async () => {
  const {widgets}=await import('../../scripts/qa/board-widget-samples.mjs');
  for (const widget of Object.values(widgets)) {
    assert.ok(parseBoardScene(widget),widget.alt);
    const unsafe = {...widget,html:widget.html.replace('<script>','<script>fetch("/");')};
    assert.equal(parseBoardScene(unsafe),null);
  }
  const local = readFileSync(path.resolve(__dirname,'../../web/src/features/team/board-local.ts'),'utf8');
  assert.doesNotMatch(local,/trigonometry|unitCircle|Math\.(cos|sin)|西游记|孙悟空/);
});

test('technical routes and JSX component names pass safeText while OS paths and HTML stay blocked', () => {
  const { safeText } = require('../../electron/main/domains/team/board-scene.cjs');
  for (const ok of ['/api/users', 'GET /v1/threads', '<App>', 'Array<string>', 'electron/main/index.cjs']) {
    assert.equal(safeText(ok), true, ok);
  }
  for (const bad of ['/Users/me/secret.png', '/etc/passwd', '~/private', '../escape', '<svg onload="x">', '<script>1</script>', 'https://a.invalid']) {
    assert.equal(safeText(bad), false, bad);
  }
});

test('Track B freeform sanitizer tolerates minor overshoot, expands cramped boxes and clips stabbing arrows', () => {
  const raw = '这里是你请求的图解：\n```json\n' + JSON.stringify({
    version: 2, kind: 'canvas', alt: '组件调用 /api/users',
    elements: [
      { id: 'app', kind: 'box', shape: 'rounded', x: 0.08, y: 0.3, w: 0.05, h: 0.2, label: '<App> 主界面', icon: 'nonexistent' },
      { id: 'api', kind: 'box', shape: 'rounded', x: 0.65, y: 0.3, w: 0.38, h: 0.2, label: 'POST /api/users' },
      { id: 'call', kind: 'arrow', from: [0.11, 0.4], to: [0.75, 0.4], label: '请求' },
    ],
  }) + '\n```';
  const parsed = parseBoardScene(raw, { tolerateMinorOvershoot: true });
  assert.ok(parsed);
  const [appBox, apiBox, arrow] = parsed.elements;
  assert.equal(appBox.icon, undefined);
  assert.ok(appBox.w > 0.05, 'cramped box should expand to fit label');
  assert.ok(apiBox.x + apiBox.w <= 1, 'minor overshoot should clamp cleanly');
  assert.ok(arrow.from[0] >= appBox.x + appBox.w, 'arrow start should clip to box border');
  assert.ok(arrow.to[0] <= apiBox.x, 'arrow end should clip to box border');
});
