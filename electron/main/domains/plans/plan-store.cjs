const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { normalizeSchedule, occurrence, pastEndDate } = require('./plan-schedule.cjs');
const { normalizePlanPermissionPolicy } = require('./plan-permission-policy.cjs');
const {
  RISK_POLICY_VERSION,
  computePlanRiskFingerprint,
  verifyPlanRiskAcknowledgment,
} = require('./plan-risk-fingerprint.cjs');
const { readPlanFileSafely, validatePlanReadRoots } = require('./plan-path-boundary.cjs');
const { listPlanRunActions } = require('./plan-action-audit.cjs');
const {
  DEFAULT_RETENTION_COUNT,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_RETENTION_MAX_MB,
  assertSafePlanEntityId,
  ensurePlanWorkdir,
  isManagedPlanPath,
  managedPlanWorkdirPath,
  resolveManagedRunDir,
  summarizeReport,
} = require('./plan-storage.cjs');

/** Grace window before a scheduled slot is treated as a misfire under `skip` policy. */
const MISFIRE_GRACE_MS = 5 * 60_000;
const CONSECUTIVE_FAILURE_AUTO_PAUSE_THRESHOLD = 3;
const VALID_MISFIRE_POLICIES = new Set(['coalesce', 'skip']);

function requiredText(value, max, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new Error(`${label}须为 1 至 ${max} 个字符`);
  return text;
}

function parseJson(raw, fallback) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw); }
  catch { return fallback; }
}

function normalizePositiveInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new Error(`数值须在 ${min} 至 ${max} 之间`);
  }
  return num;
}

function normalizeOptionalAbsoluteDir(value, label) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new Error(`${label}必须是绝对路径`);
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (!path.isAbsolute(trimmed)) throw new Error(`${label}必须是绝对路径`);
  return path.resolve(trimmed);
}

function normalizeReadRoots(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('额外可读目录必须是路径列表');
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const dir = normalizeOptionalAbsoluteDir(item, '额外可读目录');
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    result.push(dir);
    if (result.length >= 32) break;
  }
  return result;
}

function normalizePermissionPolicy(value, context = {}) {
  if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) {
    throw new Error('计划权限配置无效');
  }
  const normalized = normalizePlanPermissionPolicy(value, context);
  return {
    mode: normalized.mode,
    allow: normalized.allow,
    draftFallback: normalized.draftFallback,
    allowUnmanagedReadWithShell: normalized.allowUnmanagedReadWithShell,
  };
}

function futureTime(rule, now) {
  const at = occurrence(rule, now);
  if (at === null) throw new Error('这个安排没有未来的执行时间，请调整日期或时间');
  return at;
}

function directoryExists(dir) {
  if (typeof dir !== 'string' || !dir) return false;
  const stat = fs.statSync(dir, { throwIfNoEntry: false });
  return Boolean(stat?.isDirectory());
}

function mapPlanRow(row, options = {}) {
  const mapped = {
    id: row.id,
    projectCwd: row.projectCwd ?? null,
    workspace: row.workspace || row.projectCwd || row.workdir || '',
    workdir: row.workdir || row.workspace || '',
    outputDir: row.outputDir || '',
    readRoots: parseJson(row.readRoots, []),
    name: row.name,
    prompt: row.prompt,
    schedule: parseJson(row.schedule, null),
    misfirePolicy: row.misfirePolicy || 'coalesce',
    permissionPolicy: parseJson(row.permissionPolicy, { mode: 'safe' }),
    modelRef: row.modelRef || '',
    status: row.status,
    nextAt: row.nextAt ?? null,
    consecutiveFailures: Number(row.consecutiveFailures) || 0,
    pauseReason: row.pauseReason || '',
    riskAckFingerprint: row.riskAckFingerprint || '',
    riskAckAt: row.riskAckAt ?? null,
    riskPolicyVersion: Number(row.riskPolicyVersion) || 0,
    retentionCount: Number(row.retentionCount) || DEFAULT_RETENTION_COUNT,
    retentionDays: Number(row.retentionDays) || DEFAULT_RETENTION_DAYS,
    retentionMaxMb: Number(row.retentionMaxMb) || DEFAULT_RETENTION_MAX_MB,
    activeRunId: row.activeRunId ?? null,
    runStatus: row.runStatus ?? null,
  };
  const verification = verifyPlanRiskAcknowledgment(mapped, options);
  return {
    ...mapped,
    riskFingerprint: verification.expectedFingerprint,
    needsConfirmation: mapped.status === 'needs_confirmation' || verification.needsConfirmation,
  };
}

