const path = require('node:path');
const { createStreamUpdates } = require('./team-stream-updates.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  createTaskRun,
  getTeamBot,
  getTeamSettings,
  getTeamTask,
  listActiveRoomTasks,
  listTaskRuns,
  listTeamBots,
  listTeamTasks,
  updateTaskRun,
  updateTeamTask,
} = require('./team-store.cjs');
const {
  finalizeTaskWorktree,
  inspectTaskDiff,
  prepareTaskWorktree,
  readWorktreeSetupStatus,
  resolveTaskExecutionCwd,
  runTaskVerification,
} = require('./team-worktree.cjs');
const {
  formatAnnotationsPrompt,
  markSubmittedAnnotationsResolved,
  saveReviewAnnotation,
} = require('./review-annotations.cjs');
const {
  AWAITING_DAG_APPROVAL,
  MAX_AUTO_REVIEW_ROUNDS,
  cancelWaitingEscalationResume,
  extractMentionedBots,
  findOpenTaskEscalations,
  getTasksWaitingForEscalationResume,
  getTaskDagProposal,
  listRoomMessages,
  postEscalation,
  postRoomMessage,
  readQueuedEscalationNote,
  resumeWaitingEscalation,
  updateRoomMessage,
} = require('./team-mailbox.cjs');
const {
  cancelPendingAcpPermission,
  executeWithEngineAdapter,
  registerPendingAcpPermission,
  shutdownAcpSessions,
  shutdownTeamMcpBridge,
} = require('./engines/index.cjs');

const PRIORITY_WEIGHT = { urgent: 0, high: 1, medium: 2, low: 3 };

const activeExecutions = new Map(); // taskId -> { runId, botId, workspace, controller, promise }
const activeReviews = new Map(); // taskId -> { controller, promise }
const activeRoomReplies = new Map(); // messageId -> { roomId, botId, workspace, controller, promise }
const pendingDispatchNotes = new Map(); // taskId -> { extraNote, trigger }
const STREAM_PERSIST_INTERVAL_MS = 150;
const MAX_ROOM_SESSION_CACHE_SIZE = 512;
const listeners = new Set();
let customTaskExecutor = null;
let customAutoReviewer = null;
let customSubagentActiveCounter = null;
let pumping = false;
let pumpAgain = false;

function onTeamStateChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emitTeamChange(payload = {}) {
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch {
      // Listener errors must never destabilize scheduling.
    }
  }
}

function setTeamTaskExecutorForTest(executor) {
  customTaskExecutor = typeof executor === 'function' ? executor : null;
}

function setAutoReviewerForTest(reviewer) {
  customAutoReviewer = typeof reviewer === 'function' ? reviewer : null;
}

function countAutoReviewFixRuns(taskId) {
  const studio = getStudioDatabase();
  const row = studio.db.prepare(
    "SELECT COUNT(*) AS count FROM team_board_task_runs WHERE task_id = ? AND trigger = 'auto_review_fix'",
  ).get(taskId);
  return Number(row?.count || 0);
}

function buildAutoReviewPrompt(task, reviewerBot, diffDetail) {
  return [
    `[Pi Studio 独立自动初审 · 任务 #${task.seqNo}]`,
    `- 你的角色：${reviewerBot.name}（只读代码审阅官 / 主 Agent 审查）`,
    `- 任务标题：${task.title}`,
    ...(task.description ? ['', '[任务需求说明]', task.description] : []),
    ...(task.acceptanceCriteria ? ['', '[验收标准]', task.acceptanceCriteria] : []),
    '',
    '[分支代码差异]',
    '```diff',
    String(diffDetail?.patch || '').slice(0, 32_000),
    '```',
    '',
    '请仅针对真实缺陷、边界漏洞、安全隐患或回归风险给出审阅结论（不要修改任何文件）。',
    '请务必在回复末尾输出一个 JSON 代码块，格式如下：',
    '```json',
    '{',
    '  "verdict": "approved" | "changes_requested",',
    '  "summary": "一句简洁的总体审阅结论",',
    '  "notes": [',
    '    {',
    '      "filePath": "相对文件路径",',
    '      "startLine": 12,',
    '      "severity": "must_fix" | "suggestion",',
    '      "body": "具体问题描述与修复建议"',
    '    }',
    '  ]',
    '}',
    '```',
  ].join('\n');
}

function parseAutoReviewOutput(rawText) {
  const text = String(rawText || '').trim();

  const jsonFenceMatches = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  const candidates = jsonFenceMatches.map((m) => m[1].trim()).reverse();
  candidates.push(text);
  const braceStart = text.indexOf('{');
  const braceEnd = text.lastIndexOf('}');
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(text.slice(braceStart, braceEnd + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && ['approved', 'changes_requested'].includes(parsed.verdict)) {
        const notes = Array.isArray(parsed.notes)
          ? parsed.notes
            .filter((n) => n && typeof n.body === 'string' && n.body.trim())
            .map((n) => ({
              filePath: typeof n.filePath === 'string' ? n.filePath.trim() : '',
              side: n.side === 'left' ? 'left' : 'right',
              startLine: Number.isFinite(Number(n.startLine)) && Number(n.startLine) > 0 ? Number(n.startLine) : undefined,
              endLine: Number.isFinite(Number(n.endLine)) && Number(n.endLine) > 0 ? Number(n.endLine) : undefined,
              codeSnippet: typeof n.codeSnippet === 'string' ? n.codeSnippet : '',
              severity: ['must_fix', 'suggestion', 'nit'].includes(n.severity) ? n.severity : 'suggestion',
              body: n.body.trim(),
            }))
          : [];
        const verdict = parsed.verdict === 'changes_requested' || notes.some((n) => n.severity === 'must_fix')
          ? 'changes_requested'
          : 'approved';
        const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim()
          : (verdict === 'approved' ? '自动审查通过，未发现阻塞性缺陷。' : '审阅成员要求修改后再验收。');
        return { verdict, summary, notes };
      }
    } catch {
      // Try next candidate.
    }
  }

  throw new Error('审阅成员未返回有效的审查结论，请重新审查或人工验收。');
}

async function runAutoReviewWithEngine({ task, reviewerBot, prompt, signal }) {
  const runner = customTaskExecutor || executeWithEngineAdapter;
  const controller = new AbortController();
  const effectiveSignal = signal || controller.signal;
  const target = resolveTaskExecutionCwd(task);
  if (task.worktreeId && !target.isolated) throw new Error('本轮任务工作树不可用，无法核对变更。');
  const outcome = await runner({
    task: {
      ...task,
      id: `auto-review-${task.id}-${Date.now()}`,
      conversationId: '',
      engineSessionId: '',
      ephemeral: true,
    },
    bot: {
      ...reviewerBot,
      enableTeamMcp: false,
      enginePermissionMode: 'cli_default',
    },
    run: {
      id: `review-run-${Date.now()}`,
      runNo: 1,
      ephemeral: true,
    },
    worktreeInfo: {
      isolated: target.isolated,
      cwd: target.cwd,
      worktreePath: target.cwd,
      branchName: task.branchName || '',
      baseBranch: task.baseBranch || '',
      port: 0,
    },
    prompt,
    signal: effectiveSignal,
    onTeamChange: emitTeamChange,
  });
  effectiveSignal.throwIfAborted();
  const replyState = extractReplyStateFromTranscript(outcome?.transcript);
  const raw = replyState.text || String(outcome?.summary || '').trim();
  return parseAutoReviewOutput(raw);
}

function setSubagentActiveCounterForTest(counter) {
  customSubagentActiveCounter = typeof counter === 'function' ? counter : null;
}

function countActiveSubagents() {
  if (customSubagentActiveCounter) return Math.max(0, Number(customSubagentActiveCounter()) || 0);
  return 0;
}

function buildTeamTaskPrompt(task, bot, worktreeInfo, extraNote = '') {
  const lines = [
    `[Pi Studio 团队任务 #${task.seqNo}]`,
    `- 你的角色：${bot.name}${bot.title ? `（${bot.title}）` : ''} [${bot.roleKind}]`,
    `- 任务标题：${task.title}`,
    `- 执行工作目录：${worktreeInfo.cwd}`,
    ...(worktreeInfo.isolated && worktreeInfo.branchName
      ? [`- 隔离工作树分支：${worktreeInfo.branchName}（基于 ${worktreeInfo.baseBranch || 'HEAD'}）`]
      : ['- 工作区模式：共享当前项目目录']),
  ];
  if (bot.description) lines.push(`- 角色职责：${bot.description}`);
  if (bot.instructions) {
    lines.push('', '[角色指令]', bot.instructions);
  }
  if (task.description) {
    lines.push('', '[任务需求说明]', task.description);
  }
  if (task.acceptanceCriteria) {
    lines.push('', '[验收标准]', task.acceptanceCriteria);
  }
  if (extraNote) {
    lines.push('', '[本轮补充指示]', extraNote);
  }
  if (task.requirePlanApproval) {
    lines.push(
      '',
      '[规划交付要求]',
      '1. 当前为只读规划任务（/plan）：严禁直接修改任何业务代码文件，只需阅读代码并设计实施方案。',
      '2. 调研完成后请调用 team_propose_dag 工具提交结构化子任务依赖图，等待人类审批后再由子任务在隔离 Worktree 中编码落地。',
    );
  } else {
    lines.push(
      '',
      '[交付要求]',
      '1. 仅在当前任务工作目录内完成修改并尽量运行相关验证检查。',
      '2. 完成后输出简洁清晰的交付摘要（修改了哪些文件、核心改动点、验证结果与潜在风险）。',
    );
  }
  return lines.join('\n');
}

