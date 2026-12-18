import { summarizeBoardError } from '../../web/src/features/team/thread-error.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupProjects, indexBoards, recentProjectBoards, reorderBoardIds, searchMatches, shortPath, sortGalleryBoards } from '../../web/src/shell/spatial/boards.ts';
import { pushSpatialHistory, sameSpatialLocation, stepSpatialHistory } from '../../web/src/shell/spatial/spatial-types.ts';
import { raceBranch, projectBoard, preparePlanApproval, stepDependencyLabel } from '../../web/src/features/team/board.ts';
import { attentionChoices, submitAttentionChoice } from '../../web/src/features/team/attention-actions.ts';
import { buildDecisionMicroDiagrams } from '../../electron/main/domains/team/team-decision-diagram.cjs';

test('gallery counts only roots and sorts urgent boards before recent running work', () => {
  const board = (id, displayState, updatedAt, parentThreadId) => ({ id, displayState, updatedAt, workspace: 'work', parentThreadId });
  const { projects, children } = indexBoards([
    board('older', 'running', 20), board('worker', 'needs_you', 30, 'older'),
    board('newer', 'running', 40), board('archived', 'settled', 50), board('blocking', 'needs_you', 10),
  ]);
  assert.deepEqual(projects.get('work').map(b => b.id), ['blocking', 'newer', 'older', 'archived']);
  assert.equal(children.get('older')[0].id, 'worker');
  assert.ok(searchMatches('  导航  STUDIO ', '确认导航', 'Pi Studio'));
  assert.equal(searchMatches('导航 修改', '确认导航'), false);
  assert.equal(shortPath('C:\\work\\repo\\studio'), '…/repo/studio');
});

test('desk disambiguates names and lists the five most recent visible root boards by filter', () => {
  const workspaces = ['/one/demo', '/two/demo', '/three/other'].map(cwd => ({ cwd, name: cwd.split('/').at(-1) }));
  const boards = Array.from({ length: 7 }, (_, i) => ({
    workspace: workspaces[i % 2].cwd, updatedAt: i, displayState: i % 2 ? 'running' : 'needs_you',
  }));
  const groups = groupProjects(workspaces, [
    ...boards,
    { ...boards[0], updatedAt: 8, parentThreadId: 'child' },
    { ...boards[1], updatedAt: 9, workspace: '/removed' },
  ]);
  const before = structuredClone(groups);
  assert.deepEqual(groups.all.map(row => row.parent), ['one', 'two', '']);
  const timestamps = filter => recentProjectBoards(groups, filter).map(({ board }) => board.updatedAt);
  assert.deepEqual(timestamps('all'), [6, 5, 4, 3, 2]);
  assert.deepEqual(timestamps('running'), [5, 3, 1]);
  assert.deepEqual(timestamps('needs_you'), [6, 4, 2, 0]);
  assert.deepEqual(groups, before);
});

test('project filters count matching workspaces once, ignoring children and unavailable projects', () => {
  const workspaces = [{ cwd: 'empty' }, { cwd: 'active' }];
  const board = (displayState, updatedAt) => ({ workspace: 'active', displayState, updatedAt });
  const { all, running, needs_you } = groupProjects(workspaces, [
    board('running', 1), board('running', 2), board('needs_you', 3),
    { ...board('running', 4), parentThreadId: 'root' },
    { ...board('needs_you', 5), workspace: 'removed' },
  ]);
  assert.deepEqual(all.map(row => row.ws), workspaces);
  assert.deepEqual(running, [all[1]]);
  assert.deepEqual(needs_you, [all[1]]);
  assert.equal(all[1].running, 2);
  assert.equal(all[1].needsYou, 1);
  assert.equal(all[1].updatedAt, 3);
});

test('plans follow the originating answer across queued messages and only include their own children', () => {
  const proposal = { ...plan, resolved:true,
    payload:{...plan.payload, answerEventId:'a', createdThreadIds:['current']} };
  const model = projectBoard({ ...detail,
    events:[{kind:'user_message',id:'q',content:'拆任务'}, {kind:'agent_turn',id:'a',content:'分解',payload:{userEventId:'q'}},
      {kind:'user_message',id:'next',content:'后续问题'}, proposal],
    children:[...detail.children, {id:'current',title:'最新任务',displayState:'running'}] });
  assert.equal(model.taskRoundId, 'q');
  assert.equal(model.rounds[1].planEventId, undefined);
  assert.deepEqual(model.steps.map(s => s.id), ['current']);
});

const plan = { id: 'plan1', kind: 'plan_proposal', payload: { nodes: [
  { key: 'a', title: '准备', engineId: 'example', inputKeys: ['schema'], description: '准备数据' },
  { key: 'b', title: '验证', dependsOnKeys: ['a'] },
] } };
const detail = {
  thread: { title: '任务', displayState: 'needs_you', lastError: '旧错误' },
  events: [plan], children: [{ id: 'historical', title: '旧任务' }],
};