function mapRunRow(row) {
  const legacy = Boolean(row.legacy);
  return {
    id: row.id,
    planId: row.planId ?? null,
    projectCwd: row.projectCwd ?? null,
    workspace: row.workspace || row.projectCwd || row.workdir || '',
    workdir: row.workdir || row.workspace || '',
    outputDir: row.outputDir || '',
    name: row.name,
    prompt: row.prompt || '',
    trigger: row.trigger,
    dueAt: row.dueAt,
    queuedAt: row.queuedAt,
    startedAt: row.startedAt ?? null,
    finishedAt: row.finishedAt ?? null,
    status: row.status,
    detail: row.detail || '',
    reportSummary: row.reportSummary || '',
    configSnapshot: legacy || !row.configSnapshot ? null : parseJson(row.configSnapshot, null),
    artifacts: parseJson(row.artifacts, []),
    modelRef: row.modelRef || '',
    runDir: row.runDir || '',
    legacy,
    needsReviewLock: Boolean(row.needsReviewLock),
    policyBlockedCount: Number(row.policyBlockedCount) || 0,
    sessionId: row.sessionId ?? null,
  };
}

class PlanStore {
  constructor(studio, options = {}) {
    this.studio = studio;
    this.db = studio.db;
    this.storageRoot = options.storageRoot;
    this.policyVersion = Number(options.policyVersion) || RISK_POLICY_VERSION;
  }

  storageOptions() {
    return this.storageRoot ? { root: this.storageRoot } : undefined;
  }

  riskOptions() {
    return {
      policyVersion: this.policyVersion,
      storageOptions: this.storageOptions(),
    };
  }

  plan(id) {
    const plan = this.db.prepare('SELECT * FROM weave_plans WHERE id = ?').get(id);
    if (!plan) throw new Error('计划已不存在');
    return plan;
  }

  preview(input, id, now) {
    const rule = normalizeSchedule(input);
    if (id) {
      const plan = this.plan(id);
      if (plan.status !== 'paused' && plan.schedule === JSON.stringify(rule)) return plan.next_at;
    }
    return occurrence(rule, now);
  }

