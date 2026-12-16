'use strict';

const { readWhiteboard, saveWhiteboard } = require('./board-whiteboard.cjs');
const {
  setBoardEditing,
  ensureLocalBoardSnapshot,
  getTurnBoardState,
  applyPendingBoardProposal,
  undoTurnBoardCommit,
  restoreTurnBoardBlock,
  adoptTurnBoardCorrection,
  pinTurnBoardBlock,
} = require('./board-evolution-service.cjs');
const { BrowserWindow, ipcMain } = require('electron');
const {
  deleteTeamBot,
  deleteTeamBotTemplate,
  getEngineBinaryOverrides,
  getTeamSettings,
  initializeAgentLibrary,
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
  getThreadEvent,
  getThreadAttentionSnapshot,
  listBlackboardEntries,
  listChildThreads,
  listThreadEvents,
  latestTurnEvent,
  listThreads,
  readThreadArtifact,
  resolveRootThreadId,
  setThreadDependencies,
  updateThread,
  updateThreadEvent,
  upsertBlackboardEntry,
} = require('./team-thread-store.cjs');
const {
  deliverThreadWorktree,
  discardThreadWorktree,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  inspectThreadRuntimeLocation,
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
  deleteThreadRound,
  dispatchThread,
  emitTeamChange,
  inspectRaceGroup,
  onTeamStateChanged,
  pumpThreadQueue,
  regenerateThreadTitle,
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
  disposeThreadTerminal,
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
const { buildDecisionMicroDiagrams } = require('./team-decision-diagram.cjs');
const {
  readBoardDrawings, teamBoardHistory, teamBoardUpdateCardState, teamBoardImage, teamBoardAttachImage, teamBoardRemoveImage,
  teamBoardAttachFiles, teamBoardRemoveFile,
} = require('./board-drawing.cjs');
const { teamBoardImageModels, teamBoardGenerateImage } = require('./board-image-generation.cjs');
const { generateReadingDiagramNow, cancelReading } = require('./board-observer.cjs');
const {
  clearEngineDiscoveryCache,
  discoverLocalEngines,
  listExecutionHosts,
  prewarmLocalEngines,
  probeLocalEngineHealth,
  resolveEngineBinary,
} = require('./engines/index.cjs');

let unsubscribeState = null;
let unsubscribeTerminal = null;
let prewarmScheduled = false;
const watchedBoardEditors = new WeakSet();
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

function handleTeamThreadUpdate(threadId, patch) {
  if (patch?.model !== undefined || patch?.reasoning !== undefined) {
    const thread = getThread(threadId);
    if (thread && ((patch.model !== undefined && thread.model !== patch.model)
      || (patch.reasoning !== undefined && thread.reasoning !== patch.reasoning))) {
      const running = thread.displayState === 'running' || thread.internalSubstate === 'awaiting_permission';
      // Allow switching model/reasoning mid-run without disturbing the active turn;
      // external CLI sessions are reset immediately when idle, or on settlement if running.
      if (thread.engineId !== 'pi-studio' && !running) {
        patch = { ...patch, engineSessionId: '' };
      }
    }
  }
  let frozeCardStyles = false;
  if (patch && (patch.boardStyle === 'sketch' || patch.boardStyle === 'poster')) {
    const currentThread = getThread(threadId);
    const prevStyle = currentThread?.boardStyle === 'poster' ? 'poster' : 'sketch';
    if (currentThread && patch.boardStyle !== prevStyle) {
      const events = listThreadEvents(threadId);
      for (const ev of events) {
        if (ev.kind === 'agent_turn' && !ev.payload?.boardStyle) {
          updateThreadEvent(ev.id, { payload: { boardStyle: prevStyle } });
          frozeCardStyles = true;
        }
      }
    }
  }
  const updated = updateThread(threadId, patch || {});
  emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id, ...(frozeCardStyles ? {} : { meta: true }) });
  return updated;
}

