'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseBoardScene: parse, parseBoardSceneWithDiagnostic } = require('../../electron/main/domains/team/board-scene.cjs');
const { directorPrompt } = require('./helpers/board-legacy/board-director.cjs');

const example = {
  kind: 'diagram', title: '文件同步', focus: '分发',
  nodes: [{ label:'接收',icon:'file' }, { label:'分发',icon:'cloud',detail:'两份数据' },
    { label:'展示',icon:'browser' },{ label:'入库',icon:'database' }],
  links: [{ from:'接收',to:'分发',label:'上传' },{ from:'分发',to:'展示' },{ from:'分发',to:'入库' }],
  takeaway: '只读副本',
};

function checkLayout(input) {
  const scene = parse(input);
  assert.equal(scene?.kind, 'canvas');
  assert.deepEqual(parse(scene, { allowMissingImages:true }), scene);
  assert.deepEqual(parse(input), scene);
  assert.equal(parse(input,{allowMissingImages:true}),null);
  const boxes = scene.elements.filter(el => el.kind === 'box');
  assert.equal(boxes.length,input.nodes.length);
  assert.equal(scene.elements.filter(el => el.kind === 'arrow').length,input.links?.length || 0);
  for (const [index, a] of boxes.entries()) {
    assert.equal(a.label, input.nodes[index].label);
    for (const b of boxes.slice(index + 1)) {
      assert.ok(a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y);
    }
  }
  return scene;
}

test('a caption-only graph compiles to deterministic selectable symbols and preserves link direction', () => {
  const scene = checkLayout(example);
  const center = scene.elements.find(el => el.emphasis);
  assert.equal(center.label, '分发');
  assert.equal(center.icon, 'cloud');
  assert.equal(center.shape, 'symbol');
  const arrow = scene.elements.find(el => el.label === '上传');
  assert.ok(arrow.from[0]<arrow.to[0]);
  assert.ok(arrow.to[0]<center.x + center.w/2);
  assert.equal(scene.elements.at(-1).text, '只读副本');
  assert.equal(parse({ ...example, nodes:[{label:'书',icon:'nonexistent'}], links:[], focus:'书' })
    .elements.find(el=>el.kind==='box').shape, 'rounded');
});

test('independent concepts, wrapped sequences, branching, parallel and cyclic edges keep their topology', () => {
  for (const count of [2, 4, 7, 12]) {
    const nodes = Array.from({length:count},(_, i)=>({ id:'节点'+i, label:'名称相同', detail:'旁注', icon:'book' }));
    const links = nodes.slice(1).map(({id},i)=>({ from:nodes[i].id, to:id, label:'下一步' }));
    const input = { kind:'diagram', title:'关系', nodes };
    checkLayout(input);
    checkLayout({ ...input, links });
    checkLayout({ ...input, links:[...links,links[0]] });
    checkLayout({ ...input, links:links.map(edge=>({...edge,from:nodes[0].id})) });
    checkLayout({ ...input, links:[...links,{from:nodes.at(-1).id,to:nodes[0].id}] });
  }
});

test('underspecified or unsafe model content cannot add relations or bypass final scene checks', () => {
  for (const patch of [
    {focus:'缺失'}, {nodes:[{label:'a'},{label:'a'}]}, {links:[{from:'接收',to:'未知'}]},
    {links:[{from:'接收',to:'接收'}]}, {takeaway:'<script>bad()</script>'},
    {title:'file:///etc/private'}, {html:'<img>'}, {nodes: Array(80).fill({label:'a'})},
    {nodes:[{ label:'a', icon:'https://outside.invalid/pic' }]},
  ]) assert.equal(parse({...example,...patch}),null);
  const scene = parse(example);
  scene.elements.find(el=>el.kind==='arrow').route = [[-1,.5]];
  assert.equal(parse(scene), null);
});

