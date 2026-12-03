import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { eventSaysConversationRunning, resolveSubscriptionSnapshotBusy } from '../../web/src/features/conversation/tasks/conversation-activity.ts';
import { mergeRequestTrace, mergeStreamMessage } from '../../web/src/features/conversation/transcript/transcript-events.ts';

const require = createRequire(import.meta.url);

function loadHookModule(globals) {
  const source = fs.readFileSync(
    new URL('../../web/src/features/conversation/hooks/useConversationSubscription.ts', import.meta.url),
    'utf8',
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

  const effects = [];
  const reactStub = {
    useEffect(fn) {
      effects.push(fn);
    },
  };

  const context = {
    exports: {},
    console,
    setInterval: globals.setInterval ?? (() => 1),
    clearInterval: globals.clearInterval ?? (() => {}),
    requestAnimationFrame: globals.requestAnimationFrame,
    cancelAnimationFrame: globals.cancelAnimationFrame,
    window: globals.window,
    require(id) {
      if (id === 'react') return reactStub;
      if (id.endsWith('/error-text')) return { errorText: (e) => String(e) };
      if (id.endsWith('/conversation-activity')) {
        return { eventSaysConversationRunning, resolveSubscriptionSnapshotBusy };
      }
      if (id.endsWith('/submission-failure')) return { submissionFailureText: () => '' };
      if (id.endsWith('/transcript-events')) return { mergeRequestTrace, mergeStreamMessage };
      return require(id);
    },
  };

  vm.runInNewContext(compiled, context);
  return { useConversationSubscription: context.exports.useConversationSubscription, effects };
}

test('switching sessions before old subscription cleanup drops queued rAF flushes and late IPC events', async () => {
  const listeners = new Set();
  const rafQueue = new Map();
  let nextRafId = 1;
  let resolveSubscribeA;

  const windowStub = {
    setInterval: () => 1,
    clearInterval: () => {},
    piApi: {
      subscribeConversation: () => new Promise((resolve) => { resolveSubscribeA = resolve; }),
      unsubscribeConversation: async () => ({ ok: true }),
      conversationSnapshot: async () => ({ running: false }),
      onConversationEvent: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  };

  const { useConversationSubscription, effects } = loadHookModule({
    window: windowStub,
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
  });

  const sessionA = { id: 'session-a', cwd: '/proj-a', title: 'Session A' };
  const sessionB = { id: 'session-b', cwd: '/proj-b', title: 'Session B' };
  const sessionBMessages = [
    { role: 'user', timestamp: 100, content: [{ type: 'text', text: 'Hello B' }] },
    { role: 'assistant', timestamp: 101, content: [{ type: 'text', text: 'Answer B' }] },
  ];

  const sessionRef = { current: sessionA };
  let messages = [{ role: 'user', timestamp: 10, content: [{ type: 'text', text: '给我一项一项列清楚' }] }];
  let busy = false;
  let liveDiff = null;
  let currentSession = sessionA;

  useConversationSubscription({
    sessionId: 'session-a',
    turnActive: true,
    sessionRef,
    modelRevisionRef: { current: new Map() },
    modelWritesRef: { current: new Set() },
    requestRef: { current: null },
    pendingLocalSubmissionRef: { current: new Map() },
    composerEditorRef: { current: null },
    subscriptionRetryRef: { current: null },
    loadState: async () => {},
    refreshSubagentChildren: async () => {},
    refreshOutline: async () => undefined,
    setBusy: (v) => { busy = typeof v === 'function' ? v(busy) : v; },
    setStoppingSessionIds: () => {},
    setRequestTraces: () => {},
    setCompaction: () => {},
    setRetryInfo: () => {},
    setModelSelection: () => {},
    setSession: (v) => { currentSession = typeof v === 'function' ? v(currentSession) : v; },
    setMessages: (v) => { messages = typeof v === 'function' ? v(messages) : v; },
    setError: () => {},
    setLiveDiff: (v) => { liveDiff = typeof v === 'function' ? v(liveDiff) : v; },
    setOutlineItems: () => {},
    setOutlineTotalMessages: () => {},
    setOutlineActive: () => {},
    setConversationSubscriptionError: () => {},
  });

  // Mount subscription effect for Session A
  const cleanupA = effects[1]();

  // Resolve Session A's initial snapshot while Session A is active and streaming
  resolveSubscribeA({
    running: true,
    compacting: false,
    model: { modelRef: 'deepseek/v4' },
    requestTraces: [],
    generation: {
      role: 'assistant',
      timestamp: 20,
      content: [{ type: 'thinking', thinking: 'The user wants "一项一项列清楚" — list item by...' }],
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  // A rAF flush for Session A's thinking chunk is now queued!
  assert.equal(rafQueue.size, 1);

  // User switches to Session B in another project (openSession updates sessionRef & messages BEFORE cleanupA runs)
  sessionRef.current = sessionB;
  currentSession = sessionB;
  messages = [...sessionBMessages];
  busy = false;
  liveDiff = null;

  // Fire Session A's already-queued rAF flush BEFORE cleanupA runs
  for (const [, cb] of [...rafQueue.entries()]) {
    rafQueue.delete(1);
    cb();
  }

  // Also fire late IPC events from Session A BEFORE cleanupA runs
  for (const emit of listeners) {
    emit({
      type: 'assistant.updated',
      conversationId: 'session-a',
      payload: {
        message: {
          role: 'assistant',
          timestamp: 20,
          content: [{ type: 'thinking', thinking: 'The user wants "一项一项列清楚" — list item by...' }],
        },
      },
    });
    emit({
      type: 'assistant.completed',
      conversationId: 'session-a',
      payload: {
        message: {
          role: 'assistant',
          timestamp: 20,
          content: [{ type: 'thinking', thinking: 'The user wants "一项一项列清楚" — list item by...' }],
        },
      },
    });
    emit({
      type: 'turn.diff',
      conversationId: 'session-a',
      payload: { diff: { at: 20, files: [] } },
    });
  }

  // Session B's transcript, session state, busy, and liveDiff must remain 100% untouched!
  assert.deepEqual(messages, sessionBMessages);
  assert.equal(currentSession.id, 'session-b');
  assert.equal(busy, false);
  assert.equal(liveDiff, null);

  cleanupA?.();
});

test('idle snapshot with stale generation does not inject a streaming assistant message', async () => {
  const rafQueue = [];
  let resolveSubscribe;

  const windowStub = {
    setInterval: () => 1,
    clearInterval: () => {},
    piApi: {
      subscribeConversation: () => new Promise((resolve) => { resolveSubscribe = resolve; }),
      unsubscribeConversation: async () => ({ ok: true }),
      conversationSnapshot: async () => ({ running: false }),
      onConversationEvent: () => () => {},
    },
  };

  const { useConversationSubscription, effects } = loadHookModule({
    window: windowStub,
    requestAnimationFrame: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {},
  });

  const sessionB = { id: 'session-b', cwd: '/proj-b', title: 'Session B' };
  const initialMessages = [
    { role: 'user', timestamp: 100, content: [{ type: 'text', text: 'Hello B' }] },
    { role: 'assistant', timestamp: 101, content: [{ type: 'text', text: 'Answer B' }] },
  ];
  let messages = [...initialMessages];

  useConversationSubscription({
    sessionId: 'session-b',
    turnActive: false,
    sessionRef: { current: sessionB },
    modelRevisionRef: { current: new Map() },
    modelWritesRef: { current: new Set() },
    requestRef: { current: null },
    pendingLocalSubmissionRef: { current: new Map() },
    composerEditorRef: { current: null },
    subscriptionRetryRef: { current: null },
    loadState: async () => {},
    refreshSubagentChildren: async () => {},
    refreshOutline: async () => undefined,
    setBusy: () => {},
    setStoppingSessionIds: () => {},
    setRequestTraces: () => {},
    setCompaction: () => {},
    setRetryInfo: () => {},
    setModelSelection: () => {},
    setSession: () => {},
    setMessages: (v) => { messages = typeof v === 'function' ? v(messages) : v; },
    setError: () => {},
    setLiveDiff: () => {},
    setOutlineItems: () => {},
    setOutlineTotalMessages: () => {},
    setOutlineActive: () => {},
    setConversationSubscriptionError: () => {},
  });

  const cleanup = effects[1]();
  resolveSubscribe({
    running: false,
    compacting: false,
    model: { modelRef: 'deepseek/v4' },
    requestTraces: [],
    generation: {
      role: 'assistant',
      timestamp: 999,
      content: [{ type: 'thinking', thinking: 'stale thinking ghost' }],
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(rafQueue.length, 0);
  assert.deepEqual(messages, initialMessages);
  cleanup?.();
});