  save(input, now) {
    const name = requiredText(input.name, 100, '计划名称');
    const prompt = requiredText(input.prompt, 32000, '执行指令');
    const rule = normalizeSchedule(input.schedule);
    const schedule = JSON.stringify(rule);
    const misfirePolicy = input.misfirePolicy === undefined
      ? undefined
      : VALID_MISFIRE_POLICIES.has(input.misfirePolicy)
        ? input.misfirePolicy
        : (() => { throw new Error('无效的错过执行策略'); })();

    return this.studio.transaction(() => {
      const existing = input.id ? this.plan(input.id) : null;
      const id = assertSafePlanEntityId(existing?.id || randomUUID(), ' ID');

      // Resolve optional project attribution (projectCwd).
      let projectCwd = null;
      if (input.projectCwd !== undefined) {
        if (input.projectCwd !== null && input.projectCwd !== '') {
          if (typeof input.projectCwd !== 'string' || !this.studio.getWorkspace(input.projectCwd)) {
            throw new Error('请选择已打开的项目');
          }
          projectCwd = input.projectCwd;
        }
      } else if (typeof input.workspace === 'string' && input.workspace.trim()) {
        const candidate = input.workspace.trim();
        if (!this.studio.getWorkspace(candidate)) {
          throw new Error('请选择已打开的项目');
        }
        projectCwd = candidate;
      } else if (existing && input.workspace === undefined && input.workdir === undefined) {
        projectCwd = existing.project_cwd ?? null;
      }

      // Resolve workdir: explicit workdir > projectCwd > managed per-plan workspace.
      let workdir = normalizeOptionalAbsoluteDir(input.workdir, '工作目录');
      if (workdir) {
        if (!isManagedPlanPath(workdir, this.storageOptions()) && !directoryExists(workdir)) {
          throw new Error('工作目录不存在，请重新选择');
        }
      } else if (projectCwd) {
        workdir = projectCwd;
      } else {
        workdir = ensurePlanWorkdir(id, this.storageOptions());
      }

      const outputDir = input.outputDir !== undefined
        ? normalizeOptionalAbsoluteDir(input.outputDir, '输出目录')
        : (existing?.output_dir || '');
      const normalizedReadRoots = input.readRoots !== undefined
        ? normalizeReadRoots(input.readRoots)
        : parseJson(existing?.read_roots, []);
      const readRootsCheck = validatePlanReadRoots(normalizedReadRoots, {
        storageOptions: this.storageOptions(),
      });
      if (!readRootsCheck.ok) {
        throw new Error(readRootsCheck.error);
      }
      const readRoots = JSON.stringify(normalizedReadRoots);
      const finalMisfire = misfirePolicy ?? existing?.misfire_policy ?? 'coalesce';
      const rawPermissionPolicy = input.permissionPolicy !== undefined
        ? input.permissionPolicy
        : parseJson(existing?.permission_policy, { mode: 'safe' });
      const normalizedPolicyObject = normalizePermissionPolicy(rawPermissionPolicy, {
        readRoots: normalizedReadRoots,
        storageOptions: this.storageOptions(),
      });
      const permissionPolicy = JSON.stringify(normalizedPolicyObject);
      const modelRef = input.modelRef !== undefined
        ? (typeof input.modelRef === 'string' ? input.modelRef.trim().slice(0, 200) : '')
        : (existing?.model_ref || '');
      const retentionCount = normalizePositiveInt(
        input.retentionCount,
        existing?.retention_count ?? DEFAULT_RETENTION_COUNT,
        1,
        1000,
      );
      const retentionDays = normalizePositiveInt(
        input.retentionDays,
        existing?.retention_days ?? DEFAULT_RETENTION_DAYS,
        1,
        3650,
      );
      const retentionMaxMb = normalizePositiveInt(
        input.retentionMaxMb,
        existing?.retention_max_mb ?? DEFAULT_RETENTION_MAX_MB,
        16,
        102_400,
      );

      const riskInfo = computePlanRiskFingerprint({
        projectCwd,
        workdir,
        outputDir,
        readRoots: normalizedReadRoots,
        prompt,
        modelRef,
        permissionPolicy: normalizedPolicyObject,
      }, this.riskOptions());

      let riskAckFingerprint = existing?.risk_ack_fingerprint || '';
      let riskAckAt = existing?.risk_ack_at ?? null;
      let riskPolicyVersion = Number(existing?.risk_policy_version) || 0;
      const explicitAckMatches = input.acknowledgeRisk === true
        || (typeof input.riskAckFingerprint === 'string' && input.riskAckFingerprint.trim() === riskInfo.fingerprint);
      if (explicitAckMatches) {
        riskAckFingerprint = riskInfo.fingerprint;
        riskAckAt = now;
        riskPolicyVersion = riskInfo.policyVersion;
      }

      const riskMismatch = riskInfo.requiresConfirmation
        && (riskAckFingerprint !== riskInfo.fingerprint || riskPolicyVersion !== riskInfo.policyVersion);

      const changed = !existing || existing.schedule !== schedule;
      const next = changed || existing?.status === 'needs_confirmation' ? futureTime(rule, now) : existing.next_at;
      let status;
      if (riskMismatch) {
        status = 'needs_confirmation';
      } else if (existing?.status === 'paused') {
        status = 'paused';
      } else if (existing?.status === 'needs_confirmation' || changed) {
        status = 'active';
      } else {
        status = existing.status;
      }
      const workdirChanged = Boolean(existing && existing.workdir !== workdir);
      const pauseReason = riskMismatch
        ? '计划风险指纹未确认或已变更，请重新确认风险后启用定时执行'
        : (workdirChanged || existing?.status === 'needs_confirmation' ? '' : (existing?.pause_reason || ''));
      const workspaceDisplay = projectCwd || workdir;

      this.db.prepare(`
        INSERT INTO weave_plans(
          id, project_cwd, workspace, workdir, output_dir, read_roots,
          name, prompt, schedule, misfire_policy, permission_policy, model_ref,
          status, next_at, consecutive_failures, pause_reason,
          risk_ack_fingerprint, risk_ack_at, risk_policy_version,
          retention_count, retention_days, retention_max_mb
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          project_cwd=excluded.project_cwd,
          workspace=excluded.workspace,
          workdir=excluded.workdir,
          output_dir=excluded.output_dir,
          read_roots=excluded.read_roots,
          name=excluded.name,
          prompt=excluded.prompt,
          schedule=excluded.schedule,
          misfire_policy=excluded.misfire_policy,
          permission_policy=excluded.permission_policy,
          model_ref=excluded.model_ref,
          status=excluded.status,
          next_at=excluded.next_at,
          pause_reason=excluded.pause_reason,
          risk_ack_fingerprint=excluded.risk_ack_fingerprint,
          risk_ack_at=excluded.risk_ack_at,
          risk_policy_version=excluded.risk_policy_version,
          retention_count=excluded.retention_count,
          retention_days=excluded.retention_days,
          retention_max_mb=excluded.retention_max_mb
      `).run(
        id,
        projectCwd,
        workspaceDisplay,
        workdir,
        outputDir,
        readRoots,
        name,
        prompt,
        schedule,
        finalMisfire,
        permissionPolicy,
        modelRef,
        status,
        status === 'active' ? next : null,
        existing?.consecutive_failures ?? 0,
        pauseReason,
        riskAckFingerprint,
        riskAckAt,
        riskPolicyVersion,
        retentionCount,
        retentionDays,
        retentionMaxMb,
      );
      if (riskMismatch) {
        this.db.prepare(`
          UPDATE weave_plan_runs
          SET status='cancelled', finished_at=?, detail='计划风险指纹变更，已进入待风险确认状态'
          WHERE plan_id=? AND status='queued' AND trigger='scheduled'
        `).run(now, id);
      }
      return id;
    });
  }