test('value encodings use a common zero, retain actual signed ratios, and do not round or invent samples', () => {
  const values = [-12,0,24,35.25].map((value,i)=>({label:'A'+i,value}));
  const data = {kind:'series',title:'变化',unit:'%',values,focus:'A2'};
  const {elements} = parse(data);
  const get = id => elements.find(x=>x.id===id);
  const base = get('baseline').points[0][1];
  const height = i => get('mark_'+i).points.map(([,y])=>base-y)
    .reduce((a,b)=>Math.abs(a)>Math.abs(b)?a:b);
  assert.equal(get('mark_0').points[0][1],base);
  assert.equal(get('mark_1'),undefined);
  assert.ok(Math.abs(height(0) / height(2) + .5) < .0001);
  assert.equal(get('mark_2').fill,'solid');
  assert.equal(get('mark_3').caption,'A3 · 35.25%');
  const line = parse({...data,mark:'line'}).elements.find(el=>el.id==='series');
  assert.equal(line.points.length,values.length);
  assert.equal(line.points[1][1],base);
  const trough = parse({ kind:'series', mark:'line', title:'变化',
    values:[5,3,9].map((value,i)=>({label:String(i),value})) }).elements;
  assert.ok(trough.find(el=>el.id==='value_1').y > trough.find(el=>el.id==='mark_1').cy);
  assert.ok(trough.find(el=>el.id==='value_2').y < trough.find(el=>el.id==='mark_2').cy);
  for (const value of [0, -1, 1e-300, 1e+300]) {
    assert.ok(parse({...data,values:values.map(item=>({...item,value}))}));
  }
  for (const value of [null,'12',Infinity]) {
    assert.equal(parse({...data,values:[...values,{label:'错误', value}]}),null);
  }
});

test('fresh graph resolves numeric zero, mixed ID types and edges without losing focus or groups', () => {
  const raw = {
    version: 2, kind: 'diagram', title: '请求\n流程', direction: 'TD', focus: 0,
    groups: [{ id: 0, label: '前端' }, { id: 1, label: '服务' }],
    nodes: [
      { id: 0, group: 0, label: '查询', detail: '读取\n结果', tone: 'blue' },
      { id: 1, group: '1', label: '接口', shape: 'rectangle', detail: '' },
    ],
    edges: [{ source: '0', target: 1, label: 'GET /api/users' }],
  };
  const fresh = { tolerateMinorOvershoot: true };
  const scene = parse(raw, fresh);
  assert.equal(scene.alt, '请求 流程');
  assert.deepEqual(scene.elements.filter(e => e.kind === 'zone').map(e => e.label), ['前端', '服务']);
  const [a, b] = scene.elements.filter(e => e.kind === 'box');
  assert.equal(a.emphasis, true);
  assert.equal(a.detail, '读取 结果');
  assert.equal(b.shape, 'rect');
  const [edge] = scene.elements.filter(e => e.kind === 'arrow');
  assert.equal(edge.label, 'GET /api/users');
  assert.ok(edge.from[1] < edge.to[1]);
  assert.deepEqual(parse(scene, { allowMissingImages: true }), scene);
  assert.equal(parse(raw, { ...fresh, allowMissingImages: true }), null);
  assert.equal(parse({ ...raw, extra: 'file:///tmp/private' }, fresh), null);
});

test('long IDs resolve before shortening, while ambiguous or dangling links cannot invent relationships', () => {
  const fresh = { tolerateMinorOvershoot: true };
  const left = '节点'.repeat(20) + '甲', right = '节点'.repeat(20) + '乙';
  const graph = {
    kind: 'diagram', title: '步骤', nodes: [{ id: left, label: '同名' }, { id: right, label: '同名' }],
    links: [{ from: left, to: right }], takeaway: '甲'.repeat(76) + '👩‍💻更多',
  };
  const scene = parse(graph, fresh);
  assert.equal(scene.elements.filter(e => e.kind === 'arrow').length, 1);
  assert.equal(scene.elements.at(-1).text, '甲'.repeat(76) + '…');
  for (const to of ['同名', '不存在']) {
    const result = parseBoardSceneWithDiagnostic({ ...graph, links: [{ from: left, to }] }, fresh);
    assert.equal(result.scene, null);
    assert.match(result.rejectReason, /\/links\/0\/to:/);
    assert.ok(!result.rejectReason.includes(to));
  }
});

test('series preserves decimal strings and zero but never coerces or drops missing measurements', () => {
  const fresh = { tolerateMinorOvershoot: true };
  const series = value => ({ kind: 'series', title: '趋势', mark: 'line', values: [
    { label: '甲', value: '-1.2e1' }, { label: '乙', value }, { label: '丙', value: 1 },
  ] });
  const scene = parse(series('0'), fresh);
  assert.equal(scene.elements.find(e => e.id === 'value_0').text, '-12');
  assert.equal(scene.elements.find(e => e.id === 'value_1').text, '0');
  for (const value of [null, false, '', ' ', [], 'NaN', '0x10', '12%', '1e999']) {
    assert.equal(parseBoardSceneWithDiagnostic(series(value), fresh).rejectReason, 'series_compose(/values/1/value:type)');
  }
});

