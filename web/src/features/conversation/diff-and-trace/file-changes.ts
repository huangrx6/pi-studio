import type { ChatMessage, TurnDiff } from '../../../types/chat-types';

export type FileChange = {
  path: string;
  label: string;
  operations: Array<{ id: string; diff?: string; content?: string }>;
  added: number;
  removed: number;
  completeCounts: boolean;
  /** Lines written by a whole-file `write`, used when no diff exists. */
  lines?: number;
};

/** Line count of a whole-file write, ignoring a single trailing newline. */
export function writtenLineCount(content: string): number {
  if (!content) return 0;
  return content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
}

function normalizedPath(path: string) {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return `${path.startsWith('/') ? '/' : ''}${parts.join('/')}`;
}

/** Slash-normalize for comparisons across tool args and Git labels. */
export function normalizePathKey(value: string) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+/g, '/');
}

/**
 * Tool paths and Git snapshot paths often disagree on workspace root / cwd.
 * Treat equal paths, equal labels, or boundary-aligned suffixes as the same file.
 */
export function sameChangePath(
  left: { path?: string; label?: string },
  right: { path?: string; label?: string },
) {
  const pairs: Array<[string, string]> = [
    [left.path || '', right.path || ''],
    [left.label || '', right.label || ''],
    [left.path || '', right.label || ''],
    [left.label || '', right.path || ''],
  ];
  for (const [rawA, rawB] of pairs) {
    const a = normalizePathKey(rawA).replace(/\/$/, '');
    const b = normalizePathKey(rawB).replace(/\/$/, '');
    if (!a || !b) continue;
    if (a === b) return true;
    const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
    if (longer.endsWith(`/${shorter}`)) return true;
  }
  return false;
}

