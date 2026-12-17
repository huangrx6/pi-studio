/**
 * Durable conversation domain service.
 *
 * Pi Durable owns transcripts, submissions, live generation, tasks, inboxes,
 * usage, and forking. Studio SQLite owns only the user-facing projection:
 * workspace grouping, names, pin/archive state, and the long-task goal.
 *
 * The renderer never sees an AgentSession-shaped event stream. It receives
 * committed, JSON-safe DTOs and a single snapshot-backed conversation event
 * stream.
 */

'use strict';

const { getConversationTitleSettings } = require('../core/app-settings.cjs');
const { chatAttachments } = require('../core/attachment-markers.cjs');
const { getStudioDatabase } = require('../core/studio-db.cjs');
const { endBrowserSession } = require('../domains/browser/index.cjs');
const {
  createLongTaskContract,
  emptyLongTaskState,
  initializeLongTaskState,
  normalizeLongTaskState,
  publicLongTaskState,
  readLongTaskState,
} = require('../domains/coding/long-task/index.cjs');
const { onRequestTrace } = require('../domains/coding/request-trace/index.cjs');
const {
  beginTurn,
  bindConversationUploads,
  discardTurn,
  endTurn,
  generateConversationTitleAsync,
  saveTurnDiff,
  temporaryTitle,
} = require('../domains/conversation/index.cjs');
const {
  extensionComposerCommands,
  purgeProjectWorkspaceState,
} = require('../domains/extensions/index.cjs');
const {
  concreteThinkingLevel,
  enabledRuntimeModel,
  getStudioModelsRuntime,
  modelInfo,
  runtimeModelFor,
  sessionModelInfo,
  splitModelRef,
  validateThinkingLevel,
} = require('../domains/models/index.cjs');
const { guardSensitiveInput } = require('../domains/secrets/index.cjs');
const { composerSkills, discoverSkills } = require('../domains/skills/index.cjs');
const { executionRole, setExecutionRole, stopParentWork } = require('../domains/subagents/index.cjs');
const { runtimeSelection } = require('../domains/tools/index.cjs');
const {
  deleteWorkspaceScopedSettings,
  describeWorkspaceTrees,
  publishFileChanges,
} = require('../domains/workspace/index.cjs');
const { composerCapabilityCatalog } = require('./composer-capabilities.cjs');
const {
  conversationAvailable,
  conversationKey,
  isConversationDeleting,
  getConversationHandle,
  getConversationRow,
  normalizeId,
  withConversationMutation,
} = require('./conversation-access.cjs');
const { queueConversationPurge } = require('./conversation-cleanup.cjs');
const { deriveContinueState, readContinueState } = require('./conversation-continuation.cjs');
const {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  conversationMessageSummary,
  conversationSearch,
  clearEditRanges,
  invalidateEditRanges,
  encodeCursor,
  entryIsHidden,
  entryToMessages,
  firstUserQuestion,
  fullDisplayMessages,
  isLongTaskContinuationEntry,
  loadEditRanges,
  knownMessageCount,
  partialMessage,
  rememberMessageCount,
  scanDisplayMessages,
  scanEntries,
} = require('./conversation-history.cjs');
const {
  busyPolicy,
  inputContent,
  readableReferences,
  studioAgentInstructions,
  submissionReferences,
} = require('./conversation-input.cjs');
const {
  longTaskClear,
  longTaskComplete,
  longTaskPause,
  longTaskResume,
  longTaskSetGoal,
  prepareLongTaskSubmission,
  setLongTaskStatus,
} = require('./conversation-long-task.cjs');
const {
  ACTIVE_TASK_STATES,
  refreshEndedConversation,
  refreshRuntimeState,
  runningConversations,
  taskGraph,
} = require('./conversation-runtime-state.cjs');
const { trackConversationStream } = require('./conversation-stream-lifecycle.cjs');
const {
  getDurableRuntime,
  latestEntry,
  reconcileRuntimeForWorkspace,
} = require('./durable-runtime.cjs');
const { validatePosition } = require('./history-page.cjs');
const durableView = require('./view.cjs');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const watches = new Map();
const subscribers = new Map();
const pendingTitleGenerations = new Set();
const inFlightContinues = new Map();
const REQUEST_TRACE_PAGE_LIMIT = 16;

onRequestTrace(async (trace) => {
  const numericConversationId = normalizeId(trace?.conversationId);
  if (!numericConversationId) return;
  const db = getStudioDatabase();
  if (isConversationDeleting(numericConversationId) || !db.hasDurableConversation(numericConversationId)) return;
  const row = db.getConversation(String(numericConversationId));
  const key = row ? conversationKey(row) : String(numericConversationId);
  const dto = {
    ...trace,
    conversationId: key,
  };
  if (!db.saveRequestTrace(key, dto)) return;
  const entry = watches.get(key);
  if (!entry) return;
  entry.revision += 1;
  await entry.emit({
    type: 'request.trace',
    conversationId: key,
    revision: entry.revision,
    payload: { trace: dto },
  });
});

function conversationDto(row, overrides = {}) {
  if (!row) return undefined;
  return {
    id: String(row.publicId || row.id),
    cwd: row.workspace,
    title: row.title || '新会话',
    kind: row.kind === 'durable' ? 'durable' : 'conversation',
    goal: row.goal || '',
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(Number.isFinite(row.lastDurationMs) ? { lastDurationMs: row.lastDurationMs } : {}),
    ...overrides,
  };
}

async function longTaskDto(row) {
  if (!row) return undefined;
  const runtime = await getDurableRuntime();
  const state = await readLongTaskState(
    runtime.durable,
    runtime.harness,
    Number(row.id),
    runtime.context,
  );
  if (state.enabled || state.goal) return state;
  if (!row.goal) return state;
  // Durable documents are authoritative. This read-only fallback keeps older
  // Studio projections visible until their first submission initializes it.
  const legacy = normalizeLongTaskState(emptyLongTaskState());
  legacy.enabled = true;
  legacy.goal = row.goal;
  legacy.completionCriteria = row.goal;
  legacy.status = 'active';
  return publicLongTaskState(legacy);
}

function liveSnapshotDto(conversation, snapshot, extra = {}) {
  const runtime = snapshot?.run;
  return conversationDto(conversation, {
    // A model run and the Studio conversation have different lifetimes. A
    // background subagent can outlive the main generation, so the task
    // inspection projection is the authoritative "conversation still active"
    // signal. `snapshot.run` only protects against the brief registration race.
    running: Boolean(runtime) || runningConversations.has(conversationKey(conversation)),
    requestId: runtime?.inputs?.length ? conversation.lastRequestId : '',
    compacting: Boolean(snapshot?.compactions?.length),
    generation: snapshot?.generation?.message
      ? partialMessage(snapshot.generation.message)
      : undefined,
    retry: snapshot?.generation?.retry,
    inbox: snapshot?.inbox || [],
    tools: snapshot?.tools || [],
    nestedTools: snapshot?.nestedTools || [],
    usage: snapshot?.usage,
    agent: snapshot?.agent || {},
    ...extra,
  });
}

async function temporarySnapshot(conversation) {
  const runtime = await getDurableRuntime();
  const watch = await conversation.watch(runtime.context);
  try {
    return durableView.liveFromView(watch.value);
  } finally {
    await watch.stop().catch(() => {});
  }
}

async function reconcileWatchSnapshot(entry, conversation) {
  if (!entry || !entry.running) return entry?.snapshot;
  const previous = entry.snapshot;
  const fresh = await temporarySnapshot(conversation);
  if (fresh?.run) return entry.snapshot;
  // The event stream can briefly lag the task projection. Refresh it before
  // closing the live entry; background tasks are still part of this Studio
  // conversation even though they do not keep Durable's parent run busy.
  await refreshRuntimeState();
  // Reads may see the terminal frame before the subscription. Only the stream
  // advances its cursor, so it can still publish that transition to every window.
  return entry.snapshot === previous ? fresh : entry.snapshot;
}