test('dense horizontal bands reserve space for their labels and contain all boxes above the takeaway', () => {
  for (const count of [3, 4, 5]) {
    const groups = Array.from({ length: count }, (_, i) => ({ id: 'g' + i, label: '第' + i + '层' }));
    const nodes = Array.from({ length: 12 }, (_, i) => ({
      id: 'n' + i, group: groups[i % count].id, label: '模块' + i, detail: '节点说明', icon: 'server',
    }));
    const scene = checkLayout({
      kind: 'diagram', direction: 'TB', title: '分层架构'.repeat(8), takeaway: '每层负责自己的数据'.repeat(6),
      groups, nodes, links: nodes.slice(1).map(({ id }, i) => ({ from: nodes[i].id, to: id })),
    });
    const zones = scene.elements.filter(e => e.kind === 'zone');
    const boxes = scene.elements.filter(e => e.kind === 'box');
    for (const [i, box] of boxes.entries()) {
      const zone = zones[i % count];
      assert.ok(zone.sideLabelWidth > 0);
      if (box.h * 540 < 96) assert.equal(box.shape, 'rounded');
      assert.ok(box.x >= zone.x + zone.w * zone.sideLabelWidth && box.x + box.w <= zone.x + zone.w);
      assert.ok(box.y >= zone.y && box.y + box.h <= zone.y + zone.h);
      assert.ok(box.y + box.h < scene.elements.at(-1).y);
    }
    assert.deepEqual(parse(scene, { allowMissingImages: true }), scene);
  }
});

test('short same-column links still point toward their target when both boxes fill the available space', () => {
  const scene = checkLayout({
    kind: 'diagram', direction: 'LR', title: '分组', focus: 'a',
    groups: [{ id: 'g1', label: '输入' }, { id: 'g2', label: '输出' }],
    nodes: [{ id: 'a', label: '解析', group: 'g1' }, { id: 'b', label: '结果', group: 'g2' },
      { id: 'c', label: '检查', group: 'g1' }],
    links: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'c', to: 'a' }],
  });
  const [, down, up] = scene.elements.filter(e => e.kind === 'arrow');
  assert.ok((down.to[1] - down.from[1]) * 540 > 8);
  assert.ok((up.from[1] - up.to[1]) * 540 > 8);
});

