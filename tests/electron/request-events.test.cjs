const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  handleCompletedModelRequest,
  listRequestEventFilterOptions,
  listTurnRequests,
  queryRequestEventsPage,
  readConversationMetricsSummary,
  readRequestEventDetail,
  recordBoardDiagramRequest,
  recalculateModelCosts,
  serializeRequestEventsExport,
} = require('../../electron/main/domains/usage/request-events.cjs');

function createTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-req-events-'));
  const file = path.join(dir, 'pi-studio.sqlite');
  const db = new StudioDatabase(file);
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('late board redraw stays on its answer and branch, bills once and never borrows the next turn trace', () => {
  const { db, cleanup } = createTempDb();
  try {
    const options = { database: db, broadcast: false, allCatalogs: [] };
    const workspace = '/tmp/board-requests';
    const thread = { id: 'draw', title: '测试图解', workspace };
    const conv = db.insertConversation({ id: '42', publicId: 'team-task-draw-branch-old', workspace, kind: 'durable' });
    const at = Date.now();
    const common = { providerId: 'test', modelId: 'm', at, finishedAt: at + 400, durationMs: 400 };
    db.saveRequestTrace(conv.publicId, { id: '2:1', requestId: '2:1', taskId: '2', attempt: 1,
      conversationId: conv.publicId, createdAt: at, messages: [], stats: {}, tools: [] });
    handleCompletedModelRequest({ ...common, requestId: 'next', conversationId: '42', taskId: '2', status: 'done' }, options);
    const redraw = { ...common, conversationId: conv.publicId, answerId: 'old', thread, redrawId: 'first',
      outcome: 'applied', usage: { input: 201, output: 90, cacheRead: 10, cacheWrite: 0 } };
    assert.equal(recordBoardDiagramRequest(redraw, options).inserted, true);
    assert.equal(recordBoardDiagramRequest(redraw, options).inserted, false);
    assert.equal(db.usageTotals({ workspace }).requests, 2);
    const filter = { conversationId: 'thread:draw' };
    assert.equal(queryRequestEventsPage(filter, options).totalCount, 2);
    const turn = { conversationId: conv.publicId, fromAt: at, toAt: at + 400 };
    assert.deepEqual(listTurnRequests({ ...turn, boardEventId: 'next' }, options).items.map(i => i.requestId), ['next']);
    assert.equal(listTurnRequests({ conversationId: '', boardEventId: '*' }, options).items.length, 0);
    const [event] = listTurnRequests({ conversationId: 'team-task-draw-branch-new', boardEventId: 'old' }, options).items;
    assert.equal(event.sourceKind, 'diagram');
    assert.equal(event.conversationPublicId, conv.publicId);
    assert.equal(event.requestId, queryRequestEventsPage({ ...filter, sourceKind: 'diagram' }, options).items[0].requestId);
    const detail = readRequestEventDetail({ requestId: event.requestId, includeTrace: true }, options);
    assert.equal(detail.trace, undefined);
    assert.equal(detail.traceUnavailableReason, 'not_captured');
  } finally {
    cleanup();
  }
});

