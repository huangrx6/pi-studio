const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

// A different instance means the host stopped before receiving a final usage receipt.
const instance = randomUUID();

function subagentUsage(state, database = getStudioDatabase(), profileId) {
  const total = { tokens: 0, costUsd: 0, requests: 0, reservedTokens: 0, reservedCostUsd: 0,
    unconfirmedTokens: 0, unconfirmedCostUsd: 0 };
  const accounts = state?.budgetAccounts || {};
  const seen = new Set();
  for (const agent of Object.values(state?.agents || {})) {
    if (accounts[agent.conversationId] || seen.has(agent.conversationId) || (profileId && agent.profileId !== profileId)) continue;
    seen.add(agent.conversationId);
    const usage = database.metricTotalsForConversation(agent.conversationId);
    total.tokens += usage.tokens;
    total.costUsd += usage.cost;
    total.requests += usage.requests;
  }
  // Accounts belong to the parent, even after its child transcript is deleted.
  for (const account of Object.values(accounts)) {
    if (profileId && account.profileId !== profileId) continue;
    total.tokens += account.tokens;
    total.costUsd += account.costUsd;
    total.requests += account.requests;
    total.unconfirmedTokens += account.unconfirmedTokens || 0;
    total.unconfirmedCostUsd += account.unconfirmedCostUsd || 0;
    for (const row of Object.values(account.pending)) {
      if (row.instance === instance) {
        total.reservedTokens += row.tokens;
        total.reservedCostUsd += row.costUsd;
      } else {
        total.unconfirmedTokens += row.tokens;
        total.unconfirmedCostUsd += row.costUsd;
      }
    }
  }
  return total;
}

const IMAGE_ESTIMATE_TOKENS = 1_600;

function estimateInputTokens(context) {
  let imageTokens = 0;
  const serialized = JSON.stringify({
    systemPrompt: context.systemPrompt,
    tools: context.tools,
    messages: context.messages,
  }, (_key, value) => {
    if (value && typeof value === 'object' && value.type === 'image' && typeof value.data === 'string') {
      imageTokens += IMAGE_ESTIMATE_TOKENS;
      const { data: _data, ...rest } = value;
      return rest;
    }
    return value;
  });
  return Math.ceil(Buffer.byteLength(serialized) / 3) + imageTokens;
}

function requestEstimate(model, context, options = {}) {
  const input = estimateInputTokens(context);
  const output = Math.min(options.maxTokens || 4096, model.maxTokens || 4096);
  const cost = model.cost || {};
  // Zero tariffs also occur when a custom provider omits its price list.
  const priced = Object.values(cost).some(n => typeof n === 'number' && n > 0);
  const inputRate = priced ? Math.max(cost.input || 0, cost.cacheWrite || 0, cost.cacheRead || 0) : 1;
  const outputRate = priced ? cost.output || 0 : 5;
  return { tokens: input + output, costUsd: (input * inputRate + output * outputRate) / 1e6, inputRate, outputRate, priced };
}

function reserveRequest(account, key, estimate) {
  for (const [id, prior] of Object.entries(account.pending)) {
    if (prior.instance !== instance) settleRequest(account, id);
  }
  account.pending[key] = { ...estimate, instance };
}

function settleRequest(account, id, message, { discard = false } = {}) {
  const booked = account?.pending[id];
  if (!booked) return;
  const usage = message?.usage;
  const input = (usage?.input || 0) + (usage?.cacheRead || 0) + (usage?.cacheWrite || 0);
  const output = usage?.output || 0;
  const rejectedBeforeGeneration = discard
    || (message?.stopReason === 'error'
      && !input
      && !output
      && !(Array.isArray(message.content) && message.content.length > 0));
  if (rejectedBeforeGeneration) {
    delete account.pending[id];
    return;
  }
  if (!usage || (!input && !output)) {
    account.unconfirmedTokens += booked.tokens;
    account.unconfirmedCostUsd += booked.costUsd;
  } else {
    account.tokens += input + output;
    account.costUsd += usage.cost?.total || (input * booked.inputRate + output * booked.outputRate) / 1e6;
    account.requests++;
  }
  delete account.pending[id];
}

module.exports = { subagentUsage, requestEstimate, reserveRequest, settleRequest };
