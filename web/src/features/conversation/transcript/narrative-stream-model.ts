import type { ChatMessage, RequestTrace, ToolCallBlock, TurnDiff } from '../../../types/chat-types.ts';
import {
  buildExecutionPhases,
  type ConversationImage,
  type ExecutionPhase,
  type PhaseCategory,
} from '../tasks/execution-flow-model.ts';
import { normalizePathKey, toolResultDiff, writtenLineCount } from '../diff-and-trace/file-changes.ts';
import { activityKind, type ActivityEntry, type BuiltTurnContent } from './turn-content.ts';

type TurnSegment = BuiltTurnContent['segments'][number];

export type NarrativeBlock =
  | { kind: 'text'; key: string; text: string }
  | { kind: 'images'; key: string; images: ConversationImage[] }
  | { kind: 'work'; key: string; entries: ActivityEntry[]; toolImages: Map<string, ConversationImage[]> };

export type StepIconKind =
  | 'thinking'
  | 'read'
  | 'search'
  | 'edit'
  | 'command'
  | 'web'
  | 'verify'
  | 'agent'
  | 'other';

export type NarrativeStepItem = {
  key: string;
  entry: ActivityEntry;
  icon: StepIconKind;
  /** Leading action phrase, e.g. "已读取" / "已创建" / "已在 render.py 中搜索" */
  prefix: string;
  /** Underlined clickable file basename when applicable */
  fileLabel?: string;
  filePath?: string;
  /** Secondary inline detail after fileLabel, e.g. `“preview|sandbox”` or command snippet */
  detail?: string;
  diff?: { added: number; removed: number };
  images: ConversationImage[];
  status: 'running' | 'done' | 'error' | 'incomplete';
  liveThoughtExcerpt?: string;
};

export type NarrativePhase = ExecutionPhase & {
  icon: StepIconKind;
  headline: string;
  diff?: { added: number; removed: number };
  imageCount: number;
  steps: NarrativeStepItem[];
};

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function compactRelativeFileLabel(filePath: string, cwd?: string): string {
  const normalized = normalizePathKey(filePath);
  if (!normalized) return '';
  let display = normalized;
  if (cwd) {
    const cleanCwd = normalizePathKey(cwd).replace(/\/+$/, '');
    if (cleanCwd && display.startsWith(`${cleanCwd}/`)) {
      display = display.slice(cleanCwd.length + 1);
    }
  }
  if (display.startsWith('/')) {
    const parts = display.split('/').filter(Boolean);
    display = parts.length <= 2 ? parts.join('/') : parts.slice(-2).join('/');
  }
  if (display.length <= 44) return display;
  const parts = display.split('/').filter(Boolean);
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join('/');
    if (tail.length <= 44) return tail;
  }
  return basename(display);
}

/** Collect all concrete file paths touched by tools or Git snapshots in a turn. */
export function collectTurnFilePaths(
  messages: readonly ChatMessage[],
  gitDiff?: TurnDiff,
): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = normalizePathKey(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    output.push(trimmed);
  };

  for (const file of gitDiff?.files ?? []) add(file.path);
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type !== 'toolCall') continue;
      add(block.arguments?.path);
      add(block.arguments?.file_path);
    }
  }
  return output;
}

/**
 * Resolve a relative Markdown path token (e.g. `docs/PLAN.md`) against concrete paths
 * actually touched in this turn so links in thinking/prose open the exact same file & tab.
 */
export function resolveTurnFilePath(
  token: string,
  turnPaths: readonly string[],
  cwd?: string,
): string | undefined {
  const trimmed = token.trim();
  if (!trimmed || turnPaths.length === 0) return undefined;
  if (/^(?:\/|~\/|[a-zA-Z]:[\\/]|\\\\|file:)/i.test(trimmed)) return undefined;

  const clean = normalizePathKey(trimmed).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!clean) return undefined;

  const normalizedPaths = turnPaths.map((original) => ({
    original,
    key: normalizePathKey(original).replace(/\/+$/, ''),
  }));

  // 1. Exact workspace-root match first when cwd is present.
  if (cwd) {
    const cleanCwd = normalizePathKey(cwd).replace(/\/+$/, '');
    const exactKey = `${cleanCwd}/${clean}`;
    const exact = normalizedPaths.find((item) => item.key === exactKey);
    if (exact) return exact.original;
  }

  // 2. Boundary-aligned suffix match (e.g. `docs/PLAN.md` -> `.../dsh-workbench/docs/PLAN.md`).
  const matches = normalizedPaths.filter(
    (item) => item.key === clean || item.key.endsWith(`/${clean}`),
  );
  if (matches.length === 1) return matches[0].original;
  return undefined;
}

function toolFilePath(call: ToolCallBlock): string {
  const path = call.arguments?.path ?? call.arguments?.file_path;
  return typeof path === 'string' ? path.trim() : '';
}

