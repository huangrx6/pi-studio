'use strict';

/**
 * Multi-Agent Workbench v2.0 — Unified Thread Store, Shared Blackboard,
 * Scoped Push Projection, Pull-on-Demand Artifacts, and 2-Bucket Attention Inbox.
 *
 * Single first-class entity: `team_threads` (2-level tree max:
 * `standalone`, `orchestrator -> worker`, `race_group -> worker`).
 */

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { collectRoundSubtree } = require('./team-round-graph.cjs');
const {
  ENGINE_PERMISSION_MODES,
  ENGINE_REASONING_LEVELS,
  isValidEngineId,
} = require('./engines/catalog.cjs');
const { resolveThreadExecution } = require('./agent-resolver.cjs');
const { ensureTeamBotBindingRow, getTeamBot, listTeamBots, getTeamSettings } = require('./team-store.cjs');

const THREAD_KINDS = new Set(['standalone', 'orchestrator', 'worker', 'race_group']);
const DISPLAY_STATES = new Set(['pending', 'running', 'needs_you', 'ready', 'settled']);
const ISOLATION_MODES = new Set(['worktree', 'workspace']);
const VERIFY_STATUSES = new Set(['none', 'running', 'passed', 'failed']);
const REVIEW_VERDICTS = new Set(['', 'approved', 'commented', 'changes_requested']);
const EVENT_KINDS = new Set([
  'user_message',
  'agent_turn',
  'plan_proposal',
  'permission_request',
  'escalation',
  'child_receipt',
  'system_notice',
]);
const PERMISSION_SET = new Set(ENGINE_PERMISSION_MODES);
const REASONING_SET = new Set(ENGINE_REASONING_LEVELS);

const MAX_BLACKBOARD_DATA_BYTES = 128 * 1024;
const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;

function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function cleanSingleLine(value, fallback = '', maxLength = 140) {
  const text = typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim() : '';
  return (text || fallback).slice(0, maxLength);
}

function cleanMultiline(value, maxLength = 32_000) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, maxLength);
}

function cleanInputKeys(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(
    raw
      .map((item) => String(item || '').trim())
      .filter((k) => /^[a-zA-Z0-9._-]{1,120}$/.test(k)),
  )].slice(0, 64);
}

function sanitizeBlackboardKey(raw) {
  const key = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+|\.+$/g, '').slice(0, 80);
  if (!key) throw new Error('黑板条目键名不能为空');
  return key;
}

function sanitizeArtifactFilename(raw) {
  const base = path.basename(String(raw || '').trim()).replace(/[^a-zA-Z0-9._-]+/g, '_');
  if (!base || base === '.' || base === '..') throw new Error('无效的产物文件名');
  return base.slice(0, 120);
}

function requireRegisteredWorkspace(studio, cwd) {
  const resolved = typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd) : '';
  if (!resolved || !path.isAbsolute(resolved)) {
    throw new Error('请选择有效的项目目录');
  }
  if (!studio.getWorkspace(resolved)) {
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      studio.upsertWorkspace({ cwd: resolved });
    } else {
      throw new Error('项目目录不存在或未登记');
    }
  }
  return resolved;
}

function mapThreadRow(row, depMap = null) {
  if (!row) return null;
  const dependsOnIds = depMap ? (depMap.get(row.id) || []) : [];
  return {
    id: row.id,
    seqNo: Number(row.seq_no || 0),
    workspace: row.workspace,
    kind: THREAD_KINDS.has(row.kind) ? row.kind : 'standalone',
    parentThreadId: row.parent_thread_id || '',
    title: row.title || '未命名线程',
    description: row.description || '',
    acceptanceCriteria: row.acceptance_criteria || '',
    displayState: DISPLAY_STATES.has(row.display_state) ? row.display_state : 'pending',
    internalSubstate: row.display_state === 'ready' && row.kind !== 'race_group'
      ? (row.changed_files > 0 ? 'in_review' : 'answered') : row.internal_substate || 'draft',
    botPresetId: row.bot_preset_id || '',
    engineId: isValidEngineId(row.engine_id) ? row.engine_id : 'pi-studio',
    model: row.model || '',
    reasoning: REASONING_SET.has(row.reasoning) ? row.reasoning : 'default',
    permissionMode: PERMISSION_SET.has(row.permission_mode) ? row.permission_mode : 'cli_default',
    isolation: ISOLATION_MODES.has(row.isolation) ? row.isolation : 'worktree',
    worktreeId: row.worktree_id || '',
    branchName: row.branch_name || '',
    baseBranch: row.base_branch || '',
    executionHostId: row.execution_host_id || 'local',
    engineSessionId: row.engine_session_id || '',
    durableConversationId: row.durable_conversation_id || '',
    inputKeys: parseJson(row.input_keys_json, []),
    resultEnvelope: parseJson(row.result_envelope_json, null),
    boardNodes: parseJson(row.board_nodes_json, []),
    boardStyle: row.board_style || undefined,
    boardThumbnailSvg: typeof row.board_thumbnail_svg === 'string' ? row.board_thumbnail_svg : '',
    verifyStatus: VERIFY_STATUSES.has(row.verify_status) ? row.verify_status : 'none',
    verifySummary: parseJson(row.verify_summary_json, {}),
    reviewVerdict: REVIEW_VERDICTS.has(row.review_verdict) ? row.review_verdict : '',
    addedLines: Number(row.added_lines || 0),
    removedLines: Number(row.removed_lines || 0),
    changedFiles: Number(row.changed_files || 0),
    totalTokens: Number(row.total_tokens || 0),
    totalCostUsd: Number(row.total_cost_usd || 0),
    autoRelayCount: Number(row.auto_relay_count || 0),
    autoAdvance: row.auto_advance !== 0,
    winnerThreadId: row.winner_thread_id || '',
    lastError: row.last_error || '',
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
    settledAt: row.settled_at === null || row.settled_at === undefined ? undefined : Number(row.settled_at),
    dependsOnIds,
  };
}

