const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const MAX_ATTACHMENT_BYTES = 6 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
});

function reviewAttachmentsDir() {
  return path.join(studioDataDirectory(), 'review-attachments');
}

function saveReviewScreenshotAttachment(dataUrl) {
  if (typeof dataUrl !== 'string') throw new Error('无效的截图数据');
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/u);
  if (!match) throw new Error('仅支持 PNG / JPEG / WebP 格式的截图批注');
  const mimeType = match[1];
  const ext = ALLOWED_IMAGE_MIMES[mimeType];
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length || buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new Error('截图附件大小需在 1 字节至 6 MB 之间');
  }
  const dir = reviewAttachmentsDir();
  fs.mkdirSync(dir, { recursive: true });
  const id = randomUUID();
  const filePath = path.join(dir, `${id}.${ext}`);
  fs.writeFileSync(filePath, buffer, { mode: 0o600 });
  return {
    attachmentId: id,
    attachmentPath: filePath,
    mimeType,
    bytes: buffer.length,
  };
}

function removeManagedAttachmentIfOwned(filePath) {
  if (!filePath || typeof filePath !== 'string') return;
  try {
    const base = path.resolve(reviewAttachmentsDir());
    const resolved = path.resolve(filePath);
    if (resolved.startsWith(base + path.sep) && fs.existsSync(resolved)) {
      fs.rmSync(resolved, { force: true });
    }
  } catch {
    // Best-effort cleanup.
  }
}

const SCOPE_KINDS = new Set(['team_thread', 'conversation']);
const TARGET_KINDS = new Set(['diff_line', 'file_line', 'browser_element', 'screenshot_region']);
const SIDES = new Set(['left', 'right']);
const AUTHOR_TYPES = new Set(['human', 'reviewer_bot']);
const SEVERITIES = new Set(['must_fix', 'suggestion', 'question']);
const STATUSES = new Set(['draft', 'submitted', 'resolved', 'outdated']);

const SEVERITY_LABEL = {
  must_fix: '必改',
  suggestion: '建议',
  question: '疑问',
};

function mapAnnotationRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    scopeKind: row.scope_kind,
    scopeId: row.scope_id,
    targetKind: row.target_kind,
    filePath: row.file_path || '',
    side: row.side || 'right',
    startLine: row.start_line === null || row.start_line === undefined ? undefined : Number(row.start_line),
    endLine: row.end_line === null || row.end_line === undefined ? undefined : Number(row.end_line),
    codeSnippet: row.code_snippet || '',
    domSelector: row.dom_selector || '',
    attachmentPath: row.attachment_path || '',
    authorType: row.author_type || 'human',
    authorId: row.author_id || '',
    severity: row.severity || 'must_fix',
    body: row.body,
    status: row.status || 'draft',
    roundNo: Number(row.round_no || 1),
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function validateScope(scopeKind, scopeId) {
  if (!SCOPE_KINDS.has(scopeKind)) throw new Error('无效的批注作用域类型');
  const id = typeof scopeId === 'string' ? scopeId.trim() : '';
  if (!id || id.length > 200) throw new Error('缺少有效的批注作用域标识');
  return { scopeKind, scopeId: id };
}

function listReviewAnnotations(scopeKind, scopeId, { includeResolved = true } = {}) {
  const scope = validateScope(scopeKind, scopeId);
  const studio = getStudioDatabase();
  const rows = studio.db.prepare(`
    SELECT * FROM weave_review_annotations
    WHERE scope_kind = ? AND scope_id = ?
      ${includeResolved ? '' : "AND status IN ('draft', 'submitted')"}
    ORDER BY created_at ASC, rowid ASC
  `).all(scope.scopeKind, scope.scopeId);
  return rows.map(mapAnnotationRow);
}

function getReviewAnnotation(id) {
  if (typeof id !== 'string' || !id) return null;
  const studio = getStudioDatabase();
  return mapAnnotationRow(studio.db.prepare('SELECT * FROM weave_review_annotations WHERE id = ?').get(id));
}

