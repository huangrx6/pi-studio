/**
 * Per-conversation watch epoch + rev ring buffer + 60ms assistant.delta coalescing.
 *
 * Adapts Pi Studio's in-memory `conversations.cjs` watch lifecycle to Section 9:
 * - Each active watch instance gets a random `epochId` shared across all remote subscribers.
 * - Ring buffer keeps the latest 2,000 events or 10 minutes per epoch.
 * - `assistant.delta` events are coalesced every 60ms with continuous `rev`.
 * - Terminal / run / permission / todo / diff events flush immediately.
 */

const { randomUUID } = require('node:crypto');

const MAX_RING_EVENTS = 2_000;
const RING_TTL_MS = 10 * 60 * 1000;
const DELTA_COALESCE_MS = 40;

function createRemoteEventBridge({
  subscribeConversationFn,
  unsubscribeConversationFn,
  now = () => Date.now(),
} = {}) {
  const streams = new Map(); // convId -> { epochId, rev, buffer, subscribers: Map<subId, fn>, deltaText, deltaTimer, ownerId }

  async function ensureStream(convId) {
    let entry = streams.get(convId);
    if (entry) return entry;
    const ownerId = `remote-control:${convId}:${randomUUID().slice(0, 8)}`;
    entry = {
      convId,
      epochId: randomUUID(),
      rev: 0,
      buffer: [],
      subscribers: new Map(),
      pendingDelta: null,
      lastDeltaSignature: '',
      deltaTimer: null,
      ownerId,
      disposed: false,
    };
    streams.set(convId, entry);

    if (typeof subscribeConversationFn === 'function') {
      try {
        await subscribeConversationFn(convId, ownerId, (event) => {
          handleUpstreamEvent(entry, event);
        });
      } catch (err) {
        streams.delete(convId);
        throw err;
      }
    }
    return entry;
  }

  function pruneRing(entry, nowMs) {
    const cutoff = nowMs - RING_TTL_MS;
    while (entry.buffer.length > 0 && (entry.buffer.length > MAX_RING_EVENTS || entry.buffer[0].ts < cutoff)) {
      entry.buffer.shift();
    }
  }

  function publishEvent(entry, type, data) {
    if (entry.disposed) return;
    const ts = now();
    entry.rev += 1;
    const evt = {
      t: 'evt',
      stream: `conv:${entry.convId}`,
      epochId: entry.epochId,
      rev: entry.rev,
      type,
      data,
    };
    entry.buffer.push({ rev: entry.rev, ts, evt });
    pruneRing(entry, ts);
    for (const send of entry.subscribers.values()) {
      try { send(evt); } catch { /* ignore closed subscriber */ }
    }
  }

  function flushDelta(entry) {
    if (entry.deltaTimer) {
      clearTimeout(entry.deltaTimer);
      entry.deltaTimer = null;
    }
    if (!entry.pendingDelta) return;
    const payload = entry.pendingDelta;
    entry.pendingDelta = null;
    const sig = `${payload.text?.length || 0}:${payload.thinking?.length || 0}:${payload.toolCalls?.length || 0}:${payload.text?.slice(-24) || ''}:${payload.thinking?.slice(-16) || ''}`;
    if (sig === entry.lastDeltaSignature) return;
    entry.lastDeltaSignature = sig;
    publishEvent(entry, 'assistant.delta', payload);
  }

  function handleUpstreamEvent(entry, event) {
    if (!event || entry.disposed) return;
    if (event.type === 'assistant.updated') {
      const blocks = Array.isArray(event.payload?.message?.content) ? event.payload.message.content : [];
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text || '').join('');
      const thinking = blocks.filter((b) => b?.type === 'thinking').map((b) => b.thinking || '').join('');
      const toolCalls = blocks
        .filter((b) => b?.type === 'toolCall' || b?.type === 'tool_use')
        .map((b) => ({
          id: b.id ? String(b.id) : '',
          name: String(b.name || 'tool'),
        }));
      if (!text && !thinking && toolCalls.length === 0) return;
      const nextPayload = { text };
      if (thinking) nextPayload.thinking = thinking;
      if (toolCalls.length > 0) nextPayload.toolCalls = toolCalls;
      entry.pendingDelta = nextPayload;
      if (!entry.deltaTimer) {
        entry.deltaTimer = setTimeout(() => flushDelta(entry), DELTA_COALESCE_MS);
        entry.deltaTimer.unref?.();
      }
      return;
    }
    // Immediate events flush pending delta first to preserve ordering.
    flushDelta(entry);
    entry.lastDeltaSignature = '';
    if (event.type === 'stream.closed') {
      // Watch ended; invalidate epoch so next subscribe triggers snapshot_required.
      disposeStream(entry.convId);
      return;
    }
    publishEvent(entry, event.type, event.payload ?? {});
  }

  async function subscribe({ convId, subscriberId, epochId, fromRev, send }) {
    const entry = await ensureStream(convId);
    entry.subscribers.set(subscriberId, send);
    const nowMs = now();
    pruneRing(entry, nowMs);

    const hasEpochMatch = Boolean(epochId) && epochId === entry.epochId;
    const earliestRev = entry.buffer.length > 0 ? entry.buffer[0].rev : entry.rev + 1;
    const requestedRev = Number.isInteger(fromRev) ? fromRev : -1;

    if (hasEpochMatch && (requestedRev === entry.rev || (requestedRev >= earliestRev - 1 && requestedRev <= entry.rev))) {
      const replay = entry.buffer
        .filter((item) => item.rev > requestedRev)
        .map((item) => item.evt);
      return {
        mode: 'replay',
        epochId: entry.epochId,
        latestRev: entry.rev,
        replay,
      };
    }

    return {
      mode: 'snapshot_required',
      epochId: entry.epochId,
      latestRev: entry.rev,
      replay: [],
    };
  }

  function unsubscribe({ convId, subscriberId }) {
    const entry = streams.get(convId);
    if (!entry) return;
    entry.subscribers.delete(subscriberId);
    if (entry.subscribers.size === 0) {
      disposeStream(convId);
    }
  }

  function unsubscribeAll(subscriberId) {
    for (const convId of [...streams.keys()]) {
      unsubscribe({ convId, subscriberId });
    }
  }

  function getEpochCursor(convId) {
    const entry = streams.get(convId);
    if (!entry) return null;
    return { epochId: entry.epochId, rev: entry.rev };
  }

  function disposeStream(convId) {
    const entry = streams.get(convId);
    if (!entry) return;
    entry.disposed = true;
    if (entry.deltaTimer) {
      clearTimeout(entry.deltaTimer);
      entry.deltaTimer = null;
    }
    streams.delete(convId);
    if (typeof unsubscribeConversationFn === 'function') {
      void Promise.resolve(unsubscribeConversationFn(convId, entry.ownerId)).catch(() => {});
    }
  }

  function disposeAll() {
    for (const convId of [...streams.keys()]) {
      disposeStream(convId);
    }
  }

  return {
    subscribe,
    unsubscribe,
    unsubscribeAll,
    getEpochCursor,
    // Exposed for tests to inject synthetic upstream events cleanly
    _emitForTest: (convId, event) => {
      const entry = streams.get(convId);
      if (entry) handleUpstreamEvent(entry, event);
    },
    disposeAll,
  };
}

module.exports = { createRemoteEventBridge };
