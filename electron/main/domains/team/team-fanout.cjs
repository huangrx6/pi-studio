'use strict';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  createTeamTask,
  getTeamBot,
  getTeamTask,
  listTeamTasks,
  updateTeamTask,
} = require('./team-store.cjs');
const {
  deliverTaskWorktree,
  discardTaskWorktree,
  inspectTaskDiff,
} = require('./team-worktree.cjs');
const { postRoomMessage } = require('./team-mailbox.cjs');

const MIN_FANOUT_VARIANTS = 2;
const MAX_FANOUT_VARIANTS = 6;

function listTasksInFanoutGroup(fanoutGroupId) {
  const cleanId = typeof fanoutGroupId === 'string' ? fanoutGroupId.trim() : '';
  if (!cleanId) throw new Error('缺少并行竞速组标识');
  const studio = getStudioDatabase();
  const rows = studio.db.prepare(
    'SELECT id FROM team_board_tasks WHERE fanout_group_id = ? ORDER BY seq_no ASC',
  ).all(cleanId);
  return rows.map((row) => getTeamTask(row.id)).filter(Boolean);
}

/**
 * Creates a Best-of-N Fan-Out race: N sibling tasks sharing one `fanoutGroupId`,
 * each assigned to an independent Bot / CLI engine in its own isolated Worktree.
 */
function createFanoutBatch(cwd, input = {}, { dispatchTask } = {}) {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) throw new Error('请输入并行竞速任务标题');
  const variants = Array.isArray(input.variants) ? input.variants : [];
  if (variants.length < MIN_FANOUT_VARIANTS || variants.length > MAX_FANOUT_VARIANTS) {
    throw new Error(`并行方案对比需选择 ${MIN_FANOUT_VARIANTS} 至 ${MAX_FANOUT_VARIANTS} 个候选方案`);
  }

  const resolvedVariants = variants.map((variant, index) => {
    const botId = typeof variant?.botId === 'string' ? variant.botId.trim() : '';
    const bot = botId ? getTeamBot(botId) : null;
    if (!bot) throw new Error(`第 ${index + 1} 个候选方案未绑定有效的 AI 成员`);
    const label = typeof variant?.label === 'string' && variant.label.trim()
      ? variant.label.trim().slice(0, 64)
      : `方案 ${String.fromCharCode(65 + index)} · ${bot.name}`;
    const extraNote = typeof variant?.extraNote === 'string' ? variant.extraNote.trim().slice(0, 2_000) : '';
    return { bot, label, extraNote };
  });

  const fanoutGroupId = randomUUID();
  const createdTasks = [];

  for (const variant of resolvedVariants) {
    const descriptionParts = [String(input.description || '').trim()];
    if (variant.extraNote) {
      descriptionParts.push(`[本方案专项方向：${variant.label}]\n${variant.extraNote}`);
    }
    const task = createTeamTask(cwd, {
      title: `${title} [${variant.label}]`,
      description: descriptionParts.filter(Boolean).join('\n\n'),
      acceptanceCriteria: input.acceptanceCriteria || '',
      priority: input.priority || 'medium',
      assigneeBotId: variant.bot.id,
      reviewerBotId: input.reviewerBotId || undefined,
      roomId: input.roomId || undefined,
      fanoutGroupId,
      fanoutLabel: variant.label,
      budgetUsd: input.budgetUsd,
      maxTurns: input.maxTurns,
    });
    createdTasks.push({ task, variant });
  }

  if (input.roomId) {
    try {
      postRoomMessage(input.roomId, {
        taskId: createdTasks[0]?.task.id || '',
        senderType: 'system',
        messageKind: 'task_card',
        content: `已发起 Best-of-${createdTasks.length} 并行竞速「${title}」：${createdTasks.map(({ task, variant }) => `#${task.seqNo}(${variant.label})`).join(' vs ')}`,
        payload: {
          fanoutGroupId,
          taskIds: createdTasks.map(({ task }) => task.id),
        },
        resolved: true,
      });
    } catch {
      // Room notification is non-fatal.
    }
  }

  const autoDispatch = input.autoDispatch !== false;
  if (autoDispatch && typeof dispatchTask === 'function') {
    for (const { task } of createdTasks) {
      try {
        dispatchTask(task.id);
      } catch {
        // Leave queued/backlog on capacity or budget constraints.
      }
    }
  }

  return {
    fanoutGroupId,
    title,
    tasks: createdTasks.map(({ task }) => getTeamTask(task.id) || task),
  };
}

