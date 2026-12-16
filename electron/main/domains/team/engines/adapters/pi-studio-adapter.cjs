'use strict';

const { getStudioDatabase } = require('../../../../core/studio-db.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const { executionThinking } = require('../../../subagents/index.cjs');
const { getTeamSettings } = require('../../team-store.cjs');
const { updateThread } = require('../../team-thread-store.cjs');

/** Map<botId, Set<{ sessionId: string, cwd: string }>> for live mid-turn permission updates. */
const activeBotSessions = new Map();

function applyPiStudioBotPermissionMode(sessionId, cwd, permissionMode) {
  if (!sessionId) return;
  const { resetPolicy, writeMode } = require('../../../permissions/index.cjs');
  const scope = { scope: 'session', cwd, sessionId };
  if (permissionMode === 'workspace_auto') writeMode('smart', scope);
  else if (permissionMode === 'full_auto') writeMode('full', scope);
  else resetPolicy(scope);
}

function updateActivePiStudioPermissionMode(botId, nextMode) {
  if (!botId) return 0;
  const entries = activeBotSessions.get(botId);
  if (!entries || entries.size === 0) return 0;
  let updated = 0;
  for (const entry of entries) {
    applyPiStudioBotPermissionMode(entry.sessionId, entry.cwd, nextMode);
    updated += 1;
  }
  return updated;
}

function submissionFailure(detail, fallback) {
  const message = typeof detail === 'string' ? detail : detail?.message;
  if (typeof message !== 'string' || !message.trim()) return fallback;
  const { redactString } = require('../../../logs/index.cjs');
  const { getCachedSecretValues } = require('../../../secrets/index.cjs');
  return redactString(message.trim(), { secretValues: getCachedSecretValues() }).slice(0, 600);
}

const MAX_TRACE_PATCH_CHARS = 16_000;

function extractToolResultPatch(result) {
  const details = result?.details;
  if (!details || typeof details !== 'object') return '';
  const raw = typeof details.patch === 'string' && details.patch.trim()
    ? details.patch
    : (typeof details.diff === 'string' && details.diff.trim() ? details.diff : '');
  if (!raw) return '';
  if (raw.length <= MAX_TRACE_PATCH_CHARS) return raw;
  const cut = raw.lastIndexOf('\n', MAX_TRACE_PATCH_CHARS);
  return `${raw.slice(0, cut > 256 ? cut : MAX_TRACE_PATCH_CHARS)}\n...`;
}

function normalizeAssistantBlocks(content) {
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'thinking' && !block.redacted && typeof block.thinking === 'string' && block.thinking.trim()) {
      blocks.push({ type: 'thinking', thinking: block.thinking });
    } else if (block.type === 'toolCall' && typeof block.name === 'string') {
      blocks.push({
        type: 'toolCall',
        id: String(block.id || `tool-${blocks.length + 1}`),
        name: block.name,
        arguments: block.arguments || {},
      });
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      blocks.push({ type: 'text', text: block.text });
    }
  }
  return blocks;
}

/**
 * Native Weave (Pi Durable) engine adapter.
 * Reuses Studio's Durable Harness, live event watch streaming, conversation persistence, and provider cleanup.
 */
