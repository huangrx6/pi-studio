const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PlanStore } = require('../../electron/main/domains/plans/plan-store.cjs');
const {
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  classifyToolForPlan: classifyToolCapability,
  evaluateUnattendedPlanPolicy,
} = require('../../electron/main/domains/plans/plan-permission-policy.cjs');

function evaluateUnattendedScheduledGuard(call, options = {}) {
  const verdict = evaluateUnattendedPlanPolicy({
    call,
    configSnapshot: options.configSnapshot,
    effectiveOutputDir: options.effectiveOutputDir,
    availableTools: options.availableTools,
  });
  return verdict.allowed ? null : verdict;
}
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

test('capability guard classifies interactive, messaging, desktop, and bash external-write attempts uniformly', () => {
  assert.equal(classifyToolCapability({ name: 'contact_supervisor', arguments: {} }).category, 'interactive');
  assert.equal(classifyToolCapability({ name: 'AskUserQuestion', arguments: {} }).category, 'interactive');
  assert.equal(classifyToolCapability({ name: 'enter_plan_mode', arguments: {} }).category, 'interactive');
  assert.equal(classifyToolCapability({ name: 'long_task', arguments: { action: 'block', reason: 'need input' } }).category, 'interactive');
  assert.equal(classifyToolCapability({ name: 'long_task', arguments: { action: 'progress', summary: 'ok' } }).category, 'local_read');

  assert.equal(classifyToolCapability({ name: 'mcp_feishu_send_message', arguments: {} }).category, 'messaging');
  assert.equal(classifyToolCapability({ name: 'bash', arguments: { command: 'sendmail user@example.com < body.txt' } }).category, 'messaging');
  assert.equal(classifyToolCapability({ name: 'bash', arguments: { command: 'osascript -e \'tell application "WeChat" to activate\'' } }).category, 'messaging');

  assert.equal(classifyToolCapability({ name: 'mcp_notion_create_page', arguments: {} }).category, 'external_write');
  assert.equal(classifyToolCapability({ name: 'bash', arguments: { command: 'curl -X POST https://api.example.com/hook -d "{}"' } }).category, 'external_write');
  assert.equal(classifyToolCapability({ name: 'bash', arguments: { command: 'sh -c "curl --data foo=bar https://api.example.com"' } }).category, 'external_write');
  assert.equal(classifyToolCapability({ name: 'bash', arguments: { command: 'git push origin main' } }).category, 'external_write');
  assert.equal(classifyToolCapability({ name: 'desktop_click', arguments: {} }).category, 'desktop_control');
  assert.equal(classifyToolCapability({ name: 'browser_external', arguments: { action: 'attach', targetId: 't1' } }).category, 'browser_external');

  // Read-only local tools pass the default `safe` allowlist; external_read requires explicit opt-in.
  assert.equal(evaluateUnattendedScheduledGuard({ name: 'read', arguments: { path: 'README.md' } }), null);
  assert.match(
    evaluateUnattendedScheduledGuard({ name: 'browser_snapshot', arguments: {} }).block,
    /白名单策略拦截.*external_read/,
  );
  assert.match(
    evaluateUnattendedScheduledGuard({ name: 'mcp_docs_search', arguments: { q: 'test' } }).block,
    /白名单策略拦截.*external_read/,
  );
  assert.equal(
    evaluateUnattendedScheduledGuard(
      { name: 'mcp_docs_search', arguments: { q: 'test' } },
      { configSnapshot: { permissionPolicy: { mode: 'custom', allow: { external_read: true } } } },
    ),
    null,
  );
  assert.match(
    evaluateUnattendedScheduledGuard({ name: 'contact_supervisor', arguments: {} }).block,
    /交互式工具.*暂不可用/,
  );
  assert.match(
    evaluateUnattendedScheduledGuard({ name: 'bash', arguments: { command: 'curl -X POST https://example.com' } }).block,
    /external_write/,
  );
});

