import type { SubagentRuntimeOverrides } from './subagent-types';

export type TeamBotRoleKind = 'lead' | 'worker' | 'reviewer' | 'researcher';
export type TeamIsolationMode = 'worktree' | 'workspace';
export type TeamTaskPriority = 'urgent' | 'high' | 'medium' | 'low';
export type TeamDeliveryMode = 'merge' | 'apply' | 'pr';
export type TeamEnginePermissionMode = 'cli_default' | 'workspace_auto' | 'full_auto';
export type TeamEngineLaunchMode = 'chat' | 'terminal';
export type TeamEngineReasoning = 'default' | 'off' | 'low' | 'medium' | 'high' | 'max';
export type TeamCapabilityMode = 'cli_native' | 'overlay_studio';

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
  acpInstallHint?: string;
  acpAvailable?: boolean;
  acpBinaryPath?: string;
  acpMode?: 'native' | 'bridge' | 'none';
  reasoningLevels: TeamEngineReasoning[];
  available: boolean;
  binaryPath: string;
  version: string;
  error: string;
  checkedAt: number;
};

export type TeamExecutionHost = {
  id: string;
  name: string;
  kind: 'local' | 'remote_ssh';
  status: string;
  host: string;
  defaultWorkdir: string;
};

export type TeamTaskStatus =
  | 'backlog'
  | 'planning'
  | 'queued'
  | 'in_progress'
  | 'blocked'
  | 'auto_reviewing'
  | 'in_review'
  | 'changes_requested'
  | 'done'
  | 'cancelled';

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

export type TeamBotInput = {
  id?: string;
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
};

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

export type TeamBotTemplateInput = {
  id?: string;
  name: string;
  title?: string;
  category?: TeamBotTemplateCategoryId;
  avatarId?: string;
  roleKind?: TeamBotRoleKind;
  engineId?: string;
  engineModel?: string;
  engineReasoning?: TeamEngineReasoning;
  enginePermissionMode?: TeamEnginePermissionMode;
  engineLaunchMode?: TeamEngineLaunchMode;
  executionHostId?: string;
  capabilityMode?: TeamCapabilityMode;
  enableTeamMcp?: boolean;
  defaultIsolation?: TeamIsolationMode;
  tags?: string[];
  description?: string;
  instructions?: string;
};

export type TeamSquadMemberSpec = {
  name: string;
  title?: string;
  avatarId?: string;
  roleKind: TeamBotRoleKind;
  description?: string;
  instructions?: string;
  defaultIsolation?: TeamIsolationMode;
};

export type TeamSquad = {
  id: string;
  name: string;
  description: string;
  members: TeamSquadMemberSpec[];
  builtin: boolean;
  createdAt: number;
  updatedAt: number;
};

export type TeamRoom = {
  id: string;
  name: string;
  botIds: string[];
  kind?: 'general' | 'channel' | 'feature';
  leadBotId?: string;
  squadId?: string;
};

export type TeamProjectState = {
  bots: TeamBot[];
  rooms: TeamRoom[];
};

export type TeamTaskRun = {
  id: string;
  taskId: string;
  runNo: number;
  trigger: 'dispatch' | 'review_feedback' | 'auto_review_fix' | 'manual_steer' | 'conflict_resolve';
  botId: string;
  engineId?: string;
  engineSessionId?: string;
  conversationId: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'stopped';
  baseTree: string;
  endTree: string;
  addedLines: number;
  removedLines: number;
  changedFiles: number;
  tokens: number;
  costUsd: number;
  durationMs: number;
  summary: string;
  error: string;
  verifyResult: Record<string, unknown>;
  startedAt: number;
  finishedAt?: number;
};

export type TeamTask = {
  id: string;
  seqNo: number;
  workspace: string;
  roomId: string;
  parentTaskId: string;
  fanoutGroupId: string;
  fanoutLabel: string;
  title: string;
  description: string;
  acceptanceCriteria: string;
  planMarkdown: string;
  requirePlanApproval: boolean;
  priority: TeamTaskPriority;
  status: TeamTaskStatus;
  assigneeBotId: string;
  reviewerBotId: string;
  conversationId: string;
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  verifyStatus: 'none' | 'running' | 'passed' | 'failed';
  verifySummary: Record<string, unknown>;
  reviewVerdict: '' | 'approved' | 'commented' | 'changes_requested';
  budgetUsd?: number;
  maxTurns?: number;
  totalTokens: number;
  totalCostUsd: number;
  lastError: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  completedAt?: number;
  dependsOnIds: string[];
  blockedByOpenIds: string[];
  latestRun: TeamTaskRun | null;
  worktreeStatus: string;
};