function isFinishedAnswer(event) {
  const payload = event?.payload;
  return event?.kind === 'agent_turn' && event.resolved && !payload?.streaming &&
    !payload?.error && !payload?.stopped && !payload?.interrupted && !payload?.cancelled &&
    payload?.hasAnswer !== false && Boolean(event.content?.trim());
}

// Pre-flag transcripts stored completion notices in the answer column.
const legacyNotices = new Set(['执行已手动停止', '已停止执行', '已完成本轮执行']);

function mapEventRow(row) {
  if (!row) return null;
  const payload = parseJson(row.payload_json, {});
  if (row.kind === 'agent_turn' && payload.hasAnswer === undefined && legacyNotices.has(row.content?.trim())) {
    payload.hasAnswer = false;
  }
  return {
    id: row.id,
    threadId: row.thread_id,
    turnNo: Number(row.turn_no || 0),
    kind: EVENT_KINDS.has(row.kind) ? row.kind : 'system_notice',
    content: row.content || '',
    payload,
    resolved: Boolean(row.resolved),
    createdAt: Number(row.created_at || 0),
  };
}

function mapBlackboardRow(row) {
  if (!row) return null;
  return {
    rootThreadId: row.root_thread_id,
    key: row.entry_key,
    producerThreadId: row.producer_thread_id || '',
    summary: row.summary || '',
    data: parseJson(row.data_json, {}),
    artifacts: parseJson(row.artifacts_json, []),
    codeRef: parseJson(row.code_ref_json, {}),
    updatedAt: Number(row.updated_at || 0),
  };
}

function loadDependencyMap(studio, threadIds = null) {
  const map = new Map();
  let rows;
  if (Array.isArray(threadIds) && threadIds.length > 0) {
    const placeholders = threadIds.map(() => '?').join(',');
    rows = studio.db.prepare(
      `SELECT thread_id, depends_on_thread_id FROM weave_team_thread_dependencies WHERE thread_id IN (${placeholders})`,
    ).all(...threadIds);
  } else if (threadIds === null) {
    rows = studio.db.prepare(
      'SELECT thread_id, depends_on_thread_id FROM weave_team_thread_dependencies',
    ).all();
  } else {
    rows = [];
  }
  for (const row of rows) {
    if (!map.has(row.thread_id)) map.set(row.thread_id, []);
    map.get(row.thread_id).push(row.depends_on_thread_id);
  }
  return map;
}

function listThreads(workspace, { includeSettled = true, parentThreadId } = {}) {
  const studio = getStudioDatabase();
  const clauses = [];
  const params = [];
  if (typeof workspace === 'string' && workspace.trim()) {
    clauses.push('workspace = ?');
    params.push(path.resolve(workspace));
  }
  if (!includeSettled) {
    clauses.push("display_state <> 'settled'");
  }
  if (parentThreadId !== undefined) {
    if (parentThreadId === '' || parentThreadId === null) {
      clauses.push('parent_thread_id IS NULL');
    } else {
      clauses.push('parent_thread_id = ?');
      params.push(parentThreadId);
    }
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = studio.db.prepare(
    `SELECT * FROM weave_team_threads ${where} ORDER BY updated_at DESC, seq_no DESC`,
  ).all(...params);
  const depMap = loadDependencyMap(studio, rows.map((r) => r.id));
  return rows.map((row) => mapThreadRow(row, depMap));
}

function getThread(id) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const studio = getStudioDatabase();
  const row = studio.db.prepare('SELECT * FROM weave_team_threads WHERE id = ?').get(id.trim());
  if (!row) return null;
  const depMap = loadDependencyMap(studio, [row.id]);
  return mapThreadRow(row, depMap);
}

function listChildThreads(parentThreadId) {
  if (typeof parentThreadId !== 'string' || !parentThreadId.trim()) return [];
  const studio = getStudioDatabase();
  const rows = studio.db.prepare(
    'SELECT * FROM weave_team_threads WHERE parent_thread_id = ? ORDER BY seq_no ASC, created_at ASC',
  ).all(parentThreadId.trim());
  const depMap = loadDependencyMap(studio, rows.map((r) => r.id));
  return rows.map((row) => mapThreadRow(row, depMap));
}

function nextWorkspaceSeqNo(studio, workspace) {
  const row = studio.db.prepare(
    'SELECT COALESCE(MAX(seq_no), 0) AS max_seq FROM weave_team_threads WHERE workspace = ?',
  ).get(workspace);
  return Number(row?.max_seq || 0) + 1;
}

function executionForPreset(input) {
  if (input.engineId && !isValidEngineId(input.engineId)) throw new Error('无效的执行引擎');
  const botPreset = input.botPresetId ? getTeamBot(input.botPresetId) : null;
  if (input.botPresetId && !botPreset) throw new Error('该智能体已不存在，请重新选择');
  if (botPreset) ensureTeamBotBindingRow(botPreset.id);
  const execution = resolveThreadExecution({
    engineId: isValidEngineId(input.engineId) ? input.engineId : undefined,
    model: input.model == null ? undefined : cleanSingleLine(input.model, '', 256),
    reasoning: REASONING_SET.has(input.reasoning) ? input.reasoning : undefined,
    permissionMode: PERMISSION_SET.has(input.permissionMode) ? input.permissionMode : undefined,
    isolation: ISOLATION_MODES.has(input.isolation) ? input.isolation : undefined,
    executionHostId: cleanSingleLine(input.executionHostId, '', 128),
  }, botPreset, getTeamSettings());
  return { botPresetId: botPreset?.id || null, ...execution };
}

function boardStyle(value) {
  if (value === 'sketch' || value === 'poster') return value;
  if (value == null || value === '') return '';
  throw new Error('未知的绘图风格');
}

