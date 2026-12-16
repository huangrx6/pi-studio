/**
 * 会话投影、临时会话、Durable 树清理、轮次差异与请求快照仓库（从 studio-db.cjs 拆分）。
 */

const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');
const {
  REQUEST_TRACE_HISTORY_LIMIT,
  encode,
  json,
  metricNumber,
} = require('./db-helpers.cjs');

function encodeRequestTracePayload(trace) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(trace), 'utf8'), { level: 6 });
}

function decodeRequestTracePayload(raw) {
  if (raw === null || raw === undefined) return undefined;
  if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    try {
      const text = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
        ? zlib.gunzipSync(buffer).toString('utf8')
        : buffer.toString('utf8');
      return json(text, undefined);
    } catch {
      return undefined;
    }
  }
  return json(raw, undefined);
}

function requestTraceFromRow(row) {
  const trace = row ? decodeRequestTracePayload(row.payload) : undefined;
  return trace && typeof trace === 'object' && !Array.isArray(trace) ? trace : undefined;
}

/** Strip the heavy arrays, keep everything the trace header needs. */
function requestTraceSummary(trace) {
  const { messages, tools, ...rest } = trace;
  return {
    ...rest,
    snapshot: 'deferred',
    stats: {
      ...(trace.stats || {}),
      // The inspector still reports the size it will reveal.
      estimatedChars: trace.stats?.estimatedChars || 0,
    },
    toolCount: Array.isArray(tools) ? tools.length : 0,
    // Placement matches a trace to its user turn; the body is not shipped.
    userTimestamp: [...(Array.isArray(messages) ? messages : [])]
      .reverse()
      .find((message) => message?.role === 'user' && Number.isFinite(message.timestamp))?.timestamp,
  };
}

function normalizeConversationRow(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    publicId: row.public_id,
    workspace: row.workspace,
    kind: row.kind,
    title: row.title,
    titleSource: row.title_source,
    goal: row.goal || '',
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastDurationMs: row.last_duration_ms === null || row.last_duration_ms === undefined
      ? undefined
      : metricNumber(row.last_duration_ms),
    lastRequestId: row.last_request_id || '',
    lastError: row.last_error || '',
  };
}

function normalizeMountedPlugins(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const list = [];
  for (const raw of value) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push(id);
  }
  return list;
}

function parseMountedPlugins(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    return normalizeMountedPlugins(JSON.parse(raw));
  } catch {
    return [];
  }
}

class ConversationsRepo {
  listTemporaryChats({ includeArchived = false } = {}) {
    const sql = includeArchived
      ? `SELECT id, title, title_source AS titleSource, archived, created_at AS createdAt, updated_at AS updatedAt,
                model_ref AS modelRef, thinking_level AS thinkingLevel
         FROM weave_temporary_chats ORDER BY archived ASC, updated_at DESC, id`
      : `SELECT id, title, title_source AS titleSource, archived, created_at AS createdAt, updated_at AS updatedAt,
                model_ref AS modelRef, thinking_level AS thinkingLevel
         FROM weave_temporary_chats WHERE archived = 0 ORDER BY updated_at DESC, id`;
    return this.db.prepare(sql).all().map((row) => ({
      ...row,
      archived: Boolean(row.archived),
    }));
  }


  getTemporaryChat(id) {
    const row = this.db.prepare(`
      SELECT id, title, title_source AS titleSource, archived, created_at AS createdAt, updated_at AS updatedAt,
             model_ref AS modelRef, thinking_level AS thinkingLevel,
             durable_id AS durableId, has_images AS hasImages, mounted_plugins_json AS mountedPluginsJson
      FROM weave_temporary_chats WHERE id = ?
    `).get(id);
    if (!row) return undefined;
    const { mountedPluginsJson, ...rest } = row;
    return { ...rest, archived: Boolean(rest.archived), mountedPlugins: parseMountedPlugins(mountedPluginsJson) };
  }

