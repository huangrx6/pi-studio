'use strict';

const { getStudioDatabase } = require('../core/studio-db.cjs');
const { getDurableRuntime, reconcileRuntimeForWorkspace } = require('./durable-runtime.cjs');

const deletingConversations = new Set();
const conversationMutations = new Map();

function normalizeId(id) {
  const numeric = Number(id);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : undefined;
}

function isConversationDeleting(id) {
  return deletingConversations.has(String(id));
}

// 阻止新写入，等已接收的操作结束，再让清理方重新核对会话树。
async function withConversationDeletion(ids, remove) {
  const keys = ids.map(String);
  for (const key of keys) deletingConversations.add(key);
  try {
    await Promise.allSettled(keys.flatMap(key => [...(conversationMutations.get(key) || [])]));
    return await remove();
  } finally {
    for (const key of keys) deletingConversations.delete(key);
  }
}

async function getConversationRow(id) {
  if (typeof id !== 'string' && typeof id !== 'number') return undefined;
  const row = getStudioDatabase().getConversation(String(id));
  return row && !isConversationDeleting(row.id) ? row : undefined;
}

function conversationAvailable(id) {
  const row = getStudioDatabase().getConversation(String(id));
  return Boolean(row && !isConversationDeleting(row.id));
}

function withConversationMutation(id, operation) {
  const key = String(id);
  if (!conversationAvailable(key)) throw new Error('会话不存在或正在删除');
  const operations = conversationMutations.get(key) || new Set();
  conversationMutations.set(key, operations);
  const pending = Promise.resolve().then(operation);
  operations.add(pending);
  return pending.finally(() => {
    operations.delete(pending);
    if (!operations.size) conversationMutations.delete(key);
  });
}

async function getConversationHandle(id, options = {}) {
  const row = await getConversationRow(id);
  const normalized = normalizeId(row?.id);
  if (!normalized) return undefined;
  const db = getStudioDatabase();
  if (db.hasDurableConversations() && !db.hasDurableConversation(normalized)) {
    return undefined;
  }
  if (row?.workspace) await reconcileRuntimeForWorkspace(row.workspace, options);
  const runtime = await getDurableRuntime();
  if (!conversationAvailable(row.id)) return undefined;
  return runtime.harness.conversation(normalized, runtime.context);
}

function conversationKey(row) {
  return String(row?.publicId || row?.id || '');
}

module.exports = {
  conversationAvailable,
  conversationKey,
  isConversationDeleting,
  withConversationDeletion,
  getConversationHandle,
  getConversationRow,
  normalizeId,
  withConversationMutation,
};