test('only relevant syntax is sent to the drawing director for explicit modes', () => {
  assert.match(directorPrompt('sketch'), /"kind":"diagram"/);
  assert.match(directorPrompt('sketch'), /"kind":"series"/);
  assert.doesNotMatch(directorPrompt('sketch'), /<script>/);
  assert.doesNotMatch(directorPrompt('interactive'), /iconName|arrow \{/);
  assert.match(directorPrompt('image'), /annotations/);
});

test('simple text nodes are selectable and an excessive graph never becomes a partial drawing', () => {
  const fresh = { tolerateMinorOvershoot: true };
  const graph = { kind: 'diagram', title: '步骤', nodes: ['输入', '输出'], links: [{ from: '输入', to: '输出' }] };
  assert.equal(parse(graph, fresh).elements.filter(item => item.kind === 'arrow').length, 1);
  const nodes = Array.from({ length: 19 }, (_, i) => ({ label: '第' + i + '步' }));
  assert.equal(parseBoardSceneWithDiagnostic({ ...graph, nodes }, fresh).rejectReason, 'diagram_compose(/nodes:maxItems)');
});

test('Track A groups (TB layers & LR compare) and radial direction compile without overlaps', () => {
  const layered = checkLayout({
    kind: 'diagram', title: '分层架构', direction: 'TB',
    groups: [
      { id: 'ui', label: '渲染层', tone: 'teal' },
      { id: 'ipc', label: '桥接层', tone: 'accent' },
      { id: 'core', label: '主进程', tone: 'violet' },
    ],
    nodes: [
      { id: 'web', label: 'React UI', group: 'ui', icon: 'browser' },
      { id: 'preload', label: 'Preload', group: 'ipc', icon: 'lock' },
      { id: 'main', label: 'Electron Main', group: 'core', icon: 'server' },
      { id: 'db', label: 'SQLite', group: 'core', icon: 'database' },
    ],
    links: [
      { from: 'web', to: 'preload', label: 'invoke' },
      { from: 'preload', to: 'main', label: 'IPC' },
      { from: 'main', to: 'db', label: '读写' },
    ],
    takeaway: '隔离渲染进程与主进程',
  });
  const zones = layered.elements.filter(el => el.kind === 'zone');
  assert.equal(zones.length, 3);
  assert.ok(zones[0].y < zones[1].y && zones[1].y < zones[2].y);

  const compare = checkLayout({
    kind: 'diagram', title: '方案对比', direction: 'LR',
    groups: [
      { id: 'a', label: '手绘风格', tone: 'accent' },
      { id: 'b', label: '极简风格', tone: 'teal' },
    ],
    nodes: [
      { id: 's1', label: '自然双笔触', group: 'a' },
      { id: 's2', label: '暖白纸纹', group: 'a' },
      { id: 'm1', label: '利落几何线', group: 'b' },
      { id: 'm2', label: '零视觉噪点', group: 'b' },
    ],
  });
  const compareZones = compare.elements.filter(el => el.kind === 'zone');
  assert.equal(compareZones.length, 2);
  assert.ok(compareZones[0].x < compareZones[1].x);

  const radial = checkLayout({
    kind: 'diagram', title: '西游记人物关系', direction: 'radial', focus: 'wukong',
    nodes: [
      { id: 'wukong', label: '孙悟空', icon: 'flame' },
      { id: 'tangseng', label: '唐僧', icon: 'scroll' },
      { id: 'bajie', label: '猪八戒', icon: 'user' },
      { id: 'shaseng', label: '沙僧', icon: 'shield' },
      { id: 'bailong', label: '白龙马', icon: 'compass' },
    ],
    links: [
      { from: 'wukong', to: 'tangseng', label: '护送' },
      { from: 'wukong', to: 'bajie', label: '师兄弟' },
      { from: 'wukong', to: 'shaseng', label: '师兄弟' },
      { from: 'wukong', to: 'bailong', label: '同行' },
    ],
  });
  const center = radial.elements.find(el => el.kind === 'box' && el.emphasis);
  assert.equal(center.label, '孙悟空');
  assert.ok(Math.abs((center.x + center.w / 2) - 0.5) < 0.08);
});

test('complex diagrams expand logical canvasSize beyond 960x540 and roundtrip cleanly', () => {
  const nodes = Array.from({ length: 14 }, (_, i) => ({
    id: 'n' + i,
    label: '核心节点 ' + (i + 1),
    detail: '具体职责说明与约束条件',
    shape: 'rounded',
    icon: 'cpu',
  }));
  const links = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id, label: '传递' }));
  const large = checkLayout({
    kind: 'diagram',
    title: '大型系统架构全景图',
    direction: 'LR',
    nodes,
    links,
    takeaway: '复杂架构自动扩展逻辑画布，在无限画布中自由平移缩放查看细节。',
  });
  assert.deepEqual(large.canvasSize, [1680, 1020]);
  assert.deepEqual(parse(large, { allowMissingImages: true }), large);
});

test('unobstructed single-hop fan-out links straighten without Dagre elbow waypoints', () => {
  const scene = checkLayout({
    kind: 'diagram',
    title: 'AI 里的 tan',
    direction: 'TB',
    focus: 'tan',
    nodes: [
      { id: 'tan', label: 'tan', detail: '常见歧义', icon: 'calculator' },
      { id: 'a', label: 'Tan 姓氏', detail: '作者姓', icon: 'user' },
      { id: 'b', label: 'TAN 贝叶斯', detail: '图模型', icon: 'network' },
      { id: 'c', label: 'tanh', detail: '双曲正切', icon: 'check' },
      { id: 'd', label: '三角 tan', detail: '无界奇点', icon: 'alert' },
    ],
    links: [
      { from: 'tan', to: 'a', label: '作者姓' },
      { from: 'tan', to: 'b', label: '同名算法' },
      { from: 'tan', to: 'c', label: '实际常指' },
      { from: 'tan', to: 'd', label: '数学上指' },
    ],
  });
  const arrows = scene.elements.filter(el => el.kind === 'arrow');
  assert.equal(arrows.length, 4);
  for (const arrow of arrows) {
    assert.equal(arrow.route, undefined);
  }
});