test('edited approval keeps task metadata and annotations, excludes crossed-out tasks and never mutates the proposal', () => {
  const model = projectBoard(detail, {
    struckIds: new Set(['plan:plan1:b']), stickyNotes: { 'plan:plan1:a': '使用示例' },
  });
  assert.equal(model.gate.eventId, plan.id);
  const { nodes, error } = preparePlanApproval(model.steps);
  assert.equal(error, '');
  assert.deepEqual(nodes, [{ ...plan.payload.nodes[0], description: '准备数据\n用户批注：使用示例' }]);
  assert.equal(plan.payload.nodes[0].description, '准备数据');
  const next = projectBoard({ ...detail, events: [plan, { ...plan, id: 'plan2' }] },
    { struckIds: new Set(['plan:plan1:a']) });
  assert.equal(next.gate.eventId, 'plan2');
  assert.equal(preparePlanApproval(next.steps).nodes.length, 2);
});

test('approval blocks orphaned dependencies and empty plans', () => {
  const { steps } = projectBoard(detail);
  assert.equal(stepDependencyLabel(steps[1], steps), '依赖步骤 1');
  steps[0].struckOut = true;
  assert.equal(stepDependencyLabel(steps[1], steps), '依赖步骤 1');
  assert.match(preparePlanApproval(steps).error, /依赖步骤 a/);
  steps[1].struckOut = true;
  assert.match(preparePlanApproval(steps).error, /至少保留/);
});

test('live permissions take priority over stale errors, history links replace Markdown copies, races require a winner', () => {
  const reply = '**预览**\n' + '内容'.repeat(500);
  const events = [{ kind: 'permission_request', content: '确认', id: 'perm' },
    { kind: 'agent_turn', content: '之前的内容' }, { kind: 'agent_turn', content: reply }];
  const model = projectBoard({ ...detail, events });
  assert.equal(model.gate.kind, 'permission');
  assert.equal(model.rounds.length, 2);
  assert.equal(model.rounds[1].source, reply);
  const success = { thread: { displayState: 'ready' }, events: [{ kind: 'agent_turn', content: 'Implemented authentication' }], children: [] };
  assert.equal(projectBoard(success).gate.active, false);
  const board = projectBoard({ ...success, events: [
    { kind: 'user_message', id: 'q', content: '选择方案' },
    { kind: 'agent_turn', id: 'a', content: '- 方案一\n- 方案二\n~~~sh\n- 不要提取代码\n~~~' },
    { kind: 'escalation', id: 'pick', content: '选哪个？', payload: { options: ['A', 'B'], reply: 'B' }, resolved: true },
    { kind: 'user_message', id: 'q2', content: '继续' },
    { kind: 'agent_turn', id: 'b', content: '错误', payload: { error: true } },
  ] });
  assert.equal(board.rounds[0].turnId, 'a');
  assert.equal(board.rounds[1].status, 'failed');
  assert.equal(board.decisions[0].reply, 'B');
  assert.equal(raceBranch('a', undefined), 'default');
  assert.equal(raceBranch('a', 'b'), 'rejected');
  assert.equal(raceBranch('b', 'b'), 'adopted');
});

test('failed turns keep diagnostic details out of card copy and never hide an outstanding request', () => {
  const thread = { ...detail.thread, displayState: 'needs_you', internalSubstate: 'failed', lastError: 'unexpected status 401 Unauthorized' };
  const model = projectBoard({ thread, events: [], children: [] });
  assert.equal(model.gate.kind, 'error');
  assert.match(summarizeBoardError(model.gate.detail), /认证失败/);
  assert.match(summarizeBoardError('429 Too Many Requests'), /频繁/);
  assert.equal(summarizeBoardError('异常\n堆栈'), '异常');
  assert.equal(summarizeBoardError("Codex CLI: The 'test-model' model is not supported when using Codex with a ChatGPT account."),
    '当前 ChatGPT 账号不支持 test-model。请更换 Codex 模型后重试。');
  assert.equal(projectBoard({ thread, events: [plan], children: [] }).gate.kind, 'plan');
});

