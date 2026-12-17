import { readingToolLabel, type ReadingToolActivity } from './board-reading.ts';

type State = 'done' | 'running' | 'failed' | 'idle' | 'stopped';
export type ProgressStep = { key: string; label: string; state: State; count: number; activeForm?: string; callIndex?: number };
export type ProgressTodo = { id?: number; title: string; status: string; activeForm?: string };

function stepState(status: string, live: boolean): State {
  switch (status) {
    case 'done': case 'completed': case 'success': return 'done';
    case 'running': case 'active': case 'in_progress': return live ? 'running' : 'stopped';
    case 'failed': case 'error': return 'failed';
    case 'stopped': case 'interrupted': case 'cancelled': return 'stopped';
    default: return 'idle';
  }
}

/** Keep the plan and the public call history independent. Only group adjacent
 * activities with equal outcomes, never commands or output. */
export function progressSteps(todos: readonly ProgressTodo[] | undefined, tools: readonly ReadingToolActivity[], live: boolean) {
  const taskSteps: ProgressStep[] = (todos || [])
    .filter(todo => typeof todo?.title === 'string' && todo.title.trim() && todo.status !== 'deleted')
    .map((t, i) => ({
      key: 'task:' + (t.id ?? 'slot-' + i), label: t.title.trim(), state: stepState(t.status, live), count: 1,
      activeForm: typeof t.activeForm === 'string' ? t.activeForm.trim() : undefined,
    }));
  const callSteps: ProgressStep[] = [];
  for (const [i, tool] of tools.entries()) {
    const label = readingToolLabel(tool);
    const state = stepState(tool.status, live);
    const last = callSteps.at(-1);
    // During execution every invocation has its own destination. Group only
    // once settled so a repeated call can't inherit a previous checkmark.
    if (!live && last?.label === label && last.state === state) last.count++;
    else callSteps.push({ key: 'call:' + i, label, state, count: 1, callIndex: i });
  }
  return { taskSteps, callSteps };
}

/** Leave room for the next action, then fill any remaining space from the past. */
export function progressStart(steps: readonly ProgressStep[]) {
  const running = steps.findIndex(step => step.state === 'running');
  const failed = steps.findIndex(step => step.state === 'failed');
  const waiting = steps.findIndex(step => step.state === 'idle');
  const focus = running >= 0 ? running : failed >= 0 ? failed : waiting >= 0 ? waiting : steps.length - 1;
  return Math.max(0, Math.min(steps.length - 5, focus - 3));
}