async function conversationTodo(id) {
  const row = await getConversationRow(id);
  if (!row) return undefined;
  const runtime = await getDurableRuntime();
  const { readTodoDetails } = require('../domains/coding/todo/index.cjs');
  const current = await readTodoDetails(runtime.durable, runtime.harness, Number(row.id), runtime.context);
  return current && { ...current, conversationId: conversationKey(row) };
}

async function conversationTodoHistory({ id, cursor, limit } = {}) {
  const row = await getConversationRow(id);
  if (!row) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const { readTodoHistory } = require('../domains/coding/todo/index.cjs');
  const page = await readTodoHistory(runtime.durable, runtime.harness, Number(row.id), { cursor, limit }, runtime.context);
  return { ...page, items: page.items.map(plan => ({ ...plan, conversationId: conversationKey(row) })) };
}

async function conversationTodoHistoryDelete({ id, planId } = {}) {
  const row = await getConversationRow(id);
  if (!row) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const { deleteTodoHistory } = require('../domains/coding/todo/index.cjs');
  return deleteTodoHistory(runtime.durable, runtime.harness, Number(row.id), { planId }, runtime.context);
}

async function conversationSnapshot(id) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) return undefined;
  await refreshRuntimeState();
  const key = conversationKey(row);
  const entry = watches.get(key);
  const snapshot = entry
    ? await reconcileWatchSnapshot(entry, conversation)
    : await temporarySnapshot(conversation);
  const runtime = await getDurableRuntime();
  const agent = await conversation.agent(runtime.context);
  const running = Boolean(snapshot?.run) || runningConversations.has(key);
  const continueState = await readContinueState(conversation, snapshot, running, runtime);
  const model = await sessionModelInfo(agent);
  const turnDiffs = getStudioDatabase().readTurnDiffs(key);
  const longTask = await longTaskDto(row);
  const requestTraces = getStudioDatabase().listRequestTraces(key, {
    limit: REQUEST_TRACE_PAGE_LIMIT,
    summary: true,
  });
  const effectiveSnapshot = !snapshot?.run && entry?.snapshot?.run ? entry.snapshot : snapshot;
  const runStartedAt = running
    ? (entry?.runStartedAt ?? recoverRunStartedAt(undefined, effectiveSnapshot, false))
    : undefined;
  const dto = liveSnapshotDto(row, effectiveSnapshot, {
    durableSessionId: String(row.id),
    model,
    turnDiffs,
    longTask,
    canContinue: continueState.canContinue,
    ...(continueState.continueReason ? { continueReason: continueState.continueReason } : {}),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
    requestTraces,
  });
  return conversationAvailable(row.id) ? dto : undefined;
}

async function conversationPage(id, options = {}) {
  if (options.turnLimit !== undefined
    && (!Number.isSafeInteger(options.turnLimit) || options.turnLimit < 1 || options.turnLimit > 20)) {
    throw new Error('历史轮次必须是 1 到 20 之间的整数');
  }
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) return undefined;
  await refreshRuntimeState();
  const modes = [options.before, options.after, options.around !== undefined, options.cursor].filter(Boolean).length;
  if (modes > 1) throw new Error('历史读取只能指定一种定位方式');
  if (options.around !== undefined && !normalizeId(options.around)) throw new Error('目标消息 ID 无效');
  const boundary = options.before || options.after || undefined;
  if (boundary) validatePosition(boundary);
  let page;
  if (options.around !== undefined) {
    const total = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(Number(options.limit) || DEFAULT_PAGE_SIZE)));
    const before = await scanEntries(conversation, {
      order: 'descending',
      messageLimit: Math.max(1, Math.floor(total / 2)),
      turnLimit: options.turnLimit === undefined ? undefined : Math.max(1, Math.floor(options.turnLimit / 2)),
      boundary: { entryId: options.around, offset: 0 },
    });
    const after = await scanEntries(conversation, {
      order: 'ascending',
      messageLimit: Math.max(1, total - Math.floor(total / 2)),
      turnLimit: options.turnLimit === undefined ? undefined : Math.max(1, Math.ceil(options.turnLimit / 2)),
      boundary: { entryId: options.around, offset: -1 },
    });
    page = {
      messages: [...before.messages, ...after.messages],
      hasMore: false,
      hasOlder: before.hasMore,
      hasNewer: after.hasMore,
      olderCursor: before.hasMore && before.first
        ? encodeCursor({ version: 3, order: 'descending', position: before.first })
        : undefined,
      nextCursor: undefined,
      first: before.messages[0] ? { entryId: before.messages[0].sourceIndex, offset: before.messages[0].sourceOffset ?? 0 } : after.first,
      last: after.last,
    };
  } else {
    page = await scanEntries(conversation, {
      order: options.after ? 'ascending' : 'descending',
      messageLimit: options.limit,
      turnLimit: options.turnLimit,
      cursor: options.cursor,
      boundary,
    });
  }
  const runtime = await getDurableRuntime();
  const agent = await conversation.agent(runtime.context);
  const key = conversationKey(row);
  const entry = watches.get(key);
  const snapshot = entry
    ? await reconcileWatchSnapshot(entry, conversation)
    : await temporarySnapshot(conversation);
  const running = Boolean(snapshot?.run) || runningConversations.has(key);
  const continueState = await readContinueState(conversation, snapshot, running, runtime);
  const turnDiffs = getStudioDatabase().readTurnDiffs(key);
  rememberMessageCount(key, Math.max(
    knownMessageCount(key),
    page.messages.length,
  ));
  const model = await sessionModelInfo(agent);
  const longTask = await longTaskDto(row);
  const requestTraces = getStudioDatabase().listRequestTraces(key, {
    limit: REQUEST_TRACE_PAGE_LIMIT,
    summary: true,
  });
  const effectiveSnapshot = !snapshot?.run && entry?.snapshot?.run ? entry.snapshot : snapshot;
  const runStartedAt = running
    ? (entry?.runStartedAt ?? recoverRunStartedAt(undefined, effectiveSnapshot, false))
    : undefined;
  return liveSnapshotDto(row, effectiveSnapshot, {
    messages: page.messages,
    model,
    turnDiffs,
    longTask,
    canContinue: continueState.canContinue,
    ...(continueState.continueReason ? { continueReason: continueState.continueReason } : {}),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
    requestTraces,
    page: {
      hasOlder: page.hasOlder,
      hasNewer: page.hasNewer,
      nextCursor: page.nextCursor,
      olderCursor: page.olderCursor,
    },
    messageStart: page.messages[0]?.sourceIndex ?? 0,
  });
}

/**
 * Full request snapshot for one trace. The conversation page now carries
 * summaries, so the inspector pulls its body only when the user opens it.
 */
async function conversationRequestTrace(id, requestId) {
  const row = await getConversationRow(id);
  if (!row) return undefined;
  const trace = getStudioDatabase().getRequestTrace(conversationKey(row), requestId);
  return trace || undefined;
}

async function outline(id) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) return undefined;
  const summary = await conversationMessageSummary(conversation, { outline: true });
  rememberMessageCount(row.id, summary.totalMessages);
  return {
    id: conversationKey(row),
    items: summary.items,
    totalMessages: summary.totalMessages,
  };
}

function validateWorkspace(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('请先选择一个工作区，再开始对话。');
  if (!path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    throw new Error('工作区文件夹不存在，请重新选择。');
  }
  return path.resolve(cwd);
}