function listAllQueuedTasks() {
  const studio = getStudioDatabase();
  const workspaces = studio.db.prepare(
    "SELECT DISTINCT workspace FROM team_board_tasks WHERE status = 'queued'",
  ).all().map((row) => row.workspace);
  const queued = [];
  for (const workspace of workspaces) {
    for (const task of listTeamTasks(workspace, { status: 'queued' })) {
      queued.push(task);
    }
  }
  return queued.sort((a, b) => {
    const pa = PRIORITY_WEIGHT[a.priority] ?? 2;
    const pb = PRIORITY_WEIGHT[b.priority] ?? 2;
    if (pa !== pb) return pa - pb;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.createdAt - b.createdAt;
  });
}

function activeCountForBot(botId) {
  let count = 0;
  for (const exec of activeExecutions.values()) {
    if (exec.botId === botId) count += 1;
  }
  return count;
}

function listRoomTasksWithProgress(roomId) {
  return listActiveRoomTasks(roomId).map((task) => ({
    ...task,
    preview: task.status === 'in_progress' ? activeExecutions.get(task.id)?.preview || '' : '',
  }));
}

function taskProgressPreview(transcript) {
  const { text, thinking, toolCalls } = extractReplyStateFromTranscript(transcript);
  const tool = toolCalls.at(-1);
  const progress = text || (tool && [tool.name, tool.output || tool.summary].filter(Boolean).join(' · '))
    || (thinking && `思考摘要 · ${thinking}`) || '';
  return progress.slice(-200).replace(/\s+/g, ' ').trim();
}

function createAcpPermissionHandler({ taskId = '', roomId = '', workspace = '', bot = null, signal = null }) {
  return ({ toolCall, options = [], signal: turnSignal = null, onAllowAllTurn = null } = {}) => {
    const normalizedOptions = Array.isArray(options)
      ? options.map((opt) => ({
          optionId: String(opt?.optionId || ''),
          name: String(opt?.name || opt?.optionId || '确认'),
          kind: String(opt?.kind || ''),
        })).filter((opt) => opt.optionId)
      : [];
    if (signal?.aborted || turnSignal?.aborted) {
      return Promise.resolve({ outcome: { outcome: 'cancelled' } });
    }
    if (!roomId || normalizedOptions.length === 0) {
      const reject = normalizedOptions.find((o) => o.kind === 'reject_once')
        || normalizedOptions.find((o) => o.kind === 'reject_always')
        || null;
      return Promise.resolve(
        reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } },
      );
    }
    const toolTitle = String(toolCall?.title || toolCall?.name || '执行工具操作').trim();
    const botLabel = bot?.name || 'ACP 成员';
    const optionLabels = normalizedOptions.map((o) => o.name);
    const msg = postRoomMessage(roomId, {
      taskId: taskId || '',
      senderType: 'bot',
      senderBotId: bot?.id || '',
      messageKind: 'escalation',
      content: `${botLabel} 请求权限确认：${toolTitle}`,
      payload: {
        kind: 'acp_permission',
        question: `${botLabel} 请求权限确认：${toolTitle}`,
        toolTitle,
        options: optionLabels,
        acpOptions: normalizedOptions,
        botName: botLabel,
        engineId: bot?.engineId || '',
      },
      resolved: false,
    });
    emitTeamChange({ workspace, kind: 'room', id: roomId });
    if (taskId) emitTeamChange({ workspace, kind: 'task', id: taskId });

    return new Promise((resolve) => {
      const cleanupListeners = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (turnSignal) turnSignal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanupListeners();
        cancelPendingAcpPermission(msg.id);
        updateRoomMessage(msg.id, { resolved: true, payload: { reply: '已停止取消', resumeState: 'cancelled' } });
        emitTeamChange({ workspace, kind: 'room', id: roomId });
      };
      if (signal?.aborted || turnSignal?.aborted) {
        onAbort();
        resolve({ outcome: { outcome: 'cancelled' } });
        return;
      }
      registerPendingAcpPermission(msg.id, {
        botId: bot?.id || '',
        options: normalizedOptions,
        onAllowAllTurn,
        onAutoApproved(label) {
          updateRoomMessage(msg.id, {
            resolved: true,
            payload: {
              reply: label || '自动放行',
              repliedAt: Date.now(),
              resumeState: 'live_resumed',
              outcome: 'allow',
            },
          });
          emitTeamChange({ workspace, kind: 'room', id: roomId });
        },
        resolve(decision) {
          cleanupListeners();
          resolve(decision);
        },
      });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      if (turnSignal) turnSignal.addEventListener('abort', onAbort, { once: true });
    });
  };
}