  setPaused(id, paused, now, reason = '') {
    this.studio.transaction(() => {
      const plan = this.plan(id);
      if ((paused && plan.status === 'paused') || (!paused && plan.status === 'active')) return;
      if (!paused) {
        const verification = verifyPlanRiskAcknowledgment(plan, this.riskOptions());
        if (verification.needsConfirmation) {
          throw new Error(verification.reason || '计划风险指纹未确认或已变更，请先确认风险后再恢复');
        }
        const workdir = plan.workdir || plan.workspace;
        if (workdir && !isManagedPlanPath(workdir, this.storageOptions()) && !directoryExists(workdir)) {
          throw new Error('工作目录不存在，请先重新指定工作目录');
        }
      }
      const next = paused ? null : futureTime(JSON.parse(plan.schedule), now);
      const pauseReason = paused ? String(reason || '') : '';
      this.db.prepare(`
        UPDATE weave_plans
        SET status=?, next_at=?, pause_reason=?,
            consecutive_failures=CASE WHEN ? = 0 THEN 0 ELSE consecutive_failures END
        WHERE id=?
      `).run(paused ? 'paused' : 'active', next, pauseReason, paused ? 1 : 0, id);
      if (paused) {
        this.db.prepare(`
          UPDATE weave_plan_runs
          SET status='cancelled', finished_at=?, detail='计划已暂停'
          WHERE plan_id=? AND status='queued' AND trigger='scheduled'
        `).run(now, id);
      }
    });
  }

  confirmRisk(id, expectedFingerprint, now = Date.now()) {
    return this.studio.transaction(() => {
      const plan = this.plan(id);
      const riskInfo = computePlanRiskFingerprint(plan, this.riskOptions());
      if (expectedFingerprint && String(expectedFingerprint).trim() !== riskInfo.fingerprint) {
        throw new Error('风险确认指纹已过期，请刷新计划配置后重新确认');
      }
      const shouldActivate = plan.status === 'needs_confirmation';
      const next = shouldActivate ? futureTime(JSON.parse(plan.schedule), now) : plan.next_at;
      const nextStatus = shouldActivate ? 'active' : plan.status;
      this.db.prepare(`
        UPDATE weave_plans
        SET risk_ack_fingerprint=?, risk_ack_at=?, risk_policy_version=?,
            status=?, next_at=?, pause_reason=CASE WHEN ? = 1 THEN '' ELSE pause_reason END
        WHERE id=?
      `).run(
        riskInfo.fingerprint,
        now,
        riskInfo.policyVersion,
        nextStatus,
        nextStatus === 'active' ? next : null,
        shouldActivate ? 1 : 0,
        id,
      );
      return {
        id,
        fingerprint: riskInfo.fingerprint,
        policyVersion: riskInfo.policyVersion,
        status: nextStatus,
      };
    });
  }

  markNeedsConfirmation(id, reason, now = Date.now()) {
    this.studio.transaction(() => {
      const plan = this.db.prepare('SELECT id FROM weave_plans WHERE id = ?').get(id);
      if (!plan) return;
      const msg = String(reason || '计划风险指纹失配，请重新确认风险后再启用定时执行');
      this.db.prepare(`
        UPDATE weave_plans SET status='needs_confirmation', next_at=NULL, pause_reason=?
        WHERE id=?
      `).run(msg, id);
      this.db.prepare(`
        UPDATE weave_plan_runs
        SET status='cancelled', finished_at=?, detail=?
        WHERE plan_id=? AND status='queued' AND trigger='scheduled'
      `).run(now, msg, id);
    });
  }

  pauseForMissingWorkdir(id, reason, now) {
    this.studio.transaction(() => {
      const plan = this.db.prepare('SELECT id FROM weave_plans WHERE id = ?').get(id);
      if (!plan) return;
      this.db.prepare(`
        UPDATE weave_plans SET status='paused', next_at=NULL, pause_reason=?
        WHERE id=?
      `).run(String(reason || '工作目录不存在，请重新指定后恢复'), id);
      this.db.prepare(`
        UPDATE weave_plan_runs
        SET status='cancelled', finished_at=?, detail=?
        WHERE plan_id=? AND status='queued' AND trigger='scheduled'
      `).run(now, String(reason || '工作目录不存在'), id);
    });
  }