function registerTeamIpc() {
  initializeAgentLibrary();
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
  ipcMain.handle('pi:team-thread-get', async (_event, threadId) => {
    let thread = getThread(threadId);
    if (!thread) return null;
    const runtimeLocation = await inspectThreadRuntimeLocation(thread).catch(() => null);
    if (runtimeLocation?.hadMissingWorktree && thread.worktreeId) {
      // Clear stale worktree reference without rebinding to another branch.
      thread = updateThread(thread.id, { worktreeId: '', branchName: '' });
    }
    const rootId = resolveRootThreadId(thread.id);
    return {
      thread,
      runtimeLocation,
      events: readBoardDrawings(listThreadEvents(thread.id)),
      children: listChildThreads(thread.id).map(child => {
        if (child.displayState !== 'running') return child;
        const turn = latestTurnEvent(child.id, 'agent_turn');
        return turn?.payload.streaming ? { ...child, readingActivity: {
          id: turn.id, seq: turn.payload.boardSeq, tools: turn.payload.toolCalls?.length || 0,
          name: turn.payload.toolCalls?.at(-1)?.name, chars: turn.content.length,
        } } : child;
      }),
      blackboard: rootId ? listBlackboardEntries(rootId) : [],
      defaultDelivery: getTeamSettings().defaultDeliveryByWorkspace?.[thread.workspace] || 'merge',
    };
  });
  ipcMain.handle('pi:team-thread-create', (_event, cwd, input) => createAndStartThread(cwd, input || {}));
  ipcMain.handle('pi:team-thread-update', (_event, threadId, patch) => handleTeamThreadUpdate(threadId, patch));
  ipcMain.handle('pi:team-thread-auto-title', (_event, threadId) => regenerateThreadTitle(threadId));
  ipcMain.handle('pi:team-thread-set-deps', (_event, threadId, dependsOnIds) => {
    const updated = setThreadDependencies(threadId, dependsOnIds);
    emitTeamChange({ workspace: updated.workspace, kind: 'thread', id: updated.id });
    return updated;
  });
  ipcMain.handle('pi:team-thread-send', (_event, threadId, input) => sendThreadMessage(threadId, input || {}));
  ipcMain.handle('pi:team-board-image', (_event, id, input) => teamBoardImage(id, input));
  ipcMain.handle('pi:team-board-image-models', () => teamBoardImageModels());
  ipcMain.handle('pi:team-board-generate-image', (_event, id, input) => teamBoardGenerateImage(id, input));
  ipcMain.handle('pi:team-board-whiteboard', (_event, id, eventId) => readWhiteboard(id, eventId));
  ipcMain.handle('pi:team-board-save-whiteboard', (_event, id, eventId, revision, doc) => {
    // Capture live content only on deliberate edits, never on each text delta.
    if (Object.keys(doc?.pins || {}).length || Object.keys(doc?.offsets || {}).length ||
        (Array.isArray(doc?.marks) && doc.marks.some(m => m?.anchor))) {
      ensureLocalBoardSnapshot(id, eventId, { captureLive: true });
    }
    return saveWhiteboard(id, eventId, revision, doc);
  });
  ipcMain.handle('pi:team-board-editing', ({ sender }, id, eventId, busy) => {
    if (!watchedBoardEditors.has(sender)) {
      watchedBoardEditors.add(sender);
      const clear = () => setBoardEditing(sender, null, null, false);
      sender.once('destroyed', clear);
      sender.on('did-start-loading', clear);
    }
    setBoardEditing(sender, id, eventId, busy === true);
  });
  ipcMain.handle('pi:team-board-snapshot', (_event, id, eventId) => {
    const state = getTurnBoardState(id, eventId);
    if (state.snapshot) {
      const { revision, blocks } = state.snapshot;
      state.snapshot = { revision, blocks };
    }
    return state;
  });
  ipcMain.handle('pi:team-board-apply-proposal', (_event, id, eventId, decision) => {
    const res = applyPendingBoardProposal(id, eventId, decision);
    emitTeamChange({ kind: 'thread', id, meta: true });
    return { ok: res.ok, status: res.status, reason: res.reason };
  });
  ipcMain.handle('pi:team-board-undo', (_event, id, eventId) => {
    const res = undoTurnBoardCommit(id, eventId);
    if (res?.ok) emitTeamChange({ kind: 'thread', id, meta: true });
    return { ok: res.ok, status: res.status, reason: res.reason };
  });
  ipcMain.handle('pi:team-board-restore-block', (_event, id, eventId, blockId) => {
    const res = restoreTurnBoardBlock(id, eventId, blockId);
    if (res?.ok) emitTeamChange({ kind: 'thread', id, meta: true });
    return { ok: res.ok, status: res.status, reason: res.reason };
  });
  ipcMain.handle('pi:team-board-adopt-correction', (_event, id, eventId, blockId) => {
    const res = adoptTurnBoardCorrection(id, eventId, blockId);
    if (res?.ok) emitTeamChange({ kind: 'thread', id, meta: true });
    return { ok: res.ok, status: res.status, reason: res.reason };
  });
  ipcMain.handle('pi:team-board-pin-block', (_event, id, eventId, blockId, blockRevision) => {
    const res = pinTurnBoardBlock(id, eventId, blockId, blockRevision);
    emitTeamChange({ kind: 'thread', id, meta: true });
    return res;
  });
  ipcMain.handle('pi:team-board-history', (_event, id, answerEventId) => teamBoardHistory(id, answerEventId));
  ipcMain.handle('pi:team-board-draw', async (_event, id, input) => {
    const answerEventId = input && typeof input.answerEventId === 'string' ? input.answerEventId : '';
    const target = answerEventId ? getThreadEvent(answerEventId) : null;
    if (target?.threadId !== id || target?.kind !== 'agent_turn') throw new Error('找不到该轮回答');
    const notify = () => emitTeamChange({ kind: 'thread', id, meta: true });
    const result = await generateReadingDiagramNow(id, answerEventId, notify);
    return result || { ok: false, reason: 'skipped' };
  });
  ipcMain.handle('pi:team-board-cancel-draw', (_event, id, input) => {
    const cancelled = Boolean(input?.answerEventId && cancelReading(id, input.answerEventId));
    emitTeamChange({ kind: 'thread', id, meta: true });
    return { ok: true, cancelled };
  });
  ipcMain.handle('pi:team-board-card-state', (_event, id, input) => {
    const result = teamBoardUpdateCardState(id, input);
    if (result?.ok) emitTeamChange({ kind: 'thread', id, meta: true });
    return result;
  });
  for (const [channel, change] of [
    ['pi:team-board-attach-image', teamBoardAttachImage],
    ['pi:team-board-remove-image', teamBoardRemoveImage],
    ['pi:team-board-attach-files', teamBoardAttachFiles],
    ['pi:team-board-remove-file', teamBoardRemoveFile],
  ]) {
    ipcMain.handle(channel, async (_event, id, input) => {
      const result = await change(id, input);
      if (result?.reason !== 'superseded') emitTeamChange({ kind: 'thread', id, meta: true });
      return result;
    });
  }
  ipcMain.handle('pi:team-thread-dispatch', (_event, threadId, options) => dispatchThread(threadId, options || {}));
  ipcMain.handle('pi:team-thread-stop', (_event, threadId, options) => stopThread(threadId, options));
  ipcMain.handle('pi:team-thread-archive', (_event, threadId) => archiveThread(threadId));
  ipcMain.handle('pi:team-thread-delete', (_event, threadId) => deleteThreadCascade(threadId));
  ipcMain.handle('pi:team-thread-delete-round', (_event, threadId, input) => deleteThreadRound(threadId, input || {}));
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
  ipcMain.handle('pi:team-thread-diff', async (_event, threadId, options) => {
    const before = getThread(threadId);
    const diff = await inspectThreadDiff(threadId, options && typeof options === 'object' ? options : {});
    // A worktree can be reverted outside Studio. Keep the inbox and gallery in
    // sync with a successful inspection, without overwriting a newer run.
    if (before?.displayState === 'ready' && before.worktreeId && !diff.inspectionError
        && (before.changedFiles !== diff.changedFiles || before.addedLines !== diff.totalAdded || before.removedLines !== diff.totalRemoved)) {
      const current = getThread(threadId);
      if (current?.updatedAt === before.updatedAt && current.displayState === 'ready' && current.worktreeId === diff.worktreeId) {
        updateThread(threadId, { changedFiles: diff.changedFiles, addedLines: diff.totalAdded, removedLines: diff.totalRemoved,
          internalSubstate: diff.changedFiles > 0 ? 'in_review' : 'answered' });
        emitTeamChange({ workspace: current.workspace, kind: 'thread', id: threadId, meta: true });
      }
    }
    return diff;
  });
  ipcMain.handle('pi:team-thread-merge-conflicts', (_event, threadId) => inspectThreadMergeConflicts(threadId));
  ipcMain.handle('pi:team-thread-deliver', async (_event, threadId, options) => {
    const res = await deliverThreadWorktree(threadId, options || {});
    if (!res.thread?.worktreeId) disposeThreadTerminal(threadId);
    emitTeamChange({ workspace: res.thread.workspace, kind: 'thread', id: res.thread.id, meta: true });
    void pumpThreadQueue();
    return res;
  });
  ipcMain.handle('pi:team-thread-discard-worktree', async (_event, threadId, options) => {
    disposeThreadTerminal(threadId);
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
  ipcMain.handle('pi:team-delete-bot', (_event, id, revision) => {
    const result = deleteTeamBot(id, revision);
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
  ipcMain.handle('pi:team-engine-models', async (_event, engineId, cwd, withCapabilities, refresh) => {
    if (typeof engineId !== 'string' || typeof cwd !== 'string') return [];
    const { discoverEngineModels, modelIds } = require('./engines/model-options.cjs');
    const preference = getTeamSettings().engines?.[engineId] || {};
    const { MODEL_SOURCES } = require('./engines/model-sources.cjs');
    const source = MODEL_SOURCES.get(engineId);
    const force = refresh === true;
    const started = Date.now();
    const { getStudioModelsRuntime, loadModelsDevCatalog, getModelsDevCacheInfo } = require('../models/index.cjs');
    const usePublic = withCapabilities && (source?.providers || source?.bundled);
    // Fetch one shared public snapshot. Never send a workspace, model ID or CLI config.
    const [discovery, runtime, remote] = await Promise.all([
      discoverEngineModels(engineId, cwd, () => resolveEngineBinary(engineId, {
        binaryPath: preference.binaryOverride,
      }), force),
      withCapabilities && getStudioModelsRuntime().catch(() => undefined),
      usePublic ? loadModelsDevCatalog({ force }).catch(() => []) : [],
    ]);
    const configured = listTeamBots().filter(bot => bot.engineId === engineId && (!bot.executionHostId || bot.executionHostId === 'local'))
      .map(bot => bot.engineModel);
    if (!withCapabilities) return modelIds([preference.defaultModel, ...configured, ...discovery.ids]);
    const { engineModelCatalog } = require('./engines/model-catalog.cjs');
    const catalog = engineModelCatalog(engineId, discovery, configured, preference, {
      officialCatalog: runtime?.officialCatalog,
      getSupportedThinkingLevels: runtime?.getSupportedThinkingLevels,
      metadataCatalogs: remote.length ? [remote] : runtime?.metadataCatalogs,
    });
    if (force && usePublic) catalog.referenceStale = !remote.length || getModelsDevCacheInfo().fetchedAt < started;
    return withCapabilities === 'catalog' ? catalog : catalog.models;
  });
  ipcMain.handle('pi:team-probe-engine', (_event, engineId, options) => {
    const enginesMap = getTeamSettings().engines || {};
    const customBinary = typeof options?.customBinary === 'string' && options.customBinary.trim()
      ? options.customBinary.trim()
      : (enginesMap[engineId]?.binaryOverride || '');
    return probeLocalEngineHealth(engineId, { customBinary });
  });
  ipcMain.handle('pi:team-hosts', () => listExecutionHosts());
  ipcMain.handle('pi:team-draw-decision-microdiagrams', (_event, input) => (
    buildDecisionMicroDiagrams(input)
  ));
}

module.exports = { registerTeamIpc, handleTeamThreadUpdate };
