import type { ChatMessage, TodoDetails, TodoTask, ToolCallBlock } from '../../../types/chat-types.ts';
import {
  extractThoughtHeadline,
  type NarrativeBlock,
} from '../transcript/narrative-stream-model.ts';
import { taskIsBlocked } from './todo-status.ts';

function isTodoDetails(value: unknown): value is TodoDetails {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && Array.isArray((value as TodoDetails).tasks),
  );
}

function visibleTasks(details: TodoDetails | undefined): TodoTask[] {
  if (!details || !Array.isArray(details.tasks)) return [];
  return details.tasks.filter((task) => task.status !== 'deleted' && !task.archivedAt);
}

function asStatus(value: unknown, fallback: TodoTask['status'] = 'pending'): TodoTask['status'] {
  return value === 'pending' || value === 'in_progress' || value === 'completed' ? value : fallback;
}

function applyOptimisticTodoCall(base: TodoDetails | undefined, call: ToolCallBlock): TodoDetails | undefined {
  const args = call.arguments || {};
  const action = typeof args.action === 'string' ? args.action : '';
  const currentTasks = base?.tasks ? base.tasks.map((task) => ({ ...task })) : [];
  let nextId = Math.max(base?.nextId ?? 1, currentTasks.reduce((max, task) => Math.max(max, task.id), 0) + 1);

  if (action === 'sync' && Array.isArray(args.items) && args.items.length > 0) {
    const visible = currentTasks.filter((task) => task.status !== 'deleted' && !task.archivedAt);
    const used = new Set<number>();
    const synced: TodoTask[] = [];
    for (const raw of args.items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const subject = typeof item.subject === 'string' ? item.subject.trim() : '';
      if (!subject) continue;
      const explicitId = typeof item.id === 'number' && Number.isSafeInteger(item.id) ? item.id : undefined;
      let matched = explicitId ? visible.find((task) => task.id === explicitId && !used.has(task.id)) : undefined;
      if (!matched) matched = visible.find((task) => !used.has(task.id) && task.subject === subject);
      if (matched) used.add(matched.id);
      const id = matched ? matched.id : nextId++;
      synced.push({
        ...(matched || {}),
        id,
        subject,
        status: asStatus(item.status, matched?.status ?? 'pending'),
        activeForm: typeof item.activeForm === 'string' && item.activeForm.trim()
          ? item.activeForm.trim()
          : matched?.activeForm,
        description: typeof item.description === 'string' && item.description.trim()
          ? item.description.trim()
          : matched?.description,
      });
    }
    if (synced.length === 0) return base;
    return {
      ...(base || { schemaVersion: 2 }),
      nextId,
      tasks: synced,
    };
  }

  if (action === 'createMany' && Array.isArray(args.items) && args.items.length > 0) {
    const created: TodoTask[] = [];
    for (const raw of args.items) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const subject = typeof item.subject === 'string' ? item.subject.trim() : '';
      if (!subject) continue;
      created.push({
        id: nextId++,
        subject,
        status: asStatus(item.status, 'pending'),
        activeForm: typeof item.activeForm === 'string' && item.activeForm.trim() ? item.activeForm.trim() : undefined,
        description: typeof item.description === 'string' && item.description.trim() ? item.description.trim() : undefined,
      });
    }
    if (created.length === 0) return base;
    return {
      ...(base || { schemaVersion: 2 }),
      nextId,
      tasks: [...currentTasks, ...created],
    };
  }

  if (action === 'create' && typeof args.subject === 'string' && args.subject.trim()) {
    return {
      ...(base || { schemaVersion: 2 }),
      nextId: nextId + 1,
      tasks: [
        ...currentTasks,
        {
          id: nextId,
          subject: args.subject.trim(),
          status: asStatus(args.status, 'pending'),
          activeForm: typeof args.activeForm === 'string' && args.activeForm.trim() ? args.activeForm.trim() : undefined,
        },
      ],
    };
  }

  if ((action === 'start' || action === 'complete' || action === 'finish' || action === 'update') && typeof args.id === 'number') {
    const target = currentTasks.find((task) => task.id === args.id && task.status !== 'deleted');
    if (!target) return base;
    if (action === 'start') target.status = 'in_progress';
    else if (action === 'complete' || action === 'finish') {
      target.status = 'completed';
      if (typeof args.nextId === 'number') {
        const nextTask = currentTasks.find((task) => task.id === args.nextId && task.status !== 'deleted');
        if (nextTask && nextTask.status !== 'completed') nextTask.status = 'in_progress';
      }
    } else if (action === 'update') {
      if (typeof args.status === 'string') target.status = asStatus(args.status, target.status);
      if (typeof args.subject === 'string' && args.subject.trim()) target.subject = args.subject.trim();
      if (typeof args.activeForm === 'string' && args.activeForm.trim()) target.activeForm = args.activeForm.trim();
    }
    return {
      ...(base || { schemaVersion: 2 }),
      nextId,
      tasks: currentTasks,
    };
  }

  if (action === 'clear') {
    return { ...(base || { schemaVersion: 2 }), nextId, tasks: [] };
  }

  return base;
}