function createThread(workspace, input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const resolvedWorkspace = requireRegisteredWorkspace(studio, workspace);
    const kind = THREAD_KINDS.has(input.kind) ? input.kind : 'standalone';
    let parentThreadId = null;
    if (typeof input.parentThreadId === 'string' && input.parentThreadId.trim()) {
      const parent = studio.db.prepare(
        'SELECT id, workspace, kind, parent_thread_id FROM weave_team_threads WHERE id = ?',
      ).get(input.parentThreadId.trim());
      if (!parent) throw new Error('父线程不存在');
      if (parent.workspace !== resolvedWorkspace) throw new Error('子线程必须与父线程位于同一项目');
      if (parent.parent_thread_id) {
        throw new Error('侧边栏线程树最多支持两层嵌套，不能在子线程下继续创建子线程');
      }
      parentThreadId = parent.id;
    }

    const { botPresetId, engineId, model, reasoning, permissionMode, isolation, executionHostId } = executionForPreset(input);
    const title = cleanSingleLine(input.title, '新建智能体线程', 160);
    const description = cleanMultiline(input.description, 32_000);
    const acceptanceCriteria = cleanMultiline(input.acceptanceCriteria, 8_000);
    const displayState = DISPLAY_STATES.has(input.displayState) ? input.displayState : 'pending';
    const internalSubstate = cleanSingleLine(input.internalSubstate, 'draft', 64);
    const inputKeys = cleanInputKeys(input.inputKeys);
    const autoAdvance = input.autoAdvance === undefined ? 1 : (input.autoAdvance ? 1 : 0);

    const id = randomUUID();
    const seqNo = nextWorkspaceSeqNo(studio, resolvedWorkspace);
    const now = Date.now();

    studio.db.prepare(`
      INSERT INTO weave_team_threads (
        id, seq_no, workspace, kind, parent_thread_id, title, description, acceptance_criteria,
        display_state, internal_substate, bot_preset_id, engine_id, model, reasoning,
        permission_mode, isolation, execution_host_id, input_keys_json, auto_advance, board_style,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, seqNo, resolvedWorkspace, kind, parentThreadId, title, description, acceptanceCriteria,
      displayState, internalSubstate, botPresetId, engineId, model, reasoning,
      permissionMode, isolation, executionHostId, JSON.stringify(inputKeys), autoAdvance, boardStyle(input.boardStyle),
      now, now,
    );

    if (Array.isArray(input.dependsOnIds) && input.dependsOnIds.length > 0) {
      setThreadDependenciesInTx(studio, id, input.dependsOnIds);
    }

    return getThread(id);
  });
}

function updateThread(id, patch = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const existing = studio.db.prepare('SELECT * FROM weave_team_threads WHERE id = ?').get(id);
    if (!existing) throw new Error('线程不存在');
    const sets = [];
    const params = [];
    const assign = (col, val) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.title !== undefined) assign('title', cleanSingleLine(patch.title, existing.title, 160));
    if (patch.description !== undefined) assign('description', cleanMultiline(patch.description, 32_000));
    if (patch.acceptanceCriteria !== undefined) assign('acceptance_criteria', cleanMultiline(patch.acceptanceCriteria, 8_000));
    if (patch.displayState !== undefined && DISPLAY_STATES.has(patch.displayState)) {
      assign('display_state', patch.displayState);
      if (patch.displayState === 'settled' && !existing.settled_at) {
        assign('settled_at', Date.now());
      } else if (patch.displayState !== 'settled' && existing.settled_at) {
        assign('settled_at', null);
      }
    }
    if (patch.internalSubstate !== undefined) assign('internal_substate', cleanSingleLine(patch.internalSubstate, 'draft', 64));
    const roleChanged = patch.botPresetId !== undefined && (patch.botPresetId || null) !== existing.bot_preset_id;
    const engineChanged = patch.engineId !== undefined && patch.engineId !== existing.engine_id;
    const hostChanged = patch.executionHostId !== undefined && (patch.executionHostId || 'local') !== existing.execution_host_id;
    if (roleChanged || engineChanged || hostChanged) {
      if (existing.display_state === 'running' || existing.internal_substate === 'awaiting_permission') {
        throw new Error('请在本轮执行结束后切换智能体、引擎或主机');
      }
      if (roleChanged || engineChanged) {
        const next = executionForPreset(roleChanged ? patch : {
          ...patch, botPresetId: existing.bot_preset_id, isolation: patch.isolation ?? existing.isolation,
        });
        patch = { ...patch, ...next };
        if (roleChanged) assign('bot_preset_id', next.botPresetId);
      }
      patch = { ...patch, engineSessionId: '', durableConversationId: '' };
    }
    if (patch.engineId !== undefined && isValidEngineId(patch.engineId)) assign('engine_id', patch.engineId);
    if (patch.model !== undefined) assign('model', cleanSingleLine(patch.model, '', 256));
    if (patch.reasoning !== undefined && REASONING_SET.has(patch.reasoning)) assign('reasoning', patch.reasoning);
    if (patch.permissionMode !== undefined && PERMISSION_SET.has(patch.permissionMode)) assign('permission_mode', patch.permissionMode);
    if (patch.isolation !== undefined && ISOLATION_MODES.has(patch.isolation)) assign('isolation', patch.isolation);
    if (patch.worktreeId !== undefined) assign('worktree_id', String(patch.worktreeId || ''));
    if (patch.branchName !== undefined) assign('branch_name', String(patch.branchName || ''));
    if (patch.baseBranch !== undefined) assign('base_branch', String(patch.baseBranch || ''));
    if (patch.executionHostId !== undefined) assign('execution_host_id', String(patch.executionHostId || 'local'));
    if (patch.engineSessionId !== undefined) assign('engine_session_id', String(patch.engineSessionId || ''));
    if (patch.durableConversationId !== undefined) assign('durable_conversation_id', String(patch.durableConversationId || ''));
    if (patch.inputKeys !== undefined) assign('input_keys_json', JSON.stringify(cleanInputKeys(patch.inputKeys)));
    if (patch.resultEnvelope !== undefined) assign('result_envelope_json', JSON.stringify(patch.resultEnvelope ?? null));
    if (patch.boardStyle !== undefined) assign('board_style', boardStyle(patch.boardStyle));
    if (patch.boardNodes !== undefined) {
      const serialized = JSON.stringify(Array.isArray(patch.boardNodes) ? patch.boardNodes.slice(0, 120) : []);
      assign('board_nodes_json', serialized.slice(0, 256_000));
    }
    if (patch.boardThumbnailSvg !== undefined) {
      assign('board_thumbnail_svg', typeof patch.boardThumbnailSvg === 'string' ? patch.boardThumbnailSvg.slice(0, 16_000) : '');
    }
    if (patch.verifyStatus !== undefined && VERIFY_STATUSES.has(patch.verifyStatus)) assign('verify_status', patch.verifyStatus);
    if (patch.verifySummary !== undefined) assign('verify_summary_json', JSON.stringify(patch.verifySummary || {}));
    if (patch.reviewVerdict !== undefined && REVIEW_VERDICTS.has(patch.reviewVerdict)) assign('review_verdict', patch.reviewVerdict);
    if (patch.addedLines !== undefined) assign('added_lines', Math.max(0, Math.floor(Number(patch.addedLines) || 0)));
    if (patch.removedLines !== undefined) assign('removed_lines', Math.max(0, Math.floor(Number(patch.removedLines) || 0)));
    if (patch.changedFiles !== undefined) assign('changed_files', Math.max(0, Math.floor(Number(patch.changedFiles) || 0)));
    if (patch.totalTokens !== undefined) assign('total_tokens', Math.max(0, Math.floor(Number(patch.totalTokens) || 0)));
    if (patch.totalCostUsd !== undefined) assign('total_cost_usd', Math.max(0, Number(patch.totalCostUsd) || 0));
    if (patch.autoRelayCount !== undefined) assign('auto_relay_count', Math.max(0, Math.floor(Number(patch.autoRelayCount) || 0)));
    if (patch.autoAdvance !== undefined) assign('auto_advance', patch.autoAdvance ? 1 : 0);
    if (patch.winnerThreadId !== undefined) assign('winner_thread_id', String(patch.winnerThreadId || ''));
    if (patch.lastError !== undefined) assign('last_error', String(patch.lastError || '').slice(0, 2_000));
    if (patch.settledAt !== undefined) assign('settled_at', patch.settledAt === null ? null : Number(patch.settledAt));

    if (sets.length > 0) {
      assign('updated_at', Date.now());
      params.push(id);
      studio.db.prepare(`UPDATE weave_team_threads SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    return getThread(id);
  });
}