test('grouped diagrams use vibrant tones, barycenter ordering, gutter routing and spacious canvas', () => {
  const scene = parse({
    kind: 'diagram',
    title: 'tan 与 AI 中的常见替代方案',
    direction: 'TB',
    groups: [
      { id: 'math', label: '三角函数 tan' },
      { id: 'ai', label: 'AI 实际使用' },
      { id: 'other', label: '同名无关' },
    ],
    nodes: [
      { id: 'tan', label: 'tan θ', detail: 'sin θ / cos θ', shape: 'symbol', icon: 'calculator', group: 'math' },
      { id: 'pole', label: '奇点', detail: 'cos θ = 0 处无定义', shape: 'symbol', icon: 'alert', group: 'math' },
      { id: 'unbounded', label: '无界', detail: '值域全体实数', shape: 'symbol', icon: 'spark', group: 'math' },
      { id: 'sincos', label: 'sin/cos 成对', detail: '位置编码与旋转', shape: 'symbol', icon: 'compass', group: 'ai' },
      { id: 'tanh', label: 'tanh(x)', detail: '双曲正切激活', shape: 'symbol', icon: 'check', group: 'ai' },
      { id: 'gate', label: '门控网络', detail: 'LSTM / GRU 常用', shape: 'symbol', icon: 'cpu', group: 'ai' },
      { id: 'tan_alg', label: 'TAN 算法', detail: '树增强朴素贝叶斯', shape: 'symbol', icon: 'network', group: 'other' },
      { id: 'tan_name', label: 'Tan 姓氏', detail: '论文作者姓氏', shape: 'symbol', icon: 'user', group: 'other' },
    ],
    links: [
      { from: 'tan', to: 'pole', label: '接近奇点' },
      { from: 'tan', to: 'unbounded', label: '导致无界' },
      { from: 'tan', to: 'tanh', label: '常误指' },
      { from: 'unbounded', to: 'sincos', label: '工程改用' },
      { from: 'pole', to: 'sincos', label: '避开奇点' },
      { from: 'tanh', to: 'gate', label: '用于门控' },
      { from: 'tan', to: 'tan_alg', label: '仅同名' },
    ],
    takeaway: 'AI 中常说的是 tanh；角度信息通常用 sin/cos 成对表示。',
  }, { tolerateMinorOvershoot: true });

  // 1. Expanded spacious logical canvas for multi-group 8+ node diagrams
  assert.deepEqual(scene.canvasSize, [1440, 900]);

  // 2. Vibrant distinct tones auto-assigned to zones, boxes, and arrows (no dull muted fallback)
  const zones = scene.elements.filter(el => el.kind === 'zone');
  assert.equal(zones.length, 3);
  const zoneTones = new Set(zones.map(z => z.tone));
  assert.equal(zoneTones.size, 3);
  assert.ok(!zoneTones.has('muted'));

  const boxes = new Map(scene.elements.filter(el => el.kind === 'box').map(b => [b.label, b]));
  for (const box of boxes.values()) {
    assert.notEqual(box.tone, 'muted');
    assert.equal(box.shape, 'rounded', `grouped symbol node ${box.label} with detail should upgrade to rounded card`);
  }

  // 3. Barycenter ordering aligns tanh under tan (left) and sincos under unbounded (right) to avoid crossings
  assert.ok(boxes.get('tan θ').x < boxes.get('无界').x);
  assert.ok(boxes.get('tanh(x)').x < boxes.get('sin/cos 成对').x);

  // 4. Non-adjacent intra-band, cross-band, and multi-band links get bounded obstacle-avoiding routes
  const arrows = scene.elements.filter(el => el.kind === 'arrow');
  for (const arrow of arrows) {
    assert.notEqual(arrow.tone, 'muted');
    if (arrow.route) {
      for (const [rx, ry] of arrow.route) {
        assert.ok(rx >= 0 && rx <= 1 && ry >= 0 && ry <= 1, `route waypoint out of bounds: ${rx}, ${ry}`);
      }
    }
  }
  const byLabel = new Map(arrows.map(a => [a.label, a]));
  assert.equal(byLabel.get('导致无界')?.route?.length, 2, 'non-adjacent intra-band link should detour cleanly');
  assert.equal(byLabel.get('常误指')?.route, undefined, 'vertically aligned cross-band link drops straight');
  assert.equal(byLabel.get('避开奇点')?.route?.length, 2, 'diagonal cross-band link should route through inter-band gutter');
  assert.equal(byLabel.get('仅同名')?.route?.length, 2, 'multi-band skip link should route along outer margin');
});

