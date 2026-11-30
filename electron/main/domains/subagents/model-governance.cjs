// Provider admission is outside Durable's best-effort extension hooks. Both
// generation and compaction go through this adapter, including recovered runs.
const { randomUUID } = require('node:crypto');
const { createProtocol } = require('./protocol.cjs');
const { runDefaults, assertBudgetAvailable } = require('./role-runtime.cjs');
const { listSubagentProfiles, findSubagentProfile } = require('./profiles.cjs');
const { requestEstimate, reserveRequest, settleRequest } = require('./usage.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const routes = new WeakMap();
function routeToken(durable) {
  if (!routes.has(durable)) routes.set(durable, durable.defineDocFamily({
    kind: 'studio.subagent-provider-owner', family: true, version: 1, scope: 'session',
    initial: owner => owner, checkpointWhen: () => true,
  }));
  return routes.get(durable);
}

async function bindProviderOwner(durable, tx, childId, parentId, workspace) {
  const provider = await tx.doc(durable.ProviderDoc, childId);
  await tx.doc(routeToken(durable), provider.sessionId, { childId, parentId, workspace: workspace || '' });
}

async function ensureBudgetAccount(durable, tx, registry, agent) {
  const childId = agent.conversationId;
  registry.budgetAccounts ||= {};
  if (registry.budgetAccounts[childId]) return registry.budgetAccounts[childId];
  const metric = getStudioDatabase().metricTotalsForConversation(childId);
  const previous = await tx.doc(durable.UsageDoc, childId);
  const recorded = Object.values(previous.models).reduce((sum, item) => ({
    tokens: sum.tokens + item.input + item.output + item.cacheRead + item.cacheWrite,
    costUsd: sum.costUsd + (item.cost?.total || 0),
  }), { tokens: 0, costUsd: 0 });
  const account = {
    tokens: Math.max(metric.tokens, recorded.tokens), costUsd: Math.max(metric.cost, recorded.costUsd),
    requests: metric.requests, profileId: agent.profileId || '', unconfirmedTokens: 0, unconfirmedCostUsd: 0, pending: {},
  };
  registry.budgetAccounts[childId] = account;
  return registry.budgetAccounts[childId];
}

async function indexExistingChildren(durable, harness, storage, context) {
  const marker = durable.defineDoc({ kind: 'studio.subagent-provider-index', version: 1, scope: 'session',
    initial: () => ({ complete: false }), checkpointWhen: () => true });
  if ((await harness.snapshot(marker, context))?.complete) return;
  const { ChildContext, Subagents, SupervisorDeadline } = createProtocol(durable);
  let cursor;
  do {
    const page = await storage.scanConversations({}, 128, cursor, context);
    for (const row of page.items) {
      if (!row.owner) continue;
      const child = await harness.snapshot(ChildContext, row.id, context);
      if (!child?.parentConversationId) continue;
      const parent = await harness.conversation(child.parentConversationId, context);
      if (!parent) continue;
      await harness.commit(async tx => {
        const { cwd } = await tx.doc(durable.AgentDoc, parent.id);
        await bindProviderOwner(durable, tx, row.id, parent.id, cwd);
        const registry = await tx.doc(Subagents, parent.id);
        const agent = Object.values(registry.agents).find(item => item.conversationId === row.id);
        if (agent) await ensureBudgetAccount(durable, tx, registry, agent);
        for (const request of Object.values(registry.supervisorRequests)) {
          if (request.childConversationId !== row.id || request.status !== 'pending' || request.deadlineAt) continue;
          const profileId = registry.agents[request.childName]?.profileId;
          const profile = profileId && listSubagentProfiles().find(row => row.id === profileId);
          request.deadlineAt = (request.createdAt || Date.now()) + runDefaults(cwd, profile).supervisorTimeoutMs;
          await tx.createTask(SupervisorDeadline, { requestId: request.requestId, deadlineAt: request.deadlineAt },
            { conversationId: parent.id, ownership: { kind: 'conversation' }, background: true });
        }
      }, context);
    }
    cursor = page.next;
  } while (cursor);
  await harness.commit(async tx => { (await tx.doc(marker)).complete = true; }, context);
}

// The desktop has one provider dispatcher. Waiting for a slot owns no request,
// budget reservation or timer. Durable reissues outstanding work after a reopen.
function createRequestPool(readLimit) {
  let active = 0;
  const queue = new Set();
  function dispatch() {
    for (const ticket of queue) {
      if (active >= readLimit()) break;
      queue.delete(ticket);
      ticket.signal?.removeEventListener('abort', ticket.abort);
      active++;
      ticket.resolve(() => { active--; dispatch(); });
    }
  }
  return signal => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const ticket = { signal, resolve, abort() { queue.delete(ticket); reject(signal.reason); } };
    signal?.addEventListener('abort', ticket.abort, { once: true });
    queue.add(ticket);
    dispatch();
  });
}

