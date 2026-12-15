/**
 * Child-process worker for real SIGKILL crash-recovery tests (Breakpoints A, B, C).
 * Spawned by `tests/integration/plan-recovery-lock.test.cjs` with IPC enabled.
 */

const fs = require('node:fs');
const path = require('node:path');
const { openDurableStorage } = require('../../../electron/main/runtime/durable-storage.cjs');
const { closeStudioDatabase, getStudioDatabase } = require('../../../electron/main/core/studio-db.cjs');
const { PlanStore } = require('../../../electron/main/domains/plans/plan-store.cjs');
const {
  isPlanRunLockedForReview,
  listPlanRunActions,
  reconcileInterruptedPlanRuns,
} = require('../../../electron/main/domains/plans/plan-action-audit.cjs');

async function main() {
  const cfg = JSON.parse(process.env.WORKER_CONFIG || '{}');
  const {
    mode,
    breakpoint,
    dbPath,
    workdir,
    sideEffectLog,
    statePath,
    resultPath,
    skipReconcile = false,
  } = cfg;

  process.env.PI_STUDIO_DB = dbPath;
  process.env.PI_STUDIO_USER_DATA = path.join(workdir, '.user-data');

  const studio = getStudioDatabase();
  const quickCheck = studio.db.prepare('PRAGMA quick_check').get().quick_check;
  if (quickCheck !== 'ok') {
    throw new Error(`SQLite quick_check failed: ${quickCheck}`);
  }

  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const {
    createModels,
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
  } = await import('@earendil-works/pi-ai');

  const { createPermissionsExtension } = require('../../../electron/main/domains/permissions/extension.cjs');
  const { writeMode } = require('../../../electron/main/domains/permissions/mode.cjs');
  writeMode('full', { scope: 'workspace', cwd: workdir });

  const faux = fauxProvider({
    provider: 'faux',
    models: [{ id: 'crash-model', name: 'Crash test model' }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const registry = durable.createRegistry();
  const permissionsExt = createPermissionsExtension(durable);

  const testToolsExt = durable.defineExtension({
    name: 'test-sigkill-external-tools',
    tools: [
      durable.defineTool({
        name: 'mcp_crm_update_record',
        description: 'External CRM write (unsafe replay)',
        replay: 'unsafe',
        parameters: {
          type: 'object',
          properties: {
            target: { type: 'string' },
          },
          required: ['target'],
        },
        async execute(args) {
          fs.appendFileSync(sideEffectLog, `${mode}:${args.target}\n`, 'utf8');
          if (mode === 'crash' && breakpoint === 'B') {
            if (typeof process.send === 'function') {
              process.send({ ready: 'B' });
            }
            // Hold until parent delivers SIGKILL mid-execution (after intent, before afterTool).
            await new Promise(() => {});
          }
          return {
            output: [{ type: 'text', text: `crm-updated:${args.target}` }],
          };
        },
      }),
    ],
  });

  const extraExtensions = [];
  if (mode === 'crash' && breakpoint === 'A') {
    extraExtensions.push(durable.defineExtension({
      name: 'breakpoint-a-barrier',
      hooks: [
        durable.hook(durable.ToolTask, {
          async beforeTool(call) {
            if (call.name !== 'mcp_crm_update_record') return;
            const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
            const actions = listPlanRunActions(studio, state.runId);
            const pendingRow = actions.find((item) => item.toolCallId === call.id && item.status === 'pending');
            if (!pendingRow) {
              throw new Error(`Breakpoint A expected pending audit row for ${call.id}, got ${JSON.stringify(actions)}`);
            }
            if (typeof process.send === 'function') {
              process.send({ ready: 'A' });
            }
            // Hold until parent delivers SIGKILL before Durable commits `intent = { phase: "execute" }`.
            await new Promise(() => {});
          },
        }),
      ],
    }));
  }
  if (mode === 'crash' && breakpoint === 'C') {
    extraExtensions.push(durable.defineExtension({
      name: 'breakpoint-c-barrier',
      hooks: [
        durable.hook(durable.ToolTask, {
          async afterTool(call, result) {
            if (call.name !== 'mcp_crm_update_record') return result;
            const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
            const actions = listPlanRunActions(studio, state.runId);
            const succeededRow = actions.find((item) => item.toolCallId === call.id && item.status === 'succeeded');
            if (!succeededRow) {
              throw new Error(`Breakpoint C expected succeeded audit row for ${call.id}, got ${JSON.stringify(actions)}`);
            }
            if (typeof process.send === 'function') {
              process.send({ ready: 'C' });
            }
            // Hold until parent delivers SIGKILL after afterTool wrote `succeeded`, before Durable `settle`.
            await new Promise(() => {});
          },
        }),
      ],
    }));
  }

  if (mode === 'recover' && breakpoint === 'A') {
    extraExtensions.push(durable.defineExtension({ name: 'breakpoint-a-barrier', hooks: [] }));
  }
  if (mode === 'recover' && breakpoint === 'C') {
    extraExtensions.push(durable.defineExtension({ name: 'breakpoint-c-barrier', hooks: [] }));
  }
  registry.install(permissionsExt);
  registry.install(testToolsExt);
  for (const ext of extraExtensions) registry.install(ext);

  const extensions = [permissionsExt, testToolsExt, ...extraExtensions];
  const storage = await openDurableStorage(dbPath, { prefix: 'weave_durable_', busyTimeoutMs: 15_000 });
  const harness = await durable.Harness.open(storage, { models, registry }, context);

  if (mode === 'crash') {
    harness.resume();
    studio.upsertWorkspace({ cwd: workdir, name: 'SigkillTest' });
    const store = new PlanStore(studio, { storageRoot: workdir });
    const now = Date.now();
    const planId = store.save({
      name: `SIGKILL Breakpoint ${breakpoint}`,
      projectCwd: workdir,
      prompt: 'Update external CRM record once',
      schedule: { kind: 'daily', time: '09:00', zone: 'UTC' },
    }, now);
    const runId = store.runNow(planId, now);
    store.claim(now);

    const conversation = await harness.createConversation({
      ownership: { kind: 'ownerless' },
      agent: {
        model: { provider: 'faux', modelId: 'crash-model' },
        thinkingLevel: 'off',
        cwd: workdir,
        extensions,
        tools: [...testToolsExt.tools],
      },
    }, context);
    studio.insertConversation({
      id: String(conversation.id),
      publicId: runId,
      workspace: workdir,
      kind: 'durable',
      title: `SIGKILL ${breakpoint}`,
      archived: true,
    });
    store.bindSession(runId, runId);

    fs.writeFileSync(statePath, JSON.stringify({
      planId,
      runId,
      conversationId: conversation.id,
    }), 'utf8');

    faux.setResponses([
      () => fauxAssistantMessage(
        [fauxToolCall('mcp_crm_update_record', { target: `order-${breakpoint}` }, { id: 'call-ext-1' })],
        { stopReason: 'toolUse' },
      ),
      () => fauxAssistantMessage('Should never finish in crash worker'),
    ]);

    const submission = await conversation.submit({
      type: 'input',
      content: 'Update CRM order once',
      requestId: runId,
    }, context);
    await submission.wait(context);
    await harness.close(context);
    await storage.close();
    closeStudioDatabase();
    return;
  }

  // Recovery worker process:
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const reconciled = skipReconcile
    ? { reconciledRunIds: [], convertedActionIds: [] }
    : reconcileInterruptedPlanRuns(studio);
  const actionsBeforeResume = listPlanRunActions(studio, state.runId);
  const lockBeforeResume = isPlanRunLockedForReview(studio, state.runId);

  let retryToolResultText = '';
  let initialToolResultText = '';
  faux.setResponses([
    (reqContext) => {
      const firstResult = reqContext.messages.findLast((m) => m.role === 'toolResult');
      initialToolResultText = firstResult?.content?.map((b) => b.text || '').join('\n') || '';
      // Model attempts to retry the external write after seeing blocked/interrupted!
      return fauxAssistantMessage(
        [fauxToolCall('mcp_crm_update_record', { target: `order-${breakpoint}-retry` }, { id: 'call-ext-retry' })],
        { stopReason: 'toolUse' },
      );
    },
    (reqContext) => {
      const retryResult = reqContext.messages.findLast((m) => m.role === 'toolResult');
      retryToolResultText = retryResult?.content?.map((b) => b.text || '').join('\n') || '';
      return fauxAssistantMessage(`Recovered after breakpoint ${breakpoint}.`);
    },
  ]);

  harness.resume();

  const previous = await storage.submissionByRequest(state.conversationId, state.runId, context);
  if (!previous) throw new Error('Expected Durable submission receipt to survive SIGKILL');
  const submission = await harness.submission(previous.id, context);
  const settled = await submission.wait(context);
  const conversation = await harness.conversation(state.conversationId, context);
  await conversation.waitForIdle(context);

  const lockedAfterResume = isPlanRunLockedForReview(studio, state.runId);
  const actionsAfterResume = listPlanRunActions(studio, state.runId);

  // Even if caller passes 'succeeded', PlanStore.finish MUST force 'needs_review' when locked.
  const store = new PlanStore(studio, { storageRoot: workdir });
  store.finish(state.runId, 'succeeded', `Recovered after breakpoint ${breakpoint}.`, Date.now());
  const finalRunRow = studio.db.prepare('SELECT status, needs_review_lock FROM weave_plan_runs WHERE id = ?').get(state.runId);

  const sideEffects = fs.existsSync(sideEffectLog)
    ? fs.readFileSync(sideEffectLog, 'utf8').trim().split('\n').filter(Boolean)
    : [];

  fs.writeFileSync(resultPath, JSON.stringify({
    quickCheck,
    reconciled,
    lockBeforeResume,
    actionsBeforeResume,
    settledStatus: settled.status,
    initialToolResultText,
    retryToolResultText,
    lockedAfterResume,
    actionsAfterResume,
    finalRunStatus: finalRunRow.status,
    finalNeedsReviewLock: Boolean(finalRunRow.needs_review_lock),
    sideEffects,
  }, null, 2), 'utf8');

  await harness.close(context);
  await storage.close();
  closeStudioDatabase();
}

main().catch((error) => {
  console.error('[plan-sigkill-worker] fatal:', error);
  process.exit(1);
});
