/** JSON-safe aggregate and request-event DTOs returned by Studio SQLite. */

import type { RequestTrace } from './chat-types';

export type UsageCurrency = 'USD' | 'CNY';
export type BillingMode = 'auto' | 'plan' | 'free';
export type PricingStatus =
  | 'provider_reported'
  | 'user_override'
  | 'catalog_exact'
  | 'catalog_inferred'
  | 'plan'
  | 'free'
  | 'unpriced';

export type UsageCurrencySettings = {
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
};

export type ModelPricingTier = {
  inputTokensAbove: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
};

export type ModelPricingConfig = {
  billingMode: 'auto';
  pricingMultiplier: number;
} | {
  billingMode: BillingMode;
  pricingMultiplier?: never;
  currency: UsageCurrency;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  tiers?: ModelPricingTier[];
};

export type EffectiveModelPricing = {
  pricingStatus: PricingStatus;
  currency: UsageCurrency;
  rates: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h?: number;
    tiers?: ModelPricingTier[];
  } | null;
  providerMultiplier: number;
  modelMultiplier?: number;
  inferred?: boolean;
  matchedRef: string;
};

export type UsageProject = { workspace: string; name: string; removed: boolean };
export type UsageProjectScope = { workspace?: string; includeRemoved?: boolean };

export type UsageTotals = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: number;
  requests: number;
  activeDays: number;
};

export type UsageDay = UsageTotals & {
  day: string;
};

export type UsageModel = UsageTotals & {
  providerId: string;
  providerName: string;
  modelId: string;
  displayName: string;
};

export type UsageActiveModel = {
  providerId: string;
  providerName: string;
  modelId: string;
  displayName: string;
};

export type UsageFilterModel = UsageActiveModel & {
  enabled: boolean;
  inUse: boolean;
};

export type UsageModelDay = UsageDay & UsageActiveModel;

/** Inclusive local-day window resolved by the main process for one section. */
export type UsageWindow = {
  all: boolean;
  days: number | null;
  sinceDay: string | null;
  untilDay: string | null;
};

export type UsageModelMix = {
  generatedAt: number;
  window: UsageWindow;
  totals: UsageTotals;
  models: UsageModel[];
};

export type UsageAnalyticsSnapshot = {
  generatedAt: number;
  days: number;
  sinceDay: string;
  collection: {
    enabled: boolean;
    store: 'studio-sqlite';
  };
  allTime: UsageTotals & {
    currentStreak: number;
    longestStreak: number;
  };
  range: UsageTotals;
  daily: UsageDay[];
  dailyModels: UsageModelDay[];
  filterModels: UsageFilterModel[];
  projects: UsageProject[];
  currency?: UsageCurrencySettings;
};

export type RequestEventOutcome = 'done' | 'length' | 'aborted' | 'failed';
export type RequestEventSourceKind =
  | 'conversation'
  | 'temporary'
  | 'subagent'
  | 'plan'
  | 'compaction'
  | 'title'
  | 'diagram'
  | 'other';

export type RequestEventCostBreakdown = {
  pricingStatus?: PricingStatus;
  currency?: UsageCurrency;
  rates?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h?: number;
  };
  parts?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  tierAbove?: number;
  serviceTierMultiplier?: number;
  serviceTier?: string;
  providerMultiplier?: number;
  modelMultiplier?: number;
  matchedRef?: string;
  reportedTotal?: number;
  referenceCostUsd?: number;
  usageIncomplete?: boolean;
};

export type RequestEventItem = {
  requestId: string;
  startedAt: number;
  finishedAt: number;
  day: string;
  providerId: string;
  providerName: string;
  modelId: string;
  displayName: string;
  api: string;
  reasoning: string;
  serviceTier: string;
  status: 'done' | 'failed';
  stopReason: string;
  outcome: RequestEventOutcome;
  errorMessage: string;
  providerResponseId: string;
  tps: number;
  ttftMs: number | null;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite1hTokens: number;
  cacheHitRatio: number | null;
  usageIncomplete: boolean;
  costUsd: number;
  costNative: number;
  costCurrency: UsageCurrency;
  fxRateToUsd: number;
  pricingStatus: PricingStatus;
  costBreakdown: RequestEventCostBreakdown | null;
  conversationPublicId: string;
  conversationTitle: string;
  conversationExists: boolean;
  workspace: string;
  workspaceName: string;
  sourceKind: RequestEventSourceKind;
  durableTaskId: string;
  attempt: number;
  hasTrace: boolean;
};

