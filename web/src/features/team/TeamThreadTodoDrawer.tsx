import { TabIndicator } from '../../shared/ui/TabIndicator';
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, RefreshCw, Search, SquareCheck, Trash2, X } from 'lucide-react';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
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
  const {
    current,
    history,
    nextCursor,
    loading,
    loadingMore,
    deleting,
    canDeleteHistory,
    error,
    refresh,
    loadMore,
    deleteHistoryPlan,
    clearHistory,
  } = todoState;
  const confirmation = useActionConfirmation();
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

  async function handleClearAllHistory() {
    if (!canDeleteHistory || deleting || history.length === 0) return;
    const accepted = await confirmation.confirm({
      title: '清空本线程历史任务？',
      description: `将清理当前线程中的全部 ${history.length} 份任务记录，不影响对话消息本身。`,
      kind: 'delete',
      tone: 'danger',
      confirmLabel: '清空记录',
    });
    if (!accepted) return;
    await clearHistory();
  }

  return (
    <SideDrawer
      label="任务清单"
      icon={SquareCheck}
      className="t2-todo-drawer"
      onClose={onClose}
    >
      <div className="t2-todo-shell" id="thread-todo-drawer">
        <div className="t2-todo-bar">
          <div className="t2-todo-tabs panel-tabs" role="tablist" aria-label="任务清单视图">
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
            <TabIndicator />
          </div>
          <button
            type="button"
            className="t2-icon-btn"
            aria-label="刷新任务清单"
            title="刷新任务清单"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
          </button>
        </div>

        <div data-panel-content="" className="t2-todo-scroll">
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
                    style={{ transform: `scaleX(${currentSummary.percent / 100})` }}
                  />
                </div>
                <header className="t2-todo-current-head">
                  <div className="t2-todo-current-title">
                    <strong>{current?.title || threadTitle || '当前执行清单'}</strong>
                    <span className="t2-todo-scope-tag">{scopeLabel(current?.scope)}</span>
                  </div>
                  <span className="t2-todo-progress-text">
                    {currentSummary.done}/{currentSummary.total}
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
                <span className="t2-todo-empty-icon" aria-hidden="true">
                  <SquareCheck size={16} />
                </span>
                <span className="t2-todo-empty-label">暂无进行中的任务</span>
                {history.length > 0 && (
                  <button
                    type="button"
                    className="t2-todo-empty-link"
                    onClick={() => selectTab('history')}
                  >
                    查看历史 ({history.length})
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
                      placeholder="搜索任务…"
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
                  <div className="t2-todo-filters-row">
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
                    {canDeleteHistory && (
                      <button
                        type="button"
                        className="t2-todo-clear-btn"
                        disabled={deleting}
                        title="清空全部历史任务"
                        onClick={() => void handleClearAllHistory()}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>清空</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {history.length === 0 ? (
                <div className="t2-todo-empty">
                  <span className="t2-todo-empty-icon" aria-hidden="true">
                    <SquareCheck size={16} />
                  </span>
                  <span className="t2-todo-empty-label">暂无历史任务</span>
                </div>
              ) : filteredHistory.length === 0 ? (
                <div className="t2-todo-empty">
                  <span className="t2-todo-empty-icon" aria-hidden="true">
                    <Search size={16} />
                  </span>
                  <span className="t2-todo-empty-label">没有匹配的任务</span>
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
                            <div className="t2-todo-plan-head-actions">
                              {canDeleteHistory && (
                                <button
                                  type="button"
                                  className="t2-todo-plan-delete"
                                  aria-label="删除此条历史任务"
                                  title="删除此条记录"
                                  disabled={deleting}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    void deleteHistoryPlan(plan.planId);
                                  }}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                </button>
                              )}
                              <ChevronDown size={14} className="t2-todo-plan-chevron" aria-hidden="true" />
                            </div>
                          </div>
                          <div className="t2-todo-plan-meta">
                            <span>{scopeLabel(plan.scope)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{counts.done}/{counts.total}</span>
                            {timestamp && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{formatRelativeTime(timestamp)}</span>
                              </>
                            )}
                            <span className={`t2-todo-lifecycle is-${plan.lifecycle}`}>
                              {lifecycleLabel(plan.lifecycle)}
                            </span>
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
                        className="secondary-button t2-btn t2-btn-sm"
                        disabled={loadingMore}
                        onClick={() => void loadMore()}
                      >
                        {loadingMore ? '正在加载…' : '加载更早记录'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {confirmation.dialog}
      </div>
    </SideDrawer>
  );
}
