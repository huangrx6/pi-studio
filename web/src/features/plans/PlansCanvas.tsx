import { changePanelSelection } from '../../shared/lib/studio-transition';
import { PageLoading } from '../../shared/ui/PageLoading';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  CalendarClock,
  Ellipsis,
  Clock3,
  LayoutTemplate,
  Pause,
  Pencil,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Trash2,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconBadge } from '../../shared/ui/IconBadge';
import { compactWorkspaceParent, shortenHomePath } from '../../shared/lib/workspace-path';
import { useToast } from '../../shared/ui/Toast';
import { PlanCalendar } from './PlanCalendar';
import { PlanDetailDrawer } from './PlanDetailDrawer';
import { PlanEditor } from './PlanEditor';
import { PlanRuns } from './PlanRuns';
import { PlanFilters, PlanStageFrame, PlanWorkspaceShell } from './PlansStage';
import { PlanTemplatesDialog } from './PlanTemplates';
import {
  formatRelativeCountdown,
  localZone,
  mondayOf,
  scheduleLabel,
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
  planScopeLabel,
  planStatusLabel,
} from './plans-list-model';
import { ActionMenu } from '../../shared/ui/ActionMenu';
import { addPickerDays, isoDay, parseIsoDay, todayIsoDay } from '../../shared/ui/date-picker';
import { useActionConfirmation } from '../../shared/ui/ConfirmDialog';
import { errorText } from '../../shared/lib/error-text';
import { Select } from '../../shared/ui/Select';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import type { PlanAction, PlanRun, PlanWeek, StudioPlan } from '../../types/plans';
import type { PlansView } from '../../shell/layout/app-shell-config';
import { shortPath } from '../../shell/spatial/boards';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import type { PiWorkspace } from '../../shell/layout/app-types';
import './styles/plans-stage.css';
import './styles/plans-canvas.css';
import './styles/agenda.css';
import './styles/plans.css';
import './styles/runs.css';
import './styles/plans-home.css';
import './styles/plan-cards.css';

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
  const [quickEdit, setQuickEdit] = useState(false);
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

  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    setMenu(null);
    setInspectPlanId(null);
    if (view !== 'runs') setFilter('');
  }, [view]);
  useEffect(() => { setPlanPage(1); }, [planStatusFilter, planScopeFilter, planQuery]);

  const workspaceName = (cwd: string) => workspaces.find((w) => w.cwd === cwd)?.name || shortPath(cwd);
  const next = plans?.find(plan => plan.nextAt !== null);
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

  const attention = plans?.filter(plan => plan.consecutiveFailures > 0 ||
    plan.status === 'needs_confirmation' || plan.needsConfirmation).length ?? 0;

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
    <>
      <button type="button" className="secondary-button" title="模板库" aria-label="模板库" aria-haspopup="dialog" onClick={() => setShowTemplates(true)}>
        <LayoutTemplate aria-hidden="true" /><span>模板库</span>
      </button>
      <button type="button" className="primary-button" aria-haspopup="dialog" onClick={createPlan}>
        <Plus aria-hidden="true" /><span>新建计划</span>
      </button>
    </>
  );

  const isEmptySchedule = view === 'schedule' && plans !== null && plans.length === 0 && !loadError;
  const isEmptyPlans = view === 'plans' && plans !== null && plans.length === 0 && !loadError;

  return <>
    <ShellHeader className="chat-header main-app-header" onExpandSidebar={onExpandSidebar}>
      <span className="main-app-title">{pageTitle}</span>
    </ShellHeader>
    <main className="main shell-canvas plans-canvas" aria-label={pageAria}>
      <div className="plans-scroll" ref={scroll} data-view={view}>
        {view === 'runs' ? (
          <PlanRuns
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
        ) : (!plans || (view === 'schedule' && !week)) && !loadError ? (
          <PageLoading onRetry={() => setRevision(n => n + 1)}>正在读取计划…</PageLoading>
        ) : isEmptySchedule || isEmptyPlans ? (
          <PlanStageFrame title={pageTitle}>
            <FeatureEmptyState heading="h2" scene={isEmptySchedule ? 'schedule' : 'plans'}
              title={isEmptySchedule ? '日程尚空，等待第一笔安排' : '把规律的事，交给时间'}>
              <button type="button" className="primary-button" onClick={createPlan}>
                <Plus aria-hidden="true" />新建计划
              </button>
              <button type="button" className="secondary-button" data-secondary onClick={() => setShowTemplates(true)}>
                <LayoutTemplate aria-hidden="true" />{isEmptySchedule ? '浏览模板库' : '从模板创建'}
              </button>
            </FeatureEmptyState>
          </PlanStageFrame>
        ) : (
          <PlanWorkspaceShell
            title={pageTitle}
            splitLabel={view === 'schedule' ? '日历' : '计划列表'}
            description={view === 'plans' && `已启用 ${planCounts.active} 个计划${attention ? '，' + attention + ' 项需关注' : ''}。`}
            actions={headingActions}
            footer={view === 'schedule' && <>
              <span>{planCounts.active} 个计划已启用</span>
              <span>{localZone()} · 本地时间</span>
            </>}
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
                inspectedId={inspectPlanId}
                workspaceName={workspaceName}
                onSelect={chooseDay}
                onInspectPlan={(plan) => changePanelSelection(inspectPlanId, plan.id, setInspectPlanId)}
                onHistory={showHistory}
                onRunNow={(plan) => void act('run', plan.id)}
                onCreateForDay={(day, hour) => createPlanForDay(day, hour)}
                onOpenAllPlans={() => onViewChange('plans')}
              />
            ) : (
              <section className="plans-manage-section" aria-label="全部计划管理">
                <PlanFilters label="计划" filters={PLAN_STATUS_FILTERS} counts={planCounts}
                  selected={planStatusFilter} onSelect={setPlanStatusFilter} query={planQuery} onQuery={setPlanQuery}
                  placeholder="搜索计划、指令或模型">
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
                </PlanFilters>
                {next && next.nextAt != null && planStatusFilter === 'all' && planScopeFilter === 'all' && !planQuery && (
                  <button type="button" className="plans-next" onClick={() => changePanelSelection(inspectPlanId, next.id, setInspectPlanId)}>
                    <CalendarClock size={17} />
                    <span>下次执行</span>
                    <strong>{next.name}</strong>
                    <time dateTime={new Date(next.nextAt).toISOString()}>{stamp(next.nextAt)}</time>
                    <span>{formatRelativeCountdown(next.nextAt)}</span>
                    <ChevronRight size={14} />
                  </button>
                )}

                {!paginatedPlans.items.length ? (
                  <SettingsEmptyState
                    variant="inline"
                    role="status"
                    scene="search"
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
                      const cadence = scheduleLabel(plan.schedule);
                      const fallbackBadge = defaultPlanBadgeFallback(plan);
                      const statusLabel = plan.consecutiveFailures > 0 && !isRunning && plan.status === 'active'
                        ? `连续失败 ${plan.consecutiveFailures} 次`
                        : planStatusLabel(plan);
                      return (
                        <article key={plan.id} role="listitem" className="plan-ticket-card"
                          data-panel-row="" data-selected={plan.id === inspectPlanId}>
                          <button type="button" className="plan-ticket-head-hit" aria-label={`查看计划 ${plan.name}`}
                            onClick={() => changePanelSelection(inspectPlanId, plan.id, setInspectPlanId)}>
                            <IconBadge value={iconMap[plan.id]} presets={PLAN_ICON_PRESETS} size="md"
                              fallbackIcon={fallbackBadge.icon} fallbackColor={fallbackBadge.color} />
                            <span className="plan-ticket-identity">
                              <strong title={plan.name}>{plan.name}</strong>
                              <span title={plan.projectCwd || scopeText}>{scopeText}</span>
                            </span>
                            <span className={`plan-state state-${tone}`}>{statusLabel}</span>
                            <span className="plan-ticket-prompt" title={plan.pauseReason || plan.prompt}>
                              {plan.pauseReason || plan.prompt || '未填写指令'}
                            </span>
                          </button>
                          <div className="plan-ticket-cta-row">
                            <span className="plan-ticket-time" title={cadence}>
                              <Clock3 size={14} /><span>{cadence}</span>
                            </span>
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
                  icon: menuPlan.status === 'paused' ? Calendar : Pause,
                  run: () => void act(menuPlan.status === 'paused' ? 'resume' : 'pause', menuPlan.id),
                }]),
          { label: '查看运行记录', icon: Clock3, run: () => showHistory(menuPlan.id) },
          { label: '删除计划', icon: Trash2, destructive: true, disabled: !!menuPlan.activeRunId, run: () => void removePlan(menuPlan) },
        ]}
      />
    )}
    {inspectedPlan && (
      <PlanDetailDrawer
        plan={inspectedPlan}
        iconValue={iconMap[inspectedPlan.id]}
        pending={pending}
        revision={revision}
        workspaceName={workspaceName}
        onClose={() => setInspectPlanId(null)}
        onAction={act}
        onConfirmRisk={confirmPlanRisk}
        onEdit={(plan, quick) => { setQuickEdit(!!quick); setDraft(plan); }}
        onDelete={removePlan}
        onOpenAllRuns={(id) => showHistory(id)}
      />
    )}
    {showTemplates && (
      <PlanTemplatesDialog
        editing={!!draft}
        onClose={() => setShowTemplates(false)}
        onSelect={(template) => setDraft(template)}
      />
    )}
    {draft && (
      <PlanEditor
        initial={draft}
        quick={quickEdit}
        workspaces={workspaces}
        currentWorkspace={currentWorkspace}
        onClose={saved => {
          if (saved) setShowTemplates(false);
          setQuickEdit(false);
          setDraft(null);
        }}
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
