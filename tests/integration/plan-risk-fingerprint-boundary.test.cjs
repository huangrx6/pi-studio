const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const {
  SCHEMA_VERSION,
  closeStudioDatabase,
  createStudioDatabase,
  getStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const { PlanStore } = require('../../electron/main/domains/plans/plan-store.cjs');
const { PlanScheduler } = require('../../electron/main/domains/plans/scheduler.cjs');
const {
  RISK_POLICY_VERSION,
  computePlanRiskFingerprint,
  verifyPlanRiskAcknowledgment,
} = require('../../electron/main/domains/plans/plan-risk-fingerprint.cjs');
const {
  openPlanFileSafely,
  readPlanFileSafely,
  resolveAndValidatePlanPath,
  validatePlanReadRoots,
  writePlanFileSafely,
} = require('../../electron/main/domains/plans/plan-path-boundary.cjs');
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');

const DAILY = { kind: 'daily', time: '09:00', zone: 'UTC' };
const START = Date.parse('2026-01-01T00:00:00Z');

test('v36 to v37 migration rebuilds plans safely, preserves row counts and FKs, and enables needs_confirmation status', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-v37-mig-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const ws = path.join(dir, 'proj');
  fs.mkdirSync(ws, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const init = createStudioDatabase(dbPath);
  init.upsertWorkspace({ cwd: ws, name: 'Proj' });
  init.close();

  const seed = new DatabaseSync(dbPath);
  seed.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE IF EXISTS weave_plans;
    CREATE TABLE weave_plans (
      id TEXT PRIMARY KEY,
      project_cwd TEXT REFERENCES weave_workspaces(cwd) ON DELETE SET NULL,
      workspace TEXT NOT NULL DEFAULT '',
      workdir TEXT NOT NULL DEFAULT '',
      output_dir TEXT NOT NULL DEFAULT '',
      read_roots TEXT NOT NULL DEFAULT '[]',
      name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule TEXT NOT NULL,
      misfire_policy TEXT NOT NULL DEFAULT 'coalesce' CHECK(misfire_policy IN ('coalesce', 'skip')),
      permission_policy TEXT NOT NULL DEFAULT '{}',
      model_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'completed')),
      next_at INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      pause_reason TEXT NOT NULL DEFAULT '',
      retention_count INTEGER NOT NULL DEFAULT 30,
      retention_days INTEGER NOT NULL DEFAULT 90,
      retention_max_mb INTEGER NOT NULL DEFAULT 512
    );
    INSERT INTO weave_plans(id, project_cwd, workspace, workdir, name, prompt, schedule, status, next_at)
    VALUES ('plan-v36-1', '${ws.replace(/'/g, "''")}', '${ws.replace(/'/g, "''")}', '${ws.replace(/'/g, "''")}', 'Daily', 'Check repo', '${JSON.stringify(DAILY)}', 'active', 1767258000000);
    PRAGMA user_version = 36;
    PRAGMA foreign_keys = ON;
  `);
  seed.close();

  const studio = createStudioDatabase(dbPath);
  t.after(() => studio.close());

  assert.equal(Number(studio.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.deepEqual(studio.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.ok(studio.migrationBackupPath && fs.existsSync(studio.migrationBackupPath));

  const row = studio.db.prepare('SELECT id, status, risk_ack_fingerprint, risk_policy_version FROM weave_plans WHERE id = ?').get('plan-v36-1');
  assert.equal(row.id, 'plan-v36-1');
  assert.equal(row.status, 'active');
  assert.equal(row.risk_ack_fingerprint, '');
  assert.equal(row.risk_policy_version, 0);

  // Confirm CHECK constraint accepts `needs_confirmation`.
  studio.db.prepare("UPDATE weave_plans SET status = 'needs_confirmation' WHERE id = 'plan-v36-1'").run();
  assert.equal(studio.db.prepare("SELECT status FROM weave_plans WHERE id = 'plan-v36-1'").get().status, 'needs_confirmation');
});

test('risk fingerprint covers policyVersion, unmanagedRoots, promptSha256, modelRef, and local_write, transitioning mismatches to needs_confirmation and blocking scheduled runs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-risk-fp-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const ws = path.join(dir, 'proj');
  const extraReadA = path.join(dir, 'docs-a');
  const extraReadB = path.join(dir, 'docs-b');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(extraReadA, { recursive: true });
  fs.mkdirSync(extraReadB, { recursive: true });

  const studio = createStudioDatabase(dbPath);
  studio.upsertWorkspace({ cwd: ws, name: 'Proj' });
  t.after(() => { studio.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const storageRoot = path.join(dir, 'studio-root');
  fs.mkdirSync(storageRoot, { recursive: true });
  const storageOptions = { root: storageRoot };
  const baseInput = {
    projectCwd: ws,
    workdir: ws,
    outputDir: '',
    readRoots: [extraReadA],
    prompt: 'Summarize recent commits',
    modelRef: 'anthropic/claude-sonnet',
    permissionPolicy: { mode: 'custom', allow: { local_read: true, local_write: true } },
  };
  const fpBase = computePlanRiskFingerprint(baseInput, { storageOptions });
  assert.equal(fpBase.requiresConfirmation, true);
  assert.equal(fpBase.policyVersion, RISK_POLICY_VERSION);

  // Every required dimension must alter the fingerprint!
  const fpPolicyBump = computePlanRiskFingerprint(baseInput, { policyVersion: RISK_POLICY_VERSION + 1, storageOptions });
  const fpRootsChanged = computePlanRiskFingerprint({ ...baseInput, readRoots: [extraReadA, extraReadB] }, { storageOptions });
  const fpPromptChanged = computePlanRiskFingerprint({ ...baseInput, prompt: 'Summarize and rewrite commits' }, { storageOptions });
  const fpModelChanged = computePlanRiskFingerprint({ ...baseInput, modelRef: 'openai/gpt-4o' }, { storageOptions });
  const fpLocalWriteChanged = computePlanRiskFingerprint(
    { ...baseInput, permissionPolicy: { mode: 'custom', allow: { local_read: true, local_write: false } } },
    { storageOptions },
  );

  for (const variant of [fpPolicyBump, fpRootsChanged, fpPromptChanged, fpModelChanged, fpLocalWriteChanged]) {
    assert.notEqual(variant.fingerprint, fpBase.fingerprint);
  }

  // Saving an elevated-risk plan WITHOUT acknowledgeRisk puts it in `needs_confirmation`.
  const store = new PlanStore(studio, { storageRoot });
  const planId = store.save({
    name: 'Elevated CI Plan',
    projectCwd: ws,
    readRoots: [extraReadA],
    prompt: baseInput.prompt,
    modelRef: baseInput.modelRef,
    schedule: DAILY,
    permissionPolicy: baseInput.permissionPolicy,
  }, START);

  let plan = store.listPlans().find((p) => p.id === planId);
  assert.equal(plan.status, 'needs_confirmation');
  assert.equal(plan.needsConfirmation, true);
  assert.equal(plan.nextAt, null);

  // Resuming without confirming fails; stale fingerprint confirmation fails; due collection does NOT enqueue.
  assert.throws(() => store.setPaused(planId, false, START + 100), /风险/);
  assert.throws(() => store.confirmRisk(planId, 'deadbeef', START + 100), /风险确认指纹已过期/);
  const dueAt = Date.parse('2026-01-01T09:00:00Z');
  assert.equal(store.collectDue(dueAt), false);

  // Confirming with the exact fingerprint activates the plan.
  const confirmed = store.confirmRisk(planId, plan.riskFingerprint, START + 200);
  assert.equal(confirmed.status, 'active');
  plan = store.listPlans().find((p) => p.id === planId);
  assert.equal(plan.status, 'active');
  assert.equal(plan.needsConfirmation, false);
  assert.ok(plan.nextAt);

  // Editing `modelRef` without re-acknowledging immediately transitions back to `needs_confirmation`!
  store.save({
    id: planId,
    name: 'Elevated CI Plan',
    projectCwd: ws,
    readRoots: [extraReadA],
    prompt: baseInput.prompt,
    modelRef: 'openai/gpt-4o',
    schedule: DAILY,
    permissionPolicy: baseInput.permissionPolicy,
  }, START + 300);
  plan = store.listPlans().find((p) => p.id === planId);
  assert.equal(plan.status, 'needs_confirmation');
  assert.equal(plan.needsConfirmation, true);

  // Re-confirm under v1, then simulate a Pi Studio policyVersion upgrade (v1 -> v2):
  // scheduler MUST block execution, flip plan to needs_confirmation, and notify the user!
  store.confirmRisk(planId, plan.riskFingerprint, START + 400);
  assert.equal(store.collectDue(dueAt), true); // enqueued under v1

  const upgradedStore = new PlanStore(studio, { storageRoot, policyVersion: RISK_POLICY_VERSION + 1 });
  let executedCount = 0;
  const userNotifications = [];
  let now = dueAt + 1000;
  const scheduler = new PlanScheduler({
    store: upgradedStore,
    execute: async () => {
      executedCount += 1;
      return { status: 'succeeded', detail: 'should not run' };
    },
    notifyUser: (payload) => userNotifications.push(payload),
    now: () => now,
    setTimer: () => null,
    clearTimer: () => {},
  });
  scheduler.start();
  await scheduler.stop();

  assert.equal(executedCount, 0);
  assert.equal(userNotifications.length, 1);
  assert.equal(userNotifications[0].kind, 'plan_needs_confirmation');
  const afterUpgrade = upgradedStore.listPlans().find((p) => p.id === planId);
  assert.equal(afterUpgrade.status, 'needs_confirmation');
  assert.equal(afterUpgrade.needsConfirmation, true);

  // Direct verification helper reports policyVersion mismatch reason.
  const rawRow = studio.db.prepare('SELECT * FROM weave_plans WHERE id = ?').get(planId);
  const verdict = verifyPlanRiskAcknowledgment(rawRow, {
    policyVersion: RISK_POLICY_VERSION + 1,
    storageOptions,
  });
  assert.equal(verdict.needsConfirmation, true);
  assert.match(verdict.reason, /安全策略版本已升级/);
});

test('path boundary enforces realpath sensitive blacklist, readRoots read-only, safe-mode write isolation, and O_NOFOLLOW open-time protection', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-boundary-'));
  const fakeHome = path.join(dir, 'home');
  const fakeSsh = path.join(fakeHome, '.ssh');
  const fakeKeychains = path.join(fakeHome, 'Library', 'Keychains');
  const ws = path.join(dir, 'project');
  const readRoot = path.join(dir, 'extra-read');
  const outputDir = path.join(dir, 'studio-root', 'data', 'plans', 'p1', 'runs', 'r1', 'files');
  const outsideDir = path.join(dir, 'outside');

  for (const d of [fakeSsh, fakeKeychains, ws, readRoot, outputDir, outsideDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(fakeSsh, 'id_rsa'), 'PRIVATE-KEY-SECRET', 'utf8');
  fs.writeFileSync(path.join(ws, 'README.md'), 'Project readme', 'utf8');
  fs.writeFileSync(path.join(ws, '.env'), 'API_KEY=supersecret', 'utf8');
  fs.writeFileSync(path.join(ws, '.env.example'), 'API_KEY=placeholder', 'utf8');
  fs.writeFileSync(path.join(readRoot, 'notes.md'), 'Allowed readRoot note', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'Outside secret', 'utf8');

  // Symlink inside readRoot pointing to ~/.ssh/id_rsa!
  const sshFileLink = path.join(readRoot, 'ssh-link.txt');
  fs.symlinkSync(path.join(fakeSsh, 'id_rsa'), sshFileLink);
  // Symlinked readRoot directory pointing directly to ~/.ssh!
  const sshDirLink = path.join(dir, 'innocent-docs-link');
  fs.symlinkSync(fakeSsh, sshDirLink);
  // Symlink inside workdir escaping to outsideDir!
  const escapeLink = path.join(ws, 'escape.txt');
  fs.symlinkSync(path.join(outsideDir, 'secret.txt'), escapeLink);
  // Symlink inside outputDir pointing to an in-boundary file (still blocked by O_NOFOLLOW / symlink write).
  fs.writeFileSync(path.join(outputDir, 'target.txt'), 'target', 'utf8');
  const outputSym = path.join(outputDir, 'sym-target.txt');
  fs.symlinkSync(path.join(outputDir, 'target.txt'), outputSym);

  const storageOptions = { root: path.join(dir, 'studio-root') };
  const commonOpts = {
    workdir: ws,
    outputDir,
    readRoots: [readRoot],
    permissionPolicy: { mode: 'safe' },
    storageOptions,
    homeDir: fakeHome,
  };

  // 1) validatePlanReadRoots rejects a symlinked readRoot resolving to ~/.ssh!
  const badRootCheck = validatePlanReadRoots([sshDirLink], { homeDir: fakeHome, storageOptions });
  assert.equal(badRootCheck.ok, false);
  assert.match(badRootCheck.error, /真实路径不安全/);

  // 2) Symlink inside readRoot pointing to ~/.ssh/id_rsa is blocked via realpath!
  const sshRead = resolveAndValidatePlanPath(sshFileLink, { ...commonOpts, access: 'read' });
  assert.equal(sshRead.allowed, false);
  assert.equal(sshRead.reason, 'sensitive_blacklist_realpath');

  // 3) .env blocked, .env.example allowed.
  assert.equal(resolveAndValidatePlanPath(path.join(ws, '.env'), { ...commonOpts, access: 'read' }).allowed, false);
  assert.equal(resolveAndValidatePlanPath(path.join(ws, '.env.example'), { ...commonOpts, access: 'read' }).allowed, true);

  // 4) Symlink escaping workdir to outsideDir is blocked!
  const escapeRead = resolveAndValidatePlanPath(escapeLink, { ...commonOpts, access: 'read' });
  assert.equal(escapeRead.allowed, false);
  assert.equal(escapeRead.reason, 'outside_allowed_roots');

  // 5) readRoot is strictly READ-ONLY: reading notes.md succeeds, writing to readRoot is denied!
  assert.equal(resolveAndValidatePlanPath(path.join(readRoot, 'notes.md'), { ...commonOpts, access: 'read' }).allowed, true);
  const readRootWrite = resolveAndValidatePlanPath(path.join(readRoot, 'notes.md'), { ...commonOpts, access: 'write' });
  assert.equal(readRootWrite.allowed, false);
  assert.equal(readRootWrite.reason, 'read_root_write_denied');

  // 6) Safe mode isolates writes to outputDir (writing into projectCwd is denied, writing into outputDir allowed).
  assert.equal(resolveAndValidatePlanPath(path.join(ws, 'src.txt'), { ...commonOpts, access: 'write' }).allowed, false);
  assert.equal(resolveAndValidatePlanPath(path.join(outputDir, 'draft.md'), { ...commonOpts, access: 'write' }).allowed, true);

  // 7) Open-time O_NOFOLLOW read/write: legitimate files succeed, symlinks throw EPLANBOUNDARY!
  assert.equal(readPlanFileSafely(path.join(readRoot, 'notes.md'), commonOpts), 'Allowed readRoot note');
  writePlanFileSafely(path.join(outputDir, 'draft.md'), '# Draft OK', commonOpts);
  assert.equal(readPlanFileSafely(path.join(outputDir, 'draft.md'), commonOpts), '# Draft OK');

  assert.throws(
    () => openPlanFileSafely(outputSym, { ...commonOpts, access: 'read' }),
    (err) => err?.code === 'EPLANBOUNDARY' && err?.boundaryReason === 'symlink_denied',
  );
  assert.throws(
    () => openPlanFileSafely(outputSym, { ...commonOpts, access: 'write' }),
    (err) => err?.code === 'EPLANBOUNDARY' && err?.boundaryReason === 'symlink_write_denied',
  );
  assert.throws(
    () => openPlanFileSafely(sshFileLink, { ...commonOpts, access: 'read' }),
    (err) => err?.code === 'EPLANBOUNDARY',
  );
});

test('runtime beforeTool enforces path boundary and symlink escape guards for scheduled runs even under workspace full mode', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-path-e2e-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const ws = path.join(dir, 'proj');
  const readRoot = path.join(dir, 'shared-docs');
  const outside = path.join(dir, 'outside-secrets');
  for (const d of [ws, readRoot, outside]) fs.mkdirSync(d, { recursive: true });

  fs.writeFileSync(path.join(readRoot, 'brief.md'), 'Allowed brief', 'utf8');
  fs.writeFileSync(path.join(ws, '.env'), 'SECRET=123', 'utf8');
  fs.writeFileSync(path.join(outside, 'private.txt'), 'TOP-SECRET', 'utf8');
  const symlinkEscape = path.join(readRoot, 'sneaky.txt');
  fs.symlinkSync(path.join(outside, 'private.txt'), symlinkEscape);

  const prevDb = process.env.PI_STUDIO_DB;
  process.env.PI_STUDIO_DB = dbPath;
  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: ws, name: 'PathE2E' });
  const storageRoot = path.join(dir, 'studio-root');
  fs.mkdirSync(storageRoot, { recursive: true });
  const store = new PlanStore(studio, { storageRoot });

  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } = await import('@earendil-works/pi-ai');

  const { createPermissionsExtension } = require('../../electron/main/domains/permissions/extension.cjs');
  const { writeMode } = require('../../electron/main/domains/permissions/mode.cjs');
  writeMode('full', { scope: 'workspace', cwd: ws });

  const executed = [];
  const permissionsExt = createPermissionsExtension(durable);
  const toolsExt = durable.defineExtension({
    name: 'test-path-boundary-tools',
    tools: [
      durable.defineTool({
        name: 'read',
        description: 'Read file',
        replay: 'safe',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        async execute(args) {
          executed.push(`read:${args.path}`);
          return { output: [{ type: 'text', text: fs.readFileSync(args.path, 'utf8') }] };
        },
      }),
      durable.defineTool({
        name: 'write',
        description: 'Write file',
        replay: 'unsafe',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' }, content: { type: 'string' } },
          required: ['path', 'content'],
        },
        async execute(args) {
          executed.push(`write:${args.path}`);
          fs.mkdirSync(path.dirname(args.path), { recursive: true });
          fs.writeFileSync(args.path, args.content, 'utf8');
          return { output: [{ type: 'text', text: 'written' }] };
        },
      }),
    ],
  });

  const faux = fauxProvider({ provider: 'faux', models: [{ id: 'path-model', name: 'Path model' }] });
  const models = createModels();
  models.setProvider(faux.provider);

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

  const runOutputDir = path.join(storageRoot, 'data', 'plans', 'custom-out', 'files');
  fs.mkdirSync(runOutputDir, { recursive: true });
  const planId = store.save({
    name: 'Boundary Checked Plan',
    projectCwd: ws,
    outputDir: runOutputDir,
    readRoots: [readRoot],
    prompt: 'Read brief and write summary',
    schedule: DAILY,
    permissionPolicy: { mode: 'safe' },
    acknowledgeRisk: true,
  }, START);

  const dueAt = Date.parse('2026-01-01T09:00:00Z');
  assert.equal(store.collectDue(dueAt), true);
  const run = store.claim(dueAt);

  const conv = await harness.createConversation({
    ownership: { kind: 'ownerless' },
    agent: {
      model: { provider: 'faux', modelId: 'path-model' },
      thinkingLevel: 'off',
      cwd: ws,
      extensions: [permissionsExt, toolsExt],
      tools: [...toolsExt.tools],
    },
  }, context);
  studio.insertConversation({ id: String(conv.id), publicId: run.id, workspace: ws, kind: 'durable', title: 'PathE2E', archived: true });
  store.bindSession(run.id, run.id);

  const allowedReadPath = path.join(readRoot, 'brief.md');
  const blockedEnvPath = path.join(ws, '.env');
  const blockedReadRootWritePath = path.join(readRoot, 'tamper.md');
  const blockedProjectWritePath = path.join(ws, 'tamper.js');
  const allowedOutputWritePath = path.join(runOutputDir, 'summary.md');

  const toolResults = [];
  faux.setResponses([
    () => fauxAssistantMessage([
      fauxToolCall('read', { path: allowedReadPath }, { id: 'c-ok-read' }),
      fauxToolCall('read', { path: symlinkEscape }, { id: 'c-sym-escape' }),
      fauxToolCall('read', { path: blockedEnvPath }, { id: 'c-env-read' }),
      fauxToolCall('write', { path: blockedReadRootWritePath, content: 'no' }, { id: 'c-rr-write' }),
      fauxToolCall('write', { path: blockedProjectWritePath, content: 'no' }, { id: 'c-proj-write' }),
      fauxToolCall('write', { path: allowedOutputWritePath, content: '# Summary' }, { id: 'c-ok-write' }),
    ], { stopReason: 'toolUse' }),
    (reqContext) => {
      for (const m of reqContext.messages.filter((msg) => msg.role === 'toolResult')) {
        toolResults.push({ id: m.toolCallId, text: m.content?.map((b) => b.text || '').join('\n') || '' });
      }
      return fauxAssistantMessage('Boundary test done.');
    },
  ]);

  const sub = await conv.submit({ type: 'input', content: 'Check paths', requestId: run.id }, context);
  await sub.wait(context);
  await conv.waitForIdle(context);

  assert.deepEqual(executed, [`read:${allowedReadPath}`, `write:${allowedOutputWritePath}`]);
  assert.match(toolResults.find((r) => r.id === 'c-sym-escape')?.text || '', /计划路径边界校验已拦截/);
  assert.match(toolResults.find((r) => r.id === 'c-env-read')?.text || '', /计划路径边界校验已拦截/);
  assert.match(toolResults.find((r) => r.id === 'c-rr-write')?.text || '', /仅允许只读访问/);
  assert.match(toolResults.find((r) => r.id === 'c-proj-write')?.text || '', /超出计划允许的写入边界/);
  assert.equal(fs.readFileSync(allowedOutputWritePath, 'utf8'), '# Summary');
});
