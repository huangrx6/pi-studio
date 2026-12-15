'use strict';

const { chatAttachments, parseAttachmentMarkers } = require('../core/attachment-markers.cjs');
const { getStudioDatabase } = require('../core/studio-db.cjs');
const { isLongTaskContinuation } = require('../domains/coding/long-task/index.cjs');
const { attachmentSize } = require('../domains/conversation/index.cjs');
const { conversationKey, getConversationRow } = require('./conversation-access.cjs');
const { readableReferences } = require('./conversation-input.cjs');
const { getDurableRuntime } = require('./durable-runtime.cjs');
const { readHistoryPage } = require('./history-page.cjs');

const DEFAULT_PAGE_SIZE = 80;
const MAX_PAGE_SIZE = 2_000;
const ENTRY_SCAN_PAGE_SIZE = 300;
const MAX_OUTLINE_ITEMS = 10_000;
const MAX_OUTLINE_TEXT = 2_000;
const MAX_TRACKED_CONVERSATION_COUNTS = 2_000;
const messageCounts = new Map();
const editRangesCache = new Map();

function knownMessageCount(key) {
  return messageCounts.get(key) || 0;
}

function invalidateEditRanges(id) {
  editRangesCache.delete(String(id));
}

function forgetConversationHistory(key) {
  messageCounts.delete(key);
  invalidateEditRanges(key);
}

function clearEditRanges() {
  editRangesCache.clear();
}

function rememberMessageCount(id, count) {
  const key = String(id);
  messageCounts.delete(key);
  messageCounts.set(key, count);
  while (messageCounts.size > MAX_TRACKED_CONVERSATION_COUNTS) {
    messageCounts.delete(messageCounts.keys().next().value);
  }
}

function encodeCursor(cursor) {
  if (!cursor) return undefined;
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return undefined;
  if (typeof cursor === 'object') return cursor;
  if (typeof cursor !== 'string') throw new Error('历史分页游标无效');
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
    return value;
  } catch {
    throw new Error('历史分页游标已失效，请重新打开会话');
  }
}

function contentToChat(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    if (block?.type === 'text') return [{ type: 'text', text: String(block.text || '') }];
    if (block?.type === 'image') return [{
      type: 'image',
      data: block.data,
      mimeType: block.mimeType,
    }];
    if (block?.type === 'thinking') return [{
      type: 'thinking',
      thinking: String(block.thinking || ''),
      redacted: Boolean(block.redacted),
    }];
    if (block?.type === 'toolCall') return [{
      type: 'toolCall',
      id: block.id,
      name: block.name,
      arguments: block.arguments || {},
      ...(block.namespace ? { namespace: block.namespace } : {}),
    }];
    return [];
  });
}

/** 拼接消息里的文本块，用于读出用户消息携带的附件标记。 */
/**
 * 附件投影：Durable 只存路径，文件名/体积/行数来自消息里的附件标记；
 * 标记缺失（例如消息被编辑后重新提交）时按已落盘文件补体积。
 */
function projectedAttachments(stored, content) {
  const { attachments: marked } = parseAttachmentMarkers(messageText(content));
  return chatAttachments(stored, marked).map((attachment) => (
    attachment.bytes > 0 ? attachment : { ...attachment, bytes: attachmentSize(attachment.path) }
  ));
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((block) => block?.type === 'text').map((block) => String(block.text || '')).join('\n');
}

function messageToChat(message, entry) {
  if (!message || !['user', 'assistant', 'toolResult'].includes(message.role)) return [];
  const data = entry.data && typeof entry.data === 'object' ? entry.data : {};
  if (message.role === 'user') {
    const images = contentToChat(message.content).filter((block) => block.type === 'image');
    const displayContent = typeof data.displayText === 'string'
      ? [
          ...(data.displayText ? [{ type: 'text', text: data.displayText }] : []),
          ...images,
        ]
      : contentToChat(message.content);
    return [{
      role: 'user',
      content: displayContent,
      timestamp: message.timestamp,
      sourceIndex: Number(entry.id),
      ...(Array.isArray(data.attachments) ? { attachments: projectedAttachments(data.attachments, message.content) } : {}),
    }];
  }
  if (message.role === 'assistant') {
    const taskId = entry.byTaskId === undefined || entry.byTaskId === null
      ? ''
      : String(entry.byTaskId);
    return [{
      role: 'assistant',
      content: contentToChat(message.content),
      timestamp: message.timestamp,
      ...(Number.isFinite(message.durationMs) ? { durationMs: message.durationMs } : {}),
      ...(taskId ? { taskId } : {}),
      sourceIndex: Number(entry.id),
      streaming: false,
      stopReason: message.stopReason,
      errorMessage: message.errorMessage,
      model: message.model,
      provider: message.provider,
      usage: message.usage,
      thinkingLevel: message.thinkingLevel,
    }];
  }
  return [{
    role: 'toolResult',
    content: contentToChat(message.content),
    timestamp: message.timestamp,
    sourceIndex: Number(entry.id),
    toolCallId: message.toolCallId,
    toolName: message.toolName,
    isError: Boolean(message.isError),
    durationMs: message.durationMs,
    details: message.details,
    usage: message.usage,
  }];
}

