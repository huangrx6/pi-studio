import test from 'node:test';
import assert from 'node:assert/strict';
import { branchLineageForEvent, collectBoardSubtreeIds, drawingNotice, projectBoard, summarizeThreadHeaderState } from '../../web/src/features/team/board.ts';
import { localDrawing } from '../../web/src/features/team/board-local.ts';
import { turnEdge, layoutBoard, layoutTurns, fitScale } from '../../web/src/features/team/board-layout.ts';

const view = { width: 1230, height: 680 };

test('drawing notices explain recoverable failures without claiming a previous drawing exists', () => {
  assert.equal(drawingNotice(), '');
  assert.equal(drawingNotice({ reason: 'skipped' }), '');
  assert.equal(drawingNotice({ reason: 'timeout', issue: 'incomplete' }), '绘图超时');
  assert.equal(drawingNotice({ reason: 'model_error', issue: 'incomplete' }), '图解输出中断');
  assert.equal(drawingNotice({ reason: 'invalid_scene', issue: 'references' }), '连线无法匹配节点');
  assert.equal(drawingNotice({ reason: 'invalid_scene' }), '图解格式有误');
  assert.equal(drawingNotice({ reason: 'no_model' }), '绘图模型不可用');
});
const nodes = ['goal','a','b','c','d','e','f'].map((id, i) => ({
  id, title: '节点 ' + i, parents: i ? ['goal'] : [],
}));

test('comparison arrows meet the near edge of each card on both sides of a central goal', () => {
  const { boxes: [goal, ...children], horizontal } = layoutBoard(nodes, {}, view, 'auto');
  assert.equal(horizontal, true);
  assert.ok(children.some(box => box.x < goal.x) && children.some(box => box.x > goal.x));
  for (const box of children) {
    const left = box.x < goal.x;
    const path = turnEdge(goal, box, horizontal);
    const points = path.match(/-?\d+(?:\.\d+)?/g).map(Number);
    assert.deepEqual(points.slice(0, 2), [left ? goal.x : goal.x + goal.width, goal.y + goal.height / 2]);
    assert.deepEqual(points.slice(-2), [left ? box.x + box.width + 4 : box.x - 4, box.y + box.height / 2]);
  }
});

test('measured boxes fit the viewport, stars fan out, comparisons sit alongside each other and cycles terminate', () => {
  const graph = layoutBoard(nodes, { b: 255, d: 85 }, view, 'auto');
  const [goal, ...rest] = graph.boxes;
  assert.ok(rest.some(n => n.x < goal.x) && rest.some(n => n.x > goal.x));
  const scale = fitScale(view, graph);
  assert.ok(graph.height * scale <= view.height - 55);
  assert.ok(graph.width * scale <= view.width - 63);
  for (const a of graph.boxes) for (const b of graph.boxes) {
    if (a === b) continue;
    assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
  }
  const vertical = layoutBoard(nodes.slice(0,3), {}, view, 'vertical');
  assert.equal(vertical.boxes[1].y, vertical.boxes[2].y);
  assert.ok(vertical.boxes[1].x < vertical.boxes[2].x);
  const chain = [nodes[0], nodes[1], { ...nodes[2], parents: ['a'] }];
  assert.equal(layoutBoard(chain, {}, { width: 410, height: 820 }, 'auto').horizontal, false);
  assert.equal(layoutBoard(chain, {}, view, 'auto').horizontal, true);
  const cycle = layoutBoard([{ ...nodes[0], parents: ['a'] }, nodes[1]], {}, view, 'auto');
  assert.equal(cycle.boxes.length, 2);
  assert.deepEqual(cycle.boxes.map(box => box.parents), [[], [cycle.boxes[0].id]]);
});

