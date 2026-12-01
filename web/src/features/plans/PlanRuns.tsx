import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CalendarDays,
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
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { useToast } from '../../shared/ui/Toast';
import { Accordion } from '../../shared/ui/Accordion';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { Markdown } from '../../shared/markdown/Markdown';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { FilterEmptyBadge } from '../../shared/settings/SettingsEmptyVisuals';
import { PlanHeroSculpture, PlanStageFrame, PlanWorkspaceShell } from './PlansStage';
import type { PlanCursor, PlanHistory, PlanRun, PlanRunActionRecord, PlanRunDetails } from '../../types/plans';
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
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [statusFilter, setStatusFilter] = useState<PlanRunStatusFilter>('all');
  const [query, setQuery] = useState('');
  const [drawerRunId, setDrawerRunId] = useState<string>('');
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('report');
  const [auditFilter, setAuditFilter] = useState<AuditFilter>('all');
  const [details, setDetails] = useState<PlanRunDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState('');
  const [copied, setCopied] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const drawerCloseRef = useRef<HTMLButtonElement>(null);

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

  useEffect(() => {
    setDrawerTab('report');
    setAuditFilter('all');
    if (drawerRunId) {
      drawerCloseRef.current?.focus({ preventScroll: true });
    }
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
    setDetailsLoading(true);
    setDetailsError('');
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
        art="runs"
        title="运行记录"
        subtitle="点击任意记录在侧滑抽屉中查阅完整 Markdown 报告、产出文件与外部动作审计"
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
      <div className="plans-loading-center">
        <LoadingState variant="section">正在读取运行记录…</LoadingState>
      </div>
    );
  }
  if (!items.length && !filter) {
    return (
      <PlanStageFrame
        sectionLabel="运行记录 · 报告与审计归档"
        ready
        badgeText="Markdown 报告 · 产出清单 · 外部动作审计"
        footLeft={
          <>
            <FileText aria-hidden="true" />
            <span>每次运行独立隔离产出目录，不污染原工作区</span>
          </>
        }
        footRight={<span>所有高风险外部调用均留存完整审计轨迹</span>}
      >
        <section className="ps-empty-centered">
          <PlanHeroSculpture art="runs" />
          <div className="ps-empty-copy">
            <h1 className="ps-stage-title">每次运行都将留下可追溯报告</h1>
            <p className="ps-stage-sub">
              计划到点自动触发或点击「立即运行」后，将按次归档 Markdown 报告、产出文件与动作审计
            </p>
          </div>
          {(onCreatePlan || onBackToPlans) && (
            <div className="ps-stage-actions">
              {onCreatePlan && (
                <button type="button" className="ps-cta-primary" onClick={onCreatePlan}>
                  <Plus aria-hidden="true" />
                  <span>新建计划</span>
                </button>
              )}
              {onBackToPlans && (
                <button type="button" className="ps-cta-glass" onClick={onBackToPlans}>
                  <CalendarDays aria-hidden="true" />
                  <span>前往执行日程</span>
                </button>
              )}
            </div>
          )}
        </section>
      </PlanStageFrame>
    );
  }

  const matchedDetails = details && selectedRun && details.run.id === selectedRun.id ? details : null;
  const activeRun = matchedDetails ? matchedDetails.run : selectedRun;
  const activeReport = matchedDetails ? matchedDetails.report : (selectedRun?.detail || '');
  const activeActions = matchedDetails ? matchedDetails.actions : [];
  const actionSummary = summarizeActionCounts(activeActions);
  const isLiveSelected = activeRun?.status === 'running' || activeRun?.status === 'queued';
  const filteredActions = auditFilter === 'all'
    ? activeActions
    : activeActions.filter((item) => item.status === auditFilter);

  const canPrev = selectedIndex > 0;
  const canNext = selectedIndex >= 0 && selectedIndex < filteredItems.length - 1;

  const drawerNode = activeRun ? (
    <SideDrawer
      label={`${activeRun.name} 运行详情`}
      size="lg"
      className="plan-run-drawer"
      onClose={() => setDrawerRunId('')}
    >
      {({ requestClose }) => (
        <>
          <header className="plan-run-drawer-header">
            <div className="plan-run-drawer-topbar">
              <div className="plan-run-drawer-title-row">
                <span className="plan-run-drawer-icon" aria-hidden="true"><CalendarDays /></span>
                <div className="plan-run-drawer-heading-copy">
                  <div className="plan-run-drawer-name-line">
                    <h2>{activeRun.name}</h2>
                    <span className={`plan-state state-${activeRun.status}`}>{runStatus[activeRun.status]}</span>
                  </div>
                  <div className="plan-run-detail-sub">
                    <span>{activeRun.projectCwd ? workspaceName(activeRun.projectCwd) : '独立计划'}</span>
                    <span>·</span>
                    <span>{activeRun.trigger === 'manual' ? '手动运行' : '定时执行'}</span>
                    <span>·</span>
                    <span>{activeRun.startedAt ? stamp(activeRun.startedAt) : stamp(activeRun.dueAt)}</span>
                    {activeRun.startedAt && (
                      <>
                        <span>·</span>
                        <span>耗时 {formatRunDuration(activeRun.startedAt, activeRun.finishedAt, nowTick)}</span>
                      </>
                    )}
                    {activeRun.modelRef && (
                      <>
                        <span>·</span>
                        <span className="plan-run-meta-mono">{activeRun.modelRef}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>
              <button
                ref={drawerCloseRef}
                type="button"
                className="icon-button"
                aria-label="关闭运行详情"
                title="关闭（Esc）"
                onClick={() => requestClose()}
              >
                <X />
              </button>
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
                  className="secondary-button is-danger"
                  onClick={() => void handleDeleteRun(activeRun, () => requestClose())}
                >
                  <Trash2 size={13} />删除记录
                </button>
              )}
            </div>

            <div className="plan-run-drawer-tabs" role="tablist" aria-label="运行详情视图">
              <button
                type="button"
                role="tab"
                aria-selected={drawerTab === 'report'}
                onClick={() => setDrawerTab('report')}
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
                onClick={() => setDrawerTab('audit')}
              >
                <ShieldAlert size={14} aria-hidden="true" />
                <span>动作审计</span>
                <span className={`plan-run-tab-count${(actionSummary.blocked + actionSummary.unknown) > 0 ? ' is-warning' : ''}`}>
                  {actionSummary.total}
                </span>
              </button>
            </div>
          </header>

          <div className="plan-run-drawer-body">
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
                    <h3><FileText />Markdown 报告</h3>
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

                {(activeRun.configSnapshot || activeRun.prompt) && (
                  <Accordion
                    className="plan-run-snapshot"
                    summary="运行配置快照与执行指令"
                    compact
                  >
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
            <nav className="plan-run-drawer-footer" aria-label="切换运行记录">
              <button
                type="button"
                disabled={!canPrev}
                onClick={() => { if (canPrev) setDrawerRunId(filteredItems[selectedIndex - 1].id); }}
              >
                <ChevronLeft aria-hidden="true" />上一条
              </button>
              <span>{selectedIndex + 1} / {filteredItems.length}</span>
              <button
                type="button"
                disabled={!canNext}
                onClick={() => { if (canNext) setDrawerRunId(filteredItems[selectedIndex + 1].id); }}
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
  const ringCircumference = 2 * Math.PI * 16;
  const ringOffset = ringCircumference * (1 - (passRate ?? 0) / 100);

  return (
    <PlanWorkspaceShell
      art="runs"
      title="运行记录"
      count={items.length}
      subtitle="点击任意记录在侧滑抽屉中查阅完整 Markdown 报告、产出文件与外部动作审计"
      actions={filterControl}
      footer={
        <>
          <span>本页共 {items.length} 条记录{passRate !== null ? ` · 通过率 ${passRate}%` : ''}</span>
          <span>点击任意运行记录打开侧滑抽屉查看报告与审计轨迹</span>
        </>
      }
    >
      {loadError && (
        <div className="plans-notice" role="alert">
          {loadError}
          {onRetryLoad && <button onClick={onRetryLoad}>重试</button>}
        </div>
      )}

      <div className="plan-runs-shell" aria-label="执行日志">
        <section className="plan-runs-health-bar" aria-label="执行健康统计">
          <div className="plan-runs-health-item is-ring">
            <svg className="plan-runs-ring-svg" viewBox="0 0 40 40" aria-hidden="true">
              <circle className="plan-runs-ring-track" cx="20" cy="20" r="16" />
              <circle
                className="plan-runs-ring-fill"
                cx="20"
                cy="20"
                r="16"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
              />
            </svg>
            <div className="plan-runs-ring-copy">
              <span className="plan-runs-health-label">执行通过率</span>
              <strong>{passRate !== null ? `${passRate}%` : '—'}</strong>
            </div>
          </div>
          <div className="plan-runs-health-item">
            <span className="plan-runs-health-label">已完成</span>
            <strong className="is-success">{counts.succeeded}</strong>
          </div>
          <div className="plan-runs-health-item">
            <span className="plan-runs-health-label">待核对</span>
            <strong className={counts.needs_review > 0 ? 'is-warning' : undefined}>{counts.needs_review}</strong>
          </div>
          <div className="plan-runs-health-item">
            <span className="plan-runs-health-label">失败</span>
            <strong className={counts.failed > 0 ? 'is-error' : undefined}>{counts.failed}</strong>
          </div>
        </section>

        <div className="plan-runs-toolbar-stacked">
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
      </div>

      {!filteredItems.length ? (
        <SettingsEmptyState
          variant="inline"
          role="status"
          className="plan-runs-empty-filter"
          visual={<FilterEmptyBadge />}
          title="暂无匹配记录"
          description="可调整上方状态或搜索条件。"
        />
      ) : (
        <div className="plan-runs-dossier-grid" role="list" aria-label="运行记录档案卡片">
          {filteredItems.map((run) => {
            const isSelected = run.id === drawerRunId;
            const isLive = run.status === 'running' || run.status === 'queued';
            const duration = formatRunDuration(run.startedAt, run.finishedAt, nowTick);
            const projectText = run.projectCwd ? workspaceName(run.projectCwd) : '独立计划';
            const preview = stripMarkdownPreview(run.reportSummary || run.detail);
            const blockedCount = Number(run.policyBlockedCount) || 0;
            const StatusIcon = run.status === 'succeeded'
              ? Check
              : run.status === 'failed'
                ? X
                : run.status === 'needs_review'
                  ? AlertTriangle
                  : run.status === 'running' || run.status === 'queued'
                    ? Activity
                    : Clock;
            return (
              <article
                key={run.id}
                role="listitem"
                className={`plan-dossier-card is-${run.status}${isSelected ? ' is-selected' : ''}`}
              >
                <div className="plan-dossier-wash" aria-hidden="true" />
                <div className="plan-dossier-grid-mark" aria-hidden="true" />

                <button
                  type="button"
                  className="plan-dossier-hit"
                  aria-current={isSelected ? 'true' : undefined}
                  onClick={() => setDrawerRunId(run.id)}
                >
                  <div className="plan-dossier-head">
                    <span className={`plan-dossier-emblem is-${run.status}`} aria-hidden="true">
                      <StatusIcon size={15} />
                    </span>
                    <div className="plan-dossier-heading">
                      <strong>{run.name}</strong>
                      <span className="plan-dossier-time">
                        <time dateTime={new Date(run.queuedAt).toISOString()}>{stamp(run.queuedAt)}</time>
                        <span>·</span>
                        <span>{run.trigger === 'manual' ? '手动运行' : '定时执行'}</span>
                      </span>
                    </div>
                    <span className={`plan-dossier-pill is-${run.status}`}>
                      {runStatus[run.status]}
                    </span>
                  </div>

                  {/* Embedded Report Document Excerpt Sheet */}
                  <div className="plan-dossier-sheet">
                    <div className="plan-dossier-sheet-bar">
                      <span className="plan-dossier-sheet-file">
                        <FileText size={11} aria-hidden="true" />
                        <span>REPORT.MD</span>
                      </span>
                      {duration && <span className="plan-dossier-sheet-dur">{duration}</span>}
                    </div>
                    <p className={`plan-dossier-excerpt${isLive && !preview ? ' is-live' : ''}`}>
                      {preview || (isLive ? '正在后台执行中，点击查看实时状态与日志…' : '本次运行未生成正文摘要，点击查看完整执行详情。')}
                    </p>
                  </div>

                  {(run.artifacts.length > 0 || blockedCount > 0 || run.modelRef || run.legacy) && (
                    <div className="plan-dossier-tags">
                      {run.modelRef && <code className="plan-dossier-tag">{run.modelRef}</code>}
                      {run.artifacts.length > 0 && (
                        <span className="plan-dossier-tag">
                          <Paperclip size={11} aria-hidden="true" />
                          <span>{run.artifacts.length} 个产物</span>
                        </span>
                      )}
                      {blockedCount > 0 && (
                        <span className="plan-dossier-tag is-warning">
                          <ShieldAlert size={11} aria-hidden="true" />
                          <span>拦截 {blockedCount}</span>
                        </span>
                      )}
                      {run.legacy && <span className="plan-dossier-tag">旧版记录</span>}
                    </div>
                  )}
                </button>

                <footer className="plan-dossier-foot">
                  <span className="plan-dossier-scope" title={projectText}>{projectText}</span>
                  <div className="plan-dossier-actions">
                    <button
                      type="button"
                      className="plan-dossier-open-btn"
                      onClick={() => setDrawerRunId(run.id)}
                    >
                      <span>查阅报告</span>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                    {isLive ? (
                      <button
                        type="button"
                        className="icon-button compact"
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
                        aria-label={`删除 ${run.name} 的运行记录`}
                        title="删除此运行记录"
                        onClick={() => void handleDeleteRun(run)}
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : null}
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}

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

        {drawerNode}
      </div>
    </PlanWorkspaceShell>
  );
}
