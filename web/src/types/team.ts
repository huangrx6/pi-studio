import type { SubagentRuntimeOverrides } from './subagent-types';

export type TeamBotRoleKind = 'lead' | 'worker' | 'reviewer' | 'researcher';
export type TeamIsolationMode = 'worktree' | 'workspace';
export type TeamDeliveryMode = 'merge' | 'apply' | 'pr';
export type TeamEnginePermissionMode = 'cli_default' | 'workspace_auto' | 'full_auto';
export type TeamEngineLaunchMode = 'chat' | 'terminal';
export type TeamEngineReasoning = 'default' | 'off' | 'low' | 'medium' | 'high' | 'max';
export type TeamCapabilityMode = 'cli_native' | 'overlay_studio';
export type TeamVisualTheme = 'anime' | 'sculpture';

// ---- Multi-Agent Workbench v2.0 Core Domain Types ----
export type TeamThreadKind = 'standalone' | 'orchestrator' | 'worker' | 'race_group';
export type TeamThreadDisplayState = 'pending' | 'running' | 'needs_you' | 'ready' | 'settled';
export type TeamThreadLaunchMode = 'direct' | 'plan' | 'race';
export type TeamThreadTab = 'chat' | 'terminal' | 'diff';
export type TeamRoute =
  | { view: 'inbox'; cwd?: string }
  | { view: 'members'; subview?: 'bots' | 'templates' }
  | { view: 'new'; cwd?: string }
  | { view: 'thread'; cwd: string; threadId: string; tab?: TeamThreadTab };
export type TeamThreadEventKind =
  | 'user_message'
  | 'agent_turn'
  | 'plan_proposal'
  | 'permission_request'
  | 'escalation'
  | 'child_receipt'
  | 'system_notice';
export type TeamPermissionDecision = 'allow_once' | 'allow_turn' | 'allow_always' | 'deny';

export type TeamCustomEngineConfig = {
  binaryPath?: string;
  args?: string[];
  env?: Record<string, string>;
};

export type TeamEngineInfo = {
  id: string;
  name: string;
  vendor: string;
  group: 'builtin' | 'international' | 'domestic' | 'opensource' | 'custom';
  description: string;
  binaries: string[];
  protocol: 'durable' | 'stream-json' | 'acp' | 'pty';
  supportsChat: boolean;
  supportsTerminal: boolean;
  supportsResume: boolean;
  locationSupport: ('local' | 'remote_ssh')[];
  skillDirs: string[];
  mcpInjection: string;
  installHint: string;
  installCommand?: string;
  reasoningLevels: TeamEngineReasoning[];
  available: boolean;
  binaryPath: string;
  version: string;
  error: string;
  checkedAt: number;
  acpAvailable?: boolean;
  acpMode?: 'native' | 'bridge';
  acpBinaryPath?: string;
  acpInstallHint?: string;
};

export type TeamExecutionHost = {
  id: string;
  name: string;
  kind: 'local' | 'remote_ssh';
  status: string;
  host: string;
  defaultWorkdir: string;
};

export type TeamBot = {
  id: string;
  name: string;
  title?: string;
  avatarId?: string;
  roleKind?: TeamBotRoleKind;
  description?: string;
  instructions?: string;
  engineId?: string;
  engineModel?: string;
  engineReasoning?: TeamEngineReasoning;
  enginePermissionMode?: TeamEnginePermissionMode;
  engineLaunchMode?: TeamEngineLaunchMode;
  executionHostId?: string;
  capabilityMode?: TeamCapabilityMode;
  enableTeamMcp?: boolean;
  customEngine?: TeamCustomEngineConfig;
  model?: string;
  mcpServers?: string[] | null;
  skills?: string[] | null;
  harnessId?: string;
  toolProfileId?: string;
  permissionProfileId?: string;
  runtimeOverrides?: SubagentRuntimeOverrides;
  defaultIsolation?: TeamIsolationMode;
  autoAcceptTasks?: boolean;
  createdAt?: number;
  updatedAt?: number;
};

export type TeamBotInput = Omit<TeamBot, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

export type TeamBotTemplateCategoryId = 'lead' | 'engineering' | 'quality' | 'research' | 'custom';

