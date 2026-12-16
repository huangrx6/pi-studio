'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  boardSourceHash,
  buildLocalBoardSnapshot,
  needsModelEnhancement,
} = require('../../electron/main/domains/team/board-evolution.cjs');
const {
  projectBoardPresentation,
} = require('../../electron/main/domains/team/board-evolution-service.cjs');

test('local board snapshot tracks source hash and disables automatic secondary model enhancement', () => {
  const hash1 = boardSourceHash({ answerText: 'hello' });
  const hash2 = boardSourceHash({ answerText: 'hello' });
  const hash3 = boardSourceHash({ answerText: 'world' });
  assert.equal(hash1, hash2);
  assert.notEqual(hash1, hash3);

  const snap = buildLocalBoardSnapshot({ answerText: 'plain markdown', threadId: 't1', answerEventId: 'e1' });
  assert.equal(snap.revision, 1);
  assert.equal(needsModelEnhancement(snap), false);
});

test('projectBoardPresentation extracts live and settled official OpenUI without guessing from plain Markdown', () => {
  const plain = projectBoardPresentation({
    id: 'e-plain',
    threadId: 't1',
    kind: 'agent_turn',
    resolved: true,
    content: '| 方案 | 优点 | 局限 |\n| --- | --- | --- |\n| OpenUI | 官方预制 | 需写规则 |',
    payload: { streaming: false },
  });
  assert.equal(plain, undefined);

  const openui = projectBoardPresentation({
    id: 'e-openui',
    threadId: 't1',
    kind: 'agent_turn',
    resolved: true,
    content: '结论如下。\n\n```openui\nroot = Card([h])\nh = CardHeader("方案对比", "官方组件")\n```',
    payload: { streaming: false, model: 'test/m' },
  });
  assert.equal(openui.outcome, 'applied');
  assert.equal(openui.scene.kind, 'openui');
  assert.equal(openui.scene.alt, '方案对比');
});
