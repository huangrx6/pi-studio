const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { after, test } = require('node:test');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');

installElectronSafeStorage({ after });
const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

const originalLoad = Module._load;
let studioDatabase;
let behavior;
let durableConversation;
let conversationModule;

function databaseFacade() {
  return new Proxy({}, {
    get(_target, property) {
      if (property === 'updateConversation') {
        return (...args) => {
          if (behavior.failProjection) throw new Error('synthetic projection failure');
          return studioDatabase.updateConversation(...args);
        };
      }
      const value = studioDatabase[property];
      return typeof value === 'function' ? value.bind(studioDatabase) : value;
    },
  });
}

function createDurableFixture() {
  const submissions = new Map();
  let submissionCalls = 0;

  durableConversation = {
    id: '1',
    async configure() {},
    async agent() {
      return {};
    },
    async watch() {
      return {
        value: { docs: { 'pi.live': behavior.liveDoc || {} } },
        async stop() {},
      };
    },
    async context() {
      return behavior.contextView;
    },
    async submit(payload) {
      this.lastSubmission = payload;
      submissionCalls += 1;
      if (behavior.submitDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, behavior.submitDelayMs));
      }
      if (behavior.busyError) {
        const error = new Error('busy');
        error.name = 'ConversationBusy';
        throw error;
      }
      let submission = submissions.get(payload.requestId);
      if (!submission) {
        submission = {
          id: `submission-${submissions.size + 1}`,
          payload,
          async status() {
            return behavior.submissionStatus || { status: 'placed' };
          },
        };
        submissions.set(payload.requestId, submission);
      }
      return submission;
    },
  };

  return {
    runtime: {
      context: { name: 'synthetic-context' },
      harness: {
        conversation: () => durableConversation,
        inspect: async () => ({ scheduling: 'active', tasks: [], submissions: [] }),
      },
      durable: {},
    },
    get submissionCalls() {
      return submissionCalls;
    },
    get uniqueSubmissions() {
      return submissions.size;
    },
  };
}

