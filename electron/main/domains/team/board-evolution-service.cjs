'use strict';

// Main-process coordinator for versioned turn board snapshots, deferred
// finalization proposals, reversible undo, block restoration, and pins.
const { getThreadEvent } = require('./team-thread-store.cjs');
const { snapshotBlockId, readWhiteboard, toggleWhiteboardPin, extractProtectedBlocks } = require('./board-whiteboard.cjs');
const {
  getAutoBudget,
  saveBoardSnapshot,
  getLatestBoardSnapshot,
  listBoardSnapshotHistory,
} = require('./board-budget-store.cjs');
const {
  boardSourceHash,
  buildLocalBoardSnapshot,
  buildEditorRequestPayload,
  applyBoardProposal,
  undoBoardCommit,
  restoreArchivedBlock,
  adoptBlockCorrection,
} = require('./board-evolution.cjs');

// In-memory deferred proposals waiting for an actively editing user to confirm.
const pendingProposals = new Map();
// One editor can be open in multiple windows. Do not finalize across an
// unsaved gesture, including the interval before the whiteboard write arrives.
const editors = new Map();
function setBoardEditing(owner, threadId, eventId, busy) {
  if (!busy) {
    if (!eventId || editors.get(owner) === eventId) editors.delete(owner);
    return;
  }
  requireAnswerEvent(threadId, eventId);
  editors.set(owner, eventId);
}
function isEditing(eventId) {
  for (const id of editors.values()) if (id === eventId) return true;
  return false;
}
const { extractAnswerText } = require('./board-answer.cjs');
const { snapshotScene, importProgram, importHistory } = require('./board-presentation.cjs');

function requireAnswerEvent(threadId, eventId) {
  const ev = getThreadEvent(eventId);
  if (!ev || ev.threadId !== threadId || ev.kind !== 'agent_turn') {
    throw new Error('找不到该轮回答');
  }
  return ev;
}

function ensureLocalBoardSnapshot(threadId, eventId, { event, persist = true, wb, captureLive = false } = {}) {
  const ev = event || requireAnswerEvent(threadId, eventId);
  const latestRow = getLatestBoardSnapshot(eventId);
  const phase = ev.payload?.stopped ? 'stopped'
    : ev.payload?.interrupted ? 'interrupted'
      : ev.resolved ? 'ready' : 'live';
  const input = {
    answerText: extractAnswerText(ev),
    todos: Array.isArray(ev.payload?.todos) ? ev.payload.todos : [],
    diffStats: ev.payload?.diffStats || null,
  };
  const refreshLocal = latestRow?.kind === 'local' && !latestRow.snapshot.visualProjection;
  if (!refreshLocal && latestRow?.snapshot?.phase === phase && latestRow.sourceHash === boardSourceHash(input)) return latestRow;
  const userLayer = (wb || readWhiteboard(threadId, eventId)).doc;
  let localSnap = buildLocalBoardSnapshot({
    ...input, threadId, userEventId: ev.payload?.userEventId || '',
    answerEventId: ev.id, attemptId: ev.id, phase, lastSeq: Number(ev.payload?.boardSeq || 0),
    previousSnapshot: latestRow?.snapshot || null, userLayer,
  });
  if (!latestRow && ev.payload?.readingLog) localSnap = importHistory(localSnap, ev.payload.readingLog);

  // Persist settled snapshots; keep live streaming updates lightweight in memory.
  if (persist && (phase !== 'live' || captureLive)) {
    const saved = saveBoardSnapshot({
      threadId,
      eventId,
      baseRevision: latestRow?.revision || 0,
      protectedFlag: extractProtectedBlocks(userLayer).allProtected.size > 0,
      sourceHash: localSnap.sourceHash,
      kind: 'local',
      snapshot: localSnap,
      summary: { phase },
    });
    if (saved?.conflict) throw new Error('白板已更新，请刷新');
    if (saved) return saved;
  }

  return {
    id: latestRow?.id || '',
    threadId,
    eventId,
    revision: localSnap.revision,
    sourceHash: localSnap.sourceHash,
    kind: 'local',
    snapshot: localSnap,
    inverse: null,
    summary: null,
    isActive: true,
    createdAt: Date.now(),
  };
}

function prepareBoardEditor(threadId, eventId) {
  const wb = readWhiteboard(threadId, eventId);
  const { snapshot } = ensureLocalBoardSnapshot(threadId, eventId, { wb });
  const { allProtected } = extractProtectedBlocks(wb.doc);
  return { ...buildEditorRequestPayload(snapshot, allProtected), snapshot, userRevision: wb.revision };
}

function projectBoardPresentation(event, preview) {
  // The board is optional. A damaged stored document must not interrupt a
  // running answer or prevent the rest of the thread from opening.
  try {
    return readPresentation(event, preview);
  } catch (error) {
    require('../logs/index.cjs').getAppLogger().warn('model', 'team.board_projection_failed', 'Board unavailable', {
      meta: { eventId: event.id, errorName: error.name },
    });
    return null;
  }
}