function compactText(value: unknown, limit = 56): string {
  if (typeof value !== 'string') return '';
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function stripMarkdownNoise(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/^[\s>#*\-\d.、]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractThoughtHeadline(raw: string): string {
  const cleaned = stripMarkdownNoise(raw);
  if (!cleaned) return '';
  const clauses = cleaned
    .split(/(?:[。！？\n]|(?:\.\s+))/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 8);
  const lead = clauses[0] || '';
  if (lead.length < 8) return '';
  return lead.length > 40 ? `${lead.slice(0, 39).trimEnd()}…` : lead;
}

export function extractLiveThoughtExcerpt(raw: string, limit = 180): string {
  const cleaned = stripMarkdownNoise(raw);
  if (!cleaned) return '';
  if (cleaned.length <= limit) return cleaned;
  const tail = cleaned.slice(-limit);
  const sentenceBreak = tail.search(/[。！？；，,.]\s*/);
  const trimmed = sentenceBreak >= 0 && sentenceBreak < 52
    ? tail.slice(sentenceBreak + 1).trimStart()
    : tail.replace(/^\S*\s+/, '');
  return `…${trimmed || tail}`;
}

function categoryToIcon(category: PhaseCategory): StepIconKind {
  if (category === 'plan') return 'thinking';
  if (category === 'explore') return 'search';
  if (category === 'edit') return 'edit';
  if (category === 'command') return 'command';
  if (category === 'web') return 'web';
  if (category === 'verify') return 'verify';
  if (category === 'agent') return 'agent';
  return 'other';
}

function buildStepItem(
  entry: ActivityEntry,
  results: Map<string, ChatMessage>,
  toolImages?: ReadonlyMap<string, ConversationImage[]>,
  cwd?: string,
): NarrativeStepItem {
  if (entry.kind === 'thinking') {
    const hasText = !entry.block.redacted && Boolean(entry.block.thinking.trim());
    const headline = hasText ? extractThoughtHeadline(entry.block.thinking) : '';
    return {
      key: entry.key,
      entry,
      icon: 'thinking',
      prefix: entry.live ? '正在思考' : '思考过程',
      detail: headline || undefined,
      images: [],
      status: entry.live ? 'running' : 'done',
      liveThoughtExcerpt: entry.live && hasText ? extractLiveThoughtExcerpt(entry.block.thinking) : undefined,
    };
  }

  const { call } = entry;
  const result = results.get(call.id);
  const running = entry.live && !result;
  const status: NarrativeStepItem['status'] = running
    ? 'running'
    : !result
      ? 'incomplete'
      : result.isError
        ? 'error'
        : 'done';
  const kind = activityKind(entry);
  const args = call.arguments || {};
  const images = toolImages?.get(call.id) ?? [];
  const filePath = toolFilePath(call);
  const fileLabel = filePath ? compactRelativeFileLabel(filePath, cwd) : undefined;

  if (call.name === 'read') {
    return {
      key: entry.key,
      entry,
      icon: 'read',
      prefix: running ? '正在读取' : '已读取',
      fileLabel,
      filePath: filePath || undefined,
      detail: fileLabel ? undefined : '文件',
      images,
      status,
    };
  }

  if (call.name === 'grep' || call.name === 'find' || call.name === 'ls') {
    const pattern = compactText(args.pattern || args.query || args.glob, 34);
    if (call.name === 'grep' && pattern) {
      return {
        key: entry.key,
        entry,
        icon: 'search',
        prefix: running ? '正在搜索' : fileLabel ? '已在' : '已搜索',
        fileLabel,
        filePath: filePath || undefined,
        detail: fileLabel ? `中搜索“${pattern}”` : `“${pattern}”`,
        images,
        status,
      };
    }
    return {
      key: entry.key,
      entry,
      icon: 'search',
      prefix: running ? '正在查找' : call.name === 'ls' ? '已查看目录' : '已查找',
      fileLabel,
      filePath: filePath || undefined,
      detail: pattern ? `“${pattern}”` : undefined,
      images,
      status,
    };
  }

  if (kind === 'write' || kind === 'edit') {
    let diff: { added: number; removed: number } | undefined;
    if (result && !result.isError) {
      const parsed = toolResultDiff(result);
      if (parsed) {
        diff = { added: parsed.added, removed: parsed.removed };
      } else if (call.name === 'write' && typeof args.content === 'string') {
        const added = writtenLineCount(args.content);
        if (added > 0) diff = { added, removed: 0 };
      }
    }
    const verb = kind === 'write'
      ? (running ? '正在创建' : '已创建')
      : (running ? '正在编辑' : '已编辑');
    return {
      key: entry.key,
      entry,
      icon: 'edit',
      prefix: verb,
      fileLabel,
      filePath: filePath || undefined,
      diff,
      images,
      status,
    };
  }

  if (kind === 'command') {
    const cmd = compactText(args.command, 72) || '执行命令';
    return {
      key: entry.key,
      entry,
      icon: 'command',
      prefix: '',
      detail: cmd,
      images,
      status,
    };
  }

  if (call.name === 'browser_type') {
    return {
      key: entry.key,
      entry,
      icon: 'web',
      prefix: running ? '正在填写网页表单' : '已填写网页表单',
      images,
      status,
    };
  }

  if (images.length > 0 || call.name === 'browser_screenshot' || call.name.endsWith('take_screenshot')) {
    return {
      key: entry.key,
      entry,
      icon: 'verify',
      prefix: running ? '正在截取页面画面' : '已截取页面画面',
      detail: images.length > 1 ? `${images.length} 张` : undefined,
      images,
      status,
    };
  }

  if (kind === 'search' || kind === 'fetch' || kind === 'browser') {
    let target = compactText(args.query || args.url, 44);
    if (typeof args.url === 'string' && args.url.trim()) {
      try {
        const parsed = new URL(args.url);
        target = parsed.hostname || target;
      } catch {
        // Keep compact url text
      }
    }
    const verb = kind === 'search'
      ? (running ? '正在搜索网页' : '已搜索网页')
      : kind === 'fetch'
        ? (running ? '正在读取网页' : '已读取网页')
        : (running ? '正在操作页面' : '已操作页面');
    return {
      key: entry.key,
      entry,
      icon: 'web',
      prefix: verb,
      detail: target || undefined,
      images,
      status,
    };
  }

  if (kind === 'agent') {
    const name = compactText(args.name || args.role || args.task, 32) || '子任务';
    return {
      key: entry.key,
      entry,
      icon: 'agent',
      prefix: name,
      detail: running ? '进行中' : status === 'error' ? '执行失败' : '已完成',
      images,
      status,
    };
  }

  if (call.name === 'todo') {
    const action = typeof args.action === 'string' ? args.action : '';
    const itemsCount = Array.isArray(args.items) ? args.items.length : 0;
    const targetId = typeof args.id === 'number' ? `#${args.id}` : '';
    const details = result && !result.isError ? result.details as { tasks?: Array<{ status?: string; archivedAt?: number; closedAt?: number }> } | undefined : undefined;
    const tracked = details?.tasks?.filter((task) => task.status !== 'deleted' && !task.archivedAt && !task.closedAt) ?? [];
    const done = tracked.filter((task) => task.status === 'completed').length;
    const progressTag = tracked.length > 0 ? `${done}/${tracked.length}` : undefined;
    if (action === 'sync') {
      return {
        key: entry.key,
        entry,
        icon: 'thinking',
        prefix: running ? '正在更新任务清单' : '已更新任务清单',
        detail: progressTag || (itemsCount > 0 ? `${itemsCount} 项` : undefined),
        images,
        status,
      };
    }
    if (action === 'createMany') {
      return {
        key: entry.key,
        entry,
        icon: 'thinking',
        prefix: running ? '正在规划任务步骤' : '已规划任务步骤',
        detail: itemsCount > 0 ? `${itemsCount} 项` : progressTag,
        images,
        status,
      };
    }
    if (action === 'start') {
      return {
        key: entry.key,
        entry,
        icon: 'thinking',
        prefix: running ? '正在开始任务' : '已开始任务',
        detail: targetId || progressTag,
        images,
        status,
      };
    }
    if (action === 'complete' || action === 'finish') {
      return {
        key: entry.key,
        entry,
        icon: 'thinking',
        prefix: running ? '正在完成任务' : '已完成任务',
        detail: [targetId, progressTag].filter(Boolean).join(' · ') || undefined,
        images,
        status,
      };
    }
    return {
      key: entry.key,
      entry,
      icon: 'thinking',
      prefix: running ? '正在更新任务计划' : '已更新任务计划',
      detail: compactText(args.subject, 36) || progressTag,
      images,
      status,
    };
  }

  const baseName = call.name.split('__').at(-1) || call.name;
  return {
    key: entry.key,
    entry,
    icon: 'other',
    prefix: running ? `正在调用 ${baseName}` : `已调用 ${baseName}`,
    fileLabel,
    filePath: filePath || undefined,
    images,
    status,
  };
}

function isTrivialGluePhase(phase: ExecutionPhase): boolean {
  if (phase.images.length > 0 || phase.category === 'edit' || phase.category === 'verify') return false;
  if (phase.toolCount > 1) return false;
  const tool = phase.entries.find((entry): entry is Extract<ActivityEntry, { kind: 'tool' }> => entry.kind === 'tool');
  if (!tool) return false;
  return /^(?:tool_search|todo|ls)$/.test(tool.call.name);
}

function mergeTwoPhases(base: ExecutionPhase, next: ExecutionPhase, category: PhaseCategory): ExecutionPhase {
  const entries = [...base.entries, ...next.entries];
  const images = [...base.images, ...next.images];
  const errorCount = base.errorCount + next.errorCount;
  const incompleteCount = base.incompleteCount + next.incompleteCount;
  const toolCount = base.toolCount + next.toolCount;
  const thoughtCount = base.thoughtCount + next.thoughtCount;
  const status = next.status === 'running' || base.status === 'running'
    ? 'running'
    : errorCount > 0
      ? 'error'
      : incompleteCount > 0
        ? 'incomplete'
        : 'done';
  return {
    ...base,
    category,
    entries,
    images,
    errorCount,
    incompleteCount,
    toolCount,
    thoughtCount,
    status,
    activeLabel: next.activeLabel ?? base.activeLabel,
  };
}

/**
 * Consolidate raw micro-phases into at most ~5 calm editorial top-level groups:
 * 1) Absorb trivial glue calls (tool_search / todo).
 * 2) Merge visual QA loops (`verify -> brief command/explore -> verify`) into one `verify` group.
 * 3) Merge adjacent read/web/command research bursts so completed work never explodes into 20 rows.
 */
function consolidateExecutionPhases(raw: readonly ExecutionPhase[]): ExecutionPhase[] {
  if (raw.length <= 1) return [...raw];

  const withoutGlue: ExecutionPhase[] = [];
  for (const phase of raw) {
    const prev = withoutGlue.at(-1);
    if (prev && isTrivialGluePhase(phase) && phase.status !== 'running') {
      withoutGlue[withoutGlue.length - 1] = mergeTwoPhases(prev, phase, prev.category);
    } else {
      withoutGlue.push(phase);
    }
  }

  const mergedVerify: ExecutionPhase[] = [];
  let i = 0;
  while (i < withoutGlue.length) {
    let current = withoutGlue[i];
    if (current.category === 'verify') {
      while (i + 1 < withoutGlue.length) {
        const next = withoutGlue[i + 1];
        if (next.category === 'verify') {
          current = mergeTwoPhases(current, next, 'verify');
          i += 1;
          continue;
        }
        const afterNext = withoutGlue[i + 2];
        if (
          afterNext?.category === 'verify'
          && (next.category === 'command' || next.category === 'explore' || next.category === 'other')
          && next.toolCount <= 6
        ) {
          current = mergeTwoPhases(mergeTwoPhases(current, next, 'verify'), afterNext, 'verify');
          i += 2;
          continue;
        }
        break;
      }
    }
    mergedVerify.push(current);
    i += 1;
  }

  // Merge adjacent non-edit/non-verify research bursts (explore / web / command) when block is long (> 5 groups).
  if (mergedVerify.length <= 5) return mergedVerify;

  const coarse: ExecutionPhase[] = [];
  const isResearch = (cat: PhaseCategory) => cat === 'explore' || cat === 'web' || cat === 'command' || cat === 'plan' || cat === 'other';
  for (const phase of mergedVerify) {
    const prev = coarse.at(-1);
    if (
      prev
      && prev.status !== 'running'
      && phase.status !== 'running'
      && isResearch(prev.category)
      && isResearch(phase.category)
    ) {
      const keptCategory: PhaseCategory = prev.category === 'explore' || phase.category === 'explore'
        ? 'explore'
        : prev.category === 'web' || phase.category === 'web'
          ? 'web'
          : 'command';
      coarse[coarse.length - 1] = mergeTwoPhases(prev, phase, keptCategory);
    } else {
      coarse.push(phase);
    }
  }
  return coarse;
}

function buildPhaseHeadline(
  phase: ExecutionPhase,
  steps: readonly NarrativeStepItem[],
): string {
  const toolSteps = steps.filter((step) => step.entry.kind === 'tool');
  const running = phase.status === 'running';
  const fileNames = [...new Set(toolSteps.map((step) => step.fileLabel).filter((name): name is string => Boolean(name)))];

  if (phase.category === 'plan') {
    return running ? '正在思考' : '已思考';
  }
  if (phase.category === 'explore') {
    if (fileNames.length === 1) return `${running ? '正在读取' : '已读取'} ${fileNames[0]}`;
    if (fileNames.length > 1) return running ? `正在查阅 ${fileNames.length} 个文件` : `已读取 ${fileNames.length} 个文件`;
    return running ? '正在查阅源码与资料' : '已查阅源码与资料';
  }
  if (phase.category === 'edit') {
    if (fileNames.length === 1) return `${running ? '正在修改' : '已修改'} ${fileNames[0]}`;
    if (fileNames.length > 1) return `${running ? '正在修改' : '已修改'} ${fileNames[0]} 等 ${fileNames.length} 个文件`;
    return running ? '正在编写与修改代码' : '已编写与修改代码';
  }
  if (phase.category === 'verify') {
    if (phase.images.length > 0) {
      return running ? `正在验收页面（已截图 ${phase.images.length} 张）` : `页面验证与截图（${phase.images.length} 张）`;
    }
    return running ? '正在验证页面效果' : '已完成页面验证';
  }
  if (phase.category === 'web') {
    return running ? '正在检索网页资料' : '已检索网页资料';
  }
  if (phase.category === 'agent') {
    if (toolSteps.length === 1) {
      const single = toolSteps[0];
      return `${single.prefix} ${single.detail || (running ? '进行中' : '已完成')}`.trim();
    }
    return running ? `正在处理 ${toolSteps.length} 个子任务` : `已完成 ${toolSteps.length} 个子任务`;
  }
  if (phase.category === 'command') {
    return running
      ? '正在执行命令与检查'
      : toolSteps.length === 1 && toolSteps[0].detail
        ? toolSteps[0].detail
        : `已执行 ${toolSteps.length} 条命令`;
  }
  return running ? `正在${phase.title}` : `已完成${phase.title}`;
}

/**
 * Group turn segments in strict chronological order:
 * - Consecutive tool/thinking work + non-generated tool screenshots fuse into one `work` block.
 * - Intermediate assistant text and deliverable generated images stay in exact chronological place.
 */
export function buildNarrativeBlocks(
  segments: readonly TurnSegment[],
): NarrativeBlock[] {
  const generatedImageCalls = new Set<string>();
  for (const segment of segments) {
    if (segment.kind !== 'activity') continue;
    for (const entry of segment.entries) {
      if (entry.kind === 'tool' && activityKind(entry) === 'image') {
        generatedImageCalls.add(entry.call.id);
      }
    }
  }

  const output: NarrativeBlock[] = [];
  for (const segment of segments) {
    const previous = output.at(-1);
    if (segment.kind === 'activity') {
      if (previous?.kind === 'work') {
        previous.entries.push(...segment.entries);
      } else {
        output.push({
          kind: 'work',
          key: segment.key,
          entries: [...segment.entries],
          toolImages: new Map(),
        });
      }
      continue;
    }

    if (segment.kind === 'tool-images') {
      if (generatedImageCalls.has(segment.callId)) {
        output.push({ kind: 'images', key: segment.key, images: segment.images });
      } else if (previous?.kind === 'work') {
        const existing = previous.toolImages.get(segment.callId) ?? [];
        previous.toolImages.set(segment.callId, [...existing, ...segment.images]);
      } else {
        output.push({ kind: 'images', key: segment.key, images: segment.images });
      }
      continue;
    }

    if (segment.kind === 'images') {
      output.push({ kind: 'images', key: segment.key, images: segment.images });
      continue;
    }

    output.push({ kind: 'text', key: segment.key, text: segment.text });
  }

  return output;
}

export type ProcessJournalBlock = Exclude<NarrativeBlock, { kind: 'images' }>;

export interface PartitionedTurnNarrative {
  processBlocks: ProcessJournalBlock[];
  processImages: Extract<NarrativeBlock, { kind: 'images' }>[];
  trailingBlocks: NarrativeBlock[];
  hasFinalAnswer: boolean;
  useProcessJournal: boolean;
}

/**
 * Partition an assistant turn into pre-answer process blocks and trailing final answer blocks.
 * When >= 2 process blocks precede the final answer (e.g. interleaved work + narration),
 * the UI collapses them into one single-level flat chronological journal instead of nesting accordions.
 */
export function partitionTurnNarrativeBlocks(
  blocks: readonly NarrativeBlock[],
): PartitionedTurnNarrative {
  let lastWorkIndex = -1;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].kind === 'work') {
      lastWorkIndex = i;
      break;
    }
  }

  if (lastWorkIndex < 0) {
    return {
      processBlocks: [],
      processImages: [],
      trailingBlocks: [...blocks],
      hasFinalAnswer: false,
      useProcessJournal: false,
    };
  }

  const prefix = blocks.slice(0, lastWorkIndex + 1);
  const trailingBlocks = blocks.slice(lastWorkIndex + 1);
  const processBlocks: ProcessJournalBlock[] = [];
  const processImages: Extract<NarrativeBlock, { kind: 'images' }>[] = [];
  for (const block of prefix) {
    if (block.kind === 'images') processImages.push(block);
    else processBlocks.push(block);
  }
  const hasFinalAnswer = trailingBlocks.some(
    (block) => block.kind === 'text' && block.text.trim().length > 0,
  );

  return {
    processBlocks,
    processImages,
    trailingBlocks,
    hasFinalAnswer,
    useProcessJournal: processBlocks.length >= 2,
  };
}