  createTemporaryChat({ id, durableId, title, titleSource = 'auto', modelRef, thinkingLevel, hasImages, mountedPlugins = [] }) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO weave_temporary_chats
        (id, durable_id, title, title_source, archived, created_at, updated_at, model_ref, thinking_level, has_images, mounted_plugins_json)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
    `).run(id, durableId, title, titleSource, now, now, modelRef, thinkingLevel, Number(hasImages), JSON.stringify(normalizeMountedPlugins(mountedPlugins)));
  }

  updateTemporaryChat(id, patch = {}) {
    const existing = this.getTemporaryChat(id);
    if (!existing) return null;
    const title = patch.title !== undefined ? String(patch.title) : existing.title;
    const titleSource = patch.titleSource !== undefined ? String(patch.titleSource) : existing.titleSource;
    const archived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : (existing.archived ? 1 : 0);
    const updatedAt = patch.updatedAt !== undefined ? Number(patch.updatedAt) : existing.updatedAt;
    const mountedPlugins = patch.mountedPlugins !== undefined
      ? normalizeMountedPlugins(patch.mountedPlugins)
      : existing.mountedPlugins;
    this.db.prepare(`
      UPDATE weave_temporary_chats
      SET title = ?, title_source = ?, archived = ?, updated_at = ?, mounted_plugins_json = ?
      WHERE id = ?
    `).run(title, titleSource, archived, updatedAt, JSON.stringify(mountedPlugins), id);
    return this.getTemporaryChat(id);
  }

  deleteTemporaryChat(id) {
    return this.transaction(() => {
      const existing = this.getTemporaryChat(id);
      if (!existing) return null;
      this.db.prepare('DELETE FROM weave_temporary_chats WHERE id = ?').run(id);
      const durableId = Number(existing.durableId);
      if (Number.isSafeInteger(durableId) && durableId > 0) {
        const tableExists = (name) => Boolean(
          this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
        );
        const taskIds = tableExists('weave_temporary_tasks')
          ? this.db.prepare('SELECT id FROM weave_temporary_tasks WHERE conversation_id = ?')
            .all(durableId)
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];
        const entryIds = tableExists('weave_temporary_entries')
          ? this.db.prepare('SELECT id FROM weave_temporary_entries WHERE conversation_id = ?')
            .all(durableId)
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];
        const submissionIds = tableExists('weave_temporary_submissions')
          ? this.db.prepare('SELECT id FROM weave_temporary_submissions WHERE conversation_id = ?')
            .all(durableId)
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];
        const documentIds = tableExists('weave_temporary_documents')
          ? this.db.prepare(`
              SELECT id FROM weave_temporary_documents
              WHERE (scope_kind = 'conversation' AND owner_id = ?)
                OR (scope_kind = 'task' AND owner_id IN (SELECT value FROM json_each(?)))
            `).all(durableId, JSON.stringify(taskIds))
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];

        if (documentIds.length) {
          const encodedDocuments = JSON.stringify(documentIds);
          if (tableExists('weave_temporary_document_revisions')) {
            this.db.prepare(`
              DELETE FROM weave_temporary_document_revisions
              WHERE document_id IN (SELECT value FROM json_each(?))
            `).run(encodedDocuments);
          }
          this.db.prepare(`
            DELETE FROM weave_temporary_documents
            WHERE id IN (SELECT value FROM json_each(?))
          `).run(encodedDocuments);
        }
        for (const [table, column] of [
          ['weave_temporary_submissions', 'conversation_id'],
          ['weave_temporary_tasks', 'conversation_id'],
          ['weave_temporary_entries', 'conversation_id'],
          ['weave_temporary_conversations', 'id'],
        ]) {
          if (tableExists(table)) {
            this.db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(durableId);
          }
        }
        if (tableExists('weave_temporary_record_ids')) {
          const recordIds = [durableId, ...entryIds, ...submissionIds, ...taskIds, ...documentIds];
          this.db.prepare(`
            DELETE FROM weave_temporary_record_ids
            WHERE id IN (SELECT value FROM json_each(?))
          `).run(JSON.stringify(recordIds));
        }
      }
      return existing;
    });
  }

  removeTemporaryChatIndex(id, durableId) {
    this.db.prepare('DELETE FROM weave_temporary_chats WHERE id = ? AND durable_id = ?').run(id, durableId);
  }

  touchTemporaryChat(id, modelRef, thinkingLevel, hasImages) {
    this.db.prepare(`
      UPDATE weave_temporary_chats SET updated_at = ?, model_ref = ?, thinking_level = ?,
        has_images = MAX(has_images, ?) WHERE id = ?
    `).run(Date.now(), modelRef, thinkingLevel, Number(hasImages), id);
  }

  listConversations({ includeArchived = true } = {}) {
    const sql = includeArchived
      ? 'SELECT * FROM weave_conversations ORDER BY pinned DESC, updated_at DESC'
      : 'SELECT * FROM weave_conversations WHERE archived = 0 ORDER BY pinned DESC, updated_at DESC';
    return this.db.prepare(sql).all().map(normalizeConversationRow);
  }

  listWorkspaceRooms() {
    return [];
  }

  sessionWorkspace(sessionId) {
    if (typeof sessionId !== 'string') return null;
    if (sessionId.startsWith('thread:')) {
      return this.db.prepare('SELECT workspace FROM weave_team_threads WHERE id = ?').get(sessionId.slice(7))?.workspace ?? null;
    }
    return this.getConversation(sessionId)?.workspace ?? null;
  }

  getConversation(id) {
    return normalizeConversationRow(this.db.prepare(
      'SELECT * FROM weave_conversations WHERE id = ? OR public_id = ?',
    ).get(id, id));
  }

  /**
   * 查询指定会话（或其祖先会话）关联的活跃计划运行（queued / running）。
   * 仅检查活跃状态，计划结束后用户手动打开历史会话继续对话不受影响。
   */
  activePlanRunForConversation(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    const direct = this.getConversation(key);
    const rootPublicId = direct?.publicId || key;
    const directRow = this.db.prepare(
      "SELECT id, trigger, status, needs_review_lock FROM weave_plan_runs WHERE (session_id = ? OR id = ? OR session_id = ? OR id = ?) AND status IN ('queued', 'running') LIMIT 1",
    ).get(rootPublicId, rootPublicId, key, key);
    if (directRow) {
      return {
        id: directRow.id,
        trigger: directRow.trigger,
        status: directRow.status,
        needsReviewLock: Boolean(directRow.needs_review_lock),
      };
    }
    const numericId = Number(direct?.id ?? key);
    if (!Number.isSafeInteger(numericId) || numericId <= 0 || !this.hasDurableConversations()) {
      return null;
    }
    const inheritedRow = this.db.prepare(`
      WITH RECURSIVE ancestors(id, owner_id) AS (
        SELECT id, owner_conversation_id FROM weave_durable_conversations WHERE id = ?
        UNION ALL
        SELECT parent.id, parent.owner_conversation_id
        FROM weave_durable_conversations AS parent
        JOIN ancestors AS child ON parent.id = child.owner_id
        WHERE child.owner_id IS NOT NULL
      )
      SELECT r.id, r.trigger, r.status, r.needs_review_lock
      FROM ancestors a
      LEFT JOIN weave_conversations c ON c.id = CAST(a.id AS TEXT)
      JOIN weave_plan_runs r ON (
        r.session_id = c.public_id
        OR r.id = c.public_id
        OR r.session_id = CAST(a.id AS TEXT)
        OR r.id = CAST(a.id AS TEXT)
      ) AND r.status IN ('queued', 'running')
      LIMIT 1
    `).get(numericId);
    return inheritedRow ? {
      id: inheritedRow.id,
      trigger: inheritedRow.trigger,
      status: inheritedRow.status,
      needsReviewLock: Boolean(inheritedRow.needs_review_lock),
    } : null;
  }

  isActivePlanRunConversation(id) {
    return Boolean(this.activePlanRunForConversation(id));
  }

  getPlanRunExecutionContext(runId) {
    const id = String(runId || '').trim();
    if (!id) return null;
    const row = this.db.prepare(`
      SELECT id, plan_id, project_cwd, workdir, output_dir, run_dir,
             trigger, status, needs_review_lock, config_snapshot
      FROM weave_plan_runs
      WHERE id = ?
      LIMIT 1
    `).get(id);
    if (!row) return null;
    return {
      id: row.id,
      planId: row.plan_id ?? null,
      projectCwd: row.project_cwd ?? null,
      workdir: row.workdir || '',
      outputDir: row.output_dir || '',
      runDir: row.run_dir || '',
      trigger: row.trigger,
      status: row.status,
      needsReviewLock: Boolean(row.needs_review_lock),
      configSnapshot: json(row.config_snapshot, null),
    };
  }
  attachmentSessionIds() {
    const ids = this.db.prepare('SELECT id, public_id FROM weave_conversations').all().flatMap(row => [row.id, row.public_id]);
    if (this.hasDurableConversations()) {
      for (const row of this.db.prepare('SELECT id FROM weave_durable_conversations').iterate()) ids.push(String(row.id));
    }
    return ids;
  }

  hasDurableConversations() {
    return Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'weave_durable_conversations' AND type = 'table'").get());
  }

  hasDurableConversation(id) {
    return this.hasDurableConversations()
      && Boolean(this.db.prepare('SELECT 1 FROM weave_durable_conversations WHERE id = ?').get(id));
  }

  // Older subagent reporters submitted ordinary pi.user input to the parent.
  // The reserved submission ID identifies the sender even when a user quotes the same text.
  isLegacySubagentInput(conversationId, entryId) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'weave_durable_submissions'").get()) return false;
    return Boolean(this.db.prepare(`
      SELECT 1 FROM weave_durable_submissions WHERE conversation_id = ?
        AND (request_id GLOB '"subagent-report:[0-9]*"' OR request_id GLOB '"subagent-supervisor-request:supervisor:[0-9]*"')
        AND json_extract(record, '$.entry') = ? LIMIT 1
    `).get(conversationId, entryId));
  }

  insertConversation(input) {
    const at = input.createdAt || Date.now();
    const publicId = input.publicId || randomUUID();
    const { isManagedPlanPath } = require('../studio-paths.cjs');
    if (input.registerWorkspace !== false && !isManagedPlanPath(input.workspace)) {
      this.upsertWorkspace({ cwd: input.workspace });
    }
    this.db.prepare(`
      INSERT INTO weave_conversations(
        id, public_id, workspace, kind, title, title_source, goal, pinned, archived,
        created_at, updated_at, last_duration_ms, last_request_id, last_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      publicId,
      input.workspace,
      input.kind,
      input.title || '新会话',
      input.titleSource || 'auto',
      input.goal || '',
      input.pinned ? 1 : 0,
      input.archived ? 1 : 0,
      at,
      input.updatedAt || at,
      Number.isFinite(input.lastDurationMs) ? Math.max(0, Math.round(input.lastDurationMs)) : null,
      input.lastRequestId || '',
      input.lastError || '',
    );
    return this.getConversation(input.id);
  }

  updateConversation(id, patch) {
    const current = this.getConversation(id);
    if (!current) return undefined;
    const next = {
      title: patch.title ?? current.title,
      titleSource: patch.titleSource ?? current.titleSource,
      goal: patch.goal ?? current.goal,
      pinned: patch.pinned ?? current.pinned,
      archived: patch.archived ?? current.archived,
      updatedAt: patch.updatedAt ?? Date.now(),
      lastDurationMs: patch.lastDurationMs ?? current.lastDurationMs,
      lastRequestId: patch.lastRequestId ?? current.lastRequestId,
      lastError: patch.lastError ?? current.lastError,
      kind: patch.kind ?? current.kind,
      workspace: patch.workspace ?? current.workspace,
    };
    this.upsertWorkspace({ cwd: next.workspace });
    this.db.prepare(`
      UPDATE weave_conversations SET
        workspace = ?, kind = ?, title = ?, title_source = ?, goal = ?,
        pinned = ?, archived = ?, updated_at = ?, last_duration_ms = ?,
        last_request_id = ?, last_error = ?
      WHERE id = ?
    `).run(
      next.workspace,
      next.kind,
      next.title,
      next.titleSource,
      next.goal,
      next.pinned ? 1 : 0,
      next.archived ? 1 : 0,
      next.updatedAt,
      Number.isFinite(next.lastDurationMs) ? Math.max(0, Math.round(next.lastDurationMs)) : null,
      next.lastRequestId,
      next.lastError,
      current.id,
    );
    return this.getConversation(current.id);
  }

  deleteConversation(id) {
    const current = this.getConversation(id);
    if (!current) return;
    this.transaction(() => {
      this.deleteConversationProjections([current.id, current.publicId]);
      this.db.prepare('DELETE FROM weave_conversations WHERE id = ?').run(current.id);
    });
  }

  deleteConversationProjections(ids) {
    const encodedIds = JSON.stringify(ids);
    for (const table of ['weave_turn_diffs', 'weave_conversation_metric_requests', 'weave_conversation_metric_ledger', 'weave_conversation_request_traces']) {
      this.db.prepare(`DELETE FROM ${table} WHERE conversation_id IN (SELECT value FROM json_each(?))`).run(encodedIds);
    }
    for (const [key, property] of [
      ['studio.permissions.policy', 'sessions'],
      ['studio.sensitive-input-exemptions', ''],
    ]) {
      const setting = this.getSetting(key);
      const sessions = property ? setting?.[property] : setting;
      if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) continue;
      let changed = false;
      for (const id of ids) {
        if (!Object.hasOwn(sessions, id)) continue;
        delete sessions[id];
        changed = true;
      }
      if (changed) this.setSetting(key, setting);
    }
    this.pruneConversationLayouts(ids);
  }

  pruneConversationLayouts(ids = []) {
    const removed = new Set(ids.map(String).filter(Boolean));
    if (!removed.size) return;
    const hasTable = this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'weave_session_layouts'",
    ).get();
    if (!hasTable) return;
    const rows = this.db.prepare(`
      SELECT owner, surface, layout FROM weave_session_layouts
      WHERE (surface = 'center' AND owner GLOB 'worktree:*')
         OR (owner = 'studio' AND surface = 'navigation')
    `).all();
    const update = this.db.prepare('UPDATE weave_session_layouts SET layout = ? WHERE owner = ? AND surface = ?');
    const isRemovedTab = (tab) => (
      typeof tab?.sessionId === 'string'
      && removed.has(tab.sessionId)
      && !(tab.kind === 'file' && tab.source === 'workspace')
    );
    const pruneTabGroup = (tabs, active, fallbackActive) => {
      if (!Array.isArray(tabs)) return null;
      const removedIds = new Set();
      const nextTabs = [];
      for (const tab of tabs) {
        if (isRemovedTab(tab)) {
          if (typeof tab.id === 'string') removedIds.add(tab.id);
        } else {
          nextTabs.push(tab);
        }
      }
      if (!removedIds.size) return null;
      let nextActive = active;
      if (typeof active === 'string' && removedIds.has(active)) {
        const oldIndex = tabs.findIndex((tab) => tab?.id === active);
        const after = tabs.find((tab, index) => index > oldIndex && typeof tab?.id === 'string' && !removedIds.has(tab.id));
        nextActive = after?.id ?? nextTabs.at(-1)?.id ?? fallbackActive;
      }
      return { tabs: nextTabs, active: nextActive };
    };
    for (const row of rows) {
      let parsed;
      try {
        parsed = JSON.parse(row.layout);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      let changed = false;
      if (row.owner === 'studio' && row.surface === 'navigation') {
        if (typeof parsed.sessionId === 'string' && removed.has(parsed.sessionId)) {
          delete parsed.sessionId;
          changed = true;
        }
      } else if (row.surface === 'center') {
        const left = pruneTabGroup(parsed.tabs, parsed.active, 'chat');
        if (left) {
          parsed.tabs = left.tabs;
          parsed.active = left.active;
          changed = true;
        }
        if (parsed.right && typeof parsed.right === 'object' && Array.isArray(parsed.right.tabs)) {
          const right = pruneTabGroup(parsed.right.tabs, parsed.right.active, undefined);
          if (right) {
            if (right.tabs.length) {
              parsed.right = { ...parsed.right, tabs: right.tabs, active: right.active };
            } else {
              delete parsed.right;
            }
            changed = true;
          }
        }
        if (typeof parsed.lastConversationId === 'string' && removed.has(parsed.lastConversationId)) {
          const fallback = Array.isArray(parsed.tabs)
            ? parsed.tabs.find((tab) => tab?.kind === 'conversation' && typeof tab.sessionId === 'string')?.sessionId
            : undefined;
          if (fallback) parsed.lastConversationId = fallback;
          else delete parsed.lastConversationId;
          changed = true;
        }
      }
      if (changed) update.run(JSON.stringify(parsed), row.owner, row.surface);
    }
  }

  ownedConversationIds(rootIds) {
    const roots = [...new Set(rootIds
      .map((value) => Number(value))
      .filter((value) => Number.isSafeInteger(value) && value > 0))];
    if (!roots.length || !this.hasDurableConversations()) return [];
    return this.db.prepare(`
      WITH RECURSIVE tree(id) AS (
        SELECT value FROM json_each(?)
        UNION
        SELECT child.id
        FROM weave_durable_conversations AS child
        JOIN tree AS parent ON child.owner_conversation_id = parent.id
      )
      SELECT id FROM tree ORDER BY id
    `).all(JSON.stringify(roots)).map((row) => Number(row.id));
  }

  /** Snapshot the records belonging to these roots before physical cleanup. */
  durableConversationTree(rootIds = [], options = {}) {
    const conversationIds = this.ownedConversationIds(rootIds);
    if (!conversationIds.length) {
      return { conversationIds, entryIds: [], submissionIds: [], taskIds: [], documentIds: [], publicIds: [], workspaces: [] };
    }
    const encodedConversations = JSON.stringify(conversationIds);
    const encodedTreeConversations = JSON.stringify(conversationIds);
    const ownerTaskIds = conversationIds.length === 0
      ? []
      : this.db.prepare(`
          SELECT DISTINCT owner_task_id AS id
          FROM weave_durable_conversations
          WHERE id IN (SELECT value FROM json_each(?))
            AND owner_task_id IS NOT NULL
        `).all(encodedTreeConversations).map((row) => Number(row.id));
    const reporterTaskIds = conversationIds.length === 0
      ? []
      : this.db.prepare(`
          SELECT DISTINCT id
          FROM weave_durable_tasks
          WHERE CAST(json_extract(record, '$.input.conversationId') AS INTEGER)
            IN (SELECT value FROM json_each(?))
        `).all(encodedTreeConversations).map((row) => Number(row.id));
    const requestedTaskIds = Array.isArray(options.extraTaskIds)
      ? options.extraTaskIds
      : [];
    const taskIds = [...new Set([
      ...this.db.prepare(`
        SELECT id FROM weave_durable_tasks
        WHERE conversation_id IN (SELECT value FROM json_each(?))
        ORDER BY id
      `).all(encodedConversations).map((row) => Number(row.id)),
      ...ownerTaskIds,
      ...reporterTaskIds,
      ...requestedTaskIds,
    ].map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].sort((left, right) => left - right);
    const entryIds = this.db.prepare(`
      SELECT id FROM weave_durable_entries
      WHERE conversation_id IN (SELECT value FROM json_each(?))
      ORDER BY id
    `).all(encodedConversations).map((row) => Number(row.id));
    const submissionIds = this.db.prepare(`
      SELECT id FROM weave_durable_submissions
      WHERE conversation_id IN (SELECT value FROM json_each(?))
      ORDER BY id
    `).all(encodedConversations).map((row) => Number(row.id));
    const documentIds = this.db.prepare(`
      SELECT id FROM weave_durable_documents
      WHERE (
        scope_kind = 'conversation'
        AND owner_id IN (SELECT value FROM json_each(?))
      ) OR (
        scope_kind = 'task'
        AND owner_id IN (SELECT value FROM json_each(?))
      )
      ORDER BY id
    `).all(encodedConversations, JSON.stringify(taskIds)).map((row) => Number(row.id));
    const studioRows = this.db.prepare(`
      SELECT * FROM weave_conversations
      WHERE CAST(id AS TEXT) IN (
        SELECT CAST(value AS TEXT) FROM json_each(?)
      )
      ORDER BY id
    `).all(encodedConversations).map(normalizeConversationRow);
    return {
      conversationIds,
      entryIds,
      submissionIds,
      taskIds,
      documentIds,
      publicIds: studioRows.map((row) => row.publicId).filter(Boolean),
      workspaces: [...new Set(studioRows.map((row) => row.workspace).filter(Boolean))],
    };
  }

  assertNoRetainedConversationForks(ids) {
    if (!ids.length || !this.hasDurableConversations()) return;
    const selected = JSON.stringify(ids);
    const retainedFork = this.db.prepare(`
      WITH removed(id) AS (SELECT value FROM json_each(?))
      SELECT 1 FROM weave_durable_conversations
      WHERE id NOT IN (SELECT id FROM removed)
        AND json_extract(record, '$.parent.conversationId') IN (SELECT id FROM removed)
      LIMIT 1
    `).get(selected);
    if (retainedFork) {
      throw new Error('仍有分叉会话引用这些消息。请先删除相关分叉，或将它们与原会话一起删除。');
    }
  }

  /**
   * Permanently remove Durable conversation trees and the Studio projection.
   * All dependent records are deleted in one SQLite transaction, while global
   * usage analytics are intentionally retained.
   */
  deleteConversationTrees(rootIds = [], options = {}) {
    return this.transaction(() => {
      const tree = this.durableConversationTree(rootIds, options);
      const ids = [...new Set([...rootIds.map(Number), ...tree.conversationIds])]
        .filter(id => Number.isSafeInteger(id) && id > 0);
      if (!ids.length) return tree;
      const encodedIds = JSON.stringify(ids.map(String));
      const rows = this.db.prepare(`
        SELECT * FROM weave_conversations WHERE id IN (SELECT value FROM json_each(?))
      `).all(encodedIds).map(normalizeConversationRow);
      this.assertNoRetainedConversationForks(tree.conversationIds);
      const encodedConversations = JSON.stringify(tree.conversationIds);
      const encodedTasks = JSON.stringify(tree.taskIds);
      if (tree.taskIds.length && this.db.prepare(`
        SELECT 1 FROM weave_durable_tasks WHERE id IN (SELECT value FROM json_each(?))
          AND status <> 'terminal' LIMIT 1
      `).get(encodedTasks)) throw new Error('仍有任务没有停止，暂时无法安全删除会话');
      options.queueFileCleanup?.(ids, rows, tree);

      const publicIds = rows.map(row => row.publicId).filter(Boolean);
      this.deleteConversationProjections([...new Set([...ids.map(String), ...publicIds])]);
      if (tree.conversationIds.length) {
        this.deleteDurableConversationRecords(tree, encodedConversations, encodedTasks);
      }
      this.db.prepare('DELETE FROM weave_conversations WHERE id IN (SELECT value FROM json_each(?))').run(encodedIds);
      return {
        ...tree,
        publicIds,
        workspaces: [...new Set(rows.map(row => row.workspace).filter(Boolean))],
      };
    });
  }

  deleteDurableConversationRecords(tree, encodedConversations, encodedTasks) {
      const encodedDocuments = JSON.stringify(tree.documentIds);
      const encodedRecordIds = JSON.stringify([
        ...tree.conversationIds,
        ...tree.entryIds,
        ...tree.submissionIds,
        ...tree.taskIds,
        ...tree.documentIds,
      ]);
      this.db.prepare('DELETE FROM weave_asset_pending WHERE entry_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(tree.entryIds));
      this.db.prepare(`
        DELETE FROM weave_durable_document_revisions
        WHERE document_id IN (SELECT value FROM json_each(?))
      `).run(encodedDocuments);
      this.db.prepare(`
        DELETE FROM weave_durable_documents
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedDocuments);
      this.db.prepare(`
        DELETE FROM weave_durable_submissions
        WHERE conversation_id IN (SELECT value FROM json_each(?))
      `).run(encodedConversations);
      this.db.prepare(`
        DELETE FROM weave_durable_tasks
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedTasks);
      this.db.prepare(`
        DELETE FROM weave_durable_entries
        WHERE conversation_id IN (SELECT value FROM json_each(?))
      `).run(encodedConversations);
      this.db.prepare(`
        DELETE FROM weave_durable_conversations
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedConversations);
      this.db.prepare(`
        DELETE FROM weave_durable_record_ids
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedRecordIds);
  }

  readTurnDiffs(conversationId) {
    const rows = this.db.prepare(`
      SELECT payload FROM weave_turn_diffs WHERE conversation_id = ? ORDER BY at ASC
    `).all(conversationId);
    return rows.map((row) => json(row.payload, null)).filter(Boolean);
  }

  /**
   * Remove Studio projections that belong to a branch replaced by an edited
   * user message. Durable remains the transcript source of truth; metrics stay
   * untouched because they describe provider usage that already happened.
   */
  deleteConversationProjectionsFrom(conversationId, since) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId).trim()
      : '';
    const cutoff = Number(since);
    if (!key || !Number.isFinite(cutoff) || cutoff <= 0) return false;
    this.transaction(() => {
      this.db.prepare(`
        DELETE FROM weave_turn_diffs
        WHERE conversation_id = ? AND at >= ?
      `).run(key, cutoff);
      this.db.prepare(`
        DELETE FROM weave_conversation_request_traces
        WHERE conversation_id = ? AND created_at >= ?
      `).run(key, cutoff);
    });
    return true;
  }

  pruneRequestTraces({ maxTotal = 200 } = {}) {
    const limit = Number.isInteger(maxTotal) && maxTotal >= 0 ? maxTotal : 200;
    const result = this.db.prepare(`
      DELETE FROM weave_conversation_request_traces
      WHERE rowid IN (
        SELECT rowid
        FROM weave_conversation_request_traces
        ORDER BY created_at DESC, request_id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(limit);
    return Number(result?.changes) || 0;
  }

  databaseStorageStats() {
    const pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size) || 4096;
    const pageCount = Number(this.db.prepare('PRAGMA page_count').get()?.page_count) || 0;
    const freelistPages = Number(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count) || 0;
    const autoVacuum = Number(this.db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum) || 0;
    const totalBytes = pageSize * pageCount;
    const reclaimableBytes = pageSize * freelistPages;
    return { pageSize, pageCount, freelistPages, autoVacuum, totalBytes, reclaimableBytes };
  }

  /**
   * Compress legacy plain-text request trace rows into gzip blobs so older
   * histories shrink by ~85-90% without losing any trace data.
   */
  compressLegacyRequestTraces() {
    const rows = this.db.prepare(`
      SELECT rowid, payload
      FROM weave_conversation_request_traces
      WHERE typeof(payload) = 'text'
    `).all();
    if (!rows.length) return 0;
    const update = this.db.prepare(`
      UPDATE weave_conversation_request_traces
      SET payload = ?
      WHERE rowid = ?
    `);
    this.transaction(() => {
      for (const row of rows) {
        const parsed = decodeRequestTracePayload(row.payload);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        update.run(encodeRequestTracePayload(parsed), row.rowid);
      }
    });
    return rows.length;
  }

  /**
   * Automatically keep SQLite compact without requiring manual user clicks:
   * - In INCREMENTAL mode, incrementally return freelist pages once >= 2 MB.
   * - On legacy NONE databases with large dead space (>= 32 MB and >= 25%),
   *   upgrade once to INCREMENTAL and VACUUM so future deletions self-reclaim.
   */
  reclaimIdleDatabaseSpace() {
    const stats = this.databaseStorageStats();
    if (stats.autoVacuum === 2) {
      if (stats.freelistPages >= 512) {
        this.db.exec('PRAGMA incremental_vacuum(4096)');
      }
      return;
    }
    const largeDeadSpace = stats.reclaimableBytes >= 32 * 1024 * 1024
      && stats.totalBytes > 0
      && stats.reclaimableBytes / stats.totalBytes >= 0.25;
    if (largeDeadSpace) {
      this.compressLegacyRequestTraces();
      this.db.exec('PRAGMA auto_vacuum = INCREMENTAL');
      this.db.exec('VACUUM');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    }
  }

  compactDatabase({ maxTotalRequestTraces = 200 } = {}) {
    const before = this.databaseStorageStats();
    const prunedTraces = this.pruneRequestTraces({ maxTotal: maxTotalRequestTraces });
    this.compressLegacyRequestTraces();
    if (before.autoVacuum !== 2) {
      this.db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    }
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('VACUUM');
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('PRAGMA optimize');
    const after = this.databaseStorageStats();
    return {
      beforeBytes: before.totalBytes,
      afterBytes: after.totalBytes,
      freedBytes: Math.max(0, before.totalBytes - after.totalBytes),
      prunedTraces,
    };
  }

  /**
   * Persist a redacted, bounded UI projection of one actual model request.
   * A retry reuses taskId:attempt only when it is the same durable attempt, so
   * an upsert keeps recovery idempotent without collapsing distinct requests.
   */
  saveRequestTrace(conversationId, trace) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId).trim()
      : '';
    const requestId = typeof trace?.requestId === 'string' ? trace.requestId.trim() : '';
    if (!key || !requestId) return false;
    const createdAt = Number.isFinite(trace.createdAt) && trace.createdAt > 0
      ? trace.createdAt
      : Date.now();
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO weave_conversation_request_traces(conversation_id, request_id, created_at, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(conversation_id, request_id) DO UPDATE SET
          created_at = excluded.created_at,
          payload = excluded.payload
      `).run(key, requestId.slice(0, 320), createdAt, encodeRequestTracePayload(trace));
      this.db.prepare(`
        DELETE FROM weave_conversation_request_traces
        WHERE conversation_id = ? AND request_id IN (
          SELECT request_id
          FROM weave_conversation_request_traces
          WHERE conversation_id = ?
          ORDER BY created_at DESC, request_id DESC
          LIMIT -1 OFFSET ?
        )
      `).run(key, key, REQUEST_TRACE_HISTORY_LIMIT);
    });
    return true;
  }

  /**
   * Summaries are what a conversation page ships: the trace body (messages and
   * tool schemas) is up to 512k characters each, and sixteen of them were 8.6 MB
   * of a 20 MB page. The detail read below serves the one the user opens.
   */
  /**
   * 会话内容搜索用的一次粗筛。
   *
   * 直接在 Durable 的 entry JSON 上做 LIKE：库里有几千条记录，SQLite 扫一遍只要
   * 几十毫秒，比把整段历史搬到渲染层再搜便宜得多。命中后由调用方解析 JSON
   * 提取可读片段，这里只交出原始记录。
   */
  searchDurableEntries(conversationId, query, { limit = 200 } = {}) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId)
      : '';
    const needle = typeof query === 'string' ? query.trim() : '';
    if (!key || needle.length < 1) return [];
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 500)) : 200;
    // LIKE 的通配符要转义，否则用户输入 % 会命中全部记录。
    const pattern = `%${needle.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    return this.db.prepare(`
      SELECT id, record
      FROM weave_durable_entries
      WHERE conversation_id = ?
        AND record LIKE ? ESCAPE '\\'
      ORDER BY id DESC
      LIMIT ?
    `).all(key, pattern, safeLimit);
  }

  listRequestTraces(conversationId, { limit = REQUEST_TRACE_HISTORY_LIMIT, summary = true } = {}) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId)
      : '';
    if (!key) return [];
    const safeLimit = Number.isSafeInteger(limit)
      ? Math.max(1, Math.min(limit, REQUEST_TRACE_HISTORY_LIMIT))
      : REQUEST_TRACE_HISTORY_LIMIT;
    return this.db.prepare(`
      SELECT payload
      FROM weave_conversation_request_traces
      WHERE conversation_id = ?
      ORDER BY created_at DESC, request_id DESC
      LIMIT ?
    `).all(key, safeLimit)
      .map(requestTraceFromRow)
      .filter(Boolean)
      .map((trace) => (summary ? requestTraceSummary(trace) : trace))
      .reverse();
  }

  /** Full snapshot for one request; undefined when it was never captured. */
  getRequestTrace(conversationId, requestId) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId)
      : '';
    const id = typeof requestId === 'string' ? requestId.trim() : '';
    if (!key || !id) return undefined;
    const row = this.db.prepare(`
      SELECT payload
      FROM weave_conversation_request_traces
      WHERE conversation_id = ? AND request_id = ?
    `).get(key, id.slice(0, 320));
    return requestTraceFromRow(row);
  }

  findMatchingRequestTraceByTime(conversationKey, startedAt) {
    if (!conversationKey || !Number.isFinite(startedAt)) return undefined;
    const row = this.db.prepare(`
      SELECT payload FROM weave_conversation_request_traces
      WHERE conversation_id = ? AND created_at BETWEEN ? AND ?
      ORDER BY ABS(created_at - ?), created_at DESC, request_id
      LIMIT 1
    `).get(String(conversationKey), startedAt - 5000, startedAt + 5000, startedAt);
    return requestTraceFromRow(row);
  }

  saveTurnDiff(conversationId, diff) {
    this.db.prepare(`
      INSERT INTO weave_turn_diffs(conversation_id, at, payload) VALUES (?, ?, ?)
      ON CONFLICT(conversation_id, at) DO UPDATE SET payload = excluded.payload
    `).run(conversationId, diff.at, encode(diff));
    this.db.prepare(`
      DELETE FROM weave_turn_diffs
      WHERE conversation_id = ? AND at NOT IN (
        SELECT at FROM weave_turn_diffs WHERE conversation_id = ? ORDER BY at DESC LIMIT 30
      )
    `).run(conversationId, conversationId);
    return diff;
  }

}

module.exports = { conversationsRepoPrototype: ConversationsRepo.prototype };