function launchExecution(task, bot, trigger = 'dispatch', extraNote = '') {
  const controller = new AbortController();
  const run = createTaskRun(task.id, {
    trigger,
    botId: bot.id,
    conversationId: task.conversationId || '',
    engineId: bot.engineId || 'pi-studio',
    engineSessionId: task.engineSessionId || '',
    status: 'running',
  });

  updateTeamTask(task.id, {
    status: 'in_progress',
    reviewVerdict: '',
    lastError: '',
  });

  const entry = {
    runId: run.id,
    botId: bot.id,
    engineId: run.engineId,
    workspace: task.workspace,
    controller,
    promise: null,
  };
  activeExecutions.set(task.id, entry);
  emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });

  const startedAt = Date.now();
  const runner = customTaskExecutor || executeWithEngineAdapter;

  let liveMessage = null;
  let lastLive = null;
  if (task.roomId) {
    try {
      liveMessage = postRoomMessage(task.roomId, {
        taskId: task.id,
        senderType: 'bot',
        senderBotId: bot.id,
        messageKind: 'chat',
        content: '正在思考…',
        payload: {
          streaming: true,
          taskRun: true,
          taskId: task.id,
          seqNo: task.seqNo,
          runNo: run.runNo,
          title: task.title,
          trigger,
          startedAt,
          thinking: '',
          toolCalls: [],
          engineId: bot.engineId || 'pi-studio',
        },
      });
      emitTeamChange({ workspace: task.workspace, kind: 'room', id: task.roomId });
    } catch {
      liveMessage = null;
    }
  }

  const finalizeLiveMessage = (content, payload = {}) => {
    if (!liveMessage) return;
    try {
      updateRoomMessage(liveMessage.id, {
        content,
        payload: {
          streaming: false,
          taskRun: true,
          taskId: task.id,
          seqNo: task.seqNo,
          runNo: run.runNo,
          title: task.title,
          engineId: bot.engineId || 'pi-studio',
          ...payload,
        },
      });
      emitTeamChange({ workspace: task.workspace, kind: 'room', id: task.roomId });
    } catch {
      // Room may have been deleted while task was running.
    }
  };

  entry.promise = (async () => {
    let worktreeInfo = null;
    try {
      worktreeInfo = await prepareTaskWorktree(task, bot);
      if (worktreeInfo.isolated) {
        updateTeamTask(task.id, {
          worktreeId: worktreeInfo.worktreeId,
          branchName: worktreeInfo.branchName,
          baseBranch: worktreeInfo.baseBranch,
        });
        emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      }
      const freshTask = getTeamTask(task.id) || task;
      const prompt = buildTeamTaskPrompt(freshTask, bot, worktreeInfo, extraNote);
      const updates = createStreamUpdates(STREAM_PERSIST_INTERVAL_MS, (transcript) => {
        updateTaskRun(run.id, { transcript });
        if (task.roomId) entry.preview = taskProgressPreview(transcript);
        if (liveMessage) {
          const live = extractReplyStateFromTranscript(transcript);
          if (live.text || live.thinking || live.toolCalls.length || live.steps.length || live.todoDetails) {
            const changed = !lastLive
              || live.text !== lastLive.text
              || live.thinking !== lastLive.thinking
              || JSON.stringify(live.steps) !== JSON.stringify(lastLive.steps || [])
              || JSON.stringify(live.todoDetails || null) !== JSON.stringify(lastLive.todoDetails || null);
            if (changed) {
              lastLive = live;
              updateRoomMessage(liveMessage.id, {
                content: live.text || '正在思考…',
                payload: {
                  thinking: live.thinking,
                  toolCalls: live.toolCalls,
                  steps: live.steps,
                  ...(live.todoDetails ? { todoDetails: live.todoDetails } : {}),
                },
              });
              emitTeamChange({
                workspace: task.workspace,
                kind: 'room',
                id: task.roomId,
                messageId: liveMessage.id,
                streaming: true,
              });
            }
          }
        }
        emitTeamChange({
          workspace: task.workspace, kind: 'task', id: task.id, streaming: true,
          ...(task.roomId && { roomId: task.roomId, preview: entry.preview }),
        });
      });
      const outcome = await Promise.resolve().then(() => runner({
        task: freshTask,
        bot,
        run,
        worktreeInfo,
        prompt,
        signal: controller.signal,
        onTeamChange: emitTeamChange,
        onTranscriptUpdate: updates.schedule,
        sessionPoolKey: `task:${freshTask.id}:${bot.id}`,
        onPermissionRequest: createAcpPermissionHandler({
          taskId: freshTask.id,
          roomId: freshTask.roomId,
          workspace: freshTask.workspace,
          bot,
          signal: controller.signal,
        }),
      })).finally(updates.flush);

      const durationMs = Math.max(0, Date.now() - startedAt);
      if (controller.signal.aborted || outcome?.status === 'stopped') {
        await finalizeTaskWorktree(task.id, { status: 'finished' }).catch(() => null);
        updateTaskRun(run.id, {
          status: 'stopped',
          durationMs,
          engineSessionId: outcome?.engineSessionId || freshTask.engineSessionId || '',
          ...(Array.isArray(outcome?.transcript) ? { transcript: outcome.transcript } : {}),
          summary: outcome?.summary || '任务已手动停止',
          finishedAt: Date.now(),
        });
        updateTeamTask(task.id, {
          status: 'backlog',
          lastError: '',
        });
        const stoppedExtracted = outcome?.transcript?.length
          ? extractReplyStateFromTranscript(outcome.transcript)
          : (lastLive || { text: '', thinking: '', toolCalls: [], steps: [] });
        const stoppedTodo = stoppedExtracted.todoDetails || lastLive?.todoDetails || null;
        finalizeLiveMessage(stoppedExtracted.text || lastLive?.text || '任务已手动停止', {
          error: false,
          stopped: true,
          thinking: stoppedExtracted.thinking || lastLive?.thinking || '',
          toolCalls: stoppedExtracted.toolCalls.length ? stoppedExtracted.toolCalls : (lastLive?.toolCalls || []),
          steps: stoppedExtracted.steps?.length ? stoppedExtracted.steps : (lastLive?.steps || []),
          ...(stoppedTodo ? { todoDetails: stoppedTodo } : {}),
          durationMs,
        });
        return;
      }

      const diffDetail = worktreeInfo.isolated
        ? await finalizeTaskWorktree(task.id, { status: 'finished' })
        : null;
      let verifyResult = {};
      try {
        const setupStatus = readWorktreeSetupStatus(task.workspace);
        if (setupStatus.exists && setupStatus.trusted && setupStatus.config.verifyCommand) {
          const verified = await runTaskVerification(task.id);
          verifyResult = verified.summary || {};
        }
      } catch {
        // Verification failure details are persisted on the task.
      }
      if (trigger === 'review_feedback' || trigger === 'auto_review_fix') {
        markSubmittedAnnotationsResolved('team_task', task.id);
      }
      const tokens = Number(outcome?.tokens || 0);
      const costUsd = Number(outcome?.costUsd || 0);
      const nextEngineSessionId = outcome?.engineSessionId || freshTask.engineSessionId || '';
      const finalExtracted = outcome?.transcript?.length
        ? extractReplyStateFromTranscript(outcome.transcript)
        : (lastLive || { text: '', thinking: '', toolCalls: [], steps: [] });
      const finalText = finalExtracted.text || lastLive?.text || String(outcome?.summary || '').trim() || '任务已完成';
      updateTaskRun(run.id, {
        status: 'completed',
        conversationId: outcome?.conversationId || freshTask.conversationId || '',
        engineSessionId: nextEngineSessionId,
        ...(Array.isArray(outcome?.transcript) ? { transcript: outcome.transcript } : {}),
        addedLines: Number(diffDetail?.totalAdded || 0),
        removedLines: Number(diffDetail?.totalRemoved || 0),
        changedFiles: Number(diffDetail?.changedFiles || 0),
        tokens,
        costUsd,
        durationMs,
        summary: outcome?.summary || '已完成',
        verifyResult,
        finishedAt: Date.now(),
      });
      const finalTodo = finalExtracted.todoDetails || lastLive?.todoDetails || null;
      finalizeLiveMessage(finalText, {
        error: false,
        stopped: false,
        thinking: finalExtracted.thinking || lastLive?.thinking || '',
        toolCalls: finalExtracted.toolCalls.length ? finalExtracted.toolCalls : (lastLive?.toolCalls || []),
        steps: finalExtracted.steps?.length ? finalExtracted.steps : (lastLive?.steps || []),
        ...(finalTodo ? { todoDetails: finalTodo } : {}),
        durationMs,
        tokens,
        costUsd,
        changedFiles: Number(diffDetail?.changedFiles || 0),
        addedLines: Number(diffDetail?.totalAdded || 0),
        removedLines: Number(diffDetail?.totalRemoved || 0),
      });
      const latest = getTeamTask(task.id) || freshTask;
      const needsDecision = latest.status === 'blocked' && findOpenTaskEscalations(latest).length > 0;
      const updatedCost = Math.round(((latest.totalCostUsd || 0) + costUsd) * 10_000) / 10_000;
      const updatedTokens = (latest.totalTokens || 0) + tokens;
      updateTeamTask(task.id, {
        engineSessionId: nextEngineSessionId,
        totalTokens: updatedTokens,
        totalCostUsd: updatedCost,
        lastError: needsDecision ? latest.lastError : '',
      });
      if (needsDecision) return;

      if (latest.requirePlanApproval) {
        const plan = getTaskDagProposal(latest, run.runNo);
        updateTeamTask(task.id, plan?.resolved
          ? { status: 'done', reviewVerdict: 'approved' }
          : {
              status: 'blocked',
              reviewVerdict: '',
              lastError: plan ? AWAITING_DAG_APPROVAL : '本次执行未提交审批计划，可重新派发规划任务',
            });
        return;
      }

      // Independent Auto-Review Squad: run read-only Reviewer Bot if configured on the task or enabled globally in Team Orchestration settings.
      const teamSettings = getTeamSettings();
      let reviewerBot = latest.reviewerBotId && latest.reviewerBotId !== bot.id
        ? getTeamBot(latest.reviewerBotId)
        : null;
      if (!reviewerBot && teamSettings.autoReviewOnComplete) {
        const defaultRev = teamSettings.defaultReviewerBotId && teamSettings.defaultReviewerBotId !== bot.id
          ? getTeamBot(teamSettings.defaultReviewerBotId)
          : null;
        reviewerBot = defaultRev
          || listTeamBots().find((candidate) => candidate.id !== bot.id && candidate.roleKind === 'reviewer')
          || null;
      }
      const autoFixCount = countAutoReviewFixRuns(task.id);
      let reviewNote = '';
      if (reviewerBot && diffDetail?.changed) {
        updateTeamTask(task.id, { status: 'auto_reviewing' });
        emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
        try {
          const fullDiff = await inspectTaskDiff(task.id).catch(() => diffDetail);
          const reviewerFn = customAutoReviewer || runAutoReviewWithEngine;
          const reviewOutcome = await reviewerFn({
            task: getTeamTask(task.id) || latest,
            reviewerBot,
            diff: fullDiff,
            prompt: buildAutoReviewPrompt(latest, reviewerBot, fullDiff),
            signal: controller.signal,
          });
          const notes = Array.isArray(reviewOutcome?.notes) ? reviewOutcome.notes : [];
          const savedNotes = [];
          for (const note of notes) {
            if (!note?.body) continue;
            savedNotes.push(saveReviewAnnotation({
              scopeKind: 'team_task',
              scopeId: task.id,
              targetKind: 'diff_line',
              filePath: note.filePath || '',
              side: note.side || 'right',
              startLine: note.startLine,
              endLine: note.endLine,
              codeSnippet: note.codeSnippet || '',
              authorType: 'reviewer_bot',
              authorId: reviewerBot.id,
              severity: note.severity || 'suggestion',
              body: note.body,
              status: 'submitted',
              roundNo: run.runNo,
            }));
          }
          const mustFixes = savedNotes.filter((n) => n.severity === 'must_fix');
          const needsChanges = reviewOutcome.verdict === 'changes_requested' || mustFixes.length > 0;
          reviewNote = `${reviewerBot.name} · ${needsChanges ? '建议修改' : '审查通过'}${reviewOutcome.summary ? `：${reviewOutcome.summary}` : ''}`;
          if (
            needsChanges
            && autoFixCount < MAX_AUTO_REVIEW_ROUNDS
          ) {
            updateTeamTask(task.id, {
              status: 'queued',
              reviewVerdict: 'changes_requested',
            });
            const fixPrompt = formatAnnotationsPrompt(
              mustFixes.length ? mustFixes : savedNotes,
              `自动初审（${reviewerBot.name}）要求修改（第 ${autoFixCount + 1}/${MAX_AUTO_REVIEW_ROUNDS} 轮）。\n${reviewOutcome.summary || ''}`,
            );
            activeExecutions.delete(task.id);
            launchExecution(getTeamTask(task.id), bot, 'auto_review_fix', fixPrompt);
            return;
          }
          updateTeamTask(task.id, {
            status: 'in_review',
            reviewVerdict: needsChanges ? 'changes_requested' : 'approved',
          });
        } catch (error) {
          reviewNote = `自动审查未完成：${error instanceof Error ? error.message : String(error)}`;
          updateTeamTask(task.id, {
            status: 'in_review', reviewVerdict: '', lastError: reviewNote,
          });
        }
      } else {
        updateTeamTask(task.id, { status: 'in_review' });
      }

      if (latest.roomId) {
        postRoomMessage(latest.roomId, {
          taskId: task.id,
          senderType: 'bot',
          senderBotId: bot.id,
          messageKind: 'review_ready',
          content: [`#${latest.seqNo} ${latest.title} 已提交验收（${diffDetail?.changedFiles || 0} 文件，+${diffDetail?.totalAdded || 0} / -${diffDetail?.totalRemoved || 0}）`, reviewNote].filter(Boolean).join('\n'),
          payload: {
            seqNo: latest.seqNo,
            title: latest.title,
            changedFiles: diffDetail?.changedFiles || 0,
            addedLines: diffDetail?.totalAdded || 0,
            removedLines: diffDetail?.totalRemoved || 0,
            reviewNote,
            resultSummary: finalExtracted.text.slice(0, 800),
            hasLiveMessage: Boolean(liveMessage),
            verifyStatus: getTeamTask(task.id)?.verifyStatus || 'none',
          },
          resolved: false,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const durationMs = Math.max(0, Date.now() - startedAt);
      const stopped = controller.signal.aborted;
      if (worktreeInfo?.isolated) {
        await finalizeTaskWorktree(task.id, {
          status: stopped ? 'finished' : 'failed',
          error: stopped ? '' : message,
        }).catch(() => null);
      }
      updateTaskRun(run.id, {
        status: stopped ? 'stopped' : 'failed',
        durationMs,
        error: stopped ? '' : message,
        summary: stopped ? '任务已手动停止' : '',
        finishedAt: Date.now(),
      });
      updateTeamTask(task.id, {
        status: stopped ? 'backlog' : 'blocked',
        lastError: stopped ? '' : message,
      });
      if (liveMessage) {
        finalizeLiveMessage(
          lastLive?.text || (stopped ? '任务已手动停止' : `执行失败：${message}`),
          {
            error: !stopped,
            stopped,
            errorMessage: stopped ? '' : `执行失败：${message}`,
            thinking: lastLive?.thinking || '',
            toolCalls: lastLive?.toolCalls || [],
            steps: lastLive?.steps || [],
            durationMs,
          },
        );
      } else if (task.roomId && !stopped) {
        postRoomMessage(task.roomId, {
          taskId: task.id, senderType: 'bot', senderBotId: bot.id, messageKind: 'task_card',
          content: [task.title, entry.preview, message].filter(Boolean).join('\n'),
          payload: { seqNo: task.seqNo, title: task.title, activity: `执行失败 · ${task.title}` },
        });
      }
    } finally {
      if (activeExecutions.get(task.id) === entry) {
        activeExecutions.delete(task.id);
        if (!controller.signal.aborted) {
          resumeWaitingEscalation(getTeamTask(task.id), dispatchTeamTask);
        }
      }
      emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      void pumpTeamQueue();
    }
  })();

  return entry;
}

async function pumpTeamQueue() {
  if (pumping) {
    pumpAgain = true;
    return;
  }
  pumping = true;
  try {
    do {
      pumpAgain = false;
      const settings = getTeamSettings();
      const queued = listAllQueuedTasks();
      for (const task of queued) {
        if (activeExecutions.size >= settings.maxConcurrentTasks) break;
        if (
          settings.globalConcurrencyCap > 0
          && activeExecutions.size + countActiveSubagents() >= settings.globalConcurrencyCap
        ) {
          break;
        }
        if (activeExecutions.has(task.id)) continue;
        if (task.blockedByOpenIds.length > 0) continue;
        const bot = getTeamBot(task.assigneeBotId);
        if (!bot) continue;
        const botLimit = Math.max(1, Number(bot.runtimeOverrides?.maxConcurrent || 1));
        if (activeCountForBot(bot.id) >= botLimit) continue;
        const pending = pendingDispatchNotes.get(task.id);
        pendingDispatchNotes.delete(task.id);
        const decisionNote = pending ? '' : readQueuedEscalationNote(task);
        const resolvedTrigger = pending?.trigger || (decisionNote ? 'manual_steer' : task.latestRun ? 'review_feedback' : 'dispatch');
        launchExecution(task, bot, resolvedTrigger, pending?.extraNote || decisionNote);
      }
    } while (pumpAgain);
  } finally {
    pumping = false;
  }
}

function dispatchTeamTask(taskId, { botId, extraNote = '', trigger = '', waitForActiveRun = false } = {}) {
  const current = getTeamTask(taskId);
  if (!current) throw new Error('任务不存在');
  if (activeExecutions.has(taskId) || activeReviews.has(taskId) || current.status === 'in_progress' || current.status === 'auto_reviewing') {
    if (waitForActiveRun) return null;
    throw new Error('该任务正在执行中');
  }
  const effectiveBotId = botId || current.assigneeBotId;
  if (!effectiveBotId) throw new Error('请先为任务指派一名 AI 成员');
  const bot = getTeamBot(effectiveBotId);
  if (!bot) throw new Error('指派的 AI 成员不存在');

  // Hard budget circuit breaker before dispatching a new run.
  if (current.budgetUsd && current.totalCostUsd >= current.budgetUsd) {
    const reason = `任务 #${current.seqNo} 已达到单任务预算上限（$${current.budgetUsd}），已自动挂起等待人工追加预算或验收`;
    postEscalation({
      taskId: current.id,
      roomId: current.roomId,
      botId: bot.id,
      question: reason,
      options: ['保留当前改动直接验收', '提高预算上限后继续'],
    });
    emitTeamChange({ workspace: current.workspace, kind: 'task', id: current.id });
    throw new Error(reason);
  }

  const resolvedTrigger = trigger || (current.latestRun ? 'review_feedback' : 'dispatch');
  const updated = updateTeamTask(taskId, {
    assigneeBotId: bot.id,
    status: 'queued',
    lastError: '',
  });
  emitTeamChange({ workspace: updated.workspace, kind: 'task', id: updated.id });

  if (extraNote || trigger) {
    const settings = getTeamSettings();
    const botLimit = Math.max(1, Number(bot.runtimeOverrides?.maxConcurrent || 1));
    const canStartNow = updated.blockedByOpenIds.length === 0
      && activeExecutions.size < settings.maxConcurrentTasks
      && (settings.globalConcurrencyCap === 0 || activeExecutions.size + countActiveSubagents() < settings.globalConcurrencyCap)
      && activeCountForBot(bot.id) < botLimit;
    if (canStartNow) {
      pendingDispatchNotes.delete(taskId);
      launchExecution(updated, bot, resolvedTrigger, extraNote);
      return getTeamTask(taskId);
    }
    pendingDispatchNotes.set(taskId, { extraNote, trigger: resolvedTrigger });
  }
  void pumpTeamQueue();
  return getTeamTask(taskId);
}

function hasPendingRoomDecision(task) {
  return task.status === 'blocked' && (
    task.lastError === AWAITING_DAG_APPROVAL || findOpenTaskEscalations(task).length > 0
  );
}

function canSteerActiveExecution(task, execution) {
  return task.status === 'in_progress'
    && execution?.engineId === 'pi-studio'
    && !execution.controller.signal.aborted
    && task.latestRun?.id === execution.runId
    && task.latestRun.status === 'running'
    && Boolean(task.conversationId && task.latestRun.conversationId === task.conversationId);
}

async function steerTeamTask(taskId, message, expectedRunId) {
  const text = typeof message === 'string' ? message.trim() : '';
  if (!text) throw new Error('请输入纠偏或补充指令');
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');

  const active = activeExecutions.get(taskId);
  if (expectedRunId !== undefined && (!active || active.runId !== expectedRunId)) {
    throw new Error('这轮执行已经结束，请查看最新进度。');
  }
  if (task.status === 'queued') throw new Error('任务仍在排队，可在开始执行后追加指令');
  if (hasPendingRoomDecision(task)) throw new Error('请先在项目群聊处理待决事项');
  if (active || task.status === 'in_progress' || task.status === 'auto_reviewing') {
    if (!canSteerActiveExecution(task, active)) throw new Error('当前执行暂不支持实时纠偏');
    const { conversationPage, submitConversation } = require('../../runtime/conversations.cjs');
    const detail = await conversationPage(task.conversationId, { limit: 1 });
    if (!detail?.running || activeExecutions.get(taskId) !== active || active.controller.signal.aborted) {
      throw new Error('当前会话已暂停或结束，请刷新任务后再试');
    }
    await submitConversation({
      id: task.conversationId,
      text: `[人工实时纠偏]\n${text}`,
      whenBusy: 'steer',
    }, { signal: active.controller.signal });
    emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
    return { mode: 'steered', task: getTeamTask(taskId) };
  }
  if (!task.assigneeBotId) throw new Error('请先为任务指派一名 AI 成员');
  const next = dispatchTeamTask(taskId, { extraNote: text, trigger: 'manual_steer' });
  return { mode: 'dispatched', task: next };
}

async function readTeamTaskTranscript(taskId, { limit = 60 } = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  const execution = activeExecutions.get(task.id);
  const pendingRoomDecision = hasPendingRoomDecision(task);
  if (task.conversationId && (!task.latestRun?.engineId || task.latestRun.engineId === 'pi-studio')) {
    try {
      const { conversationPage } = require('../../runtime/conversations.cjs');
      const detail = await conversationPage(task.conversationId, { limit });
      if (detail) {
        return {
          taskId: task.id,
          conversationId: task.conversationId,
          messages: detail.running && detail.generation?.role === 'assistant'
            ? [...(detail.messages || []), detail.generation] : detail.messages || [],
          running: Boolean(execution) || Boolean(detail.running),
          hasOlder: Boolean(detail.page?.hasOlder),
          activeRunId: execution?.runId || '',
          canSteer: canSteerActiveExecution(task, execution) && Boolean(detail.running),
          pendingRoomDecision,
        };
      }
    } catch {
      // Fall through to persisted external engine transcripts.
    }
  }
  const runs = [...listTaskRuns(task.id)].reverse();
  const messages = [];
  for (const run of runs) {
    const transcript = Array.isArray(run.transcript) ? run.transcript : [];
    messages.push(...transcript);
    if (run.error || (!transcript.length && run.summary)) {
      messages.push({
        role: 'assistant',
        content: [{ type: 'text', text: run.error || run.summary }],
        timestamp: run.finishedAt || run.startedAt,
      });
    }
  }
  return {
    taskId: task.id,
    conversationId: task.conversationId || '',
    messages: messages.slice(-Math.max(1, limit)),
    running: Boolean(execution),
    hasOlder: messages.length > limit,
    activeRunId: execution?.runId || '',
    canSteer: false,
    pendingRoomDecision,
  };
}

async function stopTeamTask(taskId) {
  pendingDispatchNotes.delete(taskId);
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  cancelWaitingEscalationResume(task);
  const activeReview = activeReviews.get(taskId);
  if (activeReview) {
    activeReview.controller.abort();
    await activeReview.promise?.catch(() => {});
  }
  const active = activeExecutions.get(taskId);
  if (active) {
    active.controller.abort();
    await active.promise.catch(() => {});
    return getTeamTask(taskId);
  }
  const latest = getTeamTask(taskId) || task;
  if (latest.status === 'queued' || latest.status === 'in_progress' || latest.status === 'auto_reviewing') {
    const updated = updateTeamTask(taskId, { status: 'backlog', lastError: '' });
    emitTeamChange({ workspace: updated.workspace, kind: 'task', id: updated.id });
    return updated;
  }
  return latest;
}

function recoverTeamTasksOnStartup() {
  const studio = getStudioDatabase();
  const now = Date.now();
  const stuck = studio.db.prepare(
    "SELECT id, workspace FROM team_board_tasks WHERE status IN ('in_progress', 'auto_reviewing')",
  ).all();
  for (const row of stuck) {
    studio.db.prepare(`
      UPDATE team_board_tasks
      SET status = 'blocked',
          last_error = '上次应用退出时任务被中断，可点击重新派发继续执行',
          updated_at = ?
      WHERE id = ?
    `).run(now, row.id);
    studio.db.prepare(`
      UPDATE team_board_task_runs
      SET status = 'stopped', finished_at = COALESCE(finished_at, ?)
      WHERE task_id = ? AND status = 'running'
    `).run(now, row.id);
  }

  // Also clear any project-room bot replies left stuck in `streaming: true` from a crash/quit.
  let recoveredRoomMessages = 0;
  try {
    const streamingRows = studio.db.prepare(
      "SELECT id, content, payload_json FROM team_room_messages WHERE payload_json LIKE '%\"streaming\":true%'",
    ).all();
    for (const row of streamingRows) {
      let payload = {};
      try {
        payload = JSON.parse(row.payload_json || '{}') || {};
      } catch {
        payload = {};
      }
      if (!payload.streaming) continue;
      const nextPayload = { ...payload, streaming: false, error: true, errorMessage: '上次应用退出时回复被中断，可重新 @ 成员继续' };
      const currentText = String(row.content || '').trim();
      const nextContent = !currentText || currentText === '正在思考…'
        ? '上次应用退出时回复被中断，可重新 @ 成员继续'
        : currentText;
      studio.db.prepare(
        'UPDATE team_room_messages SET content = ?, payload_json = ? WHERE id = ?',
      ).run(nextContent, JSON.stringify(nextPayload), row.id);
      recoveredRoomMessages += 1;
    }
  } catch {
    // Ignore if table not present in minimal test DB.
  }

  for (const taskId of getTasksWaitingForEscalationResume()) {
    resumeWaitingEscalation(getTeamTask(taskId), dispatchTeamTask);
  }
  void pumpTeamQueue();
  return { recovered: stuck.length, recoveredRoomMessages };
}

function getMaxRoomRelayDepth() {
  try {
    const val = Number(getTeamSettings().maxRoomRelayDepth);
    if (Number.isFinite(val)) return Math.max(0, Math.min(5, Math.floor(val)));
  } catch {
    // Fallback to default in isolated environments.
  }
  return 2;
}
const roomBotSessionCache = new Map(); // `${roomId}:${botId}` -> engineSessionId

function setRoomBotSessionCache(key, sessionId) {
  if (!key || !sessionId) return;
  if (roomBotSessionCache.has(key)) {
    roomBotSessionCache.delete(key);
  } else if (roomBotSessionCache.size >= MAX_ROOM_SESSION_CACHE_SIZE) {
    const oldestKey = roomBotSessionCache.keys().next().value;
    if (oldestKey !== undefined) roomBotSessionCache.delete(oldestKey);
  }
  roomBotSessionCache.set(key, sessionId);
}

function stopRoomChatRepliesForRoom(roomId) {
  if (!roomId) return 0;
  let stopped = 0;
  for (const [messageId, entry] of activeRoomReplies.entries()) {
    if (entry.roomId === roomId) {
      entry.controller.abort();
      stopped += 1;
    }
  }
  const prefix = `${roomId}:`;
  for (const key of [...roomBotSessionCache.keys()]) {
    if (key.startsWith(prefix)) roomBotSessionCache.delete(key);
  }
  return stopped;
}

function stopRoomChatRepliesForBot(botId) {
  if (!botId) return 0;
  let stopped = 0;
  for (const entry of activeRoomReplies.values()) {
    if (entry.botId === botId) {
      entry.controller.abort();
      stopped += 1;
    }
  }
  const suffix = `:${botId}`;
  for (const key of [...roomBotSessionCache.keys()]) {
    if (key.endsWith(suffix)) roomBotSessionCache.delete(key);
  }
  return stopped;
}

function summarizeToolArguments(args) {
  if (!args || typeof args !== 'object') return '';
  for (const key of ['filePath', 'file_path', 'path', 'command', 'cmd', 'pattern', 'query', 'url', 'message']) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().replace(/\s+/g, ' ').slice(0, 120);
    }
  }
  return '';
}

