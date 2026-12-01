/**
 * 附件服务：把用户选择的文件保存到本地附件目录，并生成可回读的上下文。
 *
 * 设计：
 *  - 图片直接以 base64 内联进消息（Pi 的多模态输入要求）
 *  - 其他文件按会话保存。新对话的草稿在发送时归入实际会话，历史路径仍可读取。
 *  - 发消息时 attachmentContext() 再把落盘文件的文本内容读回来
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { BrowserWindow, dialog } = require('electron');
const { makeAttachmentMarker } = require('../../core/attachment-markers.cjs');
const { readFilePreviewAt } = require('../workspace/file-preview.cjs');
const { attachmentsDirectory, studioDataDirectory } = require('../../core/studio-paths.cjs');

/** 常见扩展名 → MIME。 */
const ATTACHMENT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** 单个附件的大小上限（20MB），超过直接跳过。 */
const MAX_ATTACHMENT_BYTES = 20_000_000;

function attachmentMime(name, fallback) {
  return ATTACHMENT_MIME[path.extname(name).toLowerCase()] || fallback || 'application/octet-stream';
}

/** 清理文件名，去掉路径分隔符与非法字符。 */
function safeAttachmentName(name) {
  return (
    path.basename(String(name || 'attachment'))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .slice(0, 120) || 'attachment'
  );
}

/** 附件根目录：Pi Studio 自己的 userData，不读取或改写 ~/.pi。 */
function attachmentRoot() {
  return attachmentsDirectory();
}

