'use strict';

// SQLite-backed atomic automatic draw budget (`team_board_budgets`) and
// versioned board snapshot/history persistence (`team_board_snapshots`).
//
// Invariants (Section 8.2 & 10.2):
// - Automatic diagram budget is keyed by `(thread_id, budget_key)` where
//   `budget_key = userEventId || answerEventId`. Shared across windows,
//   retries, resumes, timeouts, and restarts.
// - Once a request is marked `dispatched`, `completed`, or `failed`, automatic
//   budget is NEVER released. Only an explicitly undispatched reservation can
//   be released.
// - Snapshots use optimistic CAS on `baseRevision`, protect active/pinned/undo
//   revisions from pruning, and store pure JSON only.
const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const MAX_UNPROTECTED_SNAPSHOTS_PER_EVENT = 12;

function hasTable(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1").get(name));
  } catch {
    return false;
  }
}

function parseJson(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function reserveAutoBudget({ threadId, budgetKey, answerEventId, modelRef = '', jobId = randomUUID() }) {
  if (!threadId || !budgetKey || !answerEventId) return { reserved: false, reason: 'missing_key' };
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_budgets')) return { reserved: true, jobId, fallback: true };
  const now = Date.now();
  return studio.transaction(() => {
    const existing = studio.db.prepare(
      'SELECT status, job_id, model_ref FROM weave_team_board_budgets WHERE thread_id = ? AND budget_key = ?',
    ).get(threadId, budgetKey);
    if (existing) {
      return { reserved: false, reason: 'budget_exhausted', existing };
    }
    studio.db.prepare(`
      INSERT INTO weave_team_board_budgets (
        thread_id, budget_key, answer_event_id, status, model_ref, job_id, created_at, updated_at
      ) VALUES (?, ?, ?, 'reserved', ?, ?, ?, ?)
    `).run(threadId, budgetKey, answerEventId, String(modelRef || ''), jobId, now, now);
    return { reserved: true, jobId };
  });
}

function markBudgetDispatched(threadId, budgetKey, jobId) {
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_budgets')) return false;
  const info = studio.db.prepare(`
    UPDATE weave_team_board_budgets
    SET status = 'dispatched', updated_at = ?
    WHERE thread_id = ? AND budget_key = ? AND job_id = ? AND status = 'reserved'
  `).run(Date.now(), threadId, budgetKey, jobId);
  return Number(info?.changes || 0) > 0;
}

function markBudgetFinished(threadId, budgetKey, jobId, status = 'completed') {
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_budgets')) return false;
  const finalStatus = status === 'completed' ? 'completed' : 'failed';
  const info = studio.db.prepare(`
    UPDATE weave_team_board_budgets
    SET status = ?, updated_at = ?
    WHERE thread_id = ? AND budget_key = ? AND job_id = ?
  `).run(finalStatus, Date.now(), threadId, budgetKey, jobId);
  return Number(info?.changes || 0) > 0;
}

// Release ONLY if the request was definitively never sent over the wire.
function releaseUndispatchedBudget(threadId, budgetKey, jobId) {
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_budgets')) return false;
  const info = studio.db.prepare(`
    DELETE FROM weave_team_board_budgets
    WHERE thread_id = ? AND budget_key = ? AND job_id = ? AND status = 'reserved'
  `).run(threadId, budgetKey, jobId);
  return Number(info?.changes || 0) > 0;
}

function getAutoBudget(threadId, budgetKey) {
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_budgets')) return null;
  const row = studio.db.prepare(
    'SELECT * FROM weave_team_board_budgets WHERE thread_id = ? AND budget_key = ?',
  ).get(threadId, budgetKey);
  if (!row) return null;
  return {
    threadId: row.thread_id,
    budgetKey: row.budget_key,
    answerEventId: row.answer_event_id,
    status: row.status,
    modelRef: row.model_ref,
    jobId: row.job_id,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function mapSnapshotRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    threadId: row.thread_id,
    eventId: row.event_id,
    revision: Number(row.revision) || 0,
    baseRevision: Number(row.base_revision) || 0,
    sourceHash: row.source_hash || '',
    jobId: row.job_id || '',
    kind: row.kind || 'local',
    snapshot: parseJson(row.snapshot_json, null),
    inverse: parseJson(row.inverse_json, null),
    summary: parseJson(row.summary_json, null),
    isActive: Number(row.is_active) === 1,
    protected: Number(row.protected) === 1,
    createdAt: Number(row.created_at) || 0,
  };
}

function pruneSnapshots(db, eventId) {
  const rows = db.prepare(
    'SELECT id, revision, is_active, protected, inverse_json FROM weave_team_board_snapshots WHERE event_id = ? ORDER BY revision DESC',
  ).all(eventId);
  if (rows.length <= MAX_UNPROTECTED_SNAPSHOTS_PER_EVENT) return;

  const keep = new Set();
  for (const row of rows) {
    if (Number(row.is_active) === 1 || Number(row.protected) === 1) {
      keep.add(row.id);
      const inv = parseJson(row.inverse_json, null);
      if (inv && Number.isInteger(inv.targetRevision)) {
        const refRow = rows.find(r => Number(r.revision) === inv.targetRevision);
        if (refRow) keep.add(refRow.id);
      }
    }
  }
  let regularCount = 0;
  for (const row of rows) {
    if (keep.has(row.id)) continue;
    if (regularCount < MAX_UNPROTECTED_SNAPSHOTS_PER_EVENT) {
      keep.add(row.id);
      regularCount++;
    }
  }
  const drop = rows.filter(r => !keep.has(r.id)).map(r => r.id);
  if (!drop.length) return;
  const placeholders = drop.map(() => '?').join(',');
  db.prepare(`DELETE FROM weave_team_board_snapshots WHERE id IN (${placeholders})`).run(...drop);
}

function saveBoardSnapshot({
  threadId,
  eventId,
  baseRevision = null,
  sourceHash = '',
  jobId = '',
  kind = 'local',
  snapshot,
  inverse = {},
  summary = {},
  protectedFlag = false,
}) {
  if (!threadId || !eventId || !snapshot) throw new Error('保存白板快照缺少必要参数');
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_snapshots')) return null;

  return studio.transaction(() => {
    const { db } = studio;
    const latest = db.prepare(
      'SELECT id, revision, job_id FROM weave_team_board_snapshots WHERE event_id = ? ORDER BY revision DESC LIMIT 1',
    ).get(eventId);
    const currentRev = latest ? Number(latest.revision) : 0;
    if (jobId && latest && latest.job_id === jobId) {
      return mapSnapshotRow(db.prepare('SELECT * FROM weave_team_board_snapshots WHERE id = ?').get(latest.id));
    }
    if (baseRevision !== null && baseRevision !== currentRev) {
      return { conflict: true, currentRevision: currentRev };
    }
    const nextRev = currentRev + 1;
    const stamped = { ...snapshot, revision: nextRev };
    db.prepare('UPDATE weave_team_board_snapshots SET is_active = 0 WHERE event_id = ? AND is_active = 1').run(eventId);
    const id = randomUUID();
    const now = Date.now();
    db.prepare(`
      INSERT INTO weave_team_board_snapshots (
        id, thread_id, event_id, revision, base_revision, source_hash, job_id, kind,
        snapshot_json, inverse_json, summary_json, is_active, protected, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      id,
      threadId,
      eventId,
      nextRev,
      currentRev,
      String(sourceHash || ''),
      String(jobId || ''),
      String(kind || 'local'),
      JSON.stringify(stamped),
      JSON.stringify(inverse || {}),
      JSON.stringify(summary || {}),
      protectedFlag ? 1 : 0,
      now,
    );
    pruneSnapshots(db, eventId);
    return mapSnapshotRow(db.prepare('SELECT * FROM weave_team_board_snapshots WHERE id = ?').get(id));
  });
}

function getLatestBoardSnapshot(eventId) {
  if (!eventId) return null;
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_snapshots')) return null;
  const row = studio.db.prepare(
    'SELECT * FROM weave_team_board_snapshots WHERE event_id = ? AND is_active = 1 ORDER BY revision DESC LIMIT 1',
  ).get(eventId);
  return mapSnapshotRow(row);
}

function getBoardSnapshotByRevision(eventId, revision) {
  if (!eventId || !Number.isInteger(revision)) return null;
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_snapshots')) return null;
  const row = studio.db.prepare(
    'SELECT * FROM weave_team_board_snapshots WHERE event_id = ? AND revision = ? LIMIT 1',
  ).get(eventId, revision);
  return mapSnapshotRow(row);
}

function listBoardSnapshotHistory(eventId, limit = 20) {
  if (!eventId) return [];
  const studio = getStudioDatabase();
  if (!hasTable(studio.db, 'weave_team_board_snapshots')) return [];
  const rows = studio.db.prepare(
    'SELECT * FROM weave_team_board_snapshots WHERE event_id = ? ORDER BY revision DESC LIMIT ?',
  ).all(eventId, Math.max(1, Math.min(50, limit)));
  return rows.map(mapSnapshotRow);
}

module.exports = {
  reserveAutoBudget,
  markBudgetDispatched,
  markBudgetFinished,
  releaseUndispatchedBudget,
  getAutoBudget,
  saveBoardSnapshot,
  getLatestBoardSnapshot,
  getBoardSnapshotByRevision,
  listBoardSnapshotHistory,
};