function saveReviewAnnotation(input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const existing = input.id ? getReviewAnnotation(input.id) : null;
    if (input.id && !existing) throw new Error('该审阅批注已不存在');

    const scope = existing
      ? { scopeKind: existing.scopeKind, scopeId: existing.scopeId }
      : validateScope(input.scopeKind, input.scopeId);

    const body = typeof input.body === 'string' ? input.body.trim() : (existing?.body || '');
    if (!body || body.length > 4_000) {
      throw new Error('请输入 1 至 4000 个字符的批注内容');
    }

    const targetKind = input.targetKind !== undefined
      ? (TARGET_KINDS.has(input.targetKind) ? input.targetKind : (() => { throw new Error('无效的批注目标类型'); })())
      : (existing?.targetKind || 'diff_line');
    const side = input.side !== undefined
      ? (SIDES.has(input.side) ? input.side : 'right')
      : (existing?.side || 'right');
    const authorType = input.authorType !== undefined
      ? (AUTHOR_TYPES.has(input.authorType) ? input.authorType : 'human')
      : (existing?.authorType || 'human');
    const severity = input.severity !== undefined
      ? (SEVERITIES.has(input.severity) ? input.severity : 'must_fix')
      : (existing?.severity || 'must_fix');
    const status = input.status !== undefined
      ? (STATUSES.has(input.status) ? input.status : 'draft')
      : (existing?.status || 'draft');

    const startLineRaw = input.startLine !== undefined ? input.startLine : existing?.startLine;
    const endLineRaw = input.endLine !== undefined ? input.endLine : existing?.endLine;
    const startLine = startLineRaw !== undefined && startLineRaw !== null && Number.isFinite(Number(startLineRaw))
      ? Math.max(1, Math.floor(Number(startLineRaw)))
      : null;
    const endLine = endLineRaw !== undefined && endLineRaw !== null && Number.isFinite(Number(endLineRaw))
      ? Math.max(startLine || 1, Math.floor(Number(endLineRaw)))
      : startLine;

    const filePath = input.filePath !== undefined
      ? String(input.filePath || '').trim().slice(0, 512)
      : (existing?.filePath || '');
    const codeSnippet = input.codeSnippet !== undefined
      ? String(input.codeSnippet || '').slice(0, 2_000)
      : (existing?.codeSnippet || '');
    const domSelector = input.domSelector !== undefined
      ? String(input.domSelector || '').trim().slice(0, 512)
      : (existing?.domSelector || '');
    const attachmentPath = input.attachmentPath !== undefined
      ? String(input.attachmentPath || '').trim().slice(0, 512)
      : (existing?.attachmentPath || '');
    const authorId = input.authorId !== undefined
      ? String(input.authorId || '').trim().slice(0, 128)
      : (existing?.authorId || '');
    const roundNo = Math.max(1, Math.floor(Number(input.roundNo ?? existing?.roundNo ?? 1) || 1));

    const now = Date.now();
    const id = existing?.id || randomUUID();

    if (existing) {
      studio.db.prepare(`
        UPDATE weave_review_annotations
        SET target_kind = ?, file_path = ?, side = ?, start_line = ?, end_line = ?,
            code_snippet = ?, dom_selector = ?, attachment_path = ?,
            severity = ?, body = ?, status = ?, round_no = ?, updated_at = ?
        WHERE id = ?
      `).run(
        targetKind,
        filePath,
        side,
        startLine,
        endLine,
        codeSnippet,
        domSelector,
        attachmentPath,
        severity,
        body,
        status,
        roundNo,
        now,
        id,
      );
    } else {
      studio.db.prepare(`
        INSERT INTO weave_review_annotations(
          id, scope_kind, scope_id, target_kind, file_path, side, start_line, end_line,
          code_snippet, dom_selector, attachment_path, author_type, author_id,
          severity, body, status, round_no, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        scope.scopeKind,
        scope.scopeId,
        targetKind,
        filePath,
        side,
        startLine,
        endLine,
        codeSnippet,
        domSelector,
        attachmentPath,
        authorType,
        authorId,
        severity,
        body,
        status,
        roundNo,
        now,
        now,
      );
    }
    return getReviewAnnotation(id);
  });
}

function deleteReviewAnnotation(id) {
  if (typeof id !== 'string' || !id) throw new Error('请选择要删除的批注');
  const studio = getStudioDatabase();
  const current = getReviewAnnotation(id);
  if (!current) throw new Error('该审阅批注已不存在');
  studio.db.prepare('DELETE FROM weave_review_annotations WHERE id = ?').run(id);
  if (current.attachmentPath) removeManagedAttachmentIfOwned(current.attachmentPath);
  return { ok: true, id, scopeKind: current.scopeKind, scopeId: current.scopeId };
}

function saveVisualAnnotation(input = {}) {
  let attachmentPath = typeof input.attachmentPath === 'string' ? input.attachmentPath.trim() : '';
  if (typeof input.imageDataUrl === 'string' && input.imageDataUrl.trim()) {
    const saved = saveReviewScreenshotAttachment(input.imageDataUrl.trim());
    attachmentPath = saved.attachmentPath;
  }
  const targetKind = input.targetKind === 'screenshot_region' || attachmentPath
    ? (input.domSelector ? 'browser_element' : 'screenshot_region')
    : 'browser_element';
  return saveReviewAnnotation({
    ...input,
    targetKind,
    attachmentPath,
  });
}

function resolveReviewAnnotation(id, status = 'resolved') {
  if (!STATUSES.has(status)) throw new Error('无效的批注状态');
  const current = getReviewAnnotation(id);
  if (!current) throw new Error('该审阅批注已不存在');
  return saveReviewAnnotation({ id, status });
}

function formatAnnotationsPrompt(annotations = [], summaryNote = '') {
  const lines = [
    '[审阅批注修订清单]',
    `请逐项处理以下 ${annotations.length} 条审阅批注，完成针对性修改并验证无回归：`,
  ];
  const note = String(summaryNote || '').trim();
  if (note) {
    lines.push('', `总体说明：${note}`);
  }

  annotations.forEach((item, index) => {
    const tag = SEVERITY_LABEL[item.severity] || '必改';
    const range = item.startLine
      ? (item.endLine && item.endLine !== item.startLine ? `L${item.startLine}-L${item.endLine}` : `L${item.startLine}`)
      : '';
    const sideHint = item.side === 'left' ? '（修改前）' : '';
    const location = item.filePath
      ? `${item.filePath}${range ? `:${range}` : ''}${sideHint}`
      : (item.domSelector ? `页面元素 ${item.domSelector}` : '整体改动');

    lines.push('', `### ${index + 1}. [${tag}] ${location}`);
    if (item.codeSnippet) {
      lines.push('```', item.codeSnippet.trimEnd(), '```');
    }
    if (item.domSelector && item.filePath) {
      lines.push(`- DOM 选择器：\`${item.domSelector}\``);
    }
    if (item.attachmentPath) {
      lines.push(`- 标注截图：${item.attachmentPath}`);
    }
    lines.push(`- 批注意见：${item.body}`);
  });

  return lines.join('\n');
}