function entryToMessages(entry) {
  if (!['pi.user', 'studio.user', 'pi.assistant', 'pi.tool-result'].includes(entry.kind)) return [];
  if (isLongTaskContinuationEntry(entry) || isLegacySubagentEntry(entry)) return [];
  return (entry.model || []).flatMap((message) => messageToChat(message, entry));
}

function isLegacySubagentEntry(entry) {
  return entry?.kind === 'pi.user' && getStudioDatabase().isLegacySubagentInput(entry.conversationId, entry.id);
}

// Explicit goal starts use studio.user metadata. Automatically appended prompts use pi.user.
function isLongTaskContinuationEntry(entry) {
  if (entry?.kind !== 'pi.user' && !entry?.data?.studioGoalId) return false;
  return (entry?.model || []).some((message) => (
    message?.role === 'user' && isLongTaskContinuation(message.content)
  ));
}

function partialMessage(message) {
  return messageToChat(message, { id: 0, data: undefined })[0];
}

function editToken(entry) {
  const token = entry.data && typeof entry.data === 'object'
    ? entry.data.editToken
    : undefined;
  return typeof token === 'string' && token
    ? token
    : `entry:${entry.id}`;
}

/**
 * Studio edit markers are immutable Durable entries. A marker maps a user
 * message to the branch it replaced; a restore marker withdraws that range
 * when the replacement input could not be admitted.
 */
async function loadEditRanges(conversation) {
  const cacheKey = String(conversation.id);
  if (editRangesCache.has(cacheKey)) return editRangesCache.get(cacheKey);
  const runtime = await getDurableRuntime();
  const active = new Map();
  let cursor;
  do {
    const page = await conversation.entries(
      { order: 'ascending' },
      ENTRY_SCAN_PAGE_SIZE,
      cursor,
      runtime.context,
    );
    for (const entry of page.items) {
      if (entry.kind === 'studio.edit') {
        const from = Number(entry.data?.editFrom);
        const through = Number(entry.id);
        if (
          Number.isSafeInteger(from)
          && from > 0
          && Number.isSafeInteger(through)
          && from <= through
        ) {
          active.set(editToken(entry), { from, through });
        }
      } else if (entry.kind === 'studio.edit-restore') {
        active.delete(editToken(entry));
      }
    }
    cursor = page.next;
  } while (cursor);
  const ranges = [...active.values()];
  editRangesCache.set(cacheKey, ranges);
  return ranges;
}

function entryIsHidden(entryId, ranges) {
  const id = Number(entryId);
  return ranges.some((range) => id >= range.from && id <= range.through);
}

async function scanEntries(conversation, options = {}) {
  const runtime = await getDurableRuntime();
  const editRanges = await loadEditRanges(conversation);
  const decoded = decodeCursor(options.cursor);
  if (decoded && decoded.version !== 3) throw new Error('历史分页游标版本已更新，请重新打开会话');
  const order = options.order === 'ascending' ? 'ascending' : 'descending';
  if (decoded && decoded.order !== order) throw new Error('历史分页方向与游标不一致');
  const boundary = options.boundary || decoded?.position;
  const page = await readHistoryPage({
    readEntries: (query, limit, cursor) => conversation.entries(query, limit, cursor, runtime.context),
    project: entry => entryIsHidden(entry.id, editRanges) ? [] : entryToMessages(entry),
    order,
    boundary,
    turnLimit: options.turnLimit,
    limit: Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(Number(options.messageLimit) || DEFAULT_PAGE_SIZE))),
  });
  return {
    ...page,
    hasOlder: order === 'descending' ? page.hasMore : Boolean(boundary),
    hasNewer: order === 'ascending' ? page.hasMore : Boolean(boundary),
    nextCursor: order === 'descending' && page.hasMore
      ? encodeCursor({ version: 3, order, position: page.first }) : undefined,
  };
}

async function scanDisplayMessages(conversation, visit) {
  const runtime = await getDurableRuntime();
  const editRanges = await loadEditRanges(conversation);
  let cursor;
  do {
    const page = await conversation.entries(
      { order: 'ascending' },
      ENTRY_SCAN_PAGE_SIZE,
      cursor,
      runtime.context,
    );
    for (const entry of page.items) {
      if (entryIsHidden(entry.id, editRanges)) continue;
      for (const message of entryToMessages(entry)) visit(message);
    }
    cursor = page.next;
  } while (cursor);
}

async function fullDisplayMessages(conversation) {
  const messages = [];
  await scanDisplayMessages(conversation, (message) => messages.push(message));
  return messages;
}

