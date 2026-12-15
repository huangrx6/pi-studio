'use strict';

const { getStudioDatabase } = require('../core/studio-db.cjs');
const { endBrowserSession } = require('../domains/browser/index.cjs');
const {
  flushConversationFileCleanup,
  queueConversationFileCleanup,
  waitForAssetArchive,
} = require('../domains/conversation/index.cjs');
const { closeConversationDataViewServices } = require('../domains/extensions/index.cjs');
const { discardManagedWorktreesForConversations } = require('../domains/subagents/index.cjs');
const { isConversationDeleting, withConversationDeletion } = require('./conversation-access.cjs');
const { forgetConversationHistory } = require('./conversation-history.cjs');
const { runningConversations } = require('./conversation-runtime-state.cjs');
const { getDurableRuntime } = require('./durable-runtime.cjs');
const { releaseProviderSession } = require('./provider-session.cjs');

let purgeQueue = Promise.resolve();

function taskIsActive(task) {
  const status = task?.state?.kind || task?.state?.status;
  return status !== 'terminal';
}

async function waitForConversationTasksToSettle(conversationIds, taskIds = [], timeoutMs = 8_000) {
  if (conversationIds.length === 0 && taskIds.length === 0) return;
  const ids = new Set(conversationIds.map(Number));
  const ownedTaskIds = new Set(taskIds.map(Number));
  const runtime = await getDurableRuntime();
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const inspection = await runtime.harness.inspect(runtime.context);
    const active = inspection.tasks.filter((task) => (
      (
        ids.has(Number(task.record?.conversationId))
        || ownedTaskIds.has(Number(task.record?.id))
      )
      && taskIsActive(task)
    ));
    if (active.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error('仍有任务没有停止，暂时无法安全删除会话');
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

/**
 * Stop every task in a Durable conversation tree, then remove all dependent
 * rows, Studio projections, permissions, caches, watches, and attachments.
 * Global usage analytics and the next-ID allocator are deliberately retained.
 */
function queueConversationPurge(rootIds, options, stopConversationWatches) {
  const next = purgeQueue.then(() => purgeConversationDataUnlocked(rootIds, options, stopConversationWatches));
  purgeQueue = next.catch(() => {});
  return next;
}

async function purgeConversationDataUnlocked(rootIds, options, stopConversationWatches) {
  const db = getStudioDatabase();
  const roots = [...new Set((rootIds || [])
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value > 0))];
  let tree = db.durableConversationTree(roots, options);
  if (roots.length === 0) return { ...tree, attachmentsRemoved: 0, pendingFileCleanups: 0 };
  db.assertNoRetainedConversationForks(tree.conversationIds);
  const ids = [...new Set([...roots, ...tree.conversationIds])];
  const keys = [...new Set(ids.flatMap((id) => {
    const key = String(id);
    const row = db.getConversation(key);
    return row?.publicId ? [key, row.publicId] : [key];
  }))];
  return withConversationDeletion(ids, async () => {
    tree = db.durableConversationTree(roots, options);
    db.assertNoRetainedConversationForks(tree.conversationIds);
    if (tree.conversationIds.length) await settleConversationTree(tree);
    const managed = await discardManagedWorktreesForConversations(ids, { force: true });
    await closeConversationDataViewServices(keys);
    await Promise.all(keys.map(stopConversationWatches));
    for (const key of keys) {
      runningConversations.delete(key);
      forgetConversationHistory(key);
      try { endBrowserSession(key); } catch { /* ignore */ }
      try { require('../domains/desktop-control/index.cjs').clearSessionAllowApps(key); } catch { /* ignore */ }
    }

    const removed = db.deleteConversationTrees(roots, {
      ...options,
      queueFileCleanup: (selected, rows, finalTree) => {
        if (selected.some(id => !isConversationDeleting(id))) {
          throw new Error('会话的关联任务刚发生变化，请重试删除');
        }
        queueConversationFileCleanup(db, selected, rows, finalTree);
      },
    });
    require('../services/tool-window/index.cjs').forgetToolWindowOwners(removed.publicIds.map(id => 'conversation:' + id));
    await waitForAssetArchive(db);
    return {
      ...removed,
      ...flushConversationFileCleanup(db, [...new Set([...ids, ...removed.conversationIds])]),
      managedWorktreesRemoved: managed.removed,
    };
  });
}

async function settleConversationTree(tree) {
  const runtime = await getDurableRuntime();
  const conversations = (await Promise.all(tree.conversationIds.map(async (id) => (
    runtime.harness.conversation(id, runtime.context)
  )))).filter(Boolean);
  const abortFailures = [];
  await Promise.all(conversations.map(async (conversation) => {
    try {
      await conversation.abort(runtime.context, { background: true });
    } catch (error) {
      abortFailures.push({ id: conversation.id, error });
    }
  }));
  if (abortFailures.length > 0) {
    const first = abortFailures[0].error;
    throw new Error(`无法停止会话任务：${first instanceof Error ? first.message : String(first)}`);
  }
  const taskAbortFailures = [];
  await Promise.all(tree.taskIds.map(async (taskId) => {
    try {
      await runtime.harness.abortTask(taskId, runtime.context);
    } catch (error) {
      taskAbortFailures.push({ id: taskId, error });
    }
  }));
  if (taskAbortFailures.length > 0) {
    const first = taskAbortFailures[0].error;
    throw new Error(`无法停止关联任务：${first instanceof Error ? first.message : String(first)}`);
  }
  await waitForConversationTasksToSettle(tree.conversationIds, tree.taskIds);
  // Read provider identities while their conversation documents still exist.
  for (const conversation of conversations) await releaseProviderSession(runtime, conversation.id);
}

module.exports = {
  queueConversationPurge,
};