test('request_events persists, correlates 1:1 with request traces, filters, paginates, and survives conversation deletion', () => {
  const { db, cleanup } = createTempDb();
  try {
    db.upsertWorkspace({ cwd: '/tmp/demo-app', name: 'Demo App' });
    db.upsertProvider({
      id: 'bailian',
      name: '阿里百炼',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      api: 'openai-completions',
      billingMode: 'auto',
      pricingMultiplier: 1,
      pricingCurrency: 'CNY',
    });
    db.upsertModel({
      providerId: 'bailian',
      modelId: 'qwen-max',
      name: 'Qwen Max',
      api: 'openai-completions',
      pricing: {
        billingMode: 'auto',
        currency: 'CNY',
        input: 4,
        output: 12,
        cacheRead: 0.4,
        cacheWrite: 0,
      },
    });
    const conv = db.insertConversation({
      id: '101',
      workspace: '/tmp/demo-app',
      kind: 'durable',
      title: '实现请求事件页面',
    });

    // Save a redacted request trace keyed by taskId:attempt = "42:1"
    db.saveRequestTrace(conv.publicId, {
      id: '42:1',
      requestId: '42:1',
      conversationId: conv.publicId,
      taskId: '42',
      attempt: 1,
      createdAt: 1_760_000_000_000,
      model: { provider: 'bailian', modelId: 'qwen-max' },
      messages: [{ index: 0, role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      tools: [],
      stats: { messageCount: 1, systemChars: 0, userChars: 20, assistantChars: 0, toolResultChars: 0, imageCount: 0, toolCallCount: 0, toolDefinitionCount: 0, estimatedChars: 20 },
      truncated: false,
    });

    // Record 3 requests: success with trace, length-stopped, and failed
    handleCompletedModelRequest({
      requestId: 'span-1',
      at: 1_760_000_000_000,
      finishedAt: 1_760_000_008_000,
      conversationId: '101',
      status: 'done',
      stopReason: 'stop',
      providerId: 'bailian',
      modelId: 'qwen-max',
      api: 'openai-completions',
      reasoning: 'high',
      taskId: '42',
      attempt: 1,
      tps: 150,
      ttftMs: 1200,
      durationMs: 8000,
      input: 100_000,
      output: 10_000,
      cacheRead: 900_000,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    handleCompletedModelRequest({
      requestId: 'span-2',
      at: 1_760_000_010_000,
      finishedAt: 1_760_000_020_000,
      conversationId: '101',
      status: 'done',
      stopReason: 'length',
      providerId: 'bailian',
      modelId: 'unpriced-model',
      api: 'openai-completions',
      taskId: '43',
      attempt: 2,
      tps: 80,
      ttftMs: 500,
      durationMs: 10000,
      input: 20_000,
      output: 4_000,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    handleCompletedModelRequest({
      requestId: 'span-3',
      at: 1_760_000_030_000,
      finishedAt: 1_760_000_032_000,
      conversationId: '101',
      status: 'failed',
      stopReason: 'error',
      errorMessage: '429 rate_limit_exceeded',
      providerId: 'bailian',
      modelId: 'qwen-max',
      taskId: '44',
      attempt: 1,
      tps: 0,
      ttftMs: undefined,
      durationMs: 2000,
      input: 1_000,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Page 1 with limit 2
    const page1 = queryRequestEventsPage({ limit: 2 }, { database: db });
    assert.equal(page1.totalCount, 3);
    assert.equal(page1.items.length, 2);
    assert.equal(page1.items[0].requestId, 'span-3');
    assert.equal(page1.items[0].outcome, 'failed');
    assert.equal(page1.items[1].requestId, 'span-2');
    assert.equal(page1.items[1].outcome, 'length');
    assert.equal(page1.items[1].pricingStatus, 'unpriced');
    assert.ok(page1.nextCursor);

    // Page 2 via cursor
    const page2 = queryRequestEventsPage({ limit: 2, cursor: page1.nextCursor }, { database: db });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.items[0].requestId, 'span-1');
    assert.equal(page2.items[0].hasTrace, true);
    assert.equal(page2.items[0].costCurrency, 'CNY');
    assert.equal(page2.items[0].pricingStatus, 'user_override');
    assert.equal(page2.items[0].cacheHitRatio, 0.9);
    assert.equal(page2.nextCursor, null);

    // 1:1 detail + lazy trace read
    const detail = readRequestEventDetail({ requestId: 'span-1', includeTrace: true }, { database: db });
    assert.ok(detail.trace);
    assert.equal(detail.trace.requestId, '42:1');

    // Turn lookup by taskId
    const turn = listTurnRequests({ conversationId: conv.publicId, taskIds: ['42'] }, { database: db });
    assert.equal(turn.items.length, 1);
    assert.equal(turn.items[0].requestId, 'span-1');

    // Filters
    const failedOnly = queryRequestEventsPage({ outcome: 'failed' }, { database: db });
    assert.equal(failedOnly.totalCount, 1);
    const retriesOnly = queryRequestEventsPage({ retriesOnly: true }, { database: db });
    assert.equal(retriesOnly.totalCount, 1);
    assert.equal(retriesOnly.items[0].requestId, 'span-2');
    const filterOpts = listRequestEventFilterOptions({}, { database: db });
    assert.equal(filterOpts.conversations.length, 1);
    assert.equal(filterOpts.conversations[0].requests, 3);

    // Recalculate unpriced model after setting a new custom price
    db.upsertModel({
      providerId: 'bailian',
      modelId: 'unpriced-model',
      name: 'Unpriced Model',
      api: 'openai-completions',
      pricing: { billingMode: 'auto', currency: 'USD', input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
    });
    const recalc = recalculateModelCosts({ providerId: 'bailian', modelId: 'unpriced-model', onlyUnpriced: true }, { database: db, allCatalogs: [] });
    assert.equal(recalc.updatedCount, 1);
    const updatedSpan2 = readRequestEventDetail({ requestId: 'span-2' }, { database: db });
    assert.equal(updatedSpan2.event.pricingStatus, 'user_override');
    // 20k * 1/1M + 4k * 2/1M = 0.02 + 0.008 = 0.028
    assert.equal(updatedSpan2.event.costUsd, 0.028);

    // Conversation metrics summary reads cost_breakdown_json without SQL error
    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    assert.equal(summary.hasData, true);
    assert.equal(summary.steps, 3);
    assert.ok(summary.billedCostUsd > 0);
    assert.ok(summary.referenceCostUsd >= summary.billedCostUsd);

    // Offset pagination works cleanly alongside cursor pagination
    const offsetPage2 = queryRequestEventsPage({ limit: 1, offset: 1 }, { database: db });
    assert.equal(offsetPage2.totalCount, 3);
    assert.equal(offsetPage2.items.length, 1);
    assert.equal(offsetPage2.items[0].requestId, 'span-2');
    const offsetPage3 = queryRequestEventsPage({ limit: 1, offset: 2 }, { database: db });
    assert.equal(offsetPage3.items.length, 1);
    assert.equal(offsetPage3.items[0].requestId, 'span-1');
    assert.equal(offsetPage3.nextCursor, null);

    // Export CSV
    const csv = serializeRequestEventsExport(page1.items, 'csv');
    assert.ok(csv.includes('started_at,day,provider'));
    assert.ok(csv.includes('span-3'));

    // Deleting the conversation preserves request_events while marking conversationExists = false
    db.deleteConversation(conv.id);
    const afterDelete = readRequestEventDetail({ requestId: 'span-1' }, { database: db });
    assert.ok(afterDelete);
    assert.equal(afterDelete.event.conversationExists, false);
    assert.equal(afterDelete.event.conversationTitle, '实现请求事件页面');
  } finally {
    cleanup();
  }
});

test('conversation metrics summary filters sub-50ms and single-chunk TPS outliers', () => {
  const { db, cleanup } = createTempDb();
  try {
    const conv = db.insertConversation({
      id: '201',
      workspace: '/tmp/tps',
      kind: 'durable',
      title: 'TPS 离群测试',
    });
    // Normal streaming sample: 160 tok/s
    handleCompletedModelRequest({
      requestId: 'tps-normal',
      at: 1_760_000_000_000,
      finishedAt: 1_760_000_002_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 160,
      ttftMs: 400,
      durationMs: 2_000,
      input: 1_000,
      output: 256,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });
    // Historical corrupted single-chunk row: ttftMs ≈ durationMs produced 732313.7 tok/s
    handleCompletedModelRequest({
      requestId: 'tps-single-chunk',
      at: 1_760_000_010_000,
      finishedAt: 1_760_000_012_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 732_313.7,
      ttftMs: 1_999,
      durationMs: 2_000,
      input: 1_000,
      output: 400,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });
    // Ultra-short sub-50ms burst: should be ignored
    handleCompletedModelRequest({
      requestId: 'tps-sub50',
      at: 1_760_000_020_000,
      finishedAt: 1_760_000_020_010,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 95_000,
      ttftMs: 5,
      durationMs: 10,
      input: 100,
      output: 50,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    // Single-chunk row falls back to 400 / 2.0s = 200 tok/s; sub-50ms row is excluded.
    assert.equal(summary.peakTps, 200);
    assert.equal(summary.avgTps, 180);
    assert.equal(summary.tpsSeries.length, 2);

    // Call-record list and detail views also sanitize corrupted historical TPS values.
    const page = queryRequestEventsPage({ conversationId: conv.publicId }, { database: db });
    const byId = new Map(page.items.map((item) => [item.requestId, item]));
    assert.equal(byId.get('tps-normal').tps, 160);
    assert.equal(byId.get('tps-single-chunk').tps, 200);
    assert.equal(byId.get('tps-sub50').tps, 0);
  } finally {
    cleanup();
  }
});

test('readConversationMetricsSummary aggregates parallel thread branches and reports latestContextTokens', () => {
  const { db, cleanup } = createTempDb();
  try {
    const mainConv = db.insertConversation({
      id: '301',
      publicId: 'team-task-t42',
      workspace: '/tmp/proj',
      kind: 'durable',
      title: '[团队 #42] 主分支',
    });
    const branchConv = db.insertConversation({
      id: '302',
      publicId: 'team-task-t42-branch-r2',
      workspace: '/tmp/proj',
      kind: 'durable',
      title: '[团队 #42] 并行分支',
    });

    handleCompletedModelRequest({
      requestId: 'thread-main-1',
      at: 1_760_000_100_000,
      finishedAt: 1_760_000_102_000,
      conversationId: String(mainConv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 100,
      ttftMs: 400,
      durationMs: 2_000,
      input: 4_000,
      output: 500,
      cacheRead: 1_000,
      cacheWrite: 0,
      cost: 0.02,
    }, { database: db, allCatalogs: [], broadcast: false });

    handleCompletedModelRequest({
      requestId: 'thread-branch-1',
      at: 1_760_000_110_000,
      finishedAt: 1_760_000_113_000,
      conversationId: String(branchConv.id),
      status: 'done',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 140,
      ttftMs: 300,
      durationMs: 3_000,
      input: 6_000,
      output: 800,
      cacheRead: 2_000,
      cacheWrite: 200,
      cost: 0.03,
    }, { database: db, allCatalogs: [], broadcast: false });

    const single = readConversationMetricsSummary({ conversationId: mainConv.publicId }, { database: db });
    assert.equal(single.latestContextTokens, 5_500);
    assert.equal(single.latestContextAt, 1_760_000_102_000);
    assert.equal(single.steps, 1);

    const threadAgg = readConversationMetricsSummary({ conversationId: 'thread:t42' }, { database: db });
    assert.equal(threadAgg.hasData, true);
    assert.equal(threadAgg.steps, 2);
    assert.equal(threadAgg.branchCount, 2);
    assert.equal(threadAgg.totalTokens, 5_500 + 9_000);
    assert.equal(threadAgg.peakTps, 140);
    assert.equal(threadAgg.primaryConversationId, 'team-task-t42');

    // queryRequestEventsPage also accepts conversationId='thread:<threadId>'
    // and returns events across main + parallel branches + child worker threads.
    const otherConv = db.insertConversation({
      id: '303',
      publicId: 'team-task-t99',
      workspace: '/tmp/proj',
      kind: 'durable',
      title: '[团队 #99] 无关线程',
    });
    handleCompletedModelRequest({
      requestId: 'other-thread-1',
      at: 1_760_000_120_000,
      finishedAt: 1_760_000_121_000,
      conversationId: String(otherConv.id),
      status: 'failed',
      stopReason: 'error',
      errorMessage: 'unrelated error',
      providerId: 'openai',
      modelId: 'gpt-4o',
      tps: 0,
      durationMs: 1_000,
      input: 100,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const threadPage = queryRequestEventsPage({ conversationId: 'thread:t42', limit: 20 }, { database: db });
    assert.equal(threadPage.totalCount, 2);
    assert.deepEqual(
      threadPage.items.map((item) => item.requestId),
      ['thread-branch-1', 'thread-main-1'],
    );
    assert.equal(threadPage.summary.totalRequests, 2);
    assert.equal(
      threadPage.summary.totalInputTokens
        + threadPage.summary.totalCacheReadTokens
        + threadPage.summary.totalCacheWriteTokens
        + threadPage.summary.totalOutputTokens,
      5_500 + 9_000,
    );

    const threadFailed = queryRequestEventsPage({ conversationId: 'thread:t42', outcome: 'failed' }, { database: db });
    assert.equal(threadFailed.totalCount, 0);
    assert.equal(threadFailed.items.length, 0);
  } finally {
    cleanup();
  }
});

test('avgCacheHitRatio includes zero-hit misses for cache-capable models and filters burst-decode peakTps spikes', () => {
  const { db, cleanup } = createTempDb();
  try {
    const conv = db.insertConversation({
      id: '401',
      workspace: '/tmp/stats',
      kind: 'durable',
      title: '缓存与峰值统计口径测试',
    });
    // Cache-capable model: 1 hit (90% hit on 10k prompt) + 1 total miss (0% hit on 10k prompt) -> true avg = 45%
    handleCompletedModelRequest({
      requestId: 'cache-hit-1',
      at: 1_760_000_200_000,
      finishedAt: 1_760_000_204_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
      tps: 150,
      ttftMs: 1_000,
      durationMs: 4_000,
      input: 1_000,
      output: 450,
      cacheRead: 9_000,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Burst-buffered 207ms decode with 0% cache hit: raw tps=1172.9 must not become peakTps
    handleCompletedModelRequest({
      requestId: 'cache-miss-burst',
      at: 1_760_000_210_000,
      finishedAt: 1_760_000_223_919,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'opencode-go',
      modelId: 'deepseek-v4.1-flash',
      tps: 1172.9,
      ttftMs: 13_711.8,
      durationMs: 13_919,
      input: 10_000,
      output: 243,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    // Unrelated model that never reports cache tokens should not dilute cache-capable model average
    handleCompletedModelRequest({
      requestId: 'non-cache-model',
      at: 1_760_000_230_000,
      finishedAt: 1_760_000_232_000,
      conversationId: String(conv.id),
      status: 'done',
      providerId: 'local',
      modelId: 'no-cache-model',
      tps: 80,
      ttftMs: 500,
      durationMs: 2_000,
      input: 50_000,
      output: 120,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
    }, { database: db, allCatalogs: [], broadcast: false });

    const page = queryRequestEventsPage({ conversationId: conv.publicId }, { database: db });
    assert.ok(Math.abs(page.summary.avgCacheHitRatio - 0.45) < 1e-6);
    const byId = new Map(page.items.map((item) => [item.requestId, item]));
    assert.equal(byId.get('cache-miss-burst').tps, 17.5);

    const summary = readConversationMetricsSummary({ conversationId: conv.publicId }, { database: db });
    assert.equal(summary.peakTps, 150);
  } finally {
    cleanup();
  }
});