  remove(id) {
    this.studio.transaction(() => {
      this.plan(id);
      if (this.activeRun(id)) throw new Error('请先停止本次运行，再删除计划');
      this.db.prepare('DELETE FROM weave_plans WHERE id=?').run(id);
    });
  }

  removeRun(runId) {
    const cleanId = typeof runId === 'string' ? runId.trim() : '';
    if (!cleanId) throw new Error('运行记录不存在');
    const removed = this.studio.transaction(() => {
      const row = this.db.prepare(`
        SELECT id, plan_id AS planId, status, run_dir AS runDir, session_id AS sessionId
        FROM weave_plan_runs
        WHERE id = ?
        LIMIT 1
      `).get(cleanId);
      if (!row) throw new Error('运行记录不存在');
      if (row.status === 'running' || row.status === 'queued') {
        throw new Error('正在执行或排队中的运行记录不能删除，请先停止运行');
      }
      this.db.prepare('DELETE FROM weave_plan_runs WHERE id = ?').run(row.id);
      if (row.sessionId) {
        this.db.prepare('DELETE FROM weave_conversations WHERE public_id = ?').run(row.sessionId);
      }
      return row;
    });

    if (removed.runDir) {
      const storageOpts = this.storageOptions();
      const bucketId = removed.planId || removed.id;
      try {
        const managedDir = resolveManagedRunDir(bucketId, removed.id, storageOpts);
        if (managedDir && isManagedPlanPath(managedDir, storageOpts)) {
          fs.rmSync(managedDir, { recursive: true, force: true });
        }
      } catch {
        // Ignore non-managed or already missing run directories.
      }
    }

    return { deleted: true, id: removed.id };
  }

  activeRun(id) {
    return this.db.prepare("SELECT id FROM weave_plan_runs WHERE plan_id=? AND status IN ('queued','running')").get(id);
  }

  enqueue(plan, trigger, due, now) {
    const id = assertSafePlanEntityId(randomUUID(), '运行 ID');
    const workdir = plan.workdir || plan.workspace || managedPlanWorkdirPath(plan.id, this.storageOptions());
    const projectCwd = plan.project_cwd ?? null;
    const outputDir = plan.output_dir || '';
    const workspaceDisplay = projectCwd || workdir;
    const parsedReadRoots = parseJson(plan.read_roots, []);
    const normalizedPolicy = normalizePermissionPolicy(
      parseJson(plan.permission_policy, { mode: 'safe' }),
      { readRoots: parsedReadRoots, storageOptions: this.storageOptions() },
    );
    const riskInfo = computePlanRiskFingerprint({
      projectCwd,
      workdir,
      outputDir,
      readRoots: parsedReadRoots,
      prompt: plan.prompt,
      modelRef: plan.model_ref || '',
      permissionPolicy: normalizedPolicy,
    }, this.riskOptions());
    const configSnapshot = JSON.stringify({
      projectCwd,
      workdir,
      outputDir,
      readRoots: parsedReadRoots,
      modelRef: plan.model_ref || '',
      schedule: parseJson(plan.schedule, null),
      misfirePolicy: plan.misfire_policy || 'coalesce',
      permissionPolicy: normalizedPolicy,
      riskFingerprint: riskInfo.fingerprint,
      riskPolicyVersion: riskInfo.policyVersion,
    });
    this.db.prepare(`
      INSERT INTO weave_plan_runs(
        id, plan_id, project_cwd, workspace, workdir, output_dir,
        name, prompt, trigger, due_at, queued_at, status,
        config_snapshot, model_ref, legacy
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, 0)
    `).run(
      id,
      plan.id,
      projectCwd,
      workspaceDisplay,
      workdir,
      outputDir,
      plan.name,
      plan.prompt,
      trigger,
      due,
      now,
      configSnapshot,
      plan.model_ref || '',
    );
    return id;
  }

  runNow(id, now) {
    return this.studio.transaction(() => {
      const plan = this.plan(id);
      if (this.activeRun(id)) throw new Error('这个计划已有一次运行在排队或执行中');
      return this.enqueue(plan, 'manual', now, now);
    });
  }

  nextAlarm() {
    return this.db.prepare("SELECT MIN(next_at) AS at FROM weave_plans WHERE status='active'").get().at;
  }