test('freeform canvas repair prevents zone header overlap, card overflow, and monochrome zones', () => {
  // Reproduces a raw LLM 3-column canvas where boxes overlap zone titles & long labels would overflow zone edges.
  const scene = parse({
    version: 2,
    kind: 'canvas',
    canvasSize: [1440, 900],
    alt: '架构约束复盘',
    elements: [
      { kind: 'zone', id: 'z1', label: '被执行的约束', tone: 'muted', x: 0.04, y: 0.24, w: 0.28, h: 0.44 },
      { kind: 'zone', id: 'z2', label: '代价', tone: 'muted', x: 0.36, y: 0.24, w: 0.28, h: 0.44 },
      { kind: 'zone', id: 'z3', label: '真正的风险', tone: 'muted', x: 0.68, y: 0.24, w: 0.28, h: 0.44 },
      { kind: 'box', id: 'b1', label: '跨域只走公共入口', detail: '31 个域里 237 处跨域调用，深引用为零', shape: 'rounded', icon: 'network', tone: 'teal', x: 0.05, y: 0.26, w: 0.26, h: 0.16 },
      { kind: 'box', id: 'b2', label: 'defineLazyFacade 26 行', detail: '惰性 getter 消解 CJS 循环引用与依赖加载', shape: 'rounded', icon: 'lock', tone: 'ink', x: 0.05, y: 0.46, w: 0.26, h: 0.16 },
      { kind: 'box', id: 'b3', label: 'Agent 循环外包给 Durable', detail: '12 万行主进程几乎不含模型调用，只做接入', shape: 'rounded', icon: 'package', tone: 'ink', x: 0.37, y: 0.26, w: 0.26, h: 0.16 },
      { kind: 'box', id: 'b4', label: '执行语义控制力弱', detail: '重试、压缩只能经请求边界回调间接影响上游', shape: 'rounded', icon: 'alert', tone: 'warning', x: 0.37, y: 0.45, w: 0.26, h: 0.16 },
      { kind: 'box', id: 'b5', label: '粒度不均', detail: 'browser 31 文件对 storage 1 文件', shape: 'rounded', icon: 'scale', tone: 'ink', x: 0.69, y: 0.26, w: 0.26, h: 0.12 },
      { kind: 'box', id: 'b6', label: '文档漂移', detail: '能力表路径失效、目录树是旧版', shape: 'rounded', icon: 'file', tone: 'warning', x: 0.69, y: 0.39, w: 0.26, h: 0.12 },
      { kind: 'box', id: 'b7', label: '44 个 QA 脚本未进 CI', detail: '窗口、CDP、PTY、SSH 路径靠自觉维护', shape: 'rounded', icon: 'terminal', tone: 'warning', x: 0.69, y: 0.52, w: 0.26, h: 0.12 },
    ],
  }, { tolerateMinorOvershoot: true });

  const byId = new Map(scene.elements.map(el => [el.id, el]));
  const zones = [byId.get('z1'), byId.get('z2'), byId.get('z3')];
  const zoneTones = new Set(zones.map(z => z.tone));
  assert.equal(zoneTones.size, 3, 'multi-zone monochrome canvas should receive distinct semantic tones');
  assert.ok(!zoneTones.has('muted'));

  const headerMinClear = 44 / 900;
  const groups = [
    [byId.get('z1'), [byId.get('b1'), byId.get('b2')]],
    [byId.get('z2'), [byId.get('b3'), byId.get('b4')]],
    [byId.get('z3'), [byId.get('b5'), byId.get('b6'), byId.get('b7')]],
  ];
  for (const [zone, cards] of groups) {
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      assert.ok(card.x >= zone.x + 0.005, `${card.id} left edge overflows ${zone.id}`);
      assert.ok(card.x + card.w <= zone.x + zone.w - 0.005, `${card.id} right edge overflows ${zone.id}`);
      assert.ok(card.y >= zone.y + headerMinClear - 0.002, `${card.id} overlaps ${zone.id} header`);
      assert.ok(card.y + card.h <= zone.y + zone.h - 0.004, `${card.id} bottom edge overflows ${zone.id}`);
      if (i > 0) {
        const prev = cards[i - 1];
        assert.ok(card.y >= prev.y + prev.h + 0.005, `${card.id} overlaps ${prev.id}`);
      }
    }
  }
});

test('compiled links carry validated box references for reflow without coordinates', () => {
  const scene = checkLayout(example);
  const arrow = scene.elements.find(el => el.label === '上传');
  assert.equal(arrow.fromId, 'node_0');
  assert.equal(arrow.toId, 'node_1');
  for (const invalid of [arrow.fromId, 'heading', 'missing', undefined]) {
    arrow.toId = invalid;
    assert.equal(parse(scene, { allowMissingImages:true }), null);
  }
});
