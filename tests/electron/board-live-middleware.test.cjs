'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseLiveBoardText,
  stripLiveBoardSteps,
  shouldUseLiveBoard,
  createLiveBoardPlugin,
  createTurnPlugins,
  runPromptPlugins,
  runStreamPlugins,
  runFinalizePlugins,
} = require('./helpers/board-legacy/board-live-middleware.cjs');
const {
  createLiveBoardState,
  applyLiveBoardOp,
  buildStreamingScene,
  buildSettledScene,
} = require('./helpers/board-legacy/board-live-layout.cjs');
const { parseBoardScene } = require('../../electron/main/domains/team/board-scene.cjs');

test('parseLiveBoardText holds back partial :::board prefixes and strips complete directives cleanly', () => {
  const step1 = parseLiveBoardText('第一段正文\n:::bo', { final: false });
  assert.equal(step1.text, '第一段正文');
  assert.equal(step1.heldBack, true);
  assert.equal(step1.ops.length, 0);

  const step2 = parseLiveBoardText(
    '第一段正文\n:::board {"op":"init","title":"架构图","layout":"columns","groups":[{"id":"g1","label":"前端","tone":"accent"},{"id":"g2","label":"后端","tone":"teal"}]}\n:::board {"op":"no',
    { final: false },
  );
  assert.equal(step2.text, '第一段正文');
  assert.equal(step2.heldBack, true);
  assert.equal(step2.ops.length, 1);
  assert.equal(step2.ops[0].op, 'init');

  const step3 = parseLiveBoardText(
    '第一段正文\n:::board {"op":"init","title":"架构图"}\n:::board {broken json\n第二段正文\n:::board {"op":"node","id":"n1","label":"核心节点"}',
    { final: true },
  );
  assert.equal(step3.text, '第一段正文\n第二段正文');
  assert.equal(step3.ops.length, 2);
  assert.equal(step3.ops[1].id, 'n1');
});

test('parseLiveBoardText preserves :::board examples inside markdown code fences', () => {
  const md = [
    '示例代码：',
    '```text',
    ':::board {"op":"init","title":"示例"}',
    '```',
    ':::board {"op":"init","title":"真实图解"}',
  ].join('\n');
  const parsed = parseLiveBoardText(md, { final: true });
  assert.equal(parsed.ops.length, 1);
  assert.equal(parsed.ops[0].title, '真实图解');
  assert.match(parsed.text, /```text\n:::board \{"op":"init","title":"示例"\}\n```/);
});

test('incremental streaming layout locks existing node coordinates and materializes pending links on arrival', () => {
  const state = createLiveBoardState();
  applyLiveBoardOp(state, {
    op: 'init',
    title: '架构约束复盘',
    layout: 'columns',
    groups: [
      { id: 'g1', label: '被执行的约束', tone: 'teal' },
      { id: 'g2', label: '代价', tone: 'warning' },
      { id: 'g3', label: '真正的风险', tone: 'negative' },
    ],
  });
  applyLiveBoardOp(state, { op: 'node', id: 'n1', group: 'g1', label: '跨域只走公共入口', detail: '237 处调用零深引用', icon: 'network', emphasis: true });
  // Emit link before target n3 exists: must wait without crashing.
  applyLiveBoardOp(state, { op: 'link', from: 'n1', to: 'n3', label: '依赖' });

  const frame1 = buildStreamingScene(state);
  assert.ok(frame1);
  assert.ok(parseBoardScene(frame1, { fresh: true }), 'frame1 should pass BoardScene v2 validation');
  const n1Frame1 = frame1.elements.find(el => el.kind === 'box' && el.label === '跨域只走公共入口');
  assert.ok(n1Frame1);
  assert.equal(frame1.elements.filter(el => el.kind === 'arrow').length, 0);

  // Append n2 in g1 and n3 in g2: n1 coordinates must remain 100% locked.
  applyLiveBoardOp(state, { op: 'node', id: 'n2', group: 'g1', label: 'defineLazyFacade', detail: '26 行惰性门面', icon: 'lock' });
  applyLiveBoardOp(state, { op: 'node', id: 'n3', group: 'g2', label: '外包 Durable', detail: '主进程只做接入层', icon: 'package' });
  applyLiveBoardOp(state, { op: 'takeaway', text: '设计本身没问题，最脆的是文档与超大文件。' });

  const frame2 = buildStreamingScene(state);
  assert.ok(parseBoardScene(frame2, { fresh: true }), 'frame2 should pass BoardScene v2 validation');
  const n1Frame2 = frame2.elements.find(el => el.id === n1Frame1.id);
  assert.deepEqual(
    { x: n1Frame2.x, y: n1Frame2.y, w: n1Frame2.w, h: n1Frame2.h },
    { x: n1Frame1.x, y: n1Frame1.y, w: n1Frame1.w, h: n1Frame1.h },
    'existing node must not shift while new nodes stream in',
  );
  assert.equal(frame2.elements.filter(el => el.kind === 'arrow').length, 1, 'pending link should materialize once n3 arrives');

  const settled = buildSettledScene(state);
  assert.ok(settled);
  assert.equal(settled.kind, 'canvas');
  assert.ok(settled.elements.some(el => el.kind === 'callout' && el.text.includes('文档')));
});

