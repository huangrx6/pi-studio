'use strict';

const { getStudioDatabase } = require('../core/studio-db.cjs');
const {
  clearLongTaskState,
  completeLongTaskState,
  continuationText,
  createLongTaskContract,
  editLongTaskState,
  initializeLongTaskState,
  normalizeLongTaskState,
  publicLongTaskState,
  readLongTaskState,
  replaceLongTaskState,
  shouldStartLongTaskGoal,
  validateLongTaskGoal,
} = require('../domains/coding/long-task/index.cjs');
const { stopParentWork } = require('../domains/subagents/index.cjs');
const { runtimeSelection } = require('../domains/tools/index.cjs');
const {
  conversationKey,
  getConversationHandle,
  getConversationRow,
} = require('./conversation-access.cjs');
const { refreshRuntimeState, runningConversations } = require('./conversation-runtime-state.cjs');
const { getDurableRuntime } = require('./durable-runtime.cjs');
const { randomUUID } = require('node:crypto');

async function prepareLongTaskSubmission({ row, conversation, text }) {
  const runtime = await getDurableRuntime();
  const { LongTask } = createLongTaskContract(runtime.durable);
  const cleanGoal = String(text || '').trim();
  let projectionGoal = '';
  await conversation.commit(async (tx) => {
    const stored = await tx.doc(LongTask, Number(row.id));
    const state = normalizeLongTaskState(stored);
    const now = Date.now();
    // Older Studio rows may still carry only the SQLite goal projection.
    // Promote that value before considering the new message as the goal.
    const initialGoal = row.goal || (row.kind === 'durable' ? cleanGoal : '');
    if (!state.goal && initialGoal) {
      initializeLongTaskState(state, {
        goal: initialGoal,
        completionCriteria: initialGoal,
        status: 'active',
        now,
      });
      projectionGoal = state.goal;
    } else if (state.enabled && state.goal && state.status === 'idle') {
      state.status = 'active';
      state.updatedAt = now;
    } else if (state.enabled && state.goal && state.status === 'blocked') {
      // A user reply is the signal that the missing input has been supplied.
      state.status = 'active';
      state.blockReason = '';
      state.blockedAt = 0;
      state.updatedAt = now;
    }
    Object.assign(stored, normalizeLongTaskState(state));
  }, runtime.context);
  if (projectionGoal) {
    getStudioDatabase().updateConversation(row.id, { goal: projectionGoal });
  }
  return readLongTaskState(
    runtime.durable,
    runtime.harness,
    Number(row.id),
    runtime.context,
  );
}


async function setLongTaskStatus(row, conversation, status) {
  if (!row) return undefined;
  // Normal conversations do not have a persisted long-task goal. Avoid
  // opening a Durable transaction for every stop click; only a conversation
  // with a stored goal needs its status changed to paused.
  if (status === 'paused' && !row.goal) return undefined;
  const runtime = await getDurableRuntime();
  const { LongTask } = createLongTaskContract(runtime.durable);
  await conversation.commit(async (tx) => {
    const stored = await tx.doc(LongTask, Number(row.id));
    const state = normalizeLongTaskState(stored);
    if (!state.enabled || !state.goal) return;
    state.status = status;
    state.updatedAt = Date.now();
    if (status === 'active') {
      state.pauseReason = '';
      state.blockReason = '';
      state.blockedAt = 0;
      state.completionSummary = '';
      state.completedAt = 0;
    }
    Object.assign(stored, state);
  }, runtime.context);
  return readLongTaskState(
    runtime.durable,
    runtime.harness,
    Number(row.id),
    runtime.context,
  );
}

async function submitLongTaskContinuation(row, conversation, state, requestPrefix) {
  if (!state?.goal || state.status !== 'active') return false;
  const runtime = await getDurableRuntime();
  const selection = await runtimeSelection({
    kind: row.kind,
    longTask: true,
    cwd: row.workspace,
  });
  await conversation.configure({
    extensions: selection.extensions,
    tools: selection.tools,
  }, runtime.context);
  await conversation.submit({
    type: 'input',
    content: continuationText(state),
    entry: { kind: 'studio.user', data: { studioGoalId: state.goalId } },
    requestId: `${requestPrefix}:${randomUUID()}`,
    whenBusy: 'followUp',
  }, runtime.context);
  return true;
}

async function longTaskPause(id) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const current = await readLongTaskState(
    runtime.durable,
    runtime.harness,
    Number(row.id),
    runtime.context,
  );
  if (!current.enabled || !current.goal) throw new Error('当前会话没有可暂停的长期目标');
  if (!['active', 'blocked'].includes(current.status)) {
    throw new Error('当前目标已经暂停或结束，无需再次暂停');
  }
  await refreshRuntimeState();
  const state = await setLongTaskStatus(row, conversation, 'paused');
  const wasRunning = runningConversations.has(conversationKey(row));
  await stopParentWork(runtime.durable, runtime.harness, conversation, runtime.context);
  await refreshRuntimeState();
  return { ok: true, wasRunning, longTask: state };
}

