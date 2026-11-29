/**
 * Two-phase external action audit & crash-recovery lock for Scheduled Plan runs.
 *
 * Enforces four hard invariants across parent and nested subagent conversations:
 * 1. Startup reconciliation runs synchronously before Durable `harness.resume()`
 *    and scheduler recovery, converting stale `pending` rows into `unknown` and
 *    setting `plan_runs.needs_review_lock = 1`.
 * 2. Every audited external action writes a synchronous `pending` row to SQLite
 *    before execution (`beforeTool`), and writes its terminal outcome before
 *    Durable settlement (`afterTool`).
 * 3. Once `needs_review_lock = 1` or any `unknown` / duplicate `tool_call_id`
 *    exists for the run, `beforeTool` immediately blocks any further external
 *    actions in the parent AND all descendant subagent conversations.
 * 4. Breakpoint C (crash after `afterTool` committed terminal status, before
 *    Durable `settle`) preserves the terminal status (`succeeded`/`failed`),
 *    marks `settlement_interrupted = 1`, locks `needs_review_lock = 1`, and
 *    prevents the run from ever settling as `succeeded`.
 */

const { randomUUID } = require('node:crypto');
const { classifyToolCapability } = require('./unattended-plan-guard.cjs');

const AUDITED_BROWSER_MUTATING_TOOLS = new Set([
  'browser_click',
  'browser_type',
  'browser_press',
  'browser_drag',
  'browser_select',
  'browser_dialog',
  'browser_evaluate',
  'browser_cdp',
]);

const AUDITED_ACTION_CATEGORIES = new Set([
  'external_write',
  'messaging',
  'shell',
  'desktop_control',
  'browser_external',
  'browser_interact',
]);

const LOCK_BLOCK_MESSAGE = '计划运行存在未确认或恢复中断的外部动作，已进入待核对锁定状态，禁止继续执行新的外部动作。';
const DUPLICATE_CALL_BLOCK_MESSAGE = '检测到同一外部动作调用在未结清状态下重试（断点 A），已转为未知状态并锁定本次运行，等待人工核对。';

function clipText(value, max = 500) {
  const text = String(value || '').trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function summarizeActionCall(call, category) {
  const name = String(call?.name || 'unknown').trim();
  const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};
  if (name.toLowerCase() === 'bash' && typeof args.command === 'string') {
    return clipText(`bash: ${args.command.replace(/\s+/g, ' ')}`, 240);
  }
  const candidateKeys = ['url', 'endpoint', 'to', 'recipient', 'channel', 'chat_id', 'target', 'path', 'action', 'title', 'subject'];
  const hints = [];
  for (const key of candidateKeys) {
    if (typeof args[key] === 'string' && args[key].trim()) {
      hints.push(`${key}=${args[key].trim()}`);
      if (hints.length >= 2) break;
    }
  }
  if (hints.length) return clipText(`${name} (${hints.join(', ')})`, 240);
  return clipText(`${name} [${category}]`, 240);
}

/**
 * Determine whether a tool call requires two-phase external action auditing.
 * Pure local reads/writes and observation tools return `{ audited: false }`.
 */
function isAuditedExternalAction(call) {
  const rawName = String(call?.name || '').trim();
  const key = rawName.toLowerCase();
  if (!key) return { audited: false, category: 'local', summary: '' };

  if (AUDITED_BROWSER_MUTATING_TOOLS.has(key)) {
    return {
      audited: true,
      category: 'browser_interact',
      summary: summarizeActionCall(call, 'browser_interact'),
    };
  }
  const classified = classifyToolCapability(call);
  if (AUDITED_ACTION_CATEGORIES.has(classified.category)) {
    return {
      audited: true,
      category: classified.category,
      summary: summarizeActionCall(call, classified.category),
    };
  }
  return {
    audited: false,
    category: classified.category,
    summary: '',
  };
}

function mapActionRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    runId: row.run_id,
    conversationId: row.conversation_id || '',
    toolCallId: row.tool_call_id || '',
    toolName: row.tool_name,
    category: row.category,
    summary: row.summary || '',
    status: row.status,
    settlementInterrupted: Boolean(row.settlement_interrupted),
    createdAt: row.created_at,
    finishedAt: row.finished_at ?? null,
    detail: row.detail || '',
  };
}