function consumeDraftAnnotations(scopeKind, scopeId, { summaryNote = '', annotationIds } = {}) {
  const scope = validateScope(scopeKind, scopeId);
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const drafts = listReviewAnnotations(scope.scopeKind, scope.scopeId)
      .filter((item) => item.status === 'draft')
      .filter((item) => !Array.isArray(annotationIds) || annotationIds.includes(item.id));
    if (!drafts.length) {
      throw new Error('当前没有待发送的草稿批注');
    }
    const now = Date.now();
    const mark = studio.db.prepare("UPDATE weave_review_annotations SET status = 'submitted', updated_at = ? WHERE id = ?");
    for (const item of drafts) {
      mark.run(now, item.id);
    }
    return {
      count: drafts.length,
      submittedIds: drafts.map((item) => item.id),
      prompt: formatAnnotationsPrompt(drafts, summaryNote),
    };
  });
}

function markSubmittedAnnotationsResolved(scopeKind, scopeId) {
  const scope = validateScope(scopeKind, scopeId);
  const studio = getStudioDatabase();
  const res = studio.db.prepare(`
    UPDATE weave_review_annotations
    SET status = 'resolved', updated_at = ?
    WHERE scope_kind = ? AND scope_id = ? AND status = 'submitted'
  `).run(Date.now(), scope.scopeKind, scope.scopeId);
  return { resolved: res.changes };
}

module.exports = {
  consumeDraftAnnotations,
  deleteReviewAnnotation,
  formatAnnotationsPrompt,
  getReviewAnnotation,
  listReviewAnnotations,
  markSubmittedAnnotationsResolved,
  resolveReviewAnnotation,
  reviewAttachmentsDir,
  saveReviewAnnotation,
  saveReviewScreenshotAttachment,
  saveVisualAnnotation,
};
