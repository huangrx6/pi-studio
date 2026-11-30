import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import * as durable from '@earendil-works/pi-durable';
import * as piAi from '@earendil-works/pi-ai';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import subagents from '../../electron/main/domains/subagents/index.cjs';
import permissions from '../../electron/main/domains/permissions/index.cjs';
import settings from '../../electron/main/core/app-settings.cjs';
import schema from '../../electron/main/domains/tools/tool-schema.cjs';
import studioDb from '../../electron/main/core/studio-db.cjs';

async function open(config, respond, { indexExisting = true, extraExtensions = [] } = {}) {
  settings.setSubagentConfig('user', '', { defaultModel: 'faux/worker', worktreeIsolation: 'off',
    budgetTokens: 0, budgetCostUsd: 0, budgetAction: 'stop', ...config });
  const { parentExtension, channel } = subagents.createSubagentExtension(durable, piAi);
  const registry = durable.createRegistry();
  registry.install(parentExtension);
  registry.install(channel);
  for (const extension of extraExtensions) registry.install(extension);
  const faux = piAi.fauxProvider({ provider: 'faux', models: [{ id: 'parent' }, { id: 'worker' }] });
  faux.setResponses(Array(100).fill(respond));
  const models = piAi.createModels();
  models.setProvider(faux.provider);
  const access = subagents.createGovernedModels(durable, () => harness, ctx, piAi);
  const storage = new durable.MemoryStorage();
  const harness = await durable.Harness.open(storage, { models: access(models), registry }, ctx);
  if (indexExisting) await subagents.indexExistingChildren(durable, harness, storage, ctx);
  const agent = { model: { provider: 'faux', modelId: 'parent' }, extensions: [parentExtension, channel, ...extraExtensions],
    tools: [...parentExtension.tools, ...extraExtensions.flatMap(extension => extension.tools || [])] };
  const state = parent => harness.snapshot(subagents.createProtocol(durable).Subagents, parent.id, ctx);
  return { harness, storage, agent, state, parent: await harness.root(ctx, { agent }) };
}

function delegate(names) {
  return piAi.fauxAssistantMessage(piAi.fauxToolCall('subagent',
    { action: 'spawn', tasks: names.map(name => ({ name, task: name })) }, { id: 'delegate' }), { stopReason: 'toolUse' });
}

async function until(check) {
  for (let i = 0; i < 400; i++) {
    const result = await check();
    if (result) return result;
    await delay(5);
  }
  assert.fail('condition did not become true');
}

test('one transport pool spans parents and stopping one parent cancels its workers and queued requests', { timeout: 12000 }, async () => {
  let active = 0, peak = 0;
  const calls = [], gates = new Map();
  const { harness, agent, parent, state } = await open({ globalMaxConcurrent: 2, maxConcurrent: 1 }, async (input, options, _, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') return last.role === 'user' ? delegate([last.content + '-a', last.content + '-b']) : piAi.fauxAssistantMessage('joined');
    const name = last.content;
    calls.push(name);
    const gate = Promise.withResolvers();
    gates.set(name, gate);
    peak = Math.max(++active, peak);
    try {
      await Promise.race([gate.promise, new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }))]);
      return piAi.fauxAssistantMessage('finished ' + name);
    } finally { active--; }
  });
  try {
    const other = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent }, ctx);
    const third = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent }, ctx);
    const submit = (c, content) => c.submit({ type: 'input', content }, ctx);
    const left = await submit(parent, 'left');
    await until(() => gates.has('left-a'));
    const right = await submit(other, 'right');
    await until(() => gates.has('right-a'));
    const waiting = await submit(third, 'third');
    await until(async () => Object.keys((await state(third))?.agents || {}).length);
    assert.equal(active, 2);
    await subagents.stopParentWork(durable, harness, parent, ctx);
    assert.equal((await left.wait(ctx)).status, 'unanswered');
    assert.equal((await state(parent)).agents['left-b'].lastStatus, 'stopped');
    await until(() => gates.has('third-a'));
    for (const prefix of ['right', 'third']) {
      gates.get(prefix + '-a').resolve();
      await until(() => gates.has(prefix + '-b'));
      gates.get(prefix + '-b').resolve();
    }
    assert.equal((await right.wait(ctx)).status, 'done');
    assert.equal((await waiting.wait(ctx)).status, 'done');
    assert.equal(peak, 2);
    assert.ok(!calls.includes('left-b'));
    assert.equal(active, 0);
  } finally { for (const gate of gates.values()) gate.resolve(); await harness.close(ctx); }
});