test('a streaming turn retains its structure before completion, without thinking, code blocks or unsafe file links', () => {
  const agent = {
    id:'a', kind:'agent_turn', content:'## 结论\n应用有两层。\n## 桌面端\n窗口见 \x60src/App.tsx\x60。' + '原文'.repeat(500)
      + '\n~~~js\n## 不要画\n~~~\n## 服务端\n不要打开 ../outside.md 或 /tmp/test.ts',
    payload: { streaming:true, steps:[{ kind:'thinking', text:'private' }] },
  };
  const detail = { thread: { displayState:'running' }, events: [
    { id:'q', kind:'user_message', content:'介绍项目' }, agent,
  ], children:[] };
  const round = projectBoard(detail).rounds[0];
  const { blocks, paths } = localDrawing(round);
  assert.equal(blocks[1].text, '应用有两层。');
  assert.deepEqual(blocks.filter(b => b.kind === 'heading').map(b => b.text), ['结论','桌面端','服务端']);
  assert.deepEqual(paths, ['src/App.tsx']);
  assert.ok(blocks[3].text.endsWith('原文'.repeat(500)));
  assert.doesNotMatch(JSON.stringify(blocks), /private|不要画/);
  agent.content += '\n## 存储\n保存本地数据。';
  assert.equal(localDrawing(projectBoard(detail).rounds[0]).blocks.at(-1).text, '保存本地数据。');
});

test('mixed Markdown keeps repeated headings, nested tasks, links, escapes, all tables and the trailing text', () => {
  const source = '## Summary\n\n'.repeat(9) + '> 说明\n\n3. 入口\n   - [x] 操作\n\n' +
    'a|b\n---|---\n1|x\\|y\n\n[文档](docs/design.md) \x60a.ts\x60 \x60b.ts\x60 \x60c.ts\x60\n\n' +
    'x|y\n---|---\n|2||\n\n' + '文'.repeat(48001) + '\n\n尾声';
  const {blocks, paths} = localDrawing({source});
  assert.equal(blocks.filter(b => b.kind === 'heading').length, 9);
  assert.equal(new Set(blocks.map(b => b.id)).size, blocks.length);
  assert.deepEqual(blocks.slice(9,12).map(b => [b.kind,b.marker,b.depth]),
    [['quote',undefined,1], ['paragraph','3.',1], ['paragraph','☑',2]]);
  assert.deepEqual(blocks.filter(b => b.kind === 'table').map(b => b.rows), [[['1','x|y']],[['2','']]]);
  assert.deepEqual(paths, ['docs/design.md', 'a.ts', 'b.ts', 'c.ts']);
  assert.equal(blocks.at(-1).text,'尾声');
  assert.deepEqual(localDrawing({source:'[外站](https://example.com/guide.md) \x60../private.md\x60 \x60%2e%2e/a.ts\x60'}).paths, []);
});

test('only event state can block a valid answer, including one starting with an error code', () => {
  const answer = { id:'a', kind:'agent_turn', content:'401 表示请求没有通过身份验证', resolved:true };
  const project = event => projectBoard({ thread:{displayState:'needs_you'}, children:[],
    events:[event, {kind:'permission_request', resolved:false, content:'确认'}] });
  assert.equal(project(answer).rounds[0].source, answer.content);
  for (const [payload, status] of [[{cancelled:true},'cancelled'], [{error:true},'failed'], [{hasAnswer:false},'empty']]) {
    const round = project({...answer,payload}).rounds[0];
    assert.equal(round.status,status);
    assert.equal(round.continuation,'blocked');
  }
  assert.equal(project({...answer,resolved:false}).rounds[0].status, 'writing');
});

test('tool calls never turn into diagram nodes before, during or after a reply', () => {
  for (const streaming of [true, false]) {
    for (const status of ['running', 'completed']) {
      const agent = { id: 'a', kind: 'agent_turn', content: '', payload: {
        streaming, steps: [{ kind: 'tool', name: 'bash', summary: 'cd workspace && cat secret.ts', status }],
      } };
      const { rounds: [round] } = projectBoard({ thread: {}, children: [], events: [agent] });
      assert.doesNotMatch(JSON.stringify(round), /bash|secret/);
      assert.deepEqual(localDrawing(round).blocks, []);
      const answer = localDrawing({ ...round, source: '## 定义\n余弦是三角函数。' });
      assert.deepEqual(answer.blocks.map(b => b.text), ['定义', '余弦是三角函数。']);
    }
  }
});

