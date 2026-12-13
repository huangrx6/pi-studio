'use strict';

const { getStudioDatabase } = require('../../../../core/studio-db.cjs');
const { createStreamUpdates } = require('../../team-stream-updates.cjs');
const { updateThread } = require('../../team-thread-store.cjs');

/** Map<botId, Set<{ sessionId: string, cwd: string }>> for live mid-turn permission updates. */
const activeBotSessions = new Map();

function applyPiStudioBotPermissionMode(sessionId, cwd, permissionMode) {
  if (!sessionId) return;
  try {
    const { resetPolicy, writeMode } = require('../../../permissions/index.cjs');
    if (permissionMode === 'workspace_auto' && typeof writeMode === 'function') {
      writeMode('smart', { scope: 'session', cwd, sessionId });
    } else if (permissionMode === 'full_auto' && typeof writeMode === 'function') {
      writeMode('full', { scope: 'session', cwd, sessionId });
    } else if (typeof resetPolicy === 'function') {
      resetPolicy({ scope: 'session', cwd, sessionId });
    }
  } catch {
    // Best-effort: permissions domain may be unavailable in minimal unit tests.
  }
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

function normalizeAssistantBlocks(content) {
  if (typeof content === 'string') {
    return content.trim() ? [{ type: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'thinking' && !block.redacted && typeof block.thinking === 'string' && block.thinking.trim()) {
      blocks.push({ type: 'thinking', thinking: block.thinking.slice(-64_000) });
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
 * Native Pi Studio (Pi Durable) engine adapter.
 * Reuses Studio's Durable Harness, live event watch streaming, conversation persistence, and provider cleanup.
 */
async function executePiStudioAdapter({ task, bot, run, worktreeInfo, prompt, signal, onTranscriptUpdate }) {
  const {
    configureConversation,
    createConversation,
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
  const requestedReasoning = String(bot.engineReasoning || 'default').trim() || 'default';
  const isEphemeral = Boolean(task.ephemeral || run?.ephemeral);
  const sessionPublicId = task.conversationId || (isEphemeral ? `team-chat-${task.id}` : `team-task-${task.id}`);
  let row = studio.getConversation(sessionPublicId);
  const createdNew = !row;
  if (!row) {
    signal.throwIfAborted();
    await createConversation(
      {
        cwd: worktreeInfo.cwd,
        title: isEphemeral ? `[群聊] ${task.title}` : `[团队 #${task.seqNo}] ${task.title}`,
        ...(modelRef ? { modelRef } : {}),
      },
      { scheduledRunId: sessionPublicId },
    );
    row = studio.getConversation(sessionPublicId);
  }
  if (!row) throw new Error('无法创建团队任务执行会话');

  applyPiStudioBotPermissionMode(sessionPublicId, worktreeInfo.cwd, bot.enginePermissionMode || 'cli_default');

  const botSessionEntry = bot?.id ? { sessionId: sessionPublicId, cwd: worktreeInfo.cwd } : null;
  if (botSessionEntry) {
    let set = activeBotSessions.get(bot.id);
    if (!set) {
      set = new Set();
      activeBotSessions.set(bot.id, set);
    }
    set.add(botSessionEntry);
  }

  // Ensure mid-conversation bot model / reasoning switches take effect on reused sessions too.
  if (typeof configureConversation === 'function' && (!createdNew || requestedReasoning !== 'default')) {
    let targetModelRef = modelRef;
    try {
      if (!targetModelRef && !createdNew && typeof modelInfo === 'function') {
        const fallback = await modelInfo(worktreeInfo.cwd);
        targetModelRef = String(fallback?.modelRef || '').trim();
      }
      if (targetModelRef || requestedReasoning !== 'default') {
        await configureConversation({
          id: sessionPublicId,
          ...(targetModelRef ? { modelRef: targetModelRef } : {}),
          thinkingLevel: requestedReasoning,
        });
      }
    } catch {
      if (targetModelRef && requestedReasoning !== 'default') {
        try {
          await configureConversation({ id: sessionPublicId, modelRef: targetModelRef });
        } catch {
          // Best-effort: keep current session model if requested model is unsupported.
        }
      }
    }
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
  const toolProgress = new Map();
  const updates = createStreamUpdates(120, () => {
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

  if (typeof onTranscriptUpdate === 'function' && typeof subscribeConversation === 'function') {
    try {
      await subscribeConversation(sessionPublicId, watchOwner, (event) => {
        if (!event || signal?.aborted) return;
        if (event.type === 'transcript.appended') {
          for (const result of event.payload?.messages || []) {
            if (result.role === 'assistant') {
              const blocks = normalizeAssistantBlocks(result.content);
              for (const block of blocks) {
                if (block.type === 'toolCall') {
                  const tracked = toolProgress.get(block.id) || { ...block, status: 'running' };
                  tracked.arguments = block.arguments;
                  toolProgress.set(block.id, tracked);
                  if (!committedBlocks.includes(tracked)) committedBlocks.push(tracked);
                } else {
                  committedBlocks.push(block);
                }
              }
              latestLiveBlocks = [];
              updates.schedule();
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
    } catch {
      watching = false;
    }
  }

  try {
    const previous = await storage.submissionByRequest(conversation.id, run.id, context);
    if (!previous || !['done', 'unanswered'].includes(previous.status)) signal.throwIfAborted();

    const submissionId = previous?.id ?? Number((await submitConversation({
      id: sessionPublicId,
      text: prompt,
      requestId: run.id,
      whenBusy: 'reject',
    }, { signal })).submissionId);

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
      throw new Error(typeof settled.detail?.message === 'string' ? settled.detail.message : `执行未完成（${settled.reason}）`);
    }

    if (!signal.aborted) await conversation.waitForIdle(waiting);
    const receipt = await storage.entry(conversation.id, settled.answer, context);
    const modelEntries = Array.isArray(receipt?.entry?.model) ? receipt.entry.model : [];
    const assistantMessages = modelEntries.filter((message) => message?.role === 'assistant');
    for (const entry of modelEntries) {
      if (entry?.role === 'toolResult' && entry.toolName === 'todo' && entry.details && Array.isArray(entry.details.tasks)) {
        latestTodoResult = {
          role: 'toolResult',
          toolCallId: entry.toolCallId || '',
          toolName: 'todo',
          details: entry.details,
        };
      }
    }
    const answer = assistantMessages.at(-1);
    if (answer?.stopReason === 'error') {
      throw new Error(answer.errorMessage || '模型请求失败');
    }
    if (answer?.stopReason === 'aborted') {
      return { status: 'stopped', summary: '任务已手动停止', conversationId: sessionPublicId, engineSessionId: sessionPublicId };
    }

    // Collect full thinking, toolCall, and text blocks across all assistant turns in this submission.
    const combinedBlocks = [];
    for (const msg of assistantMessages) {
      combinedBlocks.push(...normalizeAssistantBlocks(msg.content));
    }
    const finalContent = combinedBlocks.length ? combinedBlocks : latestLiveBlocks;
    const finalBlocks = finalContent.map((block) => block.type === 'toolCall' && toolProgress.has(block.id)
      ? { ...block, ...toolProgress.get(block.id) } : block);
    const finalTools = new Set(finalBlocks.filter((block) => block.type === 'toolCall').map((block) => block.id));
    for (const tool of toolProgress.values()) {
      if (!finalTools.has(tool.id)) finalBlocks.push(tool);
    }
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

module.exports = {
  applyPiStudioBotPermissionMode,
  executePiStudioAdapter,
  updateActivePiStudioPermissionMode,
};
