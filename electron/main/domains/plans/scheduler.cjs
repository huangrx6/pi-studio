const fs = require('node:fs');
const { PlanStore } = require('./plan-store.cjs');
const {
  isPlanRunLockedForReview,
  pruneExpiredPlanRunActions,
  reconcileInterruptedPlanRuns,
} = require('./plan-action-audit.cjs');
const { verifyPlanRiskAcknowledgment } = require('./plan-risk-fingerprint.cjs');
const {
  isManagedPlanPath,
  prunePlanRunDirectories,
} = require('./plan-storage.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getWindow } = require('../../core/state.cjs');

const RUN_LIMIT_MS = 60 * 60 * 1000;
const TIMEOUT_REASON = '运行超过 60 分钟，已停止';
const MAX_DELAY = 2 ** 31 - 1;

function logPlanWarn(event, message, error, ctx) {
  try {
    require('../logs/app-logger.cjs').getAppLogger().warn('plans', event, message, {
      ...(ctx ? { ctx } : {}),
      err: error,
    });
  } catch { /* best effort */ }
}

function defaultNotifyUser(payload) {
  try {
    const notifications = require('../notifications/index.cjs');
    if (notifications && typeof notifications.notifyPlanEvent === 'function') {
      notifications.notifyPlanEvent(payload);
      return;
    }
  } catch {
    // Fallback to direct Electron notification in isolated test environments.
  }
  try {
    const { Notification } = require('electron');
    if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
      new Notification({ title: payload?.title, body: payload?.body }).show();
    }
  } catch {
    // Non-Electron test environment or notification unavailable.
  }
}

class PlanScheduler {
  constructor({ store, execute, notify = () => {}, notifyUser = defaultNotifyUser, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { store, execute, notify, notifyUser, now, setTimer, clearTimer });
    this.started = false;
    this.holds = 0;
    this.alarm = null;
    this.active = null;
  }

  start() {
    if (this.store?.studio) {
      try {
        reconcileInterruptedPlanRuns(this.store.studio, { now: this.now() });
        pruneExpiredPlanRunActions(this.store.studio, { now: this.now() });
      } catch (error) {
        logPlanWarn('plans.startup_reconcile_failed', 'Failed to reconcile interrupted plan runs on scheduler start', error);
      }
    }
    this.started = true;
    this.tick();
  }

  arm(delay) {
    this.alarm = this.setTimer(() => this.tick(), Math.max(0, Math.min(MAX_DELAY, delay)));
    this.alarm?.unref?.();
  }

  tick() {
    this.clearTimer(this.alarm);
    this.alarm = null;
    if (!this.started) return;
    try {
      const now = this.now();
      if (this.store.collectDue(now)) this.notify();
      if (!this.active && !this.holds) {
        const run = this.store.claim(now);
        if (run) this.launch(run);
      }
      if (this.active && !this.active.controller.signal.aborted && this.active.deadline <= now) {
        this.cancel(this.active.id, TIMEOUT_REASON);
      }
      const deadline = this.active && !this.active.controller.signal.aborted ? this.active.deadline : Infinity;
      const next = Math.min(this.store.nextAlarm() ?? Infinity, deadline);
      if (Number.isFinite(next)) this.arm(next - this.now());
    } catch (error) {
      try {
        require('../logs/app-logger.cjs').getAppLogger().error('plans', 'plans.scheduler_state_read_failed', 'Unable to read plan scheduler state', { err: error });
      } catch { /* best effort */ }
      this.arm(30000);
    }
  }