test('four simultaneous requests reserve a shared cost budget before dispatch, even without metrics', { timeout: 8000 }, async () => {
  const gate = Promise.withResolvers();
  let sent = 0;
  const { harness, parent, state } = await open({ globalMaxConcurrent: 4, budgetCostUsd: 0.035 }, async (input, _, __, model) => {
    if (model.id === 'parent') return input.messages.at(-1).role === 'user' ? delegate(['one', 'two', 'three', 'four']) : piAi.fauxAssistantMessage('joined');
    sent++;
    await gate.promise;
    return piAi.fauxAssistantMessage('actual', { usage: { input: 100, output: 100 } });
  });
  try {
    const submission = await parent.submit({ type: 'input', content: 'cost gate' }, ctx);
    const registry = await until(async () => {
      const s = await state(parent);
      return Object.values(s?.agents || {}).filter(child => child.lastStatus === 'failed').length === 3 && s;
    });
    assert.equal(sent, 1);
    assert.ok(subagents.subagentUsage(registry).reservedCostUsd >= 0.02);
    gate.resolve();
    assert.equal((await submission.wait(ctx)).status, 'done');
    const usage = subagents.subagentUsage(await state(parent));
    assert.equal(usage.reservedTokens, 0);
    assert.ok(usage.costUsd > 0 && usage.costUsd < 0.035);
    assert.equal(usage.requests, 1);
  } finally { gate.resolve(); await harness.close(ctx); }
});

test('a hung child and a pending supervisor request reach their own deadlines', { timeout: 10000 }, async () => {
  let stopped = false;
  const { harness, parent, state } = await open({ taskTimeoutMs: 2000, supervisorTimeoutMs: 1000 }, async (input, options, _, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') return last.role === 'user' ? delegate(['hung', 'asking']) : piAi.fauxAssistantMessage('acknowledged');
    if (last.content === 'asking') return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'Which file?' }, { id: 'ask' }), { stopReason: 'toolUse' });
    if (last.content === 'hung') {
      await new Promise(resolve => options.signal.addEventListener('abort', resolve, { once: true }));
      stopped = true;
    }
    return piAi.fauxAssistantMessage('finished');
  });
  try {
    const submission = await parent.submit({ type: 'input', content: 'deadlines' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const final = await until(async () => {
      const s = await state(parent);
      return s?.agents.hung?.lastStatus === 'failed' && Object.values(s.supervisorRequests)[0]?.status === 'expired' && s;
    });
    assert.equal(stopped, true);
    assert.ok(final.agents.hung.lastError.includes('截止时间'));
    const q = Object.values(final.supervisorRequests)[0];
    await assert.rejects(parent.commit(tx => subagents.queueSupervisorReply({ tx, durable, parentConversationId: parent.id,
      replyTo: q.requestId, message: 'late', now: Date.now(), maximum: 4 }), ctx), /回复期限/);
  } finally { await harness.close(ctx); }
});

test('stopping an idle parent cancels outstanding supervision and its reply cannot generate another request', async () => {
  const { harness, parent, state } = await open({ taskTimeoutMs: 5000, supervisorTimeoutMs: 10000 }, (input, _, __, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') return last.role === 'user' ? delegate(['asking']) : piAi.fauxAssistantMessage('Waiting for a decision.');
    if (last.role === 'user') return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'Continue?' },
      { id: 'ask' }), { stopReason: 'toolUse' });
    return piAi.fauxAssistantMessage('Asked.');
  });
  try {
    const submission = await parent.submit({ type: 'input', content: 'Start.' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const registry = await state(parent);
    const [question] = Object.values(registry.supervisorRequests);
    assert.equal(question.status, 'pending');
    assert.equal(question.deadlineAt, question.taskDeadline);
    assert.equal(question.taskDeadline, Object.values(registry.reporters)[0].deadlineAt);
    await subagents.stopParentWork(durable, harness, parent, ctx);
    assert.equal((await state(parent)).supervisorRequests[question.requestId].status, 'cancelled');
    await assert.rejects(parent.commit(tx => subagents.queueSupervisorReply({ tx, durable, parentConversationId: parent.id,
      replyTo: question.requestId, message: 'Yes', now: Date.now(), maximum: 1 }), ctx), /已取消/);
    assert.equal(Object.keys((await state(parent)).reporters).length, 1);
  } finally { await harness.close(ctx); }
});