export type RequestEventsSummary = {
  totalRequests: number;
  successCount: number;
  failedCount: number;
  planCount: number;
  unpricedCount: number;
  inferredCount: number;
  avgCacheHitRatio: number | null;
  medianDurationMs: number | null;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  totalNativeCny: number;
  totalNativeUsd: number;
};

export type RequestEventsQuery = {
  query?: string;
  modelKey?: string;
  providerId?: string;
  modelId?: string;
  conversationId?: string;
  workspace?: string;
  sourceKind?: RequestEventSourceKind | 'all';
  outcome?: RequestEventOutcome | 'all';
  pricingGroup?: 'all' | 'billed' | 'plan' | 'free' | 'unpriced';
  sinceDay?: string;
  untilDay?: string;
  lowCacheOnly?: boolean;
  retriesOnly?: boolean;
  hasTraceOnly?: boolean;
  cursor?: string | null;
  offset?: number;
  limit?: number;
};

export type RequestEventsPage = {
  items: RequestEventItem[];
  nextCursor: string | null;
  totalCount: number;
  summary: RequestEventsSummary;
  collectionEnabled: boolean;
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
  generatedAt: number;
};

export type RequestEventDetailResponse = {
  event: RequestEventItem;
  trace?: RequestTrace;
  traceUnavailableReason?: 'pruned' | 'not_captured' | 'disabled';
};

export type RequestEventConversationOption = {
  id: string;
  title: string;
  workspace: string;
  workspaceName: string;
  exists: boolean;
  archived: boolean;
  requests: number;
  lastAt: number;
};

export type RequestEventFilterOptions = {
  models: UsageFilterModel[];
  conversations: RequestEventConversationOption[];
  projects: UsageProject[];
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
};

export type TurnRequestsResponse = {
  items: RequestEventItem[];
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
};

export type RequestEventRecordedNotice = {
  requestId: string;
  boardEventId?: string;
  finishedAt: number;
  status: 'done' | 'failed';
  conversationPublicId: string;
};

export type ConversationTpsPoint = {
  tps: number;
  at: number;
  modelId: string;
  durationMs: number;
  live?: boolean;
};

export type ConversationMetricsSummary = {
  conversationId: string;
  hasData: boolean;
  steps: number;
  compactionCount: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cacheHitRatio: number | null;
  billedCostUsd: number;
  referenceCostUsd: number;
  displayCurrency: UsageCurrency;
  usdToCnyRate: number;
  avgTps: number;
  peakTps: number;
  latestTps: number;
  tpsSeries: ConversationTpsPoint[];
  modelDurationMs: number;
  toolDurationMs: number;
  latestTtftMs: number | null;
  avgTtftMs: number | null;
  running: boolean;
  stage: string;
  recentModel: string;
  recentProvider: string;
  latestContextTokens?: number;
  latestContextAt?: number | null;
  latestTraceStats?: import('./chat-types').RequestTrace['stats'] | null;
  branchCount?: number;
  runningBranches?: number;
  primaryConversationId?: string;
};

export type ModelPricingOverviewProvider = {
  id: string;
  name: string;
  icon?: string;
  enabled: boolean;
  billingMode: BillingMode;
  pricingMultiplier: number;
  pricingCurrency: UsageCurrency | '';
  allowInferredPricing: boolean;
};

export type ModelPricingOverviewItem = {
  id: string;
  providerId: string;
  providerName: string;
  providerIcon?: string;
  providerEnabled: boolean;
  providerBillingMode: BillingMode;
  providerMultiplier: number;
  modelId: string;
  name: string;
  enabled: boolean;
  isDefault: boolean;
  contextWindow?: number;
  maxTokens?: number;
  supportsImages: boolean;
  reasoning: boolean;
  thinkingLevels: string[];
  pricing: ModelPricingConfig | null;
  effectivePricing: EffectiveModelPricing;
  standardPricing: EffectiveModelPricing;
  origin: 'builtin' | 'configured' | 'override';
};

export type ModelPricingOverviewSnapshot = {
  currency: UsageCurrencySettings;
  catalogUpdatedAt: number | null;
  providers: ModelPricingOverviewProvider[];
  items: ModelPricingOverviewItem[];
};
