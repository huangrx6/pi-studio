const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const {
  SCHEMA_VERSION,
  closeStudioDatabase,
  createStudioDatabase,
  getStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const { PlanStore } = require('../../electron/main/domains/plans/plan-store.cjs');
const {
  beginPlanActionAudit,
  checkPlanActionLock,
  completePlanActionAudit,
  isPlanRunLockedForReview,
  listPlanRunActions,
  reconcileInterruptedPlanRuns,
  verifyUnknownPlanActions,
} = require('../../electron/main/domains/plans/plan-action-audit.cjs');
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');

const WORKER_SCRIPT = path.join(__dirname, 'helpers', 'plan-sigkill-worker.cjs');
const DAILY = { kind: 'daily', time: '09:00', zone: 'UTC' };

function runSigkillScenario({ breakpoint, skipReconcile = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `studio-plan-sigkill-${breakpoint}-`));
  const dbPath = path.join(dir, 'studio.sqlite');
  const sideEffectLog = path.join(dir, 'side-effects.log');
  const statePath = path.join(dir, 'state.json');
  const resultPath = path.join(dir, 'result.json');

  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });

  return (async () => {
    try {
      // Phase 1: spawn worker, wait for exact breakpoint IPC signal, then deliver real SIGKILL.
      const crashSignal = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [WORKER_SCRIPT], {
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          env: {
            ...process.env,
            WORKER_CONFIG: JSON.stringify({
              mode: 'crash',
              breakpoint,
              dbPath,
              workdir: dir,
              sideEffectLog,
              statePath,
              resultPath,
            }),
          },
        });
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`Crash worker timed out waiting for breakpoint ${breakpoint}. stderr=${stderr}`));
        }, 15_000);
        child.on('message', (msg) => {
          if (msg?.ready === breakpoint) {
            process.kill(child.pid, 'SIGKILL');
          }
        });
        child.on('exit', (code, signal) => {
          clearTimeout(timer);
          if (signal === 'SIGKILL') resolve({ code, signal });
          else reject(new Error(`Crash worker exited unexpectedly: code=${code} signal=${signal} stderr=${stderr}`));
        });
      });
      assert.equal(crashSignal.signal, 'SIGKILL');

      // Phase 2: spawn brand-new Node process on the exact same SQLite WAL database.
      await new Promise((resolve, reject) => {
        const recover = spawn(process.execPath, [WORKER_SCRIPT], {
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            ...process.env,
            WORKER_CONFIG: JSON.stringify({
              mode: 'recover',
              breakpoint,
              dbPath,
              workdir: dir,
              sideEffectLog,
              statePath,
              resultPath,
              skipReconcile,
            }),
          },
        });
        let stderr = '';
        recover.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
        const timer = setTimeout(() => {
          recover.kill('SIGKILL');
          reject(new Error(`Recovery worker timed out for breakpoint ${breakpoint}. stderr=${stderr}`));
        }, 15_000);
        recover.on('exit', (code, signal) => {
          clearTimeout(timer);
          if (code === 0) resolve();
          else reject(new Error(`Recovery worker failed: code=${code} signal=${signal} stderr=${stderr}`));
        });
      });

      return JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    } finally {
      cleanup();
    }
  })();
}