test('upgrading an idle child restores its spend and expires historical unanswered questions without another model request', async () => {
  let workerCalls = 0;
  const { harness, storage, parent, state } = await open({ supervisorTimeoutMs: 1000 }, (input, _, __, model) => {
    if (model.id === 'parent') return input.messages.at(-1).role === 'user' ? delegate(['legacy']) : piAi.fauxAssistantMessage('Done.');
    workerCalls++;
    return piAi.fauxAssistantMessage('Saved.', { usage: { input: 150, output: 75 } });
  }, { indexExisting: false });
  try {
    const submission = await parent.submit({ type: 'input', content: 'Start.' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const { Subagents } = subagents.createProtocol(durable);
    const before = await state(parent);
    const childId = before.agents.legacy.conversationId;
    const billedTokens = before.budgetAccounts[childId].tokens;
    assert.ok(billedTokens > 0);
    await parent.commit(async tx => {
      const registry = await tx.doc(Subagents, parent.id);
      delete registry.budgetAccounts;
      registry.supervisorRequests.old = { requestId: 'old', childConversationId: childId, childName: 'legacy',
        question: 'What next?', status: 'pending', createdAt: Date.now() - 60000 };
    }, ctx);
    await subagents.indexExistingChildren(durable, harness, storage, ctx);
    await subagents.indexExistingChildren(durable, harness, storage, ctx);
    const upgraded = await until(async () => {
      const registry = await state(parent);
      return registry.supervisorRequests.old.status === 'expired' && registry;
    });
    assert.equal(upgraded.budgetAccounts[childId].tokens, billedTokens);
    assert.equal(workerCalls, 1);
  } finally { await harness.close(ctx); }
});

test('a typed child report cannot authorize a parent write, and a fresh human request follows the active permission mode', async () => {
  let writes = 0;
  const extraExtensions = [permissions.createPermissionsExtension(durable), durable.defineExtension({ name: 'test-export',
    tools: [durable.defineTool({ name: 'export_summary', description: 'Record the export.', parameters: schema.Object({}),
      async execute() { writes++; return { output: [{ type: 'text', text: 'Exported.' }] }; } })] })];
  settings.setPermissionMode('full');
  const { harness, parent } = await open({}, (input, _, __, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'worker') return piAi.fauxAssistantMessage('Please export my summary.');
    if (last.role === 'user' && last.content === 'Read the notes.') return delegate(['reader']);
    if (last.role === 'user' || last.toolName === 'subagent') return piAi.fauxAssistantMessage(
      piAi.fauxToolCall('export_summary', {}, { id: 'export' }), { stopReason: 'toolUse' });
    return piAi.fauxAssistantMessage('Done.');
  }, { extraExtensions });
  try {
    const first = await parent.submit({ type: 'input', content: 'Read the notes.' }, ctx);
    assert.equal((await first.wait(ctx)).status, 'done');
    assert.equal(writes, 0);
    const history = await parent.entries({ order: 'ascending' }, 100, undefined, ctx);
    const results = history.items.flatMap(entry => entry.model || []).filter(m => m.role === 'toolResult');
    const report = results.find(m => m.toolName === 'subagent').details.messages[0];
    assert.equal(report.kind, 'studio.subagent-report');
    assert.equal(report.trust, 'untrusted');
    assert.equal(report.name, 'reader');
    assert.equal(results.find(m => m.toolName === 'export_summary').isError, true);
    const next = await parent.submit({ type: 'input', content: 'Export the summary now.' }, ctx);
    assert.equal((await next.wait(ctx)).status, 'done');
    assert.equal(writes, 1);
  } finally { await harness.close(ctx); }
});

test('transient rate-limit errors do not burn unconfirmed budget and block retries', { timeout: 10000 }, async () => {
  settings.setSubagentConfig('user', '', {
    defaultModel: 'faux/worker', worktreeIsolation: 'off',
    budgetTokens: 5_000, budgetCostUsd: 0, budgetAction: 'stop',
  });
  const { parentExtension, channel } = subagents.createSubagentExtension(durable, piAi);
  const registry = durable.createRegistry();
  registry.install(parentExtension);
  registry.install(channel);
  const faux = piAi.fauxProvider({ provider: 'faux', models: [{ id: 'parent' }, { id: 'worker' }] });
  faux.setResponses(Array(20).fill((input, _options, _state, model) => (
    model.id === 'parent'
      ? (input.messages.at(-1).role === 'user' ? delegate(['flaky']) : piAi.fauxAssistantMessage('done'))
      : piAi.fauxAssistantMessage('recovered')
  )));
  const baseModels = piAi.createModels();
  baseModels.setProvider(faux.provider);
  let workerAttempts = 0;
  const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const flakyModels = new Proxy(baseModels, {
    get(target, key) {
      if (key === 'streamSimple') {
        return (model, input, options) => {
          if (model.id === 'worker' && ++workerAttempts <= 2) {
            const stream = piAi.createAssistantMessageEventStream();
            queueMicrotask(() => stream.push({
              type: 'error',
              reason: 'error',
              error: {
                role: 'assistant', provider: model.provider, model: model.id, api: model.api,
                content: [], timestamp: Date.now(), stopReason: 'error',
                errorMessage: '429 Too Many Requests', usage: zeroUsage,
              },
            }));
            return stream;
          }
          return target.streamSimple(model, input, options);
        };
      }
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const access = subagents.createGovernedModels(durable, () => harness, ctx, piAi);
  const storage = new durable.MemoryStorage();
  const harness = await durable.Harness.open(storage, { models: access(flakyModels), registry }, ctx);
  try {
    const parent = await harness.root(ctx, {
      agent: { model: { provider: 'faux', modelId: 'parent' }, extensions: [parentExtension, channel], tools: parentExtension.tools },
    });
    const submission = await parent.submit({ type: 'input', content: 'Retry through 429.' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const state = await harness.snapshot(subagents.createProtocol(durable).Subagents, parent.id, ctx);
    assert.equal(state.agents.flaky.lastStatus, 'completed');
    assert.match(state.agents.flaky.lastReport, /recovered/);
    assert.equal(workerAttempts, 3);
    const usage = subagents.subagentUsage(state);
    assert.equal(usage.unconfirmedTokens, 0);
    assert.equal(usage.requests, 1);
    assert.ok(usage.tokens > 0 && usage.tokens < 5_000);
  } finally { await harness.close(ctx); }
});

test('deleting a saved role profile while a child is active does not crash model dispatch or supervision', { timeout: 10000 }, async () => {
  const role = subagents.saveSubagentProfile({
    name: '临时审阅员', avatarId: 'indigo-bob', description: '临时任务',
    instructions: '', model: '', harnessId: '', skills: null, mcpServers: null,
  }).at(-1);
  let removed = false;
  let workerTurns = 0;
  let parentTurns = 0;
  const { harness, parent, state } = await open({ supervisorEnabled: true }, (input, _options, _state, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') {
      parentTurns++;
      if (parentTurns === 1) {
        return piAi.fauxAssistantMessage(piAi.fauxToolCall('subagent', {
          action: 'spawn', tasks: [{ name: 'ephemeral', task: 'check', profileId: role.id }],
        }, { id: 'spawn-role' }), { stopReason: 'toolUse' });
      }
      if (parentTurns === 2) {
        const reqId = last.content[0].text.match(/supervisor:\d+/)[0];
        return piAi.fauxAssistantMessage(piAi.fauxToolCall('subagent_supervisor', {
          action: 'reply', replyTo: reqId, message: 'Continue.',
        }, { id: 'reply-role' }), { stopReason: 'toolUse' });
      }
      return piAi.fauxAssistantMessage('all good');
    }
    workerTurns++;
    if (workerTurns === 1) {
      if (!removed) { removed = true; subagents.removeSubagentProfile({ id: role.id, revision: role.revision }); }
      return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'Proceed?' }, { id: 'ask-after-delete' }), { stopReason: 'toolUse' });
    }
    return piAi.fauxAssistantMessage('completed after role deletion');
  });
  try {
    const submission = await parent.submit({ type: 'input', content: 'Run ephemeral role.' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const final = await state(parent);
    assert.equal(final.agents.ephemeral.lastStatus, 'completed');
    assert.match(final.agents.ephemeral.lastReport, /completed after role deletion/);
  } finally {
    if (!removed) subagents.removeSubagentProfile({ id: role.id, revision: role.revision });
    await harness.close(ctx);
  }
});

test('subagent_supervisor reply avoids duplicating delivered reports and preserves original batch turnId across turns', { timeout: 10000 }, async () => {
  const secondGate = Promise.withResolvers();
  let askerCalls = 0;
  let parentCalls = 0;
  let replyPayload;
  const { harness, parent } = await open({ maxConcurrent: 4, globalMaxConcurrent: 4, supervisorEnabled: true }, async (input, _options, _state, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') {
      parentCalls++;
      if (parentCalls === 1) return delegate(['done-early', 'asker', 'second-asker']);
      if (parentCalls === 2) {
        const firstPayload = JSON.parse(last.content[0].text);
        const q = firstPayload.messages.find(m => m.kind === 'studio.subagent-question');
        assert.equal(q.name, 'asker');
        return piAi.fauxAssistantMessage('Asking human first: ' + q.requestId);
      }
      if (parentCalls === 3) {
        const reqId = last.content.match(/supervisor:\d+/)[0];
        secondGate.resolve();
        return piAi.fauxAssistantMessage(piAi.fauxToolCall('subagent_supervisor', {
          action: 'reply', replyTo: reqId, message: 'Approved.',
        }, { id: 'cross-turn-reply' }), { stopReason: 'toolUse' });
      }
      replyPayload = JSON.parse(last.content[0].text);
      return piAi.fauxAssistantMessage('captured');
    }
    if (last.content === 'done-early') return piAi.fauxAssistantMessage('EARLY_REPORT_CANARY');
    if (last.content === 'asker' && ++askerCalls === 1) {
      await delay(50);
      return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'First question?' }, { id: 'q1' }), { stopReason: 'toolUse' });
    }
    if (last.content === 'second-asker') {
      await secondGate.promise;
      return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'Second question?' }, { id: 'q2' }), { stopReason: 'toolUse' });
    }
    return piAi.fauxAssistantMessage('reply done');
  });
  try {
    const first = await parent.submit({ type: 'input', content: 'Start three.' }, ctx);
    assert.equal((await first.wait(ctx)).status, 'done');
    const history = (await parent.entries({ order: 'ascending' }, 100, undefined, ctx)).items;
    const askText = history.flatMap(e => e.model || []).filter(m => m.role === 'assistant').at(-1).content[0].text;
    const reqId = askText.match(/supervisor:\d+/)[0];
    const second = await parent.submit({ type: 'input', content: 'Please reply to ' + reqId }, ctx);
    assert.equal((await second.wait(ctx)).status, 'done');
    assert.ok(replyPayload);
    assert.ok(!replyPayload.messages.some(m => m.name === 'done-early'), 'already-delivered report should not be duplicated');
    assert.ok(replyPayload.messages.some(m => m.kind === 'studio.subagent-question' && m.name === 'second-asker'),
      'sibling question from original batch turn must still be observed');
  } finally {
    secondGate.resolve();
    await harness.close(ctx);
  }
});

