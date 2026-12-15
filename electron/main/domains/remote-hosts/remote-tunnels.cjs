/**
 * Local TCP port forwarding (`ssh -L`) manager & SQLite persistence for Remote Hosts (Phase 2a).
 *
 * Security & cleanup invariants:
 * - Local bind address is strictly restricted to loopback (`127.0.0.1` or `::1`)
 *   so internal remote services are never inadvertently exposed to LAN interfaces.
 * - Uses the same `connectSshWithJump` engine as probes & interactive terminals
 *   (strict dual-hop TOFU + algorithm pinning + `agentForward: false`).
 * - Stopping a tunnel, deleting the tunnel/host, SSH disconnect, or app shutdown
 *   deterministically closes the listening `net.Server`, destroys every forwarded
 *   TCP socket, and disposes the underlying SSH client(s).
 */

const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { redactErrorText } = require('./ssh-client.cjs');

const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

function normalizeTunnelName(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) throw new Error('请填写端口转发名称');
  if (clean.length > 100) throw new Error('端口转发名称长度不能超过 100 个字符');
  if (/[\x00-\x1f\x7f]/u.test(clean)) throw new Error('端口转发名称不能包含控制字符');
  return clean;
}

function normalizeLocalHost(value) {
  const raw = typeof value === 'string' && value.trim() ? value.trim().toLowerCase() : '127.0.0.1';
  if (!ALLOWED_LOCAL_HOSTS.has(raw)) {
    throw new Error('本地监听地址仅允许环回地址（127.0.0.1 / ::1），防止意外向局域网暴露远端服务');
  }
  return raw === 'localhost' ? '127.0.0.1' : raw;
}

function normalizeLocalPort(value) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 65535) {
    throw new Error('本地监听端口必须是 0（自动分配）或 1 到 65535 之间的整数');
  }
  return numeric;
}

function normalizeRemoteHost(value) {
  const clean = typeof value === 'string' && value.trim() ? value.trim() : '127.0.0.1';
  if (clean.length > 253 || /\s|[\x00-\x1f\x7f]/u.test(clean)) {
    throw new Error('远端目标主机地址格式无效');
  }
  return clean;
}

function normalizeRemotePort(value) {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
    throw new Error('远端目标端口必须是 1 到 65535 之间的整数');
  }
  return numeric;
}