function setThreadDependenciesInTx(studio, threadId, dependsOnIds) {
  const thread = studio.db.prepare('SELECT id, workspace FROM weave_team_threads WHERE id = ?').get(threadId);
  if (!thread) throw new Error('线程不存在');
  const rawList = Array.isArray(dependsOnIds) ? dependsOnIds : [];
  for (const item of rawList) {
    if (String(item || '').trim() === threadId) {
      throw new Error('线程不能依赖自身');
    }
  }
  const unique = [...new Set(
    rawList
      .map((item) => String(item || '').trim())
      .filter(Boolean),
  )];

  for (const depId of unique) {
    const dep = studio.db.prepare('SELECT id, workspace FROM weave_team_threads WHERE id = ?').get(depId);
    if (!dep || dep.workspace !== thread.workspace) {
      throw new Error('前置依赖线程不存在或不属于同一项目');
    }
  }

  // DFS cycle validation over workspace dependency graph.
  const allRows = studio.db.prepare(`
    SELECT d.thread_id, d.depends_on_thread_id
    FROM weave_team_thread_dependencies d
    JOIN weave_team_threads t ON t.id = d.thread_id
    WHERE t.workspace = ? AND d.thread_id <> ?
  `).all(thread.workspace, threadId);
  const adj = new Map();
  for (const row of allRows) {
    if (!adj.has(row.thread_id)) adj.set(row.thread_id, []);
    adj.get(row.thread_id).push(row.depends_on_thread_id);
  }
  adj.set(threadId, unique);

  const visited = new Set();
  const stack = [...unique];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === threadId) throw new Error('线程依赖存在循环，请移除环路');
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of adj.get(cur) || []) stack.push(next);
  }

  studio.db.prepare('DELETE FROM weave_team_thread_dependencies WHERE thread_id = ?').run(threadId);
  const insert = studio.db.prepare(
    'INSERT INTO weave_team_thread_dependencies(thread_id, depends_on_thread_id) VALUES (?, ?)',
  );
  for (const depId of unique) insert.run(threadId, depId);
}

function setThreadDependencies(threadId, dependsOnIds) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    setThreadDependenciesInTx(studio, threadId, dependsOnIds);
    return getThread(threadId);
  });
}

function areThreadDependenciesSatisfied(thread) {
  if (!thread || !Array.isArray(thread.dependsOnIds) || thread.dependsOnIds.length === 0) return true;
  for (const depId of thread.dependsOnIds) {
    const dep = getThread(depId);
    if (!dep) continue;
    if (dep.displayState !== 'ready' && dep.displayState !== 'settled') {
      return false;
    }
  }
  return true;
}

function deleteThreadRows(id) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const existing = studio.db.prepare('SELECT id, workspace FROM weave_team_threads WHERE id = ?').get(id);
    if (!existing) return { ok: false, id, workspace: '' };
    // Clean up associated review annotations for parent + children.
    const childIds = studio.db.prepare('SELECT id FROM weave_team_threads WHERE parent_thread_id = ?').all(id).map((r) => r.id);
    const allIds = [id, ...childIds];
    const placeholders = allIds.map(() => '?').join(',');
    studio.db.prepare(
      `DELETE FROM weave_review_annotations WHERE scope_kind = 'team_thread' AND scope_id IN (${placeholders})`,
    ).run(...allIds);
    studio.db.prepare('DELETE FROM weave_team_threads WHERE id = ?').run(id);
    return { ok: true, id, workspace: existing.workspace, deletedIds: allIds };
  });
}

/**
 * Cascade-delete a Q&A round and its entire downstream branch subtree from
 * `team_thread_events` + `team_board_images`, detach any contaminated active
 * session pointer so deleted turns never leak back as ghost memory, and NEVER
 * touch usage ledger / request_events / thread token & cost totals.
 */