async function firstUserQuestion(conversation) {
  const runtime = await getDurableRuntime();
  const editRanges = await loadEditRanges(conversation);
  let cursor;
  do {
    const page = await conversation.entries(
      { order: 'ascending' },
      ENTRY_SCAN_PAGE_SIZE,
      cursor,
      runtime.context,
    );
    for (const entry of page.items) {
      if (entryIsHidden(entry.id, editRanges)) continue;
      const message = entryToMessages(entry).find((item) => item.role === 'user');
      if (!message) continue;
      return message.content
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    cursor = page.next;
  } while (cursor);
  return '';
}

async function conversationMessageSummary(conversation, options = {}) {
  const items = [];
  let totalMessages = 0;
  await scanDisplayMessages(conversation, (message) => {
    totalMessages += 1;
    if (!options.outline || message.role !== 'user' || items.length >= MAX_OUTLINE_ITEMS) return;
    const text = readableReferences(message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join(' '))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_OUTLINE_TEXT) || '消息';
    items.push({
      sourceIndex: message.sourceIndex || 0,
      text,
      timestamp: message.timestamp,
    });
  });
  return { items, totalMessages };
}

/** 搜索片段两侧保留的字符数。 */
const SEARCH_SNIPPET_CONTEXT = 48;

/** 从原始模型消息里抽出可搜索的文本（正文、思考、工具输出）。 */
function searchableMessageText(message) {
  const parts = [];
  const content = Array.isArray(message?.content) ? message.content : [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'thinking' && typeof block.thinking === 'string') parts.push(block.thinking);
    else if (block.type === 'toolResult') {
      parts.push(typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''));
    }
    // 工具调用参数也要能搜到：很多命中其实落在命令或 diff 内容里。
    else if (block.type === 'toolCall' && block.arguments !== undefined) {
      parts.push(typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments));
    }
  }
  return parts.join('\n');
}

/** 从 entry 记录里拼出可搜索文本：正文、思考、工具输出、工具参数与 Studio 自己的字段。 */
function recordSearchText(parsed) {
  const parts = [];
  const data = parsed && typeof parsed === 'object' ? parsed.data : undefined;
  if (data && typeof data === 'object') {
    if (typeof data.displayText === 'string') parts.push(readableReferences(data.displayText));
    if (typeof data.text === 'string') parts.push(data.text);
  }
  const messages = Array.isArray(parsed?.model) ? parsed.model : Array.isArray(parsed) ? parsed : [];
  for (const message of messages) parts.push(searchableMessageText(message));
  return parts.join('\n');
}

/** 命中位置前后的可读片段，压缩换行与连续空白。 */
function searchSnippet(text, index, length) {
  const start = Math.max(0, index - SEARCH_SNIPPET_CONTEXT);
  const end = Math.min(text.length, index + length + SEARCH_SNIPPET_CONTEXT);
  const body = text.slice(start, end).replace(/\s+/gu, ' ').trim();
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`;
}

/**
 * 会话内容搜索。
 *
 * 只搜当前会话，覆盖完整历史（包括还没加载进渲染层的部分）。主进程先用
 * SQLite LIKE 粗筛命中的 Durable entry，再解析出可读片段；渲染层拿到的
 * 只有条目 id 与片段，不需要把整段历史搬过去。
 *
 * @param {string} id 会话 id
 * @param {string} query 关键词（至少两个字符）
 * @param {{ limit?: number }} [options]
 */
async function conversationSearch(id, query, options = {}) {
  const row = await getConversationRow(id);
  const needle = typeof query === 'string' ? query.trim() : '';
  if (!row || needle.length < 2) return { id: row ? conversationKey(row) : '', items: [], total: 0 };
  // 粗筛宁可多取一些：图片 base64 里的偶然命中会被下面的结构化匹配过滤掉。
  const scanLimit = Math.min(600, Math.max(60, (options.limit ?? 200) * 3));
  const entries = getStudioDatabase().searchDurableEntries(row.id, needle, { limit: scanLimit });
  const maxItems = options.limit ?? 200;
  const lowered = needle.toLowerCase();
  const items = [];
  for (const entry of entries) {
    let parsed;
    try { parsed = JSON.parse(entry.record); } catch { parsed = null; }
    if (isLegacySubagentEntry(parsed) || isLongTaskContinuationEntry(parsed)) continue;
    const text = recordSearchText(parsed);
    const index = text.toLowerCase().indexOf(lowered);
    // 结构化文本里没有就丢掉：LIKE 也会命中图片 base64 里的巧合字符串。
    if (index < 0) continue;
    items.push({ sourceIndex: Number(entry.id), snippet: searchSnippet(text, index, needle.length) });
    if (items.length >= maxItems) break;
  }
  return { id: conversationKey(row), items, total: items.length };
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  conversationMessageSummary,
  conversationSearch,
  invalidateEditRanges,
  clearEditRanges,
  encodeCursor,
  entryIsHidden,
  entryToMessages,
  firstUserQuestion,
  fullDisplayMessages,
  isLongTaskContinuationEntry,
  loadEditRanges,
  knownMessageCount,
  forgetConversationHistory,
  partialMessage,
  rememberMessageCount,
  scanDisplayMessages,
  scanEntries,
};