test('branchLineageForEvent scopes chat events strictly to the clicked card branch without sibling turns', () => {
  const events = [
    { id: 'u1', kind: 'user_message', turnNo: 1, content: '你好啊', payload: {}, resolved: true },
    { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '你好！', payload: { userEventId: 'u1' }, resolved: true },
    { id: 'u2', kind: 'user_message', turnNo: 2, content: '整体架构', payload: { parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'a2', kind: 'agent_turn', turnNo: 2, content: '架构说明', payload: { userEventId: 'u2', parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'u3', kind: 'user_message', turnNo: 3, content: '什么是 cos', payload: { parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'a3', kind: 'agent_turn', turnNo: 3, content: '余弦定义', payload: { userEventId: 'u3', parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'u4', kind: 'user_message', turnNo: 4, content: '什么是 sin', payload: { parentAnswerEventId: 'a1' }, resolved: true },
    { id: 'a4', kind: 'agent_turn', turnNo: 4, content: '正弦定义', payload: { userEventId: 'u4', parentAnswerEventId: 'a1' }, resolved: true },
  ];
  const lineage = branchLineageForEvent(events, 'a3');
  assert.ok(lineage);
  assert.equal(lineage.totalRounds, 4);
  assert.deepEqual(lineage.lineageRounds.map(r => r.id), ['u1', 'u3']);
  assert.deepEqual([...lineage.eventIds].sort(), ['a1', 'a3', 'u1', 'u3']);
});

test('layoutTurns centers parents over children and keeps sibling subtrees non-crossing regardless of creation order', () => {
  const tree = [
    { id: 'u1', title: 'root', parents: [] },
    { id: 'u2', title: 'branch-left', parents: ['u1'] },
    { id: 'u3', title: 'branch-mid', parents: ['u1'] },
    { id: 'u4', title: 'branch-right', parents: ['u1'] },
    // Created on right branch BEFORE mid branch gets a child: must never cause mid's child to cross right!
    { id: 'u5', title: 'right-child', parents: ['u4'] },
    { id: 'u6', title: 'mid-child', parents: ['u3'] },
  ];
  const layout = layoutTurns(tree, { width: 1200, height: 800 }, 'vertical');
  const byId = new Map(layout.boxes.map(b => [b.id, b]));
  // Root is centered above its three children (aligned with middle child u3).
  assert.equal(byId.get('u1').x, byId.get('u3').x);
  // Each child sits directly beneath its own parent, with zero crossing (u6 stays left of u5).
  assert.equal(byId.get('u6').x, byId.get('u3').x);
  assert.equal(byId.get('u5').x, byId.get('u4').x);
  assert.ok(byId.get('u6').x + byId.get('u6').width < byId.get('u5').x);
});

test('projectBoard preserves referencedFiles from user_message and attachedFiles from agent_turn', () => {
  const detail = {
    thread: { displayState: 'ready', title: '文件引用测试' },
    children: [],
    events: [
      {
        id: 'u1',
        kind: 'user_message',
        turnNo: 1,
        content: '分析这两个文件',
        resolved: true,
        payload: {
          referencedFiles: [
            { kind: 'workspace', path: 'web/src/App.tsx', name: 'App.tsx' },
          ],
        },
      },
      {
        id: 'a1',
        kind: 'agent_turn',
        turnNo: 1,
        content: '已分析完成。',
        resolved: true,
        payload: {
          userEventId: 'u1',
          attachedFiles: [
            { kind: 'workspace', path: 'package.json', name: 'package.json' },
          ],
        },
      },
    ],
  };
  const { rounds: [round] } = projectBoard(detail);
  assert.deepEqual(round.referencedFiles, [{ kind: 'workspace', path: 'web/src/App.tsx', name: 'App.tsx' }]);
  assert.deepEqual(round.attachedFiles, [{ kind: 'workspace', path: 'package.json', name: 'package.json' }]);
});

test('collectBoardSubtreeIds returns target plus all downstream descendants without sibling leakage', () => {
  const rounds = [
    { id: 'r0', prompt: '根', source: '', status: 'answered' },
    { id: 'rA', parentId: 'r0', prompt: 'A', source: '', status: 'answered' },
    { id: 'rA1', parentId: 'rA', prompt: 'A1', source: '', status: 'answered' },
    { id: 'rA2', parentId: 'rA1', prompt: 'A2', source: '', status: 'answered' },
    { id: 'rB', parentId: 'r0', prompt: 'B', source: '', status: 'answered' },
  ];
  assert.deepEqual(collectBoardSubtreeIds(rounds, 'rA'), ['rA', 'rA1', 'rA2']);
  assert.deepEqual(collectBoardSubtreeIds(rounds, 'rB'), ['rB']);
  assert.deepEqual(collectBoardSubtreeIds(rounds, 'r0'), ['r0', 'rA', 'rB', 'rA1', 'rA2']);
});

test('summarizeThreadHeaderState distinguishes single-node status from multi-branch concurrent and abnormal aggregates', () => {
  const baseThread = { id: 't1', title: '测试', displayState: 'needs_you', internalSubstate: 'stopped', kind: 'standalone' };
  const singleStopped = summarizeThreadHeaderState({
    thread: baseThread,
    children: [],
    events: [
      { id: 'u1', kind: 'user_message', turnNo: 1, content: '问题 1', payload: {} },
      { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '执行已手动停止', resolved: true, payload: { userEventId: 'u1', stopped: true } },
    ],
  });
  assert.equal(singleStopped.label, '已停止');
  assert.equal(singleStopped.tone, 'warning');
  assert.equal(singleStopped.clickable, false);

  const multiRunning = summarizeThreadHeaderState({
    thread: { ...baseThread, displayState: 'running', internalSubstate: 'working' },
    children: [],
    events: [
      { id: 'u1', kind: 'user_message', turnNo: 1, content: '根问题', payload: {} },
      { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '已答复', resolved: true, payload: { userEventId: 'u1' } },
      { id: 'u2', kind: 'user_message', turnNo: 2, content: '分支 A', payload: { from: { roundId: 'u1', answerEventId: 'a1' } } },
      { id: 'a2', kind: 'agent_turn', turnNo: 2, content: '', resolved: false, payload: { userEventId: 'u2', streaming: true } },
      { id: 'u3', kind: 'user_message', turnNo: 3, content: '分支 B', payload: { from: { roundId: 'u1', answerEventId: 'a1' } } },
      { id: 'a3', kind: 'agent_turn', turnNo: 3, content: '', resolved: false, payload: { userEventId: 'u3', streaming: true } },
    ],
  });
  assert.equal(multiRunning.label, '2 路运行中');
  assert.equal(multiRunning.tone, 'running');
  assert.equal(multiRunning.clickable, true);
  assert.equal(multiRunning.focusRoundId, 'u3');

  const multiPartialStopped = summarizeThreadHeaderState({
    thread: { ...baseThread, displayState: 'needs_you', internalSubstate: 'stopped' },
    children: [],
    events: [
      { id: 'u1', kind: 'user_message', turnNo: 1, content: '根问题', payload: {} },
      { id: 'a1', kind: 'agent_turn', turnNo: 1, content: '已答复', resolved: true, payload: { userEventId: 'u1' } },
      { id: 'u2', kind: 'user_message', turnNo: 2, content: '分支 A', payload: { from: { roundId: 'u1', answerEventId: 'a1' } } },
      { id: 'a2', kind: 'agent_turn', turnNo: 2, content: '执行已手动停止', resolved: true, payload: { userEventId: 'u2', stopped: true } },
    ],
  });
  assert.equal(multiPartialStopped.label, '1 路已停止');
  assert.equal(multiPartialStopped.tone, 'warning');
  assert.equal(multiPartialStopped.clickable, true);
  assert.equal(multiPartialStopped.focusRoundId, 'u2');
});
