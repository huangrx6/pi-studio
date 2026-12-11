const { BrowserWindow, ipcMain } = require('electron');
const {
  teamProject,
  teamCreateBot,
  teamCreateRoom,
  teamRenameRoom,
  teamDeleteRoom,
  teamSetRoomBots,
} = require('./team-project.cjs');
const {
  applySquadToProject,
  createTeamTask,
  deleteTeamBot,
  deleteTeamBotTemplate,
  deleteTeamSquad,
  deleteTeamTask,
  ensureProjectDefaultRoom,
  getEngineBinaryOverrides,
  getTeamSettings,
  getTeamRoomContext,
  listTaskRuns,
  listTeamBotTemplates,
  listTeamSquads,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  saveTeamSquad,
  setTeamTaskDependencies,
  teamBotResources,
  teamOverview,
  updateTeamTask,
  importTeamBotFromSubagent,
} = require('./team-store.cjs');
const {
  deliverTaskWorktree,
  discardTaskWorktree,
  inspectTaskDiff,
  inspectTaskMergeConflicts,
  readWorktreeSetupStatus,
  runTaskVerification,
  runWorktreeCommand,
  trustWorktreeSetupConfig,
} = require('./team-worktree.cjs');
const {
  dispatchTeamTask,
  emitTeamChange,
  listRoomTasksWithProgress,
  onTeamStateChanged,
  pumpTeamQueue,
  readTeamTaskTranscript,
  steerTeamTask,
  stopRoomChatRepliesForBot,
  stopRoomChatRepliesForRoom,
  stopRoomChatReply,
  stopTeamTask,
  triggerRoomChatReplies,
  triggerTaskAutoReview,
} = require('./team-orchestrator.cjs');
const {
  consumeDraftAnnotations,
  deleteReviewAnnotation,
  listReviewAnnotations,
  resolveReviewAnnotation,
  saveReviewAnnotation,
  saveVisualAnnotation,
} = require('./review-annotations.cjs');
const {
  createFanoutBatch,
  inspectFanoutGroup,
  listFanoutGroups,
  selectFanoutWinner,
} = require('./team-fanout.cjs');
const {
  approveDagPlan,
  listRoomMessages,
  postPeerMessage,
  promoteMessageToTask,
  proposeDagPlan,
  replyEscalationMessage,
  sendHumanRoomMessage,
} = require('./team-mailbox.cjs');
const { getTeamAttentionSnapshot } = require('./team-attention.cjs');
const {
  clearEngineDiscoveryCache,
  closeAcpSession,
  closeAcpSessionsForBot,
  discoverLocalEngines,
  listExecutionHosts,
  prewarmLocalEngines,
  probeLocalEngineHealth,
  updateActiveAcpTurnPermissionMode,
} = require('./engines/index.cjs');
const {
  attachRoomTerminalWall,
  broadcastRoomTerminal,
  detachRoomTerminalWall,
  disposeBotTerminalsAcrossRooms,
  disposeRoomBotTerminal,
  disposeRoomTerminalWall,
  getRoomTerminalWallSnapshot,
  getWorkspaceTerminalWallBadges,
  hibernateBotTerminal,
  resizeBotTerminal,
  restartBotTerminal,
  signalBotTerminal,
  startBotTerminal,
  stopBotTerminal,
  subscribeTeamWallEvents,
  writeBotTerminal,
} = require('./team-terminal-wall.cjs');

let unsubscribeBroadcast = null;
let unsubscribeWallEvents = null;
let prewarmScheduled = false;
const watchedWallOwners = new Set();

function sendWallEventToWindows(event, targetOwnerIds) {
  const targetSet = Array.isArray(targetOwnerIds) ? new Set(targetOwnerIds) : null;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    if (targetSet && !targetSet.has(win.webContents.id)) continue;
    win.webContents.send('pi:team-wall-event', event);
  }
}

function trackWallOwner(sender) {
  if (!sender || typeof sender.id !== 'number') return;
  const ownerId = sender.id;
  if (watchedWallOwners.has(ownerId)) return;
  watchedWallOwners.add(ownerId);
  sender.once('destroyed', () => {
    watchedWallOwners.delete(ownerId);
    detachRoomTerminalWall(ownerId);
  });
}

function broadcastTeamStateChanged(payload) {
  let badgeCounts = null;
  // Mid-token streaming updates do not change task/attention counts; skip full SQLite aggregation.
  if (!payload?.streaming) {
    try {
      badgeCounts = getTeamAttentionSnapshot().counts;
    } catch {
      // Database may not be initialized in unit tests.
    }
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    win.webContents.send('pi:team-state-changed', payload);
    if (badgeCounts) {
      win.webContents.send('pi:attention-badge-changed', badgeCounts);
    }
  }
}

