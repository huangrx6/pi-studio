/**
 * JSON-safe renderer ↔ main contracts for application logging (Phase 2a+).
 *
 * No filesystem paths, Durable handles, or raw credentials cross this boundary.
 */

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export type LogScope =
  | 'app'
  | 'durable'
  | 'model'
  | 'conversation'
  | 'subagents'
  | 'permissions'
  | 'worktree'
  | 'mcp'
  | 'plugins'
  | 'skills'
  | 'browser'
  | 'desktop-control'
  | 'terminal'
  | 'git'
  | 'plans'
  | 'updater'
  | 'ipc'
  | 'renderer';

export type SecretCacheState = 'warming' | 'slow' | 'ready' | 'failed';

export type RendererLogErrorPayload = {
  name?: string;
  message?: string;
  code?: string;
  stack?: string;
};

export type RendererLogReportPayload = {
  level: 'error' | 'warn';
  event: string;
  msg: string;
  pluginId?: string;
  extensionId?: string;
  ctx?: {
    sessionId?: string;
    pluginId?: string;
    extensionId?: string;
    worktreeId?: string;
    planId?: string;
    action?: string;
  };
  meta?: Record<string, string | number | boolean | null>;
  err?: RendererLogErrorPayload;
};

export type RendererLogReportResult = {
  accepted: boolean;
  deduplicated?: boolean;
  suppressedCount?: number;
  deduplicatedCount?: number;
  scope?: 'renderer' | 'plugins';
  reason?: string;
  retryAfterMs?: number;
};

export type LogRecord = {
  ts: string;
  level: LogLevel;
  process: 'main' | 'renderer' | 'worker';
  scope: LogScope;
  event: string;
  msg: string;
  fatal?: true;
  redaction?: 'skeleton';
  ctx?: Record<string, string | number | boolean | null>;
  meta?: Record<string, unknown>;
  err?: {
    name?: string;
    code?: string;
    status?: number;
    message?: string;
    stack?: string;
  };
  repeated?: number;
};

export type LogQueryCursor = {
  file: string;
  offset: number;
};

export type LogQueryParams = {
  days?: number;
  fromDate?: string;
  toDate?: string;
  limit?: number;
  levels?: LogLevel[];
  scopes?: LogScope[];
  sessionId?: string;
  serverName?: string;
  pluginId?: string;
  query?: string;
  cursor?: LogQueryCursor | null;
};

export type LogQueryResult = {
  items: LogRecord[];
  nextCursor: LogQueryCursor | null;
  truncatedByScanLimit: boolean;
  scannedBytes: number;
  scannedLines: number;
  secretCacheState: SecretCacheState;
};

export type LogStatusSummary = {
  secretCacheState: SecretCacheState;
  unreadErrorCount: number;
  dailyQuotaReached: boolean;
  level: 'info' | 'debug';
  debugUntil: number | null;
  retentionDays: number;
  maxTotalMb: number;
};