function createGovernedModels(durable, harnessFor, context, piAi) {
  const acquire = createRequestPool(() => runDefaults('').globalMaxConcurrent);
  const { Subagents } = createProtocol(durable);
  const wrappers = new WeakMap();
  async function request(model, input, options, send) {
    const harness = harnessFor();
    const owner = options?.sessionId && await harness.snapshot(routeToken(durable), options.sessionId, context);
    if (!owner) return send(options);
    const { childId, parentId, workspace } = owner;
    const release = await acquire(options.signal);
    const key = randomUUID();
    let admitted = false;
    let sent = false;
    let sendFailed = false;
    let response;
    try {
      const estimate = requestEstimate(model, input, options);
      await harness.commit(async tx => {
        const state = await tx.doc(Subagents, parentId);
        const agent = Object.values(state.agents).find(item => item.conversationId === childId);
        const hasActiveReporter = agent && Object.values(state.reporters || {}).some(row => (
          row.name === agent.name && row.active && !row.stopRequested
        ));
        if (!agent || (agent.lastStatus === 'stopped' && !hasActiveReporter)) throw new Error('子智能体已停止或已删除');
        const profile = agent.profileId ? findSubagentProfile(agent.profileId) : null;
        const defaults = runDefaults(workspace, profile);
        const parentDefaults = runDefaults(workspace);
        const account = await ensureBudgetAccount(durable, tx, state, agent);
        const usage = assertBudgetAvailable(parentId, defaults, state, profile, parentDefaults, estimate);
        reserveRequest(account, key, estimate);
        if (usage.warning) agent.budgetWarning = usage.warning;
        else delete agent.budgetWarning;
        options.signal?.throwIfAborted();
      }, context);
      admitted = true;
      // Durable owns retries, so every new dispatch gets a fresh estimate. Keep
      // governed work on the foreground provider stream so Stop can cancel it.
      options.signal?.throwIfAborted();
      sent = true;
      try {
        response = await send({ ...options, deferred: false, maxRetries: 0 });
      } catch (error) {
        sendFailed = true;
        throw error;
      }
      return response;
    } finally {
      try {
        if (admitted) await harness.commit(async tx => {
          const state = await tx.doc(Subagents, parentId);
          const account = state.budgetAccounts?.[childId];
          if (sent) settleRequest(account, key, response, { discard: sendFailed && !options?.signal?.aborted });
          else if (account) delete account.pending[key];
        }, context);
      } finally { release(); }
    }
  }
  return models => {
    if (wrappers.has(models)) return wrappers.get(models);
    const handlers = {};
    handlers.completeSimple = (model, input, options) => request(model, input, options,
      forwarded => models.completeSimple(model, input, forwarded));
    handlers.streamSimple = (model, input, options) => {
      const output = piAi.createAssistantMessageEventStream();
      void (async () => {
        try {
          const answer = await request(model, input, options, async forwarded => {
            const stream = models.streamSimple(model, input, forwarded);
            for await (const event of stream) {
              if (event.type !== 'done' && event.type !== 'error') output.push(event);
            }
            return stream.result();
          });
          if (answer.stopReason === 'error' || answer.stopReason === 'aborted') {
            output.push({ type: 'error', reason: answer.stopReason, error: answer });
          } else output.push({ type: 'done', reason: answer.stopReason, message: answer });
        } catch (error) {
          const reason = options?.signal?.aborted ? 'aborted' : 'error';
          output.push({ type: 'error', reason, error: { role: 'assistant', provider: model.provider, model: model.id, api: model.api,
            content: [], timestamp: Date.now(), stopReason: reason, errorMessage: String(error.message || error),
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
        }
      })();
      return output;
    };
    const wrapped = new Proxy(handlers, {
      has: (_, key) => key in handlers || key in models,
      get: (_, key) => {
        if (Object.hasOwn(handlers, key)) return handlers[key];
        const value = models[key];
        return typeof value === 'function' ? value.bind(models) : value;
      },
    });
    wrappers.set(models, wrapped);
    return wrapped;
  };
}

module.exports = { bindProviderOwner, indexExistingChildren, createGovernedModels, createRequestPool };