function lstatIfPresent(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

function assertManagedDirectory(target, label) {
  const stat = lstatIfPresent(target);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label}不是受管理的普通目录`);
  }
  return fs.realpathSync(target);
}

function managedAttachmentRoot({ create = false, root = attachmentRoot() } = {}) {
  let stat = lstatIfPresent(root);
  if (!stat) {
    if (!create) return undefined;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    stat = lstatIfPresent(root);
  }
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Studio 附件根目录不是受管理的普通目录');
  }
  return assertManagedDirectory(root, 'Studio 附件根目录');
}

function managedSessionDirectory(sessionId, { create = false } = {}) {
  const root = managedAttachmentRoot({ create });
  if (!root) return undefined;
  const target = path.join(root, safeSessionDirectoryName(sessionId));
  let stat = lstatIfPresent(target);
  if (!stat) {
    if (!create) return undefined;
    fs.mkdirSync(target, { mode: 0o700 });
    stat = lstatIfPresent(target);
  }
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Studio 会话附件目录不是受管理的普通目录');
  }
  const canonical = assertManagedDirectory(target, 'Studio 会话附件目录');
  if (path.dirname(canonical) !== root) {
    throw new Error('Studio 会话附件目录超出附件根目录');
  }
  return canonical;
}

/**
 * Resolve a file under the Studio attachment root.
 *
 * Both sides are canonicalized before the containment check so `..` segments
 * and symlinks that escape the managed directory are rejected.
 */
function resolveAttachmentPath(root, requested) {
  if (typeof requested !== 'string' || !path.isAbsolute(requested)) {
    throw new Error('需要附件绝对路径');
  }
  const canonicalRoot = assertManagedDirectory(root, 'Studio 附件根目录');
  if (path.resolve(root) !== canonicalRoot && fs.lstatSync(root).isSymbolicLink()) {
    throw new Error('Studio 附件根目录不能是符号链接');
  }
  let resolvedRequest = requested;
  if (!fs.existsSync(resolvedRequest)
    && path.basename(canonicalRoot) === 'attachments'
    && path.basename(path.dirname(canonicalRoot)) === 'data') {
    const legacyRoots = [
      path.join(path.dirname(path.dirname(canonicalRoot)), 'attachments'),
      path.join(path.dirname(path.dirname(path.resolve(root))), 'attachments'),
    ];
    for (const legacyRoot of legacyRoots) {
      const relative = path.relative(legacyRoot, path.resolve(requested));
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
        const migrated = path.join(canonicalRoot, relative);
        if (fs.existsSync(migrated)) {
          resolvedRequest = migrated;
          break;
        }
      }
    }
  }
  const target = fs.realpathSync(resolvedRequest);
  if (target !== canonicalRoot && !target.startsWith(canonicalRoot + path.sep)) {
    throw new Error('文件不在 Studio 附件目录中');
  }
  if (!fs.statSync(target).isFile()) throw new Error('不是附件文件');
  return target;
}

function resolveAttachmentFile(requested) {
  return resolveAttachmentPath(attachmentRoot(), requested);
}

/** 附件体积；路径无效或已被删除时返回 0，用于消息投影补全元信息。 */
function attachmentSize(requested) {
  try {
    const stat = fs.statSync(resolveAttachmentFile(requested));
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

function readAttachmentFile({ path: requested } = {}) {
  const target = resolveAttachmentFile(requested);
  return readFilePreviewAt(target, target);
}

function safeSessionDirectoryName(sessionId) {
  return String(sessionId || 'draft').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 80) || 'draft';
}

/**
 * 把文件写入附件目录，返回落盘路径。
 * 随机 UUID 与独占创建共同保证同名附件绝不会互相覆盖。
 */
function writeAttachment(sessionId, name, buffer) {
  const dir = sessionId && typeof sessionId === 'object'
    ? require('./conversation-assets.cjs').uploadDirectory(sessionId, studioDataDirectory())
    : managedSessionDirectory(sessionId, { create: true });
  const target = path.join(dir, `${randomUUID()}-${safeAttachmentName(name)}`);
  let descriptor;
  let created = false;
  try {
    descriptor = fs.openSync(target, 'wx', 0o600);
    created = true;
    fs.writeFileSync(descriptor, buffer);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* retain the write error */ }
      descriptor = undefined;
    }
    if (created) {
      try { fs.unlinkSync(target); } catch { /* retain the write error */ }
    }
    throw error;
  } finally {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } catch { /* prefer the write error */ }
    }
  }
  try {
    const canonical = fs.realpathSync(target);
    const stat = fs.lstatSync(canonical);
    if (path.dirname(canonical) !== dir || !stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('Studio 附件写入后超出受管理目录');
    }
    return canonical;
  } catch (error) {
    if (created) {
      try { fs.unlinkSync(target); } catch { /* retain the boundary error */ }
    }
    throw error;
  }
}

/** 组装附件元信息（行数只对文本文件有意义）。 */
function attachmentInfo(name, target, buffer, kind, mime) {
  const textLike = !buffer.includes(0);
  return {
    name,
    path: target,
    bytes: buffer.length,
    lines: textLike ? buffer.toString('utf8').split('\n').length : 0,
    kind,
    mime: attachmentMime(name, mime),
  };
}

/**
 * 打开系统文件选择框，返回可发送的附件列表。
 * 图片走 base64，其它文件落盘并附带标记。
 */
async function pickAttachments({ sessionId }, resolveSessionId) {
  const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, {
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled) return { attachments: [] };
  const owner = resolveSessionId ? resolveSessionId() : sessionId;

  const attachments = [];
  for (const selected of result.filePaths.slice(0, 8)) {
    try {
      const stat = fs.statSync(selected);
      if (!stat.isFile() || stat.size > MAX_ATTACHMENT_BYTES) continue;
      const name = path.basename(selected);
      const mime = attachmentMime(name, '');
      if (mime.startsWith('image/')) {
        attachments.push({ id: randomUUID(), kind: 'image', name, mime, bytes: stat.size, data: fs.readFileSync(selected).toString('base64') });
      } else {
        const buffer = fs.readFileSync(selected);
        const target = writeAttachment(owner, name, buffer);
        const info = attachmentInfo(name, target, buffer, 'file', mime);
        attachments.push({ id: randomUUID(), ...info, marker: makeAttachmentMarker(info) });
      }
    } catch {
      /* 跳过读不了的文件 */
    }
  }
  return { attachments };
}

/** 保存渲染进程拖拽上传的文件（base64）。 */
async function saveUpload({ sessionId, name, mime, data }) {
  if (typeof data !== 'string' || !data) throw new Error('没有可保存的文件');
  const buffer = Buffer.from(data, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_ATTACHMENT_BYTES) throw new Error('文件大小无效');
  const safeName = safeAttachmentName(name);
  const target = writeAttachment(sessionId, safeName, buffer);
  const info = attachmentInfo(safeName, target, buffer, 'file', mime);
  return { ...info, marker: makeAttachmentMarker(info) };
}

/**
 * 把超长消息保存成附件。
 * 前端会把「预览 + 原始内容附件」一起发出去，避免单条消息过长。
 */
async function saveAttachment({ sessionId, text }) {
  if (typeof text !== 'string' || text.length === 0) throw new Error('没有可保存的内容');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const name = `long-message-${stamp}.txt`;
  const buffer = Buffer.from(text, 'utf8');
  const target = writeAttachment(sessionId, name, buffer);
  const info = { name, path: target, bytes: buffer.length, lines: text.split('\n').length, kind: 'text', mime: 'text/plain' };
  const marker = makeAttachmentMarker(info);
  const preview = text.replace(/\s+/g, ' ').trim().slice(0, 140);
  const notice = `${preview}${text.length > 140 ? '…' : ''}\n\n原始内容已保存为附件。`;
  return { ...info, marker, promptText: `${notice}\n\n${marker}`, notice };
}

/** 附件正文的总预算，按 UTF-8 字节计（模型计费与截断都以字节为准）。 */
const ATTACHMENT_CONTEXT_BYTES = 240_000;

/** 按字节截断，且不切断 UTF-8 字符；预算内返回原文。 */
function clipToBytes(text, maxBytes) {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return { text, truncated: false };
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return { text: buffer.subarray(0, end).toString('utf8'), truncated: true };
}

/**
 * 读取落盘附件的内容，拼成模型上下文块。
 * 只允许读取附件目录内的文件（防止越权读取任意路径），并限制总预算。
 *
 * 超出预算的附件按预算截断而不是整份跳过：用户附了 3 个文件却只让模型看到 1 个，
 * 而且没有任何提示，是不可接受的。预算统一按字节计算，避免 CJK 附件超投。
 */
async function attachmentContext(paths) {
  const blocks = [];
  let budget = ATTACHMENT_CONTEXT_BYTES;
  let skipped = 0;
  const targets = [...new Set(Array.isArray(paths) ? paths : [])].slice(0, 6)
    .filter((target) => typeof target === 'string');
  for (const target of targets) {
    if (budget <= 0) {
      skipped += 1;
      continue;
    }
    try {
      const canonical = resolveAttachmentFile(target);
      const stat = fs.statSync(canonical);
      if (!stat.isFile()) continue;
      const content = fs.readFileSync(canonical, 'utf8');
      if (content.includes('\0')) continue;
      const clipped = clipToBytes(content, budget);
      if (!clipped.text) {
        skipped += 1;
        continue;
      }
      budget -= Buffer.byteLength(clipped.text, 'utf8');
      const note = clipped.truncated ? '\n…（附件已按本次预算截断）' : '';
      blocks.push({ type: 'text', text: `<attachment path="${canonical}">\n${clipped.text}${note}\n</attachment>` });
    } catch {
      /* 附件可能已被删除 */
    }
  }
  if (skipped > 0) {
    // 用户以为附上了 N 个文件却只有部分进入上下文时，必须说出来。
    blocks.push({
      type: 'text',
      text: `[另有 ${skipped} 个附件未纳入本次上下文：已超出 ${ATTACHMENT_CONTEXT_BYTES} 字节预算]`,
    });
  }
  return blocks;
}

/** Remove only the session-owned attachment directory below Studio userData. */
function removeAttachmentDirectory(sessionId, { root: studioRoot, strict = false } = {}) {
  const rawSession = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!rawSession || ['projects', 'draft'].includes(rawSession) || !/^[A-Za-z0-9-]{1,80}$/.test(rawSession)) return false;
  const safeSession = safeSessionDirectoryName(sessionId);
  let root;
  let target;
  try {
    root = managedAttachmentRoot({ root: studioRoot && attachmentsDirectory(studioRoot) });
    if (!root) return false;
    target = path.join(root, safeSession);
    const stat = lstatIfPresent(target);
    if (!stat) return false;
    if (!stat.isDirectory()) {
      if (strict) throw new Error('Studio 会话附件目录需要是普通目录');
      return false;
    }
    const canonical = fs.realpathSync(target);
    if (path.dirname(canonical) !== root) return false;
    target = canonical;
  } catch (error) {
    if (strict) throw error;
    return false;
  }
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

/**
 * Remove session directories that no longer belong to a Studio conversation.
 *
 * Cleanup runs before the first renderer is created. Only direct, ordinary
 * service-named directories are eligible; `draft`, active conversation IDs and
 * every non-directory entry stay untouched.
 */
function cleanupOrphanedAttachmentDirectories(activeSessionIds = []) {
  const root = managedAttachmentRoot();
  if (!root) return { removed: 0, failed: 0 };
  const protectedNames = new Set(['draft', 'projects']);
  for (const value of activeSessionIds) {
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    const raw = String(value).trim();
    if (raw) protectedNames.add(safeSessionDirectoryName(raw));
  }

  let removed = 0;
  let failed = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (protectedNames.has(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (safeSessionDirectoryName(entry.name) !== entry.name) continue;
    const target = path.join(root, entry.name);
    try {
      const stat = lstatIfPresent(target);
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
      const canonical = fs.realpathSync(target);
      if (path.dirname(canonical) !== root) continue;
      fs.rmSync(canonical, { recursive: true });
      removed += 1;
    } catch {
      failed += 1;
    }
  }
  return { removed, failed };
}

module.exports = {
  pickAttachments,
  saveUpload,
  saveAttachment,
  readAttachmentFile,
  attachmentSize,
  resolveAttachmentPath,
  resolveAttachmentFile,
  attachmentContext,
  removeAttachmentDirectory,
  cleanupOrphanedAttachmentDirectories,
  ATTACHMENT_MIME,
};