export interface NarrativeWorkstreamSummary {
  icon: StepIconKind | 'summary';
  title: string;
  /** Muted secondary breakdown (e.g. "修改 1 个文件 · 运行 5 条命令 · 思考 3 次"). */
  meta?: string;
}

function summarizeStepBreakdown(
  steps: readonly NarrativeStepItem[],
  options?: { includeThinking?: boolean },
): { parts: string[]; distinctToolKinds: StepIconKind[]; totalToolCalls: number; thinkingCount: number } {
  const editedFiles = new Set<string>();
  const readFiles = new Set<string>();
  let editCalls = 0;
  let readCalls = 0;
  let searchCalls = 0;
  let commandCalls = 0;
  let verifyCalls = 0;
  let browserCalls = 0;
  let webCalls = 0;
  let agentCalls = 0;
  let todoCalls = 0;
  let otherCalls = 0;
  let thinkingCount = 0;

  for (const step of steps) {
    if (step.entry.kind === 'thinking') {
      thinkingCount += 1;
      continue;
    }
    const callName = step.entry.call.name;
    const rawKind = activityKind(step.entry);
    if (callName === 'todo') {
      todoCalls += 1;
    } else if (step.icon === 'edit') {
      editCalls += 1;
      if (step.fileLabel) editedFiles.add(step.fileLabel);
    } else if (step.icon === 'read') {
      readCalls += 1;
      if (step.fileLabel) readFiles.add(step.fileLabel);
    } else if (step.icon === 'search') {
      searchCalls += 1;
      if (step.fileLabel) readFiles.add(step.fileLabel);
    } else if (step.icon === 'command') {
      commandCalls += 1;
    } else if (step.icon === 'verify') {
      verifyCalls += 1;
    } else if (step.icon === 'web') {
      if (rawKind === 'browser') browserCalls += 1;
      else webCalls += 1;
    } else if (step.icon === 'agent') {
      agentCalls += 1;
    } else {
      otherCalls += 1;
    }
  }

  const distinctToolKinds: StepIconKind[] = [];
  const parts: string[] = [];

  if (editCalls > 0) {
    distinctToolKinds.push('edit');
    if (editedFiles.size === 1) {
      const onlyFile = [...editedFiles][0];
      const base = onlyFile.split('/').at(-1) || onlyFile;
      parts.push(`修改 ${base}`);
    } else if (editedFiles.size > 1) {
      parts.push(`修改 ${editedFiles.size} 个文件`);
    } else {
      parts.push(`修改 ${editCalls} 处代码`);
    }
  }
  if (readCalls + searchCalls > 0) {
    distinctToolKinds.push(readCalls > 0 ? 'read' : 'search');
    if (readFiles.size > 0) {
      parts.push(`查阅 ${readFiles.size} 个文件`);
    } else if (searchCalls > 0) {
      parts.push(`检索代码 ${searchCalls} 次`);
    } else {
      parts.push(`读取 ${readCalls} 项内容`);
    }
  }
  if (verifyCalls > 0) {
    distinctToolKinds.push('verify');
    parts.push(`页面验证 ${verifyCalls} 次`);
  }
  if (browserCalls > 0) {
    distinctToolKinds.push('web');
    parts.push(`浏览器 ${browserCalls} 次`);
  }
  if (webCalls > 0) {
    if (!distinctToolKinds.includes('web')) distinctToolKinds.push('web');
    parts.push(`检索网页 ${webCalls} 次`);
  }
  if (commandCalls > 0) {
    distinctToolKinds.push('command');
    parts.push(`运行 ${commandCalls} 条命令`);
  }
  if (agentCalls > 0) {
    distinctToolKinds.push('agent');
    parts.push(`子任务 ${agentCalls} 项`);
  }
  if (todoCalls > 0) {
    distinctToolKinds.push('other');
    parts.push(`更新计划 ${todoCalls} 次`);
  }
  if (otherCalls > 0) {
    if (!distinctToolKinds.includes('other')) distinctToolKinds.push('other');
    parts.push(`调用工具 ${otherCalls} 次`);
  }
  if (options?.includeThinking && thinkingCount > 0 && parts.length < 3) {
    parts.push(`思考 ${thinkingCount} 次`);
  }

  const totalToolCalls = editCalls + readCalls + searchCalls + commandCalls + verifyCalls + browserCalls + webCalls + agentCalls + todoCalls + otherCalls;
  return { parts, distinctToolKinds, totalToolCalls, thinkingCount };
}

