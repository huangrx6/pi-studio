import { memo, useId, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { TodoDetails } from '../../../types/chat-types';
import { TaskStatusIcon } from './TaskStatusIcon';
import { summarizeTurnTodo } from './turn-todo';
import '../styles/turn-task-checklist.css';

type TurnTaskChecklistProps = {
  details: TodoDetails;
  live: boolean;
};

function TurnTaskChecklistComponent({ details, live }: TurnTaskChecklistProps) {
  const listId = useId();
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const summary = useMemo(() => summarizeTurnTodo(details), [details]);

  if (summary.tasks.length === 0) return null;

  // Live turns stay expanded so every step transition is visible in real time;
  // settled and stopped turns tuck into a compact pill that expands on click.
  const expanded = userExpanded ?? live;
  const headerLabel = live
    ? (summary.activeTask ? (summary.activeTask.activeForm || summary.activeTask.subject) : '执行计划')
    : (summary.allDone
      ? `已完成全部 ${summary.total} 项任务`
      : (summary.done > 0 ? '任务未全部完成' : '任务未完成'));
  const headerStatus = summary.allDone
    ? 'completed'
    : live
      ? (summary.activeTask ? 'active' : 'pending')
      : 'unfinished';

  return (
    <section
      className={`turn-todo-card${live ? ' is-live' : ''}${summary.allDone ? ' is-all-done' : ''}${expanded ? ' is-open' : ''}`}
      aria-label="当前执行清单"
    >
      {expanded && summary.total > 0 && (
        <div className="turn-todo-rail" aria-hidden="true">
          <span className="turn-todo-rail-fill" style={{ transform: `scaleX(${summary.percent / 100})` }} />
        </div>
      )}

      {!live && (
        <button
          type="button"
          className="turn-todo-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setUserExpanded(!expanded)}
        >
          <TaskStatusIcon status={headerStatus} />
          <span className="turn-todo-toggle-title">{headerLabel}</span>
          {summary.total > 0 && (
            <span className="turn-todo-count" aria-label={`已完成 ${summary.done} 项，共 ${summary.total} 项`}>
              {summary.done}/{summary.total}
            </span>
          )}
          <ChevronDown className="turn-todo-chevron" aria-hidden="true" />
        </button>
      )}

      {expanded && (
        <ul id={listId} className="turn-todo-list">
          {summary.tasks.map((task) => {
            const complete = task.status === 'completed';
            const closed = Boolean(task.closedAt);
            const interrupted = !live && task.status === 'in_progress' && !closed;
            const active = live && task.status === 'in_progress' && !closed;
            const blocked = summary.blockedIds.has(task.id);
            const status = complete
              ? 'completed'
              : (closed || interrupted)
                ? 'unfinished'
                : blocked
                  ? 'blocked'
                  : active
                    ? 'active'
                    : 'pending';
            const text = active ? (task.activeForm || task.subject) : task.subject;
            return (
              <li
                key={task.id}
                className={`turn-todo-item is-${status}`}
                title={task.description || task.subject}
              >
                <TaskStatusIcon status={status} />
                <span className="turn-todo-text">{text}</span>
                {blocked && !complete && !closed && !interrupted && <span className="turn-todo-badge">阻塞</span>}
                {interrupted && <span className="turn-todo-badge">已中断</span>}
                {closed && !complete && <span className="turn-todo-badge">已结束</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function sameTodoDetails(a: TodoDetails, b: TodoDetails): boolean {
  if (a === b) return true;
  if (a.planId !== b.planId || a.tasks.length !== b.tasks.length) return false;
  for (let i = 0; i < a.tasks.length; i += 1) {
    const x = a.tasks[i];
    const y = b.tasks[i];
    if (
      x.id !== y.id
      || x.status !== y.status
      || x.subject !== y.subject
      || x.activeForm !== y.activeForm
      || x.description !== y.description
      || x.closedAt !== y.closedAt
      || (x.blockedBy?.length || 0) !== (y.blockedBy?.length || 0)
    ) return false;
    if (x.blockedBy && y.blockedBy) {
      for (let j = 0; j < x.blockedBy.length; j += 1) {
        if (x.blockedBy[j] !== y.blockedBy[j]) return false;
      }
    }
  }
  return true;
}

export const TurnTaskChecklist = memo(
  TurnTaskChecklistComponent,
  (prev, next) => prev.live === next.live && sameTodoDetails(prev.details, next.details),
);
