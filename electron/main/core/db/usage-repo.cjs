/**
 * 实时指标、调用记录流水与用量账本仓库（从 studio-db.cjs 拆分）。
 */
const {
  activeProjectIds,
  addDailyUsage,
  listUsageProjects,
  usageWorkspace,
} = require("./usage-projects.cjs");
const {
  normalizeCurrency,
  normalizeFxRate,
} = require("../settings/pricing.cjs");
const {
  DIAGRAM_REQUEST_PREFIX,
  diagramRequestPrefix,
  METRIC_REQUEST_HISTORY_LIMIT,
  PRICING_STATUS_SET,
  REQUEST_EVENTS_LIMIT,
  REQUEST_EVENTS_PRUNE_BATCH,
  REQUEST_EVENT_SOURCE_KINDS,
  USAGE_REQUEST_PRUNE_BATCH,
  encode,
  metricNumber,
  normalizeMetricRequestRow,
  normalizeRequestEventRow,
  normalizeUsageRow,
  tokenCount,
  usageCost,
  usageDay,
} = require("./db-helpers.cjs");

class UsageRepo {
  /**
   * Persist only numeric request telemetry needed to restore the metrics
   * extension after an app restart. Histories are bounded per conversation.
   */
  recordMetricRequest(input = {}) {
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    const conversation = typeof input.conversationId === 'string'
      ? input.conversationId.trim()
      : String(input.conversationId ?? '');
    if (!requestId || !/^\d+$/.test(conversation)) return false;
    const startedAt = Number.isFinite(input.at) ? Number(input.at) : Date.now();
    const durationMs = metricNumber(input.durationMs);
    const finishedAt = Number.isFinite(input.finishedAt)
      ? Number(input.finishedAt)
      : startedAt + durationMs;
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim().slice(0, 160)
      : 'unknown';
    const modelId = typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 240)
      : 'unknown';
    const ttftMs = Number.isFinite(input.ttftMs) && input.ttftMs >= 0
      ? Number(input.ttftMs)
      : null;
    return this.transaction(() => {
      const accounted = this.db.prepare(`
        INSERT OR IGNORE INTO weave_conversation_metric_ledger(request_id, conversation_id, tokens, cost)
        VALUES (?, ?, ?, ?)
      `).run(
        requestId.slice(0, 320), conversation,
        tokenCount(input.input) + tokenCount(input.output)
          + tokenCount(input.cacheRead) + tokenCount(input.cacheWrite),
        usageCost(input.cost),
      );
      if (Number(accounted.changes) === 0) return false;
      const inserted = this.db.prepare(`
        INSERT OR IGNORE INTO weave_conversation_metric_requests(
          request_id, conversation_id, started_at, finished_at, status,
          provider_id, model_id, tps, ttft_ms, duration_ms,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        requestId.slice(0, 320),
        conversation,
        startedAt,
        finishedAt,
        input.status === 'failed' ? 'failed' : 'done',
        providerId,
        modelId,
        metricNumber(input.tps),
        ttftMs,
        durationMs,
        tokenCount(input.input),
        tokenCount(input.output),
        tokenCount(input.cacheRead),
        tokenCount(input.cacheWrite),
        usageCost(input.cost),
      );
      if (Number(inserted.changes) === 0) return false;
      this.db.prepare(`
        DELETE FROM weave_conversation_metric_requests
        WHERE conversation_id = ? AND request_id IN (
          SELECT request_id
          FROM weave_conversation_metric_requests
          WHERE conversation_id = ?
          ORDER BY finished_at DESC, request_id DESC
          LIMIT -1 OFFSET ?
        )
      `).run(conversation, conversation, METRIC_REQUEST_HISTORY_LIMIT);
      return true;
    });
  }

  listMetricRequests({ conversationId, limit = 4_096 } = {}) {
    const safeLimit = Number.isSafeInteger(limit)
      ? Math.max(1, Math.min(8_192, limit))
      : 4_096;
    const rows = conversationId
      ? this.db.prepare(`
          SELECT * FROM weave_conversation_metric_requests
          WHERE conversation_id = ?
          ORDER BY finished_at DESC, request_id DESC
          LIMIT ?
        `).all(String(conversationId), Math.min(safeLimit, METRIC_REQUEST_HISTORY_LIMIT))
      : this.db.prepare(`
          SELECT * FROM weave_conversation_metric_requests
          ORDER BY finished_at DESC, request_id DESC
          LIMIT ?
        `).all(safeLimit);
    return rows.map(normalizeMetricRequestRow);
  }

  metricTotalsForConversation(conversationId) {
    const id = this.getConversation(String(conversationId || ''))?.id || String(conversationId || '');
    if (!/^\d+$/.test(id)) {
      return { requests: 0, tokens: 0, cost: 0 };
    }
    const row = this.db.prepare(`
      SELECT
        COUNT(*) AS requests,
        COALESCE(SUM(tokens), 0) AS tokens,
        COALESCE(SUM(cost), 0) AS cost
      FROM weave_conversation_metric_ledger
      WHERE conversation_id = ?
    `).get(id);
    return {
      requests: Number(row?.requests) || 0,
      tokens: Number(row?.tokens) || 0,
      cost: usageCost(row?.cost),
    };
  }

  /**
   * Persist one durable, content-free request event for the global Request Events log.
   */
  recordRequestEvent(input = {}) {
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    if (!requestId) return false;
    const startedAt = Number.isFinite(input.startedAt ?? input.at)
      ? Number(input.startedAt ?? input.at)
      : Date.now();
    const durationMs = metricNumber(input.durationMs);
    const finishedAt = Number.isFinite(input.finishedAt)
      ? Number(input.finishedAt)
      : startedAt + durationMs;
    const day = usageDay(input.day, startedAt);
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim().slice(0, 160)
      : 'unknown';
    const modelId = typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 240)
      : 'unknown';
    const sourceKind = REQUEST_EVENT_SOURCE_KINDS.has(input.sourceKind) ? input.sourceKind : 'conversation';
    const status = input.status === 'failed' ? 'failed' : 'done';
    const pricingStatus = PRICING_STATUS_SET.has(input.pricingStatus) ? input.pricingStatus : 'unpriced';
    const costCurrency = normalizeCurrency(input.costCurrency, 'USD');
    const fxRateToUsd = costCurrency === 'CNY'
      ? normalizeFxRate(input.fxRateToUsd)
      : 1;
    const ttftMs = Number.isFinite(input.ttftMs) && input.ttftMs >= 0 ? Number(input.ttftMs) : null;
    const attempt = Number.isSafeInteger(Number(input.attempt)) && Number(input.attempt) > 0
      ? Number(input.attempt)
      : 1;
    const costBreakdownJson = input.costBreakdown && typeof input.costBreakdown === 'object'
      ? encode(input.costBreakdown)
      : (typeof input.costBreakdownJson === 'string' ? input.costBreakdownJson.slice(0, 4_000) : '');

    return this.transaction(() => {
      const inserted = this.db.prepare(`
        INSERT OR IGNORE INTO weave_request_events(
          request_id, started_at, finished_at, day,
          conversation_id, conversation_public_id, conversation_title, workspace, source_kind,
          provider_id, model_id, api, reasoning, service_tier,
          status, stop_reason, error_message, provider_response_id,
          tps, ttft_ms, duration_ms,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens,
          usage_incomplete,
          cost_usd, cost_native, cost_currency, fx_rate_to_usd, pricing_status, cost_breakdown_json,
          durable_task_id, attempt, trace_conversation_key, trace_request_id
        ) VALUES (
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?
        )
      `).run(
        requestId.slice(0, 320),
        startedAt,
        finishedAt,
        day,
        String(input.conversationId ?? '').trim().slice(0, 120),
        String(input.conversationPublicId ?? '').trim().slice(0, 160),
        String(input.conversationTitle ?? '').trim().slice(0, 240),
        String(input.workspace ?? '').trim().slice(0, 4_096),
        sourceKind,
        providerId,
        modelId,
        String(input.api ?? '').trim().slice(0, 80),
        String(input.reasoning ?? '').trim().slice(0, 40),
        String(input.serviceTier ?? '').trim().slice(0, 40),
        status,
        String(input.stopReason ?? '').trim().slice(0, 40),
        String(input.errorMessage ?? '').trim().slice(0, 500),
        String(input.providerResponseId ?? '').trim().slice(0, 200),
        metricNumber(input.tps),
        ttftMs,
        durationMs,
        tokenCount(input.inputTokens ?? input.input),
        tokenCount(input.outputTokens ?? input.output),
        tokenCount(input.cacheReadTokens ?? input.cacheRead),
        tokenCount(input.cacheWriteTokens ?? input.cacheWrite),
        tokenCount(input.cacheWrite1hTokens ?? input.cacheWrite1h),
        input.usageIncomplete ? 1 : 0,
        usageCost(input.costUsd ?? input.cost),
        usageCost(input.costNative ?? input.costUsd ?? input.cost),
        costCurrency,
        fxRateToUsd,
        pricingStatus,
        costBreakdownJson,
        String(input.durableTaskId ?? input.taskId ?? '').trim().slice(0, 120),
        attempt,
        String(input.traceConversationKey ?? '').trim().slice(0, 160),
        String(input.traceRequestId ?? '').trim().slice(0, 200),
      );
      if (Number(inserted.changes) === 0) return false;
      this.requestEventWrites += 1;
      if (this.requestEventWrites >= REQUEST_EVENTS_PRUNE_BATCH) {
        this.pruneRequestEvents();
        this.requestEventWrites = 0;
      }
      return true;
    });
  }

  pruneRequestEvents({ maxTotal = REQUEST_EVENTS_LIMIT } = {}) {
    const limit = Number.isInteger(maxTotal) && maxTotal >= 0 ? maxTotal : REQUEST_EVENTS_LIMIT;
    const result = this.db.prepare(`
      DELETE FROM weave_request_events
      WHERE request_id IN (
        SELECT request_id
        FROM weave_request_events
        ORDER BY finished_at DESC, request_id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(limit);
    return Number(result?.changes) || 0;
  }

  buildRequestEventsWhere(filter = {}) {
    const clauses = [];
    const params = [];
    if (typeof filter.providerId === 'string' && filter.providerId.trim()) {
      clauses.push('e.provider_id = ?');
      params.push(filter.providerId.trim());
    }
    if (typeof filter.modelId === 'string' && filter.modelId.trim()) {
      clauses.push('e.model_id = ?');
      params.push(filter.modelId.trim());
    }
    if (filter.threadTargets && typeof filter.threadTargets === 'object') {
      const targetClauses = ['e.conversation_public_id = ?', 'e.conversation_public_id LIKE ?'];
      params.push(filter.threadTargets.exactPrefix, filter.threadTargets.likePattern);
      if (Array.isArray(filter.threadTargets.publicIds) && filter.threadTargets.publicIds.length > 0) {
        targetClauses.push(`e.conversation_public_id IN (${filter.threadTargets.publicIds.map(() => '?').join(', ')})`);
        params.push(...filter.threadTargets.publicIds);
      }
      if (Array.isArray(filter.threadTargets.durableIds) && filter.threadTargets.durableIds.length > 0) {
        targetClauses.push(`e.conversation_id IN (${filter.threadTargets.durableIds.map(() => '?').join(', ')})`);
        params.push(...filter.threadTargets.durableIds);
      }
      clauses.push(`(${targetClauses.join(' OR ')})`);
    } else if (typeof filter.conversationId === 'string' && filter.conversationId.trim()) {
      const cid = filter.conversationId.trim();
      clauses.push('(e.conversation_public_id = ? OR e.conversation_id = ?)');
      params.push(cid, cid);
    }
    if (typeof filter.workspace === 'string' && filter.workspace !== '__all__') {
      clauses.push('e.workspace = ?');
      params.push(filter.workspace);
    }
    if (filter.sourceKind === 'diagram' || filter.sourceKind === 'other') {
      clauses.push(`e.source_kind = 'other' AND e.request_id ${filter.sourceKind === 'other' ? 'NOT ' : ''}GLOB ?`);
      params.push(DIAGRAM_REQUEST_PREFIX + '*');
    } else if (typeof filter.sourceKind === 'string' && REQUEST_EVENT_SOURCE_KINDS.has(filter.sourceKind)) {
      clauses.push('e.source_kind = ?');
      params.push(filter.sourceKind);
    }
    if (typeof filter.sinceDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(filter.sinceDay)) {
      clauses.push('e.day >= ?');
      params.push(filter.sinceDay);
    }
    if (typeof filter.untilDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(filter.untilDay)) {
      clauses.push('e.day <= ?');
      params.push(filter.untilDay);
    }
    if (filter.outcome === 'failed') {
      clauses.push("(e.status = 'failed' OR e.stop_reason = 'error')");
    } else if (filter.outcome === 'aborted') {
      clauses.push("(e.status = 'done' AND e.stop_reason = 'aborted')");
    } else if (filter.outcome === 'length') {
      clauses.push("(e.status = 'done' AND e.stop_reason = 'length')");
    } else if (filter.outcome === 'done') {
      clauses.push("(e.status = 'done' AND e.stop_reason NOT IN ('aborted', 'length', 'error'))");
    }
    if (filter.pricingGroup === 'billed') {
      clauses.push("e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred')");
    } else if (filter.pricingGroup === 'plan') {
      clauses.push("e.pricing_status = 'plan'");
    } else if (filter.pricingGroup === 'free') {
      clauses.push("e.pricing_status = 'free'");
    } else if (filter.pricingGroup === 'unpriced') {
      clauses.push("e.pricing_status = 'unpriced'");
    }
    if (filter.lowCacheOnly) {
      clauses.push('(e.cache_read_tokens + e.cache_write_tokens > 0 AND CAST(e.cache_read_tokens AS REAL) / MAX(1, e.input_tokens + e.cache_read_tokens + e.cache_write_tokens) < 0.5)');
    }
    if (filter.retriesOnly) {
      clauses.push('e.attempt > 1');
    }
    if (filter.hasTraceOnly) {
      clauses.push(`EXISTS (
        SELECT 1 FROM weave_conversation_request_traces t
        WHERE t.conversation_id = e.trace_conversation_key
          AND t.request_id = e.trace_request_id
      )`);
    }
    if (typeof filter.query === 'string' && filter.query.trim()) {
      const needle = `%${filter.query.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      clauses.push(`(
        e.model_id LIKE ? ESCAPE '\\'
        OR e.provider_id LIKE ? ESCAPE '\\'
        OR e.conversation_title LIKE ? ESCAPE '\\'
        OR COALESCE(c.title, '') LIKE ? ESCAPE '\\'
        OR e.workspace LIKE ? ESCAPE '\\'
        OR e.error_message LIKE ? ESCAPE '\\'
        OR e.request_id LIKE ? ESCAPE '\\'
        OR e.provider_response_id LIKE ? ESCAPE '\\'
        OR COALESCE(mc.name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(mp.name, '') LIKE ? ESCAPE '\\'
      )`);
      for (let i = 0; i < 10; i += 1) params.push(needle);
    }
    return { clauses, params };
  }

  queryRequestEvents(filter = {}) {
    const limit = Number.isSafeInteger(filter.limit)
      ? Math.max(1, Math.min(200, filter.limit))
      : 50;
    const { clauses, params } = this.buildRequestEventsWhere(filter);
    const baseWhere = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const joins = `
      LEFT JOIN weave_conversations c ON c.public_id = e.conversation_public_id
      LEFT JOIN weave_model_catalog mc ON mc.provider_id = e.provider_id AND mc.model_id = e.model_id
      LEFT JOIN weave_model_providers mp ON mp.id = e.provider_id
    `;

    const summaryRow = this.db.prepare(`
      SELECT
        COUNT(*) AS total_count,
        SUM(CASE WHEN e.status = 'done' AND e.stop_reason NOT IN ('aborted', 'error') THEN 1 ELSE 0 END) AS success_count,
        SUM(CASE WHEN e.status = 'failed' OR e.stop_reason = 'error' THEN 1 ELSE 0 END) AS failed_count,
        SUM(CASE WHEN e.pricing_status = 'plan' THEN 1 ELSE 0 END) AS plan_count,
        SUM(CASE WHEN e.pricing_status = 'unpriced' THEN 1 ELSE 0 END) AS unpriced_count,
        SUM(CASE WHEN e.pricing_status = 'catalog_inferred' THEN 1 ELSE 0 END) AS inferred_count,
        COALESCE(SUM(e.input_tokens), 0) AS total_input,
        COALESCE(SUM(e.cache_read_tokens), 0) AS total_cache_read,
        COALESCE(SUM(e.cache_write_tokens), 0) AS total_cache_write,
        COALESCE(SUM(e.output_tokens), 0) AS total_output,
        COALESCE(SUM(CASE WHEN e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred') THEN e.cost_usd ELSE 0 END), 0) AS total_cost_usd,
        COALESCE(SUM(CASE WHEN e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred') AND e.cost_currency = 'CNY' THEN e.cost_native ELSE 0 END), 0) AS total_native_cny,
        COALESCE(SUM(CASE WHEN e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred') AND e.cost_currency = 'USD' THEN e.cost_usd ELSE 0 END), 0) AS total_native_usd,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM weave_request_events ce
          WHERE ce.provider_id = e.provider_id
            AND ce.model_id = e.model_id
            AND (ce.cache_read_tokens + ce.cache_write_tokens) > 0
        ) THEN e.cache_read_tokens ELSE 0 END), 0) AS cache_eligible_read,
        COALESCE(SUM(CASE WHEN EXISTS (
          SELECT 1 FROM weave_request_events ce
          WHERE ce.provider_id = e.provider_id
            AND ce.model_id = e.model_id
            AND (ce.cache_read_tokens + ce.cache_write_tokens) > 0
        ) THEN (e.input_tokens + e.cache_read_tokens + e.cache_write_tokens) ELSE 0 END), 0) AS cache_eligible_total
      FROM weave_request_events e
      ${joins}
      ${baseWhere}
    `).get(...params);

    const totalCount = Number(summaryRow?.total_count) || 0;
    let medianDurationMs = null;
    if (totalCount > 0) {
      const midOffset = Math.floor(totalCount / 2);
      const midRow = this.db.prepare(`
        SELECT e.duration_ms
        FROM weave_request_events e
        ${joins}
        ${baseWhere}
        ORDER BY e.duration_ms ASC
        LIMIT 1 OFFSET ?
      `).get(...params, midOffset);
      if (midRow && Number.isFinite(Number(midRow.duration_ms))) {
        medianDurationMs = Number(midRow.duration_ms);
      }
    }

    const pageClauses = [...clauses];
    const pageParams = [...params];
    if (
      filter.cursor
      && Number.isFinite(Number(filter.cursor.finishedAt))
      && typeof filter.cursor.requestId === 'string'
      && filter.cursor.requestId
    ) {
      pageClauses.push('(e.finished_at < ? OR (e.finished_at = ? AND e.request_id < ?))');
      pageParams.push(Number(filter.cursor.finishedAt), Number(filter.cursor.finishedAt), filter.cursor.requestId);
    }
    const pageWhere = pageClauses.length ? `WHERE ${pageClauses.join(' AND ')}` : '';
    const offset = !filter.cursor && Number.isSafeInteger(filter.offset)
      ? Math.max(0, filter.offset)
      : 0;
    const rows = this.db.prepare(`
      SELECT
        e.*,
        c.title AS live_conversation_title,
        (c.public_id IS NOT NULL) AS conversation_exists,
        EXISTS (
          SELECT 1 FROM weave_conversation_request_traces t
          WHERE t.conversation_id = e.trace_conversation_key
            AND t.request_id = e.trace_request_id
        ) AS has_trace
      FROM weave_request_events e
      ${joins}
      ${pageWhere}
      ORDER BY e.finished_at DESC, e.request_id DESC
      LIMIT ? OFFSET ?
    `).all(...pageParams, limit + 1, offset);

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const items = sliced.map(normalizeRequestEventRow);
    const last = items.at(-1);
    const cacheEligibleTotal = Number(summaryRow?.cache_eligible_total) || 0;

    return {
      items,
      nextCursor: hasMore && last ? { finishedAt: last.finishedAt, requestId: last.requestId } : null,
      totalCount,
      summary: {
        totalRequests: totalCount,
        successCount: Number(summaryRow?.success_count) || 0,
        failedCount: Number(summaryRow?.failed_count) || 0,
        planCount: Number(summaryRow?.plan_count) || 0,
        unpricedCount: Number(summaryRow?.unpriced_count) || 0,
        inferredCount: Number(summaryRow?.inferred_count) || 0,
        avgCacheHitRatio: cacheEligibleTotal > 0
          ? Math.min(1, Math.max(0, (Number(summaryRow?.cache_eligible_read) || 0) / cacheEligibleTotal))
          : null,
        medianDurationMs,
        totalInputTokens: tokenCount(summaryRow?.total_input),
        totalCacheReadTokens: tokenCount(summaryRow?.total_cache_read),
        totalCacheWriteTokens: tokenCount(summaryRow?.total_cache_write),
        totalOutputTokens: tokenCount(summaryRow?.total_output),
        totalCostUsd: usageCost(summaryRow?.total_cost_usd),
        totalNativeCny: usageCost(summaryRow?.total_native_cny),
        totalNativeUsd: usageCost(summaryRow?.total_native_usd),
      },
    };
  }

  getRequestEvent(requestId) {
    const id = typeof requestId === 'string' ? requestId.trim() : '';
    if (!id) return undefined;
    const row = this.db.prepare(`
      SELECT
        e.*,
        c.title AS live_conversation_title,
        (c.public_id IS NOT NULL) AS conversation_exists,
        EXISTS (
          SELECT 1 FROM weave_conversation_request_traces t
          WHERE t.conversation_id = e.trace_conversation_key
            AND t.request_id = e.trace_request_id
        ) AS has_trace
      FROM weave_request_events e
      LEFT JOIN weave_conversations c ON c.public_id = e.conversation_public_id
      WHERE e.request_id = ?
    `).get(id);
    return normalizeRequestEventRow(row);
  }

  listTurnRequestEvents({ conversationId, boardEventId, taskIds = [], fromAt, toAt, limit = 32 } = {}) {
    const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
    const answer = typeof boardEventId === 'string' ? boardEventId.trim() : '';
    if (!cid && !answer) return [];
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 32;
    const cleanTaskIds = Array.isArray(taskIds)
      ? [...new Set(taskIds.map((v) => String(v ?? '').trim()).filter(Boolean))]
      : [];
    const select = (where, params, order = 'ASC') => this.db.prepare(`
        SELECT
          e.*,
          c.title AS live_conversation_title,
          (c.public_id IS NOT NULL) AS conversation_exists,
          EXISTS (
            SELECT 1 FROM weave_conversation_request_traces t
            WHERE t.conversation_id = e.trace_conversation_key
              AND t.request_id = e.trace_request_id
          ) AS has_trace
        FROM weave_request_events e
        LEFT JOIN weave_conversations c ON c.public_id = e.conversation_public_id
        WHERE ${where}
        ORDER BY e.started_at ${order}, e.request_id ${order}
        LIMIT ?
      `).all(...params, safeLimit);
    const scope = '(e.conversation_public_id = ? OR e.conversation_id = ?)';
    let rows = [];
    if (cid && cleanTaskIds.length > 0) {
      const placeholders = cleanTaskIds.map(() => '?').join(', ');
      rows = select(`${scope} AND e.durable_task_id IN (${placeholders})`, [cid, cid, ...cleanTaskIds]);
    }
    if (cid && !rows.length && Number.isFinite(Number(fromAt)) && Number.isFinite(Number(toAt))) {
      // A delayed redraw can overlap a different answer's time window.
      rows = select(`${scope} AND e.started_at BETWEEN ? AND ? AND e.request_id NOT GLOB ?`,
        [cid, cid, Number(fromAt) - 2_000, Number(toAt) + 5_000, DIAGRAM_REQUEST_PREFIX + '*']);
    }
    if (answer) {
      const redraws = select("e.source_kind = 'other' AND e.request_id GLOB ?", [diagramRequestPrefix(answer) + '*'], 'DESC');
      rows.push(...redraws);
      rows.sort((a, b) => a.started_at - b.started_at);
    }
    return rows.map(normalizeRequestEventRow);
  }

  listRequestEventConversations({ query = '', workspace, limit = 80 } = {}) {
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(200, limit)) : 80;
    const clauses = ["e.conversation_public_id <> ''"];
    const params = [];
    if (typeof workspace === 'string' && workspace !== '__all__') {
      clauses.push('e.workspace = ?');
      params.push(workspace);
    }
    if (typeof query === 'string' && query.trim()) {
      const needle = `%${query.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      clauses.push("(COALESCE(c.title, e.conversation_title) LIKE ? ESCAPE '\\' OR e.workspace LIKE ? ESCAPE '\\')");
      params.push(needle, needle);
    }
    return this.db.prepare(`
      SELECT
        e.conversation_public_id AS id,
        COALESCE(c.title, MAX(e.conversation_title)) AS title,
        MAX(e.workspace) AS workspace,
        (c.public_id IS NOT NULL) AS conversation_exists,
        COALESCE(c.archived, 0) AS archived,
        COUNT(*) AS requests,
        MAX(e.finished_at) AS last_at
      FROM weave_request_events e
      LEFT JOIN weave_conversations c ON c.public_id = e.conversation_public_id
      WHERE ${clauses.join(' AND ')}
      GROUP BY e.conversation_public_id
      ORDER BY last_at DESC
      LIMIT ?
    `).all(...params, safeLimit).map((row) => ({
      id: row.id,
      title: row.title || '未命名会话',
      workspace: row.workspace || '',
      exists: Boolean(row.conversation_exists),
      archived: Boolean(row.archived),
      requests: Number(row.requests) || 0,
      lastAt: Number(row.last_at) || 0,
    }));
  }

  listRequestEventModels({ workspace } = {}) {
    const clauses = [];
    const params = [];
    if (typeof workspace === 'string' && workspace !== '__all__') {
      clauses.push('workspace = ?');
      params.push(workspace);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT provider_id, model_id, COUNT(*) AS requests
      FROM weave_request_events
      ${where}
      GROUP BY provider_id, model_id
      ORDER BY requests DESC
    `).all(...params).map((row) => ({
      providerId: row.provider_id,
      modelId: row.model_id,
      requests: Number(row.requests) || 0,
    }));
  }

  recalculateModelRequestEventCosts({ providerId, modelId, onlyUnpriced = true, calculate }) {
    if (!providerId || !modelId || typeof calculate !== 'function') return 0;
    const where = onlyUnpriced
      ? "WHERE provider_id = ? AND model_id = ? AND pricing_status IN ('unpriced', 'catalog_inferred')"
      : "WHERE provider_id = ? AND model_id = ? AND pricing_status <> 'provider_reported'";
    const rows = this.db.prepare(`
      SELECT * FROM weave_request_events ${where}
    `).all(providerId, modelId);
    if (!rows.length) return 0;
    const update = this.db.prepare(`
      UPDATE weave_request_events
      SET cost_usd = ?, cost_native = ?, cost_currency = ?, fx_rate_to_usd = ?,
          pricing_status = ?, cost_breakdown_json = ?
      WHERE request_id = ?
    `);
    let updated = 0;
    this.transaction(() => {
      for (const raw of rows) {
        const event = normalizeRequestEventRow(raw);
        const settled = calculate(event);
        if (!settled) continue;
        update.run(
          usageCost(settled.costUsd),
          usageCost(settled.costNative),
          normalizeCurrency(settled.costCurrency, 'USD'),
          settled.costCurrency === 'CNY' ? normalizeFxRate(settled.fxRateToUsd) : 1,
          PRICING_STATUS_SET.has(settled.pricingStatus) ? settled.pricingStatus : 'unpriced',
          settled.costBreakdown ? encode(settled.costBreakdown) : '',
          event.requestId,
        );
        updated += 1;
      }
    });
    return updated;
  }

  /**
   * Keep durable totals by workspace, local day and model. Only a bounded request-id
   * ledger is retained to make replayed Durable completions idempotent.
   */
  recordUsageRequest(input = {}) {
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    if (!requestId) return false;
    const at = Number.isFinite(input.at) ? Number(input.at) : Date.now();
    const day = usageDay(input.day, at);
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim().slice(0, 160)
      : 'unknown';
    const modelId = typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 240)
      : 'unknown';
    const values = {
      input: tokenCount(input.input),
      output: tokenCount(input.output),
      cacheRead: tokenCount(input.cacheRead),
      cacheWrite: tokenCount(input.cacheWrite),
      cost: usageCost(input.cost),
    };
    return this.transaction(() => {
      const inserted = this.db.prepare(`
        INSERT OR IGNORE INTO weave_usage_request_ledger(request_id, recorded_at)
        VALUES (?, ?)
      `).run(requestId.slice(0, 320), at);
      if (Number(inserted.changes) === 0) return false;
      this.db.prepare(addDailyUsage).run(
        input.workspace || usageWorkspace(this.db, input.conversationId),
        day,
        providerId,
        modelId,
        values.input,
        values.output,
        values.cacheRead,
        values.cacheWrite,
        values.cost,
        at,
      );
      this.usageLedgerWrites += 1;
      if (this.usageLedgerWrites >= USAGE_REQUEST_PRUNE_BATCH) {
        this.pruneUsageRequestLedger();
        this.usageLedgerWrites = 0;
      }
      return true;
    });
  }

  usageProjects() {
    return listUsageProjects(this.db);
  }

  usageDayFilter({ sinceDay, untilDay, workspace, includeRemoved } = {}) {
    const clauses = [];
    const params = [];
    if (typeof workspace === 'string') { clauses.push('workspace = ?'); params.push(workspace); }
    if (includeRemoved === false) clauses.push(`(workspace = '' OR workspace IN (${activeProjectIds}))`);
    if (sinceDay) { clauses.push('day >= ?'); params.push(sinceDay); }
    if (untilDay) { clauses.push('day <= ?'); params.push(untilDay); }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  usageTotals(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const row = this.db.prepare(`
      SELECT
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
        COALESCE(SUM(cost), 0) AS cost,
        COALESCE(SUM(requests), 0) AS requests,
        COUNT(DISTINCT day) AS active_days
      FROM weave_usage_daily
      ${where}
    `).get(...params);
    return {
      ...normalizeUsageRow(row),
      activeDays: tokenCount(row?.active_days),
    };
  }

  usageDaily(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const rows = this.db.prepare(`
      SELECT
        day,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(cost) AS cost,
        SUM(requests) AS requests
      FROM weave_usage_daily
      ${where}
      GROUP BY day
      ORDER BY day ASC
    `).all(...params);
    return rows.map((row) => ({ day: row.day, ...normalizeUsageRow(row) }));
  }

  usageModels(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const rows = this.db.prepare(`
      SELECT
        provider_id,
        model_id,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(cost) AS cost,
        SUM(requests) AS requests
      FROM weave_usage_daily
      ${where}
      GROUP BY provider_id, model_id
      ORDER BY input_tokens + output_tokens + cache_read_tokens + cache_write_tokens DESC
    `).all(...params);
    return rows.map((row) => ({
      providerId: row.provider_id,
      modelId: row.model_id,
      ...normalizeUsageRow(row),
    }));
  }

  usageDailyModels(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const rows = this.db.prepare(`
      SELECT
        day,
        provider_id,
        model_id,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(cost) AS cost,
        SUM(requests) AS requests
      FROM weave_usage_daily
      ${where}
      GROUP BY day, provider_id, model_id
      ORDER BY day ASC, provider_id ASC, model_id ASC
    `).all(...params);
    return rows.map((row) => ({
      day: row.day,
      providerId: row.provider_id,
      modelId: row.model_id,
      ...normalizeUsageRow(row),
    }));
  }

}

module.exports = { usageRepoPrototype: UsageRepo.prototype };
