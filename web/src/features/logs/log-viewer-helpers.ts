import type { LogLevel, LogRecord, LogScope } from '../../types/log-types';

export const LOG_LEVEL_LABELS: Record<LogLevel, string> = {
  error: '错误',
  warn: '警告',
  info: '信息',
  debug: '调试',
};

export const LOG_SCOPE_LABELS: Record<LogScope, string> = {
  app: '应用',
  durable: '内核',
  model: '模型',
  conversation: '会话',
  subagents: '子智能体',
  permissions: '权限',
  worktree: '工作树',
  mcp: 'MCP',
  plugins: '插件与扩展',
  skills: '技能',
  browser: '浏览器',
  'desktop-control': '电脑操控',
  terminal: '终端',
  git: 'Git',
  plans: '计划',
  updater: '更新',
  ipc: 'IPC',
  renderer: '界面',
};

export const LOG_SCOPE_OPTIONS: Array<{ value: '' | LogScope; label: string }> = [
  { value: '', label: '全部模块' },
  ...(Object.entries(LOG_SCOPE_LABELS) as Array<[LogScope, string]>).map(([value, label]) => ({
    value,
    label,
  })),
];

export const LOG_DAYS_OPTIONS = [
  { value: '1', label: '今天' },
  { value: '3', label: '最近 3 天' },
  { value: '7', label: '最近 7 天' },
  { value: '14', label: '最近 14 天' },
];

export type LiveLogFilter = {
  level: '' | LogLevel;
  scope: '' | LogScope;
  query: string;
};

export function formatLogTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || '';
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${mm}-${dd} ${hh}:${mi}:${ss}.${ms}`;
}

export function matchesLiveLogFilter(record: LogRecord, filter: LiveLogFilter): boolean {
  if (filter.level && record.level !== filter.level) return false;
  if (filter.scope && record.scope !== filter.scope) return false;
  const q = filter.query.trim().toLowerCase();
  if (q) {
    const haystack = [
      record.msg,
      record.event,
      record.scope,
      record.err?.message,
      record.err?.code,
      record.ctx ? Object.values(record.ctx).join(' ') : '',
    ].filter(Boolean).join(' ').toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
}

export function mergeLiveLogEntry(
  items: LogRecord[],
  record: LogRecord,
  maxItems = 500,
): LogRecord[] {
  const next = [record, ...items];
  return next.length > maxItems ? next.slice(0, maxItems) : next;
}
