/**
 * Request Events service:
 * - Resolves request attribution (conversation / temporary chat / subagent / plan / compaction / title)
 * - Settles multi-provider, multi-currency costs via pricing-engine.cjs
 * - Persists to Studio SQLite `request_events` + updates `usage_daily`
 * - Serves paginated, filterable Request Events queries, detail + lazy trace payloads,
 *   per-turn request lookup, CSV/JSON export, and historical cost recalculation.
 */

const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { diagramRequestPrefix } = require('../../core/db/db-helpers.cjs');
const { requestRate } = require('./runtime.cjs');
const {
  getStudioModelsRuntimeSync,
  loadCachedModelsDevCatalog,
  modelSources,
} = require('../models/index.cjs');
const { METRICS_EXTENSION_ID, getActiveMetricsRuntime } = require('./index.cjs');
const {
  DEFAULT_USD_TO_CNY_RATE,
  normalizeCurrency,
  normalizeFxRate,
  settleRequestEventCost,
} = require('./pricing-engine.cjs');
const { getWindow } = require('../../core/state.cjs');

const USAGE_DISPLAY_CURRENCY_KEY = 'studio.usage.displayCurrency';
const USAGE_USD_TO_CNY_RATE_KEY = 'studio.usage.usdToCnyRate';

function readUsageCurrencySettings(db) {
  const displayCurrency = normalizeCurrency(db.getSetting(USAGE_DISPLAY_CURRENCY_KEY, 'USD'), 'USD');
  const usdToCnyRate = normalizeFxRate(db.getSetting(USAGE_USD_TO_CNY_RATE_KEY, DEFAULT_USD_TO_CNY_RATE));
  return { displayCurrency, usdToCnyRate };
}

function saveUsageCurrencySettings(db, patch = {}) {
  const current = readUsageCurrencySettings(db);
  const displayCurrency = patch.displayCurrency !== undefined
    ? normalizeCurrency(patch.displayCurrency, current.displayCurrency)
    : current.displayCurrency;
  const usdToCnyRate = patch.usdToCnyRate !== undefined
    ? normalizeFxRate(patch.usdToCnyRate)
    : current.usdToCnyRate;
  db.setSetting(USAGE_DISPLAY_CURRENCY_KEY, displayCurrency);
  db.setSetting(USAGE_USD_TO_CNY_RATE_KEY, usdToCnyRate);
  return { displayCurrency, usdToCnyRate };
}

function resolveRequestAttribution(db, request = {}) {
  const rawId = String(request.conversationId ?? '').trim();
  const taskName = String(request.taskName || '').toLowerCase();
  const isCompaction = taskName.includes('compact');
  let sourceKind = request.sourceKind || (isCompaction ? 'compaction' : 'conversation');
  let conversationPublicId = '';
  let conversationTitle = '';
  let workspace = '';
  let traceConversationKey = '';

  if (rawId) {
    // 1. Direct Studio conversation
    const direct = db.getConversation(rawId);
    if (direct) {
      conversationPublicId = direct.publicId || direct.id;
      conversationTitle = direct.title || '';
      workspace = direct.workspace || '';
      traceConversationKey = conversationPublicId;
      if (!isCompaction && !request.sourceKind) {
        try {
          const planRun = db.db.prepare(
            'SELECT 1 AS found FROM weave_plan_runs WHERE session_id = ? OR session_id = ? LIMIT 1',
          ).get(direct.id, conversationPublicId);
          if (planRun) sourceKind = 'plan';
        } catch {
          // Best-effort plan detection.
        }
      }
    } else if (/^\d+$/.test(rawId)) {
      // 2. Temporary chat
      try {
        const temp = db.db.prepare(
          'SELECT id, title FROM weave_temporary_chats WHERE durable_id = ? LIMIT 1',
        ).get(Number(rawId));
        if (temp) {
          sourceKind = isCompaction ? 'compaction' : 'temporary';
          conversationPublicId = `temp:${temp.id}`;
          conversationTitle = temp.title || '临时对话';
          traceConversationKey = conversationPublicId;
        }
      } catch {
        // Ignore if table unavailable in minimal test DBs.
      }

      // 3. Subagent child conversation -> walk durable_conversations.owner_conversation_id
      if (!conversationPublicId) {
        try {
          const hasDurableTable = db.db.prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'weave_durable_conversations'",
          ).get();
          if (hasDurableTable) {
            const owner = db.db.prepare(`
              WITH RECURSIVE owners(id, depth) AS (
                SELECT CAST(? AS INTEGER), 0
                UNION ALL
                SELECT c.owner_conversation_id, owners.depth + 1
                FROM weave_durable_conversations c
                JOIN owners ON c.id = owners.id
                WHERE c.owner_conversation_id IS NOT NULL AND owners.depth < 12
              )
              SELECT o.depth, conv.id, conv.public_id, conv.title, conv.workspace
              FROM owners o
              JOIN weave_conversations conv ON conv.id = CAST(o.id AS TEXT)
              ORDER BY o.depth ASC
              LIMIT 1
            `).get(rawId);
            if (owner) {
              sourceKind = isCompaction ? 'compaction' : (owner.depth > 0 ? 'subagent' : 'conversation');
              conversationPublicId = owner.public_id || owner.id;
              conversationTitle = owner.title || '';
              workspace = owner.workspace || '';
              traceConversationKey = rawId;
            }
          }
        } catch {
          // Best-effort subagent attribution.
        }
      }
    }
  } else if (!request.sourceKind) {
    sourceKind = 'other';
  }

  const taskId = String(request.taskId ?? '').trim();
  const attempt = Number.isSafeInteger(Number(request.attempt)) && Number(request.attempt) > 0
    ? Number(request.attempt)
    : 1;
  const traceRequestId = taskId ? `${taskId}:${attempt}` : '';

  return {
    sourceKind,
    conversationId: rawId,
    conversationPublicId,
    conversationTitle,
    workspace,
    traceConversationKey: traceConversationKey || conversationPublicId || rawId,
    traceRequestId,
    durableTaskId: taskId,
    attempt,
  };
}

