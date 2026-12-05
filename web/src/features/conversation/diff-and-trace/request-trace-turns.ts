import type { ChatMessage, RequestTrace } from '../../../types/chat-types';

export type RequestTraceTurn =
  | { kind: 'user'; message: Pick<ChatMessage, 'timestamp'> }
  | { kind: 'assistant'; messages: Array<Pick<ChatMessage, 'timestamp' | 'taskId'>> };

/**
 * Timestamp of the newest user message inside a captured provider request.
 * Summaries carry it directly; full snapshots derive it from the messages.
 */
function latestUserTimestamp(trace: Pick<RequestTrace, 'messages' | 'userTimestamp'>): number | undefined {
  if (Number.isFinite(trace.userTimestamp)) return trace.userTimestamp;
  if (!Array.isArray(trace.messages)) return undefined;
  return [...trace.messages].reverse().find((message) => (
    message.role === 'user' && Number.isFinite(message.timestamp)
  ))?.timestamp;
}

function userTurnIndexFor(trace: Pick<RequestTrace, 'messages'>, turns: readonly RequestTraceTurn[]): number {
  const timestamp = latestUserTimestamp(trace);
  if (timestamp === undefined) return -1;
  return turns.findIndex((turn) => turn.kind === 'user' && turn.message.timestamp === timestamp);
}

function lastIndexOfKind(turns: readonly RequestTraceTurn[], kind: RequestTraceTurn['kind']): number {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index].kind === kind) return index;
  }
  return -1;
}

function append<K>(map: Map<K, RequestTrace[]>, key: K, trace: RequestTrace): void {
  const list = map.get(key);
  if (list) list.push(trace);
  else map.set(key, [trace]);
}

const TRACE_CLOCK_SKEW_MS = 5_000;

function validTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function precedingUserTimestamp(turns: readonly RequestTraceTurn[], assistantIndex: number): number | undefined {
  if (assistantIndex <= 0) return undefined;
  const previous = turns[assistantIndex - 1];
  return previous?.kind === 'user' && validTimestamp(previous.message.timestamp)
    ? previous.message.timestamp
    : undefined;
}

function earliestAssistantTimestamp(turn: RequestTraceTurn | undefined): number | undefined {
  if (turn?.kind !== 'assistant') return undefined;
  let earliest: number | undefined;
  for (const message of turn.messages) {
    if (!validTimestamp(message.timestamp)) continue;
    earliest = earliest === undefined ? message.timestamp : Math.min(earliest, message.timestamp);
  }
  return earliest;
}

function assistantTurnHasTaskIds(turn: RequestTraceTurn): boolean {
  return turn.kind === 'assistant' && turn.messages.some((message) => Boolean(message.taskId));
}

/**
 * A trace belongs to the answer for the newest user message in its captured
 * provider request. Its createdAt may be later than that answer when a retry
 * is cancelled before Durable appends a matching assistant message.
 */
export function requestTraceTargetTurnIndex(
  trace: Pick<RequestTrace, 'createdAt' | 'taskId' | 'messages' | 'userTimestamp'>,
  turns: readonly RequestTraceTurn[],
): number {
  if (trace.taskId) {
    const taskIndex = turns.findIndex((turn) => (
      turn.kind === 'assistant'
      && turn.messages.some((message) => message.taskId === trace.taskId)
    ));
    if (taskIndex >= 0) return taskIndex;
  }

  const userTimestamp = latestUserTimestamp(trace);
  if (typeof userTimestamp === 'number') {
    const userIndex = turns.findIndex((turn) => (
      turn.kind === 'user' && turn.message.timestamp === userTimestamp
    ));
    if (userIndex >= 0) {
      const responseTurn = turns[userIndex + 1];
      return responseTurn?.kind === 'assistant' ? userIndex + 1 : -1;
    }
  }

  // A known request input that is outside the loaded transcript must not be
  // guessed onto a later answer just because that answer has a newer time.
  if (typeof userTimestamp === 'number') return -1;

  // Older traces may not carry message timestamps or task IDs. Compacted traces
  // can also lack a user message while still carrying a taskId from an older,
  // paged-out turn — never attach them across a user turn boundary or onto an
  // assistant turn whose messages already carry different Durable task IDs.
  return turns.findIndex((turn, index) => {
    if (turn.kind !== 'assistant') return false;
    if (trace.taskId && assistantTurnHasTaskIds(turn)) return false;
    const userTs = precedingUserTimestamp(turns, index);
    if (userTs !== undefined && trace.createdAt < userTs - TRACE_CLOCK_SKEW_MS) return false;
    return turn.messages.some((message) => (
      typeof message.timestamp === 'number' && message.timestamp >= trace.createdAt
    ));
  });
}

