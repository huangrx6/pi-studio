'use strict';

// Dedicated SQLite persistence repository for board visual artifacts
// (`team_board_artifacts`), separating rich HTML/widget/diagram payloads and
// user interactive state (`state_json`) from `team_thread_events.payload_json`.
//
// Invariants:
// - `body_text` ONLY stores unwrapped, validated fragments/scenes (never the
//   compiled CSP/CSS/runtime sandbox document).
// - `state_json` stores user interactive selections/approvals/checklists
//   independently of `body_text` so interactions persist across restarts
//   without mutating the immutable artifact or invalidating answer hashes.
// - Foreign keys (`thread_id`, `event_id`) cascade on delete.

const { createHash, randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const MAX_STATE_BYTES = 8 * 1024;
const MAX_RETAINED_REVISIONS_PER_EVENT = 8;
const ALLOWED_MODES = new Set(['html', 'sketch', 'interactive', 'image', 'evolution']);
const ALLOWED_KINDS = new Set(['html', 'widget', 'canvas', 'openui', 'snapshot']);

function runInTx(studio, fn) {
  return studio.db.isTransaction ? fn() : studio.transaction(fn);
}

function sha256(text) {
  return createHash('sha256').update(String(text || '')).digest('hex');
}

function parseJsonSafe(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function sanitizeCardState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next = {};

  if (raw.chosen && typeof raw.chosen === 'object' && !Array.isArray(raw.chosen)) {
    const actionId = typeof raw.chosen.actionId === 'string' ? raw.chosen.actionId.trim().slice(0, 80) : '';
    const value = typeof raw.chosen.value === 'string' ? raw.chosen.value.trim().slice(0, 240) : '';
    const label = typeof raw.chosen.label === 'string' ? raw.chosen.label.trim().slice(0, 160) : '';
    if (actionId || value) {
      next.chosen = {
        ...(actionId ? { actionId } : {}),
        ...(value ? { value } : {}),
        ...(label ? { label } : {}),
        at: Number.isFinite(Number(raw.chosen.at)) ? Number(raw.chosen.at) : Date.now(),
      };
    }
  }

  if (raw.decision && typeof raw.decision === 'object' && !Array.isArray(raw.decision)) {
    const status = raw.decision.status === 'approved' || raw.decision.status === 'rejected'
      ? raw.decision.status
      : '';
    if (status) {
      const note = typeof raw.decision.note === 'string' ? raw.decision.note.trim().slice(0, 240) : '';
      next.decision = {
        status,
        ...(note ? { note } : {}),
        at: Number.isFinite(Number(raw.decision.at)) ? Number(raw.decision.at) : Date.now(),
      };
    }
  }

  if (raw.checks && typeof raw.checks === 'object' && !Array.isArray(raw.checks)) {
    const checks = {};
    let count = 0;
    for (const [k, v] of Object.entries(raw.checks)) {
      if (count >= 64) break;
      const key = String(k || '').trim().slice(0, 80);
      if (!key || !/^[a-zA-Z0-9._:-]+$/.test(key)) continue;
      if (typeof v === 'boolean') {
        checks[key] = v;
        count++;
      }
    }
    if (count > 0) next.checks = checks;
  }

  const encoded = JSON.stringify(next);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_STATE_BYTES) {
    throw new Error('卡片交互状态超出大小限制');
  }
  return next;
}

