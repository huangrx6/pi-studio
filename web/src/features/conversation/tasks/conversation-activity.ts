/**
 * Studio turn activity is broader than one Durable model run. A main run can
 * finish while an owned foreground or background task keeps working.
 */
export function isConversationTurnActive(input: {
  requestRunning: boolean;
  compacting: boolean;
  conversationRunning: boolean;
}): boolean {
  return input.requestRunning || input.compacting || input.conversationRunning;
}

/** Older event payloads do not carry `running`; callers then keep their fallback. */
export function eventSaysConversationRunning(
  payload: { running?: boolean } | undefined,
  fallback: boolean,
): boolean {
  return typeof payload?.running === 'boolean' ? payload.running : fallback;
}

/**
 * When a brand-new session subscribes concurrently with its first local
 * submission, the initial snapshot can reflect the idle state before Durable
 * admits the prompt. Preserve optimistic busy state until the stream confirms
 * the run, the submission fails, or a recovered stream reports idle.
 */
export function resolveSubscriptionSnapshotBusy(input: {
  snapshotRunning: boolean;
  recoveredClosedStream: boolean;
  pendingLocalSubmission: boolean;
}): boolean {
  if (input.snapshotRunning) return true;
  if (input.recoveredClosedStream) return false;
  return input.pendingLocalSubmission;
}
