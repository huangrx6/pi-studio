'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-round-graph-'));
process.env.PI_STUDIO_USER_DATA = tempRoot;

const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { collectRoundSubtree } = require('../../electron/main/domains/team/team-round-graph.cjs');
const {
  appendThreadEvent,
  createThread,
  deleteThreadRoundEvents,
  getThread,
  listThreadEvents,
  updateThread,
} = require('../../electron/main/domains/team/team-thread-store.cjs');
const { attachEventImages } = require('../../electron/main/domains/team/board-images.cjs');
const { executionTurn } = require('../../electron/main/domains/team/team-turn-context.cjs');

const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

test.after(() => {
  try { closeStudioDatabase(); } catch { /* ignore */ }
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('collectRoundSubtree traverses full downstream branch and includes steered & auxiliary events', () => {
  const events = [
    { id: 'u0', kind: 'user_message', content: '根问题', payload: { parentAnswerEventId: null }, resolved: true },
    { id: 'a0', kind: 'agent_turn', content: '根回答', payload: { userEventId: 'u0', parentAnswerEventId: null }, resolved: true },
    { id: 'uA', kind: 'user_message', content: '分支 A', payload: { parentAnswerEventId: 'a0' }, resolved: true },
    { id: 'aA', kind: 'agent_turn', content: '回答 A', payload: { userEventId: 'uA', parentAnswerEventId: 'a0' }, resolved: true },
    { id: 'uA_steer', kind: 'user_message', content: '插话 A', payload: { steeredIntoAnswerEventId: 'aA' }, resolved: true },
    { id: 'planA', kind: 'plan_proposal', content: '计划 A', payload: { answerEventId: 'aA' }, resolved: true },
    { id: 'uA1', kind: 'user_message', content: '子孙 A1', payload: { parentAnswerEventId: 'aA' }, resolved: true },
    { id: 'aA1', kind: 'agent_turn', content: '回答 A1', payload: { userEventId: 'uA1', parentAnswerEventId: 'aA' }, resolved: true },
    { id: 'uB', kind: 'user_message', content: '兄弟 B', payload: { parentAnswerEventId: 'a0' }, resolved: true },
    { id: 'aB', kind: 'agent_turn', content: '回答 B', payload: { userEventId: 'uB', parentAnswerEventId: 'a0' }, resolved: true },
  ];

  const subA = collectRoundSubtree(events, { roundId: 'uA', answerEventId: 'aA' });
  assert.deepEqual(subA.roundIds, ['uA', 'uA1']);
  assert.deepEqual(subA.answerEventIds, ['aA', 'aA1']);
  assert.equal(subA.descendantCount, 1);
  assert.equal(subA.totalRoundCount, 2);
  assert.equal(subA.remainingRoundCount, 2); // Root + sibling B survive
  assert.ok(subA.eventIds.includes('uA_steer'));
  assert.ok(subA.eventIds.includes('planA'));
  assert.ok(!subA.eventIds.includes('uB'));
  assert.ok(!subA.eventIds.includes('aB'));

  const subRoot = collectRoundSubtree(events, { roundId: 'u0' });
  assert.equal(subRoot.totalRoundCount, 4);
  assert.equal(subRoot.descendantCount, 3);
  assert.equal(subRoot.remainingRoundCount, 0);
});

test('deleteThreadRoundEvents cascades subtree + images, prunes cross-branch refs, detaches session & preserves usage totals', () => {
  const ws = path.join(tempRoot, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  const thread = createThread(ws, { title: '级联删除测试', engineId: 'pi-studio', isolation: 'workspace' });
  updateThread(thread.id, {
    durableConversationId: `team-task-${thread.id}`,
    engineSessionId: `team-task-${thread.id}`,
    totalTokens: 12345,
    totalCostUsd: 0.42,
  });

  const u0 = appendThreadEvent(thread.id, { kind: 'user_message', content: '根问题', payload: { parentAnswerEventId: null }, resolved: true });
  const a0 = appendThreadEvent(thread.id, { kind: 'agent_turn', content: '根回答', payload: { userEventId: u0.id, parentAnswerEventId: null }, resolved: true });

  const uA = appendThreadEvent(thread.id, { kind: 'user_message', content: '分支 A', payload: { parentAnswerEventId: a0.id }, resolved: true });
  const aA = appendThreadEvent(thread.id, { kind: 'agent_turn', content: '回答 A', payload: { userEventId: uA.id, parentAnswerEventId: a0.id }, resolved: true });
  attachEventImages(uA.id, [{ dataUrl: pixel, alt: '用户附图 A' }]);

  const uA1 = appendThreadEvent(thread.id, { kind: 'user_message', content: '子孙 A1', payload: { parentAnswerEventId: aA.id }, resolved: true });
  const aA1 = appendThreadEvent(thread.id, { kind: 'agent_turn', content: '回答 A1', payload: { userEventId: uA1.id, parentAnswerEventId: aA.id }, resolved: true });

  // Surviving sibling branch B has a manual context reference & quote pointing at aA
  const uB = appendThreadEvent(thread.id, {
    kind: 'user_message',
    content: '兄弟 B',
    payload: {
      parentAnswerEventId: a0.id,
      quoted: { roundId: uA.id, answerEventId: aA.id },
      contextAnswerIds: [a0.id, aA.id],
    },
    resolved: true,
  });
  const aB = appendThreadEvent(thread.id, { kind: 'agent_turn', content: '回答 B', payload: { userEventId: uB.id, parentAnswerEventId: a0.id }, resolved: true });

  const receipt = deleteThreadRoundEvents(thread.id, { roundId: uA.id, answerEventId: aA.id });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.deletedCount, 2);
  assert.equal(receipt.descendantCount, 1);
  assert.deepEqual(receipt.deletedRoundIds, [uA.id, uA1.id]);
  assert.deepEqual(receipt.deletedAnswerIds, [aA.id, aA1.id]);

  // Surviving events: Root (u0, a0) and Sibling B (uB, aB) only
  const remaining = listThreadEvents(thread.id, { limit: null });
  assert.deepEqual(remaining.map(e => e.id), [u0.id, a0.id, uB.id, aB.id]);

  // Dangling quote & contextAnswerIds on sibling B were pruned cleanly
  const siblingUser = remaining.find(e => e.id === uB.id);
  assert.equal(siblingUser.payload.quoted, undefined);
  assert.deepEqual(siblingUser.payload.contextAnswerIds, [a0.id]);

  // Board images on deleted subtree were removed
  const { n: imgCount } = getStudioDatabase().db.prepare('SELECT COUNT(*) AS n FROM weave_team_board_images WHERE event_id = ?').get(uA.id);
  assert.equal(imgCount, 0);

  // Active session pointers detached (preventing ghost memory) while usage totals stay 100% intact
  const freshThread = getThread(thread.id);
  assert.equal(freshThread.durableConversationId, '');
  assert.equal(freshThread.engineSessionId, '');
  assert.equal(freshThread.totalTokens, 12345);
  assert.equal(freshThread.totalCostUsd, 0.42);

  // Next follow-up turn after deletion cleanly resets/isolates session so deleted A/A1 never leak back
  const uNext = appendThreadEvent(thread.id, { kind: 'user_message', content: '新问题', payload: { parentAnswerEventId: aB.id }, resolved: true });
  const plan = executionTurn(freshThread, { userEventId: uNext.id });
  assert.equal(plan.isolateContext, true);
  assert.equal(plan.resetSession, true);
  assert.deepEqual(plan.replayAnswerIds, [a0.id, aB.id]);
});