function resolveCatalogsForPricing() {
  const runtime = getStudioModelsRuntimeSync();
  const modelsDev = loadCachedModelsDevCatalog();
  const official = runtime?.officialCatalog || [];
  return [modelsDev, official].filter((c) => Array.isArray(c) && c.length > 0);
}

function resolveCredentialType(db, providerId) {
  if (!providerId) return '';
  try {
    if (typeof db.readCredential === 'function') {
      return db.readCredential(providerId)?.type || '';
    }
    const row = db.db.prepare('SELECT value FROM weave_credentials WHERE provider_id = ?').get(providerId);
    if (!row?.value) return '';
    const parsed = JSON.parse(row.value);
    return parsed?.type || '';
  } catch {
    return '';
  }
}

function broadcastRequestEventRecorded(payload) {
  try {
    const win = getWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send('pi:request-event-recorded', payload);
  } catch {
    // Notification is best-effort.
  }
}

/**
 * Settle cost, attribute source, and persist a completed model request into both
 * `usage_daily` and `request_events` (plus `conversation_metric_requests` when applicable).
 */
function handleCompletedModelRequest(request, options = {}) {
  const db = options.database || getStudioDatabase();
  const attribution = resolveRequestAttribution(db, request);
  if (request.board) {
    // A manual redraw has no Durable task or message trace. A CLI thread
    // may not even have a Studio conversation, but it still owns this call.
    attribution.conversationPublicId ||= request.conversationId;
    attribution.conversationTitle ||= request.board.title;
    attribution.workspace ||= request.board.workspace;
    attribution.traceConversationKey = '';
  }
  const provider = db.getProvider(request.providerId);
  const modelRow = request.providerId && request.modelId
    ? db.getModel(request.providerId, request.modelId)
    : undefined;
  const allCatalogs = options.allCatalogs || resolveCatalogsForPricing();
  const exactCatalogSources = modelSources(allCatalogs, {
    providerId: request.providerId,
    baseUrl: provider?.baseUrl || '',
    modelId: request.modelId,
  });
  const { usdToCnyRate } = readUsageCurrencySettings(db);
  const credentialType = resolveCredentialType(db, request.providerId);
  const settled = settleRequestEventCost(request, {
    provider,
    modelRow,
    exactCatalogSources,
    allCatalogs,
    credentialType,
    fxRate: usdToCnyRate,
  });

  const normalizedCost = settled.costUsd;
  const recordForLegacy = {
    ...request,
    ...(request.board && { workspace: attribution.workspace }),
    cost: normalizedCost,
  };
  db.recordUsageRequest(recordForLegacy);
  if (attribution.conversationId && db.hasDurableConversation(attribution.conversationId)) {
    db.recordMetricRequest(recordForLegacy);
  }

  const inserted = db.recordRequestEvent({
    requestId: request.requestId,
    startedAt: request.at ?? request.startedAt,
    finishedAt: request.finishedAt,
    conversationId: attribution.conversationId,
    conversationPublicId: attribution.conversationPublicId,
    conversationTitle: attribution.conversationTitle,
    workspace: attribution.workspace,
    sourceKind: attribution.sourceKind,
    providerId: request.providerId,
    modelId: request.modelId,
    api: request.api || modelRow?.api || provider?.api || '',
    reasoning: request.reasoning || '',
    serviceTier: request.serviceTier || '',
    status: request.status,
    stopReason: request.stopReason || '',
    errorMessage: request.errorMessage || '',
    providerResponseId: request.providerResponseId || '',
    tps: request.tps,
    ttftMs: request.ttftMs,
    durationMs: request.durationMs,
    inputTokens: request.input,
    outputTokens: request.output,
    cacheReadTokens: request.cacheRead,
    cacheWriteTokens: request.cacheWrite,
    cacheWrite1hTokens: request.cacheWrite1h,
    usageIncomplete: settled.usageIncomplete,
    costUsd: settled.costUsd,
    costNative: settled.costNative,
    costCurrency: settled.costCurrency,
    fxRateToUsd: settled.fxRateToUsd,
    pricingStatus: settled.pricingStatus,
    costBreakdown: settled.costBreakdown,
    durableTaskId: attribution.durableTaskId,
    attempt: attribution.attempt,
    traceConversationKey: attribution.traceConversationKey,
    traceRequestId: attribution.traceRequestId,
  });

  if (inserted && options.broadcast !== false) {
    broadcastRequestEventRecorded({
      requestId: request.requestId,
      finishedAt: request.finishedAt || Date.now(),
      status: request.status === 'failed' ? 'failed' : 'done',
      conversationPublicId: attribution.conversationPublicId,
      ...(request.board && { boardEventId: request.board.answerId }),
    });
  }
  return { inserted, settled, attribution };
}