function listPlanRunActions(studio, runId) {
  if (!studio?.db || !runId) return [];
  return studio.db.prepare(`
    SELECT * FROM plan_run_actions
    WHERE run_id = ?
    ORDER BY created_at ASC, rowid ASC
  `).all(String(runId)).map(mapActionRow);
}

function isPlanRunLockedForReview(studio, runId) {
  if (!studio?.db || !runId) return false;
  const id = String(runId);
  const runRow = studio.db.prepare('SELECT needs_review_lock FROM plan_runs WHERE id = ?').get(id);
  if (runRow && Boolean(runRow.needs_review_lock)) return true;
  const unresolved = studio.db.prepare(`
    SELECT 1 AS found FROM plan_run_actions
    WHERE run_id = ? AND (status IN ('pending', 'unknown') OR settlement_interrupted = 1)
    LIMIT 1
  `).get(id);
  return Boolean(unresolved);
}

/**
 * Reconcile interrupted plan runs synchronously before Durable recovery or
 * scheduler resume. Converts any `pending` external action row on active runs
 * into `unknown` and persists `plan_runs.needs_review_lock = 1`.
 */
function reconcileInterruptedPlanRuns(studio, { runId, now = Date.now() } = {}) {
  if (!studio?.db) return { reconciledRunIds: [], convertedActionIds: [] };
  return studio.transaction(() => {
    const scopeRunIds = runId
      ? [String(runId)]
      : studio.db.prepare("SELECT id FROM plan_runs WHERE status IN ('queued', 'running')").all().map((row) => row.id);
    if (!scopeRunIds.length) return { reconciledRunIds: [], convertedActionIds: [] };

    const reconciledRunIds = new Set();
    const convertedActionIds = [];
    const findPending = studio.db.prepare(`
      SELECT id FROM plan_run_actions
      WHERE run_id = ? AND status = 'pending'
    `);
    const markUnknown = studio.db.prepare(`
      UPDATE plan_run_actions
      SET status = 'unknown',
          finished_at = COALESCE(finished_at, ?),
          detail = CASE WHEN detail = '' THEN ? ELSE detail END
      WHERE id = ? AND status = 'pending'
    `);
    const hasNeedsReviewTrigger = studio.db.prepare(`
      SELECT 1 AS found FROM plan_run_actions
      WHERE run_id = ? AND (status = 'unknown' OR settlement_interrupted = 1)
      LIMIT 1
    `);
    const lockRun = studio.db.prepare(`
      UPDATE plan_runs SET needs_review_lock = 1
      WHERE id = ? AND needs_review_lock = 0
    `);

    for (const id of scopeRunIds) {
      const pendingRows = findPending.all(id);
      for (const row of pendingRows) {
        markUnknown.run(now, '进程重启导致动作执行结果未知，需人工核对', row.id);
        convertedActionIds.push(row.id);
        reconciledRunIds.add(id);
      }
      if (pendingRows.length > 0 || hasNeedsReviewTrigger.get(id)) {
        const res = lockRun.run(id);
        if (res.changes > 0 || pendingRows.length > 0) reconciledRunIds.add(id);
      }
    }
    return {
      reconciledRunIds: [...reconciledRunIds],
      convertedActionIds,
    };
  });
}

