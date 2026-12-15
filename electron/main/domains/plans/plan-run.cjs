const fs = require('node:fs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  isPlanRunLockedForReview,
  listPlanRunActions,
  reconcileInterruptedPlanRuns,
} = require('./plan-action-audit.cjs');
const {
  collectRunArtifacts,
  ensurePlanRunDirectories,
  ensurePlanWorkdir,
  isManagedPlanPath,
  summarizeReport,
  writeRunDeliverables,
} = require('./plan-storage.cjs');
const { createConversation, submitConversation } = require('../../runtime/conversations.cjs');
const { getDurableRuntime } = require('../../runtime/durable-runtime.cjs');
const { releaseProviderSession } = require('../../runtime/provider-session.cjs');
const { endBrowserSession } = require('../browser/index.cjs');

function parseSnapshot(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); }
  catch { return null; }
}

async function extractToolMutations(storage, conversationId, context) {
  const mutations = [];
  if (!storage?.scanEntries) return mutations;
  let cursor;
  do {
    const page = await storage.scanEntries({ conversationId, order: 'ascending' }, 128, cursor, context);
    for (const item of page.items || []) {
      const messages = item.entry?.model;
      if (!Array.isArray(messages)) continue;
      for (const message of messages) {
        if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue;
        for (const block of message.content) {
          if (block?.type !== 'toolCall') continue;
          const toolName = String(block.name || '').toLowerCase();
          if (toolName !== 'write' && toolName !== 'edit') continue;
          const targetPath = block.arguments?.path;
          if (typeof targetPath === 'string' && targetPath.trim()) {
            mutations.push({
              path: targetPath.trim(),
              kind: toolName === 'write' ? 'created' : 'modified',
            });
          }
        }
      }
    }
    cursor = page.next;
  } while (cursor);
  return mutations;
}

function buildRunPrompt(prompt, outputDir, { scheduled = false } = {}) {
  if (!outputDir) return prompt;
  return [
    '[计划运行环境]',
    `- 本次产出文件目录：${outputDir}`,
    '- 如任务需要生成报告、数据、草稿或其它文件，请直接写入上述目录。',
    ...(scheduled
      ? ['- 若无人值守策略拦截了外部发送或写入，请在上述目录生成可审阅的草稿文件并在报告中注明待人工确认。']
      : []),
    '',
    prompt,
  ].join('\n');
}