export type TeamBotTemplateRecord = {
  id: string;
  name: string;
  title: string;
  category: TeamBotTemplateCategoryId;
  avatarId: string;
  roleKind: TeamBotRoleKind;
  engineId?: string;
  engineModel?: string;
  engineReasoning?: TeamEngineReasoning;
  enginePermissionMode?: TeamEnginePermissionMode;
  engineLaunchMode?: TeamEngineLaunchMode;
  executionHostId?: string;
  capabilityMode?: TeamCapabilityMode;
  enableTeamMcp?: boolean;
  defaultIsolation: TeamIsolationMode;
  tags: string[];
  description: string;
  instructions: string;
  builtin: boolean;
  createdAt?: number;
  updatedAt?: number;
};

export type TeamBotTemplateInput = Partial<Omit<TeamBotTemplateRecord, 'builtin' | 'createdAt' | 'updatedAt'>> & {
  name: string;
};

export type TeamEnginePreference = {
  enabled: boolean;
  defaultModel: string;
  defaultReasoning: TeamEngineReasoning;
  defaultPermissionMode: TeamEnginePermissionMode;
  extraArgs: string;
  binaryOverride: string;
};

export type TeamEngineHealthResult = {
  engineId: string;
  ok: boolean;
  available: boolean;
  version: string;
  binaryPath: string;
  authStatus: 'ready' | 'unconfigured' | 'unknown' | 'missing';
  authDetail: string;
  mcpSupported: boolean;
  checkedAt: number;
  durationMs: number;
};

export type TeamSettings = {
  maxConcurrentTasks: number;
  globalConcurrencyCap: number;
  defaultDeliveryByWorkspace: Record<string, TeamDeliveryMode>;
  maxAutoRelays?: number;
  autoReviewOnComplete?: boolean;
  defaultReviewerBotId?: string;
  autoCleanupWorktreeOnDelivery?: boolean;
  defaultIsolation?: TeamIsolationMode;
  visualTheme?: TeamVisualTheme;
  idleTerminalHibernateMinutes?: number;
  engines?: Record<string, TeamEnginePreference>;
};

export type TeamBlackboardArtifact = {
  ref: string;
  kind?: string;
  desc?: string;
};

export type TeamBlackboardCodeRef = {
  branch?: string;
  commit?: string;
  contractFiles?: string[];
};

export type TeamBlackboardEntry = {
  rootThreadId: string;
  key: string;
  producerThreadId: string;
  summary: string;
  data: Record<string, unknown>;
  artifacts: TeamBlackboardArtifact[];
  codeRef: TeamBlackboardCodeRef;
  updatedAt: number;
};

export type TeamThread = {
  id: string;
  seqNo: number;
  workspace: string;
  kind: TeamThreadKind;
  parentThreadId: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  displayState: TeamThreadDisplayState;
  internalSubstate: string;
  botPresetId: string;
  engineId: string;
  model: string;
  reasoning: TeamEngineReasoning;
  permissionMode: TeamEnginePermissionMode;
  isolation: TeamIsolationMode;
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  executionHostId: string;
  engineSessionId: string;
  durableConversationId: string;
  inputKeys: string[];
  resultEnvelope: TeamBlackboardEntry | null;
  verifyStatus: 'none' | 'running' | 'passed' | 'failed';
  verifySummary: Record<string, unknown>;
  reviewVerdict: '' | 'approved' | 'commented' | 'changes_requested';
  addedLines: number;
  removedLines: number;
  changedFiles: number;
  totalTokens: number;
  totalCostUsd: number;
  autoRelayCount: number;
  autoAdvance: boolean;
  winnerThreadId: string;
  lastError: string;
  createdAt: number;
  updatedAt: number;
  settledAt?: number;
  dependsOnIds: string[];
};

export type TeamPlanNode = {
  key: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  engineId?: string;
  botPresetId?: string;
  assigneeName?: string;
  isolation?: TeamIsolationMode;
  dependsOnKeys?: string[];
  inputKeys?: string[];
};

export type TeamThreadEvent = {
  id: string;
  threadId: string;
  turnNo: number;
  kind: TeamThreadEventKind;
  content: string;
  payload: Record<string, unknown>;
  resolved: boolean;
  createdAt: number;
};

