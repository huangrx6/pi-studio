import type { PlanRun, PlanRunActionRecord } from '../../types/plans';

export type PlanRunStatusFilter = 'all' | 'needs_review' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export const RUN_STATUS_FILTERS: ReadonlyArray<{ id: PlanRunStatusFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'needs_review', label: '待核对' },
  { id: 'running', label: '进行中' },
  { id: 'succeeded', label: '已完成' },
  { id: 'failed', label: '失败' },
  { id: 'cancelled', label: '已停止' },
];

export function matchesRunStatusFilter(run: Pick<PlanRun, 'status'>, filter: PlanRunStatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'running') return run.status === 'running' || run.status === 'queued';
  return run.status === filter;
}

export function countRunStatuses(items: readonly PlanRun[]): Record<PlanRunStatusFilter, number> {
  const counts: Record<PlanRunStatusFilter, number> = {
    all: items.length,
    needs_review: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const run of items) {
    if (run.status === 'running' || run.status === 'queued') {
      counts.running += 1;
    } else if (run.status in counts) {
      counts[run.status as Exclude<PlanRunStatusFilter, 'all' | 'running'>] += 1;
    }
  }
  return counts;
}

export function filterPlanRuns(
  items: readonly PlanRun[],
  {
    statusFilter = 'all',
    query = '',
    workspaceName,
  }: {
    statusFilter?: PlanRunStatusFilter;
    query?: string;
    workspaceName?: (cwd: string) => string;
  } = {},
): PlanRun[] {
  const needle = query.trim().toLowerCase();
  return items.filter((run) => {
    if (!matchesRunStatusFilter(run, statusFilter)) return false;
    if (!needle) return true;
    const projectLabel = run.projectCwd ? (workspaceName?.(run.projectCwd) || run.projectCwd) : '独立计划';
    const haystack = [
      run.name,
      run.reportSummary,
      run.detail,
      run.modelRef,
      projectLabel,
      run.workdir,
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export function formatRunDuration(startedAt: number | null, finishedAt: number | null, now = Date.now()): string {
  if (startedAt === null || !Number.isFinite(startedAt)) return '';
  const end = finishedAt !== null && Number.isFinite(finishedAt) ? finishedAt : now;
  const elapsedMs = Math.max(0, end - startedAt);
  const totalSeconds = Math.floor(elapsedMs / 1000);
  if (totalSeconds < 1) return '< 1 秒';
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours} 小时 ${remMinutes} 分` : `${hours} 小时`;
}

export function formatArtifactSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ACTION_STATUS_LABELS: Record<PlanRunActionRecord['status'], string> = {
  pending: '执行中',
  succeeded: '已执行',
  failed: '执行失败',
  blocked: '已拦截',
  unknown: '结果未知',
};

const ACTION_CATEGORY_LABELS: Record<string, string> = {
  local_read: '本地读取',
  local_write: '本地写入',
  orchestration: '子任务编排',
  shell: '命令执行',
  external_read: '外部读取',
  external_write: '外部写入',
  messaging: '消息发送',
  browser_interact: '浏览器交互',
  browser_external: '外部浏览器',
  desktop_read: '桌面读取',
  desktop_control: '桌面控制',
  interactive: '人工交互',
  unknown: '未标注工具',
};

export function actionCategoryLabel(category: string): string {
  return ACTION_CATEGORY_LABELS[category] || category || '其他';
}

export function summarizeActionCounts(actions: readonly PlanRunActionRecord[]) {
  let unknown = 0;
  let blocked = 0;
  let executed = 0;
  let failed = 0;
  for (const action of actions) {
    if (action.status === 'unknown') unknown += 1;
    else if (action.status === 'blocked') blocked += 1;
    else if (action.status === 'failed') failed += 1;
    else if (action.status === 'succeeded') executed += 1;
  }
  return { total: actions.length, unknown, blocked, executed, failed };
}

/** Convert a Markdown report snippet into a clean single-line plain-text preview. */
export function stripMarkdownPreview(raw: string | null | undefined, maxLen = 140): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/gm, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|\*|~~)/g, '')
    .replace(/\|/g, ' · ')
    .replace(/\s+/g, ' ')
    .replace(/(?:·\s*){2,}/g, '· ')
    .replace(/^[\s·]+|[\s·]+$/g, '')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trimEnd()}…` : cleaned;
}