async function createConversation({ cwd, title = '新会话', goal = '', adoptDraftTools = false, modelRef = '' } = {}, { scheduledRunId } = {}) {
  const workspace = validateWorkspace(cwd);
  const cleanGoal = String(goal || '').trim();
  const runtime = await getDurableRuntime();
  const modelRuntime = await getStudioModelsRuntime();
  await reconcileRuntimeForWorkspace(workspace, { verifyExtensionIntegrity: true });
  const agentSelection = await runtimeSelection({
    longTask: Boolean(cleanGoal),
    cwd: workspace,
  });
  const modelSelection = await modelInfo(workspace);
  const pinnedModelRef = typeof modelRef === 'string' ? modelRef.trim() : '';
  const ref = pinnedModelRef ? splitModelRef(pinnedModelRef) : splitModelRef(modelSelection.modelRef);
  const model = runtimeModelFor(modelRuntime.models, ref);
  if (!model) {
    throw new Error(
      pinnedModelRef
        ? `计划指定的模型不可用或未启用：${pinnedModelRef}`
        : '没有可用模型，请先在设置中配置模型来源与 API Key',
    );
  }
  const thinkingLevel = modelSelection.effectiveThinkingLevel;
  const longTaskContract = createLongTaskContract(runtime.durable);
  const conversation = await runtime.harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: {
      model: { provider: ref.provider, modelId: ref.modelId },
      thinkingLevel,
      cwd: workspace,
      extensions: agentSelection.extensions,
      tools: agentSelection.tools,
    },
    ...(cleanGoal
      ? {
          init: async (tx, conversationId) => {
            const state = await tx.doc(
              longTaskContract.LongTask,
              conversationId,
            );
            initializeLongTaskState(state, {
              goal: cleanGoal,
              completionCriteria: cleanGoal,
              status: 'active',
              now: Date.now(),
            });
          },
        }
      : {}),
  }, runtime.context);
  const db = getStudioDatabase();
  const row = db.transaction(() => {
    const row = db.insertConversation({
      id: String(conversation.id),
      ...(scheduledRunId ? { publicId: scheduledRunId, archived: true, registerWorkspace: false } : {}),
      workspace,
      kind: 'conversation',
      title: String(title || '新会话').trim() || '新会话',
      goal: cleanGoal,
    });
    if (adoptDraftTools === true) db.adoptDraftTools(workspace, row.publicId);
    return row;
  });
  if (adoptDraftTools === true) require('../services/tool-window/index.cjs').adoptDraftTools(workspace, row.publicId, row.title);
  return conversationDto(row, {
    messages: [],
    model: await sessionModelInfo({
      model: { provider: ref.provider, modelId: ref.modelId },
      thinkingLevel,
    }),
    longTask: await longTaskDto(row),
    page: { hasOlder: false },
  });
}

