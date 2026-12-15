'use strict';

/**
 * Pure DAG model for Team Thread Q&A rounds.
 *
 * Keeps round grouping, parent-child lineage resolution, and downstream subtree
 * collection completely decoupled from SQLite, Durable runtime, and UI code so
 * pre-delete guards, atomic cascade deletion, and tests share one source of truth.
 */

function isSettledAnswerEvent(event) {
  return Boolean(
    event
    && event.kind === 'agent_turn'
    && event.resolved !== false
    && !event.payload?.streaming
    && !event.payload?.error
    && !event.payload?.interrupted
    && !event.payload?.cancelled
    && !event.payload?.stopped
    && event.payload?.hasAnswer !== false
    && typeof event.content === 'string'
    && event.content.trim(),
  );
}

/**
 * Group raw `team_thread_events` (chronological order) into logical rounds
 * and resolve canonical parent edges (`parentRoundId`).
 */
function buildRoundGraph(events = []) {
  const byId = new Map(events.map(ev => [ev.id, ev]));
  const groupedUserOwner = new Map();
  for (const ev of events) {
    if (ev.kind !== 'agent_turn') continue;
    const ids = Array.isArray(ev.payload?.userEventIds) ? ev.payload.userEventIds : [];
    const primary = typeof ev.payload?.userEventId === 'string' ? ev.payload.userEventId : ids[0];
    if (primary) {
      for (const uid of ids) {
        if (typeof uid === 'string') groupedUserOwner.set(uid, primary);
      }
    }
  }

  const rounds = [];
  const byRoundId = new Map();
  const byQuestionId = new Map();
  const byAnswerId = new Map();
  let lastSettledRound = null;

  const ensureRound = (id, parentRoundId) => {
    const existing = byRoundId.get(id);
    if (existing) return existing;
    const round = {
      id,
      parentRoundId: parentRoundId ?? null,
      questionId: null,
      answerId: null,
      eventIds: new Set(),
      userEventIds: new Set(),
      children: [],
    };
    rounds.push(round);
    byRoundId.set(id, round);
    return round;
  };

  for (const ev of events) {
    const p = ev.payload || {};
    if (ev.kind === 'user_message') {
      if (typeof p.steeredIntoAnswerEventId === 'string' && byAnswerId.has(p.steeredIntoAnswerEventId)) {
        const owner = byAnswerId.get(p.steeredIntoAnswerEventId);
        owner.eventIds.add(ev.id);
        owner.userEventIds.add(ev.id);
        byQuestionId.set(ev.id, owner);
        continue;
      }
      const primaryId = groupedUserOwner.get(ev.id) || ev.id;
      if (primaryId !== ev.id && byQuestionId.has(primaryId)) {
        const owner = byQuestionId.get(primaryId);
        owner.eventIds.add(ev.id);
        owner.userEventIds.add(ev.id);
        byQuestionId.set(ev.id, owner);
        continue;
      }
      const explicitParentAnswer = typeof p.parentAnswerEventId === 'string'
        ? p.parentAnswerEventId
        : (typeof p.from?.answerEventId === 'string' ? p.from.answerEventId : undefined);
      const parentRound = explicitParentAnswer !== undefined
        ? (byAnswerId.get(explicitParentAnswer) || null)
        : (p.parentAnswerEventId === null ? null : lastSettledRound);
      const round = ensureRound(ev.id, parentRound?.id ?? null);
      round.questionId = ev.id;
      round.eventIds.add(ev.id);
      round.userEventIds.add(ev.id);
      byQuestionId.set(ev.id, round);
      continue;
    }

    if (ev.kind === 'agent_turn') {
      const uid = typeof p.userEventId === 'string' ? p.userEventId : '';
      const last = rounds.at(-1);
      let round = uid ? byQuestionId.get(uid) : (last && !last.answerId && last.questionId ? last : null);
      if (!round) {
        const explicitParentAnswer = typeof p.parentAnswerEventId === 'string' ? p.parentAnswerEventId : undefined;
        const parentRound = explicitParentAnswer !== undefined
          ? (byAnswerId.get(explicitParentAnswer) || null)
          : (p.parentAnswerEventId === null ? null : lastSettledRound);
        round = ensureRound(ev.id, parentRound?.id ?? null);
      }
      if (typeof p.parentAnswerEventId === 'string') {
        const parent = byAnswerId.get(p.parentAnswerEventId);
        if (parent && parent.id !== round.id) round.parentRoundId = parent.id;
      } else if (p.parentAnswerEventId === null) {
        round.parentRoundId = null;
      }
      round.answerId = ev.id;
      round.eventIds.add(ev.id);
      const linkedUsers = Array.isArray(p.userEventIds) ? p.userEventIds : [];
      for (const linkedUid of linkedUsers) {
        if (typeof linkedUid === 'string' && byId.get(linkedUid)?.kind === 'user_message') {
          round.eventIds.add(linkedUid);
          round.userEventIds.add(linkedUid);
          byQuestionId.set(linkedUid, round);
        }
      }
      byAnswerId.set(ev.id, round);
      if (isSettledAnswerEvent(ev)) lastSettledRound = round;
      continue;
    }

    if (ev.kind === 'plan_proposal' || ev.kind === 'escalation' || ev.kind === 'permission_request') {
      const owner = typeof p.answerEventId === 'string' ? byAnswerId.get(p.answerEventId) : null;
      if (owner) owner.eventIds.add(ev.id);
    }
  }

  // Catch any late steered user_message whose target answer appeared after it
  for (const ev of events) {
    if (ev.kind === 'user_message' && typeof ev.payload?.steeredIntoAnswerEventId === 'string') {
      const owner = byAnswerId.get(ev.payload.steeredIntoAnswerEventId);
      if (owner) {
        owner.eventIds.add(ev.id);
        owner.userEventIds.add(ev.id);
      }
    }
  }

  // Build adjacency lists (parent -> children)
  for (const round of rounds) {
    if (round.parentRoundId && byRoundId.has(round.parentRoundId) && round.parentRoundId !== round.id) {
      byRoundId.get(round.parentRoundId).children.push(round.id);
    }
  }

  return { rounds, byRoundId, byQuestionId, byAnswerId };
}