/** Only the separate redraw adapter enters here. Inline OpenUI is already
 * part of a metered model turn. Never collect its prompts or response text. */
function recordBoardDiagramRequest({ answerId, redrawId, thread, conversationId, usage, outcome, stopReason, ...metrics }, options = {}) {
  const db = options.database || getStudioDatabase();
  if (db.getExtension(METRICS_EXTENSION_ID)?.enabled === false) return;
  const errors = {
    timeout: '图解请求超时',
    provider_error: '图解模型调用失败',
    invalid_openui: '模型返回的图解未通过校验',
  };
  const cancelled = outcome === 'cancelled';
  const failed = !cancelled && outcome !== 'applied' && stopReason !== 'length';
  const request = {
    ...metrics,
    requestId: diagramRequestPrefix(answerId) + redrawId,
    sourceKind: 'other',
    conversationId: conversationId || 'team-task-' + thread.id,
    board: { answerId, workspace: thread.workspace, title: thread.title },
    status: failed ? 'failed' : 'done',
    stopReason: cancelled ? 'aborted' : failed ? 'error' : stopReason || 'stop',
    errorMessage: failed ? errors[outcome] || '图解请求失败' : '',
    input: usage?.input ?? usage?.inputTokens,
    output: usage?.output ?? usage?.outputTokens,
    cacheRead: usage?.cacheRead,
    cacheWrite: usage?.cacheWrite,
    cacheWrite1h: usage?.cacheWrite1h,
    cost: usage?.cost?.total,
    usageIncomplete: !usage || (usage.input ?? usage.inputTokens) == null || (usage.output ?? usage.outputTokens) == null,
  };
  request.tps = requestRate(request);
  return handleCompletedModelRequest(request, options);
}

function buildNamingLookup(db) {
  const providers = new Map(db.listProviders().map((entry) => [entry.id, entry.name]));
  const models = new Map(
    db.listModels().map((entry) => [`${entry.providerId}/${entry.modelId}`, entry.name]),
  );
  const workspaces = new Map(db.listWorkspaces().map((entry) => [entry.cwd, entry.name]));
  return {
    providerName: (providerId) => providers.get(providerId) || providerId,
    displayName: (providerId, modelId) => models.get(`${providerId}/${modelId}`) || modelId,
    workspaceName: (cwd) => (cwd ? (workspaces.get(cwd) || path.basename(cwd) || cwd) : ''),
  };
}

function cacheHitRatioForEvent(event) {
  const totalInput = event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens;
  if (totalInput <= 0 || event.cacheReadTokens + event.cacheWriteTokens <= 0) return null;
  return Math.min(1, Math.max(0, event.cacheReadTokens / totalInput));
}

const MIN_TPS_DURATION_MS = 50;
const MIN_DECODE_DURATION_MS = 500;
const MAX_REASONABLE_TPS = 10_000;

/**
 * 过滤极短耗时和离群吞吐样本。
 *
 * 历史记录里可能存在因单包/网关突发返回（decode_ms 极短，如 100–300ms）被极短解码耗时除出的
 * 数百至数万 tok/s 假峰值；若解码耗时不足 500ms 则改按总耗时折算，超出合理上限或总耗时不足 50ms 的样本直接忽略。
 */
function sanitizeTpsSample({ tps, durationMs, ttftMs, outputTokens }) {
  const rawTps = Math.max(0, Number(tps) || 0);
  const dur = Math.max(0, Number(durationMs) || 0);
  if (dur > 0 && dur < MIN_TPS_DURATION_MS) return 0;
  const hasTtft = ttftMs !== null && ttftMs !== undefined && Number.isFinite(Number(ttftMs));
  if (hasTtft && dur > 0) {
    const decodeMs = dur - Math.max(0, Number(ttftMs));
    if (decodeMs < MIN_DECODE_DURATION_MS) {
      const out = Math.max(0, Number(outputTokens) || 0);
      if (out <= 0 || dur < MIN_TPS_DURATION_MS) return 0;
      const fallback = out / (dur / 1_000);
      return Number.isFinite(fallback) && fallback <= MAX_REASONABLE_TPS ? fallback : 0;
    }
  }
  return rawTps > 0 && rawTps <= MAX_REASONABLE_TPS ? rawTps : 0;
}

