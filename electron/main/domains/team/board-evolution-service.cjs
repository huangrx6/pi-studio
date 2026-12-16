'use strict';

// Main-process coordinator for turn board presentation and whiteboard state.
const { getThreadEvent } = require('./team-thread-store.cjs');
const { readWhiteboard, toggleWhiteboardPin, extractProtectedBlocks } = require('./board-whiteboard.cjs');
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
} = require('./board-evolution.cjs');
const { extractAnswerText } = require('./board-answer.cjs');
const { parseOpenUI } = require('./board-openui.cjs');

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

function requireAnswerEvent(threadId, eventId) {
  const ev = getThreadEvent(eventId);
  if (!ev || ev.threadId !== threadId || ev.kind !== 'agent_turn') {
    throw new Error('找不到该轮回答');
  }
  return ev;
}

function ensureLocalBoardSnapshot(threadId, eventId, { event, persist = false, wb } = {}) {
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
  if (latestRow?.snapshot?.phase === phase && latestRow.sourceHash === boardSourceHash(input)) {
    return latestRow;
  }
  const userLayer = (wb || readWhiteboard(threadId, eventId)).doc;
  const localSnap = buildLocalBoardSnapshot({
    ...input,
    threadId,
    userEventId: ev.payload?.userEventId || '',
    answerEventId: ev.id,
    attemptId: ev.id,
    phase,
    lastSeq: Number(ev.payload?.boardSeq || 0),
    previousSnapshot: latestRow?.snapshot || null,
  });
  if (persist && phase !== 'live') {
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
    if (saved && !saved.conflict) return saved;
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
  return { ...buildEditorRequestPayload(snapshot), snapshot, userRevision: wb.revision };
}

function projectBoardPresentation(event, preview) {
  try {
    if (!event || event.kind !== 'agent_turn' || !event.threadId || !event.id) return undefined;
    if (preview?.scene?.kind === 'openui' && !isEditing(event.id)) {
      return {
        scene: preview.scene,
        kind: 'diagram',
        outcome: 'pending',
        phase: 'live',
        ids: [event.id],
        model: preview.model || '',
        at: Date.now(),
        alt: preview.scene.alt,
      };
    }
    const text = extractAnswerText(event);
    if (!text) return undefined;
    const streaming = Boolean(event.payload?.streaming || !event.resolved);
    const scene = parseOpenUI(text, { streaming });
    if (!scene) return undefined;
    return {
      scene,
      kind: 'diagram',
      outcome: streaming ? 'pending' : 'applied',
      phase: event.resolved ? 'ready' : 'live',
      ids: [event.id],
      model: String(event.payload?.model || ''),
      at: event.createdAt || Date.now(),
      alt: scene.alt,
    };
  } catch (error) {
    try {
      require('../logs/index.cjs').getAppLogger().warn('model', 'team.board_projection_failed', 'Board unavailable', {
        meta: { eventId: event?.id, errorName: error?.name },
      });
    } catch { /* best effort */ }
    return null;
  }
}

function getTurnBoardState(threadId, eventId) {
  const ev = requireAnswerEvent(threadId, eventId);
  const active = ensureLocalBoardSnapshot(threadId, eventId);
  const wb = readWhiteboard(threadId, eventId);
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
  return {
    snapshot: active?.snapshot || null,
    canUndo: false,
    commitSummary: active?.summary || null,
    pendingProposal: null,
    whiteboard: wb,
    budget,
    history,
  };
}

function stageOrApplyBoardProposal() {
  return { ok: false, status: 'rejected', reason: 'removed' };
}

function applyPendingBoardProposal(threadId, eventId) {
  requireAnswerEvent(threadId, eventId);
  return { ok: true, status: 'noop' };
}

function undoTurnBoardCommit(threadId, eventId) {
  requireAnswerEvent(threadId, eventId);
  return { ok: false, reason: 'no_undo' };
}

function restoreTurnBoardBlock(threadId, eventId) {
  requireAnswerEvent(threadId, eventId);
  return { ok: false, reason: 'removed' };
}

function adoptTurnBoardCorrection(threadId, eventId) {
  requireAnswerEvent(threadId, eventId);
  return { ok: false, reason: 'removed' };
}

function pinTurnBoardBlock(threadId, eventId, blockId, pinned) {
  requireAnswerEvent(threadId, eventId);
  return toggleWhiteboardPin(threadId, eventId, blockId, pinned);
}

module.exports = {
  setBoardEditing,
  ensureLocalBoardSnapshot,
  prepareBoardEditor,
  projectBoardPresentation,
  getTurnBoardState,
  stageOrApplyBoardProposal,
  applyPendingBoardProposal,
  undoTurnBoardCommit,
  restoreTurnBoardBlock,
  adoptTurnBoardCorrection,
  pinTurnBoardBlock,
};