export type TeamTaskInput = {
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  priority?: TeamTaskPriority;
  status?: TeamTaskStatus;
  assigneeBotId?: string;
  reviewerBotId?: string;
  roomId?: string;
  requirePlanApproval?: boolean;
  dependsOnIds?: string[];
  budgetUsd?: number | null;
  maxTurns?: number | null;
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

export type TeamVisualTheme = 'anime' | 'sculpture';
export type TeamRoomViewMode = 'chat' | 'split' | 'cli-wall';

export type TeamRoomActiveTask = Pick<TeamTask, 'id' | 'seqNo' | 'title' | 'status' | 'assigneeBotId'> & {
  startedAt: number;
  preview?: string;
};
export type TeamWallIsolationMode = 'worktree' | 'shared';

export type TeamSettings = {
  maxConcurrentTasks: number;
  globalConcurrencyCap: number;
  defaultDeliveryByWorkspace: Record<string, TeamDeliveryMode>;
  maxRoomRelayDepth?: number;
  autoDispatchDag?: boolean;
  autoReviewOnComplete?: boolean;
  defaultReviewerBotId?: string;
  autoCleanupWorktreeOnDelivery?: boolean;
  defaultIsolation?: TeamIsolationMode;
  visualTheme?: TeamVisualTheme;
  defaultRoomViewMode?: TeamRoomViewMode;
  cliWallIsolationMode?: TeamWallIsolationMode;
  maxActiveBotTerminals?: number;
  idleTerminalHibernateMinutes?: number;
  engines?: Record<string, TeamEnginePreference>;
};

export type TeamFleetStats = {
  active: number;
  globalActive: number;
  maxConcurrent: number;
  globalConcurrencyCap: number;
  queued: number;
  blocked: number;
  inReview: number;
  done: number;
  totalCostUsd: number;
};

export type TeamOverview = {
  bots: TeamBot[];
  squads: TeamSquad[];
  rooms: TeamRoom[];
  tasks: TeamTask[];
  settings: TeamSettings;
  defaultDelivery: TeamDeliveryMode;
  fleet: TeamFleetStats;
};

export type TeamTaskDiffFile = {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
};

export type TeamTaskDiff = {
  taskId: string;
  worktreeId: string;
  branchName: string;
  baseBranch: string;
  status: string;
  changed: boolean;
  changedFiles: number;
  totalAdded: number;
  totalRemoved: number;
  files: TeamTaskDiffFile[];
  patch: string;
  inspectionError?: string;
};

export type TeamMergeConflictFile = {
  filePath: string;
  kind: string;
  oursLabel: string;
  theirsLabel: string;
  baseContent: string;
  oursContent: string;
  theirsContent: string;
};

export type TeamMergeConflictReport = {
  taskId: string;
  branchName: string;
  baseBranch: string;
  conflicts: TeamMergeConflictFile[];
};

export type TeamDeliverResult = {
  ok: boolean;
  mode: TeamDeliveryMode;
  changedFiles: number;
  branchName?: string;
  prTitle?: string;
  prBody?: string;
  autoStashed?: boolean;
  stashPopConflict?: boolean;
  task: TeamTask;
};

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

export type TeamStateChangedEvent = {
  workspace?: string;
  roomId?: string;
  preview?: string;
  kind?: 'bot' | 'squad' | 'room' | 'task' | 'settings' | 'template';
  id?: string;
  messageId?: string;
  meta?: boolean;
  deleted?: boolean;
  streaming?: boolean;
};

export type ReviewScopeKind = 'team_task' | 'conversation';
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

export type ReviewSubmitBatchResult = {
  count: number;
  submittedIds: string[];
  prompt: string;
  task?: TeamTask;
  submissionId?: string;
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
  task: TeamTask;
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

export type TeamTaskTranscript = {
  taskId: string;
  conversationId: string;
  messages: import('./chat-types').ChatMessage[];
  running: boolean;
  hasOlder: boolean;
  activeRunId: string;
  canSteer: boolean;
  pendingRoomDecision: boolean;
};

export type TeamRoomMessageKind =
  | 'chat'
  | 'task_card'
  | 'plan_approval'
  | 'escalation'
  | 'review_ready'
  | 'peer_handoff'
  | 'merge_receipt';

export type TeamDagProposalNode = {
  key: string;
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  priority?: TeamTaskPriority;
  assigneeBotId?: string;
  assigneeName?: string;
  reviewerBotId?: string;
  dependsOnKeys?: string[];
};

export type TeamRoomMessage = {
  id: string;
  roomId: string;
  taskId: string;
  senderType: 'human' | 'bot' | 'system';
  senderBotId: string;
  targetBotId: string;
  messageKind: TeamRoomMessageKind;
  content: string;
  payload: Record<string, unknown>;
  resolved: boolean;
  createdAt: number;
};

export type TeamAttentionMessageItem = {
  id: string;
  roomId: string;
  roomName: string;
  workspace: string;
  taskId: string;
  senderBotId: string;
  messageKind: 'escalation' | 'plan_approval';
  content: string;
  payload: Record<string, unknown>;
  createdAt: number;
};

export type TeamAttentionCounts = {
  needsDecision: number;
  inReview: number;
  active: number;
  queued: number;
  done: number;
  totalBadge: number;
  maxConcurrent: number;
  runningRoomIds?: string[];
};

export type TeamAttentionSnapshot = {
  workspace: string;
  bots: TeamBot[];
  escalations: TeamAttentionMessageItem[];
  planApprovals: TeamAttentionMessageItem[];
  blockedTasks: TeamTask[];
  planningTasks: TeamTask[];
  inReviewTasks: TeamTask[];
  activeTasks: TeamTask[];
  queuedTasks: TeamTask[];
  counts: TeamAttentionCounts;
  totalCostUsd: number;
};

export type TeamFanoutVariantInput = {
  botId: string;
  label?: string;
  extraNote?: string;
};

export type TeamFanoutBatchInput = {
  title: string;
  description?: string;
  acceptanceCriteria?: string;
  priority?: TeamTaskPriority;
  roomId?: string;
  reviewerBotId?: string;
  variants: TeamFanoutVariantInput[];
  autoDispatch?: boolean;
  budgetUsd?: number | null;
  maxTurns?: number | null;
};

export type TeamFanoutGroupSummary = {
  fanoutGroupId: string;
  title: string;
  workspace: string;
  roomId: string;
  createdAt: number;
  totalVariants: number;
  activeCount: number;
  readyCount: number;
  winnerTaskId: string;
  tasks: TeamTask[];
};

export type TeamFanoutVariantDetail = {
  task: TeamTask;
  bot: {
    id: string;
    name: string;
    avatarId?: string;
    engineId?: string;
    engineModel?: string;
  } | null;
  diff: TeamTaskDiff;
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

export type TeamFanoutComparison = {
  fanoutGroupId: string;
  title: string;
  workspace: string;
  roomId: string;
  winnerTaskId: string;
  variants: TeamFanoutVariantDetail[];
};

export type TeamFanoutWinnerResult = {
  ok: boolean;
  fanoutGroupId: string;
  winnerTask: TeamTask;
  delivery: TeamDeliverResult | null;
  discardedIds: string[];
};

export type VisualAnnotationInput = ReviewAnnotationInput & {
  imageDataUrl?: string;
};

export type TeamBotTerminalKind = 'pty' | 'task_mirror' | 'durable_pane';
export type TeamBotTerminalStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'awaiting_input'
  | 'hibernated'
  | 'exited'
  | 'error';

export type TeamBotTerminalReplay = {
  cols: number;
  rows: number;
  steps: Array<
    | { type: 'data'; data: string }
    | { type: 'resize'; cols: number; rows: number }
  >;
  truncated: boolean;
};

export type TeamBotTerminalSlot = {
  roomId: string;
  botId: string;
  botName: string;
  botTitle: string;
  avatarId: string;
  engineId: string;
  engineName: string;
  supportsResume: boolean;
  kind: TeamBotTerminalKind;
  status: TeamBotTerminalStatus;
  awaitingInput: boolean;
  cwd: string;
  branchName: string;
  isolated: boolean;
  exitCode: number | null;
  error: string;
  sequence: number;
  engineSessionId: string;
  bracketedPaste: boolean;
  hibernatedSnapshot: string;
  lastActivityAt: number;
  startedAt: number;
  activeTaskId: string;
  activeTaskSeqNo: number;
  activeTaskTitle: string;
  activeTaskBranch: string;
  replay?: TeamBotTerminalReplay;
  delta?: string;
  replayMode?: 'noop' | 'delta' | 'snapshot';
};

export type TeamWallSnapshot = {
  roomId: string;
  workspace: string;
  activePtyCount: number;
  maxActiveBotTerminals: number;
  cliWallIsolationMode: TeamWallIsolationMode;
  slots: TeamBotTerminalSlot[];
};

export type TeamWallRoomBadge = {
  runningCount: number;
  awaitingCount: number;
  hibernatedCount: number;
};

export type TeamWallEvent =
  | { type: 'data'; roomId: string; botId: string; data: string; sequence: number }
  | { type: 'slot'; roomId: string; botId: string; slot: TeamBotTerminalSlot }
  | { type: 'exit'; roomId: string; botId: string; exitCode: number; signal: string | number | null; slot: TeamBotTerminalSlot };

export type TeamWallBroadcastResult = {
  ok: boolean;
  roomId: string;
  results: Array<{
    botId: string;
    botName: string;
    mode: TeamBotTerminalKind;
    ok: boolean;
    usedBracketedPaste?: boolean;
    error?: string;
  }>;
};
