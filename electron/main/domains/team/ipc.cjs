'use strict';

const { BrowserWindow, ipcMain } = require('electron');
const {
  deleteTeamBot,
  deleteTeamBotTemplate,
  getEngineBinaryOverrides,
  getTeamSettings,
  importTeamBotFromSubagent,
  listTeamBots,
  listTeamBotTemplates,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  teamBotResources,
} = require('./team-store.cjs');
const {
  deleteBlackboardEntry,
  getThread,
  getThreadAttentionSnapshot,
  listBlackboardEntries,
  listChildThreads,
  listThreadEvents,
  listThreads,
  readThreadArtifact,
  resolveRootThreadId,
  setThreadDependencies,
  updateThread,
  upsertBlackboardEntry,
} = require('./team-thread-store.cjs');
const {
  deliverThreadWorktree,
  discardThreadWorktree,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  readWorktreeSetupStatus,
  runThreadVerification,
  runThreadWorktreeCommand,
  trustWorktreeSetupConfig,
} = require('./team-worktree.cjs');
const {
  approveThreadPlan,
  archiveThread,
  continueOrchestratorRelay,
  createAndStartThread,
  deleteThreadCascade,
  dispatchThread,
  emitTeamChange,
  inspectRaceGroup,
  onTeamStateChanged,
  pumpThreadQueue,
  replyThreadEscalation,
  rerunWorkerFromBlackboard,
  resolveThreadPermission,
  selectRaceWinner,
  sendThreadMessage,
  stopThread,
  triggerThreadAutoReview,
} = require('./team-thread-orchestrator.cjs');
const {
  attachThreadTerminal,
  detachThreadTerminal,
  hibernateThreadTerminal,
  resizeThreadTerminal,
  startThreadTerminal,
  subscribeThreadTerminalEvents,
  writeThreadTerminal,
} = require('./team-thread-terminal.cjs');
const {
  consumeDraftAnnotations,
  deleteReviewAnnotation,
  listReviewAnnotations,
  resolveReviewAnnotation,
  saveReviewAnnotation,
  saveVisualAnnotation,
} = require('./review-annotations.cjs');
const {
  clearEngineDiscoveryCache,
  discoverLocalEngines,
  listExecutionHosts,
  prewarmLocalEngines,
  probeLocalEngineHealth,
} = require('./engines/index.cjs');

let unsubscribeState = null;
let unsubscribeTerminal = null;
let prewarmScheduled = false;
const watchedTerminalOwners = new Set();

