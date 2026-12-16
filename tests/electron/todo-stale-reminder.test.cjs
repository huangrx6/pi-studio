const assert = require('node:assert/strict');
const test = require('node:test');
const {
  analyzeTurnTodoStaleness,
  appendReminderToLastToolResult,
  formatStaleTodoReminder,
  shouldEmitStaleTodoReminder,
} = require('../../electron/main/domains/coding/todo/extension.cjs');

test('analyzeTurnTodoStaleness triggers after consecutive non-todo tool steps and resets when todo is updated', () => {
  // No todo in current turn -> never stale.
  const noTodo = analyzeTurnTodoStaleness([
    { role: 'user', content: [{ type: 'text', text: 'do work' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: '1', name: 'read', arguments: {} }] },
    { role: 'toolResult', toolCallId: '1', toolName: 'read', content: [] },
    { role: 'assistant', content: [{ type: 'toolCall', id: '2', name: 'edit', arguments: {} }] },
    { role: 'toolResult', toolCallId: '2', toolName: 'edit', content: [] },
  ]);
  assert.equal(noTodo.hasTurnTodo, false);
  assert.equal(noTodo.stale, false);

  // Todo called, then 1 step with 1 tool call -> not stale yet.
  const fresh = analyzeTurnTodoStaleness([
    { role: 'user', content: [{ type: 'text', text: 'fix 6 bugs' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'todo', arguments: {} }] },
    { role: 'toolResult', toolCallId: 't1', toolName: 'todo', content: [] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [] },
  ]);
  assert.equal(fresh.hasTurnTodo, true);
  assert.equal(fresh.stale, false);

  // Todo called, then 2 assistant steps without todo -> stale!
  const stale = analyzeTurnTodoStaleness([
    { role: 'user', content: [{ type: 'text', text: 'fix 6 bugs' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'todo', arguments: {} }] },
    { role: 'toolResult', toolCallId: 't1', toolName: 'todo', content: [] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'edit', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'edit', content: [] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'edit', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'c2', toolName: 'edit', content: [] },
  ]);
  assert.equal(stale.stale, true);
  assert.equal(stale.assistantStepsSinceTodo, 2);
  assert.equal(stale.nonTodoCallsSinceTodo, 2);

  // Calling todo again resets staleness immediately.
  const reset = analyzeTurnTodoStaleness([
    { role: 'user', content: [{ type: 'text', text: 'fix 6 bugs' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'todo', arguments: {} }] },
    { role: 'toolResult', toolCallId: 't1', toolName: 'todo', content: [] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'edit', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'edit', content: [] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'edit', arguments: {} }, { type: 'toolCall', id: 't2', name: 'todo', arguments: {} }] },
    { role: 'toolResult', toolCallId: 't2', toolName: 'todo', content: [] },
  ]);
  assert.equal(reset.stale, false);
});