export type RequestTracePlacement = {
  /** Attempts that belong to an assistant turn, keyed by that turn's index. */
  byAssistantTurn: Map<number, RequestTrace[]>;
  /** Attempts that never produced an answer, keyed by the index of the user turn they served. */
  unansweredByUserTurn: Map<number, RequestTrace[]>;
  /** Attempts of the newest user message; the newest one may still be running. */
  pending: RequestTrace[];
};

/**
 * Places every request trace in the transcript.
 *
 * Attempts for an older user message that never produced an answer stay after
 * that message. A newer message therefore cannot inherit them. Attempts of the
 * newest user message stay pending at the tail, and while the turn is active
 * only the newest request is treated as still running.
 */
export function placeRequestTraces(input: {
  traces: readonly RequestTrace[];
  turns: readonly RequestTraceTurn[];
  turnActive: boolean;
}): RequestTracePlacement {
  const { turns, turnActive } = input;
  const placement: RequestTracePlacement = {
    byAssistantTurn: new Map(),
    unansweredByUserTurn: new Map(),
    pending: [],
  };
  const traces = [...input.traces].sort((left, right) => (
    left.createdAt - right.createdAt || left.id.localeCompare(right.id)
  ));
  const lastUserIndex = lastIndexOfKind(turns, 'user');
  const lastAssistantIndex = lastIndexOfKind(turns, 'assistant');
  const lastUserTurn = lastUserIndex >= 0 ? turns[lastUserIndex] : undefined;
  const lastUserTs = lastUserTurn?.kind === 'user' && validTimestamp(lastUserTurn.message.timestamp)
    ? lastUserTurn.message.timestamp
    : undefined;
  const tailAssistantTurn = lastAssistantIndex >= 0 ? turns[lastAssistantIndex] : undefined;
  const tailAssistantStartBound = precedingUserTimestamp(turns, lastAssistantIndex)
    ?? earliestAssistantTimestamp(tailAssistantTurn);

  traces.forEach((trace, position) => {
    let target = requestTraceTargetTurnIndex(trace, turns);
    // Without a user timestamp, a live trace can follow the answer currently being produced
    // only if it did not originate before that turn began.
    if (
      target < 0
      && latestUserTimestamp(trace) === undefined
      && turnActive
      && turns.at(-1)?.kind === 'assistant'
      && (tailAssistantStartBound === undefined || trace.createdAt >= tailAssistantStartBound - TRACE_CLOCK_SKEW_MS)
    ) {
      target = lastAssistantIndex;
    }
    if (target >= 0) {
      append(placement.byAssistantTurn, target, trace);
      return;
    }
    const owner = userTurnIndexFor(trace, turns);
    const newest = position === traces.length - 1;
    if (owner === lastUserIndex && lastUserIndex >= 0) {
      placement.pending.push(trace);
    } else if (owner >= 0) {
      if (turnActive && newest) placement.pending.push(trace);
      else append(placement.unansweredByUserTurn, owner, trace);
    } else {
      // Unowned trace (userTimestamp absent after compaction, or outside the loaded window):
      // never leak historical traces from before the newest turn into pending.
      const traceUserTs = latestUserTimestamp(trace);
      const beforeLatestUser = lastUserTs !== undefined && (
        (traceUserTs !== undefined && traceUserTs < lastUserTs)
        || (traceUserTs === undefined && trace.createdAt < lastUserTs - TRACE_CLOCK_SKEW_MS)
      );
      const beforeLatestAssistant = tailAssistantStartBound !== undefined
        && trace.createdAt < tailAssistantStartBound - TRACE_CLOCK_SKEW_MS;
      if (!beforeLatestUser && !beforeLatestAssistant) {
        placement.pending.push(trace);
      }
    }
  });
  return placement;
}