/**
 * Resolve a target round (`roundId` or `answerEventId`) and collect the entire
 * downstream subtree (the target round plus every descendant round and all their
 * owned events).
 */
function collectRoundSubtree(events, { roundId, answerEventId } = {}) {
  const graph = buildRoundGraph(events);
  let root = null;
  if (typeof answerEventId === 'string' && answerEventId.trim()) {
    root = graph.byAnswerId.get(answerEventId.trim()) || graph.byRoundId.get(answerEventId.trim()) || null;
  }
  if (!root && typeof roundId === 'string' && roundId.trim()) {
    const clean = roundId.trim();
    root = graph.byRoundId.get(clean) || graph.byQuestionId.get(clean) || graph.byAnswerId.get(clean) || null;
  }
  if (!root) return null;

  const visited = new Set([root.id]);
  const queue = [root.id];
  const subtreeRounds = [];
  while (queue.length > 0) {
    const currentId = queue.shift();
    const node = graph.byRoundId.get(currentId);
    if (!node) continue;
    subtreeRounds.push(node);
    for (const childId of node.children) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }

  const eventIds = new Set();
  const roundIds = [];
  const answerEventIds = [];
  const userEventIds = [];
  for (const node of subtreeRounds) {
    roundIds.push(node.id);
    if (node.answerId) answerEventIds.push(node.answerId);
    for (const uid of node.userEventIds) userEventIds.push(uid);
    for (const eid of node.eventIds) eventIds.add(eid);
  }

  const remainingRounds = graph.rounds.filter(r => !visited.has(r.id));
  return {
    rootRound: root,
    subtreeRounds,
    descendantCount: Math.max(0, subtreeRounds.length - 1),
    totalRoundCount: subtreeRounds.length,
    roundIds,
    answerEventIds,
    userEventIds,
    eventIds: [...eventIds],
    remainingRoundCount: remainingRounds.length,
  };
}

module.exports = {
  buildRoundGraph,
  collectRoundSubtree,
  isSettledAnswerEvent,
};