/** One archived project/managed chat per occurrence. A stable request ID also covers a crash after admission. */
async function executePlanRun(run, { signal, bindSession, storageRoot } = {}) {
  const storageOpts = storageRoot ? { root: storageRoot } : undefined;
  const planBucketId = run.plan_id || run.id;
  let workdir = run.workdir || run.workspace || '';
  if (!workdir || isManagedPlanPath(workdir, storageOpts)) {
    workdir = ensurePlanWorkdir(planBucketId, storageOpts);
  } else {
    const stat = fs.statSync(workdir, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) {
      throw new Error('工作目录不存在，请重新指定工作目录');
    }
  }

  const runDirs = ensurePlanRunDirectories(planBucketId, run.id, storageOpts);
  const effectiveOutputDir = run.output_dir || runDirs.filesDir;
  if (run.output_dir) {
    fs.mkdirSync(run.output_dir, { recursive: true });
  }

  const runtime = await getDurableRuntime();
  const { context, harness, storage } = runtime;
  const { withAbortSignal } = await import('@earendil-works/chord/context');
  const waiting = withAbortSignal(signal, context);
  const studio = getStudioDatabase();
  const sessionId = run.id;
  let row = studio.getConversation(sessionId);
  if (!row) {
    signal.throwIfAborted();
    if (run.session_id) throw new Error('本次运行的会话已被删除');
    await createConversation(
      { cwd: workdir, title: run.name, ...(run.model_ref ? { modelRef: run.model_ref } : {}) },
      { scheduledRunId: sessionId },
    );
    row = studio.getConversation(sessionId);
  }
  if (!row) throw new Error('计划会话不存在');
  const conversation = await harness.conversation(Number(row.id), context);
  if (!conversation) throw new Error('计划会话不存在');

  const configSnapshot = parseSnapshot(run.config_snapshot);
  const startedAt = Number(run.started_at || Date.now());
  let finalStatus = 'failed';
  let finalDetail = '';
  let finalReport = '';
  let modelRef = run.model_ref || '';

  try {
    bindSession(sessionId);
    studio.db.prepare("UPDATE weave_plan_runs SET run_dir = ? WHERE id = ? AND run_dir = ''").run(runDirs.runDir, run.id);
    reconcileInterruptedPlanRuns(studio, { runId: run.id });
    // Recover using the Durable receipt before deciding whether to submit. This
    // also lets a completed run publish its actual outcome after an unclean exit.
    const previous = await storage.submissionByRequest(conversation.id, run.id, context);
    if (!previous || !['done', 'unanswered'].includes(previous.status)) signal.throwIfAborted();
    const id = previous?.id ?? Number((await submitConversation({
      id: sessionId,
      text: buildRunPrompt(run.prompt, effectiveOutputDir, { scheduled: run.trigger === 'scheduled' }),
      requestId: run.id,
      whenBusy: 'reject',
    }, { signal })).submissionId);
    let settled = previous;
    if (!settled || !['done', 'unanswered'].includes(settled.status)) {
      const submission = await harness.submission(id, context);
      if (!submission) throw new Error('找不到本次运行的执行记录');
      settled = await submission.wait(waiting);
    }
    if (settled.status !== 'done') {
      if (settled.reason === 'aborted') {
        finalStatus = 'cancelled';
        finalDetail = '执行已停止';
        return { status: finalStatus, detail: finalDetail, runDir: runDirs.runDir };
      }
      throw new Error(typeof settled.detail?.message === 'string' ? settled.detail.message : `执行未完成（${settled.reason}）`);
    }
    // Allow foreground completion hooks to settle before closing owned background work.
    if (!signal.aborted) await conversation.waitForIdle(waiting);
    const receipt = await storage.entry(conversation.id, settled.answer, context);
    const answer = receipt?.entry.model?.findLast(message => message.role === 'assistant');
    if (answer?.provider && answer?.model) {
      modelRef = `${answer.provider}/${answer.model}`;
    }
    if (answer?.stopReason === 'error') throw new Error(answer.errorMessage || '模型请求失败');
    if (answer?.stopReason === 'aborted') {
      finalStatus = 'cancelled';
      finalDetail = '执行已停止';
      return { status: finalStatus, detail: finalDetail, runDir: runDirs.runDir };
    }
    const text = typeof answer?.content === 'string' ? answer.content
      : answer?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n') || '';
    const lockedForReview = isPlanRunLockedForReview(studio, run.id);
    const actions = listPlanRunActions(studio, run.id);
    const policyBlockedCount = Number(
      studio.db.prepare('SELECT policy_blocked_count FROM weave_plan_runs WHERE id = ?').get(run.id)?.policy_blocked_count || 0,
    );
    finalStatus = lockedForReview ? 'needs_review' : 'succeeded';
    finalReport = text;
    finalDetail = lockedForReview
      ? (text ? `【待核对】本次运行存在未确认或中断的外部动作，请人工核对。\n\n${text}` : '本次运行存在未确认或中断的外部动作，请人工核对。')
      : text;
    const toolMutations = await extractToolMutations(storage, conversation.id, context);
    const artifacts = collectRunArtifacts({
      workdir,
      outputDir: effectiveOutputDir,
      startedAt,
      toolMutations,
    });
    const reportSummary = summarizeReport(text);
    writeRunDeliverables(runDirs.runDir, {
      report: text,
      meta: {
        version: 1,
        runId: run.id,
        planId: run.plan_id ?? null,
        sessionId,
        name: run.name,
        trigger: run.trigger,
        status: finalStatus,
        needsReview: lockedForReview,
        policyBlockedCount,
        actions,
        dueAt: run.due_at,
        queuedAt: run.queued_at,
        startedAt,
        finishedAt: Date.now(),
        modelRef,
        workdir,
        outputDir: effectiveOutputDir,
        prompt: run.prompt,
        configSnapshot,
        artifacts,
        reportSummary,
      },
    });
    return {
      status: finalStatus,
      detail: finalDetail,
      reportSummary,
      artifacts,
      modelRef,
      runDir: runDirs.runDir,
      needsReview: lockedForReview,
      policyBlockedCount,
      actions,
    };
  } catch (error) {
    finalDetail = error?.message || '计划执行失败';
    const lockedForReview = isPlanRunLockedForReview(studio, run.id);
    const actions = listPlanRunActions(studio, run.id);
    writeRunDeliverables(runDirs.runDir, {
      report: finalReport,
      meta: {
        version: 1,
        runId: run.id,
        planId: run.plan_id ?? null,
        sessionId,
        name: run.name,
        trigger: run.trigger,
        status: lockedForReview ? 'needs_review' : (signal?.aborted ? 'cancelled' : 'failed'),
        needsReview: lockedForReview,
        actions,
        dueAt: run.due_at,
        queuedAt: run.queued_at,
        startedAt,
        finishedAt: Date.now(),
        modelRef,
        workdir,
        outputDir: effectiveOutputDir,
        prompt: run.prompt,
        configSnapshot,
        error: finalDetail,
        artifacts: [],
      },
    });
    throw error;
  } finally {
    // Wait for cancellation, including owned background tools, before freeing a slot.
    // Keep Durable's transcript on disk for the run history and later review.
    try { await conversation.abort(context, { background: true }); }
    finally {
      for (const id of studio.ownedConversationIds([conversation.id])) {
        endBrowserSession(id);
        await releaseProviderSession(runtime, id);
      }
    }
  }
}

module.exports = { buildRunPrompt, executePlanRun };
