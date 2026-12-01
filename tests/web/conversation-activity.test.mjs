import assert from 'node:assert/strict';
import test from 'node:test';

import {
  eventSaysConversationRunning,
  isConversationTurnActive,
  resolveSubscriptionSnapshotBusy,
} from '../../web/src/features/conversation/tasks/conversation-activity.ts';

test('a conversation stays active after its current model request ends', () => {
  assert.equal(isConversationTurnActive({
    requestRunning: false,
    compacting: false,
    conversationRunning: true,
  }), true);
});

test('a stale local idle flag does not hide an active Durable task', () => {
  assert.equal(eventSaysConversationRunning({ running: true }, false), true);
  assert.equal(eventSaysConversationRunning({ running: false }, true), false);
});

test('older event payloads preserve the caller fallback', () => {
  assert.equal(eventSaysConversationRunning({}, true), true);
  assert.equal(eventSaysConversationRunning(undefined, false), false);
});

test('an initial idle snapshot does not clobber optimistic busy state during a pending local submission', () => {
  assert.equal(resolveSubscriptionSnapshotBusy({
    snapshotRunning: false,
    recoveredClosedStream: false,
    pendingLocalSubmission: true,
  }), true);
  assert.equal(resolveSubscriptionSnapshotBusy({
    snapshotRunning: false,
    recoveredClosedStream: false,
    pendingLocalSubmission: false,
  }), false);
});

test('a recovered closed stream snapshot is authoritative even if a local submission was tracked', () => {
  assert.equal(resolveSubscriptionSnapshotBusy({
    snapshotRunning: false,
    recoveredClosedStream: true,
    pendingLocalSubmission: true,
  }), false);
  assert.equal(resolveSubscriptionSnapshotBusy({
    snapshotRunning: true,
    recoveredClosedStream: true,
    pendingLocalSubmission: false,
  }), true);
});