async function executePiStudioAdapter({ task, bot, run, worktreeInfo, prompt, mentions, userImages, signal, onTranscriptUpdate }) {
  const {
    configureConversation,
    createConversation,
    forkManagedAnswer,
    stopConversationWatch,
    submitConversation,
    subscribeConversation,
  } = require('../../../../runtime/conversations.cjs');
  const { modelInfo } = require('../../../models/index.cjs');
  const { getDurableRuntime } = require('../../../../runtime/durable-runtime.cjs');
  const { releaseProviderSession } = require('../../../../runtime/provider-session.cjs');
  const { endBrowserSession } = require('../../../browser/index.cjs');

  const runtime = await getDurableRuntime();
  const { context, harness, storage } = runtime;
  const { withAbortSignal } = await import('@earendil-works/chord/context');
  const waiting = withAbortSignal(signal, context);
  const studio = getStudioDatabase();

  const modelRef = String(bot.engineModel || bot.model || '').trim();
  const requestedReasoning = executionThinking(bot.engineReasoning, bot.runtimeOverrides);
  const isEphemeral = Boolean(task.ephemeral || run?.ephemeral);
  let sessionPublicId = task.resetSession && !task.branchSource
    ? `team-task-${task.id}-ctx-${run?.id || Date.now()}`
    : (task.conversationId || (isEphemeral ? `team-chat-${task.id}` : `team-task-${task.id}`));
  let row = studio.getConversation(sessionPublicId);
  const source = task.branchSource;
  if (source && (source.fork || source.sessionId !== sessionPublicId || row?.workspace !== worktreeInfo.cwd)) {
    sessionPublicId = `team-task-${task.id}-branch-${run.id}`;
    row = await forkManagedAnswer(source.sessionId, source.answerEventId, {
      publicId: sessionPublicId, cwd: worktreeInfo.cwd, signal,
    });
    signal.throwIfAborted();
  }
  // Empty managed worktrees are reclaimed between turns. A Durable session
  // remains bound to its original cwd, so resume from the thread history instead.
  if (row && row.workspace !== worktreeInfo.cwd && !isEphemeral) {
    const suffix = require('node:crypto').createHash('sha256').update(worktreeInfo.cwd).digest('hex').slice(0, 16);
    sessionPublicId = 'team-task-' + task.id + '-' + suffix;
    row = studio.getConversation(sessionPublicId);
  }
  const createdNew = !row;
  if (!row) {
    signal.throwIfAborted();
    await createConversation(
      {
        cwd: worktreeInfo.cwd,
        title: isEphemeral ? `[协作] ${task.title}` : `[团队 #${task.seqNo}] ${task.title}`,
        ...(modelRef ? { modelRef } : {}),
      },
      { scheduledRunId: sessionPublicId },
    );
    row = studio.getConversation(sessionPublicId);
  }
  if (!row) throw new Error('无法创建团队任务执行会话');

  applyPiStudioBotPermissionMode(sessionPublicId, worktreeInfo.cwd, bot.enginePermissionMode || 'cli_default');

  // Apply the chosen model and thinking policy together. A failed change
  // must not silently reuse the previous role's settings.
  if (!createdNew || requestedReasoning !== 'default') {
    const targetModelRef = modelRef || (await modelInfo(worktreeInfo.cwd)).modelRef;
    await configureConversation({ id: sessionPublicId, modelRef: targetModelRef, thinkingLevel: requestedReasoning });
  }

  if (!isEphemeral && task.id) {
    try {
      if (task.conversationId !== sessionPublicId) {
        updateThread(task.id, {
          durableConversationId: sessionPublicId,
          engineSessionId: sessionPublicId,
        });
      }
    } catch {
      // Best-effort: synthetic/ephemeral tasks may not correspond to a persisted thread.
    }
  }

  const conversation = await harness.conversation(Number(row.id), context);
  if (!conversation) throw new Error('团队任务 Durable 会话不存在');

  const watchOwner = `team-adapter:${run?.id || task.id}:${Date.now()}`;
  let watching = false;
  let latestLiveBlocks = [];
  let latestTodoResult = null;
  const committedBlocks = [];
  const committedTurns = [];
  const toolProgress = new Map();
  const updates = createStreamUpdates(50, () => {
    const committedToolIds = new Set(
      committedBlocks.filter((block) => block.type === 'toolCall').map((block) => block.id),
    );
    const liveTail = [];
    for (const block of latestLiveBlocks) {
      if (block.type === 'toolCall') {
        if (!committedToolIds.has(block.id)) {
          liveTail.push(toolProgress.get(block.id) || { ...block, status: 'running' });
        }
      } else {
        liveTail.push(block);
      }
    }
    const content = [...committedBlocks, ...liveTail];
    onTranscriptUpdate?.([
      { role: 'user', content: [{ type: 'text', text: prompt }] },
      { role: 'assistant', content },
      ...(latestTodoResult ? [latestTodoResult] : []),
    ]);
  });

  const committedAssistantKeys = new Set();
  const commitAssistantMessage = (message) => {
    const blocks = normalizeAssistantBlocks(message?.content);
    if (!blocks.length) return;
    const dedupeKey = Number.isFinite(message?.timestamp)
      ? `${message.timestamp}:${blocks.length}:${blocks[0].type}:${blocks[0].id || blocks[0].thinking?.slice(0, 24) || blocks[0].text?.slice(0, 24) || ''}`
      : '';
    if (dedupeKey && committedAssistantKeys.has(dedupeKey)) return;
    if (dedupeKey) committedAssistantKeys.add(dedupeKey);
    const turnBlocks = [];
    for (const block of blocks) {
      if (block.type === 'toolCall') {
        const tracked = toolProgress.get(block.id) || { ...block, status: 'running' };
        tracked.arguments = block.arguments;
        toolProgress.set(block.id, tracked);
        if (!committedBlocks.includes(tracked)) committedBlocks.push(tracked);
        turnBlocks.push(tracked);
      } else {
        committedBlocks.push(block);
        turnBlocks.push(block);
      }
    }
    if (turnBlocks.length > 0) committedTurns.push(turnBlocks);
    latestLiveBlocks = [];
    updates.schedule();
  };

  if (typeof onTranscriptUpdate === 'function' && typeof subscribeConversation === 'function') {
    try {
      await subscribeConversation(sessionPublicId, watchOwner, (event) => {
        if (!event || signal?.aborted) return;
        if (event.type === 'assistant.completed') {
          if (event.payload?.message?.role === 'assistant') {
            commitAssistantMessage(event.payload.message);
          }
          return;
        }
        if (event.type === 'transcript.appended') {
          for (const result of event.payload?.messages || []) {
            if (result.role === 'assistant') {
              commitAssistantMessage(result);
              continue;
            }
            if (result.role !== 'toolResult') continue;
            if (result.toolName === 'todo' && result.details && Array.isArray(result.details.tasks)) {
              latestTodoResult = {
                role: 'toolResult',
                toolCallId: result.toolCallId || '',
                toolName: 'todo',
                details: result.details,
              };
            }
            const tool = toolProgress.get(result.toolCallId);
            if (tool) {
              const text = normalizeAssistantBlocks(result.content).filter((block) => block.type === 'text').at(-1)?.text;
              tool.status = result.isError ? 'failed' : 'completed';
              if (text) tool.output = text.slice(-2000);
              const patch = extractToolResultPatch(result);
              if (patch) tool.patch = patch;
            }
            updates.schedule();
          }
          return;
        }
        const msg = event.type === 'assistant.updated'
          ? event.payload?.message
          : event.payload?.message?.role === 'assistant'
            ? event.payload.message
            : null;
        if (!msg || msg.role !== 'assistant') return;
        const blocks = normalizeAssistantBlocks(msg.content);
        if (!blocks.length) return;
        latestLiveBlocks = blocks;
        for (const block of blocks) {
          if (block.type === 'toolCall' && !toolProgress.has(block.id)) {
            toolProgress.set(block.id, { ...block, status: 'running' });
            if (toolProgress.size > 400) toolProgress.delete(toolProgress.keys().next().value);
          } else if (block.type === 'toolCall') {
            toolProgress.get(block.id).arguments = block.arguments;
          }
        }
        updates.schedule();
      });
      watching = true;
    } catch (watchErr) {
      watching = false;
      try {
        require('../../../logs/index.cjs').getAppLogger().warn('team', 'team.pi_studio_watch_failed', 'Failed to subscribe to live Weave conversation stream', {
          meta: { sessionPublicId, error: String(watchErr?.message || watchErr || '') },
        });
      } catch { /* best effort */ }
    }
  }

  const botSessionEntry = bot?.id ? { sessionId: sessionPublicId, cwd: worktreeInfo.cwd } : null;
  if (botSessionEntry) {
    let set = activeBotSessions.get(bot.id);
    if (!set) {
      set = new Set();
      activeBotSessions.set(bot.id, set);
    }
    set.add(botSessionEntry);
  }

  try {
    const previous = await storage.submissionByRequest(conversation.id, run.id, context);
    if (!previous || !['done', 'unanswered'].includes(previous.status)) signal.throwIfAborted();

    const boardOpenUI = !isEphemeral && Boolean(getTeamSettings().boardAutoDraw);
    const submissionId = previous?.id ?? Number((await submitConversation({
      id: sessionPublicId,
      text: prompt,
      ...(Array.isArray(mentions) && mentions.length ? { mentions } : {}),
      ...(Array.isArray(userImages) && userImages.length ? { images: userImages } : {}),
      requestId: run.id,
      whenBusy: 'reject',
    }, { signal, executionRoleId: bot.roleId || '', fileAccess: task.fileAccess, boardOpenUI })).submissionId);

    let settled = previous;
    if (!settled || !['done', 'unanswered'].includes(settled.status)) {
      const submission = await harness.submission(submissionId, context);
      if (!submission) throw new Error('找不到本次任务的 Durable 执行记录');
      settled = await submission.wait(waiting);
    }

    if (settled.status !== 'done') {
      if (settled.reason === 'aborted') {
        return { status: 'stopped', summary: '任务已手动停止', conversationId: sessionPublicId, engineSessionId: sessionPublicId };
      }
      throw new Error(submissionFailure(settled.detail, `执行未完成（${settled.reason}）`));
    }

    if (!signal.aborted) await conversation.waitForIdle(waiting);
    const receipt = await storage.entry(conversation.id, settled.answer, context);
    const modelEntries = Array.isArray(receipt?.entry?.model) ? receipt.entry.model : [];
    const assistantMessages = modelEntries.filter((message) => message?.role === 'assistant');
    for (const entry of modelEntries) {
      if (entry?.role !== 'toolResult') continue;
      if (entry.toolName === 'todo' && entry.details && Array.isArray(entry.details.tasks)) {
        latestTodoResult = {
          role: 'toolResult',
          toolCallId: entry.toolCallId || '',
          toolName: 'todo',
          details: entry.details,
        };
      }
      if (entry.toolCallId) {
        const text = normalizeAssistantBlocks(entry.content).filter((block) => block.type === 'text').at(-1)?.text;
        const patch = extractToolResultPatch(entry);
        const existing = toolProgress.get(entry.toolCallId);
        if (existing) {
          existing.status = entry.isError ? 'failed' : 'completed';
          if (text && !existing.output) existing.output = text.slice(-2000);
          if (patch && !existing.patch) existing.patch = patch;
        } else {
          toolProgress.set(entry.toolCallId, {
            status: entry.isError ? 'failed' : 'completed',
            ...(text ? { output: text.slice(-2000) } : {}),
            ...(patch ? { patch } : {}),
          });
        }
      }
    }
    const answer = assistantMessages.at(-1);
    if (answer?.stopReason === 'error') {
      throw new Error(submissionFailure(answer.errorMessage, '模型请求失败'));
    }
    if (answer?.stopReason === 'aborted') {
      return { status: 'stopped', summary: '任务已手动停止', conversationId: sessionPublicId, engineSessionId: sessionPublicId };
    }

    // Collect full thinking, toolCall, and text blocks across all assistant turns in this submission.
    const combinedBlocks = [];
    for (const msg of assistantMessages) {
      combinedBlocks.push(...normalizeAssistantBlocks(msg.content));
    }
    const finalBlocks = assembleFinalTranscriptBlocks({
      committedTurns,
      combinedBlocks,
      latestLiveBlocks,
      toolProgress,
    });
    const text = finalBlocks
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n\n')
      .trim();

    const usage = answer?.usage || {};
    const tokens = Number(usage.totalTokens || (Number(usage.input || 0) + Number(usage.output || 0)) || 0);
    const costUsd = Number(usage.cost?.total || 0);

    return {
      status: 'completed',
      summary: text || '任务已完成',
      // The chosen default can change before a historical answer is redrawn.
      modelRef: answer?.provider && answer?.model ? answer.provider + '/' + answer.model : modelRef,
      tokens,
      costUsd,
      conversationId: sessionPublicId,
      engineSessionId: sessionPublicId,
      transcript: [
        { role: 'user', content: [{ type: 'text', text: prompt }] },
        { role: 'assistant', content: finalBlocks },
        ...(latestTodoResult ? [latestTodoResult] : []),
      ],
    };
  } finally {
    if (botSessionEntry && bot?.id) {
      const set = activeBotSessions.get(bot.id);
      if (set) {
        set.delete(botSessionEntry);
        if (set.size === 0) activeBotSessions.delete(bot.id);
      }
    }
    if (watching && typeof stopConversationWatch === 'function') {
      await stopConversationWatch(sessionPublicId, watchOwner).catch(() => {});
    }
    updates.flush();
    try {
      await conversation.abort(context, { background: true });
    } finally {
      for (const id of studio.ownedConversationIds([conversation.id])) {
        endBrowserSession(id);
        await releaseProviderSession(runtime, id);
      }
    }
  }
}