  collectDue(now) {
    const due = this.db.prepare("SELECT * FROM weave_plans WHERE status='active' AND next_at<=? ORDER BY next_at,id").all(now);
    if (!due.length) return false;
    this.studio.transaction(() => {
      for (const plan of due) {
        const verification = verifyPlanRiskAcknowledgment(plan, this.riskOptions());
        if (verification.needsConfirmation) {
          this.db.prepare(`
            UPDATE weave_plans SET status='needs_confirmation', next_at=NULL, pause_reason=?
            WHERE id=?
          `).run(verification.reason, plan.id);
          continue;
        }
        const rule = JSON.parse(plan.schedule);
        const next = occurrence(rule, now, { anchor: plan.next_at });
        if (!this.activeRun(plan.id) && !pastEndDate(rule, now)) {
          const latest = occurrence(rule, now, { previous: true, anchor: plan.next_at });
          const targetDue = latest ?? plan.next_at;
          const misfirePolicy = plan.misfire_policy || 'coalesce';
          const skippedMisfire = misfirePolicy === 'skip' && (now - targetDue) > MISFIRE_GRACE_MS;
          if (!skippedMisfire) {
            this.enqueue(plan, 'scheduled', targetDue, now);
          }
        }
        this.db.prepare('UPDATE weave_plans SET next_at=?, status=? WHERE id=?').run(next, next === null ? 'completed' : 'active', plan.id);
      }
    });
    return true;
  }

  claim(now) {
    return this.studio.transaction(() => {
      const running = this.db.prepare("SELECT * FROM weave_plan_runs WHERE status='running' LIMIT 1").get();
      if (running) return running;
      return this.db.prepare(`UPDATE weave_plan_runs SET status='running', started_at=?
        WHERE id=(SELECT id FROM weave_plan_runs WHERE status='queued' ORDER BY queued_at,rowid LIMIT 1) RETURNING *`).get(now);
    });
  }

  bindSession(id, sessionId) {
    if (!this.db.prepare("UPDATE weave_plan_runs SET session_id=? WHERE id=? AND status='running'").run(sessionId, id).changes) {
      throw new Error('计划运行已移除');
    }
  }

  requestStop(id, reason, now) {
    this.db.prepare(`UPDATE weave_plan_runs SET stop_reason=?, detail=?,
      finished_at=CASE WHEN status='queued' THEN ? ELSE finished_at END,
      status=CASE WHEN status='queued' THEN 'cancelled' ELSE status END
      WHERE id=? AND status IN ('running','queued') AND stop_reason=''`).run(reason, reason, now, id);
  }

  finish(id, status, detail, now, extras = {}) {
    const result = String(detail || '');
    const clippedDetail = result.length > 2000 ? result.slice(0, 1999) + '…' : result;
    const summary = typeof extras.reportSummary === 'string' && extras.reportSummary
      ? extras.reportSummary
      : summarizeReport(result);
    const artifacts = Array.isArray(extras.artifacts) ? JSON.stringify(extras.artifacts) : undefined;
    const modelRef = typeof extras.modelRef === 'string' ? extras.modelRef : undefined;
    const runDir = typeof extras.runDir === 'string' ? extras.runDir : undefined;

    return this.studio.transaction(() => {
      const current = this.db.prepare('SELECT plan_id, artifacts, model_ref, run_dir, needs_review_lock FROM weave_plan_runs WHERE id=? AND status=\'running\'').get(id);
      if (!current) return null;
      const hasReviewTrigger = Boolean(current.needs_review_lock) || Boolean(this.db.prepare(`
        SELECT 1 AS found FROM weave_plan_run_actions
        WHERE run_id = ? AND (status IN ('pending', 'unknown') OR settlement_interrupted = 1)
        LIMIT 1
      `).get(id));
      const effectiveStatus = status === 'succeeded' && hasReviewTrigger ? 'needs_review' : status;
      this.db.prepare(`
        UPDATE weave_plan_runs
        SET status=?, detail=?, report_summary=?, finished_at=?,
            artifacts=?, model_ref=?, run_dir=?,
            needs_review_lock=CASE WHEN ? = 1 THEN 1 ELSE needs_review_lock END
        WHERE id=? AND status='running'
      `).run(
        effectiveStatus,
        clippedDetail,
        summary,
        now,
        artifacts ?? current.artifacts ?? '[]',
        modelRef ?? current.model_ref ?? '',
        runDir ?? current.run_dir ?? '',
        hasReviewTrigger ? 1 : 0,
        id,
      );
      if (current.plan_id) {
        let autoPaused = false;
        let pauseReason = '';
        if (effectiveStatus === 'succeeded') {
          this.db.prepare('UPDATE weave_plans SET consecutive_failures = 0 WHERE id = ?').run(current.plan_id);
        } else if (effectiveStatus === 'failed') {
          this.db.prepare('UPDATE weave_plans SET consecutive_failures = consecutive_failures + 1 WHERE id = ?').run(current.plan_id);
        }
        const updated = this.db.prepare('SELECT status, consecutive_failures FROM weave_plans WHERE id = ?').get(current.plan_id);
        const consecutiveFailures = Number(updated?.consecutive_failures || 0);
        if (
          effectiveStatus === 'failed'
          && updated?.status === 'active'
          && consecutiveFailures >= CONSECUTIVE_FAILURE_AUTO_PAUSE_THRESHOLD
        ) {
          pauseReason = `连续失败 ${consecutiveFailures} 次，计划已自动暂停，请检查配置或运行日志后手动恢复`;
          this.db.prepare(`
            UPDATE weave_plans SET status='paused', next_at=NULL, pause_reason=?
            WHERE id=? AND status='active'
          `).run(pauseReason, current.plan_id);
          this.db.prepare(`
            UPDATE weave_plan_runs
            SET status='cancelled', finished_at=?, detail=?
            WHERE plan_id=? AND status='queued' AND trigger='scheduled'
          `).run(now, pauseReason, current.plan_id);
          autoPaused = true;
        }
        return { planId: current.plan_id, consecutiveFailures, autoPaused, pauseReason };
      }
      return { planId: null, consecutiveFailures: 0, autoPaused: false, pauseReason: '' };
    });
  }

