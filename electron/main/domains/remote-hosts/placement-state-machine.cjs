/**
 * Phase 3 Remote Placement State Machine, Fail-Closed Fences & Hard Guardrails.
 *
 * Core invariants (remote-hosts-design.md Sections 1 & 2):
 * 1. Explicit hardcoded LEGAL_PLACEMENT_TRANSITIONS — illegal transitions throw immediately.
 * 2. SQLite guards invariants only (never schedules):
 *    - Max task nesting depth = 4
 *    - Consecutive failure circuit breaker = 3
 *    - Consumer generation monotonically fences older dispatches
 *    - Idempotent messages keyed by UNIQUE(request_key, seq)
 *    - Launch token stored ONLY as SHA-256 hash
 * 3. WAL-First crash recovery:
 *    - `reserved` without `never_sent_at` -> `start_unknown`
 *    - `dispatching` without `accepted_at` -> `start_unknown`
 *    - `stopping` -> `stop_unknown`
 * 4. Mutating fence is strictly Fail-Closed: requires hostRevision + live non-unknown
 *    hostBootId + ownerGeneration + readyOnly === true.
 */

const crypto = require('node:crypto');
const os = require('node:os');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const MAX_NESTING_DEPTH = 4;
const MAX_CONSECUTIVE_FAILURES = 3;
const VALID_DRIVERS = new Set(['claude', 'codex', 'opencode', 'pi', 'custom']);

const TERMINAL_PLACEMENT_STATES = new Set([
  'exited',
  'stopped',
  'failed',
  'abandoned',
  'fenced',
]);

const LEGAL_PLACEMENT_TRANSITIONS = Object.freeze({
  reserved: Object.freeze(['dispatching', 'failed', 'start_unknown', 'fenced']),
  dispatching: Object.freeze(['accepted', 'failed', 'start_unknown', 'fenced']),
  accepted: Object.freeze(['running', 'exited', 'failed', 'stopping', 'fenced']),
  running: Object.freeze(['exited', 'failed', 'stopping', 'fenced']),
  stopping: Object.freeze(['stopped', 'stop_unknown', 'fenced']),
  start_unknown: Object.freeze(['running', 'exited', 'failed', 'abandoned', 'fenced']),
  stop_unknown: Object.freeze(['stopped', 'running', 'abandoned', 'fenced']),
  exited: Object.freeze([]),
  stopped: Object.freeze([]),
  failed: Object.freeze([]),
  abandoned: Object.freeze([]),
  fenced: Object.freeze([]),
});

function makeInvariantError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isTerminalPlacementState(state) {
  return TERMINAL_PLACEMENT_STATES.has(state);
}

function assertLegalPlacementTransition(fromState, toState) {
  const allowed = LEGAL_PLACEMENT_TRANSITIONS[fromState];
  if (!allowed || !allowed.includes(toState)) {
    throw makeInvariantError(
      'ILLEGAL_TRANSITION',
      `非法状态迁移：${fromState} -> ${toState}（允许目标：${allowed?.join(', ') || '无（终态）'}）`,
    );
  }
}

/**
 * Fail-closed fence required before any mutating remote operation.
 * Never accepts cached `capabilities_json.hostBootId` or `unknown`.
 */
