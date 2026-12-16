import type { ChatMessage, TurnDiffFile } from '../../../types/chat-types.ts';
import { normalizePathKey, synthesizeWritePatch } from '../diff-and-trace/file-changes.ts';

const EDIT_TOOLS = new Set(['edit', 'str_replace_editor', 'str_replace', 'multi_edit', 'apply_patch']);
const WRITE_TOOLS = new Set(['write', 'create_file', 'write_file']);

export function countPatchLines(patch: string): { added: number; removed: number } {
  const hasHunk = /^@@ /m.test(patch);
  let added = 0;
  let removed = 0;
  let inHunk = !hasHunk;
  for (const line of patch.split('\n')) {
    if (hasHunk && line.startsWith('@@ ')) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith('+') && !line.startsWith('+++ ')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('--- ')) removed += 1;
  }
  return { added, removed };
}

function splitLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized) return [];
  return normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n');
}

export function synthesizeEditPatch(
  label: string,
  edits: Array<{ oldText?: string; newText?: string }>,
): string {
  const relative = normalizePathKey(label).replace(/^\//, '') || 'file';
  const hunks: string[] = [];
  let lineCursor = 1;
  for (const edit of edits) {
    const oldLines = typeof edit.oldText === 'string' ? splitLines(edit.oldText) : [];
    const newLines = typeof edit.newText === 'string' ? splitLines(edit.newText) : [];
    if (!oldLines.length && !newLines.length) continue;
    const oldStart = oldLines.length ? lineCursor : Math.max(0, lineCursor - 1);
    const newStart = newLines.length ? lineCursor : Math.max(0, lineCursor - 1);
    hunks.push([
      `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`,
      ...oldLines.map((line) => `-${line}`),
      ...newLines.map((line) => `+${line}`),
    ].join('\n'));
    lineCursor += Math.max(oldLines.length, newLines.length, 1);
  }
  if (!hunks.length) return '';
  return [
    `diff --git a/${relative} b/${relative}`,
    `--- a/${relative}`,
    `+++ b/${relative}`,
    ...hunks,
  ].join('\n');
}

function extractEditsFromArgs(args: Record<string, unknown>): Array<{ oldText?: string; newText?: string }> {
  const list: Array<{ oldText?: string; newText?: string }> = [];
  if (Array.isArray(args.edits)) {
    for (const item of args.edits) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const oldText = typeof obj.oldText === 'string' ? obj.oldText : (typeof obj.old_string === 'string' ? obj.old_string : undefined);
      const newText = typeof obj.newText === 'string' ? obj.newText : (typeof obj.new_string === 'string' ? obj.new_string : undefined);
      if (oldText !== undefined || newText !== undefined) {
        list.push({ oldText, newText });
      }
    }
  }
  const topOld = typeof args.oldText === 'string' ? args.oldText : (typeof args.old_string === 'string' ? args.old_string : undefined);
  const topNew = typeof args.newText === 'string' ? args.newText : (typeof args.new_string === 'string' ? args.new_string : undefined);
  if (topOld !== undefined || topNew !== undefined) {
    list.push({ oldText: topOld, newText: topNew });
  }
  return list;
}

export function resolveToolDiffFile(
  toolName: string,
  args: Record<string, unknown>,
  result?: ChatMessage,
): TurnDiffFile | null {
  const lower = String(toolName || '').trim().toLowerCase();
  const rawPath = typeof args.path === 'string'
    ? args.path
    : (typeof args.file_path === 'string' ? args.file_path : (typeof args.filePath === 'string' ? args.filePath : ''));
  const label = rawPath.split(/[\\/]/).filter(Boolean).slice(-2).join('/') || rawPath || 'file';

  const details = result?.details as { patch?: unknown; diff?: unknown } | undefined;
  let patch = typeof details?.patch === 'string' && details.patch.trim() ? details.patch.trim() : '';
  if (!patch && typeof details?.diff === 'string' && details.diff.trim()) {
    patch = details.diff.trim();
  }
  if (!patch && EDIT_TOOLS.has(lower)) {
    const edits = extractEditsFromArgs(args);
    if (edits.length > 0) {
      patch = synthesizeEditPatch(label, edits);
    }
  }
  if (!patch && WRITE_TOOLS.has(lower)) {
    const content = typeof args.content === 'string'
      ? args.content
      : (typeof args.file_text === 'string' ? args.file_text : (typeof args.text === 'string' ? args.text : undefined));
    if (content !== undefined) {
      patch = synthesizeWritePatch(label, content);
    }
  }
  if (!patch) return null;

  const { added, removed } = countPatchLines(patch);
  const isUnified = /^@@ /m.test(patch);
  return {
    path: rawPath || label,
    label,
    status: WRITE_TOOLS.has(lower) ? 'added' : 'modified',
    patch,
    added,
    removed,
    completeCounts: true,
    toolOnly: !isUnified,
  };
}

export function isEditOrWriteToolName(toolName: string): boolean {
  const lower = String(toolName || '').trim().toLowerCase();
  return EDIT_TOOLS.has(lower) || WRITE_TOOLS.has(lower);
}
