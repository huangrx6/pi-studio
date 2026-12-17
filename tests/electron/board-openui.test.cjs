'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  OPENUI_PROMPT,
  MAX_BYTES,
  extractOpenUIBlock,
  parseOpenUI,
  parseOpenUIWithReason,
} = require('../../electron/main/domains/team/board-openui.cjs');
const { projectReading } = require('../../electron/main/domains/team/board-observer.cjs');
const { OPENUI_REDRAW_PROMPT } = require('../../electron/main/core/openui-prompt.cjs');

test('inline and manual diagrams share evidence rules and numeric component signatures', () => {
  for (const prompt of [OPENUI_PROMPT, OPENUI_REDRAW_PROMPT]) {
    assert.match(prompt, /CheckReport\(title: string, items: CheckItem\[\]\)/);
    assert.match(prompt, /"passed" \| "failed" \| "untested" \| "blocked"/);
    assert.match(prompt, /不能从计划、工具调用成功或未提及推断验证结果/);
    assert.match(prompt, /MetricCompare\(beforeLabel: string, afterLabel: string, items: MetricChange\[\]\)/);
    assert.match(prompt, /before: number \| null, after: number \| null/);
  }
});

test('OPENUI_PROMPT targets official openuiChatLibrary Card root and documents expanded dynamic components', () => {
  assert.match(OPENUI_PROMPT, /root = Card\(/);
  assert.match(OPENUI_PROMPT, /CardHeader/);
  assert.match(OPENUI_PROMPT, /FollowUpBlock/);
  assert.match(OPENUI_PROMPT, /KpiStrip/);
  assert.match(OPENUI_PROMPT, /ArchitectureFlow/);
  assert.match(OPENUI_PROMPT, /Timeline/);
  assert.match(OPENUI_PROMPT, /Stack\(/);
  assert.doesNotMatch(OPENUI_PROMPT, /root = Board\(/);
});

test('extractTitle falls back to ArchitectureFlow, Timeline, or CheckReport titles when no CardHeader exists', () => {
  const flowOnly = [
    'root = Stack([flow], "column", "m")',
    'flow = ArchitectureFlow("核心请求拓扑", [FlowNode("a", "入口")])',
  ].join('\n');
  const scene = parseOpenUI(flowOnly);
  assert.equal(scene.alt, '核心请求拓扑');
});

test('extracts fenced and raw official OpenUI programs during streaming and after completion', () => {
  const fenced = [
    '推荐使用官方 OpenUI 预制库，兼顾交互体验与低维护成本。',
    '',
    '```openui',
    'root = Card([hdr, body])',
    'hdr = CardHeader("技术选型", "核心结论")',
    'body = Callout("info", "结论", "使用 @openuidev/react-ui")',
    '```',
  ].join('\n');

  const extracted = extractOpenUIBlock(fenced);
  assert.equal(extracted.summary, '推荐使用官方 OpenUI 预制库，兼顾交互体验与低维护成本。');
  assert.equal(extracted.closed, true);

  const scene = parseOpenUI(fenced);
  assert.equal(scene.kind, 'openui');
  assert.equal(scene.alt, '技术选型');
  assert.match(scene.response, /^root = Card\(\[hdr, body\]\)/);

  // Unclosed fence while streaming still extracts cleanly
  const streamingPartial = '简短结论。\n\n```openui\nroot = Card([hdr])\nhdr = CardHeader("流式标题", "生成中")';
  const liveScene = parseOpenUI(streamingPartial, { streaming: true });
  assert.equal(liveScene.alt, '流式标题');

  // Raw Stack root (openuiLibrary) is also supported
  const stackRaw = 'root = Stack([hdr])\nhdr = InlineHeader("架构总览", "分层结构")';
  const stackScene = parseOpenUI(stackRaw);
  assert.equal(stackScene.alt, '架构总览');
});

test('legacy custom Board(...) programs are rejected so old history degrades to original text', () => {
  const legacy = 'root = Board("旧画板", "摘要", [a])\na = Note("标题", "内容", "info")';
  assert.equal(parseOpenUI(legacy), null);
  const { reason } = parseOpenUIWithReason(legacy);
  assert.equal(reason, 'no_openui_block');

  const projected = projectReading({
    id: 'ans-legacy',
    threadId: 'thr-1',
    kind: 'agent_turn',
    resolved: true,
    content: '原始回答正文',
    payload: {
      readingLog: [{ kind: 'diagram', outcome: 'applied', openui: legacy }],
    },
  });
  assert.equal(projected.payload.readingLog[0].scene, null);
  assert.equal(projected.payload.boardPresentation, undefined);
});

test('projectReading exposes live and settled official OpenUI directly from main answer', () => {
  const liveEvent = {
    id: 'ans-live',
    threadId: 'thr-1',
    kind: 'agent_turn',
    resolved: false,
    content: '结论。\n\n```openui\nroot = Card([hdr])\nhdr = CardHeader("实时图解", "流式")',
    payload: { streaming: true, model: 'test/model' },
  };
  const liveProj = projectReading(liveEvent);
  assert.equal(liveProj.payload.boardPresentation.outcome, 'pending');
  assert.equal(liveProj.payload.boardPresentation.scene.alt, '实时图解');

  const settledEvent = {
    ...liveEvent,
    resolved: true,
    content: liveEvent.content + '\n```',
    payload: { streaming: false, model: 'test/model' },
  };
  const settledProj = projectReading(settledEvent);
  assert.equal(settledProj.payload.boardPresentation.outcome, 'applied');
  assert.equal(settledProj.payload.boardPresentation.scene.kind, 'openui');
});

test('oversized payloads are rejected with size reason', () => {
  const huge = 'root = Card([t])\nt = TextContent("' + 'a'.repeat(MAX_BYTES + 64) + '")';
  const result = parseOpenUIWithReason(huge);
  assert.equal(result.scene, null);
  assert.equal(result.reason, 'size');
});
