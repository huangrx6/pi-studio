import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dedupeSupersededHistoryPlans,
  extractStreamingTurnTodo,
  progressTodosFromDetails,
  resolveRoundProgressTodos,
  summarizeThreadTodoBadge,
  synthesizeHistoryFromEvents,
  todoDetailsFromPayload,
} from '../../web/src/features/team/thread-todo.ts';

test('todoDetailsFromPayload normalizes studio-todo subject/title and statuses', () => {
  assert.equal(todoDetailsFromPayload(undefined), undefined);
  assert.equal(todoDetailsFromPayload([]), undefined);

  const details = todoDetailsFromPayload([
    { id: 1, title: '盘点代码', status: 'completed' },
    { id: 2, subject: '修复接口', activeForm: '正在修复接口', status: 'in_progress', blockedBy: [1] },
    { title: '补齐测试', status: 'pending' },
  ]);
  assert.ok(details);
  assert.equal(details.tasks.length, 3);
  assert.equal(details.tasks[0].subject, '盘点代码');
  assert.equal(details.tasks[0].status, 'completed');
  assert.equal(details.tasks[1].subject, '修复接口');
  assert.equal(details.tasks[1].activeForm, '正在修复接口');
  assert.equal(details.tasks[1].status, 'in_progress');
  assert.deepEqual(details.tasks[1].blockedBy, [1]);
  assert.equal(details.tasks[2].id, 3);
  assert.equal(details.nextId, 4);
});

test('synthesizeHistoryFromEvents builds newest-first plans from agent_turn todos', () => {
  const events = [
    { id: 'u1', threadId: 't1', kind: 'user_message', content: '实现身份与权限重构', payload: {}, resolved: true, createdAt: 1000 },
    {
      id: 'a1',
      threadId: 't1',
      kind: 'agent_turn',
      content: '完成',
      payload: {
        userEventId: 'u1',
        todos: [{ id: 1, title: '重构模型', status: 'completed' }],
      },
      resolved: true,
      createdAt: 2000,
    },
    { id: 'u2', threadId: 't1', kind: 'user_message', content: '补充单测并验证', payload: {}, resolved: true, createdAt: 3000 },
    {
      id: 'a2',
      threadId: 't1',
      kind: 'agent_turn',
      content: '',
      payload: {
        userEventId: 'u2',
        streaming: true,
        todos: [
          { id: 2, title: '编写单测', status: 'in_progress' },
          { id: 3, title: '跑通构建', status: 'pending' },
        ],
      },
      resolved: false,
      createdAt: 4000,
    },
  ];
  const history = synthesizeHistoryFromEvents(events);
  assert.equal(history.length, 2);
  assert.equal(history[0].title, '补充单测并验证');
  assert.equal(history[0].lifecycle, 'open');
  assert.equal(history[1].title, '实现身份与权限重构');
  assert.equal(history[1].lifecycle, 'ended');
});

test('summarizeThreadTodoBadge shows remaining count while active and history count when idle', () => {
  const active = todoDetailsFromPayload([
    { id: 1, title: '第一步', status: 'completed' },
    { id: 2, title: '第二步', status: 'in_progress' },
    { id: 3, title: '第三步', status: 'pending' },
  ]);
  const badgeActive = summarizeThreadTodoBadge(active, [{ ...active, planId: 1, scope: 'turn', title: '计划', lifecycle: 'open' }]);
  assert.equal(badgeActive.badgeText, '2');
  assert.equal(badgeActive.hasInProgress, true);
  assert.match(badgeActive.title, /1\/3/);

  const badgeHistoryOnly = summarizeThreadTodoBadge(null, [
    { ...active, planId: 2, scope: 'turn', title: '历史', lifecycle: 'ended' },
    { ...active, planId: 1, scope: 'turn', title: '更早', lifecycle: 'ended' },
  ]);
  assert.equal(badgeHistoryOnly.badgeText, '2');
  assert.equal(badgeHistoryOnly.hasInProgress, false);
  assert.match(badgeHistoryOnly.title, /2 份历史记录/);
});

test('dedupeSupersededHistoryPlans hides older ended 0/N duplicate plans while preserving completed or distinct plans', () => {
  const completedPlan = {
    ...todoDetailsFromPayload([
      { id: 10, title: '修复 P1-1', status: 'completed' },
      { id: 11, title: '修复 P1-2', status: 'completed' },
    ]),
    planId: 2,
    scope: 'turn',
    title: '修复 P1-1',
    lifecycle: 'ended',
  };
  const abortedDuplicate = {
    ...todoDetailsFromPayload([
      { id: 1, title: '修复 P1-1', status: 'in_progress' },
      { id: 2, title: '修复 P1-2', status: 'pending' },
    ]),
    planId: 1,
    scope: 'turn',
    title: '修复 P1-1',
    lifecycle: 'ended',
  };
  const distinctAborted = {
    ...todoDetailsFromPayload([
      { id: 3, title: '阅读知识库', status: 'pending' },
    ]),
    planId: 0,
    scope: 'turn',
    title: '阅读知识库',
    lifecycle: 'ended',
  };

  const deduped = dedupeSupersededHistoryPlans([completedPlan, abortedDuplicate, distinctAborted]);
  assert.deepEqual(deduped.map((p) => p.planId), [2, 0]);
});