  runsForRetention(planId) {
    return this.db.prepare(`
      SELECT id, status, queued_at AS queuedAt, finished_at AS finishedAt, run_dir AS runDir
      FROM weave_plan_runs
      WHERE plan_id = ?
      ORDER BY queued_at DESC, id DESC
    `).all(planId);
  }

  clearPrunedRunDirs(runIds) {
    if (!Array.isArray(runIds) || !runIds.length) return;
    this.studio.transaction(() => {
      const stmt = this.db.prepare("UPDATE weave_plan_runs SET run_dir = '' WHERE id = ?");
      for (const runId of runIds) stmt.run(runId);
    });
  }

  listPlans() {
    const riskOpts = this.riskOptions();
    return this.db.prepare(`
      SELECT p.id, p.project_cwd AS projectCwd, p.workspace, p.workdir, p.output_dir AS outputDir,
        p.read_roots AS readRoots, p.name, p.prompt, p.schedule,
        p.misfire_policy AS misfirePolicy, p.permission_policy AS permissionPolicy, p.model_ref AS modelRef,
        p.status, p.next_at AS nextAt, p.consecutive_failures AS consecutiveFailures, p.pause_reason AS pauseReason,
        p.risk_ack_fingerprint AS riskAckFingerprint, p.risk_ack_at AS riskAckAt,
        p.risk_policy_version AS riskPolicyVersion,
        p.retention_count AS retentionCount, p.retention_days AS retentionDays, p.retention_max_mb AS retentionMaxMb,
        r.id AS activeRunId, r.status AS runStatus
      FROM weave_plans p LEFT JOIN weave_plan_runs r ON r.plan_id=p.id AND r.status IN ('queued','running')
      ORDER BY p.next_at IS NULL, p.next_at, p.name, p.id
    `).all().map((row) => mapPlanRow(row, riskOpts));
  }

  week(boundaries, now) {
    // The renderer supplies local midnights, including short and long DST days.
    if (!Array.isArray(boundaries) || boundaries.length !== 8 || boundaries.some((at, index) =>
      !Number.isSafeInteger(at) || !Number.isFinite(new Date(at).getTime()) ||
      (index > 0 && (at <= boundaries[index - 1] || at - boundaries[index - 1] > 26 * 3_600_000)))) {
      throw new Error('日程日期范围无效');
    }
    const plans = this.listPlans();
    const latestRuns = this.db.prepare(`
      SELECT plan_id AS planId, name, workspace, project_cwd AS projectCwd, status, MAX(queued_at) AS at, COUNT(*) AS runs
      FROM weave_plan_runs WHERE trigger='scheduled' AND queued_at>=? AND queued_at<?
      GROUP BY plan_id, CASE WHEN plan_id IS NULL THEN workspace END, CASE WHEN plan_id IS NULL THEN name END`);
    // SQLite takes the ungrouped columns from the row containing MAX(queued_at).
    const days = boundaries.slice(0, 7).map((start, index) =>
      start <= now ? latestRuns.all(start, Math.min(now + 1, boundaries[index + 1])) : []);
    const from = Math.max(boundaries[0], now);
    const end = boundaries[7];
    for (const plan of plans) {
      if (from >= end || plan.nextAt === null || plan.nextAt >= end) continue;
      let at = plan.nextAt >= from ? plan.nextAt : occurrence(plan.schedule, from - 1, { anchor: plan.nextAt });
      // Jump to the next local day even for a plan that fires every minute.
      for (let day = 0; at !== null && at < end && day < 7; day++) {
        const midnight = boundaries[day + 1];
        if (at >= midnight) continue;
        days[day].push({
          planId: plan.id,
          name: plan.name,
          workspace: plan.workspace,
          projectCwd: plan.projectCwd,
          at,
          status: 'scheduled',
          runs: 0,
        });
        if (day < 6) at = occurrence(plan.schedule, midnight - 1, { anchor: plan.nextAt });
      }
    }
    for (const entries of days) entries.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
    return { plans, days };
  }