async function listWorkspaces() {
  await refreshRuntimeState();
  const { isManagedPlanPath, worktreesDirectory } = require('../core/studio-paths.cjs');
  const db = getStudioDatabase();
  const planRunSessionIds = db.listPlanRunSessionIds();
  const groups = new Map();
  const managedRoot = worktreesDirectory() + path.sep;
  const managed = new Set(db.listManagedWorktrees({ includeTerminal: true }).map(tree => tree.path));
  const registered = new Map(db.listWorkspaces().map(item => [item.cwd, item]));
  function workspaceGroup(cwd) {
    let group = groups.get(cwd);
    if (!group) {
      group = { cwd, name: registered.get(cwd)?.name || path.basename(cwd) || cwd, sessions: [] };
      groups.set(cwd, group);
    }
    return group;
  }
  for (const workspace of registered.values()) {
    if (!workspace.hidden && !managed.has(workspace.cwd) && !workspace.cwd.startsWith(managedRoot) && !isManagedPlanPath(workspace.cwd)) workspaceGroup(workspace.cwd);
  }
  for (const row of db.listConversations({ includeArchived: true })) {
    if (
      isManagedPlanPath(row.workspace)
      || managed.has(row.workspace)
      || row.workspace?.startsWith(managedRoot)
      || /^team-(task|chat)-/.test(row.publicId)
      || planRunSessionIds.has(row.publicId)
      || planRunSessionIds.has(row.id)
    ) {
      continue;
    }
    workspaceGroup(row.workspace).sessions.push(conversationDto(row, {
      messageCount: knownMessageCount(conversationKey(row)),
      running: runningConversations.has(conversationKey(row)),
    }));
  }
  for (const { workspace, id, name } of db.listWorkspaceRooms()) {
    (workspaceGroup(workspace).rooms ??= []).push({ id, name });
  }
  const workspaces = await describeWorkspaceTrees([...groups.values()], db);
  return workspaces
    .map((workspace) => {
      const sessions = workspace.sessions.sort((a, b) => (
        Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt
      ));
      return {
        ...workspace,
        sessions,
        sessionCount: sessions.length,
        archivedCount: sessions.filter((session) => session.archived).length,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function generateFirstQuestionTitle(row, conversation, runtime, firstQuestion) {
  const question = firstQuestion || readableReferences(await firstUserQuestion(conversation));
  if (!question) return '';
  const provider = await runtime.harness.snapshot(runtime.durable.ProviderDoc, Number(row.id), runtime.context);
  return generateConversationTitleAsync({
    conversation,
    context: runtime.context,
    question,
    sessionId: provider?.sessionId || conversationKey(row),
    customPrompt: () => getConversationTitleSettings().customPrompt,
    getModel: async () => {
      const settings = getConversationTitleSettings();
      if (!settings.enabled) return undefined;
      const { models } = await getStudioModelsRuntime();
      if (settings.modelRef) {
        const preferred = enabledRuntimeModel(models, settings.modelRef);
        if (preferred) return preferred;
      }
      const agent = await conversation.agent(runtime.context);
      return runtimeModelFor(models, agent.model);
    },
    complete: async (model, context, options) => {
      const { models } = await getStudioModelsRuntime();
      return models.completeSimple(model, context, options);
    },
    onAttemptError: ({ attempt, model, error }) => {
      console.warn('[pi-studio] 会话自动命名失败:', {
        conversationId: row.id, attempt, model: `${model.provider}/${model.id}`, error,
      });
    },
  });
}

async function generatePendingConversationTitle(conversation, runtime, onTitleUpdated, firstQuestion) {
  const id = String(conversation.id);
  if (pendingTitleGenerations.has(id)) return;
  pendingTitleGenerations.add(id);
  try {
    const db = getStudioDatabase();
    const row = db.getConversation(id);
    if (!row || !['auto-fallback', 'auto-pending'].includes(row.titleSource)) return;
    if (!getConversationTitleSettings().enabled) return;
    if (row.titleSource === 'auto-fallback') {
      db.updateConversation(id, { titleSource: 'auto-pending', updatedAt: row.updatedAt });
    }
    const title = await generateFirstQuestionTitle(row, conversation, runtime, firstQuestion).catch(() => '');
    const latest = db.getConversation(id);
    if (latest?.titleSource !== 'auto-pending') return;
    const enabled = getConversationTitleSettings().enabled;
    if (!title || !enabled) {
      db.updateConversation(id, {
        titleSource: enabled ? 'auto-fallback' : 'auto',
        updatedAt: latest.updatedAt,
      });
      return;
    }
    db.updateConversation(id, { title, titleSource: 'auto-generated', updatedAt: latest.updatedAt });
    await onTitleUpdated?.({ id: conversationKey(latest), title });
  } catch {
    // An optional title or notification must never interrupt a chat or its teardown.
  } finally {
    pendingTitleGenerations.delete(id);
  }
}

async function submitConversation(input = {}, options = {}) {
  const row = await getConversationRow(input.id || input.sessionId);
  if (row) validateWorkspace(row.workspace);
  const conversation = await getConversationHandle(input.id || input.sessionId, {
    verifyExtensionIntegrity: true,
  });
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const originalText = String(input.text || '').trim();
  await guardSensitiveInput({ sessionId: row.publicId, text: originalText, signal: options.signal });
  options.signal?.throwIfAborted();
  return withConversationMutation(row.id, () => admitConversation(row, conversation, runtime, originalText, input, options));
}

async function admitConversation(row, conversation, runtime, originalText, input, options) {
  const projectedGoal = Boolean(row.goal);
  // Only privileged main-process callers can select an execution role.
  const baseRole = options.executionRoleId ? executionRole(options.executionRoleId, row.workspace, options.fileAccess) : null;
  const role = options.boardOpenUI
    ? {
        ...(baseRole || {}),
        rolePrompt: {
          ...(baseRole?.rolePrompt || {}),
          boardOpenUI: true,
        },
      }
    : baseRole;
  const select = longTask => runtimeSelection({
    kind: row.kind, longTask, cwd: row.workspace, profileId: role?.profileId, filterTool: role?.filterTool,
  });
  let selection = await select(projectedGoal);
  // A revoked reference must not create or resume a goal before admission.
  let references = submissionReferences(originalText, row.workspace, selection, role);
  const longTask = await prepareLongTaskSubmission({ row, conversation, text: references.readable });
  const activeGoal = Boolean(longTask?.enabled && longTask?.goal);
  if (row.kind !== 'durable' && activeGoal !== projectedGoal) {
    selection = await select(activeGoal);
    references = submissionReferences(originalText, row.workspace, selection, role);
  }
  const { displayText, readable, prompt } = references;
  if (options.executionRoleId !== undefined || options.boardOpenUI !== undefined) {
    await setExecutionRole(conversation, runtime, role);
  }
  await conversation.configure({
    extensions: selection.extensions,
    tools: selection.tools,
    // 提示词只做辅助约束：真正的路径解析在主进程（file-target.cjs），
    // 模型写 `~` 或相对路径也不会打不开文件。
    // 路径写法 + 链接打开策略（网页/本地全部适用；细节见 studio-browser-open section）。
    instructions: studioAgentInstructions(),
  }, runtime.context);
  const attachments = bindConversationUploads(row, input.attachments);
  const content = await inputContent({
    cwd: row.workspace,
    text: prompt,
    mentions: input.mentions,
    attachments,
    images: input.images,
  });
  if (content.some((block) => block?.type === 'image')) {
    const agent = await conversation.agent(runtime.context);
    const studioModels = await getStudioModelsRuntime();
    const model = runtimeModelFor(studioModels.models, agent.model);
    if (!Array.isArray(model?.input) || !model.input.includes('image')) {
      throw new Error(`${model?.name || '当前模型'} 不支持图片输入，请切换模型后重试`);
    }
  }
  const requestId = typeof input.requestId === 'string' && input.requestId
    ? input.requestId
    : randomUUID();
  const whenBusy = options.edit ? 'reject' : busyPolicy(input.whenBusy);
  options.signal?.throwIfAborted();
  const submission = await conversation.submit({
    type: 'input',
    content,
    requestId,
    whenBusy,
    entry: {
      kind: 'studio.user',
      data: {
        displayText,
        attachments,
        ...(Array.isArray(input.images) && input.images.length ? {
          imageNames: input.images.filter(image => image?.type === 'image' && image.data && image.mimeType)
            .map(image => typeof image.name === 'string' ? image.name.slice(0, 200) : ''),
        } : {}),
      },
    },
  }, runtime.context);
  try {
    options.onAdmitted?.();
  } catch {
    // Admission is already a Durable fact. Presentation callbacks cannot
    // turn the accepted submission into a retryable renderer failure.
  }

  let postCommitError = '';
  let status = 'unknown';
  try {
    const record = await submission.status(runtime.context);
    if (['queued', 'placed', 'done', 'unanswered'].includes(record?.status)) {
      status = record.status;
    } else {
      postCommitError = '消息已提交，但会话状态暂时无法确认。';
    }
  } catch {
    postCommitError = '消息已提交，但会话状态暂时无法读取。';
  }

  try {
    const db = getStudioDatabase();
    const current = db.getConversation(row.id);
    const needsInitialTitle = !options.edit && Boolean(readable)
      && current?.titleSource === 'auto' && current.title === '新会话';
    db.updateConversation(row.id, {
      ...(needsInitialTitle ? {
        title: temporaryTitle(readable),
        titleSource: getConversationTitleSettings().enabled ? 'auto-pending' : 'auto',
      } : {}),
      lastRequestId: requestId,
      updatedAt: Date.now(),
    });
    if (!options.edit && readable) {
      void generatePendingConversationTitle(conversation, runtime, options.onTitleUpdated, needsInitialTitle ? readable : undefined);
    }
  } catch {
    postCommitError ||= '消息已提交，但会话摘要暂时无法更新。';
  }
  return {
    conversationId: conversationKey(row),
    submissionId: String(submission.id),
    requestId,
    admitted: true,
    status,
    whenBusy,
    ...(postCommitError ? { postCommitError } : {}),
  };
}

/**
 * Continue an interrupted, failed, or unanswered conversation on its current
 * Durable context without appending a duplicate user message.
 */
async function continueConversation(input = {}) {
  const id = input.id || input.sessionId;
  const row = await getConversationRow(id);
  if (row) validateWorkspace(row.workspace);
  const conversation = await getConversationHandle(id, {
    verifyExtensionIntegrity: true,
  });
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const requestId = typeof input.requestId === 'string' && input.requestId
    ? input.requestId
    : randomUUID();
  const flightKey = `${row.id}:${requestId}`;
  const existingFlight = inFlightContinues.get(flightKey);
  if (existingFlight) return existingFlight;

  const execution = withConversationMutation(row.id, async () => {
    const projectedGoal = Boolean(row.goal);
    const selection = await runtimeSelection({ kind: row.kind, longTask: projectedGoal, cwd: row.workspace });
    await conversation.configure({
      extensions: selection.extensions,
      tools: selection.tools,
      instructions: studioAgentInstructions(),
    }, runtime.context);

    if (typeof conversation.context === 'function') {
      const contextView = await conversation.context(runtime.context);
      const continueState = deriveContinueState(contextView, undefined, false);
      if (!continueState.canContinue) {
        throw new Error('当前对话没有可继续的未完成步骤');
      }
    }

    let submission;
    try {
      submission = await conversation.submit({
        type: 'continue',
        requestId,
      }, runtime.context);
    } catch (error) {
      if (error?.name === 'ConversationBusy') {
        throw new Error('当前会话仍在运行，请等待停止完成后再继续');
      }
      throw error;
    }

    let postCommitError = '';
    let status = 'unknown';
    try {
      const record = await submission.status(runtime.context);
      if (record?.status === 'unanswered' && record?.reason === 'nothing_to_answer') {
        throw new Error('当前对话没有可继续的未完成步骤');
      }
      if (['queued', 'placed', 'done', 'unanswered'].includes(record?.status)) {
        status = record.status;
      } else {
        postCommitError = '已发起重新生成，但会话状态暂时无法确认。';
      }
    } catch (error) {
      if (error instanceof Error && error.message === '当前对话没有可继续的未完成步骤') {
        throw error;
      }
      postCommitError = '已发起重新生成，但会话状态暂时无法读取。';
    }

    try {
      getStudioDatabase().updateConversation(row.id, {
        lastRequestId: requestId,
        updatedAt: Date.now(),
      });
    } catch {
      postCommitError ||= '已发起重新生成，但会话摘要暂时无法更新。';
    }

    return {
      conversationId: conversationKey(row),
      submissionId: String(submission.id),
      requestId,
      admitted: true,
      status,
      ...(postCommitError ? { postCommitError } : {}),
    };
  }).finally(() => {
    if (inFlightContinues.get(flightKey) === execution) {
      inFlightContinues.delete(flightKey);
    }
  });

  inFlightContinues.set(flightKey, execution);
  return execution;
}

/**
 * Edit a user message by appending a Durable context boundary and then
 * submitting the replacement as a normal user input. Old answers remain
 * auditable Durable entries, but neither the model nor Studio's transcript
 * projection sees them after the edit.
 */
async function editConversation(input = {}, options = {}) {
  const id = input.id || input.sessionId;
  const entryId = Number(input.entryId);
  const text = String(input.text || '').trim();
  if (!text) throw new Error('编辑后的消息不能为空');
  if (!Number.isSafeInteger(entryId) || entryId <= 0) {
    throw new Error('要编辑的消息标识无效');
  }

  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id, {
    verifyExtensionIntegrity: true,
  });
  if (!row || !conversation) throw new Error('会话不存在');

  const runtime = await getDurableRuntime();
  const inspection = await runtime.harness.inspect(runtime.context);
  const durableConversationId = String(row.id);
  const hasLiveTask = inspection.tasks.some((task) => (
    ACTIVE_TASK_STATES.has(task.state.kind)
    && String(task.record?.conversationId || '') === durableConversationId
  ));
  const hasSubmission = inspection.submissions.some((submission) => (
    String(submission.conversationId || '') === durableConversationId
    && (submission.status === 'queued' || submission.status === 'placed')
  ));
  if (hasLiveTask || hasSubmission) {
    throw new Error('当前会话仍在运行，请停止回答后再编辑消息');
  }

  const [context, editRanges] = await Promise.all([
    conversation.context(runtime.context),
    loadEditRanges(conversation),
  ]);
  const targetIndex = context.entries.findIndex((entry) => Number(entry.id) === entryId);
  if (targetIndex < 0) {
    throw new Error('这条消息不在当前可编辑的上下文范围内');
  }
  if (entryIsHidden(entryId, editRanges)) {
    throw new Error('这条消息已经被后续编辑替换');
  }
  const target = context.entries[targetIndex];
  const targetContribution = context.contributions[targetIndex] || [];
  const targetUserMessage = targetContribution.find((message) => message.role === 'user');
  if (!targetUserMessage) {
    throw new Error('只能编辑当前上下文中的用户消息');
  }

  const requestId = typeof input.requestId === 'string' && input.requestId
    ? input.requestId
    : randomUUID();
  const token = `edit:${requestId}`;
  const covered = context.entries.slice(targetIndex).map((entry) => Number(entry.id));
  const data = target.data && typeof target.data === 'object' ? target.data : {};
  const attachments = chatAttachments(data.attachments).map((attachment) => attachment.path);
  const images = targetContribution
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.content)
    .filter((block) => block?.type === 'image')
    .map((block, index, blocks) => ({
      type: 'image',
      name: data.imageNames?.[index - blocks.length + data.imageNames.length],
      data: block.data,
      mimeType: block.mimeType,
    }));
  const projectionCutoff = Number(targetUserMessage.timestamp)
    || Number(context.entries[Math.max(0, targetIndex - 1)]?.model?.[0]?.timestamp)
    || Date.now();
  const db = getStudioDatabase();
  const projectionKey = conversationKey(row);
  const removedTurnDiffs = db.readTurnDiffs(projectionKey)
    .filter((diff) => Number(diff?.at) >= projectionCutoff);
  const removedRequestTraces = db.listRequestTraces(projectionKey)
    .filter((trace) => Number(trace?.createdAt) >= projectionCutoff);

  const marker = await conversation.submit({
    type: 'write',
    requestId: `marker:${requestId}`,
    entry: {
      kind: 'studio.edit',
      data: {
        editToken: token,
        editFrom: entryId,
      },
      edits: covered.map((targetId) => ({ target: targetId, action: 'omit' })),
    },
  }, runtime.context);
  invalidateEditRanges(conversation.id);
  const markerRecord = await marker.status(runtime.context);
  if (markerRecord.status !== 'done') {
    throw new Error('编辑边界未能写入，请重试');
  }

  let admitted = false;
  try {
    db.deleteConversationProjectionsFrom(projectionKey, projectionCutoff);
    const result = await submitConversation({
      id,
      text,
      requestId,
      mentions: input.mentions,
      attachments,
      images,
    }, {
      ...options,
      edit: true,
      onAdmitted: () => {
        admitted = true;
      },
    });
    return {
      ...result,
      editedEntryId: entryId,
      markerId: String(marker.id),
    };
  } catch (error) {
    if (admitted) throw error;
    const restoredEdits = context.entries.slice(targetIndex).map((entry, index) => ({
      target: Number(entry.id),
      action: 'replace',
      messages: context.contributions[targetIndex + index] || [],
    }));
    try {
      await conversation.submit({
        type: 'write',
        requestId: `restore:${requestId}`,
        entry: {
          kind: 'studio.edit-restore',
          data: {
            editToken: token,
          },
          edits: restoredEdits,
        },
      }, runtime.context);
      invalidateEditRanges(conversation.id);
      for (const diff of removedTurnDiffs) db.saveTurnDiff(projectionKey, diff);
      for (const trace of removedRequestTraces) db.saveRequestTrace(projectionKey, trace);
    } catch (restoreError) {
      throw new Error(
        `编辑消息失败，且上下文恢复失败：${String(
          error instanceof Error ? error.message : error,
        )}；${String(
          restoreError instanceof Error ? restoreError.message : restoreError,
        )}`,
      );
    }
    throw error;
  }
}

async function configureConversation({ id, modelRef, thinkingLevel } = {}) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const modelRuntime = await getStudioModelsRuntime();
  const current = await conversation.agent(runtime.context);
  const currentRef = current.model || splitModelRef((await modelInfo(row.workspace)).modelRef);
  const nextRef = modelRef
    ? splitModelRef(modelRef)
    : { provider: currentRef.provider, modelId: currentRef.modelId };
  if (!nextRef) throw new Error('模型标识无效');
  const model = enabledRuntimeModel(modelRuntime.models, nextRef);
  if (!model) throw new Error('模型已不存在，请刷新后重试');
  const requested = thinkingLevel || current.thinkingLevel || 'default';
  validateThinkingLevel(model, requested, modelRuntime);
  const concrete = concreteThinkingLevel(model, requested, modelRuntime);
  await withConversationMutation(row.id, () => conversation.configure({
    model: { provider: nextRef.provider, modelId: nextRef.modelId },
    thinkingLevel: concrete,
  }, runtime.context));
  return {
    ...await sessionModelInfo({
      model: { provider: nextRef.provider, modelId: nextRef.modelId },
      thinkingLevel: concrete,
    }),
    pending: runningConversations.has(conversationKey(row)),
  };
}

/**
 * Request cancellation for a conversation.
 *
 * Durable's conversation abort intentionally waits for every reached task to
 * settle. That is useful for destructive operations, but it is the wrong
 * contract for the stop button: a model stream or tool can take its full
 * timeout to notice the abort signal. Keep the durable abort in flight while
 * allowing the caller to return as soon as the stop request has been queued.
 */
async function abortConversation(id, options = {}) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  endBrowserSession(row.id);
  const wasRunning = runningConversations.has(conversationKey(row));
  const runtime = await getDurableRuntime();
  // Stop background children with the main turn. The UI exposes one stop
  // action for the conversation, so leaving an owned background task alive
  // would keep the row spinning after the user explicitly stopped it.
  const settle = async () => {
    // Mark the Durable tasks aborted first. A long-task status commit can be
    // queued behind a busy conversation line; it must never delay the actual
    // provider/tool cancellation signal.
    await stopParentWork(runtime.durable, runtime.harness, conversation, runtime.context);
    // Persist the paused goal after cancellation has been requested. This is
    // still part of the background settle path and therefore cannot delay the
    // stop IPC response.
    await setLongTaskStatus(row, conversation, 'paused');
    await refreshRuntimeState();
  };
  if (options.waitForCompletion === false) {
    // The abort mark is committed by Durable before this promise waits for
    // task completion. Do not hold the IPC request open while a slow provider
    // or tool is unwinding; the event stream will publish the terminal state.
    void settle().catch((error) => {
      console.warn('[pi-studio] conversation abort did not settle cleanly', error);
    });
  } else {
    await settle();
  }
  return { ok: true, wasRunning };
}

