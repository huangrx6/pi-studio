/**
 * Studio SQLite 共享编码、行投影与归属归一化工具。
 *
 * 供 `studio-db.cjs` 与 `core/db/*-repo.cjs` 各领域仓库共用，避免重复实现。
 */
const fs = require('node:fs');
const path = require('node:path');
const {
  SECURE_STORAGE_UNAVAILABLE,
  decryptValue,
  decryptValueAsync,
  encryptValue,
  encryptValueAsync,
} = require('../secure-value.cjs');
const { normalizeThinkingLevels } = require('../settings/thinking-levels.cjs');
const {
  PRICING_STATUSES,
  normalizeCurrency,
  normalizeModelPricingConfig,
  normalizeProviderBillingConfig,
} = require('../settings/pricing.cjs');

const USAGE_REQUEST_LEDGER_LIMIT = 8_192;
const USAGE_REQUEST_PRUNE_BATCH = 256;
const METRIC_REQUEST_HISTORY_LIMIT = 8;
const REQUEST_TRACE_HISTORY_LIMIT = 48;
const REQUEST_EVENTS_LIMIT = 50_000;
const REQUEST_EVENTS_PRUNE_BATCH = 256;
// Non-Durable redraws use the existing "other" storage category. Their
// request key identifies the originating answer even after another turn,
// a session fork or pruning of the board's short reading history.
const DIAGRAM_REQUEST_PREFIX = 'board-diagram:';
function diagramRequestPrefix(answerId) {
  return DIAGRAM_REQUEST_PREFIX + encodeURIComponent(answerId).replaceAll('*', '%2A') + ':';
}
const REQUEST_EVENT_SOURCE_KINDS = new Set([
  'conversation',
  'temporary',
  'subagent',
  'plan',
  'compaction',
  'title',
  'other',
]);
const PRICING_STATUS_SET = new Set(PRICING_STATUSES);
const OWNERSHIP_ORIGINS = new Set(['plugin', 'user', 'builtin']);

// Uninstall stages the code directory before deleting its database row.
// Resolve the surviving parent so workspace aliases still revoke the same grant.
function extensionTrustPath(file) {
  const absolute = path.resolve(file);
  if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
  const parent = path.dirname(absolute);
  return parent === absolute ? absolute : path.join(extensionTrustPath(parent), path.basename(absolute));
}

function projectOwnership(row = {}) {
  const origin = OWNERSHIP_ORIGINS.has(row.origin) ? row.origin : 'user';
  const ownerPluginId = typeof row.owner_plugin_id === 'string'
    ? row.owner_plugin_id
    : (typeof row.ownerPluginId === 'string' ? row.ownerPluginId : '');
  return {
    ownerPluginId: ownerPluginId.trim(),
    origin,
    managed: Boolean(row.managed),
    userOverride: Boolean(row.user_override ?? row.userOverride),
  };
}

function resolveOwnership(input = {}, current) {
  const hasOrigin = OWNERSHIP_ORIGINS.has(input.origin);
  const hasOwner = typeof input.ownerPluginId === 'string';
  const hasManaged = input.managed === true || input.managed === false;
  const hasOverride = input.userOverride === true || input.userOverride === false;
  const origin = hasOrigin
    ? input.origin
    : (current?.origin && OWNERSHIP_ORIGINS.has(current.origin) ? current.origin : 'user');
  let ownerPluginId = hasOwner
    ? input.ownerPluginId.trim()
    : (current?.ownerPluginId || '');
  if (origin !== 'plugin') ownerPluginId = hasOwner ? ownerPluginId : '';
  const managed = hasManaged
    ? Boolean(input.managed)
    : (current ? Boolean(current.managed) : origin === 'plugin');
  const userOverride = hasOverride
    ? Boolean(input.userOverride)
    : Boolean(current?.userOverride);
  return {
    ownerPluginId: origin === 'plugin' ? ownerPluginId : '',
    origin,
    managed: origin === 'plugin' ? managed : false,
    userOverride,
  };
}