function enrichToolBlock(block, toolProgress) {
  if (block.type === 'toolCall' && toolProgress && toolProgress.has(block.id)) {
    return { ...block, ...toolProgress.get(block.id) };
  }
  return block;
}

function turnsMatchTail(turnBlocks, combinedBlocks) {
  if (!Array.isArray(turnBlocks) || !Array.isArray(combinedBlocks) || turnBlocks.length === 0 || combinedBlocks.length === 0) {
    return false;
  }
  const turnToolIds = turnBlocks.filter((b) => b.type === 'toolCall').map((b) => b.id);
  const combinedToolIds = combinedBlocks.filter((b) => b.type === 'toolCall').map((b) => b.id);
  if (turnToolIds.length !== combinedToolIds.length || turnToolIds.some((id, idx) => id !== combinedToolIds[idx])) {
    return false;
  }
  const turnText = turnBlocks.filter((b) => b.type === 'text').map((b) => b.text.trim()).join('\n\n');
  const combinedText = combinedBlocks.filter((b) => b.type === 'text').map((b) => b.text.trim()).join('\n\n');
  if (turnText && combinedText) return turnText === combinedText;
  const turnThink = turnBlocks.filter((b) => b.type === 'thinking').map((b) => b.thinking.trim()).join('\n\n');
  const combinedThink = combinedBlocks.filter((b) => b.type === 'thinking').map((b) => b.thinking.trim()).join('\n\n');
  return Boolean(turnThink && turnThink === combinedThink);
}