/**
 * Produce a concise, honest summary for a single workstream block.
 * - Single tool category: uses that category's semantic icon + specific headline.
 * - Mixed categories: uses the neutral "summary" layers icon + concise breakdown so
 *   a mixed burst never masquerades as a bash-only or edit-only block.
 */
export function summarizeNarrativeWorkstream(
  phases: readonly NarrativePhase[],
  steps: readonly NarrativeStepItem[],
): NarrativeWorkstreamSummary {
  const toolPhases = phases.filter((phase) => phase.toolCount > 0);
  const running = steps.some((step) => step.status === 'running');

  if (toolPhases.length === 0) {
    return {
      icon: 'thinking',
      title: running ? '正在思考' : '思考过程',
      meta: steps.length > 1 ? `${steps.length} 段` : undefined,
    };
  }

  const { parts, distinctToolKinds, thinkingCount } = summarizeStepBreakdown(steps, { includeThinking: false });
  if (toolPhases.length === 1 && distinctToolKinds.length === 1 && thinkingCount === 0) {
    return {
      icon: toolPhases[0].icon,
      title: toolPhases[0].headline,
    };
  }

  if (parts.length > 0) {
    const visible = parts.length > 3 ? [...parts.slice(0, 3), `共 ${steps.length} 步`] : parts;
    return {
      icon: distinctToolKinds.length === 1 && thinkingCount === 0 ? distinctToolKinds[0] : 'summary',
      title: running ? '正在执行' : '执行过程',
      meta: visible.join(' · '),
    };
  }

  return {
    icon: 'summary',
    title: running ? '正在处理' : '执行过程',
    meta: `${steps.length} 步`,
  };
}

