import { TabIndicator } from '../../shared/ui/TabIndicator';
import { changePanelSelection } from '../../shared/lib/studio-transition';
import { FileName, PathLabel } from '../../shared/files/PathLabel';
import { PageLoading } from '../../shared/ui/PageLoading';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  FolderOpen,
  Paperclip,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { Accordion } from '../../shared/ui/Accordion';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { Markdown } from '../../shared/markdown/Markdown';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { PlanFilters, PlanStageFrame, PlanWorkspaceShell } from './PlansStage';
import type { PlanCursor, PlanHistory, PlanRun, PlanRunActionRecord, PlanRunDetails } from '../../types/plans';
import { dayLabel, runStatus, stamp, timeLabel } from './plan-display';
import {
  ACTION_STATUS_LABELS,
  RUN_STATUS_FILTERS,
  type PlanRunStatusFilter,
  actionCategoryLabel,
  countRunStatuses,
  filterPlanRuns,
  formatArtifactSize,
  formatRunDuration,
  stripMarkdownPreview,
  summarizeActionCounts,
} from './plan-runs-model';

type DrawerTab = 'report' | 'audit';
type AuditFilter = 'all' | PlanRunActionRecord['status'];

export function PlanRuns({
  revision,
  filter,
  filterControl,
  loadError,
  onRetryLoad,
  workspaceName,
  onStop,
  onDelete,
  onOpen,
  onCreatePlan,
  onBackToPlans,
}: {
  revision: number;
  filter: string;
  filterControl?: ReactNode;
  loadError?: string;
  onRetryLoad?: () => void;
  workspaceName: (cwd: string) => string;
  onStop: (id: string) => void;
  onDelete?: (run: PlanRun) => Promise<boolean>;
  onOpen: (run: PlanRun) => void;
  onCreatePlan?: () => void;
  onBackToPlans?: () => void;
}) {
  const toast = useToast();
  const [pages, setPages] = useState<PlanCursor[]>([]);
  const [data, setData] = useState<PlanHistory | null>(null);
  const [loadedFor, setLoadedFor] = useState({ filter, cursor: undefined as PlanCursor | undefined });
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [statusFilter, setStatusFilter] = useState<PlanRunStatusFilter>('all');
  const [query, setQuery] = useState('');
  const [drawerRunId, setDrawerRunId] = useState<string>('');
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('report');
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const [details, setDetails] = useState<PlanRunDetails | null>(null);
  const [detailsError, setDetailsError] = useState('');
  const [copied, setCopied] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const cursor = loadedFor.filter === filter ? pages.at(-1) : undefined;
  const paging = loadedFor.filter !== filter || loadedFor.cursor !== cursor;
  useLayoutEffect(() => {
    setPages([]);
    setDrawerRunId('');
    setStatusFilter('all');
    setQuery('');
  }, [filter]);

  useEffect(() => {
    let live = true;
    void window.piApi.planHistory(cursor, filter || undefined).then((result) => {
      if (live) {
        setData(result);
        setLoadedFor({ filter, cursor });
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

  const selectedIndex = useMemo(
    () => (drawerRunId ? filteredItems.findIndex((item) => item.id === drawerRunId) : -1),
    [filteredItems, drawerRunId],
  );
  const selectedRun = selectedIndex >= 0 ? filteredItems[selectedIndex] : null;

  useEffect(() => {
    if (drawerRunId && !selectedRun) {
      setDrawerRunId('');
    }
  }, [drawerRunId, selectedRun]);

  useLayoutEffect(() => {
    setCopied(false);
    setDetailsError('');
    setDrawerTab('report');
    setAuditFilter('all');
  }, [drawerRunId]);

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
    setDetailsError('');
    const fetcher = typeof window.piApi.planRunDetails === 'function'
      ? window.piApi.planRunDetails(selectedRun.id)
      : Promise.resolve<PlanRunDetails>({ run: selectedRun, report: selectedRun.detail || '', meta: null, actions: [] });
    void fetcher.then((result) => {
      if (live) setDetails(result);
    }).catch((cause) => {
      if (live) {
        setDetails({ run: selectedRun, report: selectedRun.detail || '', meta: null, actions: [] });
        setDetailsError(errorText(cause));
      }
    });
    return () => { live = false; };
  }, [selectedRun?.id, revision]);

  async function openArtifact(runId: string, targetPath?: string) {
    try {
      await window.piApi.planOpenArtifact(runId, targetPath);
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function copyReport(text: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success('已复制执行报告');
      window.setTimeout(() => setCopied(false), 1800);
    } catch (cause) {
      toast.error(cause);
    }
  }

  async function handleDeleteRun(run: PlanRun, closeDrawer?: () => void) {
    if (!onDelete) return;
    const deleted = await onDelete(run);
    if (deleted && drawerRunId === run.id) {
      if (closeDrawer) closeDrawer();
      else setDrawerRunId('');
    }
  }

  if (error) {
    return (
      <PlanWorkspaceShell
        title="运行记录"
        actions={filterControl}
      >
        <div className="plans-notice" role="alert">
          {error}
          <button onClick={() => setRetry((n) => n + 1)}>重试</button>
        </div>
      </PlanWorkspaceShell>
    );
  }
  if (!data) {
    return (
      <PageLoading onRetry={() => setRetry(n => n + 1)}>正在读取运行记录…</PageLoading>
    );
  }
  if (!items.length && !filter) {
    return (
      <PlanStageFrame title="运行记录">
        <FeatureEmptyState heading="h2" scene="runs" title="每一次运转，都会在此留痕">
          {onBackToPlans && <button type="button" className="secondary-button" onClick={onBackToPlans}>
            <Calendar aria-hidden="true" />查看执行日程
          </button>}
          {onCreatePlan && <button type="button" className="secondary-button" data-secondary onClick={onCreatePlan}>
            <Plus aria-hidden="true" />新建计划
          </button>}
        </FeatureEmptyState>
      </PlanStageFrame>
    );
  }

  const matchedDetails = details && selectedRun && details.run.id === selectedRun.id ? details : null;
  const activeRun = matchedDetails ? matchedDetails.run : selectedRun;
  const activeReport = matchedDetails?.report || '';
  const activeActions = matchedDetails ? matchedDetails.actions : [];
  const actionSummary = summarizeActionCounts(activeActions);
  const isLiveSelected = activeRun?.status === 'running' || activeRun?.status === 'queued';
  const filteredActions = auditFilter === 'all'
    ? activeActions
    : activeActions.filter((item) => item.status === auditFilter);

  const canPrev = selectedIndex > 0;
  const canNext = selectedIndex >= 0 && selectedIndex < filteredItems.length - 1;

  const drawerNode = activeRun ? (
    <SideDrawer title={activeRun.name} icon={Calendar} closeLabel="关闭运行详情" itemKey={activeRun.id}
      layout="list"
      label={`${activeRun.name} 运行详情`}
      className="plan-run-drawer"
      onClose={() => setDrawerRunId('')}
    >
      {({ requestClose }) => (
        <>
          <header className="plan-run-drawer-header">
            <div className="plan-run-detail-sub">
              <span className={`plan-state state-${activeRun.status}`}>{runStatus[activeRun.status]}</span>
              <time>{stamp(activeRun.startedAt ?? activeRun.dueAt)}</time>
              <span>{activeRun.trigger === 'manual' ? '手动运行' : '定时执行'}</span>
              {activeRun.startedAt != null && (
                <span><Clock size={13} />{formatRunDuration(activeRun.startedAt, activeRun.finishedAt, nowTick)}</span>
              )}
            </div>

            <div className="plan-run-drawer-actions">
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
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => requestClose(() => onOpen(activeRun))}
                >
                  查看完整会话 <ExternalLink size={13} />
                </button>
              )}
              {!isLiveSelected && onDelete && (
                <button
                  type="button"
                  className="icon-button is-danger-hover" title="删除记录" aria-label="删除记录"
                  onClick={() => void handleDeleteRun(activeRun, () => requestClose())}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>

            <div className="plan-run-drawer-tabs panel-tabs" role="tablist" aria-label="运行详情视图">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'report'}
                onClick={() => changePanelSelection(drawerTab, 'report', setDrawerTab)}
              >
                <FileText size={14} aria-hidden="true" />
                <span>执行报告</span>
                {activeRun.artifacts.length > 0 && (
                  <span className="plan-run-tab-count">{activeRun.artifacts.length} 产物</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'audit'}
                onClick={() => changePanelSelection(drawerTab, 'audit', setDrawerTab)}
              >
                <ShieldAlert size={14} aria-hidden="true" />
                <span>动作审计</span>
                <span className={`plan-run-tab-count${(actionSummary.blocked + actionSummary.unknown) > 0 ? ' is-warning' : ''}`}>
                  {actionSummary.total}
                </span>
              </button>
              <TabIndicator />
            </div>
          </header>

          <div key={activeRun.id} className="plan-run-drawer-body">
            {detailsError && (
              <div className="plans-notice" role="alert">{detailsError}</div>
            )}

            {drawerTab === 'report' && (
              <div className="plan-run-drawer-panel" role="tabpanel">
                {activeRun.status === 'needs_review' && (
                  <div className="plan-run-banner" role="status">
                    <AlertTriangle size={16} />
                    <div>
                      <strong>本次运行包含未确认或中断的外部动作，已自动锁定。</strong>
                      <div>请切换到「动作审计」核对远端实际状态后再决定是否重新运行。</div>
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
                  <section className="panel-block plan-run-section plan-run-files" aria-label="本次产出文件">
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
                          <FileName className="plan-artifact-chip-name" name={artifact.name} />
                          <span className="plan-artifact-chip-meta">
                            {artifact.kind === 'created' ? '新建' : '修改'} · {formatArtifactSize(artifact.size)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                <section className="panel-block plan-run-section plan-run-report" aria-label="运行报告">
                  <div className="plan-run-section-header">
                    <h3><FileText />报告正文</h3>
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
                    {!matchedDetails ? (
                      <LoadingState variant="section">正在读取报告…</LoadingState>
                    ) : activeReport ? (
                      <Markdown>{activeReport}</Markdown>
                    ) : (
                      <p className="plan-run-report-empty">
                        {isLiveSelected ? '执行完成后将在此展示完整 Markdown 报告。' : '本次运行未生成文本报告。'}
                      </p>
                    )}
                  </div>
                </section>

                {(activeRun.configSnapshot || activeRun.prompt || activeRun.modelRef || activeRun.projectCwd || activeRun.workdir || activeRun.outputDir || activeRun.runDir) && (
                  <Accordion longContent
                    className="plan-run-snapshot panel-block is-flush"
                    summary="运行配置快照"
                    defaultOpen
                    compact
                  >
                    <div className="plan-run-snapshot-grid">
                      <div className="plan-run-snapshot-row">
                        <span>归属</span>
                        <span>{activeRun.projectCwd ? workspaceName(activeRun.projectCwd) : '独立计划'}</span>
                      </div>
                      {activeRun.modelRef && <div className="plan-run-snapshot-row">
                        <span>模型</span>
                        <code>{activeRun.modelRef}</code>
                      </div>}
                      {activeRun.workdir && (
                        <div className="plan-run-snapshot-row">
                          <span>工作目录</span>
                          <PathLabel path={activeRun.workdir} />
                        </div>
                      )}
                      {(activeRun.outputDir || activeRun.runDir) && (
                        <div className="plan-run-snapshot-row">
                          <span>产出目录</span>
                          <PathLabel path={activeRun.outputDir || `${activeRun.runDir}/files`} />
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
                          <div>{activeRun.configSnapshot.readRoots.map(root => <PathLabel key={root} path={root} />)}</div>
                        </div>
                      ) : null}
                      {activeRun.prompt && (
                        <div className="plan-run-instruction">
                          <h4>执行指令</h4>
                          <pre className="plan-run-snapshot-prompt">{activeRun.prompt}</pre>
                        </div>
                      )}
                    </div>
                  </Accordion>
                )}
              </div>
            )}

            {drawerTab === 'audit' && (
              <div className="plan-run-drawer-panel" role="tabpanel">
                {activeActions.length === 0 ? (
                  <div className="plan-audit-empty">
                    <ShieldCheck size={18} aria-hidden="true" />
                    <p>本次运行没有记录外部动作或策略拦截。</p>
                  </div>
                ) : (
                  <>
                    <div className="plan-runs-pills" role="group" aria-label="按动作状态筛选">
                      <button
                        type="button"
                        className="plan-runs-pill"
                        aria-pressed={auditFilter === 'all'}
                        onClick={() => setAuditFilter('all')}
                      >
                        <span>全部</span>
                        <span className="plan-runs-pill-count">{actionSummary.total}</span>
                      </button>
                      {actionSummary.blocked > 0 && (
                        <button
                          type="button"
                          className="plan-runs-pill is-warning"
                          aria-pressed={auditFilter === 'blocked'}
                          onClick={() => setAuditFilter('blocked')}
                        >
                          <span>已拦截</span>
                          <span className="plan-runs-pill-count">{actionSummary.blocked}</span>
                        </button>
                      )}
                      {actionSummary.unknown > 0 && (
                        <button
                          type="button"
                          className="plan-runs-pill is-warning"
                          aria-pressed={auditFilter === 'unknown'}
                          onClick={() => setAuditFilter('unknown')}
                        >
                          <span>结果未知</span>
                          <span className="plan-runs-pill-count">{actionSummary.unknown}</span>
                        </button>
                      )}
                      {actionSummary.failed > 0 && (
                        <button
                          type="button"
                          className="plan-runs-pill is-warning"
                          aria-pressed={auditFilter === 'failed'}
                          onClick={() => setAuditFilter('failed')}
                        >
                          <span>执行失败</span>
                          <span className="plan-runs-pill-count">{actionSummary.failed}</span>
                        </button>
                      )}
                      {actionSummary.executed > 0 && (
                        <button
                          type="button"
                          className="plan-runs-pill"
                          aria-pressed={auditFilter === 'succeeded'}
                          onClick={() => setAuditFilter('succeeded')}
                        >
                          <span>已执行</span>
                          <span className="plan-runs-pill-count">{actionSummary.executed}</span>
                        </button>
                      )}
                    </div>

                    <ul className="plan-audit-table">
                      {filteredActions.map((action) => (
                        <li key={action.id} className={`plan-audit-row status-${action.status}`}>
                          <div className="plan-audit-row-top">
                            <span className={`plan-run-chip${action.status === 'unknown' || action.status === 'blocked' || action.status === 'failed' ? ' is-warning' : ''}`}>
                              {ACTION_STATUS_LABELS[action.status]}
                            </span>
                            <code className="plan-run-action-tool">{action.toolName}</code>
                            <span className="plan-run-chip">{actionCategoryLabel(action.category)}</span>
                            {action.settlementInterrupted && (
                              <span className="plan-run-chip is-warning">结账中断</span>
                            )}
                            {action.target && (
                              <span className="plan-run-action-target" title={action.target}>{action.target}</span>
                            )}
                          </div>
                          {(action.detail || action.summary) && (
                            <p className="plan-run-action-detail">{action.detail || action.summary}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
          </div>

          {filteredItems.length > 1 && (
            <nav className="plan-run-drawer-footer panel-footer" aria-label="切换运行记录">
              <button
                type="button"
                disabled={!canPrev}
                onClick={() => { if (canPrev) changePanelSelection(drawerRunId, filteredItems[selectedIndex - 1].id, setDrawerRunId); }}
              >
                <ChevronLeft aria-hidden="true" />上一条
              </button>
              <span>{selectedIndex + 1} / {filteredItems.length}</span>
              <button
                type="button"
                disabled={!canNext}
                onClick={() => { if (canNext) changePanelSelection(drawerRunId, filteredItems[selectedIndex + 1].id, setDrawerRunId); }}
              >
                下一条<ChevronRight aria-hidden="true" />
              </button>
            </nav>
          )}
        </>
      )}
    </SideDrawer>
  ) : null;

  const totalFinished = counts.succeeded + counts.failed + counts.needs_review + counts.cancelled;
  const passRate = totalFinished > 0 ? Math.round((counts.succeeded / totalFinished) * 100) : null;

  return (
    <PlanWorkspaceShell
      title="运行记录"
      splitLabel="执行历史"
      description={passRate === null ? '按时间查看运行结果、报告和产出文件。'
        : `本页已结束 ${totalFinished} 次，其中 ${counts.succeeded} 次成功，通过率 ${passRate}%。`}
      actions={filterControl}
    >
      {loadError && <div className="plans-notice" role="alert">
        {loadError}<button type="button" onClick={onRetryLoad}>重试</button>
      </div>}
      <PlanFilters label="运行记录" filters={RUN_STATUS_FILTERS} counts={counts}
        selected={statusFilter} onSelect={setStatusFilter} query={query} onQuery={setQuery}
        placeholder="搜索计划、摘要或模型" />

      {!filteredItems.length ? (
        <SettingsEmptyState
          variant="inline"
          role="status"
          className="plan-runs-empty-filter"
          scene="search"
          title="暂无匹配记录"
          description="可调整上方状态或搜索条件。"
        />
      ) : (
        <div className="plan-run-log" aria-label="执行日志" aria-busy={paging}>
          {filteredItems.map((run, index) => {
            const isSelected = run.id === drawerRunId;
            const isLive = run.status === 'running' || run.status === 'queued';
            const duration = formatRunDuration(run.startedAt, run.finishedAt, nowTick);
            const projectText = run.projectCwd ? workspaceName(run.projectCwd) : '独立计划';
            const preview = stripMarkdownPreview(run.reportSummary || run.detail);
            const blockedCount = Number(run.policyBlockedCount) || 0;
            const date = new Date(run.queuedAt);
            const startsDay = index === 0 || date.toDateString() !== new Date(filteredItems[index - 1].queuedAt).toDateString();
            return (
              <Fragment key={run.id}>
                {startsDay && <h2 className="plan-log-day">
                  {dayLabel(run.queuedAt)}
                  <span>{date.toLocaleDateString('zh-CN', { weekday: 'short' })}</span>
                </h2>}
                <article className="plan-log-entry" data-panel-row="" data-selected={isSelected}>
                  <button type="button" className="plan-dossier-hit" disabled={paging} aria-current={isSelected || undefined}
                    aria-label={`查看 ${run.name} ${stamp(run.queuedAt)} 的运行报告`} onClick={() => changePanelSelection(drawerRunId, run.id, setDrawerRunId)}>
                    <span className="plan-log-time">
                      <time dateTime={date.toISOString()}>{timeLabel(run.queuedAt)}</time>
                      <span>{duration}</span>
                    </span>
                    <span className="plan-log-text">
                      <span className="plan-log-title">
                        <strong title={run.name}>{run.name}</strong>
                        {run.artifacts.length > 0 && <span><Paperclip size={12} />{run.artifacts.length}</span>}
                        {blockedCount > 0 && <span className="is-warning">拦截 {blockedCount}</span>}
                        {run.legacy && <span>旧版记录</span>}
                      </span>
                      <span title={preview}>{preview || (isLive ? '正在执行…' : '暂无报告摘要')}</span>
                    </span>
                    <span className="plan-log-source">
                      <span title={run.projectCwd || projectText}>{projectText}</span>
                      <span>{run.trigger === 'manual' ? '手动运行' : '定时执行'}</span>
                    </span>
                    <span className={`plan-state state-${run.status}`}>{runStatus[run.status]}</span>
                  </button>
                  {isLive ? (
                    <button
                      type="button"
                      className="icon-button compact"
                      disabled={paging}
                      aria-label={`停止 ${run.name}`}
                      title="停止本次运行"
                      onClick={() => onStop(run.id)}
                    >
                      <Square size={13} />
                    </button>
                  ) : onDelete ? (
                    <button
                      type="button"
                      className="icon-button compact is-danger-hover"
                      disabled={paging}
                      aria-label={`删除 ${run.name} 的运行记录`}
                      title="删除此运行记录"
                      onClick={() => void handleDeleteRun(run)}
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </article>
              </Fragment>
            );
          })}
        </div>
      )}

      {(cursor || data.cursor) && (
        <div className="plan-pagination">
          <button
            type="button"
            disabled={paging || !cursor}
            onClick={() => { setPages((current) => current.slice(0, -1)); }}
          >
            <ChevronLeft />上一页
          </button>
          <span>第 {pages.length + 1} 页</span>
          <button
            type="button"
            disabled={paging || !data.cursor}
            onClick={() => {
              const next = data.cursor;
              if (next) {
                setPages((current) => [...current, next]);
              }
            }}
          >
            下一页<ChevronRight />
          </button>
        </div>
      )}

      {drawerNode}
    </PlanWorkspaceShell>
  );
}
