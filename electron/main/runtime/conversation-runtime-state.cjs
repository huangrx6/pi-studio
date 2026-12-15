'use strict';

const { getStudioDatabase } = require('../core/studio-db.cjs');
const { conversationKey } = require('./conversation-access.cjs');
const { getDurableRuntime } = require('./durable-runtime.cjs');

// 1.5.0 起待调度态叫 `pending`（1.4.0 叫 `ready`），其余不变。
const ACTIVE_TASK_STATES = new Set(['running', 'pending', 'waiting', 'sleeping']);
const runningConversations = new Set();

function serializableTaskGraph(value) {
  const tasks = value?.tasks && typeof value.tasks === 'object' ? Object.values(value.tasks) : [];
  return tasks.map((task) => ({
    id: String(task.id),
    kind: task.kind,
    conversationId: String(task.conversationId),
    owner: task.owner ? String(task.owner) : undefined,
    background: Boolean(task.background),
    abortRequested: Boolean(task.abortRequested),
    blocked: task.blocked,
    state: task.state,
    conversations: (task.conversations || []).map(String),
  }));
}

async function taskGraph(id) {
  const runtime = await getDurableRuntime();
  // 1.5.0 移除了 Harness.taskGraph()，任务图现在是序列化 watch。
  const graph = await runtime.harness.watchTaskGraph(runtime.context);
  try {
    return {
      conversationId: String(id),
      tasks: serializableTaskGraph(graph.value),
    };
  } finally {
    await graph.stop().catch(() => {});
  }
}

// The terminal event needs a fresh answer for this conversation. The workspace
// cache may still include its finished run, and scanning all past tasks here
// would delay the next prompt in a large Studio database.
async function refreshEndedConversation(row) {
  if (runtimeStatePending) await runtimeStatePending;
  const key = conversationKey(row);
  const { tasks } = await taskGraph(key);
  if (tasks.some(task => task.conversationId === String(row.id))) runningConversations.add(key);
  else runningConversations.delete(key);
}

async function inspectRuntimeState() {
  const runtime = await getDurableRuntime();
  const db = getStudioDatabase();
  const inspection = await runtime.harness.inspect(runtime.context);
  runningConversations.clear();
  for (const task of inspection.tasks) {
    if (!ACTIVE_TASK_STATES.has(task.state.kind)) continue;
    const conversationId = task.record?.conversationId;
    if (conversationId !== undefined) {
      const row = db.getConversation(String(conversationId));
      runningConversations.add(row ? conversationKey(row) : String(conversationId));
    }
  }
  return {
    scheduling: inspection.scheduling,
    tasks: inspection.tasks.length,
    submissions: inspection.submissions.length,
  };
}

/**
 * `harness.inspect()` 会扫一遍全部任务，任务多的时候要几百毫秒到几秒，而且是同步
 * SQLite。以前每次 `pi:state`（首屏、切换工作区）都等它，切目录就卡在「正在载入…」，
 * 主进程忙着扫库时打字也跟着卡。
 *
 * 现在按 TTL 复用结果：有旧快照就先返回、后台再刷新；只有第一次（或显式 wait）
 * 才阻塞等待。
 */
let runtimeStateSnapshot = null;
let runtimeStateRefreshedAt = 0;
let runtimeStatePending = null;
const RUNTIME_STATE_TTL_MS = 10_000;

async function refreshRuntimeState({ wait = false } = {}) {
  if (runtimeStateSnapshot && Date.now() - runtimeStateRefreshedAt < RUNTIME_STATE_TTL_MS) {
    return runtimeStateSnapshot;
  }
  if (runtimeStatePending) return runtimeStatePending;
  const pending = (async () => {
    try {
      runtimeStateSnapshot = await inspectRuntimeState();
      runtimeStateRefreshedAt = Date.now();
      return runtimeStateSnapshot;
    } finally {
      runtimeStatePending = null;
    }
  })();
  runtimeStatePending = pending;
  if (wait || !runtimeStateSnapshot) return pending;
  // 已有旧快照：先把界面放出来，扫描在后台完成。
  void pending.catch(() => {});
  return runtimeStateSnapshot;
}

module.exports = {
  ACTIVE_TASK_STATES,
  refreshEndedConversation,
  refreshRuntimeState,
  runningConversations,
  taskGraph,
};