function readPresentation(event, preview) {
  if (event.kind !== 'agent_turn' || !event.threadId || !event.id || (!event.payload?.readingVersion && !event.payload?.readingLog?.length)) return;
  const wb = readWhiteboard(event.threadId, event.id);
  const active = ensureLocalBoardSnapshot(event.threadId, event.id, { event, persist: false, wb });
  const { hidden, allProtected } = extractProtectedBlocks(wb.doc);
  const pending = pendingProposals.get(event.id);
  const showPreview = preview && !isEditing(event.id) && preview.baseRevision === active.revision && preview.baseSourceHash === active.sourceHash
    && preview.userRevision === wb.revision;
  const snapshot = showPreview ? preview.snapshot : active.snapshot;
  const scene = snapshotScene(snapshot, hidden, allProtected);
  // Explicitly suppress obsolete history entries if this revision has no visual.
  if (!scene) return active.id || preview ? null : undefined;
  return { scene, kind: 'diagram', outcome: showPreview ? 'pending' : 'applied', phase: snapshot.phase,
    revision: active.revision, pendingAt: pending?.at, ids: [event.id], model: '', at: active.createdAt, alt: scene.alt };
}

function getTurnBoardState(threadId, eventId) {
  const ev = requireAnswerEvent(threadId, eventId);
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  const wb = readWhiteboard(threadId, eventId);
  const protectedInfo = extractProtectedBlocks(wb.doc);
  const budgetKey = ev.payload?.userEventId || ev.id;
  const budget = getAutoBudget(threadId, budgetKey);
  const history = listBoardSnapshotHistory(eventId, 16).map(row => ({
    revision: row.revision,
    kind: row.kind,
    summary: row.summary,
    isActive: row.isActive,
    protected: row.protected,
    createdAt: row.createdAt,
  }));
  const pending = pendingProposals.get(eventId) || null;
  let canUndo = false;
  if (active?.inverse && Object.keys(active.inverse).length > 0 && !active.summary?.initial) {
    try {
      const prevSnapshot = undoBoardCommit(active.snapshot, active.inverse);
      canUndo = Boolean(prevSnapshot && snapshotScene(prevSnapshot, protectedInfo.hidden, protectedInfo.allProtected));
    } catch {
      canUndo = false;
    }
  }
  return {
    snapshot: active?.snapshot || null,
    canUndo,
    commitSummary: active?.summary || null,
    pendingProposal: pending ? { summary: pending.previewSummary, at: pending.at } : null,
    whiteboard: wb,
    budget,
    history,
  };
}

function stageOrApplyBoardProposal(threadId, eventId, proposal, {
  aliasToBlockId = {},
  allowedSources,
  jobId = '',
  userBusy = false,
  baseSourceHash,
  baseRevision,
  userRevision,
  preview = false,
  legacyScene,
} = {}) {
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  if (!active?.snapshot) return { ok: false, status: 'rejected', reason: 'no_snapshot' };
  const wb = readWhiteboard(threadId, eventId);
  const protectedInfo = extractProtectedBlocks(wb.doc);

  if ((Object.keys(aliasToBlockId).length && (!baseSourceHash || !baseRevision)) ||
      (baseSourceHash && baseSourceHash !== active.sourceHash)) {
    return { ok: false, status: 'rejected', reason: 'stale_source' };
  }
  if (baseRevision != null && baseRevision !== active.revision) {
    return { ok: false, status: 'rejected', reason: 'revision_conflict' };
  }
  const busy = userBusy || isEditing(eventId) || (userRevision != null && userRevision !== wb.revision);
  let result;
  if (legacyScene) {
    const imported = importProgram(active.snapshot, legacyScene, protectedInfo.allProtected);
    if (!imported) return { ok: false, status: 'rejected', reason: 'empty_board' };
    result = { ok: true, status: busy ? 'deferred' : 'applied', ...imported };
  } else {
    result = applyBoardProposal({
      snapshot: active.snapshot, proposal, allowedSources, aliasToBlockId, jobId,
      userLayer: { ...wb.doc, editing: busy },
    });
  }
  if (preview) return result;
  if (result.status === 'deferred') {
    pendingProposals.set(eventId, {
      proposal, legacyScene,
      aliasToBlockId,
      allowedSources: allowedSources ? [...allowedSources] : undefined,
      jobId,
      baseSourceHash: active.sourceHash,
      baseRevision: active.revision,
      previewSummary: { count: proposal.operations?.length ?? result.nextSnapshot.order.length },
      at: Date.now(),
    });
    return result;
  }

  if (result.status === 'applied') {
    const hadVisualBefore = Boolean(snapshotScene(active.snapshot, protectedInfo.hidden, protectedInfo.allProtected));
    if (!snapshotScene(result.nextSnapshot, protectedInfo.hidden, protectedInfo.allProtected)) {
      return { ok: false, status: 'rejected', reason: 'invalid_presentation' };
    }
    const saved = saveBoardSnapshot({
      threadId,
      eventId,
      baseRevision: active.revision,
      sourceHash: active.sourceHash,
      jobId,
      kind: 'commit',
      snapshot: result.nextSnapshot,
      inverse: result.inverse,
      summary: { ...result.summary, initial: !hadVisualBefore },
      protectedFlag: protectedInfo.allProtected.size > 0,
    });
    if (!saved || saved.conflict) return { ok: false, status: 'rejected', reason: 'revision_conflict' };
    pendingProposals.delete(eventId);
    return { ...result, saved };
  }

  return result;
}