Module._load = function loadContinueFixture(request, parent, isMain) {
  if (request.endsWith('core/studio-db.cjs')) {
    return { getStudioDatabase: databaseFacade };
  }
  if (request === './durable-runtime.cjs') {
    return {
      getDurableRuntime: async () => behavior.runtime,
      latestEntry: () => undefined,
      reconcileRuntimeForWorkspace: async () => {},
    };
  }
  if (request.endsWith('/sensitive-input-guard.cjs')) {
    return { guardSensitiveInput: async () => ({ accepted: true }) };
  }
  if (request.endsWith('/tool-selection.cjs')) {
    return { runtimeSelection: async () => ({ extensions: [], tools: [] }) };
  }
  if (request === '../services/workspace.cjs') {
    return { fileReferenceContext: async () => [] };
  }
  if (request === '../services/attachments.cjs') {
    return {
      attachmentContext: async () => [],
      attachmentSize: () => 0,
      removeAttachmentDirectory: async () => {},
    };
  }
  if (request.endsWith('/skills/index.cjs')) {
    return { composerSkills: () => [], expandSkillCommand: text => text };
  }
  if (request.endsWith('/long-task/index.cjs')) {
    return {
      clearLongTaskState: target => target,
      completeLongTaskState: target => target,
      continuationText: () => '',
      createLongTaskContract: () => ({ LongTask: 'synthetic-long-task' }),
      editLongTaskState: target => target,
      emptyLongTaskState: () => ({ enabled: false, goal: '', status: 'idle' }),
      initializeLongTaskState: target => target,
      isLongTaskContinuation: () => false,
      nextLongTaskContinuationGuard: () => undefined,
      normalizeLongTaskState: value => value,
      publicLongTaskState: value => value || {},
      readLongTaskState: async () => ({ enabled: false }),
      replaceLongTaskState: target => target,
      shouldStartLongTaskGoal: () => false,
      validateLongTaskGoal: value => value,
    };
  }
  if (request.endsWith('/request-trace/index.cjs')) {
    return { onRequestTrace: () => () => {} };
  }
  if (request.endsWith('/subagents/index.cjs')) {
    return {
      discardManagedWorktreesForConversations: async () => {},
      readableRoleMentions: text => text,
      resolveProfileMentions: text => ({ display: text, readable: text, routing: '' }),
    };
  }
  if (request === '../services/turn-diff.cjs') {
    return { beginTurn: () => {}, endTurn: () => {}, saveTurnDiff: () => {} };
  }
  if (request.endsWith('/studio-extensions.cjs')) {
    return { extensionComposerCommands: () => [], purgeProjectWorkspaceState: () => {} };
  }
  if (request === '../services/conversation-title.cjs') {
    return {
      generateConversationTitleAfterIdle: async () => '',
      generateConversationTitleAsync: async () => '',
      temporaryTitle: value => value || '新会话',
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};
conversationModule = require('../../electron/main/runtime/conversations.cjs');
Module._load = originalLoad;

function createFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-continue-'));
  const workspace = path.join(directory, 'workspace');
  fs.mkdirSync(workspace);
  studioDatabase = createStudioDatabase(path.join(directory, 'studio.sqlite'));
  studioDatabase.insertConversation({
    id: '1',
    publicId: 'conversation-public',
    workspace,
    kind: 'conversation',
    title: 'Continue fixture',
    titleSource: 'auto',
  });
  const durable = createDurableFixture();
  behavior = {
    runtime: durable.runtime,
    busyError: false,
    failProjection: false,
    submitDelayMs: 0,
    liveDoc: {},
    submissionStatus: { status: 'placed' },
    contextView: {
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      ],
      entries: [
        { id: 1, kind: 'studio.user', model: [{ role: 'user', content: [] }] },
        { id: 2, kind: 'pi.assistant', model: [{ role: 'assistant', stopReason: 'aborted', content: [] }] },
      ],
    },
  };
  t.after(() => {
    studioDatabase.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return durable;
}

test('continueConversation 支持相同 requestId 幂等提交', async (t) => {
  const durable = createFixture(t);
  const first = await conversationModule.continueConversation({
    id: 'conversation-public',
    requestId: 'continue-req-1',
  });
  const second = await conversationModule.continueConversation({
    id: 'conversation-public',
    requestId: 'continue-req-1',
  });

  assert.equal(first.admitted, true);
  assert.equal(first.requestId, 'continue-req-1');
  assert.equal(first.submissionId, second.submissionId);
  assert.equal(durableConversation.lastSubmission.type, 'continue');
  assert.equal(durable.submissionCalls, 2);
  assert.equal(durable.uniqueSubmissions, 1);
});

test('continueConversation 遇到 ConversationBusy 返回明确中文提示', async (t) => {
  createFixture(t);
  behavior.busyError = true;
  await assert.rejects(
    conversationModule.continueConversation({ id: 'conversation-public', requestId: 'busy-req' }),
    /当前会话仍在运行，请等待停止完成后再继续/,
  );
});

test('continueConversation 在已回答完毕或 nothing_to_answer 时拒绝提交', async (t) => {
  const durable = createFixture(t);
  behavior.contextView = {
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] },
    ],
    entries: [
      { id: 1, kind: 'studio.user', model: [{ role: 'user', content: [] }] },
      { id: 2, kind: 'pi.assistant', model: [{ role: 'assistant', stopReason: 'stop', content: [] }] },
    ],
  };
  await assert.rejects(
    conversationModule.continueConversation({ id: 'conversation-public', requestId: 'done-req' }),
    /当前对话没有可继续的未完成步骤/,
  );
  assert.equal(durable.submissionCalls, 0);

  // 即使上下文看似可继续，若 Durable 最终落为 nothing_to_answer 也应明确拒绝
  behavior.contextView = {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
    entries: [{ id: 1, kind: 'studio.user', model: [{ role: 'user', content: [] }] }],
  };
  behavior.submissionStatus = { status: 'unanswered', reason: 'nothing_to_answer' };
  await assert.rejects(
    conversationModule.continueConversation({ id: 'conversation-public', requestId: 'nta-req' }),
    /当前对话没有可继续的未完成步骤/,
  );
});

test('conversationSnapshot 在中断后派生 canContinue === true 且 continueReason === aborted', async (t) => {
  createFixture(t);
  behavior.liveDoc = { runFailure: { reason: 'aborted' } };
  const snapshot = await conversationModule.conversationSnapshot('conversation-public');
  assert.equal(snapshot.running, false);
  assert.equal(snapshot.canContinue, true);
  assert.equal(snapshot.continueReason, 'aborted');

  behavior.contextView = {
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'done' }] },
    ],
    entries: [
      { id: 1, kind: 'studio.user', model: [{ role: 'user', content: [] }] },
      { id: 2, kind: 'pi.assistant', model: [{ role: 'assistant', stopReason: 'stop', content: [] }] },
    ],
  };
  behavior.liveDoc = {};
  const completedSnapshot = await conversationModule.conversationSnapshot('conversation-public');
  assert.equal(completedSnapshot.canContinue, false);
  assert.equal(completedSnapshot.continueReason, undefined);
});

test('主进程对并发双击同 requestId 的 continueConversation 执行单飞去重', async (t) => {
  const durable = createFixture(t);
  behavior.submitDelayMs = 40;
  const [first, second] = await Promise.all([
    conversationModule.continueConversation({ id: 'conversation-public', requestId: 'double-click-req' }),
    conversationModule.continueConversation({ id: 'conversation-public', requestId: 'double-click-req' }),
  ]);
  assert.equal(durable.submissionCalls, 1);
  assert.equal(durable.uniqueSubmissions, 1);
  assert.equal(first.submissionId, second.submissionId);
  assert.equal(first.requestId, second.requestId);
});
