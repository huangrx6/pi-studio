export type PlanSchedule = { zone: string; endDate?: string } & (
  | { kind: 'once'; date: string; time: string }
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; days: number[]; time: string }
  | { kind: 'monthly'; day: number | 'last'; time: string }
);

export type PlanMisfirePolicy = 'coalesce' | 'skip';

export type PlanCapabilityAllowMap = {
  local_read?: boolean;
  local_write?: boolean;
  orchestration?: boolean;
  external_read?: boolean;
  external_write?: boolean;
  messaging?: boolean;
  shell?: boolean;
  browser_interact?: boolean;
  browser_external?: boolean;
  desktop_read?: boolean;
  desktop_control?: boolean;
};

export type PlanPermissionPolicy = {
  mode: 'safe' | 'workspace' | 'custom' | string;
  allow?: PlanCapabilityAllowMap;
  draftFallback?: boolean;
  allowUnmanagedReadWithShell?: boolean;
  [key: string]: unknown;
};

export type PlanArtifact = {
  path: string;
  relativePath: string;
  name: string;
  kind: 'created' | 'modified';
  size: number;
  source: 'tool' | 'mtime';
};

export type PlanConfigSnapshot = {
  projectCwd: string | null;
  workdir: string;
  outputDir: string;
  readRoots: string[];
  modelRef: string;
  schedule: PlanSchedule | null;
  misfirePolicy: PlanMisfirePolicy;
  permissionPolicy: PlanPermissionPolicy;
};

export type PlanInput = {
  id?: string;
  workspace?: string;
  projectCwd?: string | null;
  workdir?: string;
  outputDir?: string;
  readRoots?: string[];
  name: string;
  prompt: string;
  schedule: PlanSchedule;
  misfirePolicy?: PlanMisfirePolicy;
  permissionPolicy?: PlanPermissionPolicy;
  modelRef?: string;
  acknowledgeRisk?: boolean;
  riskAckFingerprint?: string;
  retentionCount?: number;
  retentionDays?: number;
  retentionMaxMb?: number;
};

export type StudioPlan = {
  id: string;
  projectCwd: string | null;
  workspace: string;
  workdir: string;
  outputDir: string;
  readRoots: string[];
  name: string;
  prompt: string;
  schedule: PlanSchedule;
  misfirePolicy: PlanMisfirePolicy;
  permissionPolicy: PlanPermissionPolicy;
  modelRef: string;
  status: 'active' | 'paused' | 'completed' | 'needs_confirmation';
  nextAt: number | null;
  consecutiveFailures: number;
  pauseReason: string;
  riskAckFingerprint?: string;
  riskAckAt?: number | null;
  riskPolicyVersion?: number;
  riskFingerprint?: string;
  needsConfirmation?: boolean;
  retentionCount: number;
  retentionDays: number;
  retentionMaxMb: number;
  activeRunId: string | null;
  runStatus: 'queued' | 'running' | null;
};

export type PlanAction = 'run' | 'pause' | 'resume' | 'delete' | 'delete-run' | 'stop';

export type PlanRunActionRecord = {
  id: string;
  runId: string;
  conversationId: string;
  toolCallId: string;
  toolName: string;
  category: string;
  target: string;
  summary: string;
  status: 'pending' | 'succeeded' | 'failed' | 'blocked' | 'unknown';
  settlementInterrupted: boolean;
  createdAt: number;
  finishedAt: number | null;
  detail: string;
};

export type PlanRunDetails = {
  run: PlanRun;
  report: string;
  meta: Record<string, unknown> | null;
  actions: PlanRunActionRecord[];
};

export type PlanRiskPreview = {
  fingerprint: string;
  policyVersion: number;
  requiresConfirmation: boolean;
  riskReasons: string[];
  shellAutoDisabledReason: string;
  shellFullAccountWarning: string;
  exfiltrationBlocked: boolean;
};

export type PlanRun = {
  id: string;
  planId: string | null;
  projectCwd: string | null;
  workspace: string;
  workdir: string;
  outputDir: string;
  name: string;
  prompt: string;
  trigger: 'manual' | 'scheduled';
  dueAt: number;
  queuedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs_review';
  detail: string;
  reportSummary: string;
  configSnapshot: PlanConfigSnapshot | null;
  artifacts: PlanArtifact[];
  modelRef: string;
  runDir: string;
  legacy: boolean;
  needsReviewLock?: boolean;
  policyBlockedCount?: number;
  sessionId: string | null;
};

export type PlanCursor = { at: number; id: string };
export type PlanHistory = { items: PlanRun[]; cursor: PlanCursor | null };
export type PlanDayEntry = Pick<PlanRun, 'planId' | 'name' | 'workspace'> & {
  projectCwd?: string | null;
  at: number;
  status: PlanRun['status'] | 'scheduled';
  runs: number;
};
export type PlanWeek = { plans: StudioPlan[]; days: PlanDayEntry[][] };