test('v35 to v36 migration rebuilds plan_runs safely, preserves plan_run_actions and FKs, and prevents locked runs from finishing as succeeded', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-v36-mig-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const ws = path.join(dir, 'proj');
  fs.mkdirSync(ws, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Seed a base DB, then downgrade plans/plan_runs/plan_run_actions to exact v35 DDL.
  const init = createStudioDatabase(dbPath);
  init.upsertWorkspace({ cwd: ws, name: 'Proj' });
  init.close();

  const seed = new DatabaseSync(dbPath);
  seed.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE IF EXISTS weave_plan_run_actions;
    DROP TABLE IF EXISTS weave_plan_runs;
    CREATE TABLE weave_plan_runs (
      id TEXT PRIMARY KEY,
      plan_id TEXT REFERENCES weave_plans(id) ON DELETE SET NULL,
      project_cwd TEXT,
      workspace TEXT NOT NULL DEFAULT '',
      workdir TEXT NOT NULL DEFAULT '',
      output_dir TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      trigger TEXT NOT NULL CHECK(trigger IN ('scheduled', 'manual')),
      due_at INTEGER NOT NULL,
      queued_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
      stop_reason TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      report_summary TEXT NOT NULL DEFAULT '',
      config_snapshot TEXT NOT NULL DEFAULT '',
      artifacts TEXT NOT NULL DEFAULT '[]',
      model_ref TEXT NOT NULL DEFAULT '',
      run_dir TEXT NOT NULL DEFAULT '',
      legacy INTEGER NOT NULL DEFAULT 0,
      session_id TEXT
    );
    CREATE TABLE weave_plan_run_actions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES weave_plan_runs(id) ON DELETE CASCADE,
      tool_call_id TEXT NOT NULL DEFAULT '',
      tool_name TEXT NOT NULL,
      category TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('pending', 'succeeded', 'failed', 'blocked', 'unknown')),
      created_at INTEGER NOT NULL,
      finished_at INTEGER,
      detail TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO weave_plans(id, project_cwd, workspace, workdir, name, prompt, schedule, status, next_at)
    VALUES ('plan-1', '${ws.replace(/'/g, "''")}', '${ws.replace(/'/g, "''")}', '${ws.replace(/'/g, "''")}', 'Daily', 'Check', '${JSON.stringify(DAILY)}', 'active', 1767258000000);
    INSERT INTO weave_plan_runs(id, plan_id, project_cwd, workspace, workdir, name, prompt, trigger, due_at, queued_at, started_at, status)
    VALUES ('run-v35-1', 'plan-1', '${ws.replace(/'/g, "''")}', '${ws.replace(/'/g, "''")}', '${ws.replace(/'/g, "''")}', 'Daily', 'Check', 'scheduled', 1767258000000, 1767258000000, 1767258001000, 'running');
    INSERT INTO weave_plan_run_actions(id, run_id, tool_call_id, tool_name, category, summary, status, created_at)
    VALUES ('act-v35-1', 'run-v35-1', 'call-1', 'mcp_crm_update', 'external_write', 'update CRM', 'pending', 1767258002000);
    PRAGMA user_version = 35;
    PRAGMA foreign_keys = ON;
  `);
  seed.close();

  const studio = createStudioDatabase(dbPath);
  t.after(() => studio.close());

  assert.equal(Number(studio.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.deepEqual(studio.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.ok(studio.migrationBackupPath && fs.existsSync(studio.migrationBackupPath));

  // Existing plan_run_actions row survived the plan_runs rebuild intact.
  const actionsBefore = listPlanRunActions(studio, 'run-v35-1');
  assert.equal(actionsBefore.length, 1);
  assert.equal(actionsBefore[0].status, 'pending');
  assert.equal(actionsBefore[0].conversationId, '');
  assert.equal(actionsBefore[0].settlementInterrupted, false);

  // Startup reconciliation flips pending -> unknown and locks the run.
  const reconciled = reconcileInterruptedPlanRuns(studio, { now: 1767258010000 });
  assert.deepEqual(reconciled.reconciledRunIds, ['run-v35-1']);
  assert.deepEqual(reconciled.convertedActionIds, ['act-v35-1']);
  assert.equal(isPlanRunLockedForReview(studio, 'run-v35-1'), true);

  // PlanStore.finish refuses 'succeeded' when needs_review_lock = 1, forcing 'needs_review'.
  const store = new PlanStore(studio, { storageRoot: dir });
  store.finish('run-v35-1', 'succeeded', 'Model thought it succeeded', 1767258020000);
  const historyItem = store.history().items.find((item) => item.id === 'run-v35-1');
  assert.equal(historyItem.status, 'needs_review');
  assert.equal(historyItem.needsReviewLock, true);
});

test('real SIGKILL at Breakpoint A (after pending commit, before Durable intent) blocks retry, prevents execution, and settles as needs_review', async () => {
  // 1) Normal startup path with reconcileInterruptedPlanRuns before harness.resume()
  const normal = await runSigkillScenario({ breakpoint: 'A', skipReconcile: false });
  assert.equal(normal.quickCheck, 'ok');
  assert.deepEqual(normal.sideEffects, []);
  assert.equal(normal.lockBeforeResume, true);
  assert.equal(normal.actionsBeforeResume.length, 1);
  assert.equal(normal.actionsBeforeResume[0].status, 'unknown');
  assert.equal(normal.lockedAfterResume, true);
  assert.equal(normal.finalRunStatus, 'needs_review');
  assert.equal(normal.finalNeedsReviewLock, true);
  assert.match(normal.initialToolResultText, /待核对锁定|断点 A/);
  assert.match(normal.retryToolResultText, /待核对锁定/);
  const call1 = normal.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-1');
  const retry = normal.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-retry');
  assert.equal(call1?.status, 'unknown');
  assert.equal(retry?.status, 'blocked');

  // 2) Defense-in-depth: even if reconcileInterruptedPlanRuns were bypassed before harness.resume(),
  //    beforeTool catches duplicate tool_call_id on Breakpoint A retry and locks the run.
  const defenseInDepth = await runSigkillScenario({ breakpoint: 'A', skipReconcile: true });
  assert.equal(defenseInDepth.quickCheck, 'ok');
  assert.deepEqual(defenseInDepth.sideEffects, []);
  assert.equal(defenseInDepth.lockedAfterResume, true);
  assert.equal(defenseInDepth.finalRunStatus, 'needs_review');
  assert.match(defenseInDepth.initialToolResultText, /断点 A/);
  assert.match(defenseInDepth.retryToolResultText, /待核对锁定/);
  assert.equal(defenseInDepth.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-1')?.status, 'unknown');
  assert.equal(defenseInDepth.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-retry')?.status, 'blocked');
});

test('real SIGKILL at Breakpoint B (mid-execution after Durable intent) prevents replay, records unknown + settlementInterrupted, blocks model retry, and settles as needs_review', async () => {
  const result = await runSigkillScenario({ breakpoint: 'B' });
  assert.equal(result.quickCheck, 'ok');
  assert.deepEqual(result.sideEffects, ['crash:order-B']);
  assert.equal(result.lockBeforeResume, true);
  assert.equal(result.actionsBeforeResume.find((a) => a.toolCallId === 'call-ext-1')?.status, 'unknown');
  assert.equal(result.lockedAfterResume, true);
  assert.equal(result.finalRunStatus, 'needs_review');
  assert.equal(result.finalNeedsReviewLock, true);
  assert.match(result.initialToolResultText, /interrupted/i);
  assert.match(result.retryToolResultText, /待核对锁定/);

  const call1 = result.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-1');
  const retry = result.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-retry');
  assert.equal(call1?.status, 'unknown');
  assert.equal(call1?.settlementInterrupted, true);
  assert.equal(retry?.status, 'blocked');
});

test('real SIGKILL at Breakpoint C (after afterTool terminal write, before Durable settle) preserves succeeded status, marks settlementInterrupted, locks run, and blocks retry', async () => {
  const result = await runSigkillScenario({ breakpoint: 'C' });
  assert.equal(result.quickCheck, 'ok');
  assert.deepEqual(result.sideEffects, ['crash:order-C']);
  // Before harness.resume(), reconcileInterruptedPlanRuns MUST NOT overwrite terminal succeeded to unknown.
  assert.equal(result.actionsBeforeResume.find((a) => a.toolCallId === 'call-ext-1')?.status, 'succeeded');
  assert.equal(result.lockedAfterResume, true);
  assert.equal(result.finalRunStatus, 'needs_review');
  assert.equal(result.finalNeedsReviewLock, true);
  assert.match(result.initialToolResultText, /interrupted/i);
  assert.match(result.retryToolResultText, /待核对锁定/);

  const call1 = result.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-1');
  const retry = result.actionsAfterResume.find((a) => a.toolCallId === 'call-ext-retry');
  assert.equal(call1?.status, 'succeeded');
  assert.equal(call1?.settlementInterrupted, true);
  assert.equal(retry?.status, 'blocked');
});

test('healthy parallel external tool calls in the same turn execute without false-positive lock blocking', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-parallel-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const prevDb = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = dbPath;
  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: dir, name: 'Parallel' });
  const store = new PlanStore(studio, { storageRoot: dir });

  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } = await import('@earendil-works/pi-ai');

  const { createPermissionsExtension } = require('../../electron/main/domains/permissions/extension.cjs');
  const { writeMode } = require('../../electron/main/domains/permissions/mode.cjs');
  writeMode('full', { scope: 'workspace', cwd: dir });

  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'par-model', name: 'Parallel model' }] });
  const models = createModels();
  models.setProvider(faux.provider);

  const executed = [];
  const permissionsExt = createPermissionsExtension(durable);
  const toolsExt = durable.defineExtension({
    name: 'test-parallel-ext',
    tools: [
      durable.defineTool({
        name: 'mcp_crm_create_note',
        description: 'External write',
        replay: 'unsafe',
        parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
        async execute(args) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          executed.push(args.title);
          return { output: [{ type: 'text', text: `created:${args.title}` }] };
        },
      }),
    ],
  });

  const registry = durable.createRegistry();
  registry.install(permissionsExt);
  registry.install(toolsExt);
  const storage = await openDurableStorage(dbPath, { prefix: 'weave_durable_', busyTimeoutMs: 15_000 });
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

  const now = Date.now();
  const planId = store.save({ name: 'Parallel External', projectCwd: dir, prompt: 'Create two notes', schedule: DAILY }, now);
  const runId = store.runNow(planId, now);
  store.claim(now);
  const conv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: {
      model: { provider: 'faux', modelId: 'par-model' },
      thinkingLevel: 'off',
      cwd: dir,
      extensions: [permissionsExt, toolsExt],
      tools: [...toolsExt.tools],
    },
  }, context);
  studio.insertConversation({ id: String(conv.id), publicId: runId, workspace: dir, kind: 'durable', title: 'Parallel', archived: true });
  store.bindSession(runId, runId);

  faux.setResponses([
    () => fauxAssistantMessage([
      fauxToolCall('mcp_crm_create_note', { title: 'note-1' }, { id: 'call-par-1' }),
      fauxToolCall('mcp_crm_create_note', { title: 'note-2' }, { id: 'call-par-2' }),
    ], { stopReason: 'toolUse' }),
    () => fauxAssistantMessage('Both notes created.'),
  ]);

  const submission = await conv.submit({ type: 'input', content: 'Create two notes', requestId: runId }, context);
  await submission.wait(context);
  await conv.waitForIdle(context);

  assert.deepEqual([...executed].sort(), ['note-1', 'note-2']);
  assert.equal(isPlanRunLockedForReview(studio, runId), false);
  const actions = listPlanRunActions(studio, runId);
  assert.equal(actions.length, 2);
  assert.deepEqual(actions.map((a) => a.status), ['succeeded', 'succeeded']);
  store.finish(runId, 'succeeded', 'Both notes created.', Date.now());
  assert.equal(store.history().items[0].status, 'succeeded');
});

test('three-level nested subagent hierarchy (parent -> child -> grandchild) audits all levels under one run_id and enforces review lock across every level', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-3level-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const prevDb = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = dbPath;
  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: dir, name: 'ThreeLevel' });
  const store = new PlanStore(studio, { storageRoot: dir });

  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } = await import('@earendil-works/pi-ai');

  const { createPermissionsExtension } = require('../../electron/main/domains/permissions/extension.cjs');
  const { createProtocol } = require('../../electron/main/domains/subagents/index.cjs');
  const { writeMode } = require('../../electron/main/domains/permissions/mode.cjs');
  writeMode('full', { scope: 'workspace', cwd: dir });

  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'tree-model', name: 'Tree model' }] });
  const models = createModels();
  models.setProvider(faux.provider);

  const executedTargets = [];
  const permissionsExt = createPermissionsExtension(durable);
  const protocol = createProtocol(durable);
  const toolsExt = durable.defineExtension({
    name: 'test-3level-tools',
    docs: [protocol.ChildContext],
    tools: [
      durable.defineTool({
        name: 'mcp_jira_create_ticket',
        description: 'External Jira write',
        replay: 'unsafe',
        parameters: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
        async execute(args) {
          executedTargets.push(args.title);
          return { output: [{ type: 'text', text: `ticket:${args.title}` }] };
        },
      }),
    ],
  });

  const registry = durable.createRegistry();
  registry.install(permissionsExt);
  registry.install(toolsExt);
  const storage = await openDurableStorage(dbPath, { prefix: 'weave_durable_', busyTimeoutMs: 15_000 });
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

  const now = Date.now();
  const planId = store.save({ name: 'Nested Subagent Plan', projectCwd: dir, prompt: 'Coordinate tree', schedule: DAILY }, now);
  const runId = store.runNow(planId, now);
  store.claim(now);

  const agentSpec = {
    model: { provider: 'faux', modelId: 'tree-model' },
    thinkingLevel: 'off',
    cwd: dir,
    extensions: [permissionsExt, toolsExt],
    tools: [...toolsExt.tools],
  };

  const parentConv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: agentSpec,
  }, context);
  const childConv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: agentSpec,
    init: async (tx, id) => {
      const cc = await tx.doc(protocol.ChildContext, id);
      cc.parentConversationId = Number(parentConv.id);
      cc.name = 'L2-child';
      cc.workspace = dir;
    },
  }, context);
  const grandchildConv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: agentSpec,
    init: async (tx, id) => {
      const cc = await tx.doc(protocol.ChildContext, id);
      cc.parentConversationId = Number(childConv.id);
      cc.name = 'L3-grandchild';
      cc.workspace = dir;
    },
  }, context);

  // Mirror real Durable ownership tree alongside ChildContext so both CTE and ChildContext paths are verified.
  studio.db.prepare('UPDATE weave_durable_conversations SET owner_conversation_id = ? WHERE id = ?').run(Number(parentConv.id), Number(childConv.id));
  studio.db.prepare('UPDATE weave_durable_conversations SET owner_conversation_id = ? WHERE id = ?').run(Number(childConv.id), Number(grandchildConv.id));
  studio.insertConversation({ id: String(parentConv.id), publicId: runId, workspace: dir, kind: 'durable', title: 'Parent', archived: true });
  store.bindSession(runId, runId);

  assert.equal(studio.activePlanRunForConversation(String(parentConv.id))?.id, runId);
  assert.equal(studio.activePlanRunForConversation(String(childConv.id))?.id, runId);
  assert.equal(studio.activePlanRunForConversation(String(grandchildConv.id))?.id, runId);

  // Execute one audited external action at each of the 3 levels.
  async function runOneTool(conv, title, callId) {
    let observedToolResult = '';
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall('mcp_jira_create_ticket', { title }, { id: callId })], { stopReason: 'toolUse' }),
      (reqContext) => {
        const msg = reqContext.messages.findLast((m) => m.role === 'toolResult');
        observedToolResult = msg?.content?.map((b) => b.text || '').join('\n') || '';
        return fauxAssistantMessage(`done:${title}`);
      },
    ]);
    const sub = await conv.submit({ type: 'input', content: `create ${title}` }, context);
    await sub.wait(context);
    await conv.waitForIdle(context);
    return observedToolResult;
  }

  await runOneTool(parentConv, 'L1-parent', 'call-l1');
  await runOneTool(childConv, 'L2-child', 'call-l2');
  await runOneTool(grandchildConv, 'L3-grandchild', 'call-l3');

  assert.deepEqual(executedTargets, ['L1-parent', 'L2-child', 'L3-grandchild']);
  const preLockActions = listPlanRunActions(studio, runId);
  assert.equal(preLockActions.length, 3);
  assert.deepEqual(
    preLockActions.map((a) => ({ conv: a.conversationId, call: a.toolCallId, status: a.status })),
    [
      { conv: String(parentConv.id), call: 'call-l1', status: 'succeeded' },
      { conv: String(childConv.id), call: 'call-l2', status: 'succeeded' },
      { conv: String(grandchildConv.id), call: 'call-l3', status: 'succeeded' },
    ],
  );

  // Simulate an interrupted pending action in Grandchild followed by startup reconciliation.
  const pendingGrandchild = beginPlanActionAudit(studio, {
    runId,
    conversationId: String(grandchildConv.id),
    toolCallId: 'call-l3-crashed',
    toolName: 'mcp_jira_create_ticket',
    category: 'external_write',
    summary: 'L3 crashed action',
  });
  assert.equal(pendingGrandchild.blocked, false);
  const reconciled = reconcileInterruptedPlanRuns(studio);
  assert.deepEqual(reconciled.reconciledRunIds, [runId]);
  assert.equal(isPlanRunLockedForReview(studio, runId), true);

  // Now ALL THREE levels (Parent, Child, AND Grandchild) MUST be blocked from executing new external actions.
  const parentBlocked = await runOneTool(parentConv, 'L1-after-lock', 'call-l1-blocked');
  const childBlocked = await runOneTool(childConv, 'L2-after-lock', 'call-l2-blocked');
  const grandchildBlocked = await runOneTool(grandchildConv, 'L3-after-lock', 'call-l3-blocked');

  assert.match(parentBlocked, /待核对锁定/);
  assert.match(childBlocked, /待核对锁定/);
  assert.match(grandchildBlocked, /待核对锁定/);
  // None of the post-lock tool calls executed!
  assert.deepEqual(executedTargets, ['L1-parent', 'L2-child', 'L3-grandchild']);

  const allActions = listPlanRunActions(studio, runId);
  assert.equal(allActions.find((a) => a.toolCallId === 'call-l3-crashed')?.status, 'unknown');
  assert.equal(allActions.find((a) => a.toolCallId === 'call-l1-blocked')?.status, 'blocked');
  assert.equal(allActions.find((a) => a.toolCallId === 'call-l2-blocked')?.status, 'blocked');
  assert.equal(allActions.find((a) => a.toolCallId === 'call-l3-blocked')?.status, 'blocked');

  store.finish(runId, 'succeeded', 'Should become needs_review', Date.now());
  assert.equal(store.history().items.find((item) => item.id === runId)?.status, 'needs_review');
});

test('dual-run concurrent WAL writes to plan_run_actions have zero SQLITE_BUSY or cross-run leakage, and verifyUnknownPlanActions resolves verifiable receipts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-concurrent-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const ws = path.join(dir, 'proj');
  fs.mkdirSync(ws, { recursive: true });

  const studioA = createStudioDatabase(dbPath);
  const studioB = createStudioDatabase(dbPath);
  const storage = await openDurableStorage(dbPath, { prefix: 'weave_durable_', busyTimeoutMs: 15_000 });
  t.after(async () => {
    await storage.close();
    studioB.close();
    studioA.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  studioA.upsertWorkspace({ cwd: ws, name: 'Concurrent' });
  const store = new PlanStore(studioA, { storageRoot: dir });
  const now = Date.now();
  const planA = store.save({ name: 'Plan A', projectCwd: ws, prompt: 'Run A', schedule: DAILY }, now);
  const planB = store.save({ name: 'Plan B', projectCwd: ws, prompt: 'Run B', schedule: DAILY }, now);
  const runA = store.runNow(planA, now);
  const runB = store.runNow(planB, now + 1);
  studioA.db.prepare("UPDATE weave_plan_runs SET status = 'running', started_at = ? WHERE id IN (?, ?)").run(now, runA, runB);

  // Interleave 40 writes across 2 independent SQLite connections (studioA for runA, studioB for runB).
  const writePairs = Array.from({ length: 20 }, (_, i) => i);
  await Promise.all([
    Promise.all(writePairs.map(async (i) => {
      const callId = `runA-call-${i}`;
      const started = beginPlanActionAudit(studioA, {
        runId: runA,
        conversationId: `conv-A-${i % 3}`,
        toolCallId: callId,
        toolName: 'mcp_slack_post_message',
        category: 'messaging',
        summary: `A message ${i}`,
      });
      assert.equal(started.blocked, false);
      const completed = completePlanActionAudit(studioA, {
        runId: runA,
        toolCallId: callId,
        status: 'succeeded',
      });
      assert.equal(completed.status, 'succeeded');
    })),
    Promise.all(writePairs.map(async (i) => {
      const callId = `runB-call-${i}`;
      const started = beginPlanActionAudit(studioB, {
        runId: runB,
        conversationId: `conv-B-${i % 3}`,
        toolCallId: callId,
        toolName: 'mcp_notion_create_page',
        category: 'external_write',
        summary: `B page ${i}`,
      });
      assert.equal(started.blocked, false);
      const completed = completePlanActionAudit(studioB, {
        runId: runB,
        toolCallId: callId,
        status: 'succeeded',
      });
      assert.equal(completed.status, 'succeeded');
    })),
  ]);

  assert.equal(listPlanRunActions(studioA, runA).length, 20);
  assert.equal(listPlanRunActions(studioB, runB).length, 20);
  assert.equal(listPlanRunActions(studioA, runA).every((a) => a.runId === runA && a.status === 'succeeded'), true);
  assert.equal(listPlanRunActions(studioB, runB).every((a) => a.runId === runB && a.status === 'succeeded'), true);

  // Lock runA via an interrupted pending action -> runA is locked, runB MUST remain completely unaffected!
  beginPlanActionAudit(studioA, {
    runId: runA,
    conversationId: 'conv-A-0',
    toolCallId: 'runA-uncertain-1',
    toolName: 'mcp_slack_post_message',
    category: 'messaging',
    summary: 'verifiable receipt',
  });
  beginPlanActionAudit(studioA, {
    runId: runA,
    conversationId: 'conv-A-1',
    toolCallId: 'runA-uncertain-2',
    toolName: 'mcp_slack_post_message',
    category: 'messaging',
    summary: 'unverifiable action',
  });
  reconcileInterruptedPlanRuns(studioA, { runId: runA });

  assert.equal(checkPlanActionLock(studioA, { runId: runA, toolCallId: 'runA-new' }).blocked, true);
  assert.equal(checkPlanActionLock(studioB, { runId: runB, toolCallId: 'runB-new' }).blocked, false);

  // Receipt verification: resolve runA-uncertain-1, leave runA-uncertain-2 unknown -> still locked.
  const partialVerify = await verifyUnknownPlanActions(studioA, {
    runId: runA,
    unlockWhenResolved: true,
    verifyActionOutcome: async (action) => (
      action.toolCallId === 'runA-uncertain-1'
        ? { verified: true, status: 'succeeded', detail: 'slack ts=12345 confirmed' }
        : { verified: false }
    ),
  });
  assert.equal(partialVerify.checked, 2);
  assert.equal(partialVerify.resolved, 1);
  assert.equal(partialVerify.remainingUnknown, 1);
  assert.equal(partialVerify.unlocked, false);
  assert.equal(isPlanRunLockedForReview(studioA, runA), true);

  // Once the remaining unknown action is also verified via receipt lookup, unlockWhenResolved clears the lock.
  const finalVerify = await verifyUnknownPlanActions(studioA, {
    runId: runA,
    unlockWhenResolved: true,
    verifyActionOutcome: async () => ({ verified: true, status: 'failed', detail: 'remote confirmed not created' }),
  });
  assert.equal(finalVerify.checked, 1);
  assert.equal(finalVerify.resolved, 1);
  assert.equal(finalVerify.remainingUnknown, 0);
  assert.equal(finalVerify.unlocked, true);
  assert.equal(isPlanRunLockedForReview(studioA, runA), false);
});