test('extractStreamingTurnTodo never bleeds a previous finished turn checklist into a new streaming turn', () => {
  const prevDoneTurn = {
    id: 'a1',
    threadId: 't1',
    kind: 'agent_turn',
    content: '已完成',
    payload: {
      todos: [
        { id: 1, title: '上一轮任务 1', status: 'completed' },
        { id: 2, title: '上一轮任务 2', status: 'completed' },
      ],
    },
    resolved: true,
    createdAt: 1000,
  };
  const newThinkingTurn = {
    id: 'a2',
    threadId: 't1',
    kind: 'agent_turn',
    content: '',
    payload: {
      streaming: true,
      thinking: 'Let me analyze the third round review...',
    },
    resolved: false,
    createdAt: 2000,
  };

  assert.equal(extractStreamingTurnTodo([prevDoneTurn, newThinkingTurn]), null);

  const newTurnWithOwnTodo = {
    ...newThinkingTurn,
    payload: {
      ...newThinkingTurn.payload,
      todos: [{ id: 3, title: '本轮新任务', status: 'in_progress' }],
    },
  };
  const active = extractStreamingTurnTodo([prevDoneTurn, newTurnWithOwnTodo]);
  assert.ok(active);
  assert.equal(active.tasks.length, 1);
  assert.equal(active.tasks[0].subject, '本轮新任务');
});

test('resolveRoundProgressTodos preserves tasks across retried attempts and syncs live durable todos', () => {
  const attempt1 = {
    id: 'a1',
    threadId: 't1',
    kind: 'agent_turn',
    content: '',
    payload: {
      error: true,
      todos: [
        { id: 1, title: '修复并发恢复原子模占', status: 'in_progress' },
        { id: 2, title: 'P1-2 降级期间已移除用户仍有成员读取权', status: 'pending' },
      ],
    },
    resolved: true,
    createdAt: 1000,
  };
  const attempt2RetryStreaming = {
    id: 'a2',
    threadId: 't1',
    kind: 'agent_turn',
    content: '',
    payload: { streaming: true },
    resolved: false,
    createdAt: 2000,
  };

  // Live retry prefers durable liveTodos when available.
  const liveTodos = progressTodosFromDetails({
    schemaVersion: 2,
    nextId: 4,
    tasks: [
      { id: 1, subject: '修复并发恢复原子模占', status: 'completed' },
      { id: 2, subject: 'P1-2 降级期间已移除用户仍有成员读取权', status: 'in_progress' },
      { id: 3, subject: '删除项', status: 'deleted' },
    ],
  });
  assert.equal(liveTodos?.length, 2);
  const fromLive = resolveRoundProgressTodos({
    live: true,
    status: 'working',
    attempts: [attempt1, attempt2RetryStreaming],
    liveTodos,
  });
  assert.deepEqual(fromLive?.map((t) => [t.title, t.status]), [
    ['修复并发恢复原子模占', 'completed'],
    ['P1-2 降级期间已移除用户仍有成员读取权', 'in_progress'],
  ]);

  // Live retry falls back to prior attempt of the same round before durable state arrives.
  const fromPriorWhileLive = resolveRoundProgressTodos({
    live: true,
    status: 'working',
    attempts: [attempt1, attempt2RetryStreaming],
  });
  assert.equal(fromPriorWhileLive?.length, 2);
  assert.equal(fromPriorWhileLive?.[0].title, '修复并发恢复原子模占');

  // Failed retry keeps prior attempt's unfinished todos visible.
  const attempt2Failed = { ...attempt2RetryStreaming, payload: { error: true }, resolved: true };
  const fromPriorWhenFailed = resolveRoundProgressTodos({
    live: false,
    status: 'failed',
    attempts: [attempt1, attempt2Failed],
  });
  assert.equal(fromPriorWhenFailed?.length, 2);

  // Answered retry without new todos does not resurrect stale unfinished todos from a failed attempt.
  const attempt2Answered = { ...attempt2RetryStreaming, content: '已修复完成', payload: { streaming: false }, resolved: true };
  assert.equal(
    resolveRoundProgressTodos({
      live: false,
      status: 'answered',
      attempts: [attempt1, attempt2Answered],
    }),
    undefined,
  );
});
