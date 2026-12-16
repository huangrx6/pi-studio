import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ListTodo, RefreshCw, Search, X } from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import type { TodoDetails, TodoHistoryPlan } from '../../types/chat-types';
import { TaskStatusIcon } from '../conversation/tasks/TaskStatusIcon';
import {
  historyTaskStatus,
  matchesStatus,
  matchesTaskFilter,
  matchesTaskQuery,
  taskStatusNames,
  type TaskFilter,
} from '../conversation/tasks/todo-status';
import { summarizeTurnTodo } from '../conversation/tasks/turn-todo';
import { formatRelativeTime } from './team-display';
import type { ThreadTodoState } from './useThreadTodo';
import './styles/thread-todo-drawer.css';

type DrawerTab = 'current' | 'history';

const FILTER_OPTIONS: Array<{ value: TaskFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'incomplete', label: '未完成' },
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
];

function scopeLabel(scope?: TodoDetails['scope']): string {
  if (scope === 'goal') return '长期目标';
  if (scope === 'legacy') return '早期记录';
  return '本轮执行';
}

function lifecycleLabel(lifecycle: TodoHistoryPlan['lifecycle']): string {
  if (lifecycle === 'open') return '进行中';
  if (lifecycle === 'ended') return '已结束';
  return '历史';
}

function planCounts(plan: TodoHistoryPlan) {
  const visible = plan.tasks.filter((task) => task.status !== 'deleted' && !task.archivedAt);
  const done = visible.filter((task) => task.status === 'completed').length;
  const closed = visible.filter((task) => task.status !== 'completed' && Boolean(task.closedAt)).length;
  const total = Math.max(visible.length - closed, done);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return { visible, done, total, percent };
}