async function forkConversation(id, entryId) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const entry = entryId === undefined
    ? await latestEntry(conversation)
    : (await conversation.entries(
        { order: 'ascending', minEntryId: normalizeId(entryId), maxEntryId: normalizeId(entryId) },
        1,
        undefined,
        (await getDurableRuntime()).context,
      )).items[0];
  if (!entry) throw new Error('找不到要分叉的消息');
  const runtime = await getDurableRuntime();
  return withConversationMutation(row.id, async () => {
    const fork = await conversation.fork(entry.id, {
      ownership: { kind: 'ownerless' },
    }, runtime.context);
    const next = getStudioDatabase().insertConversation({
      id: String(fork.id),
      workspace: row.workspace,
      kind: row.kind,
      title: `${row.title.slice(0, 72)} · 分叉`,
      titleSource: 'user',
      goal: row.goal,
    });
    return conversationDto(next);
  });
}

// A managed team session is hidden from the regular conversation list. Resolve
// the immutable, settled answer by its original request, including when the
// thread has since moved to a new worktree. Never use the current head here.
async function forkManagedAnswer(sourceId, requestId, { publicId, cwd, signal }) {
  const row = await getConversationRow(sourceId);
  if (!row || row.publicId !== sourceId) throw new Error('找不到所选轮次的会话');
  const workspace = validateWorkspace(cwd);
  const runtime = await getDurableRuntime();
  return withConversationMutation(row.id, async () => {
    const id = normalizeId(row.id);
    const submission = await runtime.storage.submissionByRequest(id, requestId, runtime.context);
    if (submission?.status !== 'done' || submission.answer == null) throw new Error('所选轮次没有可用的已完成回答');
    const source = await runtime.harness.conversation(id, runtime.context);
    if (!source) throw new Error('所选轮次的原始会话已不可用');
    signal?.throwIfAborted();
    const fork = await source.fork(submission.answer, {
      ownership: { kind: 'ownerless' }, agent: { cwd: workspace },
    }, runtime.context);
    return getStudioDatabase().insertConversation({
      id: String(fork.id), publicId, archived: true, registerWorkspace: false,
      workspace, kind: row.kind, title: row.title,
    });
  });
}