/**
 * Reconstruct chronological assistant blocks across a multi-step Durable submission.
 * `storage.entry(settled.answer)` only carries the final assistant entry, so earlier
 * tool calls must stay in their original pre-answer position rather than being appended
 * after the final reply text.
 */
function assembleFinalTranscriptBlocks({ committedTurns = [], combinedBlocks = [], latestLiveBlocks = [], toolProgress = new Map() }) {
  let ordered;
  if (committedTurns.length > 0) {
    const turns = committedTurns.slice();
    if (combinedBlocks.length > 0) {
      if (turnsMatchTail(turns[turns.length - 1], combinedBlocks)) {
        turns[turns.length - 1] = combinedBlocks;
      } else {
        turns.push(combinedBlocks);
      }
    }
    ordered = turns.flat().map((block) => enrichToolBlock(block, toolProgress));
  } else {
    const base = combinedBlocks.length > 0 ? combinedBlocks : latestLiveBlocks;
    ordered = base.map((block) => enrichToolBlock(block, toolProgress));
  }

  const seenTools = new Set(ordered.filter((block) => block.type === 'toolCall').map((block) => block.id));
  const missingTools = [];
  for (const tool of toolProgress.values()) {
    if (!seenTools.has(tool.id)) missingTools.push(tool);
  }
  // Missing tools from toolProgress belong to earlier turns before settled.answer, never after final text.
  return missingTools.length > 0 ? [...missingTools, ...ordered] : ordered;
}

module.exports = {
  applyPiStudioBotPermissionMode,
  assembleFinalTranscriptBlocks,
  submissionFailure,
  executePiStudioAdapter,
  updateActivePiStudioPermissionMode,
};