test('turnPlugins pipeline is pluggable, keeps stable revisionId across stream -> finalize, and supports skip/fallback', () => {
  assert.equal(shouldUseLiveBoard({ boardAutoDraw: false, boardDefaultMode: 'auto', boardModelRef: '' }), false);
  assert.equal(shouldUseLiveBoard({ boardAutoDraw: true, boardDefaultMode: 'interactive', boardModelRef: '' }), false);
  assert.equal(shouldUseLiveBoard({ boardAutoDraw: true, boardDefaultMode: 'auto', boardModelRef: 'local' }), false);
  assert.equal(shouldUseLiveBoard({ boardAutoDraw: true, boardDefaultMode: 'sketch', boardModelRef: '' }), true);

  const plugins = createTurnPlugins({
    boardPrefs: { boardAutoDraw: true, boardDefaultMode: 'auto', boardModelRef: '' },
    turn: { includeInput: true },
  });
  assert.equal(plugins.length, 1);

  const enriched = runPromptPlugins(plugins, '分析一下当前架构');
  assert.match(enriched, /:::board/);

  const streamChunk = [
    '先看核心架构：',
    ':::board {"op":"init","title":"系统架构","layout":"columns","groups":[{"id":"g1","label":"入口层","tone":"accent"},{"id":"g2","label":"执行层","tone":"teal"}]}',
    ':::board {"op":"node","id":"n1","group":"g1","label":"IPC 门面","icon":"network"}',
    ':::board {"op":"node","id":"n2","group":"g2","label":"Durable 运行时","icon":"cpu"}',
    ':::board {"op":"link","from":"n1","to":"n2","label":"调度"}',
  ].join('\n');

  const liveRes = runStreamPlugins(plugins, streamChunk + '\n:::boa');
  assert.equal(liveRes.text, '先看核心架构：');
  assert.ok(liveRes.payloadPatch?.boardDrawing?.live);
  const streamRev = liveRes.payloadPatch.boardDrawing.revisionId;
  assert.match(streamRev, /^[a-f0-9-]{36}$/);

  const finalRes = runFinalizePlugins(
    plugins,
    streamChunk + '\n:::board {"op":"takeaway","text":"分层清晰，解耦彻底。"}\n总体非常稳健。',
    { threadId: 't_1', answerEventId: 'e_1', model: 'deepseek/v4.1', durationMs: 3200, thinking: '思考过程' },
  );
  assert.equal(finalRes.handledAutoDraw, true);
  assert.equal(finalRes.text, '先看核心架构：\n总体非常稳健。');
  assert.equal(finalRes.payloadPatch.boardDrawing.revisionId, streamRev, 'revisionId must stay stable to avoid remount flash');
  assert.ok(finalRes.payloadPatch.boardDrawing.scenesByMode.sketch?.scene);

  // Explicit skip prevents fallback draw call.
  const skipPlugin = [createLiveBoardPlugin({ mode: 'auto' })];
  const skipRes = runFinalizePlugins(skipPlugin, '你好！请问有什么可以帮您？\n:::board {"op":"skip"}', {});
  assert.equal(skipRes.handledAutoDraw, true);
  assert.equal(skipRes.payloadPatch, null);

  // Long reply with no :::board directives leaves handledAutoDraw=false for post-turn fallback.
  const fallbackPlugin = [createLiveBoardPlugin({ mode: 'auto' })];
  const longProse = '这是一个非常详细的架构分析回复，包含了很多技术细节和分层说明。'.repeat(5);
  const fallbackRes = runFinalizePlugins(fallbackPlugin, longProse, {});
  assert.equal(fallbackRes.handledAutoDraw, false);
});

test('a compacted transcript keeps the completed drawing, handles a final suffix, and avoids a second request', () => {
  const plugin = createLiveBoardPlugin();
  const draft = '项目分层\n:::board {"op":"node","id":"a","label":"工作台"}\n';
  const streamed = plugin.onStreamText(draft);
  const reply = plugin.onFinalize('完整回答\n:::board {"op":"node","id":"b","label":"主进程"}',
    { threadId:'t', answerEventId:'a' });
  assert.equal(reply.text, '完整回答');
  assert.equal(reply.handledAutoDraw, true);
  const record = reply.payloadPatch.boardDrawing;
  assert.equal(record.revisionId, streamed.payloadPatch.boardDrawing.revisionId);
  assert.deepEqual(record.scene.elements.filter(el => el.kind === 'box').map(el => el.label), ['工作台', '主进程']);
  assert.equal(record.scenesByMode.sketch.output.split('\n').length, 2);
  assert.deepEqual(plugin.onFinalize('只有最终正文').payloadPatch.boardDrawing.scene, record.scene);
  assert.equal(plugin.onFinalize('纯文字\n:::board {"op":"skip"}').payloadPatch, undefined);
});