  history(cursor, planId) {
    const clauses = [], params = [];
    if (cursor) {
      if (!Number.isSafeInteger(cursor.at) || typeof cursor.id !== 'string') throw new Error('运行记录分页无效');
      clauses.push('(r.queued_at,r.id)<(?,?)');
      params.push(cursor.at, cursor.id);
    }
    if (planId) { clauses.push('r.plan_id=?'); params.push(planId); }
    const rows = this.db.prepare(`
      SELECT r.id, r.plan_id AS planId, r.project_cwd AS projectCwd, r.workspace,
        r.workdir, r.output_dir AS outputDir, r.name, r.prompt, r.trigger,
        r.due_at AS dueAt, r.queued_at AS queuedAt, r.started_at AS startedAt,
        r.finished_at AS finishedAt, r.status, r.detail, r.report_summary AS reportSummary,
        r.config_snapshot AS configSnapshot, r.artifacts, r.model_ref AS modelRef,
        r.run_dir AS runDir, r.legacy, r.needs_review_lock AS needsReviewLock,
        r.policy_blocked_count AS policyBlockedCount, c.public_id AS sessionId
      FROM weave_plan_runs r LEFT JOIN weave_conversations c ON c.public_id=r.session_id
      ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''}
      ORDER BY r.queued_at DESC, r.id DESC LIMIT 51
    `).all(...params);
    const items = rows.slice(0, 50).map(mapRunRow);
    const last = items.at(-1);
    return { items, cursor: rows.length > items.length ? { at: last.queuedAt, id: last.id } : null };
  }

  runDetails(runId) {
    if (typeof runId !== 'string' || !runId.trim()) throw new Error('运行记录不存在');
    const row = this.db.prepare(`
      SELECT r.id, r.plan_id AS planId, r.project_cwd AS projectCwd, r.workspace,
        r.workdir, r.output_dir AS outputDir, r.name, r.prompt, r.trigger,
        r.due_at AS dueAt, r.queued_at AS queuedAt, r.started_at AS startedAt,
        r.finished_at AS finishedAt, r.status, r.detail, r.report_summary AS reportSummary,
        r.config_snapshot AS configSnapshot, r.artifacts, r.model_ref AS modelRef,
        r.run_dir AS runDir, r.legacy, r.needs_review_lock AS needsReviewLock,
        r.policy_blocked_count AS policyBlockedCount, c.public_id AS sessionId
      FROM weave_plan_runs r LEFT JOIN weave_conversations c ON c.public_id=r.session_id
      WHERE r.id = ?
      LIMIT 1
    `).get(runId.trim());
    if (!row) throw new Error('运行记录不存在');
    const run = mapRunRow(row);
    let report = run.detail || '';
    let meta = null;
    if (run.runDir) {
      const storageOptions = this.storageOptions();
      const readOpts = {
        workdir: run.runDir,
        outputDir: run.runDir,
        readRoots: [],
        permissionPolicy: { mode: 'safe' },
        storageOptions,
      };
      const reportPath = path.join(run.runDir, 'report.md');
      if (fs.existsSync(reportPath)) {
        try {
          report = readPlanFileSafely(reportPath, readOpts);
        } catch {
          // Keep run.detail fallback if report file cannot be opened safely.
        }
      }
      const metaPath = path.join(run.runDir, 'meta.json');
      if (fs.existsSync(metaPath)) {
        try {
          meta = parseJson(readPlanFileSafely(metaPath, readOpts), null);
        } catch {
          meta = null;
        }
      }
    }
    const actions = listPlanRunActions(this.studio, run.id);
    return { run, report, meta, actions };
  }
}

module.exports = { CONSECUTIVE_FAILURE_AUTO_PAUSE_THRESHOLD, MISFIRE_GRACE_MS, PlanStore };