async function longTaskResume(id) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const current = await readLongTaskState(
    runtime.durable,
    runtime.harness,
    Number(row.id),
    runtime.context,
  );
  if (!current.enabled || !current.goal) throw new Error('请先设置一个长期目标');
  if (!['active', 'paused', 'blocked'].includes(current.status)) {
    throw new Error(current.status === 'completed'
      ? '当前目标已经完成，请使用 /goal <新目标>'
      : '当前目标状态无法继续');
  }
  await refreshRuntimeState();
  const state = await setLongTaskStatus(row, conversation, 'active');
  const started = !runningConversations.has(conversationKey(row))
    && await submitLongTaskContinuation(row, conversation, state, 'long-task-resume');
  return {
    ok: true,
    started,
    longTask: await readLongTaskState(
      runtime.durable,
      runtime.harness,
      Number(row.id),
      runtime.context,
    ),
  };
}

async function longTaskSetGoal(id, options = {}) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');

  const goal = validateLongTaskGoal(options.goal);
  const completionCriteria = String(options.completionCriteria || goal).trim().slice(0, 32_000);
  const runtime = await getDurableRuntime();
  const { LongTask } = createLongTaskContract(runtime.durable);
  let previousStatus = 'idle';
  let shouldStart = false;

  await refreshRuntimeState();
  const wasRunning = runningConversations.has(conversationKey(row));
  const stagedState = await conversation.commit(async (tx) => {
    const stored = await tx.doc(LongTask, Number(row.id));
    const current = normalizeLongTaskState(stored);
    previousStatus = current.status;
    shouldStart = shouldStartLongTaskGoal(options.mode, previousStatus);
    const next = options.mode === 'edit'
      ? editLongTaskState(stored, {
          goal,
          completionCriteria,
          previousStatus,
          now: Date.now(),
        })
      : replaceLongTaskState(stored, {
          goal,
          completionCriteria,
          now: Date.now(),
        });
    next.status = 'paused';
    next.pauseReason = options.mode === 'edit'
      ? '正在更新目标。'
      : '正在切换目标。';
    next.updatedAt = Date.now();
    Object.assign(stored, next);
    return publicLongTaskState(next);
  }, runtime.context);
  await stopParentWork(runtime.durable, runtime.harness, conversation, runtime.context);

  const state = shouldStart
    ? await setLongTaskStatus(row, conversation, 'active')
    : stagedState;

  getStudioDatabase().updateConversation(row.id, {
    goal: state.goal,
    updatedAt: Date.now(),
  });
  const started = state.status === 'active'
    && await submitLongTaskContinuation(row, conversation, state, 'long-task-set');
  await refreshRuntimeState();
  return {
    ok: true,
    wasRunning,
    started,
    longTask: await readLongTaskState(
      runtime.durable,
      runtime.harness,
      Number(row.id),
      runtime.context,
    ),
  };
}

async function longTaskComplete(id, summary = '') {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const { LongTask } = createLongTaskContract(runtime.durable);
  await refreshRuntimeState();
  const wasRunning = runningConversations.has(conversationKey(row));
  const state = await conversation.commit(async (tx) => {
    const stored = await tx.doc(LongTask, Number(row.id));
    const next = completeLongTaskState(stored, {
      summary,
      now: Date.now(),
    });
    return publicLongTaskState(next);
  }, runtime.context);
  await stopParentWork(runtime.durable, runtime.harness, conversation, runtime.context);
  getStudioDatabase().updateConversation(row.id, {
    goal: state.goal,
    updatedAt: Date.now(),
  });
  await refreshRuntimeState();
  return { ok: true, wasRunning, started: false, longTask: state };
}

async function longTaskClear(id) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const { LongTask } = createLongTaskContract(runtime.durable);
  await refreshRuntimeState();
  const wasRunning = runningConversations.has(conversationKey(row));
  const state = await conversation.commit(async (tx) => {
    const stored = await tx.doc(LongTask, Number(row.id));
    const next = clearLongTaskState(stored);
    return publicLongTaskState(next);
  }, runtime.context);
  await stopParentWork(runtime.durable, runtime.harness, conversation, runtime.context);
  getStudioDatabase().updateConversation(row.id, {
    goal: '',
    updatedAt: Date.now(),
  });
  await refreshRuntimeState();
  return { ok: true, wasRunning, started: false, longTask: state };
}

module.exports = {
  longTaskClear,
  longTaskComplete,
  longTaskPause,
  longTaskResume,
  longTaskSetGoal,
  prepareLongTaskSubmission,
  setLongTaskStatus,
};