function listFanoutGroups(cwd) {
  const workspace = cwd ? path.resolve(cwd) : '';
  const tasks = workspace ? listTeamTasks(workspace) : [];
  const grouped = new Map();
  for (const task of tasks) {
    if (!task.fanoutGroupId) continue;
    if (!grouped.has(task.fanoutGroupId)) grouped.set(task.fanoutGroupId, []);
    grouped.get(task.fanoutGroupId).push(task);
  }
  const result = [];
  for (const [fanoutGroupId, items] of grouped.entries()) {
    items.sort((a, b) => a.seqNo - b.seqNo);
    const first = items[0];
    const baseTitle = first.fanoutLabel
      ? first.title.replace(new RegExp(`\\s*\\[${first.fanoutLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]$`), '')
      : first.title;
    const winner = items.find((t) => t.status === 'done') || null;
    result.push({
      fanoutGroupId,
      title: baseTitle,
      workspace: first.workspace,
      roomId: first.roomId,
      createdAt: first.createdAt,
      totalVariants: items.length,
      activeCount: items.filter((t) => t.status === 'in_progress' || t.status === 'auto_reviewing' || t.status === 'queued').length,
      readyCount: items.filter((t) => t.status === 'in_review').length,
      winnerTaskId: winner?.id || '',
      tasks: items,
    });
  }
  return result.sort((a, b) => b.createdAt - a.createdAt);
}

async function inspectFanoutGroup(fanoutGroupId) {
  const tasks = listTasksInFanoutGroup(fanoutGroupId);
  if (!tasks.length) throw new Error('未找到对应的并行竞速组');

  const variants = await Promise.all(tasks.map(async (task) => {
    const bot = task.assigneeBotId ? getTeamBot(task.assigneeBotId) : null;
    let diff = null;
    try {
      diff = await inspectTaskDiff(task.id);
    } catch (cause) {
      diff = {
        taskId: task.id,
        changed: false,
        changedFiles: 0,
        totalAdded: 0,
        totalRemoved: 0,
        files: [],
        patch: '',
        inspectionError: cause instanceof Error ? cause.message : String(cause),
      };
    }
    return {
      task,
      bot: bot ? {
        id: bot.id,
        name: bot.name,
        avatarId: bot.avatarId,
        engineId: bot.engineId,
        engineModel: bot.engineModel,
      } : null,
      diff,
      metrics: {
        verifyStatus: task.verifyStatus,
        changedFiles: diff?.changedFiles || 0,
        totalAdded: diff?.totalAdded || 0,
        totalRemoved: diff?.totalRemoved || 0,
        tokens: task.totalTokens || 0,
        costUsd: task.totalCostUsd || 0,
        durationMs: task.latestRun?.durationMs || 0,
        summary: task.latestRun?.summary || '',
      },
    };
  }));

  const first = tasks[0];
  const baseTitle = first.fanoutLabel
    ? first.title.replace(new RegExp(`\\s*\\[${first.fanoutLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]$`), '')
    : first.title;

  return {
    fanoutGroupId,
    title: baseTitle,
    workspace: first.workspace,
    roomId: first.roomId,
    winnerTaskId: tasks.find((t) => t.status === 'done')?.id || '',
    variants,
  };
}

async function selectFanoutWinner(
  fanoutGroupId,
  winnerTaskId,
  { deliverMode = 'merge', commitMessage, discardLosers = true } = {},
  { stopTask } = {},
) {
  const tasks = listTasksInFanoutGroup(fanoutGroupId);
  if (!tasks.length) throw new Error('未找到对应的并行竞速组');
  const winner = tasks.find((t) => t.id === winnerTaskId);
  if (!winner) throw new Error('所选胜出方案不属于当前并行竞速组');

  let delivery = null;
  if (deliverMode && deliverMode !== 'none') {
    delivery = await deliverTaskWorktree(winner.id, { mode: deliverMode, commitMessage });
  } else if (winner.status !== 'done') {
    updateTeamTask(winner.id, { reviewVerdict: 'approved' });
  }

  const discardedIds = [];
  if (discardLosers) {
    for (const sibling of tasks) {
      if (sibling.id === winner.id) continue;
      if (typeof stopTask === 'function' && (sibling.status === 'in_progress' || sibling.status === 'auto_reviewing' || sibling.status === 'queued')) {
        await stopTask(sibling.id).catch(() => {});
      }
      if (sibling.worktreeId) {
        await discardTaskWorktree(sibling.id, { force: true, markCancelled: true }).catch(() => {
          updateTeamTask(sibling.id, { status: 'cancelled' });
        });
      } else {
        updateTeamTask(sibling.id, { status: 'cancelled' });
      }
      discardedIds.push(sibling.id);
    }
  }

  if (winner.roomId) {
    try {
      postRoomMessage(winner.roomId, {
        taskId: winner.id,
        senderType: 'system',
        messageKind: 'merge_receipt',
        content: `并行竞速已选定胜出方案 #${winner.seqNo}（${winner.fanoutLabel || winner.title}）${deliverMode !== 'none' ? `并完成 ${deliverMode} 交付` : ''}，已自动清理 ${discardedIds.length} 个落选工作树。`,
        payload: {
          fanoutGroupId,
          winnerTaskId: winner.id,
          deliverMode,
          discardedIds,
        },
        resolved: true,
      });
    } catch {
      // Non-fatal.
    }
  }

  return {
    ok: true,
    fanoutGroupId,
    winnerTask: getTeamTask(winner.id),
    delivery,
    discardedIds,
  };
}

module.exports = {
  MAX_FANOUT_VARIANTS,
  MIN_FANOUT_VARIANTS,
  createFanoutBatch,
  inspectFanoutGroup,
  listFanoutGroups,
  listTasksInFanoutGroup,
  selectFanoutWinner,
};