function deleteThreadRoundEvents(threadId, { roundId, answerEventId } = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const rows = studio.db.prepare(
      'SELECT * FROM weave_team_thread_events WHERE thread_id = ? ORDER BY turn_no ASC, rowid ASC',
    ).all(threadId);
    const events = rows.map(mapEventRow);
    const subtree = collectRoundSubtree(events, { roundId, answerEventId });
    if (!subtree) throw new Error('找不到要删除的问答记录');

    const deleteEventSet = new Set(subtree.eventIds);
    const deleteAnswerSet = new Set(subtree.answerEventIds);

    // Clean up any cross-branch quote or manual context references pointing into the deleted subtree.
    if (deleteAnswerSet.size > 0) {
      for (const ev of events) {
        if (deleteEventSet.has(ev.id)) continue;
        const p = ev.payload || {};
        let dirty = false;
        const nextPayload = { ...p };
        if (typeof p.parentAnswerEventId === 'string' && deleteAnswerSet.has(p.parentAnswerEventId)) {
          nextPayload.parentAnswerEventId = null;
          dirty = true;
        }
        if (p.from && deleteAnswerSet.has(p.from.answerEventId)) {
          delete nextPayload.from;
          dirty = true;
        }
        if (p.quoted && deleteAnswerSet.has(p.quoted.answerEventId)) {
          delete nextPayload.quoted;
          dirty = true;
        }
        if (Array.isArray(p.contextAnswerIds) && p.contextAnswerIds.some(id => deleteAnswerSet.has(id))) {
          nextPayload.contextAnswerIds = p.contextAnswerIds.filter(id => !deleteAnswerSet.has(id));
          dirty = true;
        }
        if (dirty) {
          studio.db.prepare('UPDATE weave_team_thread_events SET payload_json = ? WHERE id = ?')
            .run(JSON.stringify(nextPayload), ev.id);
        }
      }
    }

    const ids = subtree.eventIds;
    const placeholders = ids.map(() => '?').join(',');
    try {
      studio.db.prepare(`DELETE FROM weave_team_board_artifacts WHERE event_id IN (${placeholders})`).run(...ids);
    } catch { /* legacy test DB without v55 table */ }
    studio.db.prepare(`DELETE FROM weave_team_board_images WHERE event_id IN (${placeholders})`).run(...ids);
    studio.db.prepare(`DELETE FROM weave_team_thread_events WHERE id IN (${placeholders})`).run(...ids);

    // Detach the active Durable / CLI session pointer so subsequent turns cleanly
    // fork from the surviving ancestor (or start fresh) with zero ghost memory of
    // deleted turns, while keeping Durable records & usage ledger 100% intact.
    const now = Date.now();
    if (subtree.remainingRoundCount === 0) {
      studio.db.prepare(`
        UPDATE weave_team_threads
        SET durable_conversation_id = '', engine_session_id = '',
            display_state = 'ready', internal_substate = 'answered', last_error = '',
            updated_at = ?
        WHERE id = ?
      `).run(now, threadId);
    } else {
      studio.db.prepare(`
        UPDATE weave_team_threads
        SET durable_conversation_id = '', engine_session_id = '', updated_at = ?
        WHERE id = ?
      `).run(now, threadId);
    }

    return {
      ok: true,
      threadId,
      deletedRoundIds: subtree.roundIds,
      deletedAnswerIds: subtree.answerEventIds,
      deletedEventIds: ids,
      deletedCount: subtree.totalRoundCount,
      descendantCount: subtree.descendantCount,
    };
  });
}

// ============================================================================
// Thread Timeline Events (`team_thread_events`)
// ============================================================================

function listThreadEvents(threadId, { limit } = {}) {
  const studio = getStudioDatabase();
  const capped = limit == null ? -1 : Math.max(1, Math.min(500, Math.floor(Number(limit) || 200)));
  const rows = studio.db.prepare(
    'SELECT * FROM weave_team_thread_events WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
  ).all(threadId, capped);
  const events = rows.reverse().map(mapEventRow);
  // Older turns predate explicit anchors. A managed conversation may also
  // have been removed since its answer was projected. Check in one batch.
  let sessions;
  for (const event of events) {
    if (event.kind !== 'agent_turn') continue;
    if (!isFinishedAnswer(event)) {
      event.payload.continuation = 'blocked';
      continue;
    }
    if (event.payload.engineId !== 'pi-studio' || event.payload.continuation === 'blocked') continue;
    sessions ??= nativeAnswerSessions(threadId);
    event.payload.continuation = sessions.has(JSON.stringify(event.id)) ? 'exact' : 'quoteOnly';
  }
  return events;
}

function getThreadEvent(eventId) {
  if (typeof eventId !== 'string' || !eventId.trim()) return null;
  const studio = getStudioDatabase();
  return mapEventRow(studio.db.prepare('SELECT * FROM weave_team_thread_events WHERE id = ?').get(eventId.trim()));
}

// The adapter uses the answer event's UUID as its Durable request id. Use
// the by_request index to locate the originating session, including older
// worktree sessions and forks. Never infer a source from the thread's head.
function nativeAnswerSessions(threadId, answerEventId) {
  const { db } = getStudioDatabase();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'weave_durable_submissions'").get()) return new Map();
  const base = 'team-task-' + threadId;
  const params = [base, base + '-*'];
  if (answerEventId) params.push(JSON.stringify(answerEventId));
  const rows = db.prepare(`
    SELECT c.public_id AS sessionId, s.request_id AS requestId
    FROM weave_conversations c CROSS JOIN weave_durable_submissions s ON s.conversation_id = CAST(c.id AS INTEGER)
    WHERE (c.public_id = ? OR c.public_id GLOB ?) AND s.status = 'done'
      ${answerEventId ? 'AND s.request_id = ?' : ''}
  `).all(...params);
  return new Map(rows.map(row => [row.requestId, row.sessionId]));
}

function nativeAnswerSession(threadId, answerEventId) {
  return nativeAnswerSessions(threadId, answerEventId).get(JSON.stringify(answerEventId));
}