function formatEventForRenderer(event, naming) {
  const cleanTps = sanitizeTpsSample({
    tps: event.tps,
    durationMs: event.durationMs,
    ttftMs: event.ttftMs,
    outputTokens: event.outputTokens,
  });
  return {
    requestId: event.requestId,
    startedAt: event.startedAt,
    finishedAt: event.finishedAt,
    day: event.day,
    providerId: event.providerId,
    providerName: naming.providerName(event.providerId),
    modelId: event.modelId,
    displayName: naming.displayName(event.providerId, event.modelId),
    api: event.api,
    reasoning: event.reasoning,
    serviceTier: event.serviceTier,
    status: event.status,
    stopReason: event.stopReason,
    outcome: event.outcome,
    errorMessage: event.errorMessage,
    providerResponseId: event.providerResponseId,
    tps: Math.round(cleanTps * 10) / 10,
    ttftMs: event.ttftMs,
    durationMs: event.durationMs,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    cacheReadTokens: event.cacheReadTokens,
    cacheWriteTokens: event.cacheWriteTokens,
    cacheWrite1hTokens: event.cacheWrite1hTokens,
    cacheHitRatio: cacheHitRatioForEvent(event),
    usageIncomplete: event.usageIncomplete,
    costUsd: event.costUsd,
    costNative: event.costNative,
    costCurrency: event.costCurrency,
    fxRateToUsd: event.fxRateToUsd,
    pricingStatus: event.pricingStatus,
    costBreakdown: event.costBreakdown,
    conversationPublicId: event.conversationPublicId,
    conversationTitle: event.conversationTitle,
    conversationExists: event.conversationExists,
    workspace: event.workspace,
    workspaceName: naming.workspaceName(event.workspace),
    sourceKind: event.sourceKind,
    durableTaskId: event.durableTaskId,
    attempt: event.attempt,
    hasTrace: event.hasTrace,
  };
}

function decodeCursor(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (Number.isFinite(Number(parsed?.finishedAt)) && typeof parsed?.requestId === 'string' && parsed.requestId) {
      return { finishedAt: Number(parsed.finishedAt), requestId: parsed.requestId };
    }
  } catch {
    // Ignore malformed cursors.
  }
  return null;
}