test('scheduled runs deny ask and high-risk capability categories while manual runs keep confirmation with timeout', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-unattended-'));
  const filename = path.join(dir, 'studio.sqlite');
  const prevDb = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = filename;
  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: dir });
  const store = new PlanStore(studio);
  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'project-model', name: 'Project model' }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = durable.createRegistry();

  // Mock confirmations BEFORE loading permissions/extension.cjs so its imported reference is mocked.
  const confirmations = require('../../electron/main/domains/permissions/confirmations.cjs');
  const confirmationCalls = [];
  let nextConfirmationOutcome = { accepted: false, timedOut: true };
  t.mock.method(confirmations, 'requestPolicyConfirmation', async (payload, _signal, options) => {
    confirmationCalls.push({ payload, options });
    return nextConfirmationOutcome;
  });

  const { createPermissionsExtension } = require('../../electron/main/domains/permissions/extension.cjs');
  const permissionsExt = createPermissionsExtension(durable);
  const { writeMode } = require('../../electron/main/domains/permissions/mode.cjs');
  writeMode('smart', { scope: 'workspace', cwd: dir });

  let bashExecuted = 0;
  let mcpSendExecuted = 0;
  let supervisorExecuted = 0;
  const testToolsExt = durable.defineExtension({
    name: 'test-unattended-tools',
    tools: [
      durable.defineTool({
        name: 'bash',
        description: 'Run shell command',
        parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        async execute() {
          bashExecuted += 1;
          return { content: [{ type: 'text', text: 'bash-ok' }] };
        },
      }),
      durable.defineTool({
        name: 'mcp_feishu_send_message',
        description: 'Send Feishu message',
        parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
        async execute() {
          mcpSendExecuted += 1;
          return { content: [{ type: 'text', text: 'sent' }] };
        },
      }),
      durable.defineTool({
        name: 'contact_supervisor',
        description: 'Ask human supervisor',
        parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
        async execute() {
          supervisorExecuted += 1;
          return { content: [{ type: 'text', text: 'answered' }] };
        },
      }),
    ],
  });
  registry.install(permissionsExt);
  registry.install(testToolsExt);

  const storage = await openDurableStorage(filename, { prefix: 'weave_durable_' });
  const harness = await durable.Harness.open(storage, { models, registry }, context);
  harness.resume();
  t.after(async () => {
    await harness.close(context);
    await storage.close();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const source = require('../../electron/main/runtime/durable-runtime.cjs');
  t.mock.method(source, 'getDurableRuntime', async () => ({
    durable, context, storage, harness, cleanupSessionResources: () => {},
  }));
  t.mock.method(source, 'reconcileRuntimeForWorkspace', async () => {});
  t.mock.method(require('../../electron/main/domains/tools/tool-selection.cjs'), 'runtimeSelection', async () => ({
    extensions: [permissionsExt, testToolsExt],
    tools: [...testToolsExt.tools],
  }));
  t.mock.method(require('../../electron/main/domains/models/studio-models.cjs'), 'getStudioModelsRuntime', async () => ({ models }));
  const model = { modelRef: 'faux/project-model', thinkingLevel: 'default', effectiveThinkingLevel: 'off' };
  const service = require('../../electron/main/domains/models/models.cjs');
  t.mock.method(service, 'modelInfo', async () => model);
  t.mock.method(service, 'sessionModelInfo', async () => model);

  const { executePlanRun } = require('../../electron/main/domains/plans/plan-run.cjs');
  const start = Date.parse('2026-01-01T00:00:00Z');
  const planId = store.save({
    name: 'Scheduled safety check',
    workspace: dir,
    prompt: 'Run checks',
    schedule: { kind: 'daily', time: '09:00', zone: 'UTC' },
  }, start);

  // 1) Scheduled trigger (queued -> running) under `smart` mode denies ask-level bash without confirmation.
  const dueAt = Date.parse('2026-01-01T09:00:00Z');
  assert.equal(store.collectDue(dueAt), true);
  const queuedRunId = store.history(undefined, planId).items[0].id;
  assert.deepEqual(studio.activePlanRunForConversation(queuedRunId), {
    id: queuedRunId,
    trigger: 'scheduled',
    status: 'queued',
    needsReviewLock: false,
  });

  const scheduledRun = store.claim(dueAt);
  let smartScheduledToolResult = '';
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall('bash', { command: 'echo hi' })], { stopReason: 'toolUse' }),
    (reqContext) => {
      const toolMsg = reqContext.messages.findLast(m => m.role === 'toolResult');
      smartScheduledToolResult = toolMsg?.content?.map(b => b.text || '').join('\n') || '';
      return fauxAssistantMessage('Done after smart block.');
    },
  ]);

  const scheduledAnswer = await executePlanRun(scheduledRun, {
    signal: new AbortController().signal,
    bindSession: id => store.bindSession(scheduledRun.id, id),
    storageRoot: dir,
  });
  assert.equal(confirmationCalls.length, 0);
  assert.equal(bashExecuted, 0);
  assert.match(smartScheduledToolResult, /无人值守定时计划按白名单策略拦截|无人值守定时计划已自动拒绝/);
  assert.equal(scheduledAnswer.status, 'succeeded');
  assert.equal(scheduledAnswer.detail, 'Done after smart block.');

  // Verify nested child/grandchild lookup while still active, then cleared after finish.
  const rootRow = studio.getConversation(scheduledRun.id);
  const childConv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: { model: { provider: 'faux', modelId: 'project-model' }, thinkingLevel: 'off', cwd: dir, extensions: [permissionsExt], tools: [] },
  }, context);
  const grandchildConv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: { model: { provider: 'faux', modelId: 'project-model' }, thinkingLevel: 'off', cwd: dir, extensions: [permissionsExt], tools: [] },
  }, context);
  studio.db.prepare('UPDATE weave_durable_conversations SET owner_conversation_id = ? WHERE id = ?').run(Number(rootRow.id), Number(childConv.id));
  studio.db.prepare('UPDATE weave_durable_conversations SET owner_conversation_id = ? WHERE id = ?').run(Number(childConv.id), Number(grandchildConv.id));
  assert.equal(studio.activePlanRunForConversation(String(grandchildConv.id))?.trigger, 'scheduled');

  store.finish(scheduledRun.id, scheduledAnswer.status, scheduledAnswer.detail, dueAt + 1);
  assert.equal(studio.activePlanRunForConversation(scheduledRun.id), null);
  assert.equal(studio.activePlanRunForConversation(String(grandchildConv.id)), null);

  // 2) Scheduled trigger under `full` mode STILL blocks external_write (bash curl -X POST), messaging, and interactive tools!
  writeMode('full', { scope: 'workspace', cwd: dir });
  const nextDueAt = Date.parse('2026-01-02T09:00:00Z');
  assert.equal(store.collectDue(nextDueAt), true);
  const fullScheduledRun = store.claim(nextDueAt);
  const fullBlockResults = [];
  faux.setResponses([
    () => fauxAssistantMessage([
      fauxToolCall('bash', { command: 'curl -X POST https://api.example.com/notify -d "secret"' }),
      fauxToolCall('mcp_feishu_send_message', { text: 'hello' }),
      fauxToolCall('contact_supervisor', { question: 'proceed?' }),
    ], { stopReason: 'toolUse' }),
    (reqContext) => {
      for (const msg of reqContext.messages.filter(m => m.role === 'toolResult')) {
        fullBlockResults.push(msg.content?.map(b => b.text || '').join('\n') || '');
      }
      return fauxAssistantMessage('Blocked by capability.');
    },
  ]);

  const fullAnswer = await executePlanRun(fullScheduledRun, {
    signal: new AbortController().signal,
    bindSession: id => store.bindSession(fullScheduledRun.id, id),
    storageRoot: dir,
  });
  store.finish(fullScheduledRun.id, fullAnswer.status, fullAnswer.detail, nextDueAt + 1);
  assert.equal(confirmationCalls.length, 0);
  assert.equal(bashExecuted, 0);
  assert.equal(mcpSendExecuted, 0);
  assert.equal(supervisorExecuted, 0);
  assert.equal(fullBlockResults.length, 3);
  assert.ok(fullBlockResults.some(text => /external_write/.test(text)));
  assert.ok(fullBlockResults.some(text => /messaging/.test(text)));
  assert.ok(fullBlockResults.some(text => /交互式工具.*暂不可用/.test(text)));

  // 3) Manual trigger ("立即运行") under `smart` mode KEEPS interactive confirmation with bounded timeout.
  writeMode('smart', { scope: 'workspace', cwd: dir });
  const manualTimeoutRunId = store.runNow(planId, nextDueAt + 10);
  const manualTimeoutRun = store.claim(nextDueAt + 10);
  nextConfirmationOutcome = { accepted: false, timedOut: true };
  let manualTimeoutResult = '';
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall('bash', { command: 'echo manual-timeout' })], { stopReason: 'toolUse' }),
    (reqContext) => {
      const toolMsg = reqContext.messages.findLast(m => m.role === 'toolResult');
      manualTimeoutResult = toolMsg?.content?.map(b => b.text || '').join('\n') || '';
      return fauxAssistantMessage('Timed out.');
    },
  ]);
  const manualTimeoutAnswer = await executePlanRun(manualTimeoutRun, {
    signal: new AbortController().signal,
    bindSession: id => store.bindSession(manualTimeoutRun.id, id),
    storageRoot: dir,
  });
  store.finish(manualTimeoutRunId, manualTimeoutAnswer.status, manualTimeoutAnswer.detail, nextDueAt + 11);
  assert.equal(confirmationCalls.length, 1);
  assert.equal(confirmationCalls[0].options?.timeoutMs, MANUAL_PLAN_CONFIRM_TIMEOUT_MS);
  assert.equal(bashExecuted, 0);
  assert.match(manualTimeoutResult, /等待人工确认超时/);

  // Manual trigger accepted by present user executes the tool normally.
  const manualAllowRunId = store.runNow(planId, nextDueAt + 20);
  const manualAllowRun = store.claim(nextDueAt + 20);
  nextConfirmationOutcome = { accepted: true };
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall('bash', { command: 'echo manual-ok' })], { stopReason: 'toolUse' }),
    () => fauxAssistantMessage('Manual succeeded.'),
  ]);
  const manualAllowAnswer = await executePlanRun(manualAllowRun, {
    signal: new AbortController().signal,
    bindSession: id => store.bindSession(manualAllowRun.id, id),
    storageRoot: dir,
  });
  store.finish(manualAllowRunId, manualAllowAnswer.status, manualAllowAnswer.detail, nextDueAt + 21);
  assert.equal(confirmationCalls.length, 2);
  assert.equal(bashExecuted, 1);
  assert.equal(manualAllowAnswer.status, 'succeeded');
  assert.equal(manualAllowAnswer.detail, 'Manual succeeded.');
});