function evaluateLockInsideTransaction(db, { runId, toolCallId = '', now = Date.now() }) {
  const id = String(runId);
  const callId = String(toolCallId || '').trim();
  const runRow = db.prepare('SELECT id, needs_review_lock FROM plan_runs WHERE id = ?').get(id);
  if (!runRow) return { blocked: false };

  // Check duplicate toolCallId FIRST so Breakpoint A retry always flips stale pending -> unknown.
  if (callId) {
    const existing = db.prepare(`
      SELECT id, status FROM plan_run_actions
      WHERE run_id = ? AND tool_call_id = ? AND status IN ('pending', 'succeeded', 'failed', 'unknown')
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(id, callId);
    if (existing) {
      if (existing.status === 'pending') {
        db.prepare(`
          UPDATE plan_run_actions
          SET status = 'unknown',
              finished_at = COALESCE(finished_at, ?),
              detail = CASE WHEN detail = '' THEN ? ELSE detail END
          WHERE id = ? AND status = 'pending'
        `).run(now, '动作记录已存在但状态未结清（断点 A 重试拦截），需人工核对', existing.id);
      }
      db.prepare('UPDATE plan_runs SET needs_review_lock = 1 WHERE id = ?').run(id);
      return {
        blocked: true,
        reason: 'duplicate_tool_call_id',
        actionId: existing.id,
        message: DUPLICATE_CALL_BLOCK_MESSAGE,
      };
    }
  }

  if (Boolean(runRow.needs_review_lock)) {
    return {
      blocked: true,
      reason: 'needs_review_lock',
      message: LOCK_BLOCK_MESSAGE,
    };
  }

  const unknownRow = db.prepare(`
    SELECT id FROM plan_run_actions
    WHERE run_id = ? AND status = 'unknown'
    LIMIT 1
  `).get(id);
  if (unknownRow) {
    db.prepare('UPDATE plan_runs SET needs_review_lock = 1 WHERE id = ?').run(id);
    return {
      blocked: true,
      reason: 'unknown_action_exists',
      actionId: unknownRow.id,
      message: LOCK_BLOCK_MESSAGE,
    };
  }

  return { blocked: false };
}

/**
 * Synchronous pre-execution lock check (`beforeTool`).
 * Allows healthy parallel tool calls (different `toolCallId`, lock === 0, no `unknown`),
 * while blocking Breakpoint A retries and any locked/uncertain run.
 */
function checkPlanActionLock(studio, { runId, toolCallId = '', now = Date.now() }) {
  if (!studio?.db || !runId) return { blocked: false };
  return studio.transaction(() => evaluateLockInsideTransaction(studio.db, { runId, toolCallId, now }));
}

/**
 * Phase 1 of two-phase external action audit (`beforeTool`, immediately before approval).
 * Atomically re-checks lock invariants and persists a `pending` row to SQLite.
 */
function beginPlanActionAudit(studio, {
  runId,
  conversationId = '',
  toolCallId = '',
  toolName,
  category,
  summary = '',
  now = Date.now(),
}) {
  if (!studio?.db || !runId) return { blocked: false, id: '' };
  return studio.transaction(() => {
    const lock = evaluateLockInsideTransaction(studio.db, { runId, toolCallId, now });
    if (lock.blocked) return lock;

    const actionId = randomUUID();
    studio.db.prepare(`
      INSERT INTO plan_run_actions(
        id, run_id, conversation_id, tool_call_id, tool_name, category,
        summary, status, settlement_interrupted, created_at, finished_at, detail
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, NULL, '')
    `).run(
      actionId,
      String(runId),
      String(conversationId || ''),
      String(toolCallId || ''),
      String(toolName || 'unknown'),
      String(category || 'external_write'),
      clipText(summary, 240),
      now,
    );
    return { blocked: false, id: actionId };
  });
}

/**
 * Record an external action call that was blocked before execution.
 * Preserves existing non-blocked records for the same `(runId, toolCallId)`
 * (such as Breakpoint A's `unknown` record).
 */
function recordBlockedPlanAction(studio, {
  runId,
  conversationId = '',
  toolCallId = '',
  toolName,
  category,
  summary = '',
  detail = '',
  now = Date.now(),
}) {
  if (!studio?.db || !runId) return null;
  return studio.transaction(() => {
    const id = String(runId);
    const callId = String(toolCallId || '').trim();
    const runExists = studio.db.prepare('SELECT 1 FROM plan_runs WHERE id = ?').get(id);
    if (!runExists) return null;
    if (callId) {
      const existing = studio.db.prepare(`
        SELECT id, status FROM plan_run_actions
        WHERE run_id = ? AND tool_call_id = ?
        LIMIT 1
      `).get(id, callId);
      if (existing) return existing.id;
    }
    const actionId = randomUUID();
    studio.db.prepare(`
      INSERT INTO plan_run_actions(
        id, run_id, conversation_id, tool_call_id, tool_name, category,
        summary, status, settlement_interrupted, created_at, finished_at, detail
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'blocked', 0, ?, ?, ?)
    `).run(
      actionId,
      id,
      String(conversationId || ''),
      callId,
      String(toolName || 'unknown'),
      String(category || 'external_write'),
      clipText(summary, 240),
      now,
      now,
      clipText(detail, 500),
    );
    return actionId;
  });
}

/**
 * Phase 2 of two-phase external action audit (`afterTool`, before Durable settlement).
 *
 * Handles normal completion (`succeeded`/`failed`), Breakpoint B (`interrupted`
 * while `pending`/`unknown` -> `unknown` + `settlement_interrupted = 1` + lock),
 * and Breakpoint C (`interrupted` after terminal `succeeded`/`failed` -> preserve
 * terminal status + `settlement_interrupted = 1` + lock).
 */
function completePlanActionAudit(studio, {
  runId,
  conversationId = '',
  toolCallId = '',
  toolName = '',
  category = 'external_write',
  summary = '',
  status = 'succeeded',
  detail = '',
  interrupted = false,
  now = Date.now(),
}) {
  if (!studio?.db || !runId) return { updated: false };
  return studio.transaction(() => {
    const id = String(runId);
    const callId = String(toolCallId || '').trim();
    const runExists = studio.db.prepare('SELECT 1 FROM plan_runs WHERE id = ?').get(id);
    if (!runExists) return { updated: false };

    const existing = callId
      ? studio.db.prepare(`
          SELECT * FROM plan_run_actions
          WHERE run_id = ? AND tool_call_id = ? AND status != 'blocked'
          ORDER BY created_at DESC, rowid DESC
          LIMIT 1
        `).get(id, callId)
      : null;

    if (interrupted) {
      studio.db.prepare('UPDATE plan_runs SET needs_review_lock = 1 WHERE id = ?').run(id);
      if (existing && (existing.status === 'succeeded' || existing.status === 'failed')) {
        // Breakpoint C: terminal action result already recorded before crash;
        // preserve its terminal status, flag settlement interruption, and lock the run.
        const nextDetail = existing.detail
          ? existing.detail
          : clipText(detail || '动作已完成但 Durable 结账前进程中断，已保留终态并锁定等待核对', 500);
        studio.db.prepare(`
          UPDATE plan_run_actions
          SET settlement_interrupted = 1,
              detail = ?
          WHERE id = ?
        `).run(nextDetail, existing.id);
        return {
          updated: true,
          id: existing.id,
          status: existing.status,
          settlementInterrupted: true,
          preservedTerminal: true,
          locked: true,
        };
      }
      if (existing) {
        // Breakpoint B: interrupted before terminal audit write -> unknown + locked.
        const nextDetail = clipText(detail || existing.detail || '工具执行期间进程中断，结果未知，需人工核对', 500);
        studio.db.prepare(`
          UPDATE plan_run_actions
          SET status = 'unknown',
              settlement_interrupted = 1,
              finished_at = COALESCE(finished_at, ?),
              detail = ?
          WHERE id = ?
        `).run(now, nextDetail, existing.id);
        return {
          updated: true,
          id: existing.id,
          status: 'unknown',
          settlementInterrupted: true,
          preservedTerminal: false,
          locked: true,
        };
      }
      const actionId = randomUUID();
      studio.db.prepare(`
        INSERT INTO plan_run_actions(
          id, run_id, conversation_id, tool_call_id, tool_name, category,
          summary, status, settlement_interrupted, created_at, finished_at, detail
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'unknown', 1, ?, ?, ?)
      `).run(
        actionId,
        id,
        String(conversationId || ''),
        callId,
        String(toolName || 'unknown'),
        String(category || 'external_write'),
        clipText(summary, 240),
        now,
        now,
        clipText(detail || '工具执行期间进程中断，结果未知，需人工核对', 500),
      );
      return {
        updated: true,
        id: actionId,
        status: 'unknown',
        settlementInterrupted: true,
        preservedTerminal: false,
        locked: true,
      };
    }

    const nextStatus = status === 'failed' ? 'failed' : status === 'unknown' ? 'unknown' : 'succeeded';
    if (nextStatus === 'unknown') {
      studio.db.prepare('UPDATE plan_runs SET needs_review_lock = 1 WHERE id = ?').run(id);
    }
    if (!existing) return { updated: false, missing: true };
    // Never downgrade an already-unknown action back to succeeded/failed without explicit verification.
    if (existing.status === 'unknown') {
      return {
        updated: false,
        id: existing.id,
        status: 'unknown',
        locked: true,
      };
    }
    studio.db.prepare(`
      UPDATE plan_run_actions
      SET status = ?, finished_at = ?, detail = ?
      WHERE id = ?
    `).run(nextStatus, now, clipText(detail, 500), existing.id);
    return {
      updated: true,
      id: existing.id,
      status: nextStatus,
      locked: nextStatus === 'unknown',
    };
  });
}

/**
 * Optional post-recovery result-verification hook for tools/providers that
 * support receipt or idempotency lookup. Actions that cannot be verified stay
 * `unknown` and keep the run locked in `needs_review`.
 */
async function verifyUnknownPlanActions(studio, {
  runId,
  verifyActionOutcome,
  unlockWhenResolved = false,
  now = Date.now(),
} = {}) {
  if (!studio?.db || !runId) return { checked: 0, resolved: 0, remainingUnknown: 0, unlocked: false };
  const id = String(runId);
  const unknownRows = studio.db.prepare(`
    SELECT * FROM plan_run_actions
    WHERE run_id = ? AND status = 'unknown'
    ORDER BY created_at ASC, rowid ASC
  `).all(id).map(mapActionRow);

  if (!unknownRows.length || typeof verifyActionOutcome !== 'function') {
    return {
      checked: 0,
      resolved: 0,
      remainingUnknown: unknownRows.length,
      unlocked: false,
    };
  }

  let resolved = 0;
  for (const action of unknownRows) {
    let verdict;
    try {
      verdict = await verifyActionOutcome(action);
    } catch {
      verdict = null;
    }
    if (verdict?.verified === true && (verdict.status === 'succeeded' || verdict.status === 'failed')) {
      studio.transaction(() => {
        const res = studio.db.prepare(`
          UPDATE plan_run_actions
          SET status = ?,
              finished_at = COALESCE(finished_at, ?),
              detail = ?
          WHERE id = ? AND status = 'unknown'
        `).run(
          verdict.status,
          now,
          clipText(verdict.detail || `已通过外部回执校验确认：${verdict.status}`, 500),
          action.id,
        );
        if (res.changes > 0) resolved += 1;
      });
    }
  }

  const remaining = studio.transaction(() => {
    const remainingUnknown = Number(studio.db.prepare(`
      SELECT COUNT(*) AS count FROM plan_run_actions
      WHERE run_id = ? AND status = 'unknown'
    `).get(id).count);
    const remainingInterrupted = Number(studio.db.prepare(`
      SELECT COUNT(*) AS count FROM plan_run_actions
      WHERE run_id = ? AND settlement_interrupted = 1
    `).get(id).count);
    let unlocked = false;
    if (unlockWhenResolved && remainingUnknown === 0 && remainingInterrupted === 0) {
      const res = studio.db.prepare('UPDATE plan_runs SET needs_review_lock = 0 WHERE id = ?').run(id);
      unlocked = res.changes > 0;
    }
    return { remainingUnknown, unlocked };
  });

  return {
    checked: unknownRows.length,
    resolved,
    remainingUnknown: remaining.remainingUnknown,
    unlocked: remaining.unlocked,
  };
}

module.exports = {
  AUDITED_ACTION_CATEGORIES,
  AUDITED_BROWSER_MUTATING_TOOLS,
  DUPLICATE_CALL_BLOCK_MESSAGE,
  LOCK_BLOCK_MESSAGE,
  beginPlanActionAudit,
  checkPlanActionLock,
  completePlanActionAudit,
  isAuditedExternalAction,
  isPlanRunLockedForReview,
  listPlanRunActions,
  reconcileInterruptedPlanRuns,
  recordBlockedPlanAction,
  verifyUnknownPlanActions,
};