function registerTeamIpc() {
  if (!unsubscribeBroadcast) {
    unsubscribeBroadcast = onTeamStateChanged(broadcastTeamStateChanged);
  }
  if (!unsubscribeWallEvents) {
    unsubscribeWallEvents = subscribeTeamWallEvents(sendWallEventToWindows);
  }
  if (!prewarmScheduled) {
    prewarmScheduled = true;
    const timer = setTimeout(() => prewarmLocalEngines(), 1_200);
    if (typeof timer.unref === 'function') timer.unref();
  }

  // Legacy minimal project/room handlers kept intact for existing callers & tests.
  ipcMain.handle('pi:team-project', (_event, cwd) => teamProject(cwd));
  ipcMain.handle('pi:team-create-bot', (_event, name) => {
    const bot = teamCreateBot(name);
    emitTeamChange({ kind: 'bot', id: bot.id });
    return bot;
  });
  ipcMain.handle('pi:team-create-room', (_event, cwd, name) => {
    const room = teamCreateRoom(cwd, name);
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('pi:conversation-list-changed');
      }
    }
    emitTeamChange({ workspace: cwd, kind: 'room', id: room.id, meta: true });
    return room;
  });
  ipcMain.handle('pi:team-rename-room', (_event, cwd, roomId, name) => {
    const room = teamRenameRoom(cwd, roomId, name);
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('pi:conversation-list-changed');
      }
    }
    emitTeamChange({ workspace: cwd, kind: 'room', id: room.id, meta: true });
    return room;
  });
  ipcMain.handle('pi:team-delete-room', (_event, cwd, roomId) => {
    stopRoomChatRepliesForRoom(roomId);
    closeAcpSession(`room:${roomId}`);
    disposeRoomTerminalWall(roomId);
    const res = teamDeleteRoom(cwd, roomId);
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('pi:conversation-list-changed');
      }
    }
    emitTeamChange({ workspace: cwd, kind: 'room', id: roomId, meta: true, deleted: true });
    return res;
  });
  ipcMain.handle('pi:team-set-room-bots', (_event, cwd, roomId, botIds) => {
    const prevRoom = teamProject(cwd).rooms.find((r) => r.id === roomId);
    const room = teamSetRoomBots(cwd, roomId, botIds);
    if (prevRoom) {
      const nextSet = new Set(room.botIds);
      for (const oldBotId of prevRoom.botIds) {
        if (!nextSet.has(oldBotId)) {
          disposeRoomBotTerminal(roomId, oldBotId);
        }
      }
    }
    emitTeamChange({ workspace: cwd, kind: 'room', id: room.id, meta: true });
    return room;
  });

  // Milestone 1: full overview, independent bot/squad management, task board & worktree dispatch.
  ipcMain.handle('pi:team-overview', (_event, cwd) => teamOverview(cwd));
  ipcMain.handle('pi:team-room-context', (_event, cwd) => getTeamRoomContext(cwd));
  ipcMain.handle('pi:team-ensure-default-room', (_event, cwd) => {
    const res = ensureProjectDefaultRoom(cwd);
    if (res.bootstrapped) {
      emitTeamChange({ workspace: cwd, kind: 'room', id: res.room?.id, meta: true });
      emitTeamChange({ kind: 'bot' });
    }
    return res;
  });
  ipcMain.handle('pi:team-bot-resources', (_event, cwd) => teamBotResources(cwd));

  ipcMain.handle('pi:team-save-bot', (_event, input) => {
    const bot = saveTeamBot(input);
    if (bot?.id && bot.enginePermissionMode) {
      updateActiveAcpTurnPermissionMode(bot.id, bot.enginePermissionMode);
    }
    emitTeamChange({ kind: 'bot', id: bot.id });
    return bot;
  });
  ipcMain.handle('pi:team-delete-bot', (_event, id) => {
    stopRoomChatRepliesForBot(id);
    closeAcpSessionsForBot(id);
    disposeBotTerminalsAcrossRooms(id);
    const result = deleteTeamBot(id);
    emitTeamChange({ kind: 'bot', id });
    return result;
  });
  ipcMain.handle('pi:team-list-bot-templates', () => listTeamBotTemplates());
  ipcMain.handle('pi:team-save-bot-template', (_event, input) => {
    const tpl = saveTeamBotTemplate(input);
    emitTeamChange({ kind: 'template', id: tpl.id });
    return tpl;
  });
  ipcMain.handle('pi:team-delete-bot-template', (_event, id) => {
    const result = deleteTeamBotTemplate(id);
    emitTeamChange({ kind: 'template', id });
    return result;
  });
  ipcMain.handle('pi:team-import-bot', (_event, profileId, overrides) => {
    const bot = importTeamBotFromSubagent(profileId, overrides);
    emitTeamChange({ kind: 'bot', id: bot.id });
    return bot;
  });

  ipcMain.handle('pi:team-list-squads', () => listTeamSquads());
  ipcMain.handle('pi:team-save-squad', (_event, input) => {
    const squad = saveTeamSquad(input);
    emitTeamChange({ kind: 'squad', id: squad.id });
    return squad;
  });
  ipcMain.handle('pi:team-delete-squad', (_event, id) => {
    const result = deleteTeamSquad(id);
    emitTeamChange({ kind: 'squad', id });
    return result;
  });
  ipcMain.handle('pi:team-apply-squad', (event, cwd, squadId, options) => {
    const result = applySquadToProject(cwd, squadId, options);
    event.sender.send('pi:conversation-list-changed');
    emitTeamChange({ workspace: cwd, kind: 'room', id: result.room.id });
    return result;
  });

  ipcMain.handle('pi:team-save-settings', (_event, patch) => {
    const settings = saveTeamSettings(patch);
    if (patch && typeof patch === 'object' && patch.engines) {
      clearEngineDiscoveryCache();
    }
    emitTeamChange({ kind: 'settings' });
    void pumpTeamQueue();
    return settings;
  });

  ipcMain.handle('pi:team-create-task', (_event, cwd, input) => {
    const task = createTeamTask(cwd, input);
    emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
    return task;
  });
  ipcMain.handle('pi:team-update-task', (_event, taskId, patch) => {
    const task = updateTeamTask(taskId, patch);
    emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
    if (patch?.status === 'done' || patch?.status === 'queued') {
      void pumpTeamQueue();
    }
    return task;
  });
  ipcMain.handle('pi:team-delete-task', async (_event, taskId) => {
    try {
      await stopTeamTask(taskId);
    } catch {
      // Task may already be idle or not running.
    }
    closeAcpSession(`task:${taskId}`);
    try {
      await discardTaskWorktree(taskId, { force: true });
    } catch {
      // Best-effort cleanup of isolated worktree & local pi-team/* branch.
    }
    const result = deleteTeamTask(taskId, { force: true });
    emitTeamChange({ workspace: result.workspace, kind: 'task', id: taskId });
    void pumpTeamQueue();
    return result;
  });
  ipcMain.handle('pi:team-set-task-deps', (_event, taskId, dependsOnIds) => {
    const task = setTeamTaskDependencies(taskId, dependsOnIds);
    emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
    return task;
  });
  ipcMain.handle('pi:team-list-task-runs', (_event, taskId) => listTaskRuns(taskId));

  ipcMain.handle('pi:team-dispatch-task', (_event, taskId, options) => dispatchTeamTask(taskId, options));
  ipcMain.handle('pi:team-stop-task', (_event, taskId) => stopTeamTask(taskId));
  ipcMain.handle('pi:team-inspect-task-diff', (_event, taskId) => inspectTaskDiff(taskId));
  ipcMain.handle('pi:team-inspect-merge-conflicts', (_event, taskId) => inspectTaskMergeConflicts(taskId));
  ipcMain.handle('pi:team-deliver-task', async (_event, taskId, options) => {
    const result = await deliverTaskWorktree(taskId, options);
    emitTeamChange({ workspace: result.task.workspace, kind: 'task', id: result.task.id });
    void pumpTeamQueue();
    return result;
  });
  ipcMain.handle('pi:team-discard-task-worktree', async (_event, taskId, options) => {
    const result = await discardTaskWorktree(taskId, options);
    emitTeamChange({ workspace: result.task.workspace, kind: 'task', id: result.task.id });
    return result;
  });

  // Milestone 2: review annotations, live steering, transcript, worktree setup & verification.
  ipcMain.handle('pi:team-steer-task', (_event, taskId, message, expectedRunId) => steerTeamTask(taskId, message, expectedRunId));
  ipcMain.handle('pi:team-task-transcript', (_event, taskId, options) => readTeamTaskTranscript(taskId, options));
  ipcMain.handle('pi:team-verify-task', async (_event, taskId, options) => {
    const result = await runTaskVerification(taskId, options);
    emitTeamChange({ workspace: result.task.workspace, kind: 'task', id: result.task.id });
    return result;
  });
  ipcMain.handle('pi:team-run-worktree-command', (_event, taskId, command) => runWorktreeCommand(taskId, command));
  ipcMain.handle('pi:team-worktree-setup-status', (_event, cwd) => readWorktreeSetupStatus(cwd));
  ipcMain.handle('pi:team-trust-worktree-setup', (_event, cwd, trusted) => {
    const status = trustWorktreeSetupConfig(cwd, trusted);
    emitTeamChange({ workspace: cwd, kind: 'settings' });
    return status;
  });

  ipcMain.handle('pi:review-list-annotations', (_event, scopeKind, scopeId, options) => (
    listReviewAnnotations(scopeKind, scopeId, options)
  ));
  ipcMain.handle('pi:review-save-annotation', (_event, input) => {
    const annotation = saveReviewAnnotation(input);
    emitTeamChange({ kind: 'task', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-delete-annotation', (_event, id) => {
    const result = deleteReviewAnnotation(id);
    emitTeamChange({ kind: 'task', id: result.scopeId });
    return result;
  });
  ipcMain.handle('pi:review-resolve-annotation', (_event, id, status) => {
    const annotation = resolveReviewAnnotation(id, status);
    emitTeamChange({ kind: 'task', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-submit-batch', async (_event, scopeKind, scopeId, options = {}) => {
    const batch = consumeDraftAnnotations(scopeKind, scopeId, options);
    if (options.dispatch === false) return batch;
    if (scopeKind === 'team_task') {
      updateTeamTask(scopeId, { status: 'changes_requested', reviewVerdict: 'changes_requested' });
      const task = dispatchTeamTask(scopeId, { extraNote: batch.prompt, trigger: 'review_feedback' });
      emitTeamChange({ workspace: task.workspace, kind: 'task', id: task.id });
      return { ...batch, task };
    }
    if (scopeKind === 'conversation') {
      const { submitConversation } = require('../../runtime/conversations.cjs');
      const submission = await submitConversation({
        id: scopeId,
        text: batch.prompt,
        whenBusy: 'followUp',
      });
      return { ...batch, submissionId: submission?.submissionId };
    }
    return batch;
  });

  // Milestone 3: attention inbox, visible mailbox, DAG proposal/approval & escalations.
  ipcMain.handle('pi:team-attention', (_event, cwd) => getTeamAttentionSnapshot(cwd));
  ipcMain.handle('pi:team-room-messages', (_event, roomId, options) => listRoomMessages(roomId, options));
  ipcMain.handle('pi:team-room-active-tasks', (_event, roomId) => listRoomTasksWithProgress(roomId));
  ipcMain.handle('pi:team-send-room-message', (_event, roomId, input) => {
    const res = sendHumanRoomMessage(roomId, input, {
      dispatchTask: dispatchTeamTask,
      triggerChatReplies: triggerRoomChatReplies,
      createFanout: createFanoutBatch,
    });
    emitTeamChange({ kind: 'room', id: roomId });
    return res;
  });
  ipcMain.handle('pi:team-stop-room-reply', (_event, messageId) => stopRoomChatReply(messageId));
  ipcMain.handle('pi:team-review-task', (_event, taskId, options) => triggerTaskAutoReview(taskId, options || {}));
  ipcMain.handle('pi:team-propose-dag', (_event, input) => {
    const msg = proposeDagPlan(input);
    emitTeamChange({ kind: 'room', id: msg.roomId });
    return msg;
  });
  ipcMain.handle('pi:team-approve-dag', (_event, messageId, options) => {
    const res = approveDagPlan(messageId, options, { dispatchTask: dispatchTeamTask });
    emitTeamChange({ kind: 'room', id: res.message?.roomId });
    return res;
  });
  ipcMain.handle('pi:team-reply-escalation', (_event, messageId, options) => {
    const res = replyEscalationMessage(messageId, options, { dispatchTask: dispatchTeamTask });
    if (res.persistedBotId) {
      emitTeamChange({ kind: 'bot', id: res.persistedBotId });
    }
    if (res.escalation?.roomId) {
      emitTeamChange({ workspace: res.task?.workspace, kind: 'room', id: res.escalation.roomId });
    }
    if (res.task?.id) {
      emitTeamChange({ workspace: res.task.workspace, kind: 'task', id: res.task.id });
    }
    return res;
  });
  ipcMain.handle('pi:team-promote-message', (_event, messageId, overrides) => {
    const res = promoteMessageToTask(messageId, overrides);
    emitTeamChange({ workspace: res.task.workspace, kind: 'task', id: res.task.id });
    return res;
  });
  ipcMain.handle('pi:team-post-peer-message', (_event, input) => {
    const res = postPeerMessage(input);
    emitTeamChange({ kind: 'room', id: res.message?.roomId || input?.roomId });
    return res;
  });

  // Heterogeneous official CLI engines & execution hosts.
  ipcMain.handle('pi:team-engines', (_event, options) => discoverLocalEngines({
    ...(options || {}),
    binaryOverrides: getEngineBinaryOverrides(),
  }));
  ipcMain.handle('pi:team-probe-engine', (_event, engineId, options) => {
    const enginesMap = getTeamSettings().engines || {};
    const customBinary = typeof options?.customBinary === 'string' && options.customBinary.trim()
      ? options.customBinary.trim()
      : (enginesMap[engineId]?.binaryOverride || '');
    return probeLocalEngineHealth(engineId, { customBinary });
  });
  ipcMain.handle('pi:team-hosts', () => listExecutionHosts());

  // Milestone 4: Fan-Out Best-of-N comparison & visual/browser annotations.
  ipcMain.handle('pi:team-create-fanout', (_event, cwd, input) => {
    const res = createFanoutBatch(cwd, input, { dispatchTask: dispatchTeamTask });
    emitTeamChange({ workspace: cwd, kind: 'task', id: res.fanoutGroupId });
    return res;
  });
  ipcMain.handle('pi:team-list-fanout-groups', (_event, cwd) => listFanoutGroups(cwd));
  ipcMain.handle('pi:team-inspect-fanout', (_event, fanoutGroupId) => inspectFanoutGroup(fanoutGroupId));
  ipcMain.handle('pi:team-select-fanout-winner', async (_event, fanoutGroupId, winnerTaskId, options) => {
    const res = await selectFanoutWinner(fanoutGroupId, winnerTaskId, options, { stopTask: stopTeamTask });
    emitTeamChange({ workspace: res.winnerTask?.workspace, kind: 'task', id: winnerTaskId });
    void pumpTeamQueue();
    return res;
  });
  ipcMain.handle('pi:review-save-visual-annotation', (_event, input) => {
    const annotation = saveVisualAnnotation(input);
    emitTeamChange({ kind: 'task', id: annotation.scopeId });
    return annotation;
  });

  // Milestone 7: Multi-Bot CLI Terminal Wall.
  ipcMain.handle('pi:team-wall-attach', (event, roomId, options) => {
    trackWallOwner(event.sender);
    return attachRoomTerminalWall(event.sender.id, roomId, options || {});
  });
  ipcMain.handle('pi:team-wall-detach', (event, roomId) => (
    detachRoomTerminalWall(event.sender.id, roomId || '')
  ));
  ipcMain.handle('pi:team-wall-snapshot', (_event, roomId, options) => (
    getRoomTerminalWallSnapshot(roomId, options || {})
  ));
  ipcMain.handle('pi:team-wall-badges', (_event, workspace) => (
    getWorkspaceTerminalWallBadges(workspace || '')
  ));
  ipcMain.handle('pi:team-wall-start', (_event, roomId, botId, options) => (
    startBotTerminal(roomId, botId, options || {})
  ));
  ipcMain.handle('pi:team-wall-write', (_event, roomId, botId, data) => (
    writeBotTerminal(roomId, botId, data)
  ));
  ipcMain.handle('pi:team-wall-resize', (_event, roomId, botId, cols, rows) => (
    resizeBotTerminal(roomId, botId, cols, rows)
  ));
  ipcMain.handle('pi:team-wall-signal', (_event, roomId, botId, signal) => (
    signalBotTerminal(roomId, botId, signal)
  ));
  ipcMain.handle('pi:team-wall-broadcast', (_event, roomId, payload) => (
    broadcastRoomTerminal(roomId, payload || {})
  ));
  ipcMain.handle('pi:team-wall-hibernate', (_event, roomId, botId, options) => (
    hibernateBotTerminal(roomId, botId, options || {})
  ));
  ipcMain.handle('pi:team-wall-restart', (_event, roomId, botId, options) => (
    restartBotTerminal(roomId, botId, options || {})
  ));
  ipcMain.handle('pi:team-wall-stop', (_event, roomId, botId) => (
    stopBotTerminal(roomId, botId)
  ));
}

module.exports = { registerTeamIpc };