test('a growing drawing retains every valid item, including corrected labels and repeated ID prefixes', () => {
  for (const layout of ['columns', 'rows', 'flow']) {
    const plugin = createLiveBoardPlugin();
    const groups = layout === 'flow' ? [] : Array.from({length:6}, (_,i) => ({id:'g'+i,label:'分区'+i}));
    let text = '说明\n:::board '+JSON.stringify({op:'init',layout,groups})+'\n';
    for (let i=0; i<18; i++) {
      text += ':::board '+JSON.stringify({op:'node', id:'the_same_very_long_label_prefix_'+i, group:groups[0]?.id,label:'能力'+i})+'\n';
      const frame = plugin.onStreamText(text).payloadPatch.boardDrawing.scene;
      assert.equal(frame.elements.filter(el => el.kind === 'box').length,i+1,layout+' #'+i);
    }
    const corrected = plugin.onStreamText(text.replace('能力17','接口17')).payloadPatch.boardDrawing;
    assert.equal(corrected.scene.elements.filter(el => el.kind === 'box').at(-1).label,'接口17');
    assert.deepEqual(plugin.onFinalize('完成').payloadPatch.boardDrawing.scene,corrected.scene);
  }
});

test('secondary model previews consume only complete validated drawing entries', () => {
  const { previewDrawing } = require('../../electron/main/domains/team/board-records.cjs');
  const frame = '{"kind":"diagram","title":"流程","nodes":[{"label":"输入"},{"label":"校验"},';
  assert.equal(previewDrawing(frame+'{"label":"尚未').elements.filter(e => e.kind==='box').length,2);
  assert.equal(previewDrawing('{"kind":"widget","html":"<script>invalid</script>"}'),undefined);
  assert.equal(previewDrawing('{"kind":"diagram","nodes":{},"links":[{}'),undefined);
  assert.equal(previewDrawing('{"kind":"canvas","elements":[{"kind":"script"}'),undefined);
});

test('a trimmed stream renders a complete trailing directive and ignores partial nested objects', () => {
  const plugin = createLiveBoardPlugin();
  const prefix = '讲解\n:::board {"op":"init","groups":[{"id":"one","label":"入口"}';
  assert.equal(plugin.onStreamText(prefix).payloadPatch, undefined);
  const base = prefix + ']}\n:::board {"op":"node","id":"entry","group":"one","label":"';
  const first = plugin.onStreamText(base + '入口"}');
  assert.equal(first.text, '讲解');
  assert.equal(first.payloadPatch.boardDrawing.scene.elements.find(el => el.kind === 'box').label, '入口');
  plugin.onStreamText(base + '出口"}');
  const final = plugin.onFinalize(base + '出口"}').payloadPatch.boardDrawing;
  assert.equal(final.scene.elements.find(el => el.kind === 'box').label, '出口');
  assert.equal(final.scenesByMode.sketch.output.match(/"init"/g).length, 1);
});

test('parseLiveBoardText closes an unclosed :::card block before a pi-dag or pi-result fence', () => {
  const raw = [
    '我已检查完毕。',
    ':::card title="normalizeQuery 最小回归验证流程"',
    '```pi-dag',
    '{"nodes":[{"key":"spec","title":"核对规范"}]}',
    '```',
  ].join('\n');
  const parsed = parseLiveBoardText(raw, { final: true });
  assert.match(parsed.text, /我已检查完毕。/);
  assert.match(parsed.text, /```pi-dag/);
  assert.match(parsed.text, /"key":"spec"/);
  assert.doesNotMatch(parsed.text, /:::card/);
});

test('stripLiveBoardSteps removes :::card and :::board directives from text steps while keeping non-text steps', () => {
  const steps = [
    { id: 't1', kind: 'thinking', text: 'checking spec' },
    {
      id: 'x1',
      kind: 'text',
      text: '已完成核对。\n:::card title="当前进展"\n<div class="box">ok</div>\n:::endcard',
    },
    {
      id: 'x2',
      kind: 'text',
      text: ':::card title="仅卡片"\n<div>only card</div>\n:::endcard',
    },
    { id: 'c1', kind: 'tool', name: 'read', status: 'done' },
  ];
  const cleaned = stripLiveBoardSteps(steps, { final: true });
  assert.equal(cleaned.length, 3);
  assert.equal(cleaned[0].kind, 'thinking');
  assert.equal(cleaned[1].kind, 'text');
  assert.equal(cleaned[1].text, '已完成核对。');
  assert.equal(cleaned[2].kind, 'tool');
});
