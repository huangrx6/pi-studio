const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const { PlanStore } = require('../../electron/main/domains/plans/plan-store.cjs');
const { PlanScheduler } = require('../../electron/main/domains/plans/scheduler.cjs');
const {
  assertSafePlanEntityId,
  collectRunArtifacts,
  ensurePlanRunDirectories,
  prunePlanRunDirectories,
  readRunMeta,
  readRunReport,
  resolveManagedRunDir,
  writeRunDeliverables,
} = require('../../electron/main/domains/plans/plan-storage.cjs');

const START = Date.parse('2026-01-01T00:00:00Z');
const DAILY = { kind: 'daily', zone: 'UTC', time: '09:00' };

for (const from of [34, 36]) {
  const to = from + 1;
  test(`v${from} to v${to} migration rebuilds plans and plan_runs, preserves row counts, checks FKs, and marks old runs legacy without fabricating snapshots`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `studio-v${from}-migrate-`));
    const dbPath = path.join(dir, 'studio.sqlite');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const wsA = path.join(dir, 'proj-a');
    const wsB = path.join(dir, 'proj-b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });

    // Start with the legacy plans schema at the requested version.
    const bootstrap = createStudioDatabase(dbPath);
    bootstrap.upsertWorkspace({ cwd: wsA, name: 'ProjA' });
    bootstrap.upsertWorkspace({ cwd: wsB, name: 'ProjB' });
    bootstrap.close();

    const seed = new DatabaseSync(dbPath);
    seed.exec(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS weave_plan_run_actions;
      DROP TABLE IF EXISTS weave_plan_runs;
      DROP TABLE IF EXISTS weave_plans;
      CREATE TABLE weave_plans (
        id TEXT PRIMARY KEY,
        workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        schedule TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'completed')),
        next_at INTEGER
      );
      CREATE INDEX plans_due_idx ON weave_plans(next_at) WHERE status = 'active';
      CREATE TABLE weave_plan_runs (
        id TEXT PRIMARY KEY,
        plan_id TEXT REFERENCES weave_plans(id) ON DELETE SET NULL,
        workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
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
        session_id TEXT
      );
      CREATE UNIQUE INDEX plan_runs_active_idx ON weave_plan_runs(plan_id) WHERE status IN ('queued','running');
      CREATE INDEX plan_runs_queue_idx ON weave_plan_runs(status, queued_at);
      CREATE INDEX plan_runs_history_idx ON weave_plan_runs(queued_at DESC, id DESC);
      CREATE INDEX plan_runs_plan_history_idx ON weave_plan_runs(plan_id, queued_at DESC, id DESC);
      PRAGMA foreign_keys = ON;
      PRAGMA user_version = ${from};
    `);
    seed.prepare('INSERT INTO weave_plans VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'plan-1', wsA, 'Daily Research', 'Research AI news', JSON.stringify(DAILY), 'active', START + 3_600_000,
    );
    seed.prepare('INSERT INTO weave_plans VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'plan-2', wsB, 'Paused Plan', 'Check release notes', JSON.stringify(DAILY), 'paused', null,
    );
    seed.prepare(`
      INSERT INTO weave_plan_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'run-legacy-1', 'plan-1', wsA, 'Daily Research', '', 'scheduled',
      START, START, START + 1000, START + 5000, 'succeeded', '', 'Legacy markdown output', null,
    );
    seed.prepare(`
      INSERT INTO weave_plan_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'run-legacy-2', null, wsB, 'Deleted Plan', '', 'manual',
      START + 100, START + 100, START + 200, START + 300, 'failed', '', 'Timed out', null,
    );
    seed.close();

    const studio = createStudioDatabase(dbPath);
    t.after(() => studio.close());

    assert.equal(Number(studio.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
    assert.deepEqual(studio.db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.ok(studio.migrationBackupPath && fs.existsSync(studio.migrationBackupPath));

    const store = new PlanStore(studio, { storageRoot: dir });
    const plans = store.listPlans();
    assert.equal(plans.length, 2);
    const p1 = plans.find((p) => p.id === 'plan-1');
    assert.equal(p1.projectCwd, wsA);
    assert.equal(p1.workdir, wsA);
    assert.equal(p1.misfirePolicy, 'coalesce');
    assert.equal(p1.retentionCount, 30);
    assert.equal(p1.retentionDays, 90);
    assert.equal(p1.retentionMaxMb, 512);

    const history = store.history().items;
    assert.equal(history.length, 2);
    for (const run of history) {
      assert.equal(run.legacy, true);
      assert.equal(run.configSnapshot, null);
    }

    // Creating a new run records a frozen configSnapshot and keeps prompt after finish.
    const newRunId = store.runNow('plan-1', START + 10_000);
    store.claim(START + 10_000);
    store.finish(newRunId, 'succeeded', 'Fresh report', START + 20_000);
    const fresh = store.history().items.find((r) => r.id === newRunId);
    assert.equal(fresh.legacy, false);
    assert.equal(fresh.prompt, 'Research AI news');
    assert.equal(fresh.configSnapshot.projectCwd, wsA);
    assert.equal(fresh.configSnapshot.workdir, wsA);
  });

  test(`v${to} migration aborts when pre-migration backup fails and rolls back atomically on mid-migration error`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `studio-v${to}-safety-`));
    const dbPath = path.join(dir, 'studio.sqlite');
    const wsA = path.join(dir, 'proj-a');
    fs.mkdirSync(wsA, { recursive: true });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const seedLegacy = (targetPath) => {
      const boot = createStudioDatabase(targetPath);
      boot.upsertWorkspace({ cwd: wsA, name: 'ProjA' });
      boot.close();
      const raw = new DatabaseSync(targetPath);
      raw.exec(`
        PRAGMA foreign_keys = OFF;
        DROP TABLE IF EXISTS weave_plan_run_actions;
        DROP TABLE IF EXISTS weave_plan_runs;
        DROP TABLE IF EXISTS weave_plans;
        CREATE TABLE weave_plans (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          schedule TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'completed')),
          next_at INTEGER
        );
        CREATE TABLE weave_plan_runs (
          id TEXT PRIMARY KEY,
          plan_id TEXT REFERENCES weave_plans(id) ON DELETE SET NULL,
          workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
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
          session_id TEXT
        );
        PRAGMA foreign_keys = ON;
        PRAGMA user_version = ${from};
      `);
      raw.prepare('INSERT INTO weave_plans VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        'p1', wsA, 'Plan 1', 'Do work', JSON.stringify(DAILY), 'active', START + 1000,
      );
      raw.prepare('INSERT INTO weave_plan_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        'r1', 'p1', wsA, 'Plan 1', '', 'scheduled', START, START, START + 10, START + 20, 'succeeded', '', 'done', null,
      );
      raw.close();
    };

    // 1) Backup failure aborts BEFORE migration runs: block the backups/ path with a regular file.
    seedLegacy(dbPath);
    fs.writeFileSync(path.join(dir, 'backups'), 'blocking-file');
    assert.throws(() => createStudioDatabase(dbPath));
    const afterBackupFail = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(Number(afterBackupFail.prepare('PRAGMA user_version').get().user_version), from);
    assert.equal(afterBackupFail.prepare('SELECT COUNT(*) AS c FROM weave_plans').get().c, 1);
    assert.equal(afterBackupFail.prepare('SELECT COUNT(*) AS c FROM weave_plan_runs').get().c, 1);
    afterBackupFail.close();
    fs.rmSync(path.join(dir, 'backups'));

    // 2) Mid-migration failure rolls back atomically: inject invalid trigger status bypassing CHECK via PRAGMA ignore_check_constraints.
    const dbRollback = path.join(dir, 'rollback.sqlite');
    seedLegacy(dbRollback);
    const corrupt = new DatabaseSync(dbRollback);
    corrupt.exec(`
      PRAGMA ignore_check_constraints = ON;
      UPDATE weave_plan_runs SET status = 'corrupted_status' WHERE id = 'r1';
      PRAGMA ignore_check_constraints = OFF;
    `);
    corrupt.close();
    assert.throws(() => createStudioDatabase(dbRollback));
    const afterRollback = new DatabaseSync(dbRollback, { readOnly: true });
    assert.equal(Number(afterRollback.prepare('PRAGMA user_version').get().user_version), from);
    assert.equal(afterRollback.prepare('SELECT COUNT(*) AS c FROM weave_plans').get().c, 1);
    assert.equal(afterRollback.prepare('SELECT COUNT(*) AS c FROM weave_plan_runs').get().c, 1);
    assert.equal(afterRollback.prepare(`SELECT name FROM sqlite_master WHERE name = 'plans_v${to}'`).get(), undefined);
    afterRollback.close();
  });

  test(`older v${from} read queries tolerate a v${to} database while v${to} remains strictly one-way`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `studio-v${to}-compat-`));
    const dbPath = path.join(dir, 'studio.sqlite');
    const wsA = path.join(dir, 'proj-a');
    fs.mkdirSync(wsA, { recursive: true });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const studio = createStudioDatabase(dbPath);
    studio.upsertWorkspace({ cwd: wsA, name: 'ProjA' });
    const store = new PlanStore(studio, { storageRoot: dir });
    const id = store.save({ name: 'Daily', projectCwd: wsA, prompt: 'Check status', schedule: DAILY }, START);
    const runId = store.runNow(id, START + 100);
    store.claim(START + 100);
    store.finish(runId, 'succeeded', 'All clear', START + 200);
    studio.close();

    // Legacy clients still read these columns after the upgrade.
    const raw = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(Number(raw.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
    const legacyPlanRows = raw.prepare(`
      SELECT p.id,p.workspace,p.name,p.prompt,p.schedule,p.status,p.next_at AS nextAt,
        r.id AS activeRunId, r.status AS runStatus
      FROM weave_plans p LEFT JOIN weave_plan_runs r ON r.plan_id=p.id AND r.status IN ('queued','running')
    `).all();
    assert.equal(legacyPlanRows.length, 1);
    assert.equal(legacyPlanRows[0].workspace, wsA);
    const legacyHistoryRows = raw.prepare(`
      SELECT r.id,r.plan_id AS planId,r.name,r.workspace,r.trigger,r.due_at AS dueAt,
        r.queued_at AS queuedAt,r.started_at AS startedAt,r.finished_at AS finishedAt,r.status,r.detail
      FROM weave_plan_runs r
    `).all();
    assert.equal(legacyHistoryRows.length, 1);
    assert.equal(legacyHistoryRows[0].detail, 'All clear');
    raw.close();
  });
}

test('unaffiliated plans work without a project, detect missing workdir on disk, and enforce misfire skip policy', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-decoupled-'));
  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => { studio.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const store = new PlanStore(studio, { storageRoot: dir });

  // 1) Unaffiliated plan (projectCwd: null) gets a managed workdir under storageRoot.
  const standaloneId = store.save({
    name: 'AI Daily Digest',
    projectCwd: null,
    prompt: 'Summarize AI news today',
    schedule: DAILY,
    misfirePolicy: 'skip',
  }, START);
  const standalone = store.listPlans().find((p) => p.id === standaloneId);
  assert.equal(standalone.projectCwd, null);
  assert.ok(standalone.workdir.includes(path.join('plans', standaloneId, 'workspace')));
  assert.ok(fs.existsSync(standalone.workdir));
  assert.equal(standalone.misfirePolicy, 'skip');
  assert.equal(standalone.permissionPolicy.mode, 'safe');
  assert.equal(standalone.permissionPolicy.allow.local_read, true);
  assert.equal(standalone.permissionPolicy.allow.shell, false);
  assert.equal(standalone.permissionPolicy.draftFallback, true);

  // Misfire skip policy: waking up 2 hours late skips the missed slot instead of backfilling.
  const twoHoursLate = Date.parse('2026-01-01T11:00:00Z');
  assert.equal(store.collectDue(twoHoursLate), true);
  assert.equal(store.history(undefined, standaloneId).items.length, 0);
  // Next day fired within 5-min grace window enqueues normally; finish it so queue is clean.
  const onTimeNextDay = Date.parse('2026-01-02T09:01:00Z');
  assert.equal(store.collectDue(onTimeNextDay), true);
  assert.equal(store.history(undefined, standaloneId).items.length, 1);
  const queuedStandalone = store.claim(onTimeNextDay);
  store.finish(queuedStandalone.id, 'succeeded', 'ok', onTimeNextDay + 1000);

  // 2) Non-managed workdir deleted manually on disk triggers auto-pause on launch (not relying on DB FK).
  const manualDir = path.join(dir, 'ephemeral-folder');
  fs.mkdirSync(manualDir, { recursive: true });
  studio.upsertWorkspace({ cwd: manualDir });
  const boundId = store.save({
    name: 'Folder Watcher',
    projectCwd: manualDir,
    prompt: 'Check files',
    schedule: DAILY,
  }, START);
  const runId = store.runNow(boundId, START + 1000);
  // Delete the folder on disk WITHOUT deleting the workspace row in SQLite.
  fs.rmSync(manualDir, { recursive: true, force: true });

  let executed = 0;
  const scheduler = new PlanScheduler({
    store,
    execute: async () => { executed += 1; return { status: 'succeeded', detail: 'ok' }; },
    now: () => START + 2000,
  });
  scheduler.start();
  await Promise.resolve();
  assert.equal(executed, 0);
  const pausedPlan = store.listPlans().find((p) => p.id === boundId);
  assert.equal(pausedPlan.status, 'paused');
  assert.equal(pausedPlan.nextAt, null);
  assert.match(pausedPlan.pauseReason, /工作目录不存在/);
  const failedRun = store.history(undefined, boundId).items.find((r) => r.id === runId);
  assert.equal(failedRun.status, 'failed');
  assert.match(failedRun.detail, /工作目录不存在/);
  // Resuming while workdir is still missing is rejected.
  assert.throws(() => store.setPaused(boundId, false, START + 3000), /工作目录不存在/);
  await scheduler.stop();
});

test('plan storage rejects path traversal and symlink escapes, collects artifacts, and enforces union + disk-cap retention', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-storage-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-outside-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  // Path traversal & invalid IDs are rejected.
  for (const bad of ['', '.', '..', '../escape', 'a/b', 'a\\b', 'id:1', 'space id']) {
    assert.throws(() => assertSafePlanEntityId(bad, ' ID'), /无效/);
  }

  const planId = 'plan-safe-1';
  const runDirs = ensurePlanRunDirectories(planId, 'run-1', { root });
  const longReport = '# Report\n\n' + 'A'.repeat(5000);
  writeRunDeliverables(runDirs.runDir, { report: longReport, meta: { runId: 'run-1', ok: true } });
  // Full untruncated report is preserved on disk.
  assert.equal(readRunReport(planId, 'run-1', { root }), longReport);
  assert.deepEqual(readRunMeta(planId, 'run-1', { root }), { runId: 'run-1', ok: true });

  // Symlink placed inside runs/ pointing outside must be ignored/rejected and NEVER deleted!
  const runsBase = path.dirname(runDirs.runDir);
  const escapeLink = path.join(runsBase, 'run-escape');
  fs.symlinkSync(outside, escapeLink);
  const sentinel = path.join(outside, 'keep-me.txt');
  fs.writeFileSync(sentinel, 'do not delete');
  assert.equal(resolveManagedRunDir(planId, 'run-escape', { root }), null);

  // Artifact collection: write/edit tool mutations + mtime supplement, skipping old files & .git.
  const outDir = path.join(root, 'custom-output');
  fs.mkdirSync(path.join(outDir, '.git'), { recursive: true });
  const oldFile = path.join(outDir, 'old.md');
  fs.writeFileSync(oldFile, 'old');
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(oldFile, past, past);
  const startedAt = Date.now();
  const toolCreated = path.join(outDir, 'daily.md');
  const mtimeFile = path.join(outDir, 'extra.csv');
  fs.writeFileSync(toolCreated, '# Daily');
  fs.writeFileSync(mtimeFile, 'a,b\n1,2\n');
  fs.writeFileSync(path.join(outDir, '.git', 'HEAD'), 'ref: refs/heads/main');

  const artifacts = collectRunArtifacts({
    workdir: outDir,
    outputDir: outDir,
    startedAt,
    toolMutations: [{ path: toolCreated, kind: 'created' }],
  });
  assert.deepEqual(
    artifacts.map((a) => [a.relativePath, a.kind, a.source]),
    [['daily.md', 'created', 'tool'], ['extra.csv', 'created', 'mtime']],
  );

  // Retention: union rule (prune only when BOTH rank >= count AND age > days) + active protection + disk cap.
  const now = Date.parse('2026-06-01T00:00:00Z');
  const dayMs = 86_400_000;
  const runs = [];
  // 1 active run (very old timestamp, must NEVER be pruned)
  const activeDir = ensurePlanRunDirectories(planId, 'run-active', { root }).runDir;
  fs.writeFileSync(path.join(activeDir, 'report.md'), 'active');
  runs.push({ id: 'run-active', status: 'running', finishedAt: now - 365 * dayMs });

  // 4 finished runs:
  // - run-new-1, run-new-2: within retentionCount=2 (keep even if old)
  // - run-recent-3: rank 2 (>= 2) but age 10d (<= 30d) -> kept by union rule!
  // - run-old-4: rank 3 (>= 2) AND age 60d (> 30d) -> PRUNED!
  const finishedSpecs = [
    ['run-new-1', now - 1 * dayMs, 1024],
    ['run-new-2', now - 40 * dayMs, 1024],
    ['run-recent-3', now - 10 * dayMs, 1024],
    ['run-old-4', now - 60 * dayMs, 1024],
  ];
  for (const [id, at, bytes] of finishedSpecs) {
    const d = ensurePlanRunDirectories(planId, id, { root }).runDir;
    fs.writeFileSync(path.join(d, 'report.md'), 'x'.repeat(bytes));
    runs.push({ id, status: 'succeeded', finishedAt: at });
  }
  // Also include earlier 'run-1' as very old finished run -> PRUNED!
  runs.push({ id: 'run-1', status: 'succeeded', finishedAt: now - 120 * dayMs });

  const pruned1 = prunePlanRunDirectories({
    planId,
    runs,
    retentionCount: 2,
    retentionDays: 30,
    retentionMaxMb: 512,
    now,
    root,
  });
  // Sorted newest->oldest: run-new-1 (rank 0, 1d), run-recent-3 (rank 1, 10d),
  // run-new-2 (rank 2, 40d -> BOTH overCount & overAge -> pruned!), run-old-4 (rank 3, 60d -> pruned!), run-1 (rank 4, 120d -> pruned!)
  assert.deepEqual(pruned1.prunedRunIds.sort(), ['run-1', 'run-new-2', 'run-old-4']);
  assert.ok(fs.existsSync(activeDir));
  assert.ok(fs.existsSync(sentinel)); // Symlink target outside root untouched!

  // Disk cap safety valve: create two 1.2 MiB recent runs with 1 MiB cap -> older pruned, newest kept.
  const big1 = ensurePlanRunDirectories(planId, 'run-big-old', { root }).runDir;
  const big2 = ensurePlanRunDirectories(planId, 'run-big-new', { root }).runDir;
  fs.writeFileSync(path.join(big1, 'report.md'), Buffer.alloc(1_200_000, 65));
  fs.writeFileSync(path.join(big2, 'report.md'), Buffer.alloc(1_200_000, 66));
  const pruned2 = prunePlanRunDirectories({
    planId,
    runs: [
      { id: 'run-active', status: 'running', finishedAt: now - 365 * dayMs },
      { id: 'run-big-new', status: 'succeeded', finishedAt: now },
      { id: 'run-big-old', status: 'succeeded', finishedAt: now - 1000 },
      { id: 'run-new-1', status: 'succeeded', finishedAt: now - 2000 },
      { id: 'run-recent-3', status: 'succeeded', finishedAt: now - 3000 },
    ],
    retentionCount: 30,
    retentionDays: 90,
    retentionMaxMb: 1,
    now,
    root,
  });
  assert.ok(pruned2.prunedRunIds.includes('run-big-old'));
  assert.ok(pruned2.diskCapPrunedIds.includes('run-big-old'));
  assert.equal(pruned2.diskCapOverride?.triggered, true);
  assert.equal(pruned2.diskCapOverride?.reason, 'disk_cap_override');
  assert.ok(!pruned2.prunedRunIds.includes('run-big-new'));
  assert.ok(fs.existsSync(big2));
  assert.ok(fs.existsSync(activeDir));
  const newestMeta = readRunMeta(planId, 'run-big-new', { root });
  assert.equal(newestMeta?.retentionOverride?.reason, 'disk_cap_override');
  assert.ok(newestMeta?.retentionOverride?.prunedRunIds.includes('run-big-old'));
});

test('scheduler notifies user when emergency disk-cap override evicts runs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-disk-notify-'));
  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => { studio.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const store = new PlanStore(studio, { storageRoot: dir });
  const planId = store.save({
    name: 'Heavy Output Plan',
    projectCwd: null,
    prompt: 'Produce big files',
    schedule: DAILY,
    retentionCount: 30,
    retentionDays: 90,
    retentionMaxMb: 16,
  }, START);

  // Seed one prior finished run taking ~12 MiB.
  const oldRunId = store.runNow(planId, START + 1000);
  store.claim(START + 1000);
  const oldDir = ensurePlanRunDirectories(planId, oldRunId, { root: dir }).runDir;
  fs.writeFileSync(path.join(oldDir, 'report.md'), Buffer.alloc(12 * 1024 * 1024, 65));
  store.finish(oldRunId, 'succeeded', 'old', START + 2000, { runDir: oldDir });

  // Second run adds ~8 MiB (> 16 MiB total cap), triggering emergency override & user notification.
  const notices = [];
  const newRunId = store.runNow(planId, START + 3000);
  const scheduler = new PlanScheduler({
    store,
    now: () => START + 4000,
    notifyUser: (notice) => notices.push(notice),
    execute: async (run) => {
      const runDir = ensurePlanRunDirectories(planId, run.id, { root: dir }).runDir;
      fs.writeFileSync(path.join(runDir, 'report.md'), Buffer.alloc(8 * 1024 * 1024, 66));
      writeRunDeliverables(runDir, { report: 'new', meta: { runId: run.id } });
      fs.writeFileSync(path.join(runDir, 'files', 'blob.bin'), Buffer.alloc(8 * 1024 * 1024, 67));
      return { status: 'succeeded', detail: 'new', runDir };
    },
  });
  scheduler.start();
  await scheduler.active.done;
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'retention_disk_cap_override');
  assert.equal(notices[0].override.reason, 'disk_cap_override');
  assert.deepEqual(notices[0].override.prunedRunIds, [oldRunId]);
  assert.equal(fs.existsSync(oldDir), false);
  assert.equal(readRunMeta(planId, newRunId, { root: dir })?.retentionOverride?.reason, 'disk_cap_override');
  await scheduler.stop();
});

test('v39 self-healing migration repairs a user_version=38 database missing plans v36-v38 columns', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-plan-v39-heal-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  const wsA = path.join(dir, 'proj-a');
  fs.mkdirSync(wsA, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const seed = createStudioDatabase(dbPath);
  seed.upsertWorkspace({ cwd: wsA, name: 'ProjA' });
  seed.close();

  // Simulate a v38 dev DB from another branch whose plans/plan_runs lack v36-v38 columns.
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE IF EXISTS weave_plan_run_actions;
    DROP TABLE IF EXISTS weave_plan_runs;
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
    INSERT INTO weave_plans(id, project_cwd, workspace, workdir, name, prompt, schedule, status, next_at)
    VALUES ('p-heal', '${wsA.replace(/'/g, "''")}', '${wsA.replace(/'/g, "''")}', '${wsA.replace(/'/g, "''")}', 'Dev Plan', 'Run check', '${JSON.stringify(DAILY)}', 'active', ${START});
    PRAGMA user_version = 38;
    PRAGMA foreign_keys = ON;
  `);
  raw.close();

  const healed = createStudioDatabase(dbPath);
  t.after(() => healed.close());
  assert.equal(Number(healed.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  const store = new PlanStore(healed, { storageRoot: dir });
  const plans = store.listPlans();
  assert.equal(plans.length, 1);
  assert.equal(plans[0].id, 'p-heal');
  assert.equal(plans[0].riskAckFingerprint, '');
  const runCols = new Set(healed.db.prepare('PRAGMA table_info(weave_plan_runs)').all().map((r) => r.name));
  assert.ok(runCols.has('needs_review_lock'));
  assert.ok(runCols.has('policy_blocked_count'));
  const actionCols = new Set(healed.db.prepare('PRAGMA table_info(weave_plan_run_actions)').all().map((r) => r.name));
  assert.ok(actionCols.has('target'));
  assert.ok(actionCols.has('conversation_id'));
});
