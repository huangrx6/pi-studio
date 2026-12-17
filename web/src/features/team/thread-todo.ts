import type { TodoDetails, TodoHistoryPlan, TodoTask } from '../../types/chat-types.ts';
import type { TeamThreadEvent } from '../../types/team.ts';
import { summarizeTurnTodo } from '../conversation/tasks/turn-todo.ts';

function normalizeStatus(value: unknown): TodoTask['status'] {
  if (value === 'done' || value === 'completed') return 'completed';
  if (value === 'in_progress' || value === 'active' || value === 'running') return 'in_progress';
  if (value === 'deleted') return 'deleted';
  return 'pending';
}

/** Convert an agent_turn payload's `todos` snapshot into `TodoDetails` for shared checklist UI. */
export function todoDetailsFromPayload(rawTodos: unknown): TodoDetails | undefined {
  if (!Array.isArray(rawTodos) || rawTodos.length === 0) return undefined;
  const tasks: TodoTask[] = [];
  let maxId = 0;
  for (let idx = 0; idx < rawTodos.length; idx += 1) {
    const raw = rawTodos[idx];
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const subject = String(item.subject || item.title || item.content || item.text || '').trim();
    if (!subject) continue;
    const parsedId = Number(item.id);
    const id = Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : idx + 1;
    if (id > maxId) maxId = id;
    const status = normalizeStatus(item.status);
    const task: TodoTask = { id, subject, status };
    if (typeof item.activeForm === 'string' && item.activeForm.trim()) {
      task.activeForm = item.activeForm.trim();
    }
    if (typeof item.description === 'string' && item.description.trim()) {
      task.description = item.description.trim();
    }
    if (typeof item.closedAt === 'number' && Number.isFinite(item.closedAt) && item.closedAt > 0) {
      task.closedAt = item.closedAt;
    }
    if (typeof item.closedReason === 'string' && item.closedReason.trim()) {
      task.closedReason = item.closedReason.trim();
    }
    if (Array.isArray(item.blockedBy)) {
      const ids = item.blockedBy.map((v) => Number(v)).filter((v) => Number.isSafeInteger(v) && v > 0);
      if (ids.length > 0) task.blockedBy = ids;
    }
    tasks.push(task);
  }
  if (tasks.length === 0) return undefined;
  return {
    schemaVersion: 2,
    tasks,
    nextId: maxId + 1,
  };
}

/** Build fallback todo history plans from thread events when durable todo history is unavailable. */
export function synthesizeHistoryFromEvents(events: TeamThreadEvent[]): TodoHistoryPlan[] {
  const plans: TodoHistoryPlan[] = [];
  const promptById = new Map<string, string>();
  for (const ev of events) {
    if (ev.kind === 'user_message' && ev.content.trim()) {
      promptById.set(ev.id, ev.content.replace(/\s+/g, ' ').trim());
    }
  }
  let planIndex = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (ev.kind !== 'agent_turn') continue;
    const details = todoDetailsFromPayload(ev.payload?.todos);
    if (!details) continue;
    planIndex += 1;
    const userEventId = typeof ev.payload?.userEventId === 'string' ? ev.payload.userEventId : '';
    const prompt = userEventId ? (promptById.get(userEventId) || '') : '';
    const title = prompt ? prompt.slice(0, 48) : `执行轮次 #${planIndex}`;
    const streaming = Boolean(ev.payload?.streaming);
    plans.push({
      ...details,
      planId: planIndex,
      scope: 'turn',
      title,
      createdAt: ev.createdAt,
      updatedAt: ev.createdAt,
      lifecycle: streaming ? 'open' : 'ended',
    });
  }
  return plans;
}

function visibleSubjectSignature(tasks: readonly TodoTask[] | undefined): string {
  if (!Array.isArray(tasks) || tasks.length === 0) return '';
  const subjects = tasks
    .filter((task) => task.status !== 'deleted' && !task.archivedAt)
    .map((task) => task.subject.trim().toLowerCase())
    .filter(Boolean);
  return subjects.length > 0 ? subjects.join('\n') : '';
}

/**
 * Hide older ended 0/N plans whose task list is identical to a newer plan (or active plan),
 * e.g. when a stopped/aborted turn was retried with the exact same checklist.
 */
export function dedupeSupersededHistoryPlans(
  plans: readonly TodoHistoryPlan[],
  current?: TodoDetails | null,
): TodoHistoryPlan[] {
  const seenSignatures = new Set<string>();
  const currentSig = visibleSubjectSignature(current?.tasks);
  if (currentSig) seenSignatures.add(currentSig);

  const result: TodoHistoryPlan[] = [];
  for (const plan of plans) {
    const sig = visibleSubjectSignature(plan.tasks);
    const hasCompleted = plan.tasks.some((task) => task.status === 'completed');
    const isSupersededAborted = Boolean(sig) && plan.lifecycle !== 'open' && !hasCompleted && seenSignatures.has(sig);
    if (isSupersededAborted) continue;
    if (sig) seenSignatures.add(sig);
    result.push(plan);
  }
  return result;
}

export type ThreadTodoBadgeSummary = {
  total: number;
  done: number;
  hasInProgress: boolean;
  historyCount: number;
  badgeText: string;
  title: string;
};

export function summarizeThreadTodoBadge(
  current: TodoDetails | null | undefined,
  history: TodoHistoryPlan[],
): ThreadTodoBadgeSummary {
  const summary = current ? summarizeTurnTodo(current) : null;
  const total = summary?.total ?? 0;
  const done = summary?.done ?? 0;
  const hasInProgress = Boolean(summary?.activeTask);
  const historyCount = history.length;

  let badgeText = '';
  if (total > 0) {
    const remaining = Math.max(0, total - done);
    badgeText = String(remaining > 0 ? remaining : total);
  } else if (historyCount > 0) {
    badgeText = String(historyCount);
  }

  let title = '任务清单与历史记录';
  if (total > 0 && historyCount > 0) {
    title = `任务清单（当前 ${done}/${total} · 共 ${historyCount} 份记录）`;
  } else if (total > 0) {
    title = `任务清单（当前 ${done}/${total}）`;
  } else if (historyCount > 0) {
    title = `任务清单（${historyCount} 份历史记录）`;
  }

  return { total, done, hasInProgress, historyCount, badgeText, title };
}