/** Build a unified diff for a whole-file write when the tool result omitted one. */
export function synthesizeWritePatch(label: string, content: string) {
  const relative = normalizePathKey(label).replace(/^\//, '') || 'file';
  const text = String(content ?? '').replace(/\r\n/g, '\n');
  const body = text.replace(/\n$/, '');
  const lines = body.length ? body.split('\n') : [];
  if (!lines.length) {
    return [
      `diff --git a/${relative} b/${relative}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${relative}`,
      '@@ -0,0 +1 @@',
      '+',
    ].join('\n');
  }
  return [
    `diff --git a/${relative} b/${relative}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relative}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join('\n');
}

/** Prefer an explicit tool diff; otherwise synthesize from the last write body. */
export function toolFilePatch(file: Pick<FileChange, 'label' | 'operations'>) {
  const joined = file.operations.map((operation) => operation.diff).filter(Boolean).join('\n');
  if (joined) return joined;
  for (let index = file.operations.length - 1; index >= 0; index -= 1) {
    const content = file.operations[index]?.content;
    if (typeof content === 'string') return synthesizeWritePatch(file.label, content);
  }
  return undefined;
}

/** A write's content length alone does not say how many lines changed. */
export function toolResultDiff(result: ChatMessage) {
  const details = result.details as { patch?: unknown; diff?: unknown } | undefined;
  const patch = typeof details?.patch === 'string' && details.patch;
  const diff = patch || (typeof details?.diff === 'string' && details.diff);
  if (!diff) return undefined;
  let added = 0, removed = 0, inHunk = !patch;
  for (const line of diff.split('\n')) {
    if (patch && line.startsWith('@@ ')) { inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith('+')) added++;
    if (line.startsWith('-')) removed++;
  }
  return { diff, added, removed };
}

/** Only successful mutation tools are evidence of a change. Reads and shell
 * commands cannot establish a file delta from their arguments alone. */
export function collectFileChanges(messages: ChatMessage[], results: Map<string, ChatMessage>, cwd = ''): FileChange[] {
  const files = new Map<string, FileChange>();
  const seen = new Set<string>();
  for (const message of messages) for (const call of message.content) {
    if (call.type !== 'toolCall' || !['edit', 'write'].includes(call.name) || seen.has(call.id)) continue;
    seen.add(call.id);
    const result = results.get(call.id);
    if (!result || result.isError) continue;
    const target = call.arguments.path || call.arguments.file_path;
    if (typeof target !== 'string' || !target.trim()) continue;
    const path = normalizedPath(target.startsWith('/') || !cwd ? target : `${cwd}/${target}`);
    const root = normalizedPath(cwd).replace(/\/$/, '');
    const label = root && path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;
    const delta = toolResultDiff(result);
    const file = files.get(path) || { path, label, operations: [], added: 0, removed: 0, completeCounts: true };
    if (delta) {
      file.added += delta.added;
      file.removed += delta.removed;
    } else {
      file.completeCounts = false;
      if (call.name === 'write' && typeof call.arguments.content === 'string') {
        // A whole-file write replaces the file: the last write wins.
        file.lines = writtenLineCount(call.arguments.content);
      }
    }
    file.operations.push({ id: call.id, diff: delta?.diff, content: call.name === 'write' && typeof call.arguments.content === 'string' ? call.arguments.content : undefined });
    files.set(path, file);
  }
  return [...files.values()];
}

/**
 * 找回一轮对话的 turn diff。
 *
 * 写入侧把 diff.at 设为本轮最后一条助手消息的时间戳，正常情况是精确匹配；
 * 旧版本保存的是「结束时刻」，比消息时间戳晚几十秒，所以再退化到时间窗口：
 * 只要有 diff 落在 [本轮最后一条消息, 下一条用户消息) 之间，就属于这一轮。
 * 用「下一条用户消息」做上界，避免把下一轮的 diff 挂到没有改动的这一轮上。
 */
export function findTurnDiff(
  diffs: TurnDiff[] | undefined,
  { from, until }: { from?: number; until?: number },
): TurnDiff | undefined {
  if (!Array.isArray(diffs) || diffs.length === 0) return undefined;
  if (typeof from !== 'number' || !Number.isFinite(from)) return undefined;
  const start = from;
  const exact = diffs.find((diff) => diff.at === start);
  if (exact) return exact;
  const upper = typeof until === 'number' && Number.isFinite(until) ? until : Number.POSITIVE_INFINITY;
  return diffs
    .filter((diff) => diff.at > start && diff.at < upper)
    .sort((left, right) => left.at - right.at)[0];
}

/**
 * Precompute turn → git diff once per transcript change so the message list does
 * not re-scan the whole diff array on every assistant bubble render.
 */
export function indexTurnDiffs(
  turns: Array<{ kind: string; messages?: ChatMessage[] }>,
  diffs: TurnDiff[] | undefined,
  nextUserTimestamps: number[],
): Map<number, TurnDiff | undefined> {
  const map = new Map<number, TurnDiff | undefined>();
  if (!Array.isArray(diffs) || diffs.length === 0) return map;
  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index];
    if (turn.kind !== 'assistant' || !turn.messages?.length) continue;
    const from = turn.messages.at(-1)?.timestamp;
    map.set(index, findTurnDiff(diffs, { from, until: nextUserTimestamps[index] }));
  }
  return map;
}

export type DisplayFile = {
  path: string;
  label: string;
  added: number;
  removed: number;
  complete: boolean;
  status: 'added' | 'modified' | 'deleted' | 'written';
  /** Whole-file write length, available even when no diff exists. */
  lines?: number;
  patch?: string;
  toolOnly?: boolean;
  binary?: boolean;
  truncated?: boolean;
};

/** 把 Git 文件与工具文件合并；同一路径以 Git 数据为准。 */
function mergeFiles(git: TurnDiff | undefined, toolFiles: FileChange[]): DisplayFile[] {
  const merged = new Map<string, DisplayFile>();
  for (const file of git?.files ?? []) {
    merged.set(file.path, {
      path: file.path,
      label: file.label,
      added: file.added,
      removed: file.removed,
      complete: file.completeCounts !== false,
      status: file.status,
      patch: file.patch,
      binary: file.binary,
      truncated: file.truncated,
    });
  }
  for (const file of toolFiles) {
    const patch = toolFilePatch(file);
    const existing = [...merged.values()].find((item) => sameChangePath(item, file));
    if (existing) {
      // Git 优先保留路径/状态；缺补丁时用工具 diff 或整文件写入内容补上。
      if (!existing.patch && patch) {
        existing.patch = patch;
        if (!existing.complete || (existing.added === 0 && existing.removed === 0)) {
          const counted = countPatch(patch);
          if (counted) {
            existing.added = counted.added;
            existing.removed = counted.removed;
            existing.complete = true;
          } else if (file.lines !== undefined) {
            existing.lines = file.lines;
          }
        }
      } else if (!existing.complete && existing.lines === undefined && file.lines !== undefined) {
        existing.lines = file.lines;
      }
      continue;
    }
    const counted = patch ? countPatch(patch) : undefined;
    merged.set(file.path, {
      path: file.path,
      label: file.label,
      toolOnly: true,
      added: counted?.added ?? file.added,
      removed: counted?.removed ?? file.removed,
      complete: counted ? true : file.completeCounts,
      status: counted && counted.removed === 0 && /\/dev\/null/.test(patch || '') ? 'added' : 'written',
      lines: file.lines,
      patch,
    });
  }
  return [...merged.values()];
}

function countPatch(patch: string) {
  const details = /^(?:@@ |diff --git |--- )/m.test(patch) ? { patch } : { diff: patch };
  const delta = toolResultDiff({ details } as ChatMessage);
  return delta ? { added: delta.added, removed: delta.removed } : undefined;
}

export function buildChangeReview(git: TurnDiff | undefined, files: FileChange[], at: number, sourceEntry?: number) {
  const display = mergeFiles(git, files);
  const review: TurnDiff = {
    ...git, at: git?.at ?? at, sourceEntry,
    totalAdded: display.reduce((sum, file) => sum + file.added, 0),
    totalRemoved: display.reduce((sum, file) => sum + file.removed, 0),
    files: display.map(file => ({ ...file, status: file.status === 'written' ? 'modified' : file.status, completeCounts: file.complete })),
  };
  return { display, review };
}

export function withChangeReview(history: TurnDiff[], review: TurnDiff) {
  return history.some(turn => turn.at === review.at)
    ? history.map(turn => turn.at === review.at ? review : turn)
    : [...history, review];
}