test('attention separates plan review, permission scope, retry and escalation actions', async t => {
  const calls = [];
  const original = globalThis.window;
  t.after(() => { if (original) globalThis.window = original; else delete globalThis.window; });
  globalThis.window = { piApi: new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) }) };
  const item = { threadId: 'board', id: 'event', payload: { options: ['暂缓', '暂缓', ''] } };
  assert.deepEqual(attentionChoices({ ...item, kind: 'plan_proposal' }), []);
  assert.deepEqual(attentionChoices({ ...item, kind: 'permission_request', payload: {canAllowOnce: false} }).map(o => o.decision), ['deny']);
  const actions = kind => attentionChoices({ ...item, kind });
  assert.deepEqual(actions('permission_request').map(o => o.decision), ['allow_once','allow_turn','allow_always','deny']);
  assert.deepEqual(actions('escalation').map(o => o.label), ['暂缓', '由智能体决定并继续']);
  assert.equal(calls.length, 0);
  for (const kind of ['permission_request', 'escalation', 'failed', 'relay_cap']) {
    await submitAttentionChoice({ ...item, kind }, actions(kind).at(kind === 'permission_request' ? -1 : 0));
  }
  assert.deepEqual(calls, [
    ['teamThreadResolvePermission', 'board', 'event', 'deny'],
    ['teamThreadReplyEscalation', 'board', 'event', { reply: '暂缓', resume: true }],
    ['teamThreadDispatch', 'board'], ['teamThreadContinueRelay', 'board'],
  ]);
});

test('gallery sorting supports updated, created, name, status, and manual drag reorder', () => {
  const mk = (id, title, seqNo, createdAt, updatedAt, displayState = 'ready') => ({
    id, title, seqNo, createdAt, updatedAt, displayState, workspace: 'w',
  });
  const list = [
    mk('a', '任务 10', 1, 100, 300, 'needs_you'),
    mk('b', '任务 2', 2, 200, 500, 'ready'),
    mk('c', '红楼梦', 3, 300, 400, 'ready'),
  ];
  assert.deepEqual(sortGalleryBoards(list, 'updated', 'desc').map(t => t.id), ['b', 'c', 'a']);
  assert.deepEqual(sortGalleryBoards(list, 'updated', 'asc').map(t => t.id), ['a', 'c', 'b']);
  assert.deepEqual(sortGalleryBoards(list, 'created', 'desc').map(t => t.id), ['c', 'b', 'a']);
  assert.deepEqual(sortGalleryBoards(list, 'name', 'asc').map(t => t.id), ['c', 'b', 'a']);
  assert.deepEqual(sortGalleryBoards(list, 'status').map(t => t.id), ['a', 'b', 'c']);
  const reordered = reorderBoardIds(['b', 'c', 'a'], [], 'a', 'b');
  assert.deepEqual(reordered, ['a', 'b', 'c']);
  // Unordered new board appears first in manual mode.
  const withNew = [...list, mk('d', '新任务', 4, 400, 600, 'ready')];
  assert.deepEqual(sortGalleryBoards(withNew, 'manual', 'desc', reordered).map(t => t.id), ['d', 'a', 'b', 'c']);
});

test('offline diagrams never infer a preferred option or a safety guarantee', () => {
  const result = buildDecisionMicroDiagrams({ options: ['继续', '暂停'] });
  assert.equal(result.fallback, true);
  assert.ok(result.diagrams.every(d => d.recommended === false));
  assert.doesNotMatch(JSON.stringify(result.diagrams), /无副作用|推荐/);
});

test('spatial navigation history deduplicates consecutive locations and steps back/forward across boards and tools', () => {
  const board = { level: 'board', cwd: '/repo', threadId: 't1', tab: 'board' };
  const cap = { level: 'capabilities', tab: 'plugins' };
  const scratch = { level: 'scratchpad' };
  const settings = { level: 'settings' };

  assert.equal(sameSpatialLocation(board, { level: 'board', cwd: '/repo', threadId: 't1' }), true);
  assert.equal(sameSpatialLocation(board, { level: 'board', cwd: '/repo', threadId: 't1', tab: 'chat' }), false);

  let history = { entries: [board], index: 0 };
  history = pushSpatialHistory(history, { level: 'board', cwd: '/repo', threadId: 't1' });
  assert.equal(history.entries.length, 1);

  history = pushSpatialHistory(history, cap);
  history = pushSpatialHistory(history, scratch);
  history = pushSpatialHistory(history, settings);
  assert.equal(history.index, 3);

  const b1 = stepSpatialHistory(history, -1);
  assert.deepEqual(b1.next, scratch);
  const b2 = stepSpatialHistory(b1.state, -1);
  assert.deepEqual(b2.next, cap);
  const b3 = stepSpatialHistory(b2.state, -1);
  assert.deepEqual(b3.next, board);
  assert.equal(stepSpatialHistory(b3.state, -1).next, null);

  const f1 = stepSpatialHistory(b3.state, 1);
  assert.deepEqual(f1.next, cap);
  const branched = pushSpatialHistory(f1.state, { level: 'desktop' });
  assert.equal(branched.entries.length, 3);
  assert.equal(stepSpatialHistory(branched, 1).next, null);
});