function cleanToolOutputSnippet(raw) {
  return String(raw || '')
    .replace(/<\/?harness>/gi, '')
    .trim()
    .slice(-2000);
}

function compactToolArguments(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined;
  const out = {};
  let count = 0;
  for (const [key, val] of Object.entries(args)) {
    if (count >= 8) break;
    if (val === undefined || val === null) continue;
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) continue;
      out[key] = trimmed.length > 400 ? `${trimmed.slice(0, 400)}…` : trimmed;
      count += 1;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function extractReplyStateFromTranscript(transcript) {
  if (!Array.isArray(transcript)) return { text: '', thinking: '', toolCalls: [], steps: [], todoDetails: null };
  const textParts = [];
  const thinkingParts = [];
  const toolCalls = [];
  const steps = [];
  const seenTools = new Map();
  const seenStepTools = new Map();
  let thoughtSeq = 0;
  let todoDetails = null;

  for (const item of transcript) {
    if (!item || typeof item !== 'object') continue;
    if (item.role === 'toolResult' && item.toolCallId) {
      const toolId = String(item.toolCallId);
      const existing = seenTools.get(toolId);
      const existingStep = seenStepTools.get(toolId);
      const toolName = String(item.toolName || existing?.name || '').toLowerCase();
      if (toolName === 'todo' && item.details && typeof item.details === 'object' && Array.isArray(item.details.tasks)) {
        todoDetails = item.details;
      }
      if (existing || existingStep) {
        const resultText = typeof item.content === 'string'
          ? item.content
          : Array.isArray(item.content)
            ? item.content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n')
            : '';
        const cleaned = cleanToolOutputSnippet(resultText);
        const nextStatus = item.isError ? 'failed' : 'completed';
        if (existing) {
          if (cleaned) existing.output = cleaned;
          existing.status = nextStatus;
        }
        if (existingStep) {
          if (cleaned) existingStep.output = cleaned;
          existingStep.status = nextStatus;
        }
      }
      continue;
    }
    if (item.role !== 'assistant') continue;
    if (typeof item.content === 'string') {
      if (item.content.trim()) textParts.push(item.content.trim());
    } else if (Array.isArray(item.content)) {
      for (const block of item.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          textParts.push(block.text.trim());
        } else if (block.type === 'thinking' && !block.redacted && typeof block.thinking === 'string' && block.thinking.trim()) {
          const cleanThinking = block.thinking.trim();
          thinkingParts.push(cleanThinking);
          const prevStep = steps[steps.length - 1];
          if (prevStep && prevStep.kind === 'thinking') {
            const combined = `${prevStep.text}\n\n${cleanThinking}`;
            prevStep.text = combined.length > 4_000 ? combined.slice(-4_000) : combined;
          } else {
            thoughtSeq += 1;
            steps.push({
              kind: 'thinking',
              id: typeof block.id === 'string' && block.id ? block.id : `think-${thoughtSeq}`,
              text: cleanThinking.length > 4_000 ? cleanThinking.slice(-4_000) : cleanThinking,
            });
          }
        } else if (block.type === 'toolCall' && typeof block.name === 'string') {
          const id = String(block.id || `${block.name}-${toolCalls.length + 1}`);
          const cleanedOutput = typeof block.output === 'string' ? cleanToolOutputSnippet(block.output) : '';
          const compactArgs = compactToolArguments(block.arguments);
          const toolKind = typeof block.kind === 'string' && block.kind.trim() ? block.kind.trim() : undefined;
          const nextItem = {
            id,
            name: block.name,
            ...(toolKind ? { toolKind } : {}),
            summary: summarizeToolArguments(block.arguments),
            ...(compactArgs ? { arguments: compactArgs } : {}),
            ...(cleanedOutput ? { output: cleanedOutput } : {}),
            status: block.status === 'running' || block.status === 'failed' ? block.status : 'completed',
          };
          if (seenTools.has(id)) {
            const existing = seenTools.get(id);
            Object.assign(existing, nextItem);
          } else {
            seenTools.set(id, nextItem);
            toolCalls.push(nextItem);
          }
          if (seenStepTools.has(id)) {
            const existingStep = seenStepTools.get(id);
            Object.assign(existingStep, nextItem, { kind: 'tool' });
          } else {
            const stepItem = { kind: 'tool', ...nextItem };
            seenStepTools.set(id, stepItem);
            steps.push(stepItem);
          }
        }
      }
    }
  }
  return {
    text: textParts.join('\n\n').trim(),
    thinking: thinkingParts.join('\n\n').trim().slice(-12_000),
    toolCalls: toolCalls.slice(-48),
    steps: steps.slice(-64),
    todoDetails,
  };
}