/**
 * 手动压缩：摘要任务按 Durable 规则提交，空闲时立即落地，忙碌时在下一个边界写入，
 * 因此正在运行的回合不会被打断，摘要应用后自动继续。
 */
async function compactConversation(id, instructions) {
  const row = await getConversationRow(id);
  const conversation = await getConversationHandle(id);
  if (!row || !conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const text = typeof instructions === 'string' && instructions.trim()
    ? instructions.trim().slice(0, 2_000)
    : undefined;
  const taskId = await withConversationMutation(row.id, () => conversation.compact(text, runtime.context));
  await refreshRuntimeState();
  return { ok: true, taskId: String(taskId) };
}

function purgeConversationData(rootIds, options = {}) {
  return queueConversationPurge(rootIds, options, stopConversationWatches);
}

async function stopConversationWatches(id) {
  const key = String(id);
  subscribers.delete(key);
  await disposeWatch(key);
}

async function conversationAction(input = {}) {
  const db = getStudioDatabase();
  if (input.kind === 'workspace') {
    if (input.action === 'rename') db.upsertWorkspace({ cwd: input.id, name: input.name });
    else if (input.action === 'remove-archived') {
      if (!Array.isArray(input.sessionIds) || !input.sessionIds.length) throw new Error('请选择要删除的归档会话');
      const ids = new Set(input.sessionIds);
      const sessions = db.listConversations({ includeArchived: true }).filter((row) =>
        row.workspace === input.id && row.archived && ids.has(conversationKey(row)));
      if (sessions.length !== ids.size) throw new Error('归档列表已变化，请刷新后重新选择。');
      const removed = await purgeConversationData(sessions.map((row) => row.id));
      return {
        ok: true,
        deletedSessions: sessions.length,
        deletedSessionIds: removed.publicIds,
        pendingFileCleanups: removed.pendingFileCleanups,
      };
    }
    else if (input.action === 'remove') {
      const sessions = db.listConversations({ includeArchived: true })
        .filter((item) => item.workspace === input.id);
      const archivedCount = sessions.filter((item) => item.archived).length;
      const removed = await purgeConversationData(sessions.map((item) => item.id));
      deleteWorkspaceScopedSettings(
        input.id,
        [...removed.publicIds, ...sessions.map((item) => item.publicId)],
      );
      await purgeProjectWorkspaceState(input.id, await getDurableRuntime());
      const threads = db.db.prepare('SELECT id, parent_thread_id FROM weave_team_threads WHERE workspace = ?').all(input.id);
      if (threads.length > 0) {
        const { deleteThreadCascade } = require('../domains/team/index.cjs');
        for (const thread of threads) {
          if (!thread.parent_thread_id) {
            await deleteThreadCascade(thread.id).catch(() => {});
          }
        }
      }
      db.removeWorkspace(input.id);
      require('../services/tool-window/index.cjs').forgetToolWindowOwners(['draft:' + input.id, ...threads.map(thread => 'thread:' + thread.id)]);
      return {
        ok: true,
        deletedSessions: sessions.length,
        deletedSessionIds: removed.publicIds,
        deletedArchivedSessions: archivedCount,
        deletedSubagents: Math.max(0, removed.conversationIds.length - sessions.length),
        deletedWorktrees: removed.managedWorktreesRemoved || 0,
        pendingFileCleanups: removed.pendingFileCleanups,
      };
    }
    else throw new Error('不支持的工作区操作');
    return { ok: true };
  }
  if (input.kind !== 'session') throw new Error('无效的操作对象');
  if (input.action === 'fork') return forkConversation(input.id, input.entryId);
  const row = await getConversationRow(input.id);
  if (!row) throw new Error('会话不存在');
  if (input.action === 'long-task-set') {
    return longTaskSetGoal(row.id, {
      goal: input.goal,
      completionCriteria: input.completionCriteria,
      mode: 'replace',
    });
  } else if (input.action === 'long-task-edit') {
    return longTaskSetGoal(row.id, {
      goal: input.goal,
      completionCriteria: input.completionCriteria,
      mode: 'edit',
    });
  } else if (input.action === 'long-task-complete') {
    return longTaskComplete(row.id, input.summary);
  } else if (input.action === 'long-task-clear') {
    return longTaskClear(row.id);
  } else if (input.action === 'long-task-pause') {
    return longTaskPause(row.id);
  } else if (input.action === 'long-task-resume') {
    return longTaskResume(row.id);
  } else if (input.action === 'rename') {
    db.updateConversation(row.id, {
      title: String(input.name || '').trim() || row.title,
      titleSource: 'user',
    });
  } else if (input.action === 'pin') {
    db.updateConversation(row.id, { pinned: !row.pinned });
  } else if (input.action === 'archive') {
    if (runningConversations.has(conversationKey(row))) await abortConversation(row.id);
    db.updateConversation(row.id, { archived: !row.archived });
  } else if (input.action === 'remove') {
    const removed = await purgeConversationData([row.id]);
    return {
      ok: true,
      deletedSessions: 1,
      deletedSessionIds: removed.publicIds,
      deletedSubagents: Math.max(0, removed.conversationIds.length - 1),
      attachmentsRemoved: removed.attachmentsRemoved,
      deletedWorktrees: removed.managedWorktreesRemoved || 0,
      pendingFileCleanups: removed.pendingFileCleanups,
    };
  } else {
    throw new Error('不支持的会话操作');
  }
  return { ok: true };
}

async function disposeWatch(key) {
  const entry = watches.get(key);
  if (!entry) return;
  watches.delete(key);
  if (entry.diffKey) discardTurn(entry.diffKey);
  await entry.stream.stop().catch(() => {});
}

async function beginRunDiff(entry, conversation, inputs) {
  const firstInput = inputs?.[0];
  if (!firstInput || entry.diffKey) return;
  const runtime = await getDurableRuntime();
  const submission = await runtime.harness.submission(firstInput, runtime.context);
  const record = submission ? await submission.status(runtime.context) : undefined;
  const requestId = record?.requestId || String(firstInput);
  const key = conversationKey(conversation);
  const token = await beginTurn(conversation.workspace, `${key}:${requestId}`);
  if (!token) return;
  if (watches.get(key) === entry) entry.diffKey = token;
  else discardTurn(token);
}

async function finishRunDiff(entry, conversation, emit) {
  if (!entry.diffKey) return;
  const token = entry.diffKey;
  entry.diffKey = undefined;
  try {
    const diff = await endTurn(token);
    if (!diff || !conversationAvailable(conversation.id)) return;
    // at 必须与本轮最后一条助手消息的 timestamp 一致：渲染层按它匹配历史
    // 轮次。用结束时刻会让已保存的 diff 永远匹配不上，卡片只能退回工具统计。
    const at = Number.isFinite(entry.lastAssistantAt) ? entry.lastAssistantAt : Date.now();
    entry.lastAssistantAt = undefined;
    const value = {
      ...diff,
      at,
    };
    saveTurnDiff(conversationKey(conversation), value);
    publishFileChanges(value.files.map(file => file.path));
    await emit({
      type: 'turn.diff',
      conversationId: conversationKey(conversation),
      revision: entry.revision,
      payload: { diff: value },
    });
  } catch (error) {
    console.error('[pi-studio] turn diff failed', error);
  }
}

function applyMetricsView(entry, durableId, previous, next, changes) {
  const metrics = entry.metricsRuntime;
  if (!metrics) return;
  const conversationId = String(durableId);
  const previousRun = previous?.run;
  const nextRun = next.run;
  // After-run hooks may empty the inputs while the current run is still
  // active. A different first input marks a handover to a queued run.
  const replaced = previousRun && nextRun?.inputs?.length > 0 && previousRun.inputs?.[0] !== nextRun.inputs[0];
  const usage = changes.find((change) => change.type === 'usage.updated');
  if (usage && previousRun) metrics.recordConversationEvent({ ...usage, conversationId });
  if (previousRun && (!nextRun || replaced)) {
    const failed = changes.some((change) => change.type === 'run.failed');
    metrics.recordConversationEvent({ type: failed ? 'run.failed' : 'run.completed', conversationId });
  }
  if (nextRun && (!previousRun || replaced)) metrics.recordConversationEvent({ type: 'run.started', conversationId });
  if (usage && !previousRun) metrics.recordConversationEvent({ ...usage, conversationId });

  const message = next.generation?.message;
  if (message && message !== previous?.generation?.message) {
    metrics.recordStreamProgress(conversationId, durableView.streamingMetricSample(message));
  }
}

/**
 * Recover the true start timestamp of an already-running turn when attaching a
 * watch mid-run (e.g. after reload or switching back to a running conversation),
 * instead of resetting to Date.now().
 */
function recoverRunStartedAt(view, snapshot, fallbackNow = true) {
  let earliest;
  const consider = (ts) => {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
      earliest = earliest === undefined ? ts : Math.min(earliest, ts);
    }
  };
  const firstInput = Number(snapshot?.run?.inputs?.[0]);
  if (Array.isArray(view?.entries) && Number.isFinite(firstInput) && firstInput > 0) {
    for (const record of view.entries) {
      const entryId = Number(record?.id);
      if (!Number.isFinite(entryId) || entryId < firstInput) continue;
      for (const message of entryToMessages(record)) {
        consider(message.timestamp);
      }
    }
  }
  consider(snapshot?.generation?.message?.timestamp);
  return earliest ?? (fallbackNow ? Date.now() : undefined);
}