function broadcastTeamStateChanged(payload) {
  let badgeCounts = null;
  if (!payload?.streaming) {
    try {
      badgeCounts = getThreadAttentionSnapshot().counts;
    } catch {
      // DB may not be ready in isolated tests.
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

function sendTerminalEventToWindows(event, targetOwnerIds) {
  const targetSet = Array.isArray(targetOwnerIds) ? new Set(targetOwnerIds) : null;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    if (targetSet && !targetSet.has(win.webContents.id)) continue;
    win.webContents.send('pi:team-thread-terminal-event', event);
  }
}

function trackTerminalOwner(sender) {
  if (!sender || typeof sender.id !== 'number') return;
  const ownerId = sender.id;
  if (watchedTerminalOwners.has(ownerId)) return;
  watchedTerminalOwners.add(ownerId);
  sender.once('destroyed', () => {
    watchedTerminalOwners.delete(ownerId);
    detachThreadTerminal(ownerId);
  });
}

function registerTeamIpc() {
  if (!unsubscribeState) {
    unsubscribeState = onTeamStateChanged(broadcastTeamStateChanged);
  }
  if (!unsubscribeTerminal) {
    unsubscribeTerminal = subscribeThreadTerminalEvents(sendTerminalEventToWindows);
  }
  if (!prewarmScheduled) {
    prewarmScheduled = true;
    const timer = setTimeout(() => prewarmLocalEngines(), 1_200);
    if (typeof timer.unref === 'function') timer.unref();
  }

  // ---- v2.0 Threads & Fleet Tree ----
  ipcMain.handle('pi:team-threads-list', (_event, cwd, options) => listThreads(cwd, options || {}));
  ipcMain.handle('pi:team-thread-get', (_event, threadId) => {
    const thread = getThread(threadId);
    if (!thread) return null;
    const rootId = resolveRootThreadId(thread.id);
    return {
      thread,
      events: listThreadEvents(thread.id),
      children: listChildThreads(thread.id),
      blackboard: rootId ? listBlackboardEntries(rootId) : [],
      defaultDelivery: getTeamSettings().defaultDeliveryByWorkspace?.[thread.workspace] || 'merge',
    };
  });
  ipcMain.handle('pi:team-thread-create', (_event, cwd, input) => createAndStartThread(cwd, input || {}));
  ipcMain.handle('pi:team-thread-update', (_event, threadId, patch) => {
    const updated = updateThread(threadId, patch || {});
    emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id, meta: true });
    return updated;
  });
  ipcMain.handle('pi:team-thread-set-deps', (_event, threadId, dependsOnIds) => {
    const updated = setThreadDependencies(threadId, dependsOnIds);
    emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id });
    return updated;
  });
  ipcMain.handle('pi:team-thread-send', (_event, threadId, input) => sendThreadMessage(threadId, input || {}));
  ipcMain.handle('pi:team-thread-dispatch', (_event, threadId, options) => dispatchThread(threadId, options || {}));
  ipcMain.handle('pi:team-thread-stop', (_event, threadId) => stopThread(threadId));
  ipcMain.handle('pi:team-thread-archive', (_event, threadId) => archiveThread(threadId));
  ipcMain.handle('pi:team-thread-delete', (_event, threadId) => deleteThreadCascade(threadId));
  ipcMain.handle('pi:team-thread-continue-relay', (_event, threadId) => continueOrchestratorRelay(threadId));

  // ---- Plan Approval, Permissions & Escalations ----
  ipcMain.handle('pi:team-thread-approve-plan', (_event, threadId, eventId, options) => (
    approveThreadPlan(threadId, eventId, options || {})
  ));
  ipcMain.handle('pi:team-thread-reply-escalation', (_event, threadId, eventId, options) => (
    replyThreadEscalation(threadId, eventId, options || {})
  ));
  ipcMain.handle('pi:team-thread-resolve-permission', (_event, threadId, eventId, decision) => (
    resolveThreadPermission(threadId, eventId, decision)
  ));

  // ---- Shared Blackboard & Artifacts (Section 4.6) ----
  ipcMain.handle('pi:team-blackboard-list', (_event, threadId) => {
    const rootId = resolveRootThreadId(threadId);
    return rootId ? listBlackboardEntries(rootId) : [];
  });
  ipcMain.handle('pi:team-blackboard-upsert', (_event, threadId, input) => {
    const rootId = resolveRootThreadId(threadId);
    const saved = upsertBlackboardEntry(rootId, input || {});
    const thread = getThread(rootId);
    emitTeamChange({ workspace: thread?.workspace, kind: 'blackboard', id: rootId });
    return saved;
  });
  ipcMain.handle('pi:team-blackboard-delete', (_event, threadId, entryKey) => {
    const rootId = resolveRootThreadId(threadId);
    const res = deleteBlackboardEntry(rootId, entryKey);
    const thread = getThread(rootId);
    emitTeamChange({ workspace: thread?.workspace, kind: 'blackboard', id: rootId });
    return res;
  });
  ipcMain.handle('pi:team-blackboard-read-artifact', (_event, threadId, ref) => {
    const thread = getThread(threadId);
    if (!thread) throw new Error('线程不存在');
    const rootId = thread.parentThreadId || thread.id;
    return readThreadArtifact(thread.workspace, rootId, ref);
  });
  ipcMain.handle('pi:team-thread-rerun-blackboard', (_event, threadId, note) => (
    rerunWorkerFromBlackboard(threadId, note || '')
  ));

  // ---- Fan-Out Race Compare & Winner ----
  ipcMain.handle('pi:team-race-inspect', (_event, raceThreadId) => inspectRaceGroup(raceThreadId));
  ipcMain.handle('pi:team-race-select-winner', async (_event, raceThreadId, winnerThreadId, options) => {
    const res = await selectRaceWinner(raceThreadId, winnerThreadId, options || {});
    void pumpThreadQueue();
    return res;
  });

  // ---- Worktree, Diff, Verify, AI Review & Delivery ----
  ipcMain.handle('pi:team-thread-diff', (_event, threadId) => inspectThreadDiff(threadId));
  ipcMain.handle('pi:team-thread-merge-conflicts', (_event, threadId) => inspectThreadMergeConflicts(threadId));
  ipcMain.handle('pi:team-thread-deliver', async (_event, threadId, options) => {
    const res = await deliverThreadWorktree(threadId, options || {});
    emitTeamChange({ workspace: res.thread.workspace, kind: 'thread', id: res.thread.id, meta: true });
    void pumpThreadQueue();
    return res;
  });
  ipcMain.handle('pi:team-thread-discard-worktree', async (_event, threadId, options) => {
    const res = await discardThreadWorktree(threadId, options || {});
    emitTeamChange({ workspace: res.thread.workspace, kind: 'thread', id: res.thread.id, meta: true });
    return res;
  });
  ipcMain.handle('pi:team-thread-verify', async (_event, threadId, options) => {
    const res = await runThreadVerification(threadId, options || {});
    emitTeamChange({ workspace: res.thread.workspace, kind: 'thread', id: res.thread.id });
    return res;
  });
  ipcMain.handle('pi:team-thread-run-cmd', (_event, threadId, command) => runThreadWorktreeCommand(threadId, command));
  ipcMain.handle('pi:team-thread-review', (_event, threadId, options) => triggerThreadAutoReview(threadId, options || {}));
  ipcMain.handle('pi:team-worktree-setup-status', (_event, cwd) => readWorktreeSetupStatus(cwd));
  ipcMain.handle('pi:team-trust-worktree-setup', (_event, cwd, trusted) => {
    const status = trustWorktreeSetupConfig(cwd, trusted);
    emitTeamChange({ workspace: cwd, kind: 'settings' });
    return status;
  });

  // ---- Per-Thread Interactive Terminal / Managed PTY ----
  ipcMain.handle('pi:team-thread-terminal-attach', (event, threadId, options) => {
    trackTerminalOwner(event.sender);
    return attachThreadTerminal(event.sender.id, threadId, options || {});
  });
  ipcMain.handle('pi:team-thread-terminal-detach', (event, threadId) => (
    detachThreadTerminal(event.sender.id, threadId || '')
  ));
  ipcMain.handle('pi:team-thread-terminal-start', (_event, threadId, options) => (
    startThreadTerminal(threadId, options || {})
  ));
  ipcMain.handle('pi:team-thread-terminal-write', (_event, threadId, data) => (
    writeThreadTerminal(threadId, data)
  ));
  ipcMain.handle('pi:team-thread-terminal-resize', (_event, threadId, cols, rows) => (
    resizeThreadTerminal(threadId, cols, rows)
  ));
  ipcMain.handle('pi:team-thread-terminal-hibernate', (_event, threadId) => (
    hibernateThreadTerminal(threadId)
  ));

  // ---- Attention Inbox (Pure 2-Bucket Projection) ----
  ipcMain.handle('pi:team-attention', (_event, cwd) => getThreadAttentionSnapshot(cwd));

  // ---- Review Annotations (`team_thread` & `conversation`) ----
  ipcMain.handle('pi:review-list-annotations', (_event, scopeKind, scopeId, options) => (
    listReviewAnnotations(scopeKind, scopeId, options)
  ));
  ipcMain.handle('pi:review-save-annotation', (_event, input) => {
    const annotation = saveReviewAnnotation(input);
    emitTeamChange({ kind: 'thread', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-save-visual-annotation', (_event, input) => {
    const annotation = saveVisualAnnotation(input);
    emitTeamChange({ kind: 'thread', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-delete-annotation', (_event, id) => {
    const result = deleteReviewAnnotation(id);
    emitTeamChange({ kind: 'thread', id: result.scopeId });
    return result;
  });
  ipcMain.handle('pi:review-resolve-annotation', (_event, id, status) => {
    const annotation = resolveReviewAnnotation(id, status);
    emitTeamChange({ kind: 'thread', id: annotation.scopeId });
    return annotation;
  });
  ipcMain.handle('pi:review-submit-batch', async (_event, scopeKind, scopeId, options = {}) => {
    const batch = consumeDraftAnnotations(scopeKind, scopeId, options);
    if (options.dispatch === false) return batch;
    if (scopeKind === 'team_thread') {
      updateThread(scopeId, { reviewVerdict: 'changes_requested' });
      const res = sendThreadMessage(scopeId, { content: batch.prompt });
      return { ...batch, thread: res.thread };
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

  // ---- Bot Presets, Templates, Engines & Settings ----
  ipcMain.handle('pi:team-bots-list', () => listTeamBots());
  ipcMain.handle('pi:team-bot-resources', (_event, cwd) => teamBotResources(cwd));
  ipcMain.handle('pi:team-save-bot', (_event, input) => {
    const bot = saveTeamBot(input);
    emitTeamChange({ kind: 'bot', id: bot.id });
    return bot;
  });
  ipcMain.handle('pi:team-delete-bot', (_event, id) => {
    const result = deleteTeamBot(id);
    emitTeamChange({ kind: 'bot', id });
    return result;
  });
  ipcMain.handle('pi:team-import-bot', (_event, profileId, overrides) => {
    const bot = importTeamBotFromSubagent(profileId, overrides);
    emitTeamChange({ kind: 'bot', id: bot.id });
    return bot;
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
  ipcMain.handle('pi:team-settings', () => getTeamSettings());
  ipcMain.handle('pi:team-save-settings', (_event, patch) => {
    const settings = saveTeamSettings(patch);
    if (patch && typeof patch === 'object' && patch.engines) {
      clearEngineDiscoveryCache();
    }
    emitTeamChange({ kind: 'settings' });
    void pumpThreadQueue();
    return settings;
  });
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
}

module.exports = { registerTeamIpc };
