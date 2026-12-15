const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-subagent-budget-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const { evaluateSubagentBudget } = require('../../electron/main/domains/subagents/subagent-budget.cjs');
const {
  closeStudioDatabase,
  getStudioDatabase,
  createStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('accounting survives UI history pruning, old replays and database reopen', () => {
  const filename = path.join(temporary, 'lifetime.sqlite');
  let db = createStudioDatabase(filename);
  const record = (index) => ({
    requestId: `lifetime-${index}`, conversationId: '91', at: index * 1000,
    input: 10, output: 5, cacheRead: 3, cacheWrite: 2, cost: 0.25,
  });
  try {
    for (let index = 1; index <= 20; index += 1) db.recordMetricRequest(record(index));
    assert.equal(db.listMetricRequests({ conversationId: '91' }).length, 8);
    assert.deepEqual(db.metricTotalsForConversation(91), { requests: 20, tokens: 400, cost: 5 });
    db.close();
    db = createStudioDatabase(filename);
    assert.equal(db.recordMetricRequest(record(1)), false);
    const row = db.insertConversation({ id: '91', kind: 'conversation', workspace: temporary });
    assert.deepEqual(db.metricTotalsForConversation(row.publicId), { requests: 20, tokens: 400, cost: 5 });
    db.deleteConversation(row.publicId);
    assert.deepEqual(db.metricTotalsForConversation(91), { requests: 0, tokens: 0, cost: 0 });
  } finally { db.close(); }
});

test('v17 migration seeds accounting from retained v16 telemetry exactly once', () => {
  const filename = path.join(temporary, 'migration.sqlite');
  let db = createStudioDatabase(filename);
  try {
    db.recordMetricRequest({ requestId: 'migrate-1', conversationId: '92', input: 9, cost: 0.5 });
    db.db.exec('DROP TABLE weave_conversation_metric_ledger; PRAGMA user_version = 16');
    db.close();
    db = createStudioDatabase(filename);
    assert.deepEqual(db.metricTotalsForConversation(92), { requests: 1, tokens: 9, cost: 0.5 });
    assert.equal(db.recordMetricRequest({ requestId: 'migrate-1', conversationId: '92', input: 9 }), false);
  } finally { db.close(); }
});

test('token and cost budgets are independent and zero disables a dimension', () => {
  assert.equal(evaluateSubagentBudget(
    { budgetTokens: 1_000, budgetCostUsd: 0, budgetAction: 'warn' },
    { tokens: 1_000, costUsd: 0 },
  ).exceeded, true);
  assert.equal(evaluateSubagentBudget(
    { budgetTokens: 0, budgetCostUsd: 1, budgetAction: 'stop' },
    { tokens: 100_000, costUsd: 0 },
  ).exceeded, false);
  assert.equal(evaluateSubagentBudget(
    { budgetTokens: 0, budgetCostUsd: 1, budgetAction: 'stop' },
    { tokens: 5, costUsd: 1 },
  ).exceeded, true);
});

test('warning budget reports excess without changing the action; stop remains explicit', () => {
  const warning = evaluateSubagentBudget(
    { budgetTokens: 100, budgetAction: 'warn' },
    { tokens: 150 },
  );
  const stop = evaluateSubagentBudget(
    { budgetTokens: 100, budgetAction: 'stop' },
    { tokens: 150 },
  );
  assert.equal(warning.exceeded, true);
  assert.equal(warning.budgetAction, 'warn');
  assert.equal(stop.exceeded, true);
  assert.equal(stop.budgetAction, 'stop');
});

test('metric ledger aggregates actual child requests once without estimating cost', () => {
  const db = getStudioDatabase();
  const at = Date.UTC(2026, 10, 3, 4, 0, 0);
  db.recordMetricRequest({
    requestId: 'child-request-1',
    conversationId: '73',
    at,
    input: 120,
    output: 80,
    cost: 0,
  });
  db.recordMetricRequest({
    requestId: 'child-request-1',
    conversationId: '73',
    at: at + 1_000,
    input: 999,
    output: 999,
    cost: 99,
  });
  db.recordMetricRequest({
    requestId: 'child-request-2',
    conversationId: '73',
    at: at + 2_000,
    input: 40,
    output: 10,
    cost: 0,
  });
  assert.deepEqual(db.metricTotalsForConversation(73), {
    requests: 2,
    tokens: 250,
    cost: 0,
  });
  assert.equal(evaluateSubagentBudget(
    { budgetTokens: 0, budgetCostUsd: 1, budgetAction: 'warn' },
    db.metricTotalsForConversation(73),
  ).exceeded, false);
});

test('unconfirmed requests survive a host restart, child deletion and repeated settlement', () => {
  const { requestEstimate, reserveRequest, settleRequest, subagentUsage } = require('../../electron/main/domains/subagents/index.cjs');
  const account = { tokens: 0, costUsd: 0, requests: 0, unconfirmedTokens: 0, unconfirmedCostUsd: 0, profileId: 'review', pending: {} };
  const state = { agents: {}, budgetAccounts: { '12': account } };
  const model = { maxTokens: 500, cost: { input: 1, output: 5 } };
  const estimate = requestEstimate(model, { systemPrompt: 'rules', tools: [{ name: 'read' }], messages: [] });
  assert.ok(estimate.tokens > 500);
  reserveRequest(account, 'interrupted', estimate);
  assert.equal(subagentUsage(state).reservedTokens, estimate.tokens);
  account.pending.interrupted.instance = 'previous-process';
  assert.equal(subagentUsage(state).unconfirmedTokens, estimate.tokens);
  reserveRequest(account, 'second', estimate);
  settleRequest(account, 'second', { stopReason: 'stop', usage: { input: 0, output: 0 } });
  settleRequest(account, 'second');
  const usage = subagentUsage(state, undefined, 'review');
  assert.equal(usage.reservedTokens, 0);
  assert.equal(usage.unconfirmedTokens, 2 * estimate.tokens);
  assert.equal(usage.costUsd, 0);
  assert.equal(evaluateSubagentBudget({ budgetCostUsd: 2 * estimate.costUsd }, usage).exceeded, true);
});

test('pre-generation provider errors release reservations and base64 images do not explode token estimates', () => {
  const { requestEstimate, reserveRequest, settleRequest, subagentUsage } = require('../../electron/main/domains/subagents/index.cjs');
  const model = { maxTokens: 500, cost: { input: 1, output: 5 } };
  const hugeImage = 'A'.repeat(1_500_000);
  const estimate = requestEstimate(model, {
    systemPrompt: 'inspect screenshot',
    tools: [],
    messages: [{ role: 'user', content: [{ type: 'image', mimeType: 'image/png', data: hugeImage }] }],
  });
  assert.ok(estimate.tokens < 5_000, `expected bounded image estimate, got ${estimate.tokens}`);

  const account = { tokens: 0, costUsd: 0, requests: 0, unconfirmedTokens: 0, unconfirmedCostUsd: 0, profileId: '', pending: {} };
  const state = { agents: {}, budgetAccounts: { '21': account } };
  reserveRequest(account, 'rate-limit', estimate);
  settleRequest(account, 'rate-limit', {
    stopReason: 'error',
    content: [],
    errorMessage: '429 Too Many Requests',
    usage: { input: 0, output: 0 },
  });
  assert.equal(subagentUsage(state).unconfirmedTokens, 0);
  assert.equal(subagentUsage(state).reservedTokens, 0);

  reserveRequest(account, 'transport-throw', estimate);
  settleRequest(account, 'transport-throw', undefined, { discard: true });
  assert.equal(subagentUsage(state).unconfirmedTokens, 0);

  reserveRequest(account, 'mid-stream-error', estimate);
  settleRequest(account, 'mid-stream-error', {
    stopReason: 'error',
    content: [{ type: 'text', text: 'partial output' }],
    usage: { input: 0, output: 0 },
  });
  assert.equal(subagentUsage(state).unconfirmedTokens, estimate.tokens);
});
