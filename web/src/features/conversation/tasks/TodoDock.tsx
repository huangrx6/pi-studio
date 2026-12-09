import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, ListChecks } from 'lucide-react';
import { TaskStatusIcon } from './TaskStatusIcon';
import { taskIsBlocked } from './todo-status';
import type { TodoDetails, TodoTask } from '../../../types/chat-types';

type TodoDockProps = {
  /** 任务计划快照；undefined 表示当前会话还没有 todo 结果。 */
  details?: TodoDetails;
  onOpenAll: () => void;
};

type Group = { key: string; label: string; tasks: TodoTask[] };

/**
 * 单条任务行。
 *
 * 图标优先级：已完成 > 已结束 > 被阻塞 > 进行中 > 待办，保证一行只表达一个主状态。
 * 进行中的任务优先显示 activeForm（例如「正在运行测试」），其余显示 subject。
 */
function TaskRow({ task, blocked, label }: { task: TodoTask; blocked: boolean; label?: string }) {
  const complete = task.status === 'completed';
  const closed = Boolean(task.closedAt);
  const active = task.status === 'in_progress';
  const status = complete ? 'completed' : closed ? 'unfinished' : blocked ? 'blocked' : active ? 'active' : 'pending';
  return <div className={`todo-row ${active ? 'is-active' : ''} ${complete ? 'is-complete' : ''} ${closed ? 'is-closed' : ''} ${blocked ? 'is-blocked' : ''}`}>
    <TaskStatusIcon status={status} label={label} />
    <span className="todo-row-subject" title={task.description || task.subject}>{active ? (task.activeForm || task.subject) : task.subject}</span>
    {blocked && !complete && !closed && <span className="todo-row-note">阻塞</span>}
    {closed && !complete && <span className="todo-row-note">已结束</span>}
  </div>;
}

/**
 * 进展面板的任务预览。
 *
 * 进度分母只统计「未结束」任务（tracked），因此提前结束的任务不会拉低完成率；
 * 任务按当前状态排序，长清单可展开。
 */
export function TodoDock({ details, onOpenAll }: TodoDockProps) {
  const [showMore, setShowMore] = useState(false);
  const model = useMemo(() => {
    const all = Array.isArray(details?.tasks) ? details.tasks : [];
    const visible = all.filter((task) => !task.archivedAt && task.status !== 'deleted');
    const archived = all.filter((task) => Boolean(task.archivedAt) && task.status !== 'deleted');
    const inProgress = visible.filter((task) => task.status === 'in_progress' && !task.closedAt);
    const pending = visible.filter((task) => task.status === 'pending' && !task.closedAt);
    const ready = pending.filter((task) => !taskIsBlocked(task, visible));
    const blocked = pending.filter((task) => taskIsBlocked(task, visible));
    const completed = visible.filter((task) => task.status === 'completed');
    const closed = visible.filter((task) => Boolean(task.closedAt) && task.status !== 'completed');
    const tracked = visible.filter((task) => !task.closedAt);
    return { archived, inProgress, ready, blocked, completed, closed, tracked };
  }, [details]);

  const total = model.tracked.length;
  const done = model.tracked.filter(task => task.status === 'completed').length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const hasLive = model.inProgress.length > 0;
  const allDone = total > 0 && done === total;
  const groups: Group[] = [
    { key: 'progress', label: '进行中', tasks: model.inProgress },
    { key: 'ready', label: '可开始', tasks: model.ready },
    { key: 'blocked', label: '被阻塞', tasks: model.blocked },
    { key: 'completed', label: '已完成', tasks: model.completed },
    { key: 'closed', label: '已结束', tasks: model.closed },
  ].filter((group) => group.tasks.length > 0);

  const rows = groups.flatMap(group => group.tasks.map(task => ({ task, group })));
  const previewLimit = 5;
  const preview = showMore ? rows : rows.slice(0, previewLimit);
  const more = rows.length > previewLimit && <button className="progress-text-action todo-preview-more" type="button"
    aria-expanded={showMore} onClick={() => setShowMore(value => !value)}>
    {showMore ? '收起任务' : `其余 ${rows.length - previewLimit} 项`}{showMore ? <ChevronUp /> : <ChevronDown />}</button>;

  return <>
    <button
      type="button"
      className="progress-nav-row"
      aria-label="查看全部任务"
      onClick={onOpenAll}
    >
      <ListChecks aria-hidden="true" />
      <span className="progress-nav-label">任务</span>
      {total > 0 ? (
        <span
          className={`progress-count-pill${hasLive ? ' is-live' : ''}${allDone ? ' is-done' : ''}`}
          aria-label={`已完成 ${done} 项，共 ${total} 项`}
        >
          {done}/{total}
        </span>
      ) : (
        <span className="progress-nav-empty">暂无</span>
      )}
      <ChevronRight className="progress-row-chevron" aria-hidden="true" />
    </button>
    {total > 0 && (
      <div className={`progress-meter${hasLive ? ' is-live' : ''}${allDone ? ' is-done' : ''}`} aria-hidden="true">
        <span className="progress-meter-fill" style={{ width: `${percent}%` }} />
      </div>
    )}
    {rows.length > 0 ? <div className="progress-task-scroll" tabIndex={showMore ? 0 : undefined}>
      {preview.map(({ task, group }) =>
        <TaskRow key={task.id} task={task} blocked={group.key === 'blocked'} label={group.label} />)}
    </div> : <p className="progress-wide-empty">暂无进行中的任务</p>}
    {more}
    {model.archived.length > 0 && <small className="progress-archive-count">{model.archived.length} 项已归档</small>}
  </>;
}