function findLastRoomBotSessionId(roomId, botId, history = []) {
  const key = `${roomId}:${botId}`;
  const cached = roomBotSessionCache.get(key);
  if (cached) return cached;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const item = history[i];
    if (
      item
      && item.senderType === 'bot'
      && item.senderBotId === botId
      && !item.payload?.error
      && typeof item.payload?.engineSessionId === 'string'
      && item.payload.engineSessionId.trim()
    ) {
      const sid = item.payload.engineSessionId.trim();
      setRoomBotSessionCache(key, sid);
      return sid;
    }
  }
  return '';
}

function buildRoomChatPrompt({ room, bot, roomBots, history, triggerMessage, relayDepth = 0, resumedSession = false }) {
  const botById = new Map((roomBots || []).map((b) => [b.id, b]));
  const roster = (roomBots || [])
    .map((b) => `${b.name}${b.title ? `（${b.title}）` : ''}${b.engineId && b.engineId !== 'pi-studio' ? ` [${b.engineId}]` : ''}`)
    .join('、');
  const isLead = bot.roleKind === 'lead' || bot.id === room.leadBotId;
  const lines = [
    `[Pi Studio 项目协作频道 · #${room.name || '主协作频道'}]`,
    `- 你的角色：${bot.name}${bot.title ? `（${bot.title}）` : ''} [${bot.roleKind || 'worker'}]`,
    `- 项目目录：${room.workspace}`,
    ...(roster ? [`- 在线成员：${roster}`] : []),
  ];
  if (bot.description) lines.push(`- 角色职责：${bot.description}`);
  if (bot.instructions && !resumedSession) {
    lines.push('', '[角色指令]', bot.instructions);
  }

  const recent = (history || [])
    .filter((m) => m && !m.payload?.streaming && m.content && m.id !== triggerMessage.id)
    .slice(resumedSession ? -6 : -10);
  if (recent.length > 0) {
    lines.push('', '[近期频道对话]');
    for (const item of recent) {
      const who = item.senderType === 'human'
        ? '用户'
        : item.senderType === 'system'
          ? '系统'
          : (botById.get(item.senderBotId)?.name || 'AI 成员');
      lines.push(`${who}：${String(item.content).slice(0, 600)}`);
    }
  }

  const triggerAuthor = triggerMessage?.senderType === 'bot'
    ? (botById.get(triggerMessage.senderBotId)?.name || 'AI 队友')
    : '用户';

  lines.push(
    '',
    `[最新消息 · 来自${triggerAuthor}]`,
    String(triggerMessage?.content || ''),
    '',
    '[协作回复要求]',
    '1. 像在真实研发群聊中一样直接、简洁、自然地回应最新消息，使用与用户相同的语言。',
    isLead
      ? '2. 你是本频道主控：小问题直接调研作答；需要某位队友专项协作时直接在回复中 `@成员全名` 交接；若涉及多模块并行改动，请先给出清晰拆解并提示用户一键开启「派发任务」或使用 `/plan` 在隔离 Worktree 中并行执行。'
      : '2. 除非用户明确要求在当前工作区直接修改文件，否则优先完成代码调研、方案分析或审阅意见；大型开发任务在隔离 Worktree 中通过派发任务执行。',
    relayDepth < getMaxRoomRelayDepth()
      ? '3. 仅在确有实质协作需求时用 `@成员全名` 将话筒交给队友，避免无意义寒暄。'
      : '3. 本轮为接力讨论收口轮，请直接给出明确结论，不要再 @ 其他成员触发下一轮。',
  );
  return lines.join('\n');
}

