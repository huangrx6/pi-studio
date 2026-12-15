/**
 * 工作区、受管 Worktree、技能来源/安装记录与会话布局仓库（从 studio-db.cjs 拆分）。
 */

const path = require('node:path');
const {
  extensionTrustPath,
  json,
  projectOwnership,
  resolveOwnership,
} = require('./db-helpers.cjs');

function managedWorktreeRow(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    parentConversationId: row.parent_conversation_id,
    childConversationId: row.child_conversation_id,
    name: row.name,
    workspace: row.workspace,
    repositoryRoot: row.repository_root,
    storageRoot: row.storage_root,
    path: row.path,
    baseCommit: row.base_commit,
    branchName: row.branch_name || '',
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at === null ? undefined : row.finished_at,
    error: row.error || '',
  };
}

class WorkspacesRepo {
  listManagedWorktrees({ includeTerminal = false } = {}) {
    const rows = this.db.prepare(`
      SELECT * FROM weave_managed_worktrees
      ${includeTerminal ? '' : "WHERE status IN ('active', 'finished', 'failed')"}
      ORDER BY created_at DESC
    `).all();
    return rows.map(managedWorktreeRow);
  }

  getManagedWorktree(id) {
    return managedWorktreeRow(this.db.prepare('SELECT * FROM weave_managed_worktrees WHERE id = ?').get(id));
  }