test('formatStaleTodoReminder names active task and stays empty when all tasks are completed', () => {
  const reminder = formatStaleTodoReminder(
    {
      tasks: [
        { id: 1, subject: '核实审计 6 项问题', status: 'completed' },
        { id: 2, subject: '创建隔离 Worktree', activeForm: '正在创建隔离 Worktree', status: 'in_progress' },
        { id: 3, subject: '修复 1：移除明文挂载', status: 'pending' },
      ],
    },
    { assistantStepsSinceTodo: 3, nonTodoCallsSinceTodo: 5 },
  );
  assert.match(reminder, /#2「正在创建隔离 Worktree」/);
  assert.match(reminder, /id=2, nextId=3/);
  assert.match(reminder, /1\/3/);

  const done = formatStaleTodoReminder(
    { tasks: [{ id: 1, subject: '完成', status: 'completed' }] },
    { assistantStepsSinceTodo: 3, nonTodoCallsSinceTodo: 5 },
  );
  assert.equal(done, '');
});

test('shouldEmitStaleTodoReminder enforces minimum assistant steps and cadence', () => {
  assert.equal(shouldEmitStaleTodoReminder({ stale: false, assistantStepsSinceTodo: 2, nonTodoCallsSinceTodo: 2 }), false);
  // Single step with 3 parallel calls is stale analytically, but does not nag immediately.
  assert.equal(shouldEmitStaleTodoReminder({ stale: true, assistantStepsSinceTodo: 1, nonTodoCallsSinceTodo: 3 }), false);
  // Fires on step 2, then every 3 assistant steps (2, 5, 8...).
  assert.equal(shouldEmitStaleTodoReminder({ stale: true, assistantStepsSinceTodo: 2, nonTodoCallsSinceTodo: 4 }), true);
  assert.equal(shouldEmitStaleTodoReminder({ stale: true, assistantStepsSinceTodo: 3, nonTodoCallsSinceTodo: 6 }), false);
  assert.equal(shouldEmitStaleTodoReminder({ stale: true, assistantStepsSinceTodo: 4, nonTodoCallsSinceTodo: 8 }), false);
  assert.equal(shouldEmitStaleTodoReminder({ stale: true, assistantStepsSinceTodo: 5, nonTodoCallsSinceTodo: 10 }), true);
  assert.equal(shouldEmitStaleTodoReminder({ stale: true, assistantStepsSinceTodo: 8, nonTodoCallsSinceTodo: 16 }), true);
});

test('appendReminderToLastToolResult attaches to trailing toolResult without touching system prompt or turn 1', async () => {
  const { resolveTranscript } = await import('@earendil-works/pi-ai/utils/transcript');
  const { getSystemMessageText } = await import('@earendil-works/pi-ai/utils/text');

  const messages = [
    { role: 'system', content: '', sections: { preamble: 'BASE SYSTEM PROMPT' }, timestamp: 1 },
    { role: 'user', content: [{ type: 'text', text: 'USER TURN 1' }], timestamp: 2 },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: {} }], timestamp: 3 },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'FILE 1' }], timestamp: 4 },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'bash', arguments: {} }], timestamp: 5 },
    { role: 'toolResult', toolCallId: 'c2', toolName: 'bash', content: [{ type: 'text', text: 'CMD OUT' }], timestamp: 6 },
  ];
  const next = appendReminderToLastToolResult(messages, '[任务进度同步提醒] 请同步 todo');
  assert.ok(Array.isArray(next));
  // Never appends a role:system or role:user message.
  assert.equal(next.length, messages.length);
  assert.equal(next.filter((m) => m.role === 'system').length, 1);
  assert.equal(next.filter((m) => m.role === 'user').length, 1);
  // Earlier messages remain byte-identical and unmutated.
  assert.deepEqual(next.slice(0, -1), messages.slice(0, -1));
  assert.equal(messages.at(-1).content.length, 1);
  assert.equal(next.at(-1).role, 'toolResult');
  assert.equal(next.at(-1).content.length, 2);
  assert.match(next.at(-1).content[1].text, /<system-reminder>[\s\S]*任务进度同步提醒[\s\S]*<\/system-reminder>/);

  // Critical regression check: collapsing mid-convo system messages (DeepSeek/OpenCode Go/Anthropic/etc.)
  // must keep messages[0] (system prompt) and messages[1] (turn 1) 100% identical.
  const collapsedBefore = resolveTranscript({ messages }, false);
  const collapsedAfter = resolveTranscript({ messages: next }, false);
  assert.equal(
    getSystemMessageText(collapsedAfter.messages[0]),
    getSystemMessageText(collapsedBefore.messages[0]),
  );
  assert.deepEqual(collapsedAfter.messages[1], collapsedBefore.messages[1]);

  // Defensive: returns undefined when current turn has no toolResult.
  const noToolResult = appendReminderToLastToolResult([
    messages[0],
    messages[1],
  ], '[任务进度同步提醒] 请同步 todo');
  assert.equal(noToolResult, undefined);
});