function mapArtifactRow(row) {
  if (!row) return null;
  return {
    revisionId: row.revision_id,
    threadId: row.thread_id,
    eventId: row.event_id,
    mode: row.mode,
    kind: row.kind,
    alt: row.alt || '',
    contentHash: row.content_hash,
    bodyText: row.body_text,
    state: parseJsonSafe(row.state_json, {}),
    meta: parseJsonSafe(row.meta_json, {}),
    isActive: Number(row.is_active) === 1,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function hasArtifactsTable(db) {
  try {
    const row = db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'weave_team_board_artifacts' LIMIT 1",
    ).get();
    return Boolean(row);
  } catch {
    return false;
  }
}

function pruneEventArtifacts(db, eventId) {
  const rows = db.prepare(
    'SELECT revision_id, mode, is_active, meta_json FROM weave_team_board_artifacts WHERE event_id = ? ORDER BY is_active DESC, updated_at DESC, created_at DESC',
  ).all(eventId);
  if (rows.length <= MAX_RETAINED_REVISIONS_PER_EVENT) return;

  // Always keep active, protected/pinned/undo-referenced revisions, and latest of each mode.
  const keep = new Set();
  const seenModes = new Set();
  for (const row of rows) {
    const meta = parseJsonSafe(row.meta_json, {});
    if (Number(row.is_active) === 1 || meta.protected === true || meta.pinned === true || meta.hasUndoRef === true) {
      keep.add(row.revision_id);
      seenModes.add(row.mode);
    } else if (!seenModes.has(row.mode)) {
      keep.add(row.revision_id);
      seenModes.add(row.mode);
    }
  }
  for (const row of rows) {
    if (keep.size >= MAX_RETAINED_REVISIONS_PER_EVENT) break;
    keep.add(row.revision_id);
  }

  const removeIds = rows.filter(r => !keep.has(r.revision_id)).map(r => r.revision_id);
  if (!removeIds.length) return;
  const placeholders = removeIds.map(() => '?').join(',');
  db.prepare(`DELETE FROM weave_team_board_artifacts WHERE revision_id IN (${placeholders})`).run(...removeIds);
}

function saveBoardArtifact({
  revisionId = randomUUID(),
  threadId,
  eventId,
  mode,
  kind,
  alt = '',
  bodyText,
  state = {},
  meta = {},
  activate = true,
} = {}) {
  if (!threadId || !eventId) throw new Error('保存画板内容缺少会话或事件标识');
  if (!ALLOWED_MODES.has(mode)) throw new Error(`不支持的画板模式：${mode}`);
  if (!ALLOWED_KINDS.has(kind)) throw new Error(`不支持的画板内容类型：${kind}`);
  if (typeof bodyText !== 'string' || !bodyText.trim()) throw new Error('画板内容不能为空');

  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return null;

  const now = Date.now();
  const safeState = sanitizeCardState(state);
  const safeMeta = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  const contentHash = sha256(bodyText);

  return runInTx(studio, () => {
    if (activate) {
      studio.db.prepare('UPDATE weave_team_board_artifacts SET is_active = 0 WHERE event_id = ? AND is_active = 1').run(eventId);
    }
    studio.db.prepare(`
      INSERT INTO weave_team_board_artifacts (
        revision_id, thread_id, event_id, mode, kind, alt, content_hash,
        body_text, state_json, meta_json, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(revision_id) DO UPDATE SET
        mode = excluded.mode,
        kind = excluded.kind,
        alt = excluded.alt,
        content_hash = excluded.content_hash,
        body_text = excluded.body_text,
        state_json = excluded.state_json,
        meta_json = excluded.meta_json,
        is_active = excluded.is_active,
        updated_at = excluded.updated_at
    `).run(
      revisionId,
      threadId,
      eventId,
      mode,
      kind,
      String(alt || '').trim().slice(0, 240),
      contentHash,
      bodyText,
      JSON.stringify(safeState),
      JSON.stringify(safeMeta),
      activate ? 1 : 0,
      now,
      now,
    );
    pruneEventArtifacts(studio.db, eventId);
    return mapArtifactRow(
      studio.db.prepare('SELECT * FROM weave_team_board_artifacts WHERE revision_id = ?').get(revisionId),
    );
  });
}

function getActiveBoardArtifactsForEvents(eventIds) {
  const map = new Map();
  if (!Array.isArray(eventIds) || !eventIds.length) return map;
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return map;

  const rows = studio.db.prepare(`
    SELECT * FROM weave_team_board_artifacts
    WHERE event_id IN (SELECT value FROM json_each(?)) AND is_active = 1
  `).all(JSON.stringify(eventIds));
  for (const row of rows) {
    map.set(row.event_id, mapArtifactRow(row));
  }
  return map;
}

function listAvailableModesForEvents(eventIds) {
  const map = new Map();
  if (!Array.isArray(eventIds) || !eventIds.length) return map;
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return map;

  const rows = studio.db.prepare(`
    SELECT DISTINCT event_id, mode FROM weave_team_board_artifacts
    WHERE event_id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(eventIds));
  for (const row of rows) {
    const list = map.get(row.event_id) || [];
    if (!list.includes(row.mode)) list.push(row.mode);
    map.set(row.event_id, list);
  }
  return map;
}

function getBoardArtifactByMode(threadId, eventId, mode) {
  if (!threadId || !eventId || !ALLOWED_MODES.has(mode)) return null;
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return null;
  const row = studio.db.prepare(`
    SELECT * FROM weave_team_board_artifacts
    WHERE thread_id = ? AND event_id = ? AND mode = ?
    ORDER BY is_active DESC, updated_at DESC, created_at DESC
    LIMIT 1
  `).get(threadId, eventId, mode);
  return mapArtifactRow(row);
}

function activateBoardArtifact(threadId, eventId, revisionId) {
  if (!threadId || !eventId || !revisionId) return null;
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return null;
  return runInTx(studio, () => {
    const existing = studio.db.prepare(
      'SELECT * FROM weave_team_board_artifacts WHERE revision_id = ? AND thread_id = ? AND event_id = ?',
    ).get(revisionId, threadId, eventId);
    if (!existing) return null;
    studio.db.prepare('UPDATE weave_team_board_artifacts SET is_active = 0 WHERE event_id = ? AND is_active = 1').run(eventId);
    studio.db.prepare('UPDATE weave_team_board_artifacts SET is_active = 1, updated_at = ? WHERE revision_id = ?').run(Date.now(), revisionId);
    return mapArtifactRow(studio.db.prepare('SELECT * FROM weave_team_board_artifacts WHERE revision_id = ?').get(revisionId));
  });
}

function listBoardArtifactHistory(threadId, eventId) {
  if (!threadId || !eventId) return [];
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return [];
  const rows = studio.db.prepare(`
    SELECT * FROM weave_team_board_artifacts
    WHERE thread_id = ? AND event_id = ?
    ORDER BY is_active DESC, created_at DESC
  `).all(threadId, eventId);
  return rows.map(mapArtifactRow);
}

function patchBoardArtifactState(threadId, eventId, revisionId, patch = {}) {
  if (!threadId || !eventId) throw new Error('更新卡片状态缺少会话或事件标识');
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return null;

  return runInTx(studio, () => {
    const row = revisionId
      ? studio.db.prepare(
        'SELECT * FROM weave_team_board_artifacts WHERE revision_id = ? AND thread_id = ? AND event_id = ?',
      ).get(revisionId, threadId, eventId)
      : studio.db.prepare(
        'SELECT * FROM weave_team_board_artifacts WHERE thread_id = ? AND event_id = ? AND is_active = 1 ORDER BY updated_at DESC LIMIT 1',
      ).get(threadId, eventId);
    if (!row) return null;

    const current = parseJsonSafe(row.state_json, {});
    const merged = {
      ...current,
      ...(patch.chosen !== undefined ? { chosen: patch.chosen } : {}),
      ...(patch.decision !== undefined ? { decision: patch.decision } : {}),
      ...(patch.checks && typeof patch.checks === 'object'
        ? { checks: { ...(current.checks || {}), ...patch.checks } }
        : {}),
    };
    const nextState = sanitizeCardState(merged);
    const now = Date.now();
    studio.db.prepare(
      'UPDATE weave_team_board_artifacts SET state_json = ?, updated_at = ? WHERE revision_id = ?',
    ).run(JSON.stringify(nextState), now, row.revision_id);
    return {
      revisionId: row.revision_id,
      state: nextState,
      updatedAt: now,
    };
  });
}

function deleteBoardArtifactsForEvents(eventIds) {
  if (!Array.isArray(eventIds) || !eventIds.length) return 0;
  const studio = getStudioDatabase();
  if (!hasArtifactsTable(studio.db)) return 0;
  const placeholders = eventIds.map(() => '?').join(',');
  const result = studio.db.prepare(
    `DELETE FROM weave_team_board_artifacts WHERE event_id IN (${placeholders})`,
  ).run(...eventIds);
  return Number(result?.changes || 0);
}

module.exports = {
  MAX_STATE_BYTES,
  sanitizeCardState,
  saveBoardArtifact,
  getActiveBoardArtifactsForEvents,
  listAvailableModesForEvents,
  getBoardArtifactByMode,
  activateBoardArtifact,
  listBoardArtifactHistory,
  patchBoardArtifactState,
  deleteBoardArtifactsForEvents,
};
