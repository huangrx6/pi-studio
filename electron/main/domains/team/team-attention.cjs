const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getTeamSettings, listTeamBots, listTeamTasks } = require('./team-store.cjs');
const { listRunningRoomIds } = require('./team-orchestrator.cjs');

function parseJson(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function getTeamAttentionSnapshot(cwd) {
  const studio = getStudioDatabase();
  const targetWorkspace = cwd ? path.resolve(cwd) : '';
  const workspaces = targetWorkspace
    ? [targetWorkspace]
    : studio.db.prepare('SELECT cwd FROM workspaces').all().map((row) => row.cwd);

  const allTasks = [];
  for (const ws of workspaces) {
    try {
      for (const task of listTeamTasks(ws)) {
        allTasks.push(task);
      }
    } catch {
      // Skip unregistered/deleted workspace rows.
    }
  }

  const msgRows = targetWorkspace
    ? studio.db.prepare(`
        SELECT m.*, r.workspace, r.name AS room_name
          FROM team_room_messages m
          JOIN team_rooms r ON r.id = m.room_id
         WHERE r.workspace = ?
           AND m.resolved = 0
           AND m.message_kind IN ('escalation', 'plan_approval')
         ORDER BY m.created_at DESC
         LIMIT 60
      `).all(targetWorkspace)
    : studio.db.prepare(`
        SELECT m.*, r.workspace, r.name AS room_name
          FROM team_room_messages m
          JOIN team_rooms r ON r.id = m.room_id
         WHERE m.resolved = 0
           AND m.message_kind IN ('escalation', 'plan_approval')
         ORDER BY m.created_at DESC
         LIMIT 60
      `).all();

  const escalations = [];
  const planApprovals = [];
  const escalationTaskIds = new Set();
  const approvalTaskIds = new Set();

  for (const row of msgRows) {
    const item = {
      id: row.id,
      roomId: row.room_id,
      roomName: row.room_name || '',
      workspace: row.workspace,
      taskId: row.task_id || '',
      senderBotId: row.sender_bot_id || '',
      messageKind: row.message_kind,
      content: row.content || '',
      payload: parseJson(row.payload_json, {}),
      createdAt: Number(row.created_at || 0),
    };
    if (row.message_kind === 'escalation') {
      escalations.push(item);
      if (row.task_id) escalationTaskIds.add(row.task_id);
    } else if (row.message_kind === 'plan_approval') {
      planApprovals.push(item);
      if (row.task_id) approvalTaskIds.add(row.task_id);
    }
  }

  const blockedTasks = allTasks.filter((t) => t.status === 'blocked'
    && !escalationTaskIds.has(t.id) && !approvalTaskIds.has(t.id));
  const planningTasks = allTasks.filter((t) => t.status === 'planning');
  const inReviewTasks = allTasks.filter((t) => t.status === 'in_review');
  const activeTasks = allTasks.filter((t) => t.status === 'in_progress' || t.status === 'auto_reviewing');
  const queuedTasks = allTasks.filter((t) => t.status === 'queued');
  const doneTasks = allTasks.filter((t) => t.status === 'done');

  const needsDecision = escalations.length + planApprovals.length + blockedTasks.length + planningTasks.length;
  const totalCostUsd = Math.round(allTasks.reduce((sum, t) => sum + (t.totalCostUsd || 0), 0) * 10_000) / 10_000;
  const settings = getTeamSettings();
  const runningRoomIdSet = new Set(listRunningRoomIds(targetWorkspace));
  for (const task of activeTasks) {
    if (task.roomId) runningRoomIdSet.add(task.roomId);
  }

  return {
    workspace: targetWorkspace,
    bots: listTeamBots(),
    escalations,
    planApprovals,
    blockedTasks,
    planningTasks,
    inReviewTasks,
    activeTasks,
    queuedTasks,
    counts: {
      needsDecision,
      inReview: inReviewTasks.length,
      active: activeTasks.length,
      queued: queuedTasks.length,
      done: doneTasks.length,
      totalBadge: needsDecision + inReviewTasks.length,
      maxConcurrent: settings.maxConcurrentTasks,
      runningRoomIds: [...runningRoomIdSet],
    },
    totalCostUsd,
  };
}

module.exports = {
  getTeamAttentionSnapshot,
};