export type TeamThreadDetail = {
  thread: TeamThread;
  events: TeamThreadEvent[];
  children: TeamThread[];
  blackboard: TeamBlackboardEntry[];
  defaultDelivery: TeamDeliveryMode;
};

export type TeamRaceVariantInput = {
  label?: string;
  engineId: string;
  model?: string;
  reasoning?: TeamEngineReasoning;
  permissionMode?: TeamEnginePermissionMode;
  botPresetId?: string;
};

export type TeamThreadCreateInput = {
  launchMode?: TeamThreadLaunchMode;
  kind?: TeamThreadKind;
  parentThreadId?: string;
  title?: string;
  prompt?: string;
  description?: string;
  acceptanceCriteria?: string;
  botPresetId?: string;
  engineId?: string;
  model?: string;
  reasoning?: TeamEngineReasoning;
  permissionMode?: TeamEnginePermissionMode;
  isolation?: TeamIsolationMode;
  executionHostId?: string;
  inputKeys?: string[];
  dependsOnIds?: string[];
  autoAdvance?: boolean;
  autoStart?: boolean;
  variants?: TeamRaceVariantInput[];
};

export type TeamThreadDiffFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
};

export type TeamThreadDiff = {
  threadId: string;
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  status: string;
  changed: boolean;
  changedFiles: number;
  totalAdded: number;
  totalRemoved: number;
  files: TeamThreadDiffFile[];
  patch: string;
  inspectionError?: string;
};

export type TeamMergeConflictItem = {
  filePath: string;
  kind: string;
  oursLabel: string;
  theirsLabel: string;
  baseContent: string;
  oursContent: string;
  theirsContent: string;
};

export type TeamMergeConflictFile = TeamMergeConflictItem;

export type TeamMergeConflictReport = {
  threadId: string;
  branchName: string;
  baseBranch: string;
  conflicts: TeamMergeConflictItem[];
};

export type TeamDeliverResult = {
  ok: boolean;
  mode: TeamDeliveryMode;
  changedFiles: number;
  thread: TeamThread;
  branchName?: string;
  prTitle?: string;
  prBody?: string;
  autoStashed?: boolean;
  stashPopConflict?: boolean;
};

export type TeamRaceVariantDetail = {
  thread: TeamThread;
  bot: { id: string; name: string; avatarId?: string; engineId?: string } | null;
  diff: TeamThreadDiff;
  metrics: {
    verifyStatus: string;
    changedFiles: number;
    totalAdded: number;
    totalRemoved: number;
    tokens: number;
    costUsd: number;
    durationMs: number;
    summary: string;
  };
};

export type TeamRaceComparison = {
  raceThreadId: string;
  title: string;
  workspace: string;
  winnerThreadId: string;
  displayState: TeamThreadDisplayState;
  variants: TeamRaceVariantDetail[];
};

export type TeamRaceWinnerResult = {
  ok: boolean;
  raceThread: TeamThread;
  winnerThread: TeamThread;
  delivery: TeamDeliverResult | null;
  discardedIds: string[];
};

export type TeamAttentionNeedsYouItem = {
  id: string;
  kind: 'permission_request' | 'plan_proposal' | 'escalation' | 'interrupted' | 'failed' | 'relay_cap';
  threadId: string;
  threadSeqNo: number;
  threadTitle: string;
  workspace: string;
  engineId: string;
  botName: string;
  avatarId: string;
  content: string;
  payload: Record<string, unknown>;
  createdAt: number;
};

export type TeamAttentionReadyItem = {
  threadId: string;
  seqNo: number;
  title: string;
  kind: TeamThreadKind;
  parentThreadId: string;
  workspace: string;
  branchName: string;
  engineId: string;
  botName: string;
  avatarId: string;
  verifyStatus: 'none' | 'running' | 'passed' | 'failed';
  reviewVerdict: string;
  addedLines: number;
  removedLines: number;
  changedFiles: number;
  updatedAt: number;
};

export type TeamAttentionCounts = {
  total: number;
  needsYou: number;
  ready: number;
  running: number;
};

export type TeamAttentionSnapshot = {
  workspace: string;
  needsYou: TeamAttentionNeedsYouItem[];
  readyForReview: TeamAttentionReadyItem[];
  runningThreadIds: string[];
  needsYouThreadIds: string[];
  readyThreadIds: string[];
  counts: TeamAttentionCounts;
};