function assertMutateFence({
  hostRecord,
  hostRevision,
  expectedHostBootId,
  ownerGeneration,
  readyOnly,
} = {}) {
  if (!hostRecord) {
    throw makeInvariantError('FENCE_REJECTED', '变更围栏拒绝：主机记录不存在');
  }
  if (readyOnly !== true) {
    throw makeInvariantError('FENCE_REJECTED', '变更围栏拒绝：mutating 调用必须显式要求 readyOnly: true');
  }
  if (!Number.isInteger(hostRevision) || hostRevision !== Number(hostRecord.hostRevision)) {
    throw makeInvariantError(
      'FENCE_REJECTED',
      `变更围栏拒绝：hostRevision 不匹配（期望 ${hostRevision}，当前 ${hostRecord.hostRevision}）`,
    );
  }
  const bootId = typeof expectedHostBootId === 'string' ? expectedHostBootId.trim() : '';
  if (!bootId || bootId.toLowerCase() === 'unknown') {
    throw makeInvariantError(
      'FENCE_REJECTED',
      '变更围栏拒绝：缺少实时测得的合法 hostBootId（缺失或为 unknown 时禁止变更操作）',
    );
  }
  if (!Number.isInteger(ownerGeneration) || ownerGeneration < 1) {
    throw makeInvariantError('FENCE_REJECTED', '变更围栏拒绝：ownerGeneration 必须为正整数');
  }
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function createPlacementStore({ database, homeInstanceId } = {}) {
  const resolveDb = () => database || getStudioDatabase();
  const instanceId = homeInstanceId || `home-${os.hostname()}-${crypto.randomBytes(4).toString('hex')}`;

  function getOwnership(hostId) {
    const db = resolveDb().db;
    return db.prepare('SELECT * FROM weave_remote_host_ownership WHERE host_id = ?').get(hostId) || null;
  }

  function recordOwnership(hostId, { homeInstanceId: ownerHomeId = instanceId, ownerGeneration }) {
    const db = resolveDb().db;
    const now = Date.now();
    const existing = getOwnership(hostId);
    if (existing) {
      db.prepare(`
        UPDATE weave_remote_host_ownership
        SET home_instance_id = ?, owner_generation = ?, updated_at = ?
        WHERE host_id = ?
      `).run(ownerHomeId, ownerGeneration, now, hostId);
    } else {
      db.prepare(`
        INSERT INTO weave_remote_host_ownership(host_id, home_instance_id, owner_generation, claimed_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(hostId, ownerHomeId, ownerGeneration, now, now);
    }
    return getOwnership(hostId);
  }

  function rowToPlacementDto(row) {
    if (!row) return null;
    return {
      requestKey: row.request_key,
      dispatchId: row.dispatch_id,
      taskId: row.task_id,
      taskTitle: row.task_title || '',
      hostId: row.host_id,
      hostName: row.host_name || undefined,
      driver: VALID_DRIVERS.has(row.driver) ? row.driver : 'custom',
      hostRevision: Number(row.host_revision) || 1,
      ownerGeneration: Number(row.owner_generation) || 1,
      hostBootId: row.host_boot_id || '',
      agentPid: row.agent_pid === null || row.agent_pid === undefined ? null : Number(row.agent_pid),
      agentProcStartTime: row.agent_proc_start_time || '',
      wrapperPid: row.wrapper_pid === null || row.wrapper_pid === undefined ? null : Number(row.wrapper_pid),
      consumerGeneration: Number(row.consumer_generation) || 1,
      workdir: row.workdir || '',
      commandSummary: row.command_summary || '',
      hasTmux: Boolean(row.has_tmux),
      tmuxSession: row.tmux_session || '',
      state: row.state,
      dispatchStartedAt: row.dispatch_started_at ?? null,
      neverSentAt: row.never_sent_at ?? null,
      acceptedAt: row.accepted_at ?? null,
      finishedAt: row.finished_at ?? null,
      exitCodeHint: row.exit_code_hint === null || row.exit_code_hint === undefined ? null : Number(row.exit_code_hint),
      exitSignalHint: row.exit_signal_hint || '',
      failureReason: row.failure_reason || '',
      adjudicationNote: row.adjudication_note || '',
      advisoryConflict: Boolean(row.advisory_conflict),
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function getPlacement(requestKey) {
    const db = resolveDb().db;
    const row = db.prepare(`
      SELECT p.*, d.task_id, d.driver, t.title AS task_title, h.name AS host_name
      FROM weave_remote_placements p
      JOIN weave_team_dispatches d ON d.id = p.dispatch_id
      JOIN weave_team_tasks t ON t.id = d.task_id
      LEFT JOIN weave_remote_hosts h ON h.id = p.host_id
      WHERE p.request_key = ?
    `).get(requestKey);
    return rowToPlacementDto(row);
  }

  function listPlacements(hostId) {
    const db = resolveDb().db;
    const rows = hostId
      ? db.prepare(`
          SELECT p.*, d.task_id, d.driver, t.title AS task_title, h.name AS host_name
          FROM weave_remote_placements p
          JOIN weave_team_dispatches d ON d.id = p.dispatch_id
          JOIN weave_team_tasks t ON t.id = d.task_id
          LEFT JOIN weave_remote_hosts h ON h.id = p.host_id
          WHERE p.host_id = ?
          ORDER BY p.created_at DESC
        `).all(hostId)
      : db.prepare(`
          SELECT p.*, d.task_id, d.driver, t.title AS task_title, h.name AS host_name
          FROM weave_remote_placements p
          JOIN weave_team_dispatches d ON d.id = p.dispatch_id
          JOIN weave_team_tasks t ON t.id = d.task_id
          LEFT JOIN weave_remote_hosts h ON h.id = p.host_id
          ORDER BY p.created_at DESC
          LIMIT 200
        `).all();
    return rows.map(rowToPlacementDto);
  }

  function createTask({ title, description = '', parentTaskId = null } = {}) {
    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle) throw makeInvariantError('INVALID_INPUT', '请填写任务标题');
    const db = resolveDb().db;
    let nestingDepth = 0;
    if (parentTaskId) {
      const parent = db.prepare('SELECT id, nesting_depth FROM weave_team_tasks WHERE id = ?').get(parentTaskId);
      if (!parent) throw makeInvariantError('INVALID_INPUT', '父任务不存在');
      nestingDepth = Number(parent.nesting_depth || 0) + 1;
      if (nestingDepth > MAX_NESTING_DEPTH) {
        throw makeInvariantError(
          'NESTING_LIMIT',
          `任务嵌套深度超过硬护栏上限（最大 ${MAX_NESTING_DEPTH} 层）`,
        );
      }
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(`
      INSERT INTO weave_team_tasks(id, title, description, parent_task_id, nesting_depth, status, consecutive_failures, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)
    `).run(id, cleanTitle.slice(0, 160), String(description || '').slice(0, 1000), parentTaskId, nestingDepth, now, now);
    return db.prepare('SELECT * FROM weave_team_tasks WHERE id = ?').get(id);
  }

  function reservePlacement({
    taskId,
    hostId,
    workspaceId = null,
    driver = 'custom',
    hostRevision,
    ownerGeneration,
    hostBootId,
    workdir = '',
    commandSummary = '',
  }) {
    const studio = resolveDb();
    const db = studio.db;
    const task = db.prepare('SELECT * FROM weave_team_tasks WHERE id = ?').get(taskId);
    if (!task) throw makeInvariantError('INVALID_INPUT', '任务不存在');
    if (task.status === 'circuit_broken' || Number(task.consecutive_failures) >= MAX_CONSECUTIVE_FAILURES) {
      throw makeInvariantError(
        'CIRCUIT_BROKEN',
        `该任务已连续失败 ${task.consecutive_failures} 次触发熔断护栏（阈值 ${MAX_CONSECUTIVE_FAILURES}），禁止继续自动派发`,
      );
    }

    const safeDriver = VALID_DRIVERS.has(driver) ? driver : 'custom';
    const requestKey = `rk_${crypto.randomBytes(10).toString('hex')}`;
    const dispatchId = crypto.randomUUID();
    const launchToken = crypto.randomBytes(24).toString('hex');
    const launchTokenSha256 = sha256Hex(launchToken);
    const now = Date.now();

    studio.transaction(() => {
      const prev = db.prepare(
        'SELECT MAX(consumer_generation) AS max_gen FROM weave_team_dispatches WHERE task_id = ?',
      ).get(taskId);
      const nextGen = (Number(prev?.max_gen) || 0) + 1;

      // Fence any previous active/queued dispatches for this task when binding new consumer_generation
      db.prepare(`
        UPDATE weave_team_dispatches
        SET status = 'fenced', fenced_at = ?, updated_at = ?
        WHERE task_id = ? AND status IN ('queued', 'bound')
      `).run(now, now, taskId);

      db.prepare(`
        INSERT INTO weave_team_dispatches(
          id, task_id, host_id, workspace_id, driver, consumer_generation, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'bound', ?, ?)
      `).run(dispatchId, taskId, hostId, workspaceId, safeDriver, nextGen, now, now);

      db.prepare(`
        INSERT INTO weave_remote_placements(
          request_key, dispatch_id, host_id, host_revision, owner_generation, host_boot_id,
          consumer_generation, launch_token_sha256, workdir, command_summary, state, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)
      `).run(
        requestKey, dispatchId, hostId, hostRevision, ownerGeneration, hostBootId,
        nextGen, launchTokenSha256, workdir, String(commandSummary || '').slice(0, 240), now, now,
      );

      db.prepare("UPDATE weave_team_tasks SET status = 'running', updated_at = ? WHERE id = ?").run(now, taskId);
    });

    return {
      placement: getPlacement(requestKey),
      launchToken,
      launchTokenSha256,
    };
  }

  function transitionPlacement(requestKey, nextState, patch = {}) {
    const studio = resolveDb();
    const db = studio.db;
    const row = db.prepare(`
      SELECT p.*, d.task_id
      FROM weave_remote_placements p
      JOIN weave_team_dispatches d ON d.id = p.dispatch_id
      WHERE p.request_key = ?
    `).get(requestKey);
    if (!row) throw makeInvariantError('PLACEMENT_NOT_FOUND', `找不到任务放置记录 ${requestKey}`);

    assertLegalPlacementTransition(row.state, nextState);
    const now = Date.now();

    studio.transaction(() => {
      const updates = ['state = ?', 'updated_at = ?'];
      const params = [nextState, now];

      const mapFields = {
        dispatchStartedAt: 'dispatch_started_at',
        neverSentAt: 'never_sent_at',
        acceptedAt: 'accepted_at',
        finishedAt: 'finished_at',
        hostBootId: 'host_boot_id',
        agentPid: 'agent_pid',
        agentProcStartTime: 'agent_proc_start_time',
        wrapperPid: 'wrapper_pid',
        wrapperProcStartTime: 'wrapper_proc_start_time',
        hasTmux: 'has_tmux',
        tmuxSession: 'tmux_session',
        exitCodeHint: 'exit_code_hint',
        exitSignalHint: 'exit_signal_hint',
        failureReason: 'failure_reason',
        adjudicationNote: 'adjudication_note',
        advisoryConflict: 'advisory_conflict',
      };
      for (const [key, col] of Object.entries(mapFields)) {
        if (patch[key] !== undefined) {
          updates.push(`${col} = ?`);
          params.push(typeof patch[key] === 'boolean' ? (patch[key] ? 1 : 0) : patch[key]);
        }
      }
      if (TERMINAL_PLACEMENT_STATES.has(nextState) && patch.finishedAt === undefined && !row.finished_at) {
        updates.push('finished_at = ?');
        params.push(now);
      }
      params.push(requestKey);
      db.prepare(`UPDATE weave_remote_placements SET ${updates.join(', ')} WHERE request_key = ?`).run(...params);

      if (nextState === 'exited' || nextState === 'stopped') {
        db.prepare("UPDATE weave_team_dispatches SET status = 'completed', updated_at = ? WHERE id = ?")
          .run(now, row.dispatch_id);
        db.prepare("UPDATE weave_team_tasks SET status = 'completed', consecutive_failures = 0, updated_at = ? WHERE id = ?")
          .run(now, row.task_id);
      } else if (nextState === 'failed' || nextState === 'abandoned') {
        db.prepare("UPDATE weave_team_dispatches SET status = 'failed', updated_at = ? WHERE id = ?")
          .run(now, row.dispatch_id);
        const taskRow = db.prepare('SELECT consecutive_failures FROM weave_team_tasks WHERE id = ?').get(row.task_id);
        const nextFails = Number(taskRow?.consecutive_failures || 0) + 1;
        const nextTaskStatus = nextFails >= MAX_CONSECUTIVE_FAILURES ? 'circuit_broken' : 'failed';
        db.prepare('UPDATE weave_team_tasks SET status = ?, consecutive_failures = ?, updated_at = ? WHERE id = ?')
          .run(nextTaskStatus, nextFails, now, row.task_id);
      } else if (nextState === 'fenced') {
        db.prepare("UPDATE weave_team_dispatches SET status = 'fenced', fenced_at = ?, updated_at = ? WHERE id = ?")
          .run(now, now, row.dispatch_id);
      }
    });

    return getPlacement(requestKey);
  }

  function markAdvisoryConflict(requestKey, conflict = true) {
    const db = resolveDb().db;
    db.prepare('UPDATE weave_remote_placements SET advisory_conflict = ?, updated_at = ? WHERE request_key = ?')
      .run(conflict ? 1 : 0, Date.now(), requestKey);
    return getPlacement(requestKey);
  }

  /**
   * Immediately fences every non-terminal placement on `hostId` when remote
   * `ownerGeneration` exceeds our local claimed generation.
   */
  function fenceHostPlacements(hostId, remoteOwnerGeneration) {
    const studio = resolveDb();
    const db = studio.db;
    const now = Date.now();
    const inFlight = db.prepare(`
      SELECT request_key, state, dispatch_id
      FROM weave_remote_placements
      WHERE host_id = ? AND state NOT IN ('exited', 'stopped', 'failed', 'abandoned', 'fenced')
    `).all(hostId);

    studio.transaction(() => {
      for (const row of inFlight) {
        assertLegalPlacementTransition(row.state, 'fenced');
        db.prepare(`
          UPDATE weave_remote_placements
          SET state = 'fenced', finished_at = ?, failure_reason = ?, updated_at = ?
          WHERE request_key = ?
        `).run(now, `远端 ownerGeneration (${remoteOwnerGeneration}) 已超越本机所有权代际`, now, row.request_key);
        db.prepare("UPDATE weave_team_dispatches SET status = 'fenced', fenced_at = ?, updated_at = ? WHERE id = ?")
          .run(now, now, row.dispatch_id);
        db.prepare("UPDATE weave_team_messages SET status = 'fenced' WHERE request_key = ? AND status = 'queued'")
          .run(row.request_key);
      }
    });

    return inFlight.map((row) => row.request_key);
  }

  /**
   * WAL-First crash recovery executed on startup:
   * - `reserved` with `never_sent_at IS NULL` -> `start_unknown`
   * - `dispatching` with `accepted_at IS NULL` -> `start_unknown`
   * - `stopping` -> `stop_unknown`
   */
  function recoverInFlightOnStartup() {
    const db = resolveDb().db;
    const recovered = [];
    const rows = db.prepare(`
      SELECT request_key, state, never_sent_at, accepted_at
      FROM weave_remote_placements
      WHERE state IN ('reserved', 'dispatching', 'stopping')
    `).all();

    for (const row of rows) {
      if (row.state === 'reserved' && !row.never_sent_at) {
        transitionPlacement(row.request_key, 'start_unknown', {
          failureReason: 'Home 进程异常重启，reserved 阶段缺少 never_sent_at 标记，需对账确认',
        });
        recovered.push({ requestKey: row.request_key, from: 'reserved', to: 'start_unknown' });
      } else if (row.state === 'dispatching' && !row.accepted_at) {
        transitionPlacement(row.request_key, 'start_unknown', {
          failureReason: 'Home 进程异常重启，dispatching 阶段未收到 wrapper 回执，需对账确认',
        });
        recovered.push({ requestKey: row.request_key, from: 'dispatching', to: 'start_unknown' });
      } else if (row.state === 'stopping') {
        transitionPlacement(row.request_key, 'stop_unknown', {
          failureReason: 'Home 进程异常重启，stopping 阶段需对账确认进程是否已退出',
        });
        recovered.push({ requestKey: row.request_key, from: 'stopping', to: 'stop_unknown' });
      }
    }
    return recovered;
  }

  function adjudicatePlacement(requestKey, decision, note = '') {
    const current = getPlacement(requestKey);
    if (!current) throw makeInvariantError('PLACEMENT_NOT_FOUND', `找不到任务放置记录 ${requestKey}`);
    const cleanNote = String(note || '').trim().slice(0, 300);

    if (current.state === 'start_unknown') {
      if (decision === 'confirm_running') {
        return transitionPlacement(requestKey, 'running', { adjudicationNote: cleanNote || '人工确认仍在运行' });
      }
      if (decision === 'confirm_never_started') {
        return transitionPlacement(requestKey, 'failed', {
          failureReason: '人工裁决：确认未启动',
          adjudicationNote: cleanNote || '人工确认未启动',
        });
      }
      if (decision === 'abandon') {
        return transitionPlacement(requestKey, 'abandoned', {
          failureReason: '人工裁决放弃（远端可能残留孤儿进程）',
          adjudicationNote: cleanNote || '人工标记放弃',
        });
      }
    } else if (current.state === 'stop_unknown') {
      if (decision === 'confirm_stopped') {
        return transitionPlacement(requestKey, 'stopped', { adjudicationNote: cleanNote || '人工确认已停止' });
      }
      if (decision === 'confirm_running') {
        return transitionPlacement(requestKey, 'running', { adjudicationNote: cleanNote || '人工确认仍在运行' });
      }
      if (decision === 'abandon') {
        return transitionPlacement(requestKey, 'abandoned', {
          failureReason: '人工裁决放弃（需手动清理远端进程）',
          adjudicationNote: cleanNote || '人工标记放弃',
        });
      }
    }

    throw makeInvariantError(
      'ILLEGAL_TRANSITION',
      `状态 ${current.state} 不支持人工裁决操作「${decision}」`,
    );
  }

  function enqueueMessage({ requestKey, direction = 'home_to_remote', kind = 'text', payload = {}, seq } = {}) {
    const db = resolveDb().db;
    const nextSeq = Number.isInteger(seq) && seq >= 1
      ? seq
      : ((Number(db.prepare('SELECT MAX(seq) AS m FROM weave_team_messages WHERE request_key = ?').get(requestKey)?.m) || 0) + 1);
    const id = crypto.randomUUID();
    const now = Date.now();
    // Idempotent insert keyed by UNIQUE(request_key, seq)
    const info = db.prepare(`
      INSERT OR IGNORE INTO weave_team_messages(id, request_key, seq, direction, kind, payload_json, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)
    `).run(id, requestKey, nextSeq, direction, kind, JSON.stringify(payload), now);
    const row = db.prepare('SELECT * FROM weave_team_messages WHERE request_key = ? AND seq = ?').get(requestKey, nextSeq);
    return {
      inserted: info.changes > 0,
      id: row.id,
      requestKey: row.request_key,
      seq: Number(row.seq),
      direction: row.direction,
      kind: row.kind,
      payload: JSON.parse(row.payload_json || '{}'),
      status: row.status,
    };
  }

  function markMessageDelivered(requestKey, seq) {
    const db = resolveDb().db;
    db.prepare("UPDATE weave_team_messages SET status = 'delivered', delivered_at = ? WHERE request_key = ? AND seq = ?")
      .run(Date.now(), requestKey, seq);
  }

  function listMessages(requestKey) {
    const db = resolveDb().db;
    return db.prepare('SELECT * FROM weave_team_messages WHERE request_key = ? ORDER BY seq ASC').all(requestKey).map((row) => ({
      id: row.id,
      requestKey: row.request_key,
      seq: Number(row.seq),
      direction: row.direction,
      kind: row.kind,
      payload: JSON.parse(row.payload_json || '{}'),
      status: row.status,
      createdAt: Number(row.created_at),
      deliveredAt: row.delivered_at ?? null,
    }));
  }

  function hasUnsettledPlacements(hostId) {
    const db = resolveDb().db;
    const row = db.prepare(`
      SELECT COUNT(*) AS c FROM weave_remote_placements
      WHERE host_id = ? AND state NOT IN ('exited', 'stopped', 'failed', 'abandoned', 'fenced')
    `).get(hostId);
    return Number(row?.c || 0) > 0;
  }

  return {
    homeInstanceId: instanceId,
    getOwnership,
    recordOwnership,
    createTask,
    reservePlacement,
    transitionPlacement,
    markAdvisoryConflict,
    fenceHostPlacements,
    recoverInFlightOnStartup,
    adjudicatePlacement,
    enqueueMessage,
    markMessageDelivered,
    listMessages,
    getPlacement,
    listPlacements,
    hasUnsettledPlacements,
  };
}

module.exports = {
  MAX_NESTING_DEPTH,
  MAX_CONSECUTIVE_FAILURES,
  TERMINAL_PLACEMENT_STATES,
  LEGAL_PLACEMENT_TRANSITIONS,
  isTerminalPlacementState,
  assertLegalPlacementTransition,
  assertMutateFence,
  createPlacementStore,
};