export function TeamThreadTodoDrawer({
  threadTitle,
  todoState,
  onClose,
}: {
  threadTitle: string;
  todoState: ThreadTodoState;
  onClose: () => void;
}) {
  const { current, history, nextCursor, loading, loadingMore, error, refresh, loadMore } = todoState;
  const currentSummary = useMemo(() => (current ? summarizeTurnTodo(current) : null), [current]);
  const hasCurrent = Boolean(currentSummary && currentSummary.tasks.length > 0);
  const [tab, setTab] = useState<DrawerTab>(() => (hasCurrent ? 'current' : history.length > 0 ? 'history' : 'current'));
  const [userPickedTab, setUserPickedTab] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TaskFilter>('all');

  useEffect(() => {
    if (userPickedTab) return;
    if (hasCurrent) setTab('current');
    else if (history.length > 0) setTab('history');
  }, [hasCurrent, history.length, userPickedTab]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredHistory = useMemo(
    () => history.filter((plan) => matchesTaskFilter(plan, filter, normalizedQuery)),
    [history, filter, normalizedQuery],
  );

  function selectTab(next: DrawerTab) {
    setUserPickedTab(true);
    setTab(next);
  }

  return (
    <SideDrawer
      label="任务清单"
      icon={ListTodo}
      expandWidth="reading"
      className="t2-todo-drawer"
      onClose={onClose}
    >
      <div className="t2-todo-shell" id="thread-todo-drawer">
        <div className="t2-todo-bar">
          <div className="t2-todo-tabs" role="tablist" aria-label="任务清单视图">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'current'}
              onClick={() => selectTab('current')}
            >
              <span>当前清单</span>
              {currentSummary && currentSummary.total > 0 && (
                <span className="t2-todo-tab-count">
                  {currentSummary.done}/{currentSummary.total}
                </span>
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'history'}
              onClick={() => selectTab('history')}
            >
              <span>历史任务</span>
              {history.length > 0 && (
                <span className="t2-todo-tab-count">{history.length}</span>
              )}
            </button>
          </div>
          <button
            type="button"
            className="t2-icon-btn"
            aria-label="刷新任务清单"
            title="刷新任务清单"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={13} className={loading ? 't2-spin' : undefined} />
          </button>
        </div>

        <div className="t2-todo-scroll">
          {error && (
            <div className="t2-todo-notice" role="alert">
              <span>{error}</span>
            </div>
          )}

          {tab === 'current' ? (
            hasCurrent && currentSummary ? (
              <section className="t2-todo-current-card" aria-label="当前执行清单">
                <div className="t2-todo-rail" aria-hidden="true">
                  <span
                    className={`t2-todo-rail-fill${currentSummary.allDone ? ' is-done' : ''}`}
                    style={{ width: `${currentSummary.percent}%` }}
                  />
                </div>
                <header className="t2-todo-current-head">
                  <div className="t2-todo-current-title">
                    <strong>{current?.title || threadTitle || '当前执行清单'}</strong>
                    <span className="t2-todo-scope-tag">{scopeLabel(current?.scope)}</span>
                  </div>
                  <span className="t2-todo-progress-text">
                    已完成 {currentSummary.done}/{currentSummary.total}
                  </span>
                </header>
                <ul className="t2-todo-items">
                  {currentSummary.tasks.map((task) => {
                    const complete = task.status === 'completed';
                    const closed = Boolean(task.closedAt);
                    const active = task.status === 'in_progress' && !closed;
                    const blocked = currentSummary.blockedIds.has(task.id);
                    const status = complete
                      ? 'completed'
                      : closed
                        ? 'unfinished'
                        : blocked
                          ? 'blocked'
                          : active
                            ? 'active'
                            : 'pending';
                    const headline = active ? (task.activeForm || task.subject) : task.subject;
                    return (
                      <li key={task.id} className={`t2-todo-row is-${status}`}>
                        <TaskStatusIcon status={status} label={taskStatusNames[status]} />
                        <div className="t2-todo-row-copy">
                          <div className="t2-todo-row-top">
                            <span className="t2-todo-row-id">#{task.id}</span>
                            <span className="t2-todo-row-text">{headline}</span>
                            {blocked && !complete && !closed && (
                              <span className="t2-todo-status-chip">
                                依赖 {(task.blockedBy || []).map((id) => `#${id}`).join('、')}
                              </span>
                            )}
                            {closed && !complete && (
                              <span className="t2-todo-status-chip">已结束</span>
                            )}
                          </div>
                          {active && task.activeForm && task.activeForm !== task.subject && (
                            <p className="t2-todo-row-sub">{task.subject}</p>
                          )}
                          {task.description && (
                            <p className="t2-todo-row-sub">{task.description}</p>
                          )}
                          {task.closedReason && (
                            <p className="t2-todo-row-sub">原因：{task.closedReason}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : (
              <div className="t2-todo-empty">
                <ListTodo size={20} aria-hidden="true" />
                <strong>当前没有进行中的任务清单</strong>
                <p>当智能体拆分多步骤计划并调用 todo 工具时，实时执行清单会显示在这里。</p>
                {history.length > 0 && (
                  <button
                    type="button"
                    className="t2-btn t2-btn-sm"
                    onClick={() => selectTab('history')}
                  >
                    查看 {history.length} 份历史任务记录
                  </button>
                )}
              </div>
            )
          ) : (
            <div className="t2-todo-history">
              {history.length > 0 && (
                <div className="t2-todo-history-controls">
                  <label className="t2-todo-search">
                    <Search size={13} aria-hidden="true" />
                    <input
                      type="text"
                      value={query}
                      placeholder="搜索任务或清单标题…"
                      aria-label="搜索任务或清单标题"
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    {query && (
                      <button
                        type="button"
                        className="t2-icon-btn"
                        aria-label="清空搜索"
                        onClick={() => setQuery('')}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </label>
                  <div className="t2-todo-filters" role="group" aria-label="按任务状态筛选">
                    {FILTER_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`t2-todo-filter-chip${filter === opt.value ? ' is-active' : ''}`}
                        aria-pressed={filter === opt.value}
                        onClick={() => setFilter(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {history.length === 0 ? (
                <div className="t2-todo-empty">
                  <ListTodo size={20} aria-hidden="true" />
                  <strong>本线程暂无历史任务记录</strong>
                  <p>每次任务拆解与进度更新都会自动归档到这里，方便回溯每轮执行情况。</p>
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="t2-todo-empty">
                  <strong>没有匹配的任务</strong>
                  <p>试试清空关键词或切换筛选状态。</p>
                </div>
              ) : (
                <div className="t2-todo-plan-list">
                  {filteredHistory.map((plan, index) => {
                    const counts = planCounts(plan);
                    const matchingTasks = counts.visible.filter((task) => (
                      matchesTaskQuery(plan, task, normalizedQuery)
                      && (filter === 'all' || matchesStatus(historyTaskStatus(plan, task), filter))
                    ));
                    const timestamp = plan.updatedAt || plan.createdAt;
                    return (
                      <details
                        key={`${plan.planId}:${plan.turnId || plan.goalId || index}`}
                        className="t2-todo-plan-card"
                        open={index === 0 || plan.lifecycle === 'open' || Boolean(normalizedQuery)}
                      >
                        <summary className="t2-todo-plan-summary">
                          <div className="t2-todo-plan-head">
                            <span className="t2-todo-plan-title" title={plan.title}>
                              {plan.title || `任务清单 #${plan.planId}`}
                            </span>
                            <span className={`t2-todo-lifecycle is-${plan.lifecycle}`}>
                              {lifecycleLabel(plan.lifecycle)}
                            </span>
                          </div>
                          <div className="t2-todo-plan-meta">
                            <span>{scopeLabel(plan.scope)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{counts.done}/{counts.total} 已完成</span>
                            {timestamp && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{formatRelativeTime(timestamp)}</span>
                              </>
                            )}
                            <ChevronDown size={13} className="t2-todo-plan-chevron" aria-hidden="true" />
                          </div>
                        </summary>
                        <ul className="t2-todo-items t2-todo-plan-items">
                          {matchingTasks.map((task) => {
                            const status = historyTaskStatus(plan, task);
                            return (
                              <li key={task.id} className={`t2-todo-row is-${status}`}>
                                <TaskStatusIcon status={status} label={taskStatusNames[status]} />
                                <div className="t2-todo-row-copy">
                                  <div className="t2-todo-row-top">
                                    <span className="t2-todo-row-id">#{task.id}</span>
                                    <span className="t2-todo-row-text">{task.subject}</span>
                                    {status !== 'completed' && status !== 'pending' && (
                                      <span className="t2-todo-status-chip">{taskStatusNames[status]}</span>
                                    )}
                                  </div>
                                  {task.closedReason && (
                                    <p className="t2-todo-row-sub">原因：{task.closedReason}</p>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    );
                  })}

                  {nextCursor !== null && (
                    <div className="t2-todo-more">
                      <button
                        type="button"
                        className="t2-btn t2-btn-sm"
                        disabled={loadingMore}
                        onClick={() => void loadMore()}
                      >
                        {loadingMore ? '正在加载…' : '加载更早的任务记录'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </SideDrawer>
  );
}