function applyPendingBoardProposal(threadId, eventId, decision = 'apply') {
  requireAnswerEvent(threadId, eventId);
  const pending = pendingProposals.get(eventId);
  if (!pending) return { ok: true, status: 'noop' };
  if (decision === 'dismiss' || decision === 'keep') {
    pendingProposals.delete(eventId);
    return { ok: true, status: 'dismissed' };
  }
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  if (active.sourceHash !== pending.baseSourceHash || active.revision !== pending.baseRevision) {
    pendingProposals.delete(eventId);
    return { ok: false, status: 'rejected', reason: 'stale_source' };
  }
  pendingProposals.delete(eventId);
  return stageOrApplyBoardProposal(threadId, eventId, pending.proposal, {
    baseSourceHash: pending.baseSourceHash, baseRevision: pending.baseRevision,
    aliasToBlockId: pending.aliasToBlockId,
    allowedSources: pending.allowedSources,
    jobId: pending.jobId, legacyScene: pending.legacyScene,
    userBusy: false,
  });
}

function undoTurnBoardCommit(threadId, eventId) {
  requireAnswerEvent(threadId, eventId);
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  if (!active?.snapshot || !active.inverse || !Object.keys(active.inverse).length) {
    return { ok: false, reason: 'nothing_to_undo' };
  }
  const undone = undoBoardCommit(active.snapshot, active.inverse, readWhiteboard(threadId, eventId).doc);
  if (!undone) return { ok: false, reason: 'undo_failed' };
  const saved = saveBoardSnapshot({
    threadId,
    eventId,
    baseRevision: active.revision,
    sourceHash: active.sourceHash,
    kind: 'undo',
    snapshot: undone,
    inverse: {},
    summary: { undoneRevision: active.revision },
  });
  return saved?.conflict ? { ok: false, reason: 'revision_conflict' } : { ok: true, snapshot: saved.snapshot };
}

function restoreTurnBoardBlock(threadId, eventId, blockId) {
  requireAnswerEvent(threadId, eventId);
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  const next = restoreArchivedBlock(active?.snapshot, blockId);
  if (!next) return { ok: false, reason: 'block_not_found' };
  const saved = saveBoardSnapshot({
    threadId,
    eventId,
    baseRevision: active.revision,
    sourceHash: active.sourceHash,
    kind: 'restore',
    snapshot: next,
    summary: { restoredBlockId: blockId },
  });
  return saved?.conflict ? { ok: false, reason: 'revision_conflict' } : { ok: true, snapshot: saved.snapshot };
}

function adoptTurnBoardCorrection(threadId, eventId, blockId) {
  requireAnswerEvent(threadId, eventId);
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  const next = adoptBlockCorrection(active?.snapshot, blockId);
  if (!next) return { ok: false, reason: 'no_correction' };
  const saved = saveBoardSnapshot({
    threadId,
    eventId,
    baseRevision: active.revision,
    sourceHash: active.sourceHash,
    kind: 'commit',
    snapshot: next,
    summary: { adoptedCorrectionId: blockId },
  });
  return saved?.conflict ? { ok: false, reason: 'revision_conflict' } : { ok: true, snapshot: saved.snapshot };
}

function pinTurnBoardBlock(threadId, eventId, blockId, blockRevision) {
  const { snapshot } = ensureLocalBoardSnapshot(threadId, eventId);
  const id = snapshotBlockId(blockId);
  const current = id === 'sys-intro' ? 1 : snapshot.blocks[id]?.revision;
  if (!current || (blockRevision && blockRevision !== current)) throw new Error('白板内容已更新，请刷新');
  blockRevision = current;
  return toggleWhiteboardPin(threadId, eventId, blockId, blockRevision);
}

module.exports = {
  setBoardEditing,
  projectBoardPresentation,
  prepareBoardEditor,
  ensureLocalBoardSnapshot,
  getTurnBoardState,
  stageOrApplyBoardProposal,
  applyPendingBoardProposal,
  undoTurnBoardCommit,
  restoreTurnBoardBlock,
  adoptTurnBoardCorrection,
  pinTurnBoardBlock,
};
