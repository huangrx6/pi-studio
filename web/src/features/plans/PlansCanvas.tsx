import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Ellipsis,
  FileText,
  History,
  LayoutTemplate,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { IconBadge } from '../../shared/ui/IconBadge';
import { compactWorkspaceParent, shortenHomePath } from '../../shared/lib/workspace-path';
import { useToast } from '../../shared/ui/Toast';
import { PlanCalendar } from './PlanCalendar';
import { PlanDetailDrawer } from './PlanDetailDrawer';
import { PlanEditor } from './PlanEditor';
import { PlanRuns } from './PlanRuns';
import { PlanHeroSculpture, PlanStageFrame, PlanWorkspaceShell } from './PlansStage';
import { PlanTemplatesDialog } from './PlanTemplates';
import {
  formatRelativeCountdown,
  localZone,
  mondayOf,
  scheduleHeroParts,
  stamp,
  timeLabel,
  weekDays,
} from './plan-display';
import {
  defaultPlanBadgeFallback,
  deletePlanIcon,
  PLAN_ICON_PRESETS,
  usePlanIconMap,
} from './plan-icons';
import {
  PLAN_STATUS_FILTERS,
  type PlanStatusFilter,
  countPlanStatuses,
  filterPlans,
  paginatePlans,
  permissionModeLabel,
  planScopeLabel,
  planStatusLabel,
} from './plans-list-model';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { addPickerDays, isoDay, parseIsoDay, todayIsoDay } from '../../shared/ui/date-picker';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { FilterEmptyBadge } from '../../shared/settings/SettingsEmptyVisuals';
import type { PlanAction, PlanRun, PlanWeek, StudioPlan } from '../../types/plans';
import type { PlansView } from '../../shell/sidebar/AppSidebar';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import type { PiWorkspace } from '../../shell/layout/app-types';
import './styles/plans-stage.css';
import './styles/plans-canvas.css';
import './styles/agenda.css';
import './styles/plans.css';
import './styles/runs.css';
import './styles/plans-home.css';

