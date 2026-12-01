import { useEffect, useState } from 'react';
import { ChevronRight, Target } from 'lucide-react';
import type { TodoHistoryPage } from '../../../types/chat-types';
import { SessionViewHeader } from '../../../shell/session/SessionViewHeader';
import { TodoHistoryArt } from '../../../shell/session/SessionEmptyArt';
import { LoadingState } from '../../../shared/ui/LoadingState';
import { SettingsEmptyState } from '../../../shared/settings/SettingsEmptyState';
import { TaskStatusIcon } from './TaskStatusIcon';
import { historyTaskStatus, taskStatusNames } from './todo-status';
import { useTodoHistoryRevision } from './useTodoHistory';
import '../styles/todo-history.css';

// Mounted only when the user opens the history; paging never grows the transcript window.
export function TodoHistory({ sessionId, goalUpdatedAt, onBack }: {
  sessionId: string;
  goalUpdatedAt?: number;
  onBack: () => void;
}) {
  const [cursors, setCursors] = useState<number[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ cursor?: number; page: TodoHistoryPage }>();
  const [error, setError] = useState('');
  const cursor = cursors.at(-1);
  const revision = useTodoHistoryRevision(sessionId);
  const page = loaded?.cursor === cursor ? loaded?.page : undefined;
  useEffect(() => {
    let disposed = false;
    setError('');
    void window.piApi.conversationTodoHistory({ id: sessionId, cursor, limit: 5 }).then(result => {
      if (!disposed) setLoaded({ cursor, page: result });
    }).catch(reason => {
      if (!disposed) setError(String(reason instanceof Error ? reason.message : reason));
    });
    return () => { disposed = true; };
  }, [sessionId, cursor, attempt, revision, goalUpdatedAt]);

  return <section className="todo-history" aria-label="会话任务历史">
    <SessionViewHeader title="历史清单" back={{ label: '返回进展', onClick: onBack }} />
    {error ? <p role="alert">{error} <button type="button" onClick={() => setAttempt(value => value + 1)}>重试</button></p>
      : !page ? <LoadingState variant="section">正在读取清单…</LoadingState>
      : !page.items.length ? <SettingsEmptyState
        variant="stage"
        heading="h3"
        role="status"
        visual={<TodoHistoryArt />}
        title="本次会话还没有任务清单"
        description="后续归档或完成的历史清单会按时间保留在这里，方便随时回溯。"
      />
      : page.items.map(plan => {
        const tasks = plan.tasks.filter(task => task.status !== 'deleted');
        return <details key={plan.planId}><summary>
          <strong title={plan.title}>{plan.title}</strong>{plan.scope === 'goal' && <Target aria-label="目标清单" />}
          <small>{tasks.length} 项</small>
          <ChevronRight className="todo-history-chevron" aria-hidden="true" />
        </summary>
          <ul>{tasks.map(task => {
            const status = historyTaskStatus(plan, task);
            return <li key={task.id} className="todo-history-task" data-status={status}>
              <TaskStatusIcon status={status} label={taskStatusNames[status]} />
              <span>{task.subject}{task.archivedAt && <small>已归档</small>}</span>
            </li>;
          })}</ul>
        </details>;
      })}
    {(cursors.length > 0 || page?.nextCursor) ? <nav aria-label="清单历史翻页">
      <button type="button" disabled={!cursors.length} onClick={() => setCursors(value => value.slice(0, -1))}>上一页</button>
      <button type="button" disabled={!page?.nextCursor} onClick={() => {
        if (page?.nextCursor) setCursors([...cursors, page.nextCursor]);
      }}>下一页</button>
    </nav> : null}
  </section>;
}