/**
 * Extract the real-time task checklist snapshot for a single assistant turn.
 * Uses committed toolResult snapshots and overlays any in-flight todo calls
 * while live so UI transitions feel instantaneous (0ms perceived latency).
 */
export function extractTurnTodo(
  messages: readonly ChatMessage[],
  toolResults: ReadonlyMap<string, ChatMessage>,
  live: boolean,
  fallback?: TodoDetails,
): TodoDetails | undefined {
  let latest: TodoDetails | undefined;
  let sawTodo = false;

  for (const message of messages) {
    for (const block of message.content) {
      if (block.type !== 'toolCall' || block.name !== 'todo') continue;
      sawTodo = true;
      const result = toolResults.get(block.id);
      if (result) {
        if (!result.isError && isTodoDetails(result.details)) {
          latest = result.details;
        }
      } else if (live) {
        latest = applyOptimisticTodoCall(latest ?? fallback, block);
      }
    }
  }

  if (!sawTodo && live && visibleTasks(fallback).length > 0) {
    return fallback;
  }
  return visibleTasks(latest).length > 0 ? latest : undefined;
}

export type TurnTodoSummary = {
  tasks: TodoTask[];
  activeTask?: TodoTask;
  total: number;
  done: number;
  percent: number;
  allDone: boolean;
  blockedIds: Set<number>;
};

export function summarizeTurnTodo(details: TodoDetails): TurnTodoSummary {
  const visible = visibleTasks(details);
  const tracked = visible.filter((task) => !task.closedAt);
  const done = tracked.filter((task) => task.status === 'completed').length;
  const total = tracked.length;
  const activeTask = visible.find((task) => task.status === 'in_progress' && !task.closedAt);
  const blockedIds = new Set<number>();
  for (const task of visible) {
    if (task.status === 'pending' && !task.closedAt && taskIsBlocked(task, visible)) {
      blockedIds.add(task.id);
    }
  }
  return {
    tasks: visible,
    activeTask,
    total,
    done,
    percent: total > 0 ? Math.round((done / total) * 100) : 0,
    allDone: total > 0 && done === total,
    blockedIds,
  };
}

function compactSnippet(value: unknown, limit = 38): string {
  if (typeof value !== 'string') return '';
  const clean = value.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function basename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function liveToolPhrase(call: ToolCallBlock): string {
  const args = call.arguments || {};
  const file = typeof (args.path ?? args.file_path) === 'string'
    ? basename(String(args.path ?? args.file_path))
    : '';
  if (call.name === 'read') return file ? `正在读取 ${file}` : '正在读取文件';
  if (call.name === 'edit') return file ? `正在编辑 ${file}` : '正在编辑代码';
  if (call.name === 'write') return file ? `正在写入 ${file}` : '正在创建文件';
  if (call.name === 'grep' || call.name === 'find' || call.name === 'ls') {
    const query = compactSnippet(args.pattern || args.query || args.glob, 28);
    if (query) return `正在检索 ${query}`;
    return file ? `正在查看 ${file}` : '正在检索工作区';
  }
  if (call.name === 'bash' || call.name === 'powershell') {
    const cmd = compactSnippet(args.command, 42);
    return cmd ? `正在执行 ${cmd}` : '正在执行命令';
  }
  if (call.name === 'subagent') {
    const label = compactSnippet(args.name || args.role || args.task, 30);
    return label ? `正在运行子任务 · ${label}` : '正在协调子智能体';
  }
  if (call.name.startsWith('browser_')) {
    return '正在操作页面';
  }
  const baseName = call.name.split('__').at(-1) || call.name;
  return `正在调用 ${baseName}`;
}

/**
 * Derive a lively, real-time status phrase for the active assistant turn,
 * prioritizing retry notice > running tool > active todo step > live thinking > text streaming.
 */
export function resolveLiveActivityLabel(input: {
  retry?: { attempt: number; maxAttempts: number };
  blocks: readonly NarrativeBlock[];
  toolResults: ReadonlyMap<string, ChatMessage>;
  todo?: TodoDetails;
}): string {
  if (input.retry) {
    return `正在重试请求（${input.retry.attempt}/${input.retry.maxAttempts}）`;
  }

  for (let i = input.blocks.length - 1; i >= 0; i--) {
    const block = input.blocks[i];
    if (block.kind !== 'work') continue;
    for (let j = block.entries.length - 1; j >= 0; j--) {
      const entry = block.entries[j];
      if (entry.kind === 'tool' && entry.call.name !== 'todo' && entry.live && !input.toolResults.has(entry.call.id)) {
        return liveToolPhrase(entry.call);
      }
    }
  }

  if (input.todo) {
    const active = visibleTasks(input.todo).find((task) => task.status === 'in_progress' && !task.closedAt);
    if (active) {
      return active.activeForm || active.subject;
    }
  }

  const tail = input.blocks.at(-1);
  if (tail?.kind === 'work') {
    const tailEntry = tail.entries.at(-1);
    if (tailEntry?.kind === 'thinking' && tailEntry.live) {
      if (!tailEntry.block.redacted) {
        const headline = extractThoughtHeadline(tailEntry.block.thinking);
        if (headline) return headline;
      }
      return '正在思考下一步';
    }
  }
  if (tail?.kind === 'text') {
    return '正在生成回复';
  }

  return '正在处理';
}
