import assert from 'node:assert/strict';
import test from 'node:test';
import { historyTaskStatus, matchesTaskFilter } from '../../web/src/features/conversation/tasks/todo-status.ts';
import { extractTurnTodo, resolveLiveActivityLabel, summarizeTurnTodo } from '../../web/src/features/conversation/tasks/turn-todo.ts';

test('task history distinguishes the owner ending from task completion and explicit closure', () => {
  const tasks = [
    { id: 1, status: 'in_progress' }, { id: 2, status: 'pending', blockedBy: [1] },
    { id: 3, status: 'completed', archivedAt: 17 }, { id: 4, status: 'pending', closedAt: 18 },
    { id: 5, status: 'pending', blockedBy: [3, 4, 6] }, { id: 6, status: 'deleted' },
  ];
  const statuses = lifecycle => tasks.slice(0, 5).map(task => historyTaskStatus({ lifecycle, tasks }, task));
  assert.deepEqual(statuses('open'), ['active', 'blocked', 'completed', 'unfinished', 'pending']);
  assert.deepEqual(statuses('unknown'), statuses('open'));
  assert.deepEqual(statuses('ended'), ['unfinished', 'unfinished', 'completed', 'unfinished', 'unfinished']);
  assert.equal(matchesTaskFilter({ lifecycle: 'ended', tasks: [tasks[5]] }, 'all'), false);
  assert.equal(matchesTaskFilter({ lifecycle: 'ended', tasks }, 'active'), false);
  assert.equal(matchesTaskFilter({ lifecycle: 'ended', tasks }, 'incomplete'), true);
  assert.equal(matchesTaskFilter({ lifecycle: 'ended', tasks: [tasks[2]] }, 'incomplete'), false);
});

test('task catalog search matches a checklist or a visible task with the requested status', () => {
  const plan = { title: 'PDF 引用', lifecycle: 'open', tasks: [
    { id: 1, subject: '核对 Renderer', status: 'in_progress' },
    { id: 2, subject: '迁移引用', status: 'pending', blockedBy: [1] },
    { id: 3, subject: '移除过期方案', status: 'deleted' },
  ] };
  assert.ok(matchesTaskFilter(plan, 'blocked', 'pdf'));
  assert.ok(matchesTaskFilter(plan, 'active', 'renderer'));
  assert.equal(matchesTaskFilter(plan, 'blocked', 'renderer'), false);
  assert.equal(matchesTaskFilter(plan, 'all', '过期'), false);
});

test('extractTurnTodo overlays in-flight optimistic calls and summarizes turn progress', () => {
  const messages = [
    {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'sync-1',
          name: 'todo',
          arguments: {
            action: 'sync',
            items: [
              { subject: 'Check theme tokens', status: 'in_progress', activeForm: '正在核对主题令牌' },
              { subject: 'Refine panel layout', status: 'pending' },
            ],
          },
        },
      ],
    },
  ];
  // Before toolResult arrives (live optimistic preview):
  const optimistic = extractTurnTodo(messages, new Map(), true);
  assert.ok(optimistic);
  const optimisticSummary = summarizeTurnTodo(optimistic);
  assert.equal(optimisticSummary.total, 2);
  assert.equal(optimisticSummary.done, 0);
  assert.equal(optimisticSummary.activeTask?.activeForm, '正在核对主题令牌');

  // After toolResult commits + second in-flight complete with nextId:
  const committedResult = {
    role: 'toolResult',
    toolCallId: 'sync-1',
    isError: false,
    content: [],
    details: {
      schemaVersion: 2,
      nextId: 3,
      tasks: [
        { id: 1, subject: 'Check theme tokens', status: 'in_progress', activeForm: '正在核对主题令牌' },
        { id: 2, subject: 'Refine panel layout', status: 'pending' },
      ],
    },
  };
  const nextMessages = [
    ...messages,
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'done-1', name: 'todo', arguments: { action: 'complete', id: 1, nextId: 2 } },
      ],
    },
  ];
  const advanced = extractTurnTodo(nextMessages, new Map([['sync-1', committedResult]]), true);
  const summary = summarizeTurnTodo(advanced);
  assert.equal(summary.done, 1);
  assert.equal(summary.percent, 50);
  assert.equal(summary.activeTask?.id, 2);
});

test('resolveLiveActivityLabel prioritizes retry, running tool, active todo, and live thought', () => {
  const todo = {
    tasks: [{ id: 1, subject: 'Refine styles', status: 'in_progress', activeForm: '正在精修面板样式' }],
  };
  const toolBlock = {
    kind: 'work',
    key: 'w1',
    toolImages: new Map(),
    entries: [{
      kind: 'tool',
      key: 'e1',
      live: true,
      call: { id: 'c1', name: 'edit', arguments: { path: 'web/src/shell/styles/session-inspection.css' } },
    }],
  };

  assert.equal(
    resolveLiveActivityLabel({ retry: { attempt: 2, maxAttempts: 3 }, blocks: [toolBlock], toolResults: new Map(), todo }),
    '正在重试请求（2/3）',
  );
  assert.equal(
    resolveLiveActivityLabel({ blocks: [toolBlock], toolResults: new Map(), todo }),
    '正在编辑 session-inspection.css',
  );
  assert.equal(
    resolveLiveActivityLabel({ blocks: [toolBlock], toolResults: new Map([['c1', { role: 'toolResult', content: [] }]]), todo }),
    '正在精修面板样式',
  );
  assert.equal(
    resolveLiveActivityLabel({ blocks: [{ kind: 'text', key: 't1', text: 'Hi' }], toolResults: new Map() }),
    '正在生成回复',
  );
});
