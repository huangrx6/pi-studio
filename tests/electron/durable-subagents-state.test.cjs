const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-subagent-state-'));
process.env.PI_STUDIO_USER_DATA = temporary;
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const {
  resolveSubagentStatus,
} = require('../../electron/main/domains/subagents/index.cjs');

test.after(() => {
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('an owned terminal task overrides a stale live run', () => {
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'failed',
    liveRunning: true,
    cachedStatus: 'running',
  }), 'failed');
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'completed',
    liveRunning: true,
    cachedStatus: 'running',
  }), 'completed');
});

test('live work only wins while every task projection is non-terminal', () => {
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'pending',
    liveRunning: true,
    cachedStatus: 'completed',
  }), 'running');
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'running',
    liveRunning: false,
    cachedStatus: 'completed',
  }), 'running');
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'pending',
    liveRunning: false,
    cachedStatus: 'completed',
  }), 'completed');
});

test('a stale pending supervisor request cannot reopen a terminal child', () => {
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'failed',
    liveRunning: false,
    cachedStatus: 'waiting',
    supervisorPending: 1,
  }), 'failed');
  assert.equal(resolveSubagentStatus({
    taskStatusValue: 'pending',
    liveRunning: false,
    cachedStatus: 'running',
    supervisorPending: 1,
  }), 'waiting');
});

test('the child list exposes only its own still-pending supervisor questions with their reply IDs', async t => {
  const { listSubagentChildren } = require('../../electron/main/domains/subagents/index.cjs');
  const durable = { defineDoc: doc => doc, defineTask: task => task, LiveDoc: {}, UsageDoc: {} };
  const registry = {
    agents: { first: { conversationId: 2, avatarId: 'panda-rose' }, second: { conversationId: 3 } },
    supervisorRequests: {
      format: { childConversationId: 2, status: 'pending', question: 'Which format?', createdAt: 1 },
      done: { childConversationId: 2, status: 'replied', question: 'Already answered' },
      locale: { childConversationId: 2, status: 'pending', question: 'Which locale?', createdAt: 2 },
      path: { childConversationId: 3, status: 'pending', question: 'Which path?', createdAt: 3 },
    },
  };
  const conversations = require('../../electron/main/runtime/conversations.cjs');
  t.mock.method(conversations, 'getConversationHandle', async () => ({ id: 1 }));
  t.mock.method(conversations, 'fullDisplayMessages', async () => []);
  t.mock.method(require('../../electron/main/runtime/durable-runtime.cjs'), 'getDurableRuntime', async () => ({
    durable,
    harness: {
      snapshot: async doc => doc.kind === 'studio.subagents' ? registry : {},
      conversation: async id => ({ id, agent: async () => ({}) }),
    },
    storage: { scanConversations: async () => ({ items: [] }) },
  }));
  const [first, second] = await listSubagentChildren('parent');
  assert.equal(first.status, 'waiting');
  assert.equal(first.avatarId, 'panda-rose');
  assert.ok(second.avatarId);
  assert.equal(first.supervisorPending, 2);
  assert.deepEqual(first.supervisorRequests, [
    { id: 'format', question: 'Which format?', createdAt: 1 },
    { id: 'locale', question: 'Which locale?', createdAt: 2 },
  ]);
  assert.deepEqual(second.supervisorRequests, [{ id: 'path', question: 'Which path?', createdAt: 3 }]);
});

test('inspection shows the waiting assignment while its Durable reporter is watching for a slot', async t => {
  const { listSubagentChildren } = require('../../electron/main/domains/subagents/index.cjs');
  const durable = { defineDoc: doc => doc, defineTask: task => task, LiveDoc: {}, UsageDoc: {} };
  const registry = {
    agents: { next: { name: 'next', mode: 'background', conversationId: 12, createdAt: 1, lastReporterTaskId: 13, lastStatus: 'queued' } },
    reporters: { 'tool:9:4': { name: 'next', taskId: 13, active: true, status: 'queued' } },
  };
  const conversations = require('../../electron/main/runtime/conversations.cjs');
  t.mock.method(conversations, 'getConversationHandle', async () => ({ id: 1 }));
  t.mock.method(conversations, 'fullDisplayMessages', async () => []);
  t.mock.method(require('../../electron/main/runtime/durable-runtime.cjs'), 'getDurableRuntime', async () => ({
    durable,
    harness: {
      snapshot: async doc => doc.kind === 'studio.subagents' ? registry : {},
      conversation: async id => ({ id, agent: async () => ({}) }),
      getTask: async () => ({ input: { scheduled: true, message: '第五项审查' }, state: { status: 'running' } }),
    },
    storage: { scanConversations: async () => ({ items: [] }) },
  }));
  const [queued] = await listSubagentChildren('parent');
  assert.equal(queued.status, 'queued');
  assert.equal(queued.task, '第五项审查');
  assert.equal(queued.hasTranscript, false);
  assert.equal(queued.startedAt, undefined);
  Object.assign(registry.reporters['tool:9:4'], { status: 'running', startedAt: 42 });
  const [running] = await listSubagentChildren('parent');
  assert.equal(running.status, 'running');
  assert.equal(running.startedAt, 42);
});

test('existing registries replay the same migration and use all available portraits before repeating', () => {
  const { createProtocol } = require('../../electron/main/domains/subagents/index.cjs');
  const { Subagents } = createProtocol({ defineDoc: doc => doc, defineTask: task => task });
  const agents = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`worker-${i}`, { conversationId: 6 * (i + 1) }]));
  const v1 = { agents, reporters: {}, supervisorRequests: {} };
  const next = Subagents.migrate(v1, 1);
  assert.deepEqual(next, Subagents.migrate(v1, 1));
  const ids = Object.values(next.agents).map(agent => agent.avatarId);
  assert.equal(new Set(ids.slice(0, 6)).size, 6);
  assert.equal(new Set(ids.slice(6, 12)).size, 6);
  assert.equal(Object.values(v1.agents)[0].avatarId, undefined);
  for (const id of new Set(ids)) {
    assert.ok(fs.existsSync(path.join(__dirname, '../../web/src/features/subagents/avatars', id + '.webp')));
  }
});
