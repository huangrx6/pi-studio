'use strict';

const { OPENUI_PROMPT } = require('../../core/openui-prompt.cjs');

// Official OpenUI Lang (@openuidev/react-ui) extraction, validation, and prompt.
const MAX_BYTES = 128 * 1024;
const ROOT_RE = /^\s*root\s*=\s*(Card|Stack)\s*\(/m;
const FENCED_OPENUI_RE = /(?:^|\n)[ \t]*(`{3,}|~{3,})[ \t]*(?:openui-lang|openui)\b[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)/i;

function extractTitle(code) {
  const header = code.match(/\b(?:CardHeader|InlineHeader|ArchitectureFlow|Timeline|CheckReport|BranchMap)\s*\(\s*"((?:[^"\\]|\\.)*)"/);
  if (header) {
    try {
      const parsed = JSON.parse(`"${header[1]}"`);
      if (parsed && parsed.trim()) return parsed.trim().slice(0, 120);
    } catch { /* fallback */ }
  }
  return '交互画板';
}

function extractOpenUIBlock(raw, { streaming = false } = {}) {
  const text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) return null;

  const fenced = text.match(FENCED_OPENUI_RE);
  if (fenced) {
    const code = fenced[2].trim();
    const isClosed = new RegExp(`\\n[ \\t]*${fenced[1]}[ \\t]*(?:\\n|$)`).test(fenced[0]);
    if (!code) return null;
    if (!streaming && !isClosed && !ROOT_RE.test(code)) return null;
    const summary = text.slice(0, fenced.index).trim();
    return { code, summary, closed: isClosed };
  }

  const trimmed = text.trim();
  if (ROOT_RE.test(trimmed)) {
    const startIdx = trimmed.search(ROOT_RE);
    const code = trimmed.slice(startIdx).trim();
    const summary = trimmed.slice(0, startIdx).trim();
    return { code, summary, closed: !streaming };
  }

  return null;
}

function parseOpenUIWithReason(raw, options = {}) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { scene: null, reason: 'empty', diagnostic: null };
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_BYTES) {
    return { scene: null, reason: 'size', diagnostic: { maxBytes: MAX_BYTES } };
  }
  const extracted = extractOpenUIBlock(raw, options);
  if (!extracted || !extracted.code) {
    return { scene: null, reason: 'no_openui_block', diagnostic: null };
  }
  if (!ROOT_RE.test(extracted.code)) {
    return { scene: null, reason: 'missing_official_root', diagnostic: null };
  }
  const alt = extractTitle(extracted.code);
  return {
    scene: {
      version: 1,
      kind: 'openui',
      alt,
      response: extracted.code,
    },
    reason: null,
    diagnostic: null,
  };
}

function parseOpenUI(raw, options = {}) {
  return parseOpenUIWithReason(raw, options).scene;
}

module.exports = {
  MAX_BYTES,
  OPENUI_PROMPT,
  extractOpenUIBlock,
  parseOpenUI,
  parseOpenUIWithReason,
};
