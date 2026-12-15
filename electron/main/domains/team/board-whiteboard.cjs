'use strict';

// Annotations belong to a single answer, outside the agent transcript and all generated versions.
const { z } = require('zod');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const coordinate = z.number().finite().min(-1e6).max(1e6);
const point = z.tuple([coordinate, coordinate]);
// Legacy keys are at most 64 characters. Snapshot IDs keep their entire
// 64-character payload when the UI adds its block namespace.
const blockKey = z.string().regex(/^(?:[A-Za-z][\w-]{0,63}|blk-[A-Za-z]\w{0,63})$/);
function snapshotBlockId(key) {
  if (key === 'board-intro' || key === 'intro') return 'sys-intro';
  return key.startsWith('blk-') ? key.slice(4) : key;
}
const common = {
  id: z.string().regex(/^[\w-]{1,64}$/),
  x: coordinate,
  y: coordinate,
  color: z.enum(['ink', 'blue', 'red', 'green', 'gold']),
  anchor: blockKey.optional(),
};
const mark = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.enum(['pen', 'marker']), points: z.array(point).min(1).max(8192) }),
  z.strictObject({ ...common, kind: z.enum(['arrow', 'box', 'ellipse']), points: z.tuple([point]) }),
  z.strictObject({ ...common, kind: z.enum(['text', 'note']), text: z.string().trim().min(1).max(2000) }),
]);
const whiteboard = z.strictObject({
  version: z.literal(1),
  width: z.number().int().min(260).max(1400),
  marks: z.array(mark).max(1200),
  offsets: z.record(blockKey, point),
  pins: z.record(blockKey, z.number().int().min(0)).optional(),
  hiddenByUser: z.array(blockKey).max(128).optional(),
}).refine(doc => Object.keys(doc.offsets).length <= 128
  && Object.keys(doc.pins || {}).length <= 128
  && new Set(doc.marks.map(m => m.id)).size === doc.marks.length);

function extractProtectedBlocks(doc) {
  const pinned = new Set(Object.keys(doc?.pins || {}).map(snapshotBlockId));
  const positioned = new Set(Object.keys(doc?.offsets || {}).map(snapshotBlockId));
  const annotated = new Set();
  for (const m of doc?.marks || []) {
    if (m?.anchor) annotated.add(snapshotBlockId(m.anchor));
  }
  const hidden = new Set((doc?.hiddenByUser || []).map(snapshotBlockId));
  const allProtected = new Set([...pinned, ...annotated, ...positioned, ...hidden]);
  return { pinned, positioned, annotated, hidden, allProtected };
}

function checkAnswer(db, threadId, eventId) {
  if (!db.prepare("SELECT 1 FROM weave_team_thread_events WHERE id = ? AND thread_id = ? AND kind = 'agent_turn'").get(eventId, threadId)) {
    throw new Error('当前会话没有这条回答');
  }
}

function readWhiteboard(threadId, eventId) {
  const { db } = getStudioDatabase();
  checkAnswer(db, threadId, eventId);
  const row = db.prepare('SELECT revision, body_json FROM weave_team_board_whiteboards WHERE event_id = ?').get(eventId);
  return row ? { revision: row.revision, doc: whiteboard.parse(JSON.parse(row.body_json)) } : { revision: 0, doc: null };
}

function saveWhiteboard(threadId, eventId, revision, doc) {
  if (Buffer.byteLength(JSON.stringify(doc) || '') > 2 * 1024 * 1024) throw new Error('白板已满，请删除部分笔迹');
  const parsed = whiteboard.safeParse(doc);
  if (!parsed.success) throw new Error('白板格式错误或内容超出限制');
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const { db } = studio;
    checkAnswer(db, threadId, eventId);
    const row = db.prepare('SELECT revision FROM weave_team_board_whiteboards WHERE event_id = ?').get(eventId);
    if ((row?.revision ?? 0) !== revision) throw new Error('其他窗口已更新白板，请重新打开后再编辑');
    db.prepare(`
      INSERT INTO weave_team_board_whiteboards (event_id, revision, body_json) VALUES (?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET revision = excluded.revision, body_json = excluded.body_json
    `).run(eventId, revision + 1, JSON.stringify(parsed.data));
    return revision + 1;
  });
}

function toggleWhiteboardPin(threadId, eventId, blockId, blockRevision = 1) {
  if (!blockKey.safeParse(blockId).success) throw new Error('无效的组件标识');
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const { db } = studio;
    checkAnswer(db, threadId, eventId);
    const row = db.prepare('SELECT revision, body_json FROM weave_team_board_whiteboards WHERE event_id = ?').get(eventId);
    const revision = row ? row.revision : 0;
    const base = row
      ? whiteboard.parse(JSON.parse(row.body_json))
      : { version: 1, width: 960, marks: [], offsets: {} };
    const pins = { ...(base.pins || {}) };
    const target = snapshotBlockId(blockId);
    const matching = Object.keys(pins).filter(key => snapshotBlockId(key) === target);
    const pinned = !matching.length;
    if (pinned) {
      pins[blockId] = Math.max(0, Math.floor(Number(blockRevision) || 0));
    } else {
      for (const key of matching) delete pins[key];
    }
    const nextDoc = { ...base, pins };
    const parsed = whiteboard.parse(nextDoc);
    db.prepare(`
      INSERT INTO weave_team_board_whiteboards (event_id, revision, body_json) VALUES (?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET revision = excluded.revision, body_json = excluded.body_json
    `).run(eventId, revision + 1, JSON.stringify(parsed));
    return { revision: revision + 1, pinned, doc: parsed };
  });
}

module.exports = { snapshotBlockId, readWhiteboard, saveWhiteboard, toggleWhiteboardPin, extractProtectedBlocks };