/**
 * Produce the top-level summary for a collapsed whole-turn process journal
 * (spanning tools, thinking, and intermediate narration notes).
 * Always uses the layered "summary" icon so it clearly represents the full process.
 */
export function summarizeNarrativeJournal(
  steps: readonly NarrativeStepItem[],
  noteCount = 0,
): NarrativeWorkstreamSummary {
  const running = steps.some((step) => step.status === 'running');
  const { parts, totalToolCalls, thinkingCount } = summarizeStepBreakdown(steps, { includeThinking: true });

  if (totalToolCalls === 0 && noteCount === 0 && thinkingCount > 0) {
    return {
      icon: 'thinking',
      title: running ? '正在思考' : '思考过程',
      meta: thinkingCount > 1 ? `${thinkingCount} 段` : undefined,
    };
  }

  if (parts.length > 0) {
    const visible = parts.length > 3
      ? [...parts.slice(0, 3), `共 ${steps.length} 步`]
      : parts;
    return {
      icon: 'summary',
      title: running ? '正在执行' : '执行过程',
      meta: visible.join(' · '),
    };
  }

  return {
    icon: 'summary',
    title: running ? '正在处理' : '执行过程',
    meta: steps.length > 0 ? `${steps.length} 步` : undefined,
  };
}

export function buildNarrativePhases(
  entries: ActivityEntry[],
  results: Map<string, ChatMessage>,
  toolImages?: ReadonlyMap<string, ConversationImage[]>,
  cwd?: string,
): NarrativePhase[] {
  const rawPhases = consolidateExecutionPhases(buildExecutionPhases(entries, results, toolImages));

  return rawPhases.map((phase) => {
    const steps = phase.entries.map((entry) => buildStepItem(entry, results, toolImages, cwd));
    let added = 0;
    let removed = 0;
    for (const step of steps) {
      if (step.diff) {
        added += step.diff.added;
        removed += step.diff.removed;
      }
    }

    const icon: StepIconKind = steps.length === 1
      ? steps[0].icon
      : categoryToIcon(phase.category);

    return {
      ...phase,
      icon,
      headline: buildPhaseHeadline(phase, steps),
      diff: added > 0 || removed > 0 ? { added, removed } : undefined,
      imageCount: phase.images.length,
      steps,
    };
  });
}