/**
 * 把一次会话视图变更翻译成 Studio 的 IPC 事件。
 *
 * 顺序与 1.4.0 的事件流保持一致：先发 entry（对应 `message_end` /
 * `entry_appended`），再发运行状态（对应 `run_end`），渲染层不会看到
 * "运行已结束、消息才追加"的错序。
 */
async function applyView(view, entry, conversation, emit) {
  const key = conversationKey(conversation);

  for (const record of durableView.appendedEntries(entry.entryIds, view.entries)) {
    const messages = entryToMessages(record);
    if (messages.length === 0) continue;
    const assistant = messages.find((message) => message.role === 'assistant');
    if (assistant) {
      // 对应 1.4.0 的 `message_end`：流式消息落定成正式消息。
      entry.partial = undefined;
      // 记住本轮最后一条助手消息的时间戳：turn diff 用它作为 at，渲染层才能
      // 用同一条消息的 timestamp 找回历史轮次的 diff。
      if (Number.isFinite(assistant.timestamp)) entry.lastAssistantAt = assistant.timestamp;
      await emit({
        type: 'assistant.completed',
        conversationId: key,
        revision: entry.revision,
        payload: { message: assistant },
      });
      continue;
    }
    await emit({
      type: 'transcript.appended',
      conversationId: key,
      revision: entry.revision,
      payload: { messages },
    });
  }

  const previous = entry.snapshot;
  const next = durableView.liveFromView(view);
  const changes = durableView.diffLive(previous, next);
  applyMetricsView(entry, conversation.id, previous, next, changes);
  entry.snapshot = next;
  if (next.generation?.message) entry.partial = next.generation.message;

  for (const change of changes) {
    if (change.type === 'todo.changed' && next.run?.inputs?.length > 0) {
      // A queued follow-up replaced the previous run in a single commit; reset the run clock.
      entry.runStartedAt = Date.now();
      await emit({
        type: change.type,
        conversationId: key,
        revision: entry.revision,
        payload: { ...change.payload, runStartedAt: entry.runStartedAt },
      });
      continue;
    }

    if (change.type === 'run.started') {
      entry.running = true;
      entry.runStartedAt = Date.now();
      runningConversations.add(key);
      // Emit run.started before snapshotting git state so request.trace cannot
      // reach the renderer ahead of run.started while beginRunDiff runs git.
      await emit({
        type: 'run.started',
        conversationId: key,
        revision: entry.revision,
        payload: { inputs: change.payload.inputs, running: true, runStartedAt: entry.runStartedAt },
      });
      await beginRunDiff(entry, conversation, change.payload.inputs);
      continue;
    }

    if (change.type === 'run.completed' || change.type === 'run.failed') {
      const endedAt = Date.now();
      entry.running = Boolean(next.run);
      let lastDurationMs;
      if (!entry.running) {
        const startedAt = entry.runStartedAt ?? recoverRunStartedAt(view, previous, false);
        if (change.type === 'run.completed' && startedAt !== undefined) {
          lastDurationMs = Math.max(0, endedAt - startedAt);
        }
        entry.runStartedAt = undefined;
        entry.partial = undefined;
      }
      await refreshEndedConversation(conversation);
      if (!entry.running) await finishRunDiff(entry, conversation, emit);
      getStudioDatabase().updateConversation(key, {
        updatedAt: endedAt,
        ...(lastDurationMs === undefined ? {} : { lastDurationMs }),
        ...(change.type === 'run.failed' ? { lastError: change.payload.message } : {}),
      });
      await emit({
        type: change.type,
        conversationId: key,
        revision: entry.revision,
        payload: { ...change.payload, running: runningConversations.has(key) },
      });
      continue;
    }

    if (change.type === 'assistant.updated') {
      const message = partialMessage(change.payload.message);
      if (message) {
        await emit({
          type: 'assistant.updated',
          conversationId: key,
          revision: entry.revision,
          payload: { message: { ...message, streaming: true, sourceIndex: undefined } },
        });
      }
      continue;
    }

    await emit({
      type: change.type,
      conversationId: key,
      revision: entry.revision,
      payload: change.payload,
    });
  }
}

