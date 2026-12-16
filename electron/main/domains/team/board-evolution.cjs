'use strict';

// Minimal board snapshot metadata helpers (local Markdown-to-visual guessing
// and custom board-kit proposal editing have been removed in favor of
// single-pass official OpenUI Lang generation).
const { createHash } = require('node:crypto');

function sha256(text) {
  return createHash('sha256').update(String(text || '')).digest('hex');
}

function boardSourceHash({ answerText = '', todos = [], diffStats = null } = {}) {
  return sha256(JSON.stringify({
    answerText: String(answerText || ''),
    todos: Array.isArray(todos) ? todos : [],
    diffStats: diffStats || null,
  }));
}

function buildLocalBoardSnapshot({
  answerText = '',
  todos = [],
  diffStats = null,
  threadId = '',
  userEventId = '',
  answerEventId = '',
  attemptId = '',
  phase = 'live',
  lastSeq = 0,
  previousSnapshot = null,
} = {}) {
  const sourceHash = boardSourceHash({ answerText, todos, diffStats });
  const revision = previousSnapshot ? Number(previousSnapshot.revision || 0) + 1 : 1;
  return {
    version: 1,
    threadId,
    userEventId,
    answerEventId,
    attemptId,
    phase,
    revision,
    lastSeq,
    sourceHash,
    heading: '',
    summary: '',
    blocks: {},
    order: [],
    sources: {},
    visualProjection: true,
  };
}

function needsModelEnhancement() {
  return false;
}

function buildEditorRequestPayload(snapshot) {
  return {
    payload: { sources: {}, blocks: {} },
    baseRevision: snapshot?.revision || 0,
    baseSourceHash: snapshot?.sourceHash || '',
    aliasToBlockId: {},
  };
}

function extractClosedProposalOperations() {
  return [];
}

function validateBoardProposal() {
  return { valid: false, reason: 'removed', errors: [] };
}

function applyBoardProposal() {
  return { ok: false, status: 'rejected', reason: 'removed' };
}

function undoBoardCommit(snapshot) {
  return snapshot || null;
}

function restoreArchivedBlock(snapshot) {
  return snapshot || null;
}

function adoptBlockCorrection(snapshot) {
  return snapshot || null;
}

module.exports = {
  boardSourceHash,
  buildLocalBoardSnapshot,
  needsModelEnhancement,
  buildEditorRequestPayload,
  extractClosedProposalOperations,
  validateBoardProposal,
  applyBoardProposal,
  undoBoardCommit,
  restoreArchivedBlock,
  adoptBlockCorrection,
};