function json(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function encode(value) {
  return JSON.stringify(value ?? null);
}

// Reading Studio metadata must remain available when the OS credential store
// is temporarily unavailable (for example while a development Electron
// process is starting). Keep encrypted values in SQLite untouched and expose
// an empty projection until safeStorage becomes available again. Writes still
// fail closed through encryptValue/encryptValueAsync.
function decryptValueForRead(value) {
  try {
    return decryptValue(value);
  } catch (error) {
    if (error?.code === SECURE_STORAGE_UNAVAILABLE) return undefined;
    throw error;
  }
}

async function decryptValueForReadAsync(value) {
  try {
    return await decryptValueAsync(value);
  } catch (error) {
    if (error?.code === SECURE_STORAGE_UNAVAILABLE) return undefined;
    throw error;
  }
}

function decodeSecretMap(value) {
  const decoded = decryptValueForRead(json(value, {}));
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return {};
  return Object.fromEntries(
    Object.entries(decoded)
      .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
  );
}

function encodeSecretMap(value) {
  const normalized = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
      )
    : {};
  return encode(encryptValue(normalized));
}

async function decodeSecretMapAsync(value, strict = false) {
  const decoded = await decryptValueAsync(json(value, strict ? null : {}));
  if (strict && (!decoded || typeof decoded !== 'object' || Array.isArray(decoded))) throw new Error('无法检查 MCP 凭据，请检查系统安全存储。');
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return {};
  return Object.fromEntries(
    Object.entries(decoded)
      .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
  );
}

async function encodeSecretMapAsync(value) {
  const normalized = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
      )
    : {};
  return encode(await encryptValueAsync(normalized));
}

function tokenCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function usageCost(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function usageDay(value, at) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(Number.isFinite(at) ? at : Date.now());
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function metricNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function normalizeProviderRow(row) {
  if (!row) return undefined;
  const billing = normalizeProviderBillingConfig(row);
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    api: row.api,
    icon: row.icon || '',
    modelsUrl: row.models_url || '',
    quota: json(row.quota_config, null),
    mediaModels: json(row.media_models, { speech: [], image: [] }),
    billingMode: billing.billingMode,
    pricingMultiplier: billing.pricingMultiplier,
    pricingCurrency: billing.pricingCurrency,
    allowInferredPricing: billing.allowInferredPricing,
    builtin: Boolean(row.builtin),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeModelRow(row) {
  if (!row) return undefined;
  return {
    providerId: row.provider_id,
    modelId: row.model_id,
    name: row.name,
    api: row.api,
    contextWindow: row.context_window ?? undefined,
    maxTokens: row.max_tokens ?? undefined,
    supportsImages: Boolean(row.supports_images),
    reasoning: Boolean(row.reasoning),
    thinkingLevels: row.thinking_levels === null || row.thinking_levels === undefined
      ? undefined
      : normalizeThinkingLevels(json(row.thinking_levels, []), Boolean(row.reasoning)),
    metadataSource: row.metadata_source || 'legacy',
    pricing: normalizeModelPricingConfig(row.pricing_json),
    enabled: Boolean(row.enabled),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeUsageRow(row) {
  if (!row) return undefined;
  const input = tokenCount(row.input_tokens);
  const output = tokenCount(row.output_tokens);
  const cacheRead = tokenCount(row.cache_read_tokens);
  const cacheWrite = tokenCount(row.cache_write_tokens);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: usageCost(row.cost),
    requests: tokenCount(row.requests),
  };
}

function normalizeMetricRequestRow(row) {
  if (!row) return undefined;
  return {
    requestId: row.request_id,
    conversationId: row.conversation_id,
    startedAt: Number(row.started_at) || 0,
    finishedAt: Number(row.finished_at) || 0,
    status: row.status === 'failed' ? 'failed' : 'done',
    providerId: row.provider_id || 'unknown',
    modelId: row.model_id || 'unknown',
    tps: metricNumber(row.tps),
    ttftMs: row.ttft_ms === null ? undefined : metricNumber(row.ttft_ms),
    durationMs: metricNumber(row.duration_ms),
    input: tokenCount(row.input_tokens),
    output: tokenCount(row.output_tokens),
    cacheRead: tokenCount(row.cache_read_tokens),
    cacheWrite: tokenCount(row.cache_write_tokens),
    cost: usageCost(row.cost),
  };
}

function normalizeRequestEventRow(row) {
  if (!row) return undefined;
  const status = row.status === 'failed' ? 'failed' : 'done';
  const stopReason = typeof row.stop_reason === 'string' ? row.stop_reason : '';
  const outcome = status === 'failed' || stopReason === 'error'
    ? 'failed'
    : stopReason === 'aborted'
      ? 'aborted'
      : stopReason === 'length'
        ? 'length'
        : 'done';
  return {
    requestId: row.request_id,
    startedAt: Number(row.started_at) || 0,
    finishedAt: Number(row.finished_at) || 0,
    day: row.day || usageDay(undefined, Number(row.started_at) || 0),
    conversationId: row.conversation_id || '',
    conversationPublicId: row.conversation_public_id || '',
    conversationTitle: row.live_conversation_title || row.conversation_title || '',
    conversationExists: row.conversation_exists !== undefined
      ? Boolean(row.conversation_exists)
      : Boolean(row.conversation_public_id),
    workspace: row.workspace || '',
    sourceKind: row.source_kind === 'other' && row.request_id.startsWith(DIAGRAM_REQUEST_PREFIX)
      ? 'diagram' : REQUEST_EVENT_SOURCE_KINDS.has(row.source_kind) ? row.source_kind : 'conversation',
    providerId: row.provider_id || 'unknown',
    modelId: row.model_id || 'unknown',
    api: row.api || '',
    reasoning: row.reasoning || '',
    serviceTier: row.service_tier || '',
    status,
    stopReason,
    outcome,
    errorMessage: row.error_message || '',
    providerResponseId: row.provider_response_id || '',
    tps: metricNumber(row.tps),
    ttftMs: row.ttft_ms === null || row.ttft_ms === undefined ? null : metricNumber(row.ttft_ms),
    durationMs: metricNumber(row.duration_ms),
    inputTokens: tokenCount(row.input_tokens),
    outputTokens: tokenCount(row.output_tokens),
    cacheReadTokens: tokenCount(row.cache_read_tokens),
    cacheWriteTokens: tokenCount(row.cache_write_tokens),
    cacheWrite1hTokens: tokenCount(row.cache_write_1h_tokens),
    usageIncomplete: Boolean(row.usage_incomplete),
    costUsd: usageCost(row.cost_usd),
    costNative: usageCost(row.cost_native),
    costCurrency: normalizeCurrency(row.cost_currency, 'USD'),
    fxRateToUsd: Number.isFinite(Number(row.fx_rate_to_usd)) && Number(row.fx_rate_to_usd) > 0
      ? Number(row.fx_rate_to_usd)
      : 1,
    pricingStatus: PRICING_STATUS_SET.has(row.pricing_status) ? row.pricing_status : 'unpriced',
    costBreakdown: json(row.cost_breakdown_json, null),
    durableTaskId: row.durable_task_id || '',
    attempt: Number.isSafeInteger(Number(row.attempt)) && Number(row.attempt) > 0 ? Number(row.attempt) : 1,
    traceConversationKey: row.trace_conversation_key || '',
    traceRequestId: row.trace_request_id || '',
    hasTrace: Boolean(row.has_trace),
  };
}

module.exports = {
  DIAGRAM_REQUEST_PREFIX,
  diagramRequestPrefix,
  METRIC_REQUEST_HISTORY_LIMIT,
  PRICING_STATUS_SET,
  REQUEST_EVENTS_LIMIT,
  REQUEST_EVENTS_PRUNE_BATCH,
  REQUEST_EVENT_SOURCE_KINDS,
  REQUEST_TRACE_HISTORY_LIMIT,
  USAGE_REQUEST_LEDGER_LIMIT,
  USAGE_REQUEST_PRUNE_BATCH,
  decodeSecretMap,
  decodeSecretMapAsync,
  decryptValueForRead,
  decryptValueForReadAsync,
  encode,
  encodeSecretMap,
  encodeSecretMapAsync,
  extensionTrustPath,
  json,
  metricNumber,
  normalizeMetricRequestRow,
  normalizeModelRow,
  normalizeProviderRow,
  normalizeRequestEventRow,
  normalizeUsageRow,
  projectOwnership,
  resolveOwnership,
  tokenCount,
  usageCost,
  usageDay,
};