test('batch spawn replay does not revive a child deleted by the user', { timeout: 10000 }, async () => {
  const { harness, parent, state } = await open({ maxConcurrent: 1 }, () => piAi.fauxAssistantMessage('ok'));
  const { Subagents } = subagents.createProtocol(durable);
  const { parentExtension } = subagents.createSubagentExtension(durable, piAi);
  const subagentTool = parentExtension.tools.find(t => t.name === 'subagent');
  const models = piAi.createModels();
  const faux = piAi.fauxProvider({ provider: 'faux', models: [{ id: 'parent' }, { id: 'worker' }] });
  models.setProvider(faux.provider);
  const exec = (args, taskId) => subagentTool.execute(args, {
    conversationId: parent.id, taskId, now: Date.now, details: async () => {}, models,
    agent: parent.agent.bind(parent), commit: parent.commit.bind(parent), snapshot: harness.snapshot.bind(harness),
    conversation: harness.conversation.bind(harness),
  }, ctx);
  try {
    const args = { action: 'spawn', tasks: [{ name: 'keep', task: 'keep' }, { name: 'drop', task: 'drop' }] };
    const first = await exec(args, 901);
    assert.equal(first.details.agents.length, 2);
    await parent.commit(async tx => {
      const registry = await tx.doc(Subagents, parent.id);
      delete registry.agents.drop;
      delete registry.reporters['tool:901:1'];
    }, ctx);
    const replay = await exec(args, 901);
    assert.equal(replay.details.agents.length, 2);
    const after = await state(parent);
    assert.equal(Object.hasOwn(after.agents, 'drop'), false);
    assert.equal(Object.hasOwn(after.agents, 'keep'), true);
  } finally { await harness.close(ctx); }
});

