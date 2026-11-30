import {
  Activity,
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Paperclip,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Markdown } from '../../shared/markdown/Markdown';
import { PlanRunsEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
import type { PlanCursor, PlanHistory, PlanRun, PlanRunDetails } from '../../types/plans';
import { runStatus, stamp, timeLabel } from './plan-display';
import {
  ACTION_STATUS_LABELS,
  RUN_STATUS_FILTERS,
  type PlanRunStatusFilter,
  actionCategoryLabel,
  countRunStatuses,
  filterPlanRuns,
  formatArtifactSize,
  formatRunDuration,
  summarizeActionCounts,
} from './plan-runs-model';

export function PlanRuns({ revision, filter, workspaceName, onStop, onOpen, onCreatePlan, onBackToPlans }: {
  revision: number; filter: string; workspaceName: (cwd: string) => string;
  onStop: (id: string) => void; onOpen: (run: PlanRun) => void;
  onCreatePlan?: () => void; onBackToPlans?: () => void;
}) {
  const [pages, setPages] = useState<PlanCursor[]>([]);
  const [data, setData] = useState<PlanHistory | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [statusFilter, setStatusFilter] = useState<PlanRunStatusFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [details, setDetails] = useState<PlanRunDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState('');
  const [actionFeedback, setActionFeedback] = useState('');
  const [copied, setCopied] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const cursor = pages.at(-1);

  useEffect(() => {
    let live = true;
    void window.piApi.planHistory(cursor, filter || undefined).then((result) => {
      if (live) {
        setData(result);
        setError('');
      }
    }).catch((cause) => {
      if (live) setError(errorText(cause));
    });
    return () => { live = false; };
  }, [revision, cursor, retry, filter]);

  const items = data?.items ?? [];
  const counts = useMemo(() => countRunStatuses(items), [items]);
  const filteredItems = useMemo(
    () => filterPlanRuns(items, { statusFilter, query, workspaceName }),
    [items, statusFilter, query, workspaceName],
  );

  const selectedRun = useMemo(() => {
    if (!filteredItems.length) return null;
    return filteredItems.find((item) => item.id === selectedId) || filteredItems[0];
  }, [filteredItems, selectedId]);

  useEffect(() => {
    if (selectedRun && selectedRun.id !== selectedId) {
      setSelectedId(selectedRun.id);
    }
  }, [selectedRun, selectedId]);

  const hasLiveRun = useMemo(
    () => items.some((run) => run.status === 'running' || run.status === 'queued'),
    [items],
  );

  useEffect(() => {
    if (!hasLiveRun) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasLiveRun]);

  useEffect(() => {
    if (!selectedRun) {
      setDetails(null);
      setDetailsError('');
      return;
    }
    let live = true;
    setDetailsLoading(true);
    setDetailsError('');
    setActionFeedback('');
    const fetcher = typeof window.piApi.planRunDetails === 'function'
      ? window.piApi.planRunDetails(selectedRun.id)
      : Promise.resolve<PlanRunDetails>({ run: selectedRun, report: selectedRun.detail || '', meta: null, actions: [] });
    void fetcher.then((result) => {
      if (live) {
        setDetails(result);
        setDetailsLoading(false);
      }
    }).catch((cause) => {
      if (live) {
        setDetails({ run: selectedRun, report: selectedRun.detail || '', meta: null, actions: [] });
        setDetailsError(errorText(cause));
        setDetailsLoading(false);
      }
    });
    return () => { live = false; };
  }, [selectedRun?.id, revision]);

  async function openArtifact(runId: string, targetPath?: string) {
    setActionFeedback('');
    try {
      await window.piApi.planOpenArtifact(runId, targetPath);
    } catch (cause) {
      setActionFeedback(errorText(cause));
    }
  }

  async function copyReport(text: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (cause) {
      setActionFeedback(errorText(cause));
    }
  }

  if (error) {
    return (
      <div className="plans-notice" role="alert">
        {error}
        <button onClick={() => setRetry((n) => n + 1)}>重试</button>
      </div>
    );
  }
  if (!data) return <LoadingState>正在读取运行记录…</LoadingState>;
  if (!items.length) {
    return (
      <section className="plan-runs-empty-stage" role="status" aria-label="暂无运行记录">
        <div className="plan-runs-empty-body">
          <div className="plan-runs-empty-copy">
            <h2>暂无运行记录</h2>
            <p>计划到点自动执行或点击「立即运行」后，每次执行都会按次归档完整结果与审计明细。</p>
            <ul className="plan-runs-empty-pillars" aria-label="归档内容">
              <li><FileText size={13} aria-hidden="true" />Markdown 报告</li>
              <li><Paperclip size={13} aria-hidden="true" />独立产出目录</li>
              <li><ShieldCheck size={13} aria-hidden="true" />外部动作审计</li>
            </ul>
            {(onCreatePlan || onBackToPlans) && (
              <div className="empty-state-actions">
                {onCreatePlan && (
                  <button type="button" className="settings-add-button" onClick={onCreatePlan}>
                    <Plus aria-hidden="true" />新建计划
                  </button>
                )}
                {onBackToPlans && (
                  <button type="button" className="settings-outline" onClick={onBackToPlans}>
                    <CalendarDays aria-hidden="true" />前往执行日程
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="plan-runs-empty-art" aria-hidden="true">
            <PlanRunsEmptyVisual />
          </div>
        </div>
      </section>
    );
  }

  const matchedDetails = details && selectedRun && details.run.id === selectedRun.id ? details : null;
  const activeRun = matchedDetails ? matchedDetails.run : selectedRun;
  const activeReport = matchedDetails ? matchedDetails.report : (selectedRun?.detail || '');
  const activeActions = matchedDetails ? matchedDetails.actions : [];
  const actionSummary = summarizeActionCounts(activeActions);
  const isLiveSelected = activeRun?.status === 'running' || activeRun?.status === 'queued';

  return (
    <div className="plan-runs-shell" aria-label="执行日志">
      <div className="plan-runs-toolbar">
        <div className="plan-runs-pills" role="group" aria-label="按运行状态筛选">
          {RUN_STATUS_FILTERS.map((item) => {
            const count = counts[item.id];
            const isWarning = item.id === 'needs_review' && count > 0;
            return (
              <button
                key={item.id}
                type="button"
                className={`plan-runs-pill${isWarning ? ' is-warning' : ''}`}
                aria-pressed={statusFilter === item.id}
                onClick={() => setStatusFilter(item.id)}
              >
                <span>{item.label}</span>
                <span className="plan-runs-pill-count">{count}</span>
              </button>
            );
          })}
        </div>
        <div className="plan-runs-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索计划名、报告摘要或模型…"
            aria-label="搜索运行记录"
          />
          {query && (
            <button
              type="button"
              className="plan-runs-search-clear"
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {!filteredItems.length ? (
        <div className="empty-state-inline plan-runs-empty-filter" role="status">
          <div className="empty-state-inline-glyph" aria-hidden="true">
            <Search />
          </div>
          <div className="empty-state-inline-copy">
            <strong>没有匹配的运行记录</strong>
            <p>当前状态筛选或搜索关键词下暂无结果，可重置条件查看全部记录。</p>
          </div>
          <div className="empty-state-inline-aside">
            <button
              type="button"
              className="settings-outline"
              onClick={() => { setStatusFilter('all'); setQuery(''); }}
            >
              重置筛选
            </button>
          </div>
        </div>
      ) : (
        <div className="plan-runs-split">
          <aside className="plan-runs-master" aria-label="运行记录列表">
            <ul className="plan-runs-list">
              {filteredItems.map((run) => {
                const isSelected = run.id === selectedRun?.id;
                const duration = formatRunDuration(run.startedAt, run.finishedAt, nowTick);
                const projectText = run.projectCwd ? workspaceName(run.projectCwd) : '独立计划';
                const preview = run.reportSummary || run.detail;
                const blockedCount = Number(run.policyBlockedCount) || 0;
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      className={`plan-run-card${isSelected ? ' is-selected' : ''}`}
                      aria-current={isSelected ? 'true' : undefined}
                      onClick={() => setSelectedId(run.id)}
                    >
                      <div className="plan-run-card-top">
                        <span className={`plan-state state-${run.status}`}>{runStatus[run.status]}</span>
                        <time dateTime={new Date(run.queuedAt).toISOString()}>{stamp(run.queuedAt)}</time>
                      </div>
                      <div className="plan-run-card-title">{run.name}</div>
                      <div className="plan-run-card-meta">
                        <span>{projectText}</span>
                        <span>·</span>
                        <span>{run.trigger === 'manual' ? '手动运行' : '定时执行'}</span>
                        {duration && <><span>·</span><span>{duration}</span></>}
                      </div>
                      {preview && <p className="plan-run-card-summary">{preview}</p>}
                      {(run.artifacts.length > 0 || blockedCount > 0 || run.legacy) && (
                        <div className="plan-run-card-badges">
                          {run.artifacts.length > 0 && (
                            <span className="plan-run-chip">
                              <Paperclip size={11} />
                              {run.artifacts.length} 个产物
                            </span>
                          )}
                          {blockedCount > 0 && (
                            <span className="plan-run-chip is-warning">
                              <ShieldAlert size={11} />
                              拦截 {blockedCount}
                            </span>
                          )}
                          {run.legacy && <span className="plan-run-chip">旧版记录</span>}
                        </div>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>

            {(cursor || data.cursor) && (
              <div className="plan-pagination">
                <button
                  type="button"
                  disabled={!cursor}
                  onClick={() => { setData(null); setPages((current) => current.slice(0, -1)); }}
                >
                  <ChevronLeft />上一页
                </button>
                <span>第 {pages.length + 1} 页</span>
                <button
                  type="button"
                  disabled={!data.cursor}
                  onClick={() => {
                    const next = data.cursor;
                    if (next) {
                      setData(null);
                      setPages((current) => [...current, next]);
                    }
                  }}
                >
                  下一页<ChevronRight />
                </button>
              </div>
            )}
          </aside>

          {activeRun && (
            <section className="plan-run-detail-pane" aria-label="运行详情">
              <header className="plan-run-detail-header">
                <div className="plan-run-detail-heading">
                  <div className="plan-run-card-badges">
                    <span className={`plan-state state-${activeRun.status}`}>{runStatus[activeRun.status]}</span>
                    {activeRun.modelRef && <span className="plan-run-chip">{activeRun.modelRef}</span>}
                    {(activeRun.policyBlockedCount || 0) > 0 && (
                      <span className="plan-run-chip is-warning">
                        <ShieldAlert size={11} />策略拦截 {activeRun.policyBlockedCount} 次
                      </span>
                    )}
                    {activeRun.legacy && <span className="plan-run-chip">旧版记录</span>}
                  </div>
                  <h2>{activeRun.name}</h2>
                  <div className="plan-run-detail-sub">
                    <span>{activeRun.projectCwd ? workspaceName(activeRun.projectCwd) : '独立计划'}</span>
                    <span>{activeRun.trigger === 'manual' ? '手动运行' : '定时执行'}</span>
                    <span>{activeRun.trigger === 'manual' ? '提交' : '原定'} {stamp(activeRun.dueAt)}</span>
                    {activeRun.startedAt && <span>开始 {stamp(activeRun.startedAt)}</span>}
                    {activeRun.finishedAt && <span>结束 {timeLabel(activeRun.finishedAt)}</span>}
                    {activeRun.startedAt && (
                      <span>耗时 {formatRunDuration(activeRun.startedAt, activeRun.finishedAt, nowTick)}</span>
                    )}
                  </div>
                </div>
                <div className="plan-run-detail-buttons">
                  {isLiveSelected && (
                    <button type="button" className="secondary-button" onClick={() => onStop(activeRun.id)}>
                      <Square size={13} />停止运行
                    </button>
                  )}
                  {(activeRun.runDir || activeRun.outputDir) && (
                    <button type="button" className="secondary-button" onClick={() => void openArtifact(activeRun.id)}>
                      <FolderOpen size={14} />打开产出目录
                    </button>
                  )}
                  {!isLiveSelected && activeRun.sessionId && (
                    <button type="button" className="secondary-button" onClick={() => onOpen(activeRun)}>
                      查看完整会话 <ExternalLink size={14} />
                    </button>
                  )}
                </div>
              </header>

              {(actionFeedback || detailsError) && (
                <div className="plans-notice" role="alert">{actionFeedback || detailsError}</div>
              )}

              {activeRun.status === 'needs_review' && (
                <div className="plan-run-banner" role="status">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>本次运行包含未确认或中断的外部动作，已自动锁定防止重复执行。</strong>
                    <div>请先核对下方“外部动作与策略拦截”记录，确认远端实际状态后再决定是否重新运行。</div>
                  </div>
                </div>
              )}

              {isLiveSelected && (
                <div className="plan-run-banner is-live" role="status">
                  <Activity size={16} />
                  <div>
                    <strong>{activeRun.status === 'running' ? '计划正在后台执行中' : '计划正在排队等待执行'}</strong>
                    <div>
                      {activeRun.startedAt
                        ? `已运行 ${formatRunDuration(activeRun.startedAt, null, nowTick)}，完成后将自动刷新完整报告与产出文件。`
                        : '即将开始执行，完成后将自动更新运行结果。'}
                    </div>
                  </div>
                </div>
              )}

              {activeRun.artifacts.length > 0 && (
                <section className="plan-run-section" aria-label="本次产出文件">
                  <div className="plan-run-section-header">
                    <h3><Paperclip />产出文件 ({activeRun.artifacts.length})</h3>
                  </div>
                  <div className="plan-run-artifacts-list">
                    {activeRun.artifacts.map((artifact) => (
                      <button
                        key={artifact.path}
                        type="button"
                        className="plan-artifact-chip"
                        title={artifact.relativePath || artifact.path}
                        onClick={() => void openArtifact(activeRun.id, artifact.path)}
                      >
                        <FileText size={14} />
                        <span className="plan-artifact-chip-name">{artifact.name}</span>
                        <span className="plan-artifact-chip-meta">
                          {artifact.kind === 'created' ? '新建' : '修改'} · {formatArtifactSize(artifact.size)}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <section className="plan-run-section" aria-label="运行报告">
                <div className="plan-run-section-header">
                  <h3><FileText />执行报告</h3>
                  {activeReport && (
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void copyReport(activeReport)}
                    >
                      {copied ? <><Check size={13} />已复制</> : <><Copy size={13} />复制报告</>}
                    </button>
                  )}
                </div>
                <div className="plan-run-report-body">
                  {detailsLoading && !activeReport ? (
                    <LoadingState>正在读取报告…</LoadingState>
                  ) : activeReport ? (
                    <Markdown>{activeReport}</Markdown>
                  ) : (
                    <p className="plan-run-report-empty">
                      {isLiveSelected ? '执行完成后将在此展示完整 Markdown 报告。' : '本次运行未生成文本报告。'}
                    </p>
                  )}
                </div>
              </section>

              {(activeActions.length > 0 || (activeRun.policyBlockedCount || 0) > 0) && (
                <section className="plan-run-section" aria-label="外部动作与策略拦截">
                  <div className="plan-run-section-header">
                    <h3>
                      <ShieldAlert />外部动作与策略拦截 ({actionSummary.total})
                    </h3>
                    <div className="plan-run-card-badges">
                      {actionSummary.unknown > 0 && (
                        <span className="plan-run-chip is-warning">未知 {actionSummary.unknown}</span>
                      )}
                      {actionSummary.blocked > 0 && (
                        <span className="plan-run-chip is-warning">已拦截 {actionSummary.blocked}</span>
                      )}
                      {actionSummary.executed > 0 && (
                        <span className="plan-run-chip">已执行 {actionSummary.executed}</span>
                      )}
                    </div>
                  </div>
                  <ul className="plan-run-actions-list">
                    {activeActions.map((action) => (
                      <li key={action.id} className={`plan-run-action-item status-${action.status}`}>
                        <div className="plan-run-action-top">
                          <span className={`plan-run-chip${action.status === 'unknown' || action.status === 'blocked' ? ' is-warning' : ''}`}>
                            {ACTION_STATUS_LABELS[action.status]}
                          </span>
                          <span className="plan-run-action-tool">{action.toolName}</span>
                          <span className="plan-run-chip">{actionCategoryLabel(action.category)}</span>
                          {action.settlementInterrupted && (
                            <span className="plan-run-chip is-warning">结账中断</span>
                          )}
                          {action.target && (
                            <span className="plan-run-action-target">{action.target}</span>
                          )}
                        </div>
                        {(action.detail || action.summary) && (
                          <p className="plan-run-action-detail">{action.detail || action.summary}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(activeRun.configSnapshot || activeRun.prompt) && (
                <details className="plan-run-snapshot">
                  <summary>运行配置快照与执行指令</summary>
                  <div className="plan-run-snapshot-grid">
                    {activeRun.workdir && (
                      <div className="plan-run-snapshot-row">
                        <span>工作目录</span>
                        <code>{activeRun.workdir}</code>
                      </div>
                    )}
                    {(activeRun.outputDir || activeRun.runDir) && (
                      <div className="plan-run-snapshot-row">
                        <span>产出目录</span>
                        <code>{activeRun.outputDir || `${activeRun.runDir}/files`}</code>
                      </div>
                    )}
                    {activeRun.configSnapshot && (
                      <div className="plan-run-snapshot-row">
                        <span>权限模式</span>
                        <code>{activeRun.configSnapshot.permissionPolicy?.mode || 'safe'}</code>
                      </div>
                    )}
                    {activeRun.configSnapshot?.readRoots?.length ? (
                      <div className="plan-run-snapshot-row">
                        <span>额外可读目录</span>
                        <code>{activeRun.configSnapshot.readRoots.join(', ')}</code>
                      </div>
                    ) : null}
                    {activeRun.prompt && (
                      <div>
                        <span>执行指令</span>
                        <pre className="plan-run-snapshot-prompt">{activeRun.prompt}</pre>
                      </div>
                    )}
                  </div>
                </details>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