function stopRoomChatReply(messageId) {
  const entry = activeRoomReplies.get(messageId);
  if (!entry) return { ok: true, stopped: false };
  entry.controller.abort();
  return { ok: true, stopped: true };
}

function triggerRoomChatReplies({
  room,
  message,
  targets = [],
  pipelineTargets = [],
  roomBots = [],
  relayDepth = 0,
  turnTriggeredBotIds = null,
} = {}) {
  if (!room?.id || !Array.isArray(targets) || targets.length === 0) return [];
  const history = listRoomMessages(room.id, { limit: 24 });
  const runner = customTaskExecutor || executeWithEngineAdapter;
  const createdPlaceholders = [];
  const triggeredSet = turnTriggeredBotIds instanceof Set ? turnTriggeredBotIds : new Set();
  for (const t of targets) {
    if (t?.id) triggeredSet.add(t.id);
  }

  for (const bot of targets) {
    if (!bot?.id) continue;
    const startedAt = Date.now();
    const existingSessionId = findLastRoomBotSessionId(room.id, bot.id, history);
    const placeholder = postRoomMessage(room.id, {
      senderType: 'bot',
      senderBotId: bot.id,
      messageKind: 'chat',
      content: '正在思考…',
      payload: {
        streaming: true,
        startedAt,
        thinking: '',
        toolCalls: [],
        engineId: bot.engineId || 'pi-studio',
        replyToMessageId: message?.id || '',
        relayDepth,
      },
    });
    createdPlaceholders.push(placeholder);

    const controller = new AbortController();
    const prompt = buildRoomChatPrompt({
      room,
      bot,
      roomBots,
      history,
      triggerMessage: message,
      relayDepth,
      resumedSession: Boolean(existingSessionId),
    });
    const worktreeInfo = {
      isolated: false,
      cwd: room.workspace,
      worktreePath: room.workspace,
      branchName: '',
      baseBranch: '',
      port: 0,
    };
    const makeSyntheticTask = (sessionId) => ({
      id: `room-reply-${placeholder.id}`,
      seqNo: 0,
      workspace: room.workspace,
      roomId: room.id,
      title: room.name || '群聊频道',
      conversationId: bot.engineId === 'pi-studio' && sessionId ? sessionId : '',
      engineSessionId: sessionId || '',
      ephemeral: true,
    });
    const syntheticRun = {
      id: placeholder.id,
      runNo: 1,
      ephemeral: true,
    };
    const chatBot = {
      ...bot,
      enableTeamMcp: false,
    };

    const entry = {
      roomId: room.id,
      botId: bot.id,
      workspace: room.workspace,
      controller,
      promise: null,
    };
    activeRoomReplies.set(placeholder.id, entry);
    emitTeamChange({ workspace: room.workspace, kind: 'room', id: room.id });

    let lastLive = null;
    const runWithSession = async (sessionId, effectivePrompt) => {
      const updates = createStreamUpdates(STREAM_PERSIST_INTERVAL_MS, (transcript) => {
        const live = extractReplyStateFromTranscript(transcript);
        if (!live.text && !live.thinking && !live.toolCalls.length && !live.steps.length && !live.todoDetails) return;
        if (lastLive && live.text === lastLive.text && live.thinking === lastLive.thinking
          && JSON.stringify(live.steps) === JSON.stringify(lastLive.steps || [])
          && JSON.stringify(live.todoDetails || null) === JSON.stringify(lastLive.todoDetails || null)) return;
        lastLive = live;
        updateRoomMessage(placeholder.id, {
          content: live.text || '正在思考…',
          payload: {
            thinking: live.thinking,
            toolCalls: live.toolCalls,
            steps: live.steps,
            ...(live.todoDetails ? { todoDetails: live.todoDetails } : {}),
          },
        });
        emitTeamChange({ workspace: room.workspace, kind: 'room', id: room.id, messageId: placeholder.id, streaming: true });
      });
      try {
        return await runner({
          task: makeSyntheticTask(sessionId), bot: chatBot, run: syntheticRun, worktreeInfo,
          prompt: effectivePrompt, signal: controller.signal, onTeamChange: emitTeamChange,
          onTranscriptUpdate: updates.schedule,
          sessionPoolKey: `room:${room.id}:${bot.id}`,
          onPermissionRequest: createAcpPermissionHandler({
            roomId: room.id,
            workspace: room.workspace,
            bot: chatBot,
            signal: controller.signal,
          }),
        });
      } finally {
        updates.flush();
      }
    };

    entry.promise = (async () => {
      try {
        let outcome;
        try {
          outcome = await runWithSession(existingSessionId, prompt);
        } catch (firstErr) {
          // If a cached upstream CLI session was deleted or expired, clear it and retry once cleanly.
          const reason = firstErr instanceof Error ? firstErr.message : String(firstErr);
          const missingSession = /(?:session|conversation|thread).{0,100}(?:not found|does not exist|expired|不存在|过期)|(?:no|unknown|invalid) (?:previous )?(?:session|conversation|thread)|会话.{0,12}(?:不存在|过期)/i.test(reason);
          if (existingSessionId && missingSession && !lastLive && !controller.signal.aborted) {
            roomBotSessionCache.delete(`${room.id}:${bot.id}`);
            const freshPrompt = buildRoomChatPrompt({
              room,
              bot,
              roomBots,
              history,
              triggerMessage: message,
              relayDepth,
              resumedSession: false,
            });
            outcome = await runWithSession('', freshPrompt);
          } else {
            throw firstErr;
          }
        }

        const durationMs = Math.max(0, Date.now() - startedAt);
        const extracted = outcome?.transcript?.length ? extractReplyStateFromTranscript(outcome.transcript)
          : lastLive || { text: '', thinking: '', toolCalls: [], steps: [] };
        const finalText = extracted.text || lastLive?.text
          || String(outcome?.summary || '').trim()
          || (controller.signal.aborted ? '已停止回复' : '已完成思考，但未返回文本内容');
        const nextSessionId = String(outcome?.engineSessionId || outcome?.conversationId || existingSessionId || '').trim();
        if (nextSessionId && !controller.signal.aborted) {
          setRoomBotSessionCache(`${room.id}:${bot.id}`, nextSessionId);
        }

        const finalTodoDetails = extracted.todoDetails || lastLive?.todoDetails || null;
        const finalized = updateRoomMessage(placeholder.id, {
          content: finalText,
          payload: {
            streaming: false,
            error: false,
            stopped: controller.signal.aborted,
            thinking: extracted.thinking || lastLive?.thinking || '',
            toolCalls: extracted.toolCalls.length ? extracted.toolCalls : lastLive?.toolCalls || [],
            steps: extracted.steps?.length ? extracted.steps : lastLive?.steps || [],
            ...(finalTodoDetails ? { todoDetails: finalTodoDetails } : {}),
            engineId: bot.engineId || 'pi-studio',
            engineSessionId: nextSessionId,
            tokens: Number(outcome?.tokens || 0),
            costUsd: Number(outcome?.costUsd || 0),
            durationMs,
            relayDepth,
          },
        });

        // 1. Explicit sequential pipeline handoff (`@A 先...后 @B ...`): automatically pass the baton to the next queued target once.
        if (!controller.signal.aborted && Array.isArray(pipelineTargets) && pipelineTargets.length > 0 && finalized) {
          const [nextBot, ...restPipeline] = pipelineTargets;
          if (nextBot && !triggeredSet.has(nextBot.id)) {
            triggerRoomChatReplies({
              room,
              message: finalized,
              targets: [nextBot],
              pipelineTargets: restPipeline,
              roomBots,
              relayDepth: relayDepth + 1,
              turnTriggeredBotIds: triggeredSet,
            });
          }
        } else if (!controller.signal.aborted && relayDepth < getMaxRoomRelayDepth() && roomBots.length > 1) {
          // 2. Controlled Bot-to-Bot Relay: skip bots already triggered in this same turn to avoid duplicate replies.
          const peers = roomBots.filter((peer) => peer.id !== bot.id && !triggeredSet.has(peer.id));
          const mentionedPeers = extractMentionedBots(finalText, peers).slice(0, 1);
          if (mentionedPeers.length > 0 && finalized) {
            triggerRoomChatReplies({
              room,
              message: finalized,
              targets: mentionedPeers,
              roomBots,
              relayDepth: relayDepth + 1,
              turnTriggeredBotIds: triggeredSet,
            });
          }
        }
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : String(error);
        const durationMs = Math.max(0, Date.now() - startedAt);
        updateRoomMessage(placeholder.id, {
          content: lastLive?.text || (controller.signal.aborted ? '回复已取消' : `回复失败：${errMsg}`),
          payload: {
            streaming: false,
            error: !controller.signal.aborted,
            stopped: controller.signal.aborted,
            errorMessage: controller.signal.aborted ? '' : `回复失败：${errMsg}`,
            thinking: lastLive?.thinking || '',
            toolCalls: lastLive?.toolCalls || [],
            steps: lastLive?.steps || [],
            engineId: bot.engineId || 'pi-studio',
            durationMs,
          },
        });
      } finally {
        if (activeRoomReplies.get(placeholder.id) === entry) {
          activeRoomReplies.delete(placeholder.id);
        }
        emitTeamChange({ workspace: room.workspace, kind: 'room', id: room.id });
      }
    })();
  }

  return createdPlaceholders;
}

