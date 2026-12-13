const assert = require('node:assert/strict');
const test = require('node:test');
const {
  analyzeTurnTodoStaleness,
  formatStaleTodoReminder,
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