function latestTurnEvent(threadId, kind, turnNo) {
  const params = [threadId, kind];
  if (turnNo !== undefined) params.push(turnNo);
  return mapEventRow(getStudioDatabase().db.prepare(`
    SELECT * FROM weave_team_thread_events WHERE thread_id = ? AND kind = ?
      ${turnNo !== undefined ? 'AND turn_no = ?' : ''}
    ORDER BY turn_no DESC, rowid DESC LIMIT 1
  `).get(...params));
}

function messageByRequest(threadId, requestId) {
  return mapEventRow(getStudioDatabase().db.prepare(`
    SELECT * FROM weave_team_thread_events WHERE thread_id = ? AND kind = 'user_message'
      AND json_valid(payload_json) AND json_extract(payload_json, '$.requestId') = ?
  `).get(threadId, requestId));
}

function appendThreadEvent(threadId, { kind = 'system_notice', content = '', payload = {}, resolved = false, turnNo } = {}) {
  if (!EVENT_KINDS.has(kind)) throw new Error(`无效的线程事件类型：${kind}`);
  const studio = getStudioDatabase();
  const id = randomUUID();
  const now = Date.now();
  const resolvedTurnNo = Number.isInteger(turnNo)
    ? turnNo
    : Number(
        studio.db.prepare('SELECT COALESCE(MAX(turn_no), 0) AS m FROM weave_team_thread_events WHERE thread_id = ?').get(threadId)?.m || 0,
      ) + (kind === 'user_message' ? 1 : 0);

  studio.db.prepare(`
    INSERT INTO weave_team_thread_events(id, thread_id, turn_no, kind, content, payload_json, resolved, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    threadId,
    resolvedTurnNo,
    kind,
    String(content || ''),
    JSON.stringify(payload || {}),
    resolved ? 1 : 0,
    now,
  );
  studio.db.prepare('UPDATE weave_team_threads SET updated_at = ? WHERE id = ?').run(now, threadId);
  return getThreadEvent(id);
}

function updateThreadEvent(eventId, { content, payload, resolved } = {}) {
  const studio = getStudioDatabase();
  const current = getThreadEvent(eventId);
  if (!current) return null;
  const nextContent = content !== undefined ? String(content) : current.content;
  const nextPayload = payload !== undefined
    ? { ...(current.payload || {}), ...(payload && typeof payload === 'object' ? payload : {}) }
    : current.payload;
  const nextResolved = resolved !== undefined ? (resolved ? 1 : 0) : (current.resolved ? 1 : 0);
  studio.db.prepare(
    'UPDATE weave_team_thread_events SET content = ?, payload_json = ?, resolved = ? WHERE id = ?',
  ).run(nextContent, JSON.stringify(nextPayload || {}), nextResolved, eventId);
  return getThreadEvent(eventId);
}

// ============================================================================
// Shared Blackboard + Scoped Push + Pull-on-Demand Artifacts (Section 4.6)
// ============================================================================

function resolveRootThreadId(threadId) {
  const thread = getThread(threadId);
  if (!thread) return '';
  return thread.parentThreadId || thread.id;
}

function threadArtifactsDir(workspace, rootThreadId) {
  const safeRoot = String(rootThreadId || '').replace(/[^a-zA-Z0-9_-]+/g, '');
  if (!safeRoot) throw new Error('无效的统筹线程 ID');
  return path.join(path.resolve(workspace), '.pi-studio', 'threads', safeRoot, 'artifacts');
}

function writeThreadArtifact(workspace, rootThreadId, filename, content) {
  const dir = threadArtifactsDir(workspace, rootThreadId);
  const safeName = sanitizeArtifactFilename(filename);
  const absPath = path.join(dir, safeName);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
  if (buf.length > MAX_ARTIFACT_BYTES) {
    throw new Error(`产物文件大小不能超过 ${Math.round(MAX_ARTIFACT_BYTES / (1024 * 1024))} MB`);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(absPath, buf);
  const relRef = path.relative(path.resolve(workspace), absPath).replace(/\\/g, '/');
  return { ref: relRef, absPath, bytes: buf.length };
}

function readThreadArtifact(workspace, rootThreadId, ref) {
  const resolvedWorkspace = path.resolve(workspace);
  const baseDir = threadArtifactsDir(resolvedWorkspace, rootThreadId);
  const cleanRef = String(ref || '').trim();
  if (!cleanRef) throw new Error('请指定产物路径');
  if (cleanRef.includes('\0')) throw new Error('产物路径非法');
  const candidate = path.isAbsolute(cleanRef)
    ? path.resolve(cleanRef)
    : cleanRef.startsWith('.pi-studio/') || cleanRef.startsWith('.pi-studio\\')
      ? path.resolve(resolvedWorkspace, cleanRef)
      : path.resolve(baseDir, cleanRef);
  if (!candidate.startsWith(baseDir + path.sep) && candidate !== baseDir) {
    throw new Error('越界访问：仅允许读取当前统筹线程 artifacts/ 目录内的产物');
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    throw new Error(`产物文件不存在：${cleanRef}`);
  }
  const raw = fs.readFileSync(candidate, 'utf8');
  return {
    ref: path.relative(resolvedWorkspace, candidate).replace(/\\/g, '/'),
    content: raw.slice(0, 256 * 1024),
    truncated: raw.length > 256 * 1024,
  };
}

function cleanupThreadArtifacts(workspace, rootThreadId) {
  try {
    if (!workspace || !rootThreadId) return;
    const safeRoot = String(rootThreadId).replace(/[^a-zA-Z0-9_-]+/g, '');
    if (!safeRoot) return;
    const rootDir = path.join(path.resolve(workspace), '.pi-studio', 'threads', safeRoot);
    if (fs.existsSync(rootDir)) {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  } catch {
    // Best-effort cleanup.
  }
}

function upsertBlackboardEntry(rootThreadId, input = {}) {
  const studio = getStudioDatabase();
  const root = studio.db.prepare('SELECT id, parent_thread_id FROM weave_team_threads WHERE id = ?').get(rootThreadId);
  if (!root) throw new Error('统筹线程不存在');
  const effectiveRootId = root.parent_thread_id || root.id;
  const entryKey = sanitizeBlackboardKey(input.key);
  const producerThreadId = typeof input.producerThreadId === 'string' ? input.producerThreadId.trim() : '';
  const summary = cleanMultiline(input.summary, 1_000);
  const data = input.data && typeof input.data === 'object' ? input.data : {};
  const dataJson = JSON.stringify(data);
  if (Buffer.byteLength(dataJson, 'utf8') > MAX_BLACKBOARD_DATA_BYTES) {
    throw new Error('黑板结构化字段超过 128 KB，请将大体积原始数据写入 artifacts/ 目录并在 artifacts 字段中引用');
  }
  const artifacts = Array.isArray(input.artifacts)
    ? input.artifacts
        .filter((a) => a && typeof a.ref === 'string' && a.ref.trim())
        .slice(0, 24)
        .map((a) => ({
          ref: String(a.ref).trim().slice(0, 300),
          kind: String(a.kind || 'file').trim().slice(0, 32),
          desc: String(a.desc || '').trim().slice(0, 240),
        }))
    : [];
  const codeRef = input.codeRef && typeof input.codeRef === 'object' && !Array.isArray(input.codeRef)
    ? {
        branch: typeof input.codeRef.branch === 'string' ? input.codeRef.branch.trim().slice(0, 120) : '',
        commit: typeof input.codeRef.commit === 'string' ? input.codeRef.commit.trim().slice(0, 64) : '',
        contractFiles: Array.isArray(input.codeRef.contractFiles)
          ? input.codeRef.contractFiles.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 32)
          : [],
      }
    : {};

  const now = Date.now();
  studio.db.prepare(`
    INSERT INTO weave_team_thread_blackboard(
      root_thread_id, entry_key, producer_thread_id, summary, data_json, artifacts_json, code_ref_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(root_thread_id, entry_key) DO UPDATE SET
      producer_thread_id = CASE WHEN excluded.producer_thread_id <> '' THEN excluded.producer_thread_id ELSE weave_team_thread_blackboard.producer_thread_id END,
      summary = excluded.summary,
      data_json = excluded.data_json,
      artifacts_json = excluded.artifacts_json,
      code_ref_json = excluded.code_ref_json,
      updated_at = excluded.updated_at
  `).run(
    effectiveRootId,
    entryKey,
    producerThreadId,
    summary,
    dataJson,
    JSON.stringify(artifacts),
    JSON.stringify(codeRef),
    now,
  );

  const saved = getBlackboardEntry(effectiveRootId, entryKey);
  if (producerThreadId) {
    try {
      updateThread(producerThreadId, { resultEnvelope: saved });
    } catch {
      // Producer may be root thread or deleted.
    }
  }
  return saved;
}

function listBlackboardEntries(rootThreadId) {
  const studio = getStudioDatabase();
  const rows = studio.db.prepare(
    'SELECT * FROM weave_team_thread_blackboard WHERE root_thread_id = ? ORDER BY updated_at DESC, entry_key ASC',
  ).all(rootThreadId);
  return rows.map(mapBlackboardRow);
}

function getBlackboardEntry(rootThreadId, entryKey) {
  const studio = getStudioDatabase();
  const row = studio.db.prepare(
    'SELECT * FROM weave_team_thread_blackboard WHERE root_thread_id = ? AND entry_key = ?',
  ).get(rootThreadId, String(entryKey || '').trim());
  return mapBlackboardRow(row);
}

function deleteBlackboardEntry(rootThreadId, entryKey) {
  const studio = getStudioDatabase();
  const res = studio.db.prepare(
    'DELETE FROM weave_team_thread_blackboard WHERE root_thread_id = ? AND entry_key = ?',
  ).run(rootThreadId, String(entryKey || '').trim());
  return { ok: res.changes > 0 };
}

function pickDotPath(obj, dotPath) {
  if (!dotPath) return obj;
  const parts = dotPath.split('.').filter(Boolean);
  let cur = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

/**
 * Scoped Push projection (Section 4.6):
 * Projects ONLY the minimal blackboard slice declared by `thread.inputKeys`
 * (or directly produced by `thread.dependsOnIds`), NEVER broadcasting raw history
 * or unrelated sibling entries.
 */
function projectBlackboardForThread(thread) {
  if (!thread) return { rootThreadId: '', entries: [], artifactIndex: [] };
  const rootThreadId = thread.parentThreadId || thread.id;
  const allEntries = listBlackboardEntries(rootThreadId);
  if (allEntries.length === 0) return { rootThreadId, entries: [], artifactIndex: [] };

  const byKey = new Map(allEntries.map((e) => [e.key, e]));
  const projected = [];
  const artifactIndex = [];

  if (Array.isArray(thread.inputKeys) && thread.inputKeys.length > 0) {
    const grouped = new Map();
    for (const rawKey of thread.inputKeys) {
      const dotIdx = rawKey.indexOf('.');
      const rootKey = dotIdx === -1 ? rawKey : rawKey.slice(0, dotIdx);
      const subPath = dotIdx === -1 ? '' : rawKey.slice(dotIdx + 1);
      const entry = byKey.get(rootKey);
      if (!entry) continue;
      if (!grouped.has(rootKey)) {
        grouped.set(rootKey, {
          key: entry.key,
          summary: entry.summary,
          data: subPath ? {} : entry.data,
          artifacts: entry.artifacts,
          codeRef: entry.codeRef,
        });
        for (const art of entry.artifacts || []) artifactIndex.push({ key: entry.key, ...art });
      }
      if (subPath) {
        const val = pickDotPath(entry.data, subPath);
        if (val !== undefined) {
          grouped.get(rootKey).data[subPath] = val;
        }
      }
    }
    projected.push(...grouped.values());
  } else if (Array.isArray(thread.dependsOnIds) && thread.dependsOnIds.length > 0) {
    const depSet = new Set(thread.dependsOnIds);
    for (const entry of allEntries) {
      if (!depSet.has(entry.producerThreadId)) continue;
      projected.push({
        key: entry.key,
        summary: entry.summary,
        data: entry.data,
        artifacts: entry.artifacts,
        codeRef: entry.codeRef,
      });
      for (const art of entry.artifacts || []) artifactIndex.push({ key: entry.key, ...art });
    }
  } else if (thread.kind === 'orchestrator') {
    // Lead orchestrator consumes compact Result Envelopes from its children.
    for (const entry of allEntries) {
      projected.push({
        key: entry.key,
        summary: entry.summary,
        data: entry.data,
        artifacts: entry.artifacts,
        codeRef: entry.codeRef,
      });
      for (const art of entry.artifacts || []) artifactIndex.push({ key: entry.key, ...art });
    }
  }

  return { rootThreadId, entries: projected, artifactIndex };
}

// ============================================================================
// Pure 2-Bucket Attention Inbox Projection (Section 4.2)
// ============================================================================

function getThreadAttentionSnapshot(cwd) {
  const studio = getStudioDatabase();
  const threads = listThreads(cwd, { includeSettled: false });
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const bots = listTeamBots();
  const botById = new Map(bots.map((b) => [b.id, b]));

  const needsYou = [];
  const coveredThreadIds = new Set();

  if (threads.length > 0) {
    const ids = threads.map((t) => t.id);
    const placeholders = ids.map(() => '?').join(',');
    const openEvents = studio.db.prepare(`
      SELECT * FROM weave_team_thread_events
      WHERE thread_id IN (${placeholders})
        AND resolved = 0
        AND kind IN ('permission_request', 'plan_proposal', 'escalation')
      ORDER BY created_at DESC
    `).all(...ids).map(mapEventRow);

    for (const ev of openEvents) {
      const thread = threadById.get(ev.threadId);
      if (!thread) continue;
      coveredThreadIds.add(thread.id);
      const bot = thread.botPresetId ? botById.get(thread.botPresetId) : null;
      needsYou.push({
        id: ev.id,
        kind: ev.kind,
        threadId: thread.id,
        threadSeqNo: thread.seqNo,
        threadTitle: thread.title,
        workspace: thread.workspace,
        engineId: thread.engineId,
        botName: bot?.name || '',
        avatarId: bot?.avatarId || '',
        content: ev.content,
        payload: ev.payload,
        createdAt: ev.createdAt,
      });
    }
  }

  for (const thread of threads) {
    if (thread.displayState === 'needs_you' && !coveredThreadIds.has(thread.id)) {
      const bot = thread.botPresetId ? botById.get(thread.botPresetId) : null;
      needsYou.push({
        id: `thread:${thread.id}`,
        kind: thread.internalSubstate === 'relay_cap'
          ? 'relay_cap'
          : thread.internalSubstate === 'interrupted'
            ? 'interrupted'
            : 'failed',
        threadId: thread.id,
        threadSeqNo: thread.seqNo,
        threadTitle: thread.title,
        workspace: thread.workspace,
        engineId: thread.engineId,
        botName: bot?.name || '',
        avatarId: bot?.avatarId || '',
        content: thread.lastError || (
          thread.internalSubstate === 'interrupted'
            ? '上次应用关闭时该线程正在运行，点击一键继续即可恢复。'
            : thread.internalSubstate === 'relay_cap'
              ? '统筹线程已达到连续自动推进轮次上限，请确认后一键继续。'
              : '线程需要你确认后继续。'
        ),
        payload: { internalSubstate: thread.internalSubstate },
        createdAt: thread.updatedAt,
      });
    }
  }

  needsYou.sort((a, b) => b.createdAt - a.createdAt);

  const readyForReview = threads
    .filter((t) => t.displayState === 'ready' && t.changedFiles > 0)
    .map((t) => {
      const bot = t.botPresetId ? botById.get(t.botPresetId) : null;
      return {
        threadId: t.id,
        seqNo: t.seqNo,
        title: t.title,
        kind: t.kind,
        parentThreadId: t.parentThreadId,
        workspace: t.workspace,
        branchName: t.branchName,
        engineId: t.engineId,
        botName: bot?.name || '',
        avatarId: bot?.avatarId || '',
        verifyStatus: t.verifyStatus,
        reviewVerdict: t.reviewVerdict,
        addedLines: t.addedLines,
        removedLines: t.removedLines,
        changedFiles: t.changedFiles,
        updatedAt: t.updatedAt,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const runningThreadIds = threads.filter((t) => t.displayState === 'running').map((t) => t.id);
  const needsYouThreadIds = [...new Set(needsYou.map((item) => item.threadId))];
  const readyThreadIds = readyForReview.map((item) => item.threadId);

  return {
    workspace: cwd ? path.resolve(cwd) : '',
    needsYou,
    readyForReview,
    runningThreadIds,
    needsYouThreadIds,
    readyThreadIds,
    counts: {
      total: needsYou.length + readyForReview.length,
      needsYou: needsYou.length,
      ready: readyForReview.length,
      running: runningThreadIds.length,
    },
  };
}

module.exports = {
  DISPLAY_STATES,
  EVENT_KINDS,
  THREAD_KINDS,
  appendThreadEvent,
  areThreadDependenciesSatisfied,
  cleanupThreadArtifacts,
  createThread,
  deleteBlackboardEntry,
  deleteThreadRoundEvents,
  deleteThreadRows,
  getBlackboardEntry,
  getThread,
  getThreadAttentionSnapshot,
  getThreadEvent,
  isFinishedAnswer,
  latestTurnEvent,
  listBlackboardEntries,
  listChildThreads,
  listThreadEvents,
  listThreads,
  messageByRequest,
  nativeAnswerSession,
  pickDotPath,
  projectBlackboardForThread,
  readThreadArtifact,
  resolveRootThreadId,
  setThreadDependencies,
  threadArtifactsDir,
  updateThread,
  updateThreadEvent,
  upsertBlackboardEntry,
  writeThreadArtifact,
};
