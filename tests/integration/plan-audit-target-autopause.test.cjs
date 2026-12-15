const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const {
  SCHEMA_VERSION,
  createStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const {
  CONSECUTIVE_FAILURE_AUTO_PAUSE_THRESHOLD,
  PlanStore,
} = require('../../electron/main/domains/plans/plan-store.cjs');
const { PlanScheduler } = require('../../electron/main/domains/plans/scheduler.cjs');
const {
  beginPlanActionAudit,
  completePlanActionAudit,
  extractRedactedActionTarget,
  extractRegisteredDomain,
  listPlanRunActions,
  pruneExpiredPlanRunActions,
  recordBlockedPlanAction,
  redactPathPrefix,
} = require('../../electron/main/domains/plans/plan-action-audit.cjs');
const { ensurePlanRunDirectories, writeRunDeliverables } = require('../../electron/main/domains/plans/plan-storage.cjs');

const DAILY = { kind: 'daily', time: '09:00', zone: 'UTC' };
const START = Date.parse('2026-01-01T00:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

test('v37 to v38 migration adds plan_runs.policy_blocked_count and plan_run_actions.target without data loss', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-v38-mig-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const init = createStudioDatabase(dbPath);
  init.close();

  const raw = new DatabaseSync(dbPath);
  raw.exec(`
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
      due_at INTEGER NOT NULL, queued_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
      status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_review')),
      stop_reason TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '',
      report_summary TEXT NOT NULL DEFAULT '', config_snapshot TEXT NOT NULL DEFAULT '',
      artifacts TEXT NOT NULL DEFAULT '[]', model_ref TEXT NOT NULL DEFAULT '',
      run_dir TEXT NOT NULL DEFAULT '', legacy INTEGER NOT NULL DEFAULT 0,
      needs_review_lock INTEGER NOT NULL DEFAULT 0, session_id TEXT
    );
    CREATE TABLE weave_plan_run_actions (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES weave_plan_runs(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL DEFAULT '',
      tool_call_id TEXT NOT NULL DEFAULT '',
      tool_name TEXT NOT NULL,
      category TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('pending', 'succeeded', 'failed', 'blocked', 'unknown')),
      settlement_interrupted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL, finished_at INTEGER, detail TEXT NOT NULL DEFAULT ''
    );
    INSERT INTO weave_plan_runs(id, name, prompt, trigger, due_at, queued_at, status)
    VALUES ('run-v37-1', 'Old Run', 'Check', 'scheduled', 1767258000000, 1767258000000, 'succeeded');
    INSERT INTO weave_plan_run_actions(id, run_id, tool_call_id, tool_name, category, status, created_at)
    VALUES ('act-v37-1', 'run-v37-1', 'call-1', 'mcp_slack_post_message', 'messaging', 'blocked', 1767258001000);
    PRAGMA user_version = 37;
    PRAGMA foreign_keys = ON;
  `);
  raw.close();

  const studio = createStudioDatabase(dbPath);
  t.after(() => studio.close());

  assert.equal(Number(studio.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.deepEqual(studio.db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(studio.db.prepare("SELECT policy_blocked_count FROM weave_plan_runs WHERE id = 'run-v37-1'").get().policy_blocked_count, 0);
  assert.equal(studio.db.prepare("SELECT target FROM weave_plan_run_actions WHERE id = 'act-v37-1'").get().target, '');
});

test('target redaction extracts registered eTLD+1 domains, masks emails, and redacts pathPrefix without leaking usernames or query secrets', () => {
  assert.equal(extractRegisteredDomain('hooks.api.slack.com'), 'slack.com');
  assert.equal(extractRegisteredDomain('api.mail.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(extractRegisteredDomain('sub.corp.com.cn:8443'), 'corp.com.cn');
  assert.equal(extractRegisteredDomain('127.0.0.1:3000'), '127.0.0.1');

  const opts = {
    homeDir: '/Users/alice',
    workdir: '/Users/alice/projects/secret-app',
    outputDir: '/Users/alice/.pi-studio/data/plans/p1/runs/r1/files',
  };

  assert.equal(
    extractRedactedActionTarget({
      name: 'browser_open',
      arguments: { url: 'https://user:pass@api.v2.github.com/repos/org/priv?token=ghp_12345' },
    }, opts),
    'domain:github.com',
  );
  assert.equal(
    extractRedactedActionTarget({
      name: 'mcp_mail_send_email',
      arguments: { to: 'bob.private@eu.corp.co.uk', subject: 'Report' },
    }, opts),
    'email:*@corp.co.uk',
  );
  assert.equal(
    extractRedactedActionTarget({
      name: 'bash',
      arguments: { command: 'curl -X POST https://hooks.notify.example.com.cn/v1/send?key=secret -d "{}"' },
    }, opts),
    'domain:example.com.cn',
  );
  assert.equal(
    redactPathPrefix('/Users/alice/Documents/finance/2026/q1.xlsx', opts),
    '~/Documents/finance/…',
  );
  assert.equal(
    redactPathPrefix('/Users/alice/projects/secret-app/.env', opts),
    '<workdir>/<redacted>',
  );
  assert.equal(
    extractRedactedActionTarget({
      name: 'write',
      arguments: { path: '/Users/alice/.pi-studio/data/plans/p1/runs/r1/files/draft-message.md' },
    }, opts),
    'path:<output>/draft-message.md',
  );
});

test('30-day action audit retention prunes old terminal rows while preserving recent, active-run, and unverified unknown rows', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-prune-actions-'));
  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => { studio.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const store = new PlanStore(studio, { storageRoot: dir });
  const planId = store.save({ name: 'Retention Plan', projectCwd: null, prompt: 'Run', schedule: DAILY }, START);

  const oldRunId = store.runNow(planId, START);
  store.claim(START);
  const oldTs = START;
  const aOldDone = beginPlanActionAudit(studio, {
    runId: oldRunId, toolCallId: 'c1', toolName: 'mcp_crm_update', category: 'external_write', target: 'domain:crm.example.com', now: oldTs,
  });
  completePlanActionAudit(studio, { runId: oldRunId, toolCallId: 'c1', status: 'succeeded', now: oldTs + 100 });
  recordBlockedPlanAction(studio, {
    runId: oldRunId, toolCallId: 'c2', toolName: 'mcp_slack_send', category: 'messaging', target: 'channel:#ops', now: oldTs + 200,
  });
  // An old unknown action on a needs_review run must NOT be pruned!
  beginPlanActionAudit(studio, {
    runId: oldRunId, toolCallId: 'c3', toolName: 'mcp_crm_update', category: 'external_write', target: 'domain:crm.example.com', now: oldTs + 300,
  });
  completePlanActionAudit(studio, { runId: oldRunId, toolCallId: 'c3', interrupted: true, now: oldTs + 400 });
  store.finish(oldRunId, 'needs_review', 'Review needed', oldTs + 500);

  // Recent run (10 days ago) and active running run (40 days ago): neither may be pruned.
  const now = START + 45 * DAY_MS;
  const recentRunId = store.runNow(planId, now - 10 * DAY_MS);
  store.claim(now - 10 * DAY_MS);
  recordBlockedPlanAction(studio, {
    runId: recentRunId, toolCallId: 'c-recent', toolName: 'mcp_slack_send', category: 'messaging', now: now - 10 * DAY_MS,
  });
  store.finish(recentRunId, 'succeeded', 'ok', now - 10 * DAY_MS + 1000);

  const activeRunId = store.runNow(planId, START);
  store.claim(START);
  recordBlockedPlanAction(studio, {
    runId: activeRunId, toolCallId: 'c-active', toolName: 'mcp_slack_send', category: 'messaging', now: START,
  });

  const pruned = pruneExpiredPlanRunActions(studio, { retentionDays: 30, now });
  assert.equal(pruned.deletedCount, 2); // c1 (succeeded) + c2 (blocked) from oldRunId

  const remainingOld = listPlanRunActions(studio, oldRunId);
  assert.equal(remainingOld.length, 1);
  assert.equal(remainingOld[0].toolCallId, 'c3');
  assert.equal(remainingOld[0].status, 'unknown');
  assert.equal(listPlanRunActions(studio, recentRunId).length, 1);
  assert.equal(listPlanRunActions(studio, activeRunId).length, 1);
  assert.ok(aOldDone.id);
});

test('independent policy_blocked_count, runDetails, and 3-consecutive-failure auto-pause with desktop notification work end-to-end', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plan-autopause-'));
  const storageRoot = path.join(dir, 'studio-root');
  fs.mkdirSync(storageRoot, { recursive: true });
  const studio = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => { studio.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const store = new PlanStore(studio, { storageRoot });
  const planId = store.save({
    name: 'Monitor Plan',
    projectCwd: null,
    prompt: 'Check health',
    schedule: { kind: 'interval', minutes: 10, zone: 'UTC' },
  }, START);

  // 1) policy_blocked_count increments independently of run status and consecutive_failures.
  const okRunId = store.runNow(planId, START + 1000);
  store.claim(START + 1000);
  recordBlockedPlanAction(studio, {
    runId: okRunId, toolCallId: 'b1', toolName: 'mcp_slack_send_message', category: 'messaging', target: 'channel:#alerts', detail: 'allowlist',
  });
  recordBlockedPlanAction(studio, {
    runId: okRunId, toolCallId: 'b2', toolName: 'read', category: 'local_read', target: 'path:<workdir>/<redacted>', detail: 'sensitive blacklist',
  });
  const dirs = ensurePlanRunDirectories(planId, okRunId, { root: storageRoot });
  writeRunDeliverables(dirs.runDir, {
    report: '# Full Markdown Report\n\nAll checks ok.',
    meta: { version: 1, runId: okRunId, policyBlockedCount: 2 },
  });
  store.finish(okRunId, 'succeeded', 'Summary', START + 2000, { runDir: dirs.runDir });

  const details = store.runDetails(okRunId);
  assert.equal(details.run.status, 'succeeded');
  assert.equal(details.run.policyBlockedCount, 2);
  assert.equal(details.report, '# Full Markdown Report\n\nAll checks ok.');
  assert.equal(details.meta?.policyBlockedCount, 2);
  assert.equal(details.actions.length, 2);
  assert.equal(details.actions[0].target, 'channel:#alerts');
  assert.equal(details.actions[1].target, 'path:<workdir>/<redacted>');

  // 2) 3 consecutive failures trigger auto-pause + desktop notification (while needs_review does not reset count).
  assert.equal(CONSECUTIVE_FAILURE_AUTO_PAUSE_THRESHOLD, 3);
  const notifications = [];
  let now = START + 10_000;
  let nextOutcome = { status: 'failed', detail: 'upstream 500' };
  const scheduler = new PlanScheduler({
    store,
    execute: async () => nextOutcome,
    notifyUser: (payload) => notifications.push(payload),
    now: () => now,
    setTimer: () => null,
    clearTimer: () => {},
  });
  scheduler.start();

  // Failure #1
  store.runNow(planId, now);
  scheduler.tick();
  await scheduler.active?.done;
  assert.equal(store.listPlans()[0].consecutiveFailures, 1);
  assert.equal(store.listPlans()[0].status, 'active');

  // Failure #2
  now += 5000;
  store.runNow(planId, now);
  scheduler.tick();
  await scheduler.active?.done;
  assert.equal(store.listPlans()[0].consecutiveFailures, 2);
  assert.equal(store.listPlans()[0].status, 'active');

  // Intervening `needs_review` neither resets nor increments consecutive_failures
  now += 5000;
  nextOutcome = { status: 'needs_review', detail: 'review action' };
  store.runNow(planId, now);
  scheduler.tick();
  await scheduler.active?.done;
  assert.equal(store.listPlans()[0].consecutiveFailures, 2);
  assert.equal(store.listPlans()[0].status, 'active');

  // Failure #3 -> auto-pause + desktop notification!
  now += 5000;
  nextOutcome = { status: 'failed', detail: 'upstream 503' };
  store.runNow(planId, now);
  scheduler.tick();
  await scheduler.active?.done;
  await scheduler.stop();

  const pausedPlan = store.listPlans()[0];
  assert.equal(pausedPlan.consecutiveFailures, 3);
  assert.equal(pausedPlan.status, 'paused');
  assert.equal(pausedPlan.nextAt, null);
  assert.match(pausedPlan.pauseReason, /连续失败 3 次/);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].kind, 'plan_auto_paused_failures');
  assert.equal(notifications[0].consecutiveFailures, 3);

  // Manual resume resets consecutive_failures to 0 and reactivates the plan.
  store.setPaused(planId, false, now + 1000);
  const resumed = store.listPlans()[0];
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.consecutiveFailures, 0);
  assert.equal(resumed.pauseReason, '');
});