const TRACE_CLOCK_SKEW_MS = 5_000;
const QUEUE_WAIT_THRESHOLD_MS = 60_000;
const IDLE_GAP_THRESHOLD_MS = 60_000;

function validTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function maxDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

export type TurnTimingOptions = {
  live?: boolean;
  runStartedAt?: number;
};

export type TurnTiming = {
  /** Earliest start timestamp of the turn (used for request inspector range queries). */
  startMs?: number;
  /** Latest completion timestamp of the turn (including assistant generation durationMs). */
  endMs?: number;
  /** Active elapsed duration in ms for a completed turn (excluding long idle pauses across resumes). */
  durationMs?: number;
  /** For a live turn: accumulated active duration from closed prior segments before a pause/resume. */
  priorActiveMs: number;
  /** For a live turn: start timestamp of the currently active segment. */
  liveStartMs?: number;
};

type ActiveInterval = { start: number; end: number; open?: boolean };

/** Compute accurate active start, end, and elapsed duration for a single assistant turn. */
export function computeTurnTiming(
  messages: readonly ChatMessage[],
  toolResults: ReadonlyMap<string, ChatMessage>,
  requestTraces: readonly Pick<RequestTrace, 'createdAt' | 'taskId'>[] = [],
  startedAt?: number,
  options: TurnTimingOptions = {},
): TurnTiming {
  const live = Boolean(options.live);
  const runStartedAt = validTimestamp(options.runStartedAt) ? options.runStartedAt : undefined;
  const userStart = validTimestamp(startedAt) ? startedAt : undefined;

  const messageTaskIds = new Set<string>();
  const msgStarts: number[] = [];
  for (const message of messages) {
    if (message.taskId) messageTaskIds.add(message.taskId);
    if (validTimestamp(message.timestamp)) msgStarts.push(message.timestamp);
  }
  const firstMsgTime = msgStarts.length > 0 ? Math.min(...msgStarts) : undefined;

  // Filter out stale traces from before the user message or from superseded earlier attempts.
  const traceStarts: number[] = [];
  for (const trace of requestTraces) {
    if (!validTimestamp(trace.createdAt)) continue;
    if (userStart !== undefined && trace.createdAt < userStart - TRACE_CLOCK_SKEW_MS) continue;
    if (
      firstMsgTime !== undefined
      && trace.createdAt < firstMsgTime - QUEUE_WAIT_THRESHOLD_MS
      && !(trace.taskId && messageTaskIds.has(trace.taskId))
    ) {
      continue;
    }
    traceStarts.push(trace.createdAt);
  }

  const earliestTrace = traceStarts.length > 0 ? Math.min(...traceStarts) : undefined;
  const latestTrace = traceStarts.length > 0 ? Math.max(...traceStarts) : undefined;
  const earliestExec = minDefined(earliestTrace, firstMsgTime);

  let turnStartMs: number | undefined;
  if (userStart !== undefined) {
    if (earliestExec !== undefined && earliestExec - userStart > QUEUE_WAIT_THRESHOLD_MS) {
      // User message sat in queue or earlier failed attempts were superseded: start from execution.
      turnStartMs = earliestExec;
    } else if (earliestExec === undefined && live && runStartedAt !== undefined && runStartedAt - userStart > QUEUE_WAIT_THRESHOLD_MS) {
      turnStartMs = runStartedAt;
    } else {
      turnStartMs = earliestTrace !== undefined ? Math.min(userStart, earliestTrace) : userStart;
    }
  } else {
    turnStartMs = live ? minDefined(earliestExec, runStartedAt) : earliestExec;
  }

  const intervals: ActiveInterval[] = [];
  let prevClosedEnd: number | undefined;

  for (const message of messages) {
    const mStart = validTimestamp(message.timestamp) ? message.timestamp : undefined;
    const mDur = validDuration(message.durationMs) ? message.durationMs : undefined;
    const resolvedResults: ChatMessage[] = [];
    let hasUnresolvedCall = false;
    for (const block of message.content) {
      if (block.type !== 'toolCall') continue;
      const result = toolResults.get(block.id);
      if (result && validTimestamp(result.timestamp)) {
        resolvedResults.push(result);
      } else if (live) {
        hasUnresolvedCall = true;
      }
    }

    if (mStart !== undefined) {
      if (live && message.streaming) {
        intervals.push({ start: mStart, end: mStart, open: true });
      } else if (hasUnresolvedCall) {
        intervals.push({ start: mStart, end: mDur !== undefined ? mStart + mDur : mStart, open: true });
      } else if (mDur !== undefined) {
        const end = mStart + mDur;
        intervals.push({ start: mStart, end });
        prevClosedEnd = maxDefined(prevClosedEnd, end);
      } else if (resolvedResults.length > 0) {
        const maxResEnd = Math.max(...resolvedResults.map((r) => r.timestamp!));
        const end = Math.max(mStart, maxResEnd);
        intervals.push({ start: mStart, end });
        prevClosedEnd = maxDefined(prevClosedEnd, end);
      } else {
        // Legacy or synthetic message without durationMs: bridge from the previous step
        // unless an explicit trace indicates a separate resumed attempt after an idle gap.
        const hasRestartTrace = prevClosedEnd !== undefined
          && traceStarts.some((t) => t > prevClosedEnd! + IDLE_GAP_THRESHOLD_MS && t <= mStart);
        const bridgeStart = prevClosedEnd !== undefined && mStart > prevClosedEnd && !hasRestartTrace
          ? prevClosedEnd
          : mStart;
        intervals.push({ start: bridgeStart, end: mStart });
        prevClosedEnd = maxDefined(prevClosedEnd, mStart);
      }
    }

    for (const result of resolvedResults) {
      const rEnd = result.timestamp!;
      const rStart = validDuration(result.durationMs)
        ? Math.max(mStart ?? 0, rEnd - result.durationMs)
        : (mStart !== undefined && mDur !== undefined
          ? Math.min(rEnd, mStart + mDur)
          : (mStart ?? rEnd));
      intervals.push({ start: Math.min(rStart, rEnd), end: rEnd });
      prevClosedEnd = maxDefined(prevClosedEnd, rEnd);
    }
  }

  if (intervals.length > 0 && turnStartMs !== undefined) {
    const firstIntStart = Math.min(...intervals.map((item) => item.start));
    if (firstIntStart >= turnStartMs) {
      // Include dispatch latency from turn start to first step; also bridge paged-out
      // early steps of an active run when userStart is outside the loaded window.
      const bridgePagedLiveRun = userStart === undefined && live && runStartedAt !== undefined && turnStartMs === runStartedAt;
      if (firstIntStart - turnStartMs <= IDLE_GAP_THRESHOLD_MS || bridgePagedLiveRun) {
        intervals.push({ start: turnStartMs, end: firstIntStart });
      }
    }
  } else if (intervals.length === 0) {
    if (live && runStartedAt !== undefined && latestTrace !== undefined && runStartedAt - latestTrace > IDLE_GAP_THRESHOLD_MS) {
      // Pending retry after an earlier failed attempt with no messages: start fresh from runStartedAt.
      intervals.push({ start: runStartedAt, end: runStartedAt, open: true });
    } else if (turnStartMs !== undefined) {
      const end = latestTrace !== undefined && latestTrace >= turnStartMs ? latestTrace : turnStartMs;
      intervals.push({ start: turnStartMs, end, open: live });
    }
  }

  for (const traceTime of traceStarts) {
    if (turnStartMs !== undefined && traceTime < turnStartMs) continue;
    if (
      messages.length === 0
      && live
      && runStartedAt !== undefined
      && runStartedAt - traceTime > IDLE_GAP_THRESHOLD_MS
    ) {
      continue;
    }
    intervals.push({ start: traceTime, end: traceTime });
  }

  intervals.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged: ActiveInterval[] = [];
  for (const item of intervals) {
    const last = merged.at(-1);
    if (!last) {
      merged.push({ ...item });
      continue;
    }
    if (last.open || item.start - last.end <= IDLE_GAP_THRESHOLD_MS) {
      last.end = Math.max(last.end, item.end);
      if (item.open) last.open = true;
    } else {
      merged.push({ ...item });
    }
  }

  if (live && runStartedAt !== undefined) {
    const last = merged.at(-1);
    if (!last) {
      merged.push({ start: runStartedAt, end: runStartedAt, open: true });
    } else if (!last.open && runStartedAt - last.end > IDLE_GAP_THRESHOLD_MS) {
      // Resumed turn after an idle gap: keep prior completed segments closed and start a new live segment.
      merged.push({ start: runStartedAt, end: runStartedAt, open: true });
    }
  }

  const startMs = merged[0]?.start ?? turnStartMs;
  const endMs = merged.length > 0 ? merged[merged.length - 1].end : undefined;
  const durationMs = merged.length > 0
    ? merged.reduce((sum, segment) => sum + Math.max(0, segment.end - segment.start), 0)
    : undefined;

  let priorActiveMs = 0;
  let liveStartMs: number | undefined;
  if (live) {
    if (merged.length > 0) {
      for (let i = 0; i < merged.length - 1; i += 1) {
        priorActiveMs += Math.max(0, merged[i].end - merged[i].start);
      }
      liveStartMs = merged[merged.length - 1].start;
    } else {
      liveStartMs = runStartedAt ?? turnStartMs;
    }
  }

  return {
    startMs,
    endMs,
    durationMs,
    priorActiveMs,
    liveStartMs,
  };
}

/** Format turn elapsed duration in natural Chinese (e.g. "用时 18秒", "用时 2分 17秒"). */
export function formatTurnDuration(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 500) return '';
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `用时 ${totalSeconds}秒`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return seconds > 0 ? `用时 ${totalMinutes}分 ${seconds}秒` : `用时 ${totalMinutes}分`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `用时 ${hours}小时 ${minutes}分` : `用时 ${hours}小时`;
}
