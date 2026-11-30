import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  History,
  LayoutTemplate,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { PlanCalendar } from './PlanCalendar';
import { PlanDayAgenda } from './PlanDayAgenda';
import { PlanEditor } from './PlanEditor';
import { PlanRuns } from './PlanRuns';
import { PlanTemplatesDialog } from './PlanTemplates';
import { localZone, mondayOf, scheduleLabel, timeLabel, weekDays } from './plan-display';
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
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import type { PlanAction, PlanWeek, StudioPlan } from '../../types/plans';
import type { PlansView } from '../../shell/sidebar/AppSidebar';
import { ShellHeader } from '../../shell/layout/ShellLayout';
import type { PiWorkspace } from '../../shell/layout/app-types';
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
  const [revision, setRevision] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Partial<StudioPlan> | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [filter, setFilter] = useState('');
  const [planStatusFilter, setPlanStatusFilter] = useState<PlanStatusFilter>('all');
  const [planScopeFilter, setPlanScopeFilter] = useState<string>('all');
  const [planQuery, setPlanQuery] = useState('');
  const [planPage, setPlanPage] = useState(1);
  const [pending, setPending] = useState(false);
  const confirm = useActionConfirmation();

  useEffect(() => window.piApi.onPlansChanged(() => setRevision((n) => n + 1)), []);
  useEffect(() => {
    if (view !== 'plans') return;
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
      if (view === 'plans') {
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

  useEffect(() => { setMenu(null); setError(''); }, [view]);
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

  function chooseDay(day: string) { setChosenDay(day === today ? null : day); }
  function createPlan() {
    const emptyToday = selected === today && !!plans?.length && entries?.length === 0;
    if (selected <= today && !emptyToday) { setDraft({}); return; }
    const slot = parseIsoDay(selected)!;
    slot.setHours(9, 0, 0, 0);
    const now = Date.now();
    if (slot.getTime() <= now) {
      const lastMinute = slot.setHours(23, 59, 0, 0);
      const nextQuarterHour = (Math.floor(now / 900_000) + 1) * 900_000;
      slot.setTime(lastMinute > now ? Math.min(nextQuarterHour, lastMinute) : nextQuarterHour);
    }
    setDraft({ schedule: { kind: 'once', zone: localZone(), time: timeLabel(slot.getTime()), date: isoDay(slot) } });
  }
  function showHistory(id: string | null) { setFilter(id ?? ''); onViewChange('runs'); }
  async function act(action: PlanAction, id: string) {
    setPending(true); setError('');
    try { await window.piApi.planAction(action, id); }
    catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  async function confirmPlanRisk(plan: StudioPlan) {
    const ok = await confirm.confirm({
      title: `确认计划「${plan.name}」的无人值守风险`,
      description: `${plan.pauseReason || '此计划启用了需要确认的无人值守能力。'}\n确认指纹：${(plan.riskFingerprint || '').slice(0, 12) || '当前配置'}`,
      confirmLabel: '确认风险并启用',
    });
    if (!ok) return;
    setPending(true); setError('');
    try {
      await window.piApi.planConfirmRisk(plan.id, plan.riskFingerprint);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  }
  async function remove(plan: StudioPlan) {
    if (await confirm.confirm({ title: '删除计划', description: `删除「${plan.name}」后将停止安排，已有运行记录会保留。`, confirmLabel: '删除计划', tone: 'danger' })) {
      await act('delete', plan.id);
    }
  }

  return <>
    <ShellHeader className="chat-header main-app-header" onExpandSidebar={onExpandSidebar} />
    <main className="main shell-canvas app-hub-canvas plans-canvas" aria-label={view === 'runs' ? '运行记录' : '计划列表'}>
      <div className="app-hub-scroll settings-content plans-scroll">
        <div className={`app-hub-frame settings-preference-page plans-page${view === 'runs' ? ' is-runs' : ''}`}>
          <SettingsPageHeader
            className="hub-page-header"
            title={view === 'runs' ? '运行记录' : '执行日程'}
            meta={view === 'plans' ? (
              <span className="plan-runtime">
                <span data-ready={!!plans && !loadError}>{loadError ? '调度状态未知' : plans ? '本机运行中' : '正在连接本机'}</span>
                <span title="唤醒或重新启动后，可按各计划的错过策略合并补跑或跳过；超过结束日期的计划会结束。">支持独立计划与项目计划 · 无人值守受白名单与风险指纹保护</span>
              </span>
            ) : (
              <span>查看完整执行报告、产出文件与外部动作审计。</span>
            )}
            actions={view === 'plans' ? (
              <div className="plans-heading-actions" role="group" aria-label="计划操作">
                <button type="button" className="settings-outline" aria-haspopup="dialog" onClick={() => setShowTemplates(true)}>
                  <LayoutTemplate aria-hidden="true" /><span>模板库</span>
                </button>
                <button type="button" className="settings-add-button" aria-haspopup="dialog" onClick={createPlan}>
                  <Plus aria-hidden="true" /><span>新建计划</span>
                </button>
              </div>
            ) : (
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
            )}
          />
        {(loadError || error) && (
          <div role="alert" className="plans-notice">
            {loadError || error}
            {loadError && <button onClick={() => setRevision((n) => n + 1)}>重试</button>}
          </div>
        )}
        {view === 'runs' ? (
          <PlanRuns
            key={selection}
            revision={revision}
            filter={selection}
            workspaceName={workspaceName}
            onStop={(id) => void act('stop', id)}
            onOpen={(run) => { if (run.sessionId) onOpenSession(run.sessionId); }}
            onCreatePlan={() => { onViewChange('plans'); createPlan(); }}
            onBackToPlans={() => onViewChange('plans')}
          />
        ) : !plans ? !loadError && <LoadingState>正在读取计划…</LoadingState> : <>
          <PlanCalendar dates={dates} entries={days} selected={selected} today={today} next={next} onSelect={chooseDay} />
          <PlanDayAgenda
            day={selected}
            today={today}
            entries={entries}
            plans={plans}
            workspaceName={workspaceName}
            onEdit={setDraft}
            onHistory={showHistory}
          />
          {plans.length > 0 && (
            <section className="plan-agenda" aria-label="已创建的计划">
              <div className="plan-list-heading">
                <h2 className="plan-section-label">
                  我的计划 <span>{filteredPlans.length === plans.length ? `${plans.length} 项` : `${filteredPlans.length} / ${plans.length} 项`}</span>
                </h2>
              </div>

              <div className="plans-list-toolbar">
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
                <div className="plans-list-controls">
                  <Select
                    label="按归属筛选"
                    value={planScopeFilter}
                    onChange={setPlanScopeFilter}
                    options={[
                      { value: 'all', label: '全部归属' },
                      { value: 'standalone', label: '仅独立计划' },
                      ...workspaces.map((w) => ({ value: w.cwd, label: w.name, description: w.cwd })),
                    ]}
                  />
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
                </div>
              </div>

              {!paginatedPlans.items.length ? (
                <div className="plans-empty-log">
                  <p>没有符合筛选条件的计划，请调整筛选条件或搜索关键词。</p>
                </div>
              ) : (
                <ul>
                  {paginatedPlans.items.map((plan) => (
                    <li key={plan.id}>
                      <button type="button" className="plan-agenda-name" title="编辑计划" onClick={() => setDraft(plan)}>
                        <strong>{plan.name}</strong>
                        <small>
                          {planScopeLabel(plan, workspaceName)} · {scheduleLabel(plan.schedule)}
                          {plan.schedule.zone !== localZone() && ` · ${plan.schedule.zone}`}
                        </small>
                        <span className="plan-row-meta-tags">
                          <span className="plan-run-chip">{permissionModeLabel(plan.permissionPolicy?.mode)}</span>
                          {plan.modelRef && <span className="plan-run-chip">{plan.modelRef}</span>}
                          {plan.readRoots.length > 0 && <span className="plan-run-chip">+{plan.readRoots.length} 可读目录</span>}
                          {plan.consecutiveFailures > 0 && (
                            <span className="plan-run-chip is-warning">连续失败 {plan.consecutiveFailures} 次</span>
                          )}
                        </span>
                        {plan.pauseReason && (
                          <span className="plan-row-warning">
                            <AlertTriangle size={12} aria-hidden="true" />
                            {plan.pauseReason}
                          </span>
                        )}
                      </button>
                      <span className={`plan-state state-${plan.runStatus ?? plan.status}`}>{planStatusLabel(plan)}</span>
                      <div className="plan-row-actions">
                        {(plan.status === 'needs_confirmation' || plan.needsConfirmation) && (
                          <button
                            type="button"
                            className="plan-confirm-inline"
                            disabled={pending}
                            onClick={() => void confirmPlanRisk(plan)}
                          >
                            <ShieldCheck size={13} />确认风险
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-button"
                          disabled={pending}
                          aria-label={`${plan.activeRunId ? '停止' : '立即运行'} ${plan.name}`}
                          title={plan.activeRunId ? '停止本次运行' : '立即运行'}
                          onClick={() => void act(plan.activeRunId ? 'stop' : 'run', plan.activeRunId || plan.id)}
                        >
                          {plan.activeRunId ? <Square /> : <Play />}
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          disabled={pending}
                          aria-haspopup="menu"
                          aria-label={`${plan.name}的操作`}
                          title="计划操作"
                          onClick={(e) => setMenu({ id: plan.id, anchor: e.currentTarget })}
                        >
                          <Ellipsis />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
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
        </>}
        </div>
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
          { label: '删除计划', icon: Trash2, destructive: true, disabled: !!menuPlan.activeRunId, run: () => void remove(menuPlan) },
        ]}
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