async function ensureWatch(id, emit, owner = '__default__') {
  const row = await getConversationRow(id);
  if (!row) throw new Error('会话不存在');
  const key = conversationKey(row);
  const existing = watches.get(key);
  if (existing) {
    if (typeof emit === 'function') {
      existing.listeners.set(owner, emit);
    }
    return existing;
  }
  const conversation = await getConversationHandle(row.id);
  if (!conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  // 1.5.0：watchEvents() 已移除，实时状态来自会话视图的序列化 watch。
  const watch = await conversation.watch(runtime.context);
  if (!conversationAvailable(row.id)) {
    await watch.stop().catch(() => {});
    throw new Error('会话不存在');
  }
  // A second renderer may have subscribed while this watch was opening.
  const active = watches.get(key);
  if (active) {
    await watch.stop().catch(() => {});
    if (typeof emit === 'function') {
      active.listeners.set(owner, emit);
    }
    return active;
  }
  const listeners = new Map();
  if (typeof emit === 'function') {
    listeners.set(owner, emit);
  }
  const broadcast = async (event) => {
    for (const fn of [...listeners.values()]) {
      try {
        await fn(event);
      } catch (error) {
        console.warn('[pi-studio] conversation subscriber emit failed', error);
      }
    }
  };
  const snapshot = durableView.liveFromView(watch.value);
  const entry = {
    id: key,
    conversation,
    stream: watch,
    metricsRuntime: runtime.metricsRuntime,
    snapshot,
    partial: snapshot.generation?.message,
    running: Boolean(snapshot.run),
    entryIds: durableView.seedEntryIds(watch.value.entries),
    revision: 0,
    listeners,
    emit: broadcast,
    diffKey: undefined,
    closeWhenIdle: false,
    runStartedAt: snapshot.run ? recoverRunStartedAt(watch.value, snapshot) : undefined,
  };
  watches.set(key, entry);
  entry.metricsRuntime?.recordConversationEvent({
    type: 'snapshot',
    conversationId: String(conversation.id),
    payload: { run: Boolean(snapshot.run), usage: snapshot.usage },
  });
  if (entry.partial) {
    entry.metricsRuntime?.recordStreamProgress(String(conversation.id), durableView.streamingMetricSample(entry.partial));
  }
  if (entry.running) {
    runningConversations.add(key);
    await beginRunDiff(entry, conversation, snapshot.run?.inputs);
  } else {
    await refreshRuntimeState();
  }
  await broadcast({
    type: 'snapshot',
    conversationId: key,
    revision: entry.revision,
    payload: {
      run: snapshot.run,
      running: runningConversations.has(key),
      ...(entry.runStartedAt !== undefined ? { runStartedAt: entry.runStartedAt } : {}),
      generation: entry.partial ? partialMessage(entry.partial) : undefined,
      tools: snapshot.tools,
      nestedTools: snapshot.nestedTools,
      compactions: snapshot.compactions,
      compactionFailure: snapshot.compactionFailure,
      inbox: snapshot.inbox,
      agent: snapshot.agent,
      usage: snapshot.usage,
    },
  });
  watch.start(async (call) => {
    // Durable 的失败会直接结束 watch，因此只有 value 调用会到达这里。
    if (call.kind !== 'value') return;
    entry.revision += 1;
    await applyView(call.value, entry, row, broadcast);
    if (!entry.running && entry.closeWhenIdle && !subscribers.get(key)?.size) {
      await disposeWatch(key);
    }
  });
  void trackConversationStream({
    key,
    entry,
    watches,
    onUnexpectedEnd: (reason) => {
      if (entry.diffKey) discardTurn(entry.diffKey);
      entry.metricsRuntime?.recordConversationEvent({ type: 'stream.closed', conversationId: String(conversation.id) });
      entry.revision += 1;
      void broadcast({
        type: 'stream.closed',
        conversationId: key,
        revision: entry.revision,
        payload: { reason },
      }).catch((error) => {
        console.warn('[pi-studio] unable to publish conversation stream closure', error);
      });
    },
  });
  return entry;
}

async function subscribeConversation(id, owner, emit, onTitleUpdated) {
  const row = await getConversationRow(id);
  if (!row) throw new Error('会话不存在');
  const key = conversationKey(row);
  await refreshRuntimeState();
  const entry = await ensureWatch(key, emit, owner);
  if (typeof emit === 'function') {
    entry.listeners.set(owner, emit);
  }
  const owners = subscribers.get(key) || new Set();
  owners.add(owner);
  subscribers.set(key, owners);
  entry.closeWhenIdle = false;
  const conversation = await getConversationHandle(row.id);
  if (!conversation) throw new Error('会话不存在');
  const runtime = await getDurableRuntime();
  const agent = await conversation.agent(runtime.context);
  void generatePendingConversationTitle(conversation, runtime, onTitleUpdated);
  const snapshot = await reconcileWatchSnapshot(entry, conversation);
  const running = Boolean(snapshot?.run) || runningConversations.has(key);
  const continueState = await readContinueState(conversation, snapshot, running, runtime);
  const model = await sessionModelInfo(agent);
  const longTask = await longTaskDto(row);
  const requestTraces = getStudioDatabase().listRequestTraces(key, {
    limit: REQUEST_TRACE_PAGE_LIMIT,
  });
  const effectiveSnapshot = !snapshot?.run && entry?.snapshot?.run ? entry.snapshot : snapshot;
  const runStartedAt = running
    ? (entry?.runStartedAt ?? recoverRunStartedAt(undefined, effectiveSnapshot, false))
    : undefined;
  return liveSnapshotDto(row, effectiveSnapshot, {
    model,
    longTask,
    canContinue: continueState.canContinue,
    ...(continueState.continueReason ? { continueReason: continueState.continueReason } : {}),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
    requestTraces,
  });
}

async function stopConversationWatch(id, owner) {
  const row = await getConversationRow(id);
  const key = conversationKey(row);
  const entry = watches.get(key);
  entry?.listeners?.delete(owner);
  const owners = subscribers.get(key);
  owners?.delete(owner);
  if (owners?.size) return;
  subscribers.delete(key);
  if (!entry) return;
  if (entry.running) {
    entry.closeWhenIdle = true;
    return;
  }
  await disposeWatch(key);
}

async function composerResources(input = {}) {
  const row = input.sessionId ? await getConversationRow(input.sessionId) : undefined;
  const cwd = row?.workspace || (typeof input.cwd === 'string' ? input.cwd : '');
  const skills = discoverSkills(cwd).skills;
  const extensionCommands = extensionComposerCommands().map((command) => ({
    name: `${command.extensionId.replace(':', '-')}.${command.name}`,
    description: command.description || command.title,
    source: 'extension',
    ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
    commandId: command.commandId,
    extensionId: command.extensionId,
  }));
  return {
    commands: [
      { name: 'new', description: '开始一个新会话', source: 'builtin' },
      { name: 'model', description: '切换当前会话或新对话的模型', source: 'builtin' },
      { name: 'thinking', description: '调整当前会话的思考强度', source: 'builtin' },
      {
        name: 'goal',
        description: '设置、查看、编辑、暂停、恢复或清除长期目标',
        source: 'builtin',
        argumentHint: '[目标|edit|pause|resume|complete|clear]',
      },
      { name: 'settings', description: '打开设置', source: 'builtin' },
      { name: 'copy', description: '复制最后一条助理回复', source: 'builtin' },
      ...extensionCommands,
    ],
    skills: composerSkills(cwd, skills),
    ...(input.includeCapabilities ? {
      capabilities: composerCapabilityCatalog(cwd, await runtimeSelection({ kind: row?.kind, cwd }), { skills, includeIcons: true })
        .map(row => row.option),
    } : {}),
  };
}

async function closeConversationWatches() {
  const keys = [...watches.keys()];
  await Promise.all(keys.map((key) => disposeWatch(key)));
  subscribers.clear();
  runningConversations.clear();
  clearEditRanges();
}

module.exports = {
  abortConversation,
  closeConversationWatches,
  compactConversation,
  composerResources,
  configureConversation,
  continueConversation,
  conversationMessageSummary,
  conversationAction,
  conversationAvailable,
  conversationPage,
  conversationRequestTrace,
  conversationSearch,
  conversationSnapshot,
  conversationTodo,
  conversationTodoHistory,
  conversationTodoHistoryDelete,
  createConversation,
  deriveContinueState,
  editConversation,
  fullDisplayMessages,
  forkConversation,
  forkManagedAnswer,
  getConversationHandle,
  isLongTaskContinuationEntry,
  listWorkspaces,
  outline,
  purgeConversationData,
  refreshRuntimeState,
  scanDisplayMessages,
  scanEntries,
  stopConversationWatch,
  submitConversation,
  subscribeConversation,
  taskGraph,
};
