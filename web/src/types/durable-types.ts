import type { ChatMessage, RequestTrace, TurnDiff } from './chat-types';
import type { ModelSelection } from './model-types';

/** Existing rows may still carry the pre-/goal kind; new product logic ignores it. */
export type ConversationKind = 'conversation' | 'durable';

export type LongTaskStatus =
  | 'idle'
  | 'active'
  | 'paused'
  | 'blocked'
  | 'completed'
  | 'failed';

export type LongTaskState = {
  goalId?: string;
  enabled: boolean;
  goal: string;
  completionCriteria: string;
  status: LongTaskStatus;
  iteration: number;
  lastProgress: string;
  nextStep: string;
  pauseReason: string;
  completionSummary: string;
  blockReason: string;
  createdAt: number;
  updatedAt: number;
  completedAt: number;
  blockedAt: number;
};

export type ConversationSummary = {
  id: string;
  cwd: string;
  title: string;
  kind: ConversationKind;
  goal: string;
  pinned: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  lastDurationMs?: number;
  messageCount?: number;
  running?: boolean;
  longTask?: LongTaskState;
};

/** 现有数据行可能仍保留历史 kind；新逻辑不区分。 */
export type ContinueReason = 'aborted' | 'error' | 'turn_limit' | 'unanswered';

export type ConversationPageCursor = string;
export type ConversationPosition = { entryId: number; offset: number };
export type TranscriptPageState = { sessionId: string; page: { hasOlder?: boolean; hasNewer?: boolean; nextCursor?: string; olderCursor?: string } };

export type ConversationPage = ConversationSummary & {
  messages: ChatMessage[];
  model: ModelSelection;
  requestTraces: RequestTrace[];
  turnDiffs: TurnDiff[];
  page: {
    hasOlder: boolean;
    hasNewer?: boolean;
    nextCursor?: ConversationPageCursor;
    olderCursor?: ConversationPageCursor;
  };
  messageStart: number;
  running: boolean;
  runStartedAt?: number;
  canContinue?: boolean;
  continueReason?: ContinueReason;
  requestId: string;
  compacting: boolean;
  generation?: ChatMessage;
  retry?: { at: number; error: string };
  inbox: unknown[];
  tools: unknown[];
  nestedTools: unknown[];
  usage?: unknown;
  agent: Record<string, unknown>;
};

export type ConversationSnapshot = ConversationSummary & {
  model: ModelSelection;
  requestTraces: RequestTrace[];
  turnDiffs?: TurnDiff[];
  running: boolean;
  runStartedAt?: number;
  canContinue?: boolean;
  continueReason?: ContinueReason;
  requestId: string;
  compacting: boolean;
  generation?: ChatMessage;
  retry?: { at: number; error: string };
  inbox: unknown[];
  tools: unknown[];
  nestedTools: unknown[];
  usage?: unknown;
  agent: Record<string, unknown>;
};

/** 会话内容搜索的一条结果：条目 id（与消息 sourceIndex 一致）与可读片段。 */
export type ConversationSearchItem = {
  sourceIndex: number;
  snippet: string;
};

export type ConversationSearchResult = {
  id: string;
  items: ConversationSearchItem[];
  total: number;
};

export type ConversationOutline = {
  id: string;
  items: Array<{
    sourceIndex: number;
    text: string;
    timestamp?: number;
  }>;
  totalMessages: number;
};

export type ConversationSubmitInput = {
  id: string;
  text: string;
  requestId: string;
  whenBusy?: 'steer' | 'followUp' | 'reject';
  mentions?: string[];
  attachments?: string[];
  images?: Array<{ type: 'image'; data: string; mimeType: string; name?: string }>;
};

export type ConversationSubmitResult = {
  conversationId: string;
  submissionId: string;
  requestId: string;
  admitted: true;
  status: 'queued' | 'placed' | 'done' | 'unanswered' | 'unknown';
  whenBusy: 'steer' | 'followUp' | 'reject';
  /** The Durable input is committed; only the Studio projection needs refresh. */
  postCommitError?: string;
};

export type ConversationEditInput = {
  id: string;
  entryId: number;
  text: string;
  requestId: string;
  mentions?: string[];
};

export type ConversationEditResult = ConversationSubmitResult & {
  editedEntryId: number;
  markerId: string;
};

export type ConversationTaskNode = {
  id: string;
  kind: string;
  conversationId: string;
  owner?: string;
  background: boolean;
  abortRequested: boolean;
  blocked?: {
    reason: 'missing_task' | 'task_too_old' | 'migration_failed' | 'restart_limit';
  };
  state:
    | { status: 'pending' | 'running'; phase: string }
    | { status: 'waiting'; phase: string; on: string[]; policy: 'allSettled' | 'failFast' }
    | { status: 'sleeping'; phase: string; until: number }
    | { status: 'completing'; outcome: 'completed' | 'failed' | 'aborted' | 'orphaned' | 'faulted' };
  conversations: string[];
};

export type ConversationTaskGraph = {
  conversationId: string;
  tasks: ConversationTaskNode[];
};

type EventBase<T extends string, P> = {
  type: T;
  conversationId: string;
  revision: number;
  payload: P;
};

export type ConversationEvent =
  | EventBase<'snapshot', {
      run?: { inputs: string[] };
      /** The whole Studio conversation, including owned background tasks. */
      running: boolean;
      runStartedAt?: number;
      generation?: ChatMessage;
      tools: unknown[];
      nestedTools: unknown[];
      compactions: unknown[];
      compactionFailure?: unknown;
      inbox: unknown[];
      agent: Record<string, unknown>;
      usage?: unknown;
    }>
  | EventBase<'run.started' | 'run.completed', { inputs: string[]; running: boolean; runStartedAt?: number }>
  | EventBase<'run.failed', {
      taskId: string;
      kind: string;
      message: string;
      /** Pi Durable 1.5.0 的 `RunFailureReason`：model_error / no_model / aborted / … */
      reason?: string;
      detail?: string;
      running: boolean;
    }>
  | EventBase<'assistant.updated' | 'assistant.completed', { message: ChatMessage }>
  | EventBase<'transcript.appended', { messages: ChatMessage[] }>
  | EventBase<'request.trace', { trace: RequestTrace }>
  | EventBase<'todo.changed', { turnId?: string; runStartedAt?: number }>
  | EventBase<'inbox.updated', { items: unknown[] }>
  | EventBase<'agent.updated', { agent: Record<string, unknown> }>
  | EventBase<'usage.updated', { usage: unknown }>
  | EventBase<'retry.updated', { active: boolean; attempt: number; at?: number; errorMessage?: string }>
  | EventBase<'stream.closed', {
      reason: 'aborted' | 'ended' | 'listener_error' | 'failed';
    }>
  | EventBase<'compaction.started' | 'compaction.completed', Record<string, unknown>>
  | EventBase<'turn.diff', { diff: TurnDiff }>
  | EventBase<
      'tool.execution.started' | 'tool.execution.updated' | 'tool.execution.completed',
      Record<string, unknown>
    >;
