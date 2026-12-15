const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createThread, getThread, updateThread, appendThreadEvent, getThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
const { readWhiteboard, saveWhiteboard, toggleWhiteboardPin } = require('../../electron/main/domains/team/board-whiteboard.cjs');

test('session style and per-answer whiteboard survive restart without altering the transcript', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-whiteboard-'));
  const previous = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = path.join(cwd, 'test.sqlite');
  t.after(() => {
    closeStudioDatabase();
    if (previous) process.env.PI_STUDIO_DB = previous;
    else delete process.env.PI_STUDIO_DB;
    fs.rmSync(cwd, { force: true, recursive: true });
  });
  getStudioDatabase().upsertWorkspace({ cwd });
  const a = createThread(cwd, { boardStyle: 'poster' });
  const b = createThread(cwd, { boardStyle: 'sketch' });
  assert.equal(a.boardStyle, 'poster');
  assert.throws(() => updateThread(a.id, { boardStyle: 'untrusted' }), /风格/);
  updateThread(b.id, { boardStyle: 'poster' });
  updateThread(a.id, { boardStyle: 'sketch' });
  const user = appendThreadEvent(a.id, { kind: 'user_message' });
  const answer = appendThreadEvent(a.id, { kind: 'agent_turn', content: 'Response' });
  const other = appendThreadEvent(a.id, { kind: 'agent_turn' });
  const doc = { version: 1, width: 792, marks: [
    { id: 'a', kind: 'pen', color: 'red', x: 30, y: -4, points: [[0, 0], [5, 10]] },
    { id: 'b', kind: 'note', color: 'blue', x: 14, y: 6, text: '我的备注' },
    { id: 'c', kind: 'arrow', color: 'green', x: 22, y: 3, points: [[42, 16]] },
  ], offsets: { Chart1: [-28, 12] } };
  assert.throws(() => readWhiteboard(b.id, answer.id), /会话/);
  assert.throws(() => saveWhiteboard(b.id, answer.id, 0, doc), /会话/);
  assert.throws(() => saveWhiteboard(a.id, user.id, 0, doc), /回答/);
  for (const invalid of [{ width: 1 }, { html: '<script/>' }, { marks: [doc.marks[0], doc.marks[0]] },
    { offsets: { box: [NaN, 10] } }, { marks: [{ ...doc.marks[2], kind: 'unknown' }] }]) {
    assert.throws(() => saveWhiteboard(a.id, answer.id, 0, { ...doc, ...invalid }), /格式/);
  }
  assert.equal(saveWhiteboard(a.id, answer.id, 0, doc), 1);
  assert.throws(() => saveWhiteboard(a.id, answer.id, 0, doc), /其他窗口/);
  closeStudioDatabase();
  assert.equal(getThread(a.id).boardStyle, 'sketch');
  assert.equal(getThread(b.id).boardStyle, 'poster');
  assert.deepEqual(readWhiteboard(a.id, answer.id), { revision: 1, doc });
  assert.deepEqual(readWhiteboard(a.id, other.id), { revision: 0, doc: null });
  assert.deepEqual(getThreadEvent(answer.id), answer);
  assert.equal(saveWhiteboard(a.id, answer.id, 1, { ...doc, marks: [] }), 2);
  const prefix = 'blk-' + 'a'.repeat(63);
  const pins = { [prefix + 'x']: 1, [prefix + 'y']: 2 };
  saveWhiteboard(a.id, answer.id, 2, { ...doc, pins });
  assert.deepEqual(readWhiteboard(a.id, answer.id).doc.pins, pins);
  assert.throws(() => saveWhiteboard(a.id, answer.id, 3, { ...doc, pins: { [prefix + 'xy']: 1 } }), /格式/);
  saveWhiteboard(a.id, answer.id, 3, { ...doc, pins: { Chart1: 1, intro: 1, 'blk-intro': 3 } });
  assert.equal(toggleWhiteboardPin(a.id, answer.id, 'blk-Chart1').pinned, false);
  assert.deepEqual(toggleWhiteboardPin(a.id, answer.id, 'sys-intro').doc.pins, { 'blk-intro': 3 });
  const { db } = getStudioDatabase();
  db.prepare('DELETE FROM weave_team_thread_events WHERE id = ?').run(answer.id);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_team_board_whiteboards').get().n, 0);
});
