import type { StudioPlan } from '../../types/plans';

export type PlanStatusFilter = 'all' | 'active' | 'needs_confirmation' | 'paused' | 'completed';

const ACTIVE_RUN_STATUS_LABELS: Record<'queued' | 'running', string> = {
  queued: '排队中',
  running: '运行中',
};

export const PLAN_STATUS_FILTERS: ReadonlyArray<{ id: PlanStatusFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '已启用' },
  { id: 'needs_confirmation', label: '待确认风险' },
  { id: 'paused', label: '已暂停' },
  { id: 'completed', label: '已结束' },
];

export const DEFAULT_PLANS_PAGE_SIZE = 10;

export function planStatusLabel(plan: Pick<StudioPlan, 'status' | 'runStatus'>): string {
  if (plan.runStatus) return ACTIVE_RUN_STATUS_LABELS[plan.runStatus];
  switch (plan.status) {
    case 'active': return '已启用';
    case 'needs_confirmation': return '待确认风险';
    case 'paused': return '已暂停';
    case 'completed': return '已结束';
    default: return plan.status;
  }
}

export function planScopeLabel(
  plan: Pick<StudioPlan, 'projectCwd' | 'workspace'>,
  workspaceName: (cwd: string) => string,
): string {
  if (!plan.projectCwd) return '独立计划';
  return workspaceName(plan.projectCwd);
}

export function permissionModeLabel(mode?: string): string {
  if (mode === 'workspace') return '工作区模式';
  if (mode === 'custom') return '自定义权限';
  return '安全模式';
}

export function countPlanStatuses(plans: readonly StudioPlan[]): Record<PlanStatusFilter, number> {
  const counts: Record<PlanStatusFilter, number> = {
    all: plans.length,
    active: 0,
    needs_confirmation: 0,
    paused: 0,
    completed: 0,
  };
  for (const plan of plans) {
    if (plan.status in counts) {
      counts[plan.status as Exclude<PlanStatusFilter, 'all'>] += 1;
    }
  }
  return counts;
}

export function filterPlans(
  plans: readonly StudioPlan[],
  {
    statusFilter = 'all',
    scopeFilter = 'all',
    query = '',
    workspaceName,
  }: {
    statusFilter?: PlanStatusFilter;
    scopeFilter?: 'all' | 'standalone' | string;
    query?: string;
    workspaceName?: (cwd: string) => string;
  } = {},
): StudioPlan[] {
  const needle = query.trim().toLowerCase();
  return plans.filter((plan) => {
    if (statusFilter !== 'all' && plan.status !== statusFilter) return false;
    if (scopeFilter === 'standalone' && plan.projectCwd !== null) return false;
    if (scopeFilter !== 'all' && scopeFilter !== 'standalone' && plan.projectCwd !== scopeFilter) return false;
    if (!needle) return true;
    const scopeText = plan.projectCwd ? (workspaceName?.(plan.projectCwd) || plan.projectCwd) : '独立计划';
    const haystack = [
      plan.name,
      plan.prompt,
      plan.modelRef,
      scopeText,
      plan.pauseReason,
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export function paginatePlans<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize = DEFAULT_PLANS_PAGE_SIZE,
): { items: T[]; page: number; totalPages: number; total: number } {
  const safeSize = Math.max(1, Math.floor(pageSize) || DEFAULT_PLANS_PAGE_SIZE);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const page = Math.max(1, Math.min(totalPages, Math.floor(requestedPage) || 1));
  const start = (page - 1) * safeSize;
  return {
    items: items.slice(start, start + safeSize),
    page,
    totalPages,
    total,
  };
}