export type TeamStateChangedEvent = {
  workspace?: string;
  kind?: 'thread' | 'blackboard' | 'bot' | 'template' | 'settings';
  id?: string;
  meta?: boolean;
  deleted?: boolean;
  streaming?: boolean;
};

export type TeamThreadTerminalReplay = {
  cols: number;
  rows: number;
  steps: Array<{ type: 'data'; data: string } | { type: 'resize'; cols: number; rows: number }>;
  truncated: boolean;
};

export type TeamThreadTerminalState = {
  threadId: string;
  mode: 'shell' | 'pty';
  status: 'idle' | 'running' | 'hibernated' | 'exited' | 'error';
  cwd: string;
  branchName: string;
  isolated: boolean;
  port: number;
  exitCode: number | null;
  error: string;
  sequence: number;
  lastActivityAt: number;
  replay?: TeamThreadTerminalReplay;
  delta?: string;
  replayMode?: 'noop' | 'delta' | 'snapshot';
};

export type TeamThreadTerminalEvent =
  | { type: 'data'; threadId: string; data: string; sequence: number }
  | { type: 'status'; threadId: string; terminal: TeamThreadTerminalState };

export type TeamBotResources = {
  models: { id: string; name: string; thinkingLevels: string[] }[];
  mcpServers: string[];
  skills: { id: string; name: string }[];
  harnesses: { id: string; name: string }[];
  toolProfiles: { id: string; name: string }[];
  permissionProfiles: { id: string; name: string }[];
  tools: string[];
  avatars: string[];
  subagentProfiles: {
    id: string;
    name: string;
    avatarId: string;
    description: string;
    model: string;
  }[];
  engines?: TeamEngineInfo[];
  hosts?: TeamExecutionHost[];
};

export type WorktreeSetupStatus = {
  exists: boolean;
  trusted: boolean;
  hasCommands: boolean;
  contentHash: string;
  config: {
    copyFiles: string[];
    setupCommand: string;
    verifyCommand: string;
    devCommand: string;
    teardownCommand: string;
  };
  parseError: string;
};

export type WorktreeVerifyResult = {
  ok: boolean;
  summary: {
    command: string;
    exitCode: number;
    durationMs: number;
    stdout: string;
    stderr: string;
    ranAt: number;
    port: number;
  };
  thread: TeamThread;
};

export type WorktreeCommandResult = {
  ok: boolean;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  command: string;
  isolated: boolean;
  cwdLabel: string;
  port: number;
};

export type ReviewScopeKind = 'team_thread' | 'conversation';
export type ReviewTargetKind = 'diff_line' | 'file_line' | 'browser_element' | 'screenshot_region';
export type ReviewSeverity = 'must_fix' | 'suggestion' | 'question';
export type ReviewAnnotationStatus = 'draft' | 'submitted' | 'resolved' | 'outdated';

export type ReviewAnnotation = {
  id: string;
  scopeKind: ReviewScopeKind;
  scopeId: string;
  targetKind: ReviewTargetKind;
  filePath: string;
  side: 'left' | 'right';
  startLine?: number;
  endLine?: number;
  codeSnippet: string;
  domSelector: string;
  attachmentPath: string;
  authorType: 'human' | 'reviewer_bot';
  authorId: string;
  severity: ReviewSeverity;
  body: string;
  status: ReviewAnnotationStatus;
  roundNo: number;
  createdAt: number;
  updatedAt: number;
};

export type ReviewAnnotationInput = {
  id?: string;
  scopeKind?: ReviewScopeKind;
  scopeId?: string;
  targetKind?: ReviewTargetKind;
  filePath?: string;
  side?: 'left' | 'right';
  startLine?: number;
  endLine?: number;
  codeSnippet?: string;
  domSelector?: string;
  attachmentPath?: string;
  severity?: ReviewSeverity;
  body: string;
  status?: ReviewAnnotationStatus;
  roundNo?: number;
};

export type VisualAnnotationInput = ReviewAnnotationInput & {
  imageDataUrl?: string;
};

export type ReviewSubmitBatchResult = {
  count: number;
  submittedIds: string[];
  prompt: string;
  thread?: TeamThread;
  submissionId?: string;
};
