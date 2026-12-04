import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FolderOpen,
  History,
  Pause,
  Pencil,
  Play,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { LoadingState } from '../../shared/ui/LoadingState';
import { IconBadge, type IconBadgeValue } from '../../shared/ui/IconBadge';
import type { PlanAction, PlanRun, StudioPlan } from '../../types/plans';
import {
  computeUpcomingRuns,
  formatFullRunDate,
  formatRelativeCountdown,
  localZone,
  runStatus,
  scheduleCompactExpr,
  scheduleLabel,
  scheduleMatrix,
  stamp,
} from './plan-display';
import { defaultPlanBadgeFallback, PLAN_ICON_PRESETS } from './plan-icons';
import { permissionModeLabel, planScopeLabel, planStatusLabel } from './plans-list-model';
import { formatRunDuration, stripMarkdownPreview } from './plan-runs-model';

type DetailTab = 'overview' | 'runs' | 'config';

function shortPlanCode(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase();
  return `PLAN-${clean || 'TASK'}`;
}

export function PlanDetailDrawer({
  plan,
  iconValue,
  index,
  total,
  pending,
  revision,
  workspaceName,
  onClose,
  onStep,
  onAction,
  onConfirmRisk,
  onEdit,
  onDelete,
  onOpenAllRuns,
}: {
  plan: StudioPlan;
  iconValue?: IconBadgeValue | null;
  index: number;
  total: number;
  pending: boolean;
  revision: number;
  workspaceName: (cwd: string) => string;
  onClose: () => void;
  onStep: (delta: -1 | 1) => void;
  onAction: (action: PlanAction, id: string) => Promise<void>;
  onConfirmRisk: (plan: StudioPlan) => Promise<void>;
  onEdit: (plan: StudioPlan) => void;
  onDelete: (plan: StudioPlan) => Promise<void>;
  onOpenAllRuns: (planId: string) => void;
}) {
  const [tab, setTab] = useState<DetailTab>('overview');
  const [copiedId, setCopiedId] = useState(false);
  const [runs, setRuns] = useState<PlanRun[] | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(true);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [nextRunsOpen, setNextRunsOpen] = useState(true);

  useEffect(() => {
    setTab('overview');
    setCopiedId(false);
  }, [plan.id]);

  useEffect(() => {
    let live = true;
    setRunsLoading(true);
    void window.piApi
      .planHistory(undefined, plan.id)
      .then((res) => {
        if (live) {
          setRuns(res.items);
          setRunsLoading(false);
        }
      })
      .catch(() => {
        if (live) {
          setRuns([]);
          setRunsLoading(false);
        }
      });
    return () => { live = false; };
  }, [plan.id, revision]);

  const matrix = useMemo(() => scheduleMatrix(plan.schedule), [plan.schedule]);
  const compactExpr = useMemo(() => scheduleCompactExpr(plan.schedule), [plan.schedule]);
  const upcomingRuns = useMemo(
    () => (plan.status === 'active' || plan.runStatus ? computeUpcomingRuns(plan.schedule, plan.nextAt, 5) : []),
    [plan.schedule, plan.nextAt, plan.status, plan.runStatus],
  );

  const scopeText = planScopeLabel(plan, workspaceName);
  const isRunning = !!plan.activeRunId;
  const needsRisk = plan.status === 'needs_confirmation' || !!plan.needsConfirmation;
  const hasFailures = plan.consecutiveFailures > 0;
  const latestRun = runs?.[0] ?? null;

  const badgeTone = isRunning
    ? 'running'
    : needsRisk
      ? 'needs_confirmation'
      : hasFailures
        ? 'failed'
        : plan.status;

  const badgeText = isRunning
    ? planStatusLabel(plan)
    : hasFailures && plan.status === 'active'
      ? `连续失败 ${plan.consecutiveFailures} 次`
      : planStatusLabel(plan);

  const code = shortPlanCode(plan.id);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(plan.id);
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1600);
    } catch {
      // Ignore clipboard denial.
    }
  }

  return (
    <SideDrawer
      label={`${plan.name} 计划详情`}
      size="md"
      className="plan-detail-drawer"
      onClose={onClose}
    >
      {({ requestClose }) => (
        <>
          <header className="pdd-header">
            <div className="pdd-topbar">
              <button
                type="button"
                className="pdd-code-btn"
                title={`复制计划 ID：${plan.id}`}
                onClick={() => void copyCode()}
              >
                <span>{code}</span>
                {copiedId ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              </button>

              <div className="pdd-top-controls">
                {total > 1 && index >= 0 && (
                  <div className="pdd-stepper" role="group" aria-label="切换计划">
                    <button
                      type="button"
                      disabled={index <= 0}
                      aria-label="上一个计划"
                      title="上一个计划"
                      onClick={() => onStep(-1)}
                    >
                      <ChevronUp size={13} />
                    </button>
                    <span>{index + 1} / {total}</span>
                    <button
                      type="button"
                      disabled={index >= total - 1}
                      aria-label="下一个计划"
                      title="下一个计划"
                      onClick={() => onStep(1)}
                    >
                      <ChevronDown size={13} />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label="编辑计划"
                  title="编辑计划"
                  onClick={() => requestClose(() => onEdit(plan))}
                >
                  <Pencil size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="关闭计划详情"
                  title="关闭（Esc）"
                  onClick={() => requestClose()}
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            <div className="pdd-title-block">
              <div className="pdd-title-row">
                <IconBadge
                  value={iconValue}
                  presets={PLAN_ICON_PRESETS}
                  size="sm"
                  fallbackIcon={defaultPlanBadgeFallback(plan).icon}
                  fallbackColor={defaultPlanBadgeFallback(plan).color}
                />
                <h2>{plan.name}</h2>
                <span className={`pdd-status-pill is-${badgeTone}`}>{badgeText}</span>
              </div>
              <div className="pdd-subtitle">
                <code className="pdd-cron-inline">{compactExpr}</code>
                <span className="pdd-dot" aria-hidden="true">·</span>
                <span>{scheduleLabel(plan.schedule)}</span>
                <span className="pdd-dot" aria-hidden="true">·</span>
                <span className="pdd-scope-inline">
                  <FolderOpen size={12} aria-hidden="true" />
                  {scopeText}
                </span>
              </div>
            </div>

            <div className="pdd-actions">
              <button
                type="button"
                className={`pdd-btn-primary${isRunning ? ' danger-button' : ''}`}
                disabled={pending}
                onClick={() => void onAction(isRunning ? 'stop' : 'run', plan.activeRunId || plan.id)}
              >
                {isRunning ? <Square size={13} /> : <Play size={13} />}
                <span>{isRunning ? '停止运行' : '立即运行'}</span>
              </button>

              {needsRisk ? (
                <button
                  type="button"
                  className="pdd-btn-secondary is-warning"
                  disabled={pending}
                  onClick={() => void onConfirmRisk(plan)}
                >
                  <ShieldCheck size={13} />
                  <span>确认风险并启用</span>
                </button>
              ) : plan.status !== 'completed' ? (
                <button
                  type="button"
                  className="pdd-btn-secondary"
                  disabled={pending}
                  onClick={() => void onAction(plan.status === 'paused' ? 'resume' : 'pause', plan.id)}
                >
                  {plan.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                  <span>{plan.status === 'paused' ? '恢复调度' : '暂停调度'}</span>
                </button>
              ) : null}

              <button
                type="button"
                className="pdd-btn-secondary"
                onClick={() => requestClose(() => onEdit(plan))}
              >
                <Pencil size={13} />
                <span>编辑</span>
              </button>

              <button
                type="button"
                className="pdd-btn-icon-danger"
                disabled={pending || isRunning}
                title={isRunning ? '请先停止当前运行再删除' : '删除计划'}
                aria-label="删除计划"
                onClick={() => void onDelete(plan)}
              >
                <Trash2 size={14} />
              </button>
            </div>

            <div className="pdd-tabs" role="tablist" aria-label="计划详情标签页">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'overview'}
                onClick={() => setTab('overview')}
              >
                概览
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'runs'}
                onClick={() => setTab('runs')}
              >
                <span>运行记录</span>
                {runs !== null && <span className="pdd-tab-badge">{runs.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'config'}
                onClick={() => setTab('config')}
              >
                指令与目录
              </button>
            </div>
          </header>

          <div className="pdd-body">
            {tab === 'overview' && (
              <div className="pdd-panel" role="tabpanel">
                {(needsRisk || hasFailures || plan.pauseReason) && (
                  <div className={`pdd-alert ${hasFailures ? 'is-error' : 'is-warning'}`} role="status">
                    <div className="pdd-alert-icon" aria-hidden="true">
                      {hasFailures ? <AlertCircle size={15} /> : <AlertTriangle size={15} />}
                    </div>
                    <div className="pdd-alert-copy">
                      <strong>
                        {needsRisk
                          ? '待确认无人值守权限风险'
                          : hasFailures
                            ? `最近已连续失败 ${plan.consecutiveFailures} 次`
                            : '调度已暂停'}
                      </strong>
                      <p>
                        {plan.pauseReason
                          || (latestRun?.status === 'failed' && stripMarkdownPreview(latestRun.detail || latestRun.reportSummary))
                          || '建议打开最近一次运行记录检查具体报错或输出审计。'}
                      </p>
                    </div>
                    {needsRisk ? (
                      <button
                        type="button"
                        className="pdd-alert-btn"
                        disabled={pending}
                        onClick={() => void onConfirmRisk(plan)}
                      >
                        去确认
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="pdd-alert-btn"
                        onClick={() => requestClose(() => onOpenAllRuns(plan.id))}
                      >
                        查看日志
                      </button>
                    )}
                  </div>
                )}

                <section className="pdd-section">
                  <button
                    type="button"
                    className="pdd-section-toggle"
                    aria-expanded={scheduleOpen}
                    onClick={() => setScheduleOpen((v) => !v)}
                  >
                    <span>定时拆解</span>
                    {scheduleOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  {scheduleOpen && (
                    <div className="pdd-cron-matrix" aria-label="定时字段拆解">
                      {matrix.map((cell) => (
                        <div key={cell.label} className="pdd-cron-cell">
                          <span className="pdd-cron-label">{cell.label}</span>
                          <strong className="pdd-cron-val">{cell.value}</strong>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="pdd-section">
                  <button
                    type="button"
                    className="pdd-section-toggle"
                    aria-expanded={detailsOpen}
                    onClick={() => setDetailsOpen((v) => !v)}
                  >
                    <span>详细配置</span>
                    {detailsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  {detailsOpen && (
                    <dl className="pdd-kv-list">
                      <div className="pdd-kv-row">
                        <dt>调度频率</dt>
                        <dd>
                          <strong>{scheduleLabel(plan.schedule)}</strong>
                          {plan.schedule.zone && plan.schedule.zone !== localZone() && (
                            <span className="pdd-kv-muted">{plan.schedule.zone}</span>
                          )}
                        </dd>
                      </div>
                      <div className="pdd-kv-row">
                        <dt>下次执行</dt>
                        <dd>
                          {plan.nextAt !== null ? (
                            <>
                              <strong>{formatFullRunDate(plan.nextAt)}</strong>
                              <span className="pdd-kv-muted">{formatRelativeCountdown(plan.nextAt)}</span>
                            </>
                          ) : (
                            <span className="pdd-kv-muted">
                              {plan.status === 'paused' ? '已暂停' : plan.status === 'completed' ? '已结束' : '待启用'}
                            </span>
                          )}
                        </dd>
                      </div>
                      <div className="pdd-kv-row">
                        <dt>错过策略</dt>
                        <dd>
                          <strong>{plan.misfirePolicy === 'skip' ? '跳过错过' : '合并补跑'}</strong>
                          <span className="pdd-kv-muted">
                            {plan.misfirePolicy === 'skip' ? '设备休眠错过后直接等下次' : '唤醒后最多补跑一次'}
                          </span>
                        </dd>
                      </div>
                      <div className="pdd-kv-row">
                        <dt>归属范围</dt>
                        <dd>
                          <span className="pdd-inline-tag">{scopeText}</span>
                        </dd>
                      </div>
                      <div className="pdd-kv-row">
                        <dt>权限模式</dt>
                        <dd>
                          <span className="pdd-inline-tag">{permissionModeLabel(plan.permissionPolicy?.mode)}</span>
                        </dd>
                      </div>
                      <div className="pdd-kv-row">
                        <dt>固定模型</dt>
                        <dd>
                          {plan.modelRef ? (
                            <code className="pdd-kv-mono">{plan.modelRef}</code>
                          ) : (
                            <span className="pdd-kv-muted">跟随当前默认模型</span>
                          )}
                        </dd>
                      </div>
                      <div className="pdd-kv-row">
                        <dt>归档保留</dt>
                        <dd>
                          <span>
                            最近 {plan.retentionCount} 次 · {plan.retentionDays} 天 · 上限 {plan.retentionMaxMb} MB
                          </span>
                        </dd>
                      </div>
                      {plan.schedule.endDate && (
                        <div className="pdd-kv-row">
                          <dt>截止日期</dt>
                          <dd>
                            <code className="pdd-kv-mono">{plan.schedule.endDate}</code>
                          </dd>
                        </div>
                      )}
                    </dl>
                  )}
                </section>

                <section className="pdd-section">
                  <button
                    type="button"
                    className="pdd-section-toggle"
                    aria-expanded={nextRunsOpen}
                    onClick={() => setNextRunsOpen((v) => !v)}
                  >
                    <span>接下来 {Math.max(1, upcomingRuns.length)} 次执行</span>
                    {nextRunsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  {nextRunsOpen && (
                    upcomingRuns.length > 0 ? (
                      <ol className="pdd-next-runs">
                        {upcomingRuns.map((at, idx) => (
                          <li key={at} className={idx === 0 ? 'is-first' : undefined}>
                            <time dateTime={new Date(at).toISOString()}>{formatFullRunDate(at)}</time>
                            <span>{formatRelativeCountdown(at)}</span>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="pdd-muted-note">
                        <CalendarClock size={14} aria-hidden="true" />
                        <span>当前无后续排期（计划已暂停、待确认或已结束）。</span>
                      </p>
                    )
                  )}
                </section>
              </div>
            )}

            {tab === 'runs' && (
              <div className="pdd-panel" role="tabpanel">
                {runsLoading && runs === null ? (
                  <LoadingState variant="section">正在读取运行记录…</LoadingState>
                ) : !runs?.length ? (
                  <div className="pdd-empty-tab">
                    <History size={22} aria-hidden="true" />
                    <strong>暂无历史运行记录</strong>
                    <p>点击上方「立即运行」或等待到点自动触发后，这里会展示历次执行摘要。</p>
                  </div>
                ) : (
                  <>
                    <ul className="pdd-runs-list">
                      {runs.slice(0, 12).map((run) => {
                        const preview = stripMarkdownPreview(run.reportSummary || run.detail);
                        const duration = formatRunDuration(run.startedAt, run.finishedAt);
                        return (
                          <li key={run.id} className={`pdd-run-item is-${run.status}`}>
                            <button
                              type="button"
                              onClick={() => requestClose(() => onOpenAllRuns(plan.id))}
                            >
                              <div className="pdd-run-item-top">
                                <span className={`plan-state state-${run.status}`}>{runStatus[run.status]}</span>
                                <span className="pdd-run-item-trigger">
                                  {run.trigger === 'manual' ? '手动' : '定时'}
                                </span>
                                <time dateTime={new Date(run.queuedAt).toISOString()}>{stamp(run.queuedAt)}</time>
                                {duration && <span className="pdd-run-item-dur">{duration}</span>}
                              </div>
                              {preview && <p className="pdd-run-item-preview">{preview}</p>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    <button
                      type="button"
                      className="pdd-view-all-btn"
                      onClick={() => requestClose(() => onOpenAllRuns(plan.id))}
                    >
                      <History size={14} />
                      <span>前往运行记录查看完整报告与审计</span>
                    </button>
                  </>
                )}
              </div>
            )}

            {tab === 'config' && (
              <div className="pdd-panel" role="tabpanel">
                <section className="pdd-section">
                  <div className="pdd-section-label">
                    <Terminal size={13} aria-hidden="true" />
                    <span>执行指令（Prompt）</span>
                  </div>
                  <pre className="pdd-prompt-box">{plan.prompt || '（未填写指令内容）'}</pre>
                </section>

                <section className="pdd-section">
                  <div className="pdd-section-label">
                    <FolderOpen size={13} aria-hidden="true" />
                    <span>路径与沙箱目录</span>
                  </div>
                  <dl className="pdd-kv-list">
                    <div className="pdd-kv-row">
                      <dt>工作目录</dt>
                      <dd><code className="pdd-kv-mono">{plan.workdir || '默认托管目录'}</code></dd>
                    </div>
                    <div className="pdd-kv-row">
                      <dt>输出目录</dt>
                      <dd><code className="pdd-kv-mono">{plan.outputDir || '随运行自动归档'}</code></dd>
                    </div>
                    <div className="pdd-kv-row">
                      <dt>附加可读目录</dt>
                      <dd>
                        {plan.readRoots.length > 0 ? (
                          <div className="pdd-path-stack">
                            {plan.readRoots.map((root) => (
                              <code key={root} className="pdd-kv-mono">{root}</code>
                            ))}
                          </div>
                        ) : (
                          <span className="pdd-kv-muted">无额外只读目录</span>
                        )}
                      </dd>
                    </div>
                  </dl>
                </section>

                <button
                  type="button"
                  className="pdd-view-all-btn"
                  onClick={() => requestClose(() => onEdit(plan))}
                >
                  <Pencil size={14} />
                  <span>打开完整编辑器修改配置</span>
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </SideDrawer>
  );
}
