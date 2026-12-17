import type { SubagentProfile, SubagentProfileResources } from './subagent-types';

export type TeamBotRoleKind = 'lead' | 'worker' | 'reviewer' | 'researcher';
export type TeamIsolationMode = 'worktree' | 'workspace';
export type TeamDeliveryMode = 'merge' | 'apply' | 'pr';
export type TeamEnginePermissionMode = 'cli_default' | 'workspace_auto' | 'full_auto';
export type TeamEngineLaunchMode = 'chat' | 'terminal';
export type TeamEngineReasoning = import('./model-types').ThinkingLevel;
export type TeamCapabilityMode = 'cli_native' | 'overlay_studio';
export type TeamVisualTheme = 'anime' | 'sculpture';

// ---- Multi-Agent Workbench v2.0 Core Domain Types ----
export type TeamThreadKind = 'standalone' | 'orchestrator' | 'worker' | 'race_group';
export type TeamThreadDisplayState = 'pending' | 'running' | 'needs_you' | 'ready' | 'settled';
export type TeamThreadLaunchMode = 'direct' | 'plan' | 'autonomous' | 'race';
export type TeamThreadTab = 'board' | 'chat' | 'terminal' | 'diff';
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

export type TeamBot = Pick<SubagentProfile, 'id' | 'name'> & Partial<Omit<SubagentProfile, 'id' | 'name'>> & {
  hasExecutionBinding?: boolean;
  title?: string;
  roleKind?: TeamBotRoleKind;
  engineId?: string;
  engineModel?: string;
  engineReasoning?: TeamEngineReasoning;
  enginePermissionMode?: TeamEnginePermissionMode;
  engineLaunchMode?: TeamEngineLaunchMode;
  executionHostId?: string;
  capabilityMode?: TeamCapabilityMode;
  enableTeamMcp?: boolean;
  customEngine?: TeamCustomEngineConfig;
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
  harnessProfileId?: string;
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
  boardAutoDraw?: boolean;
  boardDefaultMode?: import('../features/team/board-v2').BoardMode;
  boardModelRef?: string;
  boardImageModelRef?: string;
  boardAutoImage?: boolean;
  maxConcurrentTasks: number;
  globalConcurrencyCap: number;
  defaultDeliveryByWorkspace: Record<string, TeamDeliveryMode>;
  maxAutoRelays?: number;
  autoReviewOnComplete?: boolean;
  defaultReviewerBotId?: string;
  autoCleanupWorktreeOnDelivery?: boolean;
  defaultIsolation?: TeamIsolationMode;
  defaultEngineId?: string;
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
  readingActivity?: { id: string; seq?: number; tools: number; name?: string; chars: number };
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
  boardNodes?: Array<Record<string, unknown>>;
  boardThumbnailSvg?: string;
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

export type BoardAnswerAnchor = { roundId: string; answerEventId: string };
export type BoardFileRef = {
  path: string;
  name: string;
  kind: 'workspace' | 'attachment';
  isDirectory?: boolean;
  marker?: string;
};
export type BoardImageInput = { dataUrl: string; alt?: string };
export type TeamThreadMessage = {
  content: string;
  requestId?: string;
  focus?: string;
  from?: BoardAnswerAnchor;
  quoted?: BoardAnswerAnchor;
  contextAnswerIds?: string[];
  referencedFiles?: BoardFileRef[];
  images?: BoardImageInput[];
};
export type BoardAsset = { assetId: string; alt: string; removable?: boolean; ownerEventId?: string };
export type BoardDrawingProgress = {
  preview?: import('../features/team/board-v2').BoardCanvasScene;
  answerEventId?: string;
  phase: 'connecting' | 'thinking' | 'drafting';
  thinkingChars: number;
  textChars: number;
  thinkingTail?: string;
  textTail?: string;
  mode?: string;
  model?: string;
  startedAt: number;
};
export type BoardDrawingTrace = {
  model: string;
  mode: string;
  durationMs: number;
  thinkingChars: number;
  textChars: number;
  thinking?: string;
  status: string;
  completedAt: number;
};
export type BoardDrawingRecord = {
  revisionId: string;
  scene: NonNullable<BoardDrawing['scene']>;
  trace?: BoardDrawingTrace;
  output?: string;
  widgetText?: string;
};
export type BoardDrawing = {
  scene:
    | import('../features/team/board-v2').BoardCanvasScene
    | import('../features/team/board-v2').BoardWidget
    | import('../features/team/board-v2').BoardHtmlCard
    | null;
  fallbackScene?: import('../features/team/board-v2').BoardCanvasScene;
  cardState?: import('../features/team/board-v2').BoardCardState;
  drawingStatus?: 'generating';
  drawingProgress?: BoardDrawingProgress;
  trace?: BoardDrawingTrace;
  retryMode?: import('../features/team/board-v2').BoardMode;
  issue?: 'incomplete' | 'limit' | 'references' | 'values' | 'canvas' | 'widget' | 'html' | 'policy' | 'mode' | 'format';
  imageStatus?: 'generating' | 'failed';
  revisionId: string;
  live?: boolean;
  availableModes?: Array<'html' | 'sketch' | 'interactive' | 'image'>;
  assets?: BoardAsset[];
  reason?: string;
};

export type TeamThreadRuntimeLocation = {
  kind: 'worktree' | 'worktree_pending' | 'shared';
  branch: string;
  cwd: string;
  baseBranch?: string;
  hadMissingWorktree?: boolean;
};

export type TeamThreadDetail = {
  thread: TeamThread;
  runtimeLocation?: TeamThreadRuntimeLocation | null;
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
  referencedFiles?: BoardFileRef[];
  images?: BoardImageInput[];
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

export type TeamReviewProgress = {
  active: boolean;
  stage: 'preparing' | 'reviewing' | 'reading' | 'thinking' | 'writing' | 'saving' | 'done';
  reviewerName?: string;
  filesCount?: number;
  detail?: string;
  chars?: number;
  startedAt?: number;
};

export type TeamStateChangedEvent = {
  workspace?: string;
  kind?: 'thread' | 'blackboard' | 'bot' | 'template' | 'settings';
  id?: string;
  meta?: boolean;
  deleted?: boolean;
  streaming?: boolean;
  streamEvent?: {
    id: string;
    content: string;
    payload: Record<string, unknown>;
  };
  drawingProgress?: BoardDrawingProgress;
  reviewProgress?: TeamReviewProgress;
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
  shell?: string;
  status: 'idle' | 'running' | 'hibernated' | 'exited' | 'error';
  cwd: string;
  branchName: string;
  isolated: boolean;
  port: number;
  exitCode: number | null;
  error: string;
  sequence: number;
  createdAt?: number;
  createdNow?: boolean;
  lastActivityAt: number;
  replay?: TeamThreadTerminalReplay;
  delta?: string;
  replayMode?: 'noop' | 'delta' | 'snapshot';
};

export type TeamThreadTerminalEvent =
  | { type: 'data'; threadId: string; data: string; sequence: number; chunks?: Array<{ sequence: number; data: string }> }
  | { type: 'status'; threadId: string; terminal: TeamThreadTerminalState };

export type TeamBotResources = SubagentProfileResources & {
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

export type TeamMicroDiagramNode = {
  id: string;
  label: string;
  kind?: 'box' | 'db' | 'warn' | 'ok';
};

export type TeamMicroDiagramEdge = {
  from: string;
  to: string;
  label?: string;
};

export type TeamDecisionOptionDiagram = {
  option: string;
  recommended?: boolean;
  tagline: string;
  nodes: TeamMicroDiagramNode[];
  edges: TeamMicroDiagramEdge[];
  seed?: number;
};

export type TeamDecisionMicroDiagramsResult = {
  question: string;
  generatedAt: number;
  fallback: boolean;
  diagrams: TeamDecisionOptionDiagram[];
};