function createRemoteTunnelsManager({
  database,
  connectHost,
  onFingerprintMismatch,
} = {}) {
  const resolveDb = () => database || getStudioDatabase();
  const active = new Map();
  const lastErrors = new Map();

  function rowToDto(row, hostNameMap) {
    const live = active.get(row.id);
    const lastError = lastErrors.get(row.id) || '';
    return {
      id: row.id,
      hostId: row.host_id,
      hostName: hostNameMap?.get(row.host_id) || row.host_name || undefined,
      name: row.name,
      localHost: row.local_host,
      localPort: Number(row.local_port),
      remoteHost: row.remote_host,
      remotePort: Number(row.remote_port),
      status: live ? 'running' : (lastError ? 'error' : 'stopped'),
      boundPort: live ? live.boundPort : null,
      activeConnections: live ? live.sockets.size : 0,
      lastError: live ? '' : lastError,
      startedAt: live ? live.startedAt : null,
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function listTunnels(hostId) {
    const db = resolveDb().db;
    const rows = hostId
      ? db.prepare(`
          SELECT t.*, h.name AS host_name
          FROM weave_remote_tunnels t
          LEFT JOIN weave_remote_hosts h ON h.id = t.host_id
          WHERE t.host_id = ?
          ORDER BY t.created_at ASC
        `).all(hostId)
      : db.prepare(`
          SELECT t.*, h.name AS host_name
          FROM weave_remote_tunnels t
          LEFT JOIN weave_remote_hosts h ON h.id = t.host_id
          ORDER BY h.name ASC, t.name ASC, t.created_at ASC
        `).all();
    return rows.map((row) => rowToDto(row));
  }

  function getTunnel(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const db = resolveDb().db;
    const row = db.prepare(`
      SELECT t.*, h.name AS host_name
      FROM weave_remote_tunnels t
      LEFT JOIN weave_remote_hosts h ON h.id = t.host_id
      WHERE t.id = ?
    `).get(id);
    return row ? rowToDto(row) : null;
  }

  function teardownLive(id, errorMessage = '') {
    const live = active.get(id);
    if (!live) return;
    active.delete(id);
    if (errorMessage) lastErrors.set(id, errorMessage);
    for (const sock of live.sockets) {
      try { sock.destroy(); } catch { /* noop */ }
    }
    live.sockets.clear();
    try { live.server.close(); } catch { /* noop */ }
    try { live.disposeSsh(); } catch { /* noop */ }
  }

  function saveTunnel(input = {}) {
    const db = resolveDb().db;
    const now = Date.now();
    const hostId = typeof input.hostId === 'string' ? input.hostId.trim() : '';
    if (!hostId) throw new Error('请选择关联的远程主机');
    const hostExists = db.prepare('SELECT id FROM weave_remote_hosts WHERE id = ?').get(hostId);
    if (!hostExists) throw new Error('关联的远程主机不存在');

    const name = normalizeTunnelName(input.name);
    const localHost = normalizeLocalHost(input.localHost);
    const localPort = normalizeLocalPort(input.localPort);
    const remoteHost = normalizeRemoteHost(input.remoteHost);
    const remotePort = normalizeRemotePort(input.remotePort);

    const existing = input.id
      ? db.prepare('SELECT id FROM weave_remote_tunnels WHERE id = ?').get(input.id)
      : null;

    if (existing && active.has(existing.id)) {
      teardownLive(existing.id);
    }

    const id = existing ? existing.id : randomUUID();
    lastErrors.delete(id);

    if (existing) {
      db.prepare(`
        UPDATE weave_remote_tunnels
        SET host_id = ?, name = ?, local_host = ?, local_port = ?, remote_host = ?, remote_port = ?, updated_at = ?
        WHERE id = ?
      `).run(hostId, name, localHost, localPort, remoteHost, remotePort, now, id);
    } else {
      db.prepare(`
        INSERT INTO weave_remote_tunnels(
          id, host_id, name, local_host, local_port, remote_host, remote_port, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, hostId, name, localHost, localPort, remoteHost, remotePort, now, now);
    }
    return getTunnel(id);
  }

  function deleteTunnel(id) {
    teardownLive(id);
    lastErrors.delete(id);
    const db = resolveDb().db;
    db.prepare('DELETE FROM weave_remote_tunnels WHERE id = ?').run(id);
    return { ok: true };
  }

  function stopTunnel(id) {
    teardownLive(id);
    lastErrors.delete(id);
    return getTunnel(id);
  }

  function stopTunnelsByHost(hostId) {
    const db = resolveDb().db;
    const rows = db.prepare('SELECT id FROM weave_remote_tunnels WHERE host_id = ?').all(hostId);
    for (const row of rows) {
      teardownLive(row.id);
      lastErrors.delete(row.id);
    }
  }

  async function startTunnel(id, connectOptions = {}) {
    const db = resolveDb().db;
    const row = db.prepare('SELECT * FROM weave_remote_tunnels WHERE id = ?').get(id);
    if (!row) {
      return { ok: false, code: 'HOST_NOT_FOUND', message: '端口转发配置不存在' };
    }
    if (active.has(id)) {
      return { ok: true, tunnel: getTunnel(id) };
    }
    lastErrors.delete(id);

    let connection;
    try {
      connection = await connectHost(row.host_id, connectOptions);
    } catch (err) {
      const code = err?.code || 'CONNECTION_FAILED';
      const safeMsg = redactErrorText(err?.message || String(err), err?._secrets || {});
      if (code === 'FINGERPRINT_MISMATCH' && err?.challenge?.hostId) {
        onFingerprintMismatch?.(err.challenge.hostId);
      }
      if (code !== 'FINGERPRINT_UNTRUSTED') {
        lastErrors.set(id, safeMsg);
      }
      return {
        ok: false,
        code,
        message: safeMsg,
        ...(err?.challenge ? { challenge: err.challenge } : {}),
        tunnel: getTunnel(id),
      };
    }

    const { client: sshClient, dispose: disposeSsh } = connection;
    const sockets = new Set();

    const server = net.createServer((localSocket) => {
      sockets.add(localSocket);
      const cleanupLocal = () => {
        sockets.delete(localSocket);
        try { localSocket.destroy(); } catch { /* noop */ }
      };
      localSocket.on('close', () => sockets.delete(localSocket));
      localSocket.on('error', cleanupLocal);

      sshClient.forwardOut(
        localSocket.remoteAddress || '127.0.0.1',
        localSocket.remotePort || 0,
        row.remote_host,
        Number(row.remote_port),
        (err, remoteStream) => {
          if (err) {
            cleanupLocal();
            return;
          }
          localSocket.pipe(remoteStream);
          remoteStream.pipe(localSocket);
          remoteStream.on('error', cleanupLocal);
          remoteStream.on('close', cleanupLocal);
          localSocket.on('close', () => {
            try { remoteStream.end(); } catch { /* noop */ }
            try { remoteStream.destroy(); } catch { /* noop */ }
          });
        },
      );
    });

    try {
      const boundPort = await new Promise((resolve, reject) => {
        const onError = (err) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : Number(row.local_port));
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(Number(row.local_port), row.local_host);
      });

      const entry = {
        server,
        sshClient,
        disposeSsh,
        sockets,
        boundPort,
        startedAt: Date.now(),
      };
      active.set(id, entry);

      server.on('error', (err) => {
        teardownLive(id, `本地监听异常：${err.message}`);
      });
      sshClient.once('close', () => {
        if (active.get(id) === entry) {
          teardownLive(id, 'SSH 连接已断开，端口转发已自动停止');
        }
      });
      sshClient.once('error', (err) => {
        if (active.get(id) === entry) {
          teardownLive(id, `SSH 连接异常：${err.message}`);
        }
      });

      return { ok: true, tunnel: getTunnel(id) };
    } catch (err) {
      try { server.close(); } catch { /* noop */ }
      try { disposeSsh(); } catch { /* noop */ }
      const msg = err?.code === 'EADDRINUSE'
        ? `本地端口 ${row.local_host}:${row.local_port} 已被占用，请更换端口后重试`
        : err?.code === 'EACCES'
          ? `无权监听本地端口 ${row.local_host}:${row.local_port}（请使用 1024 以上端口）`
          : `启动本地端口监听失败：${err?.message || String(err)}`;
      lastErrors.set(id, msg);
      return {
        ok: false,
        code: 'TUNNEL_BIND_FAILED',
        message: msg,
        tunnel: getTunnel(id),
      };
    }
  }

  function shutdown() {
    for (const id of [...active.keys()]) {
      teardownLive(id);
    }
    lastErrors.clear();
  }

  function activeTunnelCount() {
    return active.size;
  }

  return {
    listTunnels,
    getTunnel,
    saveTunnel,
    deleteTunnel,
    startTunnel,
    stopTunnel,
    stopTunnelsByHost,
    shutdown,
    activeTunnelCount,
  };
}

module.exports = {
  ALLOWED_LOCAL_HOSTS,
  createRemoteTunnelsManager,
};