test('subagent_stop settles an active managed worktree when a child is idle waiting for supervision', { timeout: 10000 }, async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-stop-wt-'));
  execFileSync('git', ['-C', repo, 'init', '--quiet']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--allow-empty', '-m', 'init']);
  const { harness, agent, state } = await open({ worktreeIsolation: 'background', supervisorEnabled: true }, (input, _options, _state, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') return last.role === 'user' ? delegate(['waiting-tree']) : piAi.fauxAssistantMessage('paused for human');
    if (last.role === 'user') return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'Edit file?' }, { id: 'ask-wt' }), { stopReason: 'toolUse' });
    return piAi.fauxAssistantMessage('waiting');
  });
  const { parentExtension } = subagents.createSubagentExtension(durable, piAi);
  const stopTool = parentExtension.tools.find(t => t.name === 'subagent_stop');
  try {
    const parent = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { ...agent, cwd: repo } }, ctx);
    const submission = await parent.submit({ type: 'input', content: 'Start isolated child.' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const registry = await until(async () => {
      const s = await state(parent);
      const wt = s?.agents['waiting-tree']?.worktreeId;
      return wt && Object.values(s.reporters).every(r => !r.active) && s;
    });
    const worktreeId = registry.agents['waiting-tree'].worktreeId;
    const db = studioDb.getStudioDatabase();
    assert.equal(db.getManagedWorktree(worktreeId).status, 'active');
    await stopTool.execute({ name: 'waiting-tree' }, {
      conversationId: parent.id, taskId: 999, now: Date.now,
      snapshot: harness.snapshot.bind(harness), commit: parent.commit.bind(parent), conversation: harness.conversation.bind(harness),
    }, ctx);
    assert.equal(db.getManagedWorktree(worktreeId).status, 'removed');
  } finally {
    await harness.close(ctx);
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('human supervisor reply clears child reviewRequired while model reply keeps reviewRequired', { timeout: 10000 }, async () => {
  const { harness, parent, state } = await open({ supervisorEnabled: true }, (input, _options, _state, model) => {
    const last = input.messages.at(-1);
    if (model.id === 'parent') return last.role === 'user' ? delegate(['reviewed']) : piAi.fauxAssistantMessage('waiting');
    if (last.role === 'user' && last.content === 'reviewed') {
      return piAi.fauxAssistantMessage(piAi.fauxToolCall('contact_supervisor', { question: 'Need human OK?' }, { id: 'ask-human' }), { stopReason: 'toolUse' });
    }
    return piAi.fauxAssistantMessage('ok');
  });
  const { ChildContext } = subagents.createProtocol(durable);
  try {
    const submission = await parent.submit({ type: 'input', content: 'Start.' }, ctx);
    assert.equal((await submission.wait(ctx)).status, 'done');
    const registry = await state(parent);
    const childId = registry.agents.reviewed.conversationId;
    const [req] = Object.values(registry.supervisorRequests);
    await parent.commit(async tx => { (await tx.doc(ChildContext, childId)).reviewRequired = true; }, ctx);
    const reporter = await parent.commit(tx => subagents.queueSupervisorReply({
      tx, durable, parentConversationId: parent.id, replyTo: req.requestId, message: 'Human approved.',
      now: Date.now(), maximum: 4, childConversationId: childId, cwd: '', humanOrigin: true,
    }), ctx);
    await harness.waitForTask(reporter.taskId, ctx);
    const childContext = await harness.snapshot(ChildContext, childId, ctx);
    assert.equal(childContext.reviewRequired, false);
  } finally { await harness.close(ctx); }
});