  insertManagedWorktree(input) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO weave_managed_worktrees(
        id, parent_conversation_id, child_conversation_id, name, workspace,
        repository_root, storage_root, path, base_commit, branch_name, status, created_at, updated_at,
        finished_at, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.parentConversationId,
      input.childConversationId || '',
      input.name,
      input.workspace,
      input.repositoryRoot,
      input.storageRoot || '',
      input.path,
      input.baseCommit,
      input.branchName || '',
      input.status || 'active',
      at,
      at,
      input.finishedAt || null,
      input.error || '',
    );
    return this.getManagedWorktree(input.id);
  }

  updateManagedWorktree(id, patch = {}) {
    const current = this.getManagedWorktree(id);
    if (!current) throw new Error('托管工作树不存在');
    const status = ['active', 'finished', 'applied', 'discarded', 'removed', 'failed']
      .includes(patch.status) ? patch.status : current.status;
    const finishedAt = patch.finishedAt === undefined
      ? current.finishedAt ?? null
      : patch.finishedAt;
    this.db.prepare(`
      UPDATE weave_managed_worktrees
      SET child_conversation_id = ?, status = ?, updated_at = ?, finished_at = ?, error = ?
      WHERE id = ?
    `).run(
      patch.childConversationId ?? current.childConversationId,
      status,
      Date.now(),
      finishedAt,
      String(patch.error ?? current.error ?? '').slice(0, 4_000),
      id,
    );
    return this.getManagedWorktree(id);
  }

  removeManagedWorktree(id) {
    this.db.prepare('DELETE FROM weave_managed_worktrees WHERE id = ?').run(id);
  }

  listSkillSources() {
    return this.db.prepare('SELECT * FROM weave_skill_sources ORDER BY created_at ASC, name ASC')
      .all()
      .map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        location: row.location,
        enabled: Boolean(row.enabled),
        lastSyncedAt: row.last_synced_at ?? undefined,
        itemCount: Number(row.item_count) || 0,
        lastError: row.last_error || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
  }

  upsertSkillSource(input) {
    const at = Date.now();
    const current = this.db.prepare('SELECT * FROM weave_skill_sources WHERE id = ?').get(input.id);
    this.db.prepare(`
      INSERT INTO weave_skill_sources(
        id, name, type, location, enabled, last_synced_at, item_count,
        last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        location = excluded.location,
        enabled = excluded.enabled,
        last_synced_at = excluded.last_synced_at,
        item_count = excluded.item_count,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.name,
      input.type,
      input.location,
      input.enabled === false ? 0 : 1,
      input.lastSyncedAt ?? current?.last_synced_at ?? null,
      Number(input.itemCount ?? current?.item_count) || 0,
      String(input.lastError ?? current?.last_error ?? '').slice(0, 4_000),
      current?.created_at || at,
      at,
    );
    return this.listSkillSources().find((item) => item.id === input.id);
  }

  setSkillSourceStatus(id, patch = {}) {
    const current = this.db.prepare('SELECT * FROM weave_skill_sources WHERE id = ?').get(id);
    if (!current) throw new Error('技能源不存在');
    this.db.prepare(`
      UPDATE weave_skill_sources
      SET last_synced_at = ?, item_count = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(
      patch.lastSyncedAt ?? current.last_synced_at ?? null,
      Number(patch.itemCount ?? current.item_count) || 0,
      String(patch.lastError ?? current.last_error ?? '').slice(0, 4_000),
      Date.now(),
      id,
    );
    return this.listSkillSources().find((item) => item.id === id);
  }

  setSkillSourceEnabled(id, enabled) {
    const current = this.db.prepare('SELECT id FROM weave_skill_sources WHERE id = ?').get(id);
    if (!current) throw new Error('技能源不存在');
    this.db.prepare('UPDATE weave_skill_sources SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, Date.now(), id);
    return this.listSkillSources().find((item) => item.id === id);
  }

  removeSkillSource(id) {
    this.db.prepare('DELETE FROM weave_skill_sources WHERE id = ?').run(id);
  }

  listSkillInstallations() {
    return this.db.prepare('SELECT * FROM weave_skill_installations ORDER BY installed_at DESC')
      .all()
      .map((row) => ({
        path: row.path,
        sourceId: row.source_id,
        listingId: row.listing_id,
        name: row.name,
        version: row.version,
        sha256: row.sha256,
        ...projectOwnership(row),
        installedAt: row.installed_at,
      }));
  }

  getSkillInstallation(pathValue) {
    return this.listSkillInstallations().find((item) => item.path === path.resolve(pathValue));
  }

  upsertSkillInstallation(input) {
    const at = Date.now();
    const pathValue = path.resolve(input.path);
    const current = this.getSkillInstallation(pathValue);
    const ownership = resolveOwnership(input, current);
    this.db.prepare(`
      INSERT INTO weave_skill_installations(
        path, source_id, listing_id, name, version, sha256,
        owner_plugin_id, origin, managed, user_override, installed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        source_id = excluded.source_id,
        listing_id = excluded.listing_id,
        name = excluded.name,
        version = excluded.version,
        sha256 = excluded.sha256,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        installed_at = excluded.installed_at
    `).run(
      pathValue,
      input.sourceId,
      input.listingId,
      input.name,
      input.version || '0.0.0',
      input.sha256,
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      at,
    );
    return this.getSkillInstallation(pathValue);
  }

  setSkillInstallationOwnership(pathValue, ownershipInput = {}) {
    const current = this.getSkillInstallation(pathValue);
    if (!current) throw new Error('技能安装记录不存在');
    const ownership = resolveOwnership({ ...current, ...ownershipInput }, current);
    this.db.prepare(`
      UPDATE weave_skill_installations
      SET owner_plugin_id = ?, origin = ?, managed = ?, user_override = ?
      WHERE path = ?
    `).run(
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      path.resolve(pathValue),
    );
    return this.getSkillInstallation(pathValue);
  }

  removeSkillInstallation(pathValue) {
    this.db.prepare('DELETE FROM weave_skill_installations WHERE path = ?')
      .run(path.resolve(pathValue));
  }

  workspaceTreeRecords() {
    return new Map(this.db.prepare('SELECT cwd, worktree_info FROM weave_workspaces WHERE worktree_info IS NOT NULL')
      .all().map(row => [row.cwd, JSON.parse(row.worktree_info)]));
  }

  setWorkspaceTreeRecord(cwd, tree) {
    this.db.prepare('UPDATE weave_workspaces SET worktree_info = ? WHERE cwd = ?').run(tree ? JSON.stringify(tree) : null, cwd);
  }

  listWorkspaces() {
    const { isManagedPlanPath } = require('../studio-paths.cjs');
    return this.db.prepare(`
      SELECT cwd, name, hidden, position, created_at, updated_at
      FROM weave_workspaces ORDER BY position ASC, name COLLATE NOCASE ASC
    `).all()
      .filter((row) => !isManagedPlanPath(row.cwd))
      .map((row) => ({
        cwd: row.cwd,
        name: row.name,
        hidden: Boolean(row.hidden),
        position: row.position,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
  }

  listPlanRunSessionIds() {
    const ids = new Set();
    const rows = this.db.prepare('SELECT id, session_id AS sessionId FROM weave_plan_runs').all();
    for (const row of rows) {
      if (row.id) ids.add(String(row.id));
      if (row.sessionId) ids.add(String(row.sessionId));
    }
    return ids;
  }

  getWorkspace(cwd) {
    const row = this.db.prepare('SELECT * FROM weave_workspaces WHERE cwd = ?').get(cwd);
    return row ? {
      cwd: row.cwd,
      name: row.name,
      hidden: Boolean(row.hidden),
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } : undefined;
  }

  upsertWorkspace({ cwd, name, hidden, position }) {
    const at = Date.now();
    const current = this.getWorkspace(cwd);
    const next = {
      cwd,
      name: name || current?.name || path.basename(cwd) || cwd,
      hidden: hidden === undefined ? Boolean(current?.hidden) : Boolean(hidden),
      position: position === undefined ? current?.position ?? this.nextWorkspacePosition() : Number(position),
    };
    this.db.prepare(`
      INSERT INTO weave_workspaces(cwd, name, hidden, position, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(cwd) DO UPDATE SET
        name = excluded.name,
        hidden = excluded.hidden,
        position = excluded.position,
        updated_at = excluded.updated_at
    `).run(next.cwd, next.name, next.hidden ? 1 : 0, next.position, current?.createdAt || at, at);
    return this.getWorkspace(cwd);
  }

  nextWorkspacePosition() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS value FROM weave_workspaces').get().value) || 0;
  }

  removeWorkspace(cwd) {
    return this.transaction(() => {
      const count = Number(this.db.prepare('SELECT COUNT(*) AS count FROM weave_conversations WHERE workspace = ?').get(cwd).count);
      if (count > 0) throw new Error('工作区仍有会话，不能删除');
      this.db.prepare('DELETE FROM weave_project_resource_trust WHERE workspace = ?').run(cwd);
      this.db.prepare('DELETE FROM weave_session_layouts WHERE owner = ?').run('draft:' + cwd);
      this.db.prepare("DELETE FROM weave_session_layouts WHERE owner GLOB 'worktree:*' AND json_extract(substr(owner, 10), '$[0]') = ?").run(cwd);
      this.removeProjectExtensionsForWorkspace(cwd);
      this.db.prepare(`
        INSERT OR REPLACE INTO weave_usage_project_names(workspace, name)
        SELECT cwd, name FROM weave_workspaces WHERE cwd = ? AND EXISTS (SELECT 1 FROM weave_usage_daily WHERE workspace = ?)
      `).run(cwd, cwd);
      // Removing a workspace detaches and pauses associated plans rather than cascading deletion of plans and run history.
      this.db.prepare(`
        UPDATE weave_plans
        SET project_cwd = NULL,
            status = CASE WHEN status = 'active' THEN 'paused' ELSE status END,
            next_at = NULL,
            pause_reason = CASE WHEN pause_reason = '' THEN '关联的项目已移除，请重新指定工作目录后恢复' ELSE pause_reason END
        WHERE project_cwd = ?
      `).run(cwd);
      this.db.prepare('DELETE FROM weave_workspaces WHERE cwd = ?').run(cwd);
    });
  }

  /**
   * Project extension rows are keyed by manifest id, while their source path
   * is the authoritative workspace binding. Remove only rows whose source
   * remains inside this workspace so an unrelated project with a colliding
   * manifest id is never deleted.
   */
  removeProjectExtensionsForWorkspace(cwd) {
    const workspace = path.resolve(cwd);
    this.db.prepare('DELETE FROM weave_extension_trust WHERE workspace = ?').run(extensionTrustPath(cwd));
    const rows = this.db.prepare(
      "SELECT id, source FROM weave_extensions WHERE scope = 'project'",
    ).all();
    const remove = this.db.prepare('DELETE FROM weave_extensions WHERE id = ?');
    const removed = [];
    for (const row of rows) {
      const source = path.resolve(String(row.source || ''));
      const relative = path.relative(workspace, source);
      if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
        remove.run(row.id);
        removed.push(row.id);
      }
    }
    return removed;
  }


  adoptDraftTools(workspace, publicId) {
    this.db.prepare("UPDATE weave_session_layouts SET owner = ? WHERE owner = ? AND surface = 'tools'")
      .run('conversation:' + publicId, 'draft:' + workspace);
  }

  getSessionLayout(owner, surface) {
    const row = this.db.prepare('SELECT layout FROM weave_session_layouts WHERE owner = ? AND surface = ?').get(owner, surface);
    if (!row) return null;
    const layout = JSON.parse(row.layout);
    if (!owner.startsWith('worktree:') || !Array.isArray(layout?.tabs)) return layout;
    const [cwd] = JSON.parse(owner.slice('worktree:'.length));
    const sessions = new Set(this.db.prepare('SELECT public_id FROM weave_conversations WHERE workspace = ? AND archived = 0').all(cwd).map(item => item.public_id));
    layout.tabs = layout.tabs.filter(tab => !tab.sessionId || (tab.kind === 'file' && tab.source === 'workspace') || sessions.has(tab.sessionId));
    if (layout.active !== 'chat' && !layout.tabs.some(tab => tab.id === layout.active)) layout.active = layout.tabs.at(-1)?.id ?? 'chat';
    if (layout.lastConversationId && !sessions.has(layout.lastConversationId)) {
      const next = layout.tabs.find(tab => tab.id === layout.active && tab.kind === 'conversation') ?? layout.tabs.find(tab => tab.kind === 'conversation');
      layout.lastConversationId = next?.sessionId;
    }
    return layout;
  }

  setSessionLayout(owner, surface, layout) {
    if (typeof owner !== 'string' || owner.length > 8192 || !/^(studio$|draft:.*$|(worktree|conversation|temporary|room):.+$)/u.test(owner)
      || (surface === 'inspector' && !owner.startsWith('conversation:'))
      || !['center', 'tools', 'navigation', 'inspector'].includes(surface)) throw new Error('无效的会话布局');
    if (owner.startsWith('conversation:') && !this.getConversation(owner.slice('conversation:'.length))) return;
    if (owner.startsWith('room:') && !this.sessionWorkspace(owner)) return;
    if (owner.startsWith('temporary:') && this.db.prepare('SELECT 1 FROM weave_deleted_temporary_layouts WHERE id = ?').get(owner.slice('temporary:'.length))) return;
    if (owner.startsWith('worktree:')) {
      const scope = json(owner.slice('worktree:'.length), null);
      if (surface !== 'center' || !Array.isArray(scope) || scope.length !== 3 || typeof scope[0] !== 'string'
        || !['branch', 'detached', 'directory'].includes(scope[1]) || typeof scope[2] !== 'string') throw new Error('无效的工作树布局');
      if (!this.getWorkspace(scope[0])) return;
    }
    const serialized = JSON.stringify(layout);
    if (!serialized || serialized.length > 524288) throw new Error('会话布局超出存储限制');
    this.db.prepare(`INSERT INTO weave_session_layouts(owner, surface, layout) VALUES (?, ?, ?)
      ON CONFLICT(owner, surface) DO UPDATE SET layout = excluded.layout`).run(owner, surface, serialized);
  }

}

module.exports = { workspacesRepoPrototype: WorkspacesRepo.prototype };