async function triggerTaskAutoReview(taskId, { reviewerBotId = '', autoFix = true } = {}) {
  const task = getTeamTask(taskId);
  if (!task) throw new Error('任务不存在');
  if (
    activeExecutions.has(taskId)
    || activeReviews.has(taskId)
    || task.status === 'in_progress'
    || task.status === 'auto_reviewing'
    || task.status === 'queued'
  ) {
    throw new Error('任务正在运行中，请等待完成后再发起 AI 自动审查');
  }
  const reviewController = new AbortController();
  const reviewEntry = { controller: reviewController, promise: null };
  activeReviews.set(taskId, reviewEntry);

  const runReview = async () => {
    const allBots = listTeamBots();
    const teamSettings = getTeamSettings();
    const requestedReviewer = reviewerBotId ? getTeamBot(reviewerBotId) : null;
    const configuredReviewer = task.reviewerBotId ? getTeamBot(task.reviewerBotId) : null;
    const settingsDefaultReviewer = teamSettings.defaultReviewerBotId && teamSettings.defaultReviewerBotId !== task.assigneeBotId
      ? getTeamBot(teamSettings.defaultReviewerBotId)
      : null;
    const fallbackReviewer = allBots.find((b) => b.id !== task.assigneeBotId && b.roleKind === 'reviewer')
      || allBots.find((b) => b.id !== task.assigneeBotId && b.roleKind === 'lead')
      || allBots.find((b) => b.id !== task.assigneeBotId)
      || allBots[0]
      || null;
    const reviewerBot = requestedReviewer || configuredReviewer || settingsDefaultReviewer || fallbackReviewer;
    if (!reviewerBot) throw new Error('尚未创建可用于自动审查的 AI 成员，请先在「AI 成员」中添加');

    const cancelledReview = () => ({
      ok: false,
      verdict: '',
      summary: '自动审查已取消',
      notesCount: 0,
      mustFixCount: 0,
      autoFixTriggered: false,
      reviewerBotName: reviewerBot.name,
      task: getTeamTask(task.id),
    });
    const fullDiff = await inspectTaskDiff(task.id);
    if (reviewController.signal.aborted) return cancelledReview();
    if (!fullDiff.changed) {
      throw new Error('当前任务工作树暂无代码差异，无法发起自动审查');
    }

    if (task.reviewerBotId !== reviewerBot.id && reviewerBot.id !== task.assigneeBotId) {
      updateTeamTask(task.id, { reviewerBotId: reviewerBot.id });
    }
    updateTeamTask(task.id, { status: 'auto_reviewing', lastError: '', reviewVerdict: '' });
    emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });

    try {
      const reviewerFn = customAutoReviewer || runAutoReviewWithEngine;
      const reviewOutcome = await reviewerFn({
        task: getTeamTask(task.id) || task,
        reviewerBot,
        diff: fullDiff,
        prompt: buildAutoReviewPrompt(task, reviewerBot, fullDiff),
        signal: reviewController.signal,
      });
      reviewController.signal.throwIfAborted();
      const roundNo = (task.latestRun?.runNo || 0) + 1;
      const notes = Array.isArray(reviewOutcome?.notes) ? reviewOutcome.notes : [];
      const savedNotes = [];
      for (const note of notes) {
        if (!note?.body) continue;
        savedNotes.push(saveReviewAnnotation({
          scopeKind: 'team_task',
          scopeId: task.id,
          targetKind: 'diff_line',
          filePath: note.filePath || '',
          side: note.side || 'right',
          startLine: note.startLine,
          endLine: note.endLine,
          codeSnippet: note.codeSnippet || '',
          authorType: 'reviewer_bot',
          authorId: reviewerBot.id,
          severity: note.severity || 'suggestion',
          body: note.body,
          status: 'submitted',
          roundNo,
        }));
      }
      const mustFixes = savedNotes.filter((n) => n.severity === 'must_fix');
      const verdict = reviewOutcome?.verdict === 'changes_requested' || mustFixes.length > 0
        ? 'changes_requested'
        : 'approved';
      const summary = String(reviewOutcome?.summary || '').trim()
        || (verdict === 'approved' ? `${reviewerBot.name} 审查通过，未发现阻塞缺陷。` : `${reviewerBot.name} 发现 ${savedNotes.length} 项待修改意见。`);

      const assigneeBot = task.assigneeBotId ? getTeamBot(task.assigneeBotId) : null;
      let autoFixTriggered = false;
      if (autoFix && verdict === 'changes_requested' && assigneeBot && assigneeBot.id !== reviewerBot.id) {
        updateTeamTask(task.id, { status: 'queued', reviewVerdict: 'changes_requested' });
        const fixPrompt = formatAnnotationsPrompt(
          mustFixes.length ? mustFixes : savedNotes,
          `请在原工作树中处理 ${reviewerBot.name} 的审查意见：\n${summary}`,
        );
        launchExecution(getTeamTask(task.id), assigneeBot, 'auto_review_fix', fixPrompt);
        autoFixTriggered = true;
      } else {
        updateTeamTask(task.id, { status: 'in_review', reviewVerdict: verdict });
      }

      if (task.roomId) {
        postRoomMessage(task.roomId, {
          taskId: task.id,
          senderType: 'bot',
          senderBotId: reviewerBot.id,
          messageKind: 'chat',
          content: `[AI 自动审查 · 任务 #${task.seqNo}] ${verdict === 'approved' ? '✅ 审查通过' : '⚠️ 建议修改'}${autoFixTriggered ? '（已自动打回执行成员修复）' : ''}\n\n${summary}`,
          payload: {
            streaming: false,
            engineId: reviewerBot.engineId || 'pi-studio',
            reviewVerdict: verdict,
            notesCount: savedNotes.length,
          },
        });
      }

      emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      return {
        ok: true,
        verdict,
        summary,
        notesCount: savedNotes.length,
        mustFixCount: mustFixes.length,
        autoFixTriggered,
        reviewerBotName: reviewerBot.name,
        task: getTeamTask(task.id),
      };
    } catch (error) {
      const cancelled = reviewController.signal.aborted;
      const lastError = cancelled ? '' : `自动审查未完成：${error instanceof Error ? error.message : String(error)}`;
      updateTeamTask(task.id, { status: 'in_review', reviewVerdict: '', lastError });
      emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      if (cancelled) return cancelledReview();
      throw error;
    }
  };

  reviewEntry.promise = runReview().finally(() => {
    if (activeReviews.get(taskId) === reviewEntry) {
      activeReviews.delete(taskId);
      if (!reviewController.signal.aborted && resumeWaitingEscalation(getTeamTask(taskId), dispatchTeamTask)) {
        emitTeamChange({ workspace: task.workspace, kind: 'task', id: taskId });
      }
    }
  });
  return reviewEntry.promise;
}