function encodeCursor(cursor) {
  if (!cursor) return null;
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function parseModelKeyFilter(modelKey) {
  if (typeof modelKey !== 'string' || !modelKey || modelKey === '__all__') return {};
  const separator = modelKey.includes('\0') ? '\0' : '/';
  const index = modelKey.indexOf(separator);
  if (index <= 0) return {};
  return {
    providerId: modelKey.slice(0, index),
    modelId: modelKey.slice(index + 1),
  };
}

function queryRequestEventsPage(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const { providerId, modelId } = parseModelKeyFilter(payload.modelKey);
  const rawConversationId = typeof payload.conversationId === 'string' && payload.conversationId !== '__all__'
    ? payload.conversationId.trim()
    : '';
  const threadTargets = rawConversationId.startsWith('thread:') && rawConversationId.length > 'thread:'.length
    ? resolveThreadConversationTargets(db, rawConversationId.slice('thread:'.length).trim())
    : undefined;
  const result = db.queryRequestEvents({
    query: payload.query,
    providerId: payload.providerId || providerId,
    modelId: payload.modelId || modelId,
    conversationId: threadTargets ? undefined : (rawConversationId || undefined),
    threadTargets,
    workspace: payload.workspace && payload.workspace !== 'all' ? payload.workspace : undefined,
    sourceKind: payload.sourceKind && payload.sourceKind !== 'all' ? payload.sourceKind : undefined,
    outcome: payload.outcome && payload.outcome !== 'all' ? payload.outcome : undefined,
    pricingGroup: payload.pricingGroup && payload.pricingGroup !== 'all' ? payload.pricingGroup : undefined,
    sinceDay: payload.sinceDay,
    untilDay: payload.untilDay,
    lowCacheOnly: Boolean(payload.lowCacheOnly),
    retriesOnly: Boolean(payload.retriesOnly),
    hasTraceOnly: Boolean(payload.hasTraceOnly),
    cursor: decodeCursor(payload.cursor),
    offset: Number.isSafeInteger(Number(payload.offset)) ? Math.max(0, Number(payload.offset)) : 0,
    limit: Number(payload.limit) || 50,
  });
  const naming = buildNamingLookup(db);
  const currency = readUsageCurrencySettings(db);
  return {
    items: result.items.map((event) => formatEventForRenderer(event, naming)),
    nextCursor: encodeCursor(result.nextCursor),
    totalCount: result.totalCount,
    summary: result.summary,
    collectionEnabled: db.getExtension(METRICS_EXTENSION_ID)?.enabled !== false,
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
    generatedAt: Date.now(),
  };
}

function readRequestEventDetail({ requestId, includeTrace = false } = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const event = db.getRequestEvent(requestId);
  if (!event) return undefined;
  const naming = buildNamingLookup(db);
  const formatted = formatEventForRenderer(event, naming);
  if (!includeTrace) {
    return { event: formatted };
  }
  let trace;
  if (event.traceConversationKey && event.traceRequestId) {
    trace = db.getRequestTrace(event.traceConversationKey, event.traceRequestId);
  }
  if (!trace && event.traceConversationKey && event.startedAt > 0) {
    trace = db.findMatchingRequestTraceByTime(event.traceConversationKey, event.startedAt);
  }
  let traceUnavailableReason;
  if (!trace) {
    if (event.sourceKind === 'title' || event.sourceKind === 'other' || event.sourceKind === 'diagram') {
      traceUnavailableReason = 'not_captured';
    } else {
      traceUnavailableReason = 'pruned';
    }
  }
  return {
    event: { ...formatted, hasTrace: Boolean(trace) || formatted.hasTrace },
    ...(trace ? { trace } : {}),
    ...(traceUnavailableReason ? { traceUnavailableReason } : {}),
  };
}

function listRequestEventFilterOptions(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const naming = buildNamingLookup(db);
  const workspace = payload.workspace && payload.workspace !== 'all' ? payload.workspace : undefined;

  const catalogModels = db.listModels();
  const usedModels = db.listRequestEventModels({ workspace });
  const usedKeys = new Set(usedModels.map((item) => `${item.providerId}/${item.modelId}`));
  const modelMap = new Map();
  for (const item of catalogModels) {
    const key = `${item.providerId}/${item.modelId}`;
    const inUse = usedKeys.has(key);
    if (!item.enabled && !inUse) continue;
    modelMap.set(key, {
      providerId: item.providerId,
      providerName: naming.providerName(item.providerId),
      modelId: item.modelId,
      displayName: item.name || item.modelId,
      enabled: item.enabled,
      inUse,
    });
  }
  for (const item of usedModels) {
    const key = `${item.providerId}/${item.modelId}`;
    if (modelMap.has(key)) continue;
    modelMap.set(key, {
      providerId: item.providerId,
      providerName: naming.providerName(item.providerId),
      modelId: item.modelId,
      displayName: naming.displayName(item.providerId, item.modelId),
      enabled: false,
      inUse: true,
    });
  }
  const models = [...modelMap.values()].sort((a, b) => (
    Number(b.inUse) - Number(a.inUse)
    || Number(b.enabled) - Number(a.enabled)
    || a.displayName.localeCompare(b.displayName, 'zh-CN')
  ));

  const conversations = db.listRequestEventConversations({
    query: payload.conversationQuery,
    workspace,
    limit: 100,
  }).map((item) => ({
    ...item,
    workspaceName: naming.workspaceName(item.workspace),
  }));

  const projects = db.usageProjects();
  const currency = readUsageCurrencySettings(db);
  return {
    models,
    conversations,
    projects,
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
  };
}

function listTurnRequests(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const events = db.listTurnRequestEvents({
    conversationId: payload.conversationId,
    boardEventId: payload.boardEventId,
    taskIds: payload.taskIds,
    fromAt: payload.fromAt,
    toAt: payload.toAt,
    limit: 32,
  });
  const naming = buildNamingLookup(db);
  const currency = readUsageCurrencySettings(db);
  return {
    items: events.map((event) => formatEventForRenderer(event, naming)),
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
  };
}

function recalculateModelCosts({ providerId, modelId, onlyUnpriced = true } = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const provider = db.getProvider(providerId);
  const modelRow = db.getModel(providerId, modelId);
  const allCatalogs = options.allCatalogs || resolveCatalogsForPricing();
  const exactCatalogSources = modelSources(allCatalogs, {
    providerId,
    baseUrl: provider?.baseUrl || '',
    modelId,
  });
  const { usdToCnyRate } = readUsageCurrencySettings(db);
  const credentialType = resolveCredentialType(db, providerId);
  const updatedCount = db.recalculateModelRequestEventCosts({
    providerId,
    modelId,
    onlyUnpriced,
    calculate: (event) => settleRequestEventCost({
      providerId: event.providerId,
      modelId: event.modelId,
      api: event.api,
      serviceTier: event.serviceTier,
      status: event.status,
      input: event.inputTokens,
      output: event.outputTokens,
      cacheRead: event.cacheReadTokens,
      cacheWrite: event.cacheWriteTokens,
      cacheWrite1h: event.cacheWrite1hTokens,
      usageIncomplete: event.usageIncomplete,
      cost: 0,
    }, {
      provider,
      modelRow,
      exactCatalogSources,
      allCatalogs,
      credentialType,
      fxRate: usdToCnyRate,
    }),
  });
  return { updatedCount };
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function serializeRequestEventsExport(items, format = 'csv') {
  if (format === 'json') {
    return JSON.stringify(items, null, 2);
  }
  const headers = [
    'started_at', 'day', 'provider', 'model', 'reasoning', 'source_kind',
    'conversation_title', 'outcome', 'stop_reason', 'tps', 'ttft_ms', 'duration_ms',
    'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'cache_hit_ratio',
    'output_tokens', 'pricing_status', 'cost_usd', 'cost_native', 'cost_currency', 'request_id',
  ];
  const lines = [headers.join(',')];
  for (const item of items) {
    lines.push([
      new Date(item.startedAt).toISOString(),
      item.day,
      item.providerName,
      item.displayName,
      item.reasoning,
      item.sourceKind,
      item.conversationTitle,
      item.outcome,
      item.stopReason,
      item.tps,
      item.ttftMs ?? '',
      item.durationMs,
      item.inputTokens,
      item.cacheReadTokens,
      item.cacheWriteTokens,
      item.cacheHitRatio === null ? '' : (item.cacheHitRatio * 100).toFixed(2) + '%',
      item.outputTokens,
      item.pricingStatus,
      item.costUsd,
      item.costNative,
      item.costCurrency,
      item.requestId,
    ].map(csvCell).join(','));
  }
  return `\ufeff${lines.join('\n')}`;
}

function resolveThreadConversationTargets(db, threadId) {
  const publicIds = new Set();
  const durableIds = new Set();
  let primaryConversationId = '';
  try {
    const threadRow = db.db.prepare(
      'SELECT durable_conversation_id FROM weave_team_threads WHERE id = ?',
    ).get(threadId);
    const primary = typeof threadRow?.durable_conversation_id === 'string'
      ? threadRow.durable_conversation_id.trim()
      : '';
    if (primary) {
      primaryConversationId = primary;
      publicIds.add(primary);
    }
  } catch {
    // team_threads may not exist in isolated usage-only unit tests.
  }
  const exactPrefix = `team-task-${threadId}`;
  const likePattern = `${exactPrefix}-%`;
  try {
    const convRows = db.db.prepare(
      'SELECT id, public_id FROM weave_conversations WHERE public_id = ? OR public_id LIKE ?',
    ).all(exactPrefix, likePattern);
    for (const row of convRows) {
      if (row?.id !== undefined && row?.id !== null) durableIds.add(String(row.id));
      if (typeof row?.public_id === 'string' && row.public_id.trim()) {
        publicIds.add(row.public_id.trim());
        if (!primaryConversationId) primaryConversationId = row.public_id.trim();
      }
    }
  } catch {
    // Ignore if conversations table is unavailable in minimal test fixtures.
  }
  if (primaryConversationId) {
    const primaryConv = db.getConversation(primaryConversationId);
    if (primaryConv?.id) durableIds.add(String(primaryConv.id));
    if (primaryConv?.publicId) publicIds.add(String(primaryConv.publicId));
  }
  return {
    exactPrefix,
    likePattern,
    publicIds: [...publicIds],
    durableIds: [...durableIds],
    primaryConversationId: primaryConversationId || exactPrefix,
  };
}

function readConversationMetricsSummary(payload = {}, options = {}) {
  const db = options.database || getStudioDatabase();
  const rawCid = typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : '';
  const currency = readUsageCurrencySettings(db);
  if (!rawCid) {
    return {
      conversationId: '',
      hasData: false,
      steps: 0,
      compactionCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      cacheHitRatio: null,
      billedCostUsd: 0,
      referenceCostUsd: 0,
      displayCurrency: currency.displayCurrency,
      usdToCnyRate: currency.usdToCnyRate,
      avgTps: 0,
      peakTps: 0,
      latestTps: 0,
      tpsSeries: [],
      modelDurationMs: 0,
      toolDurationMs: 0,
      latestTtftMs: null,
      avgTtftMs: null,
      running: false,
      stage: '空闲',
      recentModel: '',
      recentProvider: '',
      latestContextTokens: 0,
      latestContextAt: null,
      latestTraceStats: null,
      branchCount: 0,
      runningBranches: 0,
      primaryConversationId: '',
    };
  }

  const isThreadScope = rawCid.startsWith('thread:') && rawCid.length > 'thread:'.length;
  let publicId = rawCid;
  let primaryConversationId = rawCid;
  let durableIds = [];
  let rows = [];

  if (isThreadScope) {
    const threadId = rawCid.slice('thread:'.length).trim();
    const targets = resolveThreadConversationTargets(db, threadId);
    publicId = rawCid;
    primaryConversationId = targets.primaryConversationId;
    durableIds = targets.durableIds;
    const clauses = ['conversation_public_id = ?', 'conversation_public_id LIKE ?'];
    const params = [targets.exactPrefix, targets.likePattern];
    if (targets.publicIds.length > 0) {
      clauses.push(`conversation_public_id IN (${targets.publicIds.map(() => '?').join(', ')})`);
      params.push(...targets.publicIds);
    }
    if (targets.durableIds.length > 0) {
      clauses.push(`conversation_id IN (${targets.durableIds.map(() => '?').join(', ')})`);
      params.push(...targets.durableIds);
    }
    rows = db.db.prepare(`
      SELECT
        request_id, started_at, finished_at, source_kind, provider_id, model_id,
        status, tps, ttft_ms, duration_ms,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        cost_usd, cost_breakdown_json,
        conversation_public_id, trace_conversation_key, trace_request_id
      FROM weave_request_events
      WHERE ${clauses.join(' OR ')}
      ORDER BY started_at ASC, request_id ASC
    `).all(...params);
  } else {
    const conv = db.getConversation(rawCid);
    const durableId = conv?.id ? String(conv.id) : rawCid;
    publicId = conv?.publicId ? String(conv.publicId) : rawCid;
    primaryConversationId = publicId;
    durableIds = [durableId];

    rows = db.db.prepare(`
      SELECT
        request_id, started_at, finished_at, source_kind, provider_id, model_id,
        status, tps, ttft_ms, duration_ms,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        cost_usd, cost_breakdown_json,
        conversation_public_id, trace_conversation_key, trace_request_id
      FROM weave_request_events
      WHERE conversation_public_id = ? OR conversation_id = ? OR conversation_id = ?
      ORDER BY started_at ASC, request_id ASC
    `).all(publicId, durableId, rawCid);
  }

  let steps = 0;
  let compactionCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let billedCostUsd = 0;
  let referenceCostUsd = 0;
  let modelDurationMs = 0;
  let tpsSum = 0;
  let tpsCount = 0;
  let peakTps = 0;
  let latestTps = 0;
  let ttftSum = 0;
  let ttftCount = 0;
  let latestTtftMs = null;
  let recentModel = '';
  let recentProvider = '';
  let latestContextTokens = 0;
  let latestContextAt = null;
  let latestContextRow = null;
  const seenBranches = new Set();
  const allTpsPoints = [];

  for (const row of rows) {
    if (row.conversation_public_id) seenBranches.add(String(row.conversation_public_id));
    if (row.source_kind === 'compaction') {
      compactionCount += 1;
    } else {
      steps += 1;
    }
    const inp = Math.max(0, Number(row.input_tokens) || 0);
    const out = Math.max(0, Number(row.output_tokens) || 0);
    const cr = Math.max(0, Number(row.cache_read_tokens) || 0);
    const cw = Math.max(0, Number(row.cache_write_tokens) || 0);
    inputTokens += inp;
    outputTokens += out;
    cacheReadTokens += cr;
    cacheWriteTokens += cw;
    const reqTotal = inp + out + cr + cw;
    if (row.source_kind !== 'compaction' && reqTotal > 0) {
      latestContextTokens = reqTotal;
      latestContextAt = Number(row.finished_at || row.started_at || 0) || null;
      latestContextRow = row;
    }
    const costUsd = Math.max(0, Number(row.cost_usd) || 0);
    billedCostUsd += costUsd;
    let refUsd = costUsd;
    if (refUsd === 0 && typeof row.cost_breakdown_json === 'string' && row.cost_breakdown_json) {
      try {
        const breakdown = JSON.parse(row.cost_breakdown_json);
        if (Number(breakdown?.referenceCostUsd) > 0) {
          refUsd = Number(breakdown.referenceCostUsd);
        }
      } catch {
        // Ignore malformed breakdown json.
      }
    }
    referenceCostUsd += refUsd;
    const dur = Math.max(0, Number(row.duration_ms) || 0);
    modelDurationMs += dur;
    const tps = sanitizeTpsSample({
      tps: row.tps,
      durationMs: dur,
      ttftMs: row.ttft_ms,
      outputTokens: out,
    });
    if (tps > 0) {
      tpsSum += tps;
      tpsCount += 1;
      if (tps > peakTps) peakTps = tps;
      latestTps = tps;
      allTpsPoints.push({
        tps: Math.round(tps * 10) / 10,
        at: Number(row.finished_at || row.started_at || 0),
        modelId: String(row.model_id || ''),
        durationMs: dur,
      });
    }
    if (row.ttft_ms !== null && row.ttft_ms !== undefined && Number.isFinite(Number(row.ttft_ms))) {
      const ttft = Math.max(0, Number(row.ttft_ms));
      ttftSum += ttft;
      ttftCount += 1;
      latestTtftMs = ttft;
    }
    if (row.model_id) recentModel = String(row.model_id);
    if (row.provider_id) recentProvider = String(row.provider_id);
  }

  let latestTraceStats = null;
  if (!isThreadScope && latestContextRow) {
    try {
      let trace = null;
      if (latestContextRow.trace_conversation_key && latestContextRow.trace_request_id) {
        trace = db.getRequestTrace(latestContextRow.trace_conversation_key, latestContextRow.trace_request_id);
      }
      if (!trace && latestContextRow.trace_conversation_key && Number(latestContextRow.started_at) > 0) {
        trace = db.findMatchingRequestTraceByTime(
          latestContextRow.trace_conversation_key,
          Number(latestContextRow.started_at),
        );
      }
      if (trace?.stats && typeof trace.stats === 'object') {
        latestTraceStats = trace.stats;
      }
    } catch {
      // Trace lookup is best-effort.
    }
  }

  const runtime = options.metricsRuntime || getActiveMetricsRuntime();
  const liveSnapshots = runtime?.liveSessionSnapshot
    ? durableIds.map((id) => runtime.liveSessionSnapshot(id)).filter(Boolean)
    : [];
  let sanitizedLiveTps = 0;
  let liveRunning = false;
  let liveSteps = 0;
  let liveToolDurationMs = 0;
  let liveStage = '';
  let runningBranches = 0;
  for (const live of liveSnapshots) {
    if (live.liveDurationMs > 0) modelDurationMs += live.liveDurationMs;
    if (live.liveOutputTokens > 0) outputTokens += live.liveOutputTokens;
    if (live.toolDurationMs > 0) liveToolDurationMs += live.toolDurationMs;
    if (live.running) {
      liveRunning = true;
      runningBranches += 1;
      if (live.liveDurationMs > 0) liveSteps += 1;
      if (live.stage) liveStage = live.stage;
    }
    const candidateTps = sanitizeTpsSample({
      tps: live.liveTps,
      durationMs: live.liveDurationMs,
      ttftMs: live.liveTtftMs,
      outputTokens: live.liveOutputTokens,
    });
    if (candidateTps > 0) {
      sanitizedLiveTps = Math.max(sanitizedLiveTps, candidateTps);
      latestTps = candidateTps;
      if (candidateTps > peakTps) peakTps = candidateTps;
      allTpsPoints.push({
        tps: Math.round(candidateTps * 10) / 10,
        at: Date.now(),
        modelId: live.recentModel || recentModel,
        durationMs: live.liveDurationMs,
        live: true,
      });
    }
    if (live.liveTtftMs !== undefined) {
      latestTtftMs = live.liveTtftMs;
    }
    if (live.recentModel) recentModel = live.recentModel;
    if (live.recentProvider) recentProvider = live.recentProvider;
  }

  const totalInput = inputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = totalInput + outputTokens;
  const cacheHitRatio = totalInput > 0 && (cacheReadTokens + cacheWriteTokens) > 0
    ? Math.min(1, Math.max(0, cacheReadTokens / totalInput))
    : null;
  const avgTps = tpsCount > 0 ? tpsSum / tpsCount : sanitizedLiveTps;
  const avgTtftMs = ttftCount > 0 ? ttftSum / ttftCount : latestTtftMs;
  const tpsSeries = allTpsPoints.slice(-20);

  return {
    conversationId: publicId,
    primaryConversationId,
    branchCount: seenBranches.size,
    runningBranches,
    hasData: steps > 0 || liveRunning || totalTokens > 0,
    steps: steps + liveSteps,
    compactionCount,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cacheHitRatio,
    billedCostUsd,
    referenceCostUsd,
    displayCurrency: currency.displayCurrency,
    usdToCnyRate: currency.usdToCnyRate,
    avgTps: Math.round(avgTps * 10) / 10,
    peakTps: Math.round(peakTps * 10) / 10,
    latestTps: Math.round(latestTps * 10) / 10,
    tpsSeries,
    modelDurationMs: Math.round(modelDurationMs),
    toolDurationMs: Math.round(liveToolDurationMs),
    latestTtftMs: latestTtftMs === null ? null : Math.round(latestTtftMs),
    avgTtftMs: avgTtftMs === null ? null : Math.round(avgTtftMs),
    running: liveRunning,
    stage: runningBranches > 1
      ? `${runningBranches} 个分支并行生成中`
      : (liveStage || (steps > 0 ? '本轮完成' : '空闲')),
    recentModel,
    recentProvider,
    latestContextTokens,
    latestContextAt,
    latestTraceStats,
  };
}

module.exports = {
  USAGE_DISPLAY_CURRENCY_KEY,
  USAGE_USD_TO_CNY_RATE_KEY,
  handleCompletedModelRequest,
  recordBoardDiagramRequest,
  listRequestEventFilterOptions,
  listTurnRequests,
  queryRequestEventsPage,
  readConversationMetricsSummary,
  readRequestEventDetail,
  readUsageCurrencySettings,
  recalculateModelCosts,
  resolveRequestAttribution,
  saveUsageCurrencySettings,
  serializeRequestEventsExport,
};