export function PlansCanvas({ view, onViewChange, workspaces, currentWorkspace, onReloadProjects, onOpenSession, onExpandSidebar }: {
  view: PlansView; onViewChange: (view: PlansView) => void;
  workspaces: PiWorkspace[]; currentWorkspace: string; onReloadProjects: () => Promise<void>;
  onOpenSession: (id: string) => void; onExpandSidebar?: () => void;
}) {
  const [plans, setPlans] = useState<StudioPlan[] | null>(null);
  const [week, setWeek] = useState<{ monday: string; days: PlanWeek['days'] } | null>(null);
  const [today, setToday] = useState(todayIsoDay);
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  const selected = chosenDay ?? today;
  const monday = mondayOf(selected);
  const dates = useMemo(() => weekDays(monday), [monday]);
  const toast = useToast();
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState<Partial<StudioPlan> | null>(null);
  const [inspectPlanId, setInspectPlanId] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [filter, setFilter] = useState('');
  const [planStatusFilter, setPlanStatusFilter] = useState<PlanStatusFilter>('all');
  const [planScopeFilter, setPlanScopeFilter] = useState<string>('all');
  const [planQuery, setPlanQuery] = useState('');
  const [planPage, setPlanPage] = useState(1);
  const [pending, setPending] = useState(false);
  const iconMap = usePlanIconMap();
  const confirm = useActionConfirmation();

  useEffect(() => window.piApi.onPlansChanged(() => setRevision((n) => n + 1)), []);
  useEffect(() => {
    if (view !== 'schedule') return;
    let timer: number;
    function syncDate() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      setToday(todayIsoDay());
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(syncDate, midnight.getTime() - now.getTime());
    }
    syncDate();
    document.addEventListener('visibilitychange', syncDate);
    window.addEventListener('focus', syncDate);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', syncDate);
      window.removeEventListener('focus', syncDate);
    };
  }, [view]);

  useEffect(() => {
    let active = true;
    async function load() {
      if (view === 'schedule') {
        const boundaries = [...dates, addPickerDays(monday, 7)].map((day) => parseIsoDay(day)!.setHours(0, 0, 0, 0));
        const result = await window.piApi.planWeek(boundaries);
        if (!active) return;
        setWeek({ monday, days: result.days });
        setPlans(result.plans);
      } else {
        const result = await window.piApi.planList();
        if (!active) return;
        setPlans(result);
      }
      setLoadError('');
    }
    void load().catch((cause) => { if (active) setLoadError(errorText(cause)); });
    return () => { active = false; };
  }, [revision, view, monday, dates, today]);

  useEffect(() => { setMenu(null); }, [view]);
  useEffect(() => { setPlanPage(1); }, [planStatusFilter, planScopeFilter, planQuery]);

  const workspaceName = (cwd: string) => workspaces.find((w) => w.cwd === cwd)?.name || cwd;
  const next = plans?.find((plan) => plan.nextAt !== null);
  const days = week?.monday === monday ? week.days : undefined;
  const entries = days?.[dates.indexOf(selected)];
  const menuPlan = plans?.find((plan) => plan.id === menu?.id);
  const selection = plans?.some((plan) => plan.id === filter) ? filter : '';

  const planCounts = useMemo(() => countPlanStatuses(plans || []), [plans]);
  const filteredPlans = useMemo(
    () => filterPlans(plans || [], {
      statusFilter: planStatusFilter,
      scopeFilter: planScopeFilter,
      query: planQuery,
      workspaceName,
    }),
    [plans, planStatusFilter, planScopeFilter, planQuery, workspaces],
  );
  const paginatedPlans = useMemo(() => paginatePlans(filteredPlans, planPage), [filteredPlans, planPage]);
  const inspectPool = useMemo(
    () => (view === 'plans' ? filteredPlans : (plans || [])),
    [view, filteredPlans, plans],
  );
  const inspectIndex = inspectPlanId ? inspectPool.findIndex((item) => item.id === inspectPlanId) : -1;
  const inspectedPlan = inspectIndex >= 0
    ? inspectPool[inspectIndex]
    : inspectPlanId
      ? (plans || []).find((item) => item.id === inspectPlanId) || null
      : null;

  const plansMetrics = useMemo(() => {
    const list = plans || [];
    const total = list.length;
    const active = list.filter((p) => p.status === 'active').length;
    const running = list.filter((p) => !!p.activeRunId).length;
    const attention = list.filter(
      (p) => p.consecutiveFailures > 0 || p.status === 'needs_confirmation' || !!p.needsConfirmation,
    ).length;
    const activePct = total > 0 ? Math.round((active / total) * 100) : 0;
    return { total, active, running, attention, activePct };
  }, [plans]);

  function chooseDay(day: string) { setChosenDay(day === today ? null : day); }
  function createPlanForDay(targetDay?: string, targetHour?: number) {
    const dayStr = targetDay || selected;
    const emptyToday = view === 'schedule' && dayStr === today && !!plans?.length && entries?.length === 0;
    if (!targetDay && (view !== 'schedule' || (dayStr <= today && !emptyToday))) { setDraft({}); return; }
    const slot = parseIsoDay(dayStr)!;
    slot.setHours(targetHour ?? 9, 0, 0, 0);
    const now = Date.now();
    if (slot.getTime() <= now) {
      const lastMinute = slot.setHours(23, 59, 0, 0);
      const nextQuarterHour = (Math.floor(now / 900_000) + 1) * 900_000;
      slot.setTime(lastMinute > now ? Math.min(nextQuarterHour, lastMinute) : nextQuarterHour);
    }
    setDraft({ schedule: { kind: 'once', zone: localZone(), time: timeLabel(slot.getTime()), date: isoDay(slot) } });
  }
  function createPlan() {
    createPlanForDay();
  }
  function showHistory(id: string | null) { setFilter(id ?? ''); onViewChange('runs'); }
  async function act(action: PlanAction, id: string) {
    setPending(true);
    try { await window.piApi.planAction(action, id); }
    catch (cause) { toast.error(cause); }
    finally { setPending(false); }
  }
  async function confirmPlanRisk(plan: StudioPlan) {
    const ok = await confirm.confirm({
      title: `确认计划「${plan.name}」的无人值守风险`,
      description: `${plan.pauseReason || '此计划启用了需要确认的无人值守能力。'}\n确认指纹：${(plan.riskFingerprint || '').slice(0, 12) || '当前配置'}`,
      confirmLabel: '确认风险并启用',
    });
    if (!ok) return;
    setPending(true);
    try {
      await window.piApi.planConfirmRisk(plan.id, plan.riskFingerprint);
      toast.success('已确认风险并启用计划');
    } catch (cause) {
      toast.error(cause);
    } finally {
      setPending(false);
    }
  }
  async function removePlan(plan: StudioPlan) {
    if (await confirm.confirm({
      title: '删除计划',
      description: `删除「${plan.name}」后将停止后续安排，已有运行记录会保留。`,
      confirmLabel: '删除计划',
      tone: 'danger',
    })) {
      await act('delete', plan.id);
      void deletePlanIcon(plan.id);
      setInspectPlanId((prev) => (prev === plan.id ? null : prev));
    }
  }
  async function removeRun(run: PlanRun): Promise<boolean> {
    const ok = await confirm.confirm({
      title: '删除运行记录',
      description: `删除「${run.name}」的本次运行记录及托管报告归档？自定义输出目录中的用户文件不会被删除。`,
      confirmLabel: '删除记录',
      tone: 'danger',
    });
    if (!ok) return false;
    setPending(true);
    try {
      await window.piApi.planAction('delete-run', run.id);
      toast.success('已删除运行记录');
      return true;
    } catch (cause) {
      toast.error(cause);
      return false;
    } finally {
      setPending(false);
    }
  }

  const pageTitle = view === 'schedule' ? '执行日程' : view === 'plans' ? '全部计划' : '运行记录';
  const pageAria = pageTitle;

  const headingActions = view === 'runs' ? (
    <div className="plans-runs-filter-select">
      <Select label="筛选计划" value={selection} onChange={setFilter} options={[
        { value: '', label: '所有计划' },
        ...(plans || []).map((plan) => ({
          value: plan.id,
          label: plan.name,
          description: planScopeLabel(plan, workspaceName),
        })),
      ]} />
    </div>
  ) : (
    <div className="plans-heading-actions" role="group" aria-label="计划操作">
      <button type="button" className="ps-cta-glass is-sm" aria-haspopup="dialog" onClick={() => setShowTemplates(true)}>
        <LayoutTemplate aria-hidden="true" /><span>模板库</span>
      </button>
      <button type="button" className="ps-cta-primary is-sm" aria-haspopup="dialog" onClick={createPlan}>
        <Plus aria-hidden="true" /><span>新建计划</span>
      </button>
    </div>
  );

  const isEmptySchedule = view === 'schedule' && plans !== null && plans.length === 0 && !loadError;
  const isEmptyPlans = view === 'plans' && plans !== null && plans.length === 0 && !loadError;

  return <>
    <ShellHeader className="chat-header main-app-header" onExpandSidebar={onExpandSidebar}>
      <span className="main-app-title">{pageTitle}</span>
    </ShellHeader>
    <main className="main shell-canvas plans-canvas" aria-label={pageAria}>
      <div className="plans-scroll">
        {view === 'runs' ? (
          <PlanRuns
            key={selection}
            revision={revision}
            filter={selection}
            filterControl={headingActions}
            loadError={loadError}
            onRetryLoad={() => setRevision((n) => n + 1)}
            workspaceName={workspaceName}
            onStop={(id) => void act('stop', id)}
            onDelete={removeRun}
            onOpen={(run) => { if (run.sessionId) onOpenSession(run.sessionId); }}
            onCreatePlan={() => { onViewChange('plans'); createPlan(); }}
            onBackToPlans={() => onViewChange('schedule')}
          />
        ) : !plans && !loadError ? (
          <div className="plans-loading-center">
            <LoadingState variant="section">正在读取计划…</LoadingState>
          </div>
        ) : isEmptySchedule ? (
          <PlanStageFrame
            sectionLabel="执行日程 · 本机定时引擎运行中"
            ready
            badgeText="支持唤醒合并补跑 · 到期自动结束"
            footLeft={
              <>
                <Clock aria-hidden="true" />
                <span>支持单次、间隔、每日、工作日与每月灵活排期</span>
              </>
            }
            footRight={<span>每次自动执行独立归档 Markdown 报告</span>}
          >
            <section className="ps-empty-centered">
              <PlanHeroSculpture art="schedule" />
              <div className="ps-empty-copy">
                <h1 className="ps-stage-title">让周期工作按时自动运转</h1>
                <p className="ps-stage-sub">
                  设置一次规则，由本机引擎按周排程自动执行，并在唤醒后智能补跑与生成完整报告
                </p>
              </div>
              <div className="ps-stage-actions">
                <button type="button" className="ps-cta-primary" onClick={createPlan}>
                  <Plus aria-hidden="true" />
                  <span>新建计划</span>
                  <ArrowRight aria-hidden="true" />
                </button>
                <button type="button" className="ps-cta-glass" onClick={() => setShowTemplates(true)}>
                  <LayoutTemplate aria-hidden="true" />
                  <span>浏览模板库</span>
                </button>
              </div>
            </section>
          </PlanStageFrame>
        ) : isEmptyPlans ? (
          <PlanStageFrame
            sectionLabel="全部计划 · 自动化任务编排"
            ready
            badgeText="权限白名单隔离 · 固定模型执行"
            footLeft={
              <>
                <ShieldCheck aria-hidden="true" />
                <span>无人值守任务支持独立只读目录与敏感动作审计</span>
              </>
            }
            footRight={<span>可随时暂停、单次试跑或查看未来 5 次排期</span>}
          >
            <section className="ps-empty-gallery">
              <div className="ps-empty-gallery-copy">
                <span className="ps-eyebrow-pill">
                  <Sparkles aria-hidden="true" />
                  <span>无人值守自动化工作流</span>
                </span>
                <h1 className="ps-stage-title">把重复任务沉淀为可审计的定时计划</h1>
                <p className="ps-stage-sub">
                  支持独立计划与绑定项目工作区，精确控制模型、权限边界与报告保留策略。
                </p>
                <ul className="ps-capability-list">
                  <li>
                    <Clock aria-hidden="true" />
                    <span>5 维度定时规则，可视化查看接下来 5 次运行倒计时</span>
                  </li>
                  <li>
                    <ShieldCheck aria-hidden="true" />
                    <span>安全模式 / 工作区 / 自定义权限白名单，越权动作自动拦截</span>
                  </li>
                  <li>
                    <FileText aria-hidden="true" />
                    <span>每次执行自动生成 Markdown 报告、产出文件清单与审计日志</span>
                  </li>
                </ul>
                <div className="ps-stage-actions">
                  <button type="button" className="ps-cta-primary" onClick={createPlan}>
                    <Plus aria-hidden="true" />
                    <span>新建计划</span>
                    <ArrowRight aria-hidden="true" />
                  </button>
                  <button type="button" className="ps-cta-glass" onClick={() => setShowTemplates(true)}>
                    <LayoutTemplate aria-hidden="true" />
                    <span>从模板快速创建</span>
                  </button>
                </div>
              </div>

              <div className="ps-empty-gallery-visual">
                <PlanHeroSculpture art="plans" />
                <div className="ps-rule-chips" aria-hidden="true">
                  <code>09:00 · 工作日</code>
                  <code>*/30m · 巡检</code>
                  <code>月末 · 汇总</code>
                </div>
              </div>
            </section>
          </PlanStageFrame>
        ) : (
          <PlanWorkspaceShell
            art={view === 'schedule' ? 'schedule' : 'plans'}
            title={pageTitle}
            count={plans?.length ?? 0}
            statusPill={
              view === 'schedule' ? (
                <span className={`ps-live-pill${plans && !loadError ? ' is-ready' : ''}`}>
                  {loadError ? '调度状态未知' : '本机运行中'}
                </span>
              ) : undefined
            }
            subtitle={
              view === 'schedule'
                ? '按周查看即将执行与当日完成的计划安排，点击任意项查看定时拆解与最近报告'
                : '统一管理独立与项目定时计划、无人值守权限白名单与固定模型'
            }
            actions={headingActions}
            footer={
              <>
                <span>
                  共 {plans?.length ?? 0} 个计划 · {plansMetrics.active} 个已启用
                  {plansMetrics.running > 0 ? ` · ${plansMetrics.running} 个运行中` : ''}
                </span>
                <span>点击任意计划卡片打开侧滑详情抽屉，查看 5 列定时拆解与接下来 5 次排期</span>
              </>
            }
          >
            {loadError && (
              <div role="alert" className="plans-notice">
                {loadError}
                <button onClick={() => setRevision((n) => n + 1)}>重试</button>
              </div>
            )}

            {view === 'schedule' ? (
              <PlanCalendar
                dates={dates}
                entries={days}
                plans={plans || []}
                selected={selected}
                today={today}
                next={next}
                workspaceName={workspaceName}
                onSelect={chooseDay}
                onInspectPlan={(plan) => setInspectPlanId(plan.id)}
                onHistory={showHistory}
                onRunNow={(plan) => void act('run', plan.id)}
                onCreateForDay={(day, hour) => createPlanForDay(day, hour)}
                onOpenAllPlans={() => onViewChange('plans')}
              />
            ) : (
              <section className="plans-manage-section" aria-label="全部计划管理">
                <section className="plans-metrics-strip" aria-label="计划运行概览">
                  <div className="plans-metric-card">
                    <div className="plans-metric-top">
                      <span>活跃调度</span>
                      <span className="plans-metric-pill is-accent">{plansMetrics.activePct}%</span>
                    </div>
                    <div className="plans-metric-value-row">
                      <strong>{plansMetrics.active}</strong>
                      <span>/ {plansMetrics.total} 个计划{plansMetrics.running > 0 ? ` · ${plansMetrics.running} 运行中` : ''}</span>
                    </div>
                    <div className="plans-metric-bar" aria-hidden="true">
                      <span style={{ width: `${plansMetrics.activePct}%` }} />
                    </div>
                  </div>

                  <div className={`plans-metric-card${plansMetrics.attention > 0 ? ' is-attention' : ''}`}>
                    <div className="plans-metric-top">
                      <span>健康监控</span>
                      <span className={`plans-metric-pill ${plansMetrics.attention > 0 ? 'is-warning' : 'is-success'}`}>
                        {plansMetrics.attention > 0 ? '需关注' : '运行正常'}
                      </span>
                    </div>
                    <div className="plans-metric-value-row">
                      <strong>{plansMetrics.attention}</strong>
                      <span>{plansMetrics.attention > 0 ? '项连续失败或待确认风险' : '无异常与风险挂起'}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    className="plans-metric-card is-interactive"
                    disabled={!next}
                    onClick={() => { if (next) setInspectPlanId(next.id); }}
                  >
                    <div className="plans-metric-top">
                      <span>即将执行</span>
                      {next?.nextAt != null && (
                        <span className="plans-metric-pill">
                          <Clock size={11} aria-hidden="true" />
                          {formatRelativeCountdown(next.nextAt)}
                        </span>
                      )}
                    </div>
                    {next && next.nextAt != null ? (
                      <div className="plans-metric-next-row">
                        <strong>{next.name}</strong>
                        <span>{stamp(next.nextAt)}</span>
                      </div>
                    ) : (
                      <div className="plans-metric-value-row">
                        <strong>—</strong>
                        <span>暂无待执行排期</span>
                      </div>
                    )}
                  </button>
                </section>

                <div className="plans-manage-toolbar">
                  <div className="plans-toolbar-search-row">
                    <div className="plan-runs-search">
                      <Search aria-hidden="true" />
                      <input
                        type="search"
                        value={planQuery}
                        onChange={(e) => setPlanQuery(e.target.value)}
                        placeholder="搜索计划名、指令或模型…"
                        aria-label="搜索计划"
                      />
                      {planQuery && (
                        <button
                          type="button"
                          className="plan-runs-search-clear"
                          aria-label="清空搜索"
                          onClick={() => setPlanQuery('')}
                        >
                          <X size={13} />
                        </button>
                      )}
                    </div>
                    <div className="plans-scope-select">
                      <Select
                        label="按归属筛选"
                        value={planScopeFilter}
                        onChange={setPlanScopeFilter}
                        options={[
                          { value: 'all', label: '全部归属' },
                          { value: 'standalone', label: '仅独立计划' },
                          ...workspaces.map((w) => ({
                            value: w.cwd,
                            label: w.name,
                            description: compactWorkspaceParent(w.cwd, w.name, workspaces) || undefined,
                            title: shortenHomePath(w.cwd),
                          })),
                        ]}
                      />
                    </div>
                  </div>

                  <div className="plan-runs-pills" role="group" aria-label="按计划状态筛选">
                    {PLAN_STATUS_FILTERS.map((item) => {
                      const count = planCounts[item.id];
                      const isWarning = item.id === 'needs_confirmation' && count > 0;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`plan-runs-pill${isWarning ? ' is-warning' : ''}`}
                          aria-pressed={planStatusFilter === item.id}
                          onClick={() => setPlanStatusFilter(item.id)}
                        >
                          <span>{item.label}</span>
                          <span className="plan-runs-pill-count">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {!paginatedPlans.items.length ? (
                  <SettingsEmptyState
                    variant="inline"
                    role="status"
                    visual={<FilterEmptyBadge />}
                    title="暂无匹配计划"
                    description="可调整上方状态或搜索条件。"
                  />
                ) : (
                  <div className="plans-card-grid" role="list" aria-label="计划卡片列表">
                    {paginatedPlans.items.map((plan) => {
                      const needsRisk = plan.status === 'needs_confirmation' || !!plan.needsConfirmation;
                      const tone = plan.runStatus
                        ? plan.runStatus
                        : needsRisk
                          ? 'needs_confirmation'
                          : plan.consecutiveFailures > 0
                            ? 'failed'
                            : plan.status;
                      const isRunning = !!plan.activeRunId;
                      const scopeText = planScopeLabel(plan, workspaceName);
                      const heroTime = scheduleHeroParts(plan.schedule);
                      const fallbackBadge = defaultPlanBadgeFallback(plan);
                      const statusLabel = plan.consecutiveFailures > 0 && !isRunning && plan.status === 'active'
                        ? `连续失败 ${plan.consecutiveFailures} 次`
                        : planStatusLabel(plan);
                      return (
                        <article key={plan.id} role="listitem" className={`plan-ticket-card is-${tone}`}>
                          <div className="plan-ticket-wash" aria-hidden="true" />

                          <div className="plan-ticket-inner">
                            <button
                              type="button"
                              className="plan-ticket-head-hit"
                              title="查看计划详情、定时拆解与接下来 5 次运行"
                              onClick={() => setInspectPlanId(plan.id)}
                            >
                              <div className="plan-ticket-top">
                                <IconBadge
                                  value={iconMap[plan.id]}
                                  presets={PLAN_ICON_PRESETS}
                                  size="md"
                                  fallbackIcon={fallbackBadge.icon}
                                  fallbackColor={fallbackBadge.color}
                                />
                                <span className={`plan-ticket-status is-${tone}`}>
                                  <i aria-hidden="true" />
                                  <span>{statusLabel}</span>
                                </span>
                              </div>

                              <div className="plan-ticket-identity">
                                <strong>{plan.name}</strong>
                                <p>{scopeText}{plan.prompt ? ` · ${plan.prompt.replace(/\s+/g, ' ').trim()}` : ''}</p>
                              </div>

                              <div className="plan-ticket-hero">
                                <span className="plan-ticket-time">{heroTime.primary}</span>
                                <span className="plan-ticket-cadence">{heroTime.suffix}</span>
                              </div>
                            </button>

                            <div className="plan-ticket-cta-row">
                              {needsRisk ? (
                                <button
                                  type="button"
                                  className="plan-ticket-cta is-warning"
                                  disabled={pending}
                                  onClick={() => void confirmPlanRisk(plan)}
                                >
                                  <ShieldCheck size={14} aria-hidden="true" />
                                  <span>确认风险并启用</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className={`plan-ticket-cta${isRunning ? ' is-stop' : ''}`}
                                  disabled={pending}
                                  aria-label={`${isRunning ? '停止' : '立即运行'} ${plan.name}`}
                                  onClick={() => void act(isRunning ? 'stop' : 'run', plan.activeRunId || plan.id)}
                                >
                                  {isRunning ? <Square size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
                                  <span>{isRunning ? '停止当前运行' : '立即运行'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                className="plan-ticket-more"
                                disabled={pending}
                                aria-haspopup="menu"
                                aria-label={`${plan.name}的操作`}
                                title="更多操作"
                                onClick={(e) => setMenu({ id: plan.id, anchor: e.currentTarget })}
                              >
                                <Ellipsis size={15} />
                              </button>
                            </div>

                            <div className="plan-ticket-perforation" aria-hidden="true" />

                            <button
                              type="button"
                              className="plan-ticket-specs"
                              onClick={() => setInspectPlanId(plan.id)}
                            >
                              <span className="plan-ticket-specs-heading">调度规格</span>
                              <ul>
                                <li>
                                  <span className="plan-spec-check" aria-hidden="true"><Check size={10} /></span>
                                  <span>
                                    {plan.nextAt !== null
                                      ? `下次执行：${stamp(plan.nextAt)}（${formatRelativeCountdown(plan.nextAt)}）`
                                      : plan.status === 'paused'
                                        ? '下次执行：调度已暂停'
                                        : plan.status === 'completed'
                                          ? '下次执行：已完成全部排期'
                                          : '下次执行：待确认后启动'}
                                  </span>
                                </li>
                                <li>
                                  <span className="plan-spec-check" aria-hidden="true"><Check size={10} /></span>
                                  <span>
                                    权限：{permissionModeLabel(plan.permissionPolicy?.mode)}
                                    {plan.readRoots.length > 0 ? ` · +${plan.readRoots.length} 可读目录` : ''}
                                  </span>
                                </li>
                                <li>
                                  <span className="plan-spec-check" aria-hidden="true"><Check size={10} /></span>
                                  <span>
                                    {plan.modelRef ? `模型：${plan.modelRef}` : '模型：跟随当前默认模型'}
                                    {' · '}
                                    {plan.misfirePolicy === 'skip' ? '错过跳过' : '唤醒补跑'}
                                  </span>
                                </li>
                              </ul>
                              {plan.pauseReason && (
                                <span className="plan-row-warning">
                                  <AlertTriangle size={12} aria-hidden="true" />
                                  <span>{plan.pauseReason}</span>
                                </span>
                              )}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}

                {paginatedPlans.totalPages > 1 && (
                  <div className="plan-pagination">
                    <button type="button" disabled={paginatedPlans.page <= 1} onClick={() => setPlanPage((p) => Math.max(1, p - 1))}>
                      <ChevronLeft />上一页
                    </button>
                    <span>第 {paginatedPlans.page} / {paginatedPlans.totalPages} 页</span>
                    <button type="button" disabled={paginatedPlans.page >= paginatedPlans.totalPages} onClick={() => setPlanPage((p) => Math.min(paginatedPlans.totalPages, p + 1))}>
                      下一页<ChevronRight />
                    </button>
                  </div>
                )}
              </section>
            )}
          </PlanWorkspaceShell>
        )}
      </div>
    </main>
    {menu && menuPlan && (
      <ActionMenu
        anchor={menu.anchor}
        placement="below"
        align="end"
        onClose={() => setMenu(null)}
        items={[
          { label: '编辑计划', icon: Pencil, run: () => setDraft(menuPlan) },
          ...((menuPlan.status === 'needs_confirmation' || menuPlan.needsConfirmation)
            ? [{ label: '确认风险并启用', icon: ShieldCheck, run: () => void confirmPlanRisk(menuPlan) }]
            : menuPlan.status === 'completed'
              ? []
              : [{
                  label: menuPlan.status === 'paused' ? '恢复计划' : '暂停计划',
                  icon: menuPlan.status === 'paused' ? CalendarDays : Pause,
                  run: () => void act(menuPlan.status === 'paused' ? 'resume' : 'pause', menuPlan.id),
                }]),
          { label: '查看运行记录', icon: History, run: () => showHistory(menuPlan.id) },
          { label: '删除计划', icon: Trash2, destructive: true, disabled: !!menuPlan.activeRunId, run: () => void removePlan(menuPlan) },
        ]}
      />
    )}
    {inspectedPlan && (
      <PlanDetailDrawer
        plan={inspectedPlan}
        iconValue={iconMap[inspectedPlan.id]}
        index={inspectIndex}
        total={inspectPool.length}
        pending={pending}
        revision={revision}
        workspaceName={workspaceName}
        onClose={() => setInspectPlanId(null)}
        onStep={(delta) => {
          const nextIdx = inspectIndex + delta;
          if (nextIdx >= 0 && nextIdx < inspectPool.length) {
            setInspectPlanId(inspectPool[nextIdx].id);
          }
        }}
        onAction={act}
        onConfirmRisk={confirmPlanRisk}
        onEdit={(plan) => setDraft(plan)}
        onDelete={removePlan}
        onOpenAllRuns={(id) => showHistory(id)}
      />
    )}
    {showTemplates && (
      <PlanTemplatesDialog
        onClose={() => setShowTemplates(false)}
        onSelect={(template) => setDraft(template)}
      />
    )}
    {draft && (
      <PlanEditor
        initial={draft}
        workspaces={workspaces}
        currentWorkspace={currentWorkspace}
        onClose={() => setDraft(null)}
        onChooseWorkspace={async () => {
          const cwd = await window.piApi.chooseWorkspace();
          if (cwd) await onReloadProjects();
          return cwd;
        }}
      />
    )}
    {confirm.dialog}
  </>;
}
