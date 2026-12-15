/**
 * SQLite persistence & SFTP CAS facade for Remote Workspaces (`remote_workspaces`, Phase 2b).
 */

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { redactErrorText } = require('./ssh-client.cjs');
const {
  normalizeRemoteRoot,
  listRemoteDirectory,
  readRemoteFile,
  writeRemoteFileCas,
} = require('./remote-sftp.cjs');

function normalizeWorkspaceName(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw new Error('请填写远程工作区名称');
  if (clean.length > 100) throw new Error('远程工作区名称长度不能超过 100 个字符');
  if (/[\x00-\x1f\x7f]/u.test(clean)) throw new Error('远程工作区名称不能包含控制字符');
  return clean;
}

function normalizeDescription(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length > 300) throw new Error('工作区说明长度不能超过 300 个字符');
  return clean;
}

function createRemoteWorkspacesManager({
  database,
  connectHost,
  onFingerprintMismatch,
} = {}) {
  const resolveDb = () => database || getStudioDatabase();

  function rowToDto(row) {
    const endpoint = row.host_addr
      ? `${row.host_user || ''}@${row.host_addr}${Number(row.host_port) === 22 || !row.host_port ? '' : `:${row.host_port}`}`
      : undefined;
    return {
      id: row.id,
      hostId: row.host_id,
      hostName: row.host_name || undefined,
      hostEndpoint: endpoint,
      name: row.name,
      remotePath: row.remote_path,
      description: row.description || '',
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function listWorkspaces(hostId) {
    const db = resolveDb().db;
    const rows = hostId
      ? db.prepare(`
          SELECT w.*, h.name AS host_name, h.username AS host_user, h.host AS host_addr, h.port AS host_port
          FROM weave_remote_workspaces w
          LEFT JOIN weave_remote_hosts h ON h.id = w.host_id
          WHERE w.host_id = ?
          ORDER BY w.name ASC, w.created_at ASC
        `).all(hostId)
      : db.prepare(`
          SELECT w.*, h.name AS host_name, h.username AS host_user, h.host AS host_addr, h.port AS host_port
          FROM weave_remote_workspaces w
          LEFT JOIN weave_remote_hosts h ON h.id = w.host_id
          ORDER BY h.name ASC, w.name ASC, w.created_at ASC
        `).all();
    return rows.map(rowToDto);
  }

  function getWorkspace(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const db = resolveDb().db;
    const row = db.prepare(`
      SELECT w.*, h.name AS host_name, h.username AS host_user, h.host AS host_addr, h.port AS host_port
      FROM weave_remote_workspaces w
      LEFT JOIN weave_remote_hosts h ON h.id = w.host_id
      WHERE w.id = ?
    `).get(id);
    return row ? rowToDto(row) : null;
  }

  function saveWorkspace(input = {}) {
    const db = resolveDb().db;
    const now = Date.now();
    const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : '';
    if (!hostId) throw new Error('请选择关联的远程主机');
    const hostExists = db.prepare('SELECT id FROM weave_remote_hosts WHERE id = ?').get(hostId);
    if (!hostExists) throw new Error('关联的远程主机不存在');

    const name = normalizeWorkspaceName(input.name);
    const remotePath = normalizeRemoteRoot(input.remotePath);
    const description = normalizeDescription(input.description);

    const existing = input.id
      ? db.prepare('SELECT id FROM weave_remote_workspaces WHERE id = ?').get(input.id)
      : null;
    const id = existing ? existing.id : randomUUID();

    const dup = db.prepare(
      'SELECT id, name FROM weave_remote_workspaces WHERE host_id = ? AND remote_path = ? AND id != ?',
    ).get(hostId, remotePath, id);
    if (dup) {
      throw new Error(`该主机已存在相同目录的工作区「${dup.name}」`);
    }

    if (existing) {
      db.prepare(`
        UPDATE weave_remote_workspaces
        SET host_id = ?, name = ?, remote_path = ?, description = ?, updated_at = ?
        WHERE id = ?
      `).run(hostId, name, remotePath, description, now, id);
    } else {
      db.prepare(`
        INSERT INTO weave_remote_workspaces(id, host_id, name, remote_path, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(id, hostId, name, remotePath, description, now, now);
    }
    return getWorkspace(id);
  }

  function deleteWorkspace(id) {
    const db = resolveDb().db;
    db.prepare('DELETE FROM weave_remote_workspaces WHERE id = ?').run(id);
    return { ok: true };
  }

  async function withWorkspaceConnection(workspaceId, action, connectOptions = {}) {
    const ws = getWorkspace(workspaceId);
    if (!ws) {
      return { ok: false, code: 'HOST_NOT_FOUND', message: '远程工作区不存在' };
    }
    let connection;
    try {
      connection = await connectHost(ws.hostId, connectOptions);
    } catch (err) {
      const code = err?.code || 'CONNECTION_FAILED';
      const safeMsg = redactErrorText(err?.message || String(err), err?._secrets || {});
      if (code === 'FINGERPRINT_MISMATCH' && err?.challenge?.hostId) {
        onFingerprintMismatch?.(err.challenge.hostId);
      }
      return {
        ok: false,
        code,
        message: safeMsg,
        ...(err?.challenge ? { challenge: err.challenge } : {}),
      };
    }

    try {
      return await action(connection.client, ws);
    } catch (err) {
      const code = typeof err?.code === 'string' ? err.code : 'SFTP_ERROR';
      return {
        ok: false,
        code,
        message: err instanceof Error ? err.message : String(err),
      };
    } finally {
      try { connection.dispose?.(); } catch { /* noop */ }
    }
  }

  function listDir({ workspaceId, path: relPath = '' } = {}, connectOptions = {}) {
    return withWorkspaceConnection(
      workspaceId,
      (client, ws) => listRemoteDirectory(client, ws.remotePath, relPath),
      connectOptions,
    );
  }

  function readFile({ workspaceId, path: relPath } = {}, connectOptions = {}) {
    return withWorkspaceConnection(
      workspaceId,
      (client, ws) => readRemoteFile(client, ws.remotePath, relPath),
      connectOptions,
    );
  }

  function writeFile({
    workspaceId,
    path: relPath,
    content,
    expectedSha256,
    createIfMissing = false,
  } = {}, connectOptions = {}) {
    return withWorkspaceConnection(
      workspaceId,
      (client, ws) => writeRemoteFileCas(client, ws.remotePath, relPath, content, {
        expectedSha256,
        createIfMissing,
      }),
      connectOptions,
    );
  }

  return {
    listWorkspaces,
    getWorkspace,
    saveWorkspace,
    deleteWorkspace,
    listDir,
    readFile,
    writeFile,
  };
}

module.exports = {
  createRemoteWorkspacesManager,
};