function getActiveTaskForBot(botId, workspace = '') {
  if (!botId) return null;
  for (const [taskId, entry] of activeExecutions.entries()) {
    if (entry.botId !== botId) continue;
    if (workspace && entry.workspace && entry.workspace !== workspace) continue;
    return getTeamTask(taskId) || { id: taskId, workspace: entry.workspace, status: 'in_progress' };
  }
  return null;
}

async function shutdownTeamOrchestrator() {
  const pending = [];
  for (const entry of activeExecutions.values()) {
    entry.controller.abort();
    if (entry.promise) pending.push(entry.promise.catch(() => {}));
  }
  for (const entry of activeReviews.values()) {
    entry.controller.abort();
    if (entry.promise) pending.push(entry.promise.catch(() => {}));
  }
  for (const entry of activeRoomReplies.values()) {
    entry.controller.abort();
    if (entry.promise) pending.push(entry.promise.catch(() => {}));
  }
  await Promise.allSettled(pending);
  try {
    const { shutdownTeamTerminalWall } = require('./team-terminal-wall.cjs');
    shutdownTeamTerminalWall();
  } catch {
    // Ignore if terminal wall module is not loaded.
  }
  shutdownAcpSessions();
  await shutdownTeamMcpBridge().catch(() => {});
}

async function waitForTeamExecutionsForTest() {
  while (activeExecutions.size > 0 || activeReviews.size > 0 || activeRoomReplies.size > 0) {
    await Promise.allSettled([
      ...[...activeExecutions.values()].map((entry) => entry.promise),
      ...[...activeReviews.values()].map((entry) => entry.promise),
      ...[...activeRoomReplies.values()].map((entry) => entry.promise),
    ]);
  }
}

function listRunningRoomIds(workspace = '') {
  const targetWorkspace = workspace ? path.resolve(workspace) : '';
  const ids = new Set();
  for (const entry of activeRoomReplies.values()) {
    if (!entry?.roomId) continue;
    if (targetWorkspace && entry.workspace && path.resolve(entry.workspace) !== targetWorkspace) continue;
    ids.add(entry.roomId);
  }
  for (const taskId of activeExecutions.keys()) {
    const task = getTeamTask(taskId);
    if (!task?.roomId) continue;
    if (targetWorkspace && task.workspace && path.resolve(task.workspace) !== targetWorkspace) continue;
    ids.add(task.roomId);
  }
  return [...ids];
}

module.exports = {
  buildRoomChatPrompt,
  buildTeamTaskPrompt,
  dispatchTeamTask,
  emitTeamChange,
  getActiveTaskForBot,
  listRoomTasksWithProgress,
  listRunningRoomIds,
  onTeamStateChanged,
  pumpTeamQueue,
  readTeamTaskTranscript,
  recoverTeamTasksOnStartup,
  setAutoReviewerForTest,
  setSubagentActiveCounterForTest,
  setTeamTaskExecutorForTest,
  shutdownTeamOrchestrator,
  steerTeamTask,
  stopRoomChatRepliesForBot,
  stopRoomChatRepliesForRoom,
  stopRoomChatReply,
  stopTeamTask,
  triggerRoomChatReplies,
  triggerTaskAutoReview,
  waitForTeamExecutionsForTest,
};