  launch(run) {
    const workdir = run.workdir || run.workspace;
    const storageOptions = typeof this.store.storageOptions === 'function' ? this.store.storageOptions() : undefined;
    if (run.trigger === 'scheduled' && run.plan_id && this.store?.db) {
      const plan = this.store.db.prepare('SELECT * FROM plans WHERE id = ?').get(run.plan_id);
      if (plan) {
        const riskOptions = typeof this.store.riskOptions === 'function'
          ? this.store.riskOptions()
          : { storageOptions };
        const verification = verifyPlanRiskAcknowledgment(plan, riskOptions);
        if (verification.needsConfirmation) {
          if (typeof this.store.markNeedsConfirmation === 'function') {
            this.store.markNeedsConfirmation(run.plan_id, verification.reason, this.now());
          }
          this.store.finish(run.id, 'cancelled', verification.reason, this.now());
          this.notifyUser({
            kind: 'plan_needs_confirmation',
            planId: run.plan_id,
            planName: run.name,
            title: `计划「${run.name}」需要重新确认风险`,
            body: verification.reason,
          });
          this.notify();
          this.tick();
          return;
        }
      }
    }
    if (workdir && !isManagedPlanPath(workdir, storageOptions)) {
      const stat = fs.statSync(workdir, { throwIfNoEntry: false });
      if (!stat?.isDirectory()) {
        const reason = '工作目录不存在，计划已自动暂停，请重新指定工作目录后恢复';
        if (run.plan_id && typeof this.store.pauseForMissingWorkdir === 'function') {
          this.store.pauseForMissingWorkdir(run.plan_id, reason, this.now());
        }
        this.store.finish(run.id, 'failed', reason, this.now());
        this.notify();
        this.tick();
        return;
      }
    }
    const controller = new AbortController();
    if (run.stop_reason) controller.abort(new Error(run.stop_reason));
    const active = {
      id: run.id,
      planId: run.plan_id || null,
      workspace: run.workspace,
      projectCwd: run.project_cwd ?? null,
      workdir,
      deadline: run.started_at + RUN_LIMIT_MS,
      controller,
    };
    this.active = active;
    active.done = Promise.resolve().then(async () => {
      let status, detail, extras;
      try {
        const outcome = await this.execute(run, {
          signal: controller.signal,
          bindSession: id => this.store.bindSession(run.id, id),
        });
        status = outcome.status;
        detail = outcome.detail;
        extras = outcome;
        if (status === 'cancelled' && controller.signal.aborted) {
          detail = controller.signal.reason.message;
          if (detail === TIMEOUT_REASON) status = 'failed';
        }
      } catch (error) {
        const reason = controller.signal.reason?.message;
        status = reason && reason !== TIMEOUT_REASON ? 'cancelled' : 'failed';
        detail = reason || error?.message || '计划执行失败';
      }
      if (this.store?.studio && isPlanRunLockedForReview(this.store.studio, run.id) && status !== 'needs_review') {
        status = 'needs_review';
        if (!detail) detail = '本次运行存在未确认或恢复中断的外部动作，请人工核对后决定是否重新执行';
      }
      const finishResult = this.store.finish(run.id, status, detail, this.now(), extras);
      if (finishResult?.autoPaused) {
        this.notifyUser({
          kind: 'plan_auto_paused_failures',
          planId: run.plan_id,
          planName: run.name,
          consecutiveFailures: finishResult.consecutiveFailures,
          title: `计划「${run.name}」已自动暂停`,
          body: finishResult.pauseReason || `连续失败 ${finishResult.consecutiveFailures} 次，计划已自动暂停，请检查配置或运行记录后手动恢复。`,
        });
      }
      if (this.store?.studio) {
        try {
          pruneExpiredPlanRunActions(this.store.studio, { now: this.now() });
        } catch (actionPruneError) {
          logPlanWarn('plans.action_audit_prune_failed', 'Failed to prune expired plan action audit rows', actionPruneError, {
            planId: String(run?.plan_id ?? ''),
            runId: String(run?.id ?? ''),
          });
        }
      }
      if (run.plan_id) {
        try {
          const plan = this.store.db.prepare(
            'SELECT retention_count, retention_days, retention_max_mb FROM plans WHERE id = ?',
          ).get(run.plan_id);
          if (plan) {
            const pruned = prunePlanRunDirectories({
              planId: run.plan_id,
              runs: this.store.runsForRetention(run.plan_id),
              retentionCount: plan.retention_count,
              retentionDays: plan.retention_days,
              retentionMaxMb: plan.retention_max_mb,
              now: this.now(),
              recordMetaRunDir: extras?.runDir || '',
              ...(storageOptions || {}),
            });
            if (pruned.prunedRunIds.length) this.store.clearPrunedRunDirs(pruned.prunedRunIds);
            if (pruned.diskCapOverride?.triggered) {
              this.notifyUser({
                kind: 'retention_disk_cap_override',
                planId: run.plan_id,
                planName: run.name,
                title: `计划「${run.name}」触发磁盘上限应急清理`,
                body: `因运行产物目录超过 ${pruned.diskCapOverride.maxMb} MiB 上限，已按应急覆盖策略提前清理 ${pruned.diskCapOverride.prunedRunIds.length} 条较早运行目录（列表记录仍保留）。`,
                override: pruned.diskCapOverride,
              });
            }
          }
        } catch (pruneError) {
          logPlanWarn('plans.run_dir_prune_failed', 'Failed to prune expired plan run directories', pruneError, {
            planId: String(run?.plan_id ?? ''),
            runId: String(run?.id ?? ''),
          });
        }
      }
    }).then(() => {
      this.active = null;
      this.notify();
      this.tick();
    }).catch(error => {
      this.active = null;
      this.clearTimer(this.alarm);
      this.alarm = null;
      try {
        require('../logs/app-logger.cjs').getAppLogger().error('plans', 'plans.run_result_save_failed', 'Unable to save plan run result', {
          ctx: { planId: String(run?.plan_id ?? ''), runId: String(run?.id ?? '') },
          err: error,
        });
      } catch { /* best effort */ }
      if (this.started) this.arm(30000);
    });
    this.notify();
  }

  cancel(id, reason = '用户已停止执行') {
    this.store.requestStop(id, reason, this.now());
    if (this.active?.id === id) this.active.controller.abort(new Error(reason));
    this.notify();
  }

  async removingWorkspace(cwd, remove) {
    this.holds++;
    try {
      if (this.active && (this.active.projectCwd === cwd || this.active.workspace === cwd || this.active.workdir === cwd)) {
        this.cancel(this.active.id, '项目已移除');
        await this.active.done;
      }
      return await remove();
    } finally {
      this.holds--;
      this.notify();
      this.tick();
    }
  }

  async stop() {
    this.started = false;
    this.clearTimer(this.alarm);
    this.alarm = null;
    if (this.active) {
      this.cancel(this.active.id, '应用已退出，本次运行已停止');
      await this.active.done;
    }
  }
}

let scheduler, monitor, resume;
function startPlanScheduler(powerMonitor) {
  if (scheduler) return;
  const { executePlanRun } = require('./plan-run.cjs');
  let changePending = false;
  scheduler = new PlanScheduler({
    store: new PlanStore(getStudioDatabase()), execute: executePlanRun,
    notify() {
      if (changePending) return;
      changePending = true;
      queueMicrotask(() => {
        changePending = false;
        const win = getWindow();
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('pi:plans-changed');
      });
    },
  });
  monitor = powerMonitor;
  resume = () => scheduler?.tick();
  monitor.on('resume', resume);
  scheduler.start();
}

function planScheduler() {
  if (!scheduler?.started) throw new Error('计划服务尚未就绪');
  return scheduler;
}

async function stopPlanScheduler() {
  monitor?.removeListener('resume', resume);
  monitor = resume = undefined;
  const current = scheduler;
  scheduler = undefined;
  await current?.stop();
}

module.exports = { PlanScheduler, planScheduler, startPlanScheduler, stopPlanScheduler };
