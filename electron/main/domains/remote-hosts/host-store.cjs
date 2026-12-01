/**
 * SQLite persistence & safeStorage-backed credential store for Remote Hosts.
 *
 * Security invariants:
 * - Passwords, private key bodies, and passphrases are encrypted via Electron
 *   safeStorage (`domains/secrets/secure-value.cjs`) in `remote_host_secrets`.
 * - Plaintext credentials are NEVER returned by list/get/save DTOs and NEVER logged.
 * - Security/connection edits monotonically increment `host_revision`.
 * - Custom probe command names are strictly validated against
 *   `^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$` (no leading `-`, zero shell metachars).
 */

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { encryptValueAsync, decryptValueAsync } = require('../secrets/secure-value.cjs');

const VALID_COMMAND_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const VALID_RISK_TIERS = new Set(['dev', 'staging', 'prod']);
const VALID_AUTH_METHODS = new Set(['agent', 'key-file', 'key-vault', 'password']);
const VALID_STATUSES = new Set(['unknown', 'reachable', 'unreachable', 'fingerprint_mismatch']);

function parseJson(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function isValidProbeCommandName(name) {
  return typeof name === 'string' && VALID_COMMAND_NAME_RE.test(name);
}

function normalizeCustomProbeCommands(commands) {
  if (commands === undefined || commands === null) return [];
  if (!Array.isArray(commands)) {
    throw new Error('自定义探测命令必须是字符串数组');
  }
  const seen = new Set();
  const normalized = [];
  for (const item of commands) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed) continue;
    if (!VALID_COMMAND_NAME_RE.test(trimmed)) {
      throw new Error(`非法探测命令名「${trimmed.slice(0, 32)}」：仅允许字母、数字、下划线开头，且只含字母/数字/点/下划线/连字符`);
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
    if (normalized.length > 24) {
      throw new Error('自定义探测命令最多支持 24 项');
    }
  }
  return normalized;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const list = [];
  for (const raw of tags) {
    const clean = String(raw ?? '').trim().slice(0, 32);
    if (!clean || /[\x00-\x1f\x7f]/u.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    list.push(clean);
    if (list.length >= 16) break;
  }
  return list;
}

function normalizeSingleLine(value, label, { required = false, max = 120 } = {}) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (required && !clean) throw new Error(`请填写${label}`);
  if (clean.length > max) throw new Error(`${label}长度不能超过 ${max} 个字符`);
  if (/[\x00-\x1f\x7f]/u.test(clean)) throw new Error(`${label}不能包含换行或控制字符`);
  return clean;
}

function normalizePort(value) {
  const numeric = value === undefined || value === null || value === '' ? 22 : Number(value);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
    throw new Error('SSH 端口必须是 1 到 65535 之间的整数');
  }
  return numeric;
}

function createRemoteHostStore({
  database,
  encryptAsync = encryptValueAsync,
  decryptAsync = decryptValueAsync,
} = {}) {
  const resolveDb = () => database || getStudioDatabase();

  function secretKindsByHost(db, hostId) {
    const rows = hostId
      ? db.prepare('SELECT host_id, kind FROM remote_host_secrets WHERE host_id = ?').all(hostId)
      : db.prepare('SELECT host_id, kind FROM remote_host_secrets').all();
    const map = new Map();
    for (const row of rows) {
      let set = map.get(row.host_id);
      if (!set) {
        set = new Set();
        map.set(row.host_id, set);
      }
      set.add(row.kind);
    }
    return map;
  }

  function rowToDto(row, secretSet = new Set()) {
    return {
      id: row.id,
      name: row.name,
      groupName: row.group_name || '',
      tags: parseJson(row.tags_json, []),
      kind: row.kind || 'ssh',
      riskTier: VALID_RISK_TIERS.has(row.risk_tier) ? row.risk_tier : 'dev',
      hostRevision: Number(row.host_revision) || 1,
      host: row.host,
      port: Number(row.port) || 22,
      username: row.username,
      authMethod: VALID_AUTH_METHODS.has(row.auth_method) ? row.auth_method : 'agent',
      privateKeyPath: row.private_key_path || '',
      agentSocketPath: row.agent_socket_path || '',
      hasPasswordSecret: secretSet.has('password'),
      hasPrivateKeySecret: secretSet.has('private_key'),
      hasPassphraseSecret: secretSet.has('passphrase'),
      jumpHostId: row.jump_host_id || null,
      defaultWorkdir: row.default_workdir || '',
      hostKeyAlgorithm: row.host_key_algorithm || '',
      hostKeyFingerprint: row.host_key_fingerprint || '',
      customProbeCommands: parseJson(row.custom_probe_commands_json, []),
      capabilities: parseJson(row.capabilities_json, {}),
      lastStatus: VALID_STATUSES.has(row.last_status) ? row.last_status : 'unknown',
      lastLatencyMs: row.last_latency_ms === null || row.last_latency_ms === undefined ? null : Number(row.last_latency_ms),
      lastCheckedAt: row.last_checked_at === null || row.last_checked_at === undefined ? null : Number(row.last_checked_at),
      createdAt: Number(row.created_at) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function listHosts() {
    const db = resolveDb().db;
    const rows = db.prepare('SELECT * FROM remote_hosts ORDER BY group_name ASC, name ASC, created_at ASC').all();
    const secretsMap = secretKindsByHost(db);
    return rows.map((row) => rowToDto(row, secretsMap.get(row.id)));
  }

  function getHost(id) {
    if (typeof id !== 'string' || !id.trim()) return null;
    const db = resolveDb().db;
    const row = db.prepare('SELECT * FROM remote_hosts WHERE id = ?').get(id);
    if (!row) return null;
    const secretsMap = secretKindsByHost(db, id);
    return rowToDto(row, secretsMap.get(id));
  }

  async function upsertSecret(db, hostId, kind, plaintext, now) {
    if (plaintext === undefined) return { changed: false, secretId: undefined };
    const existing = db.prepare('SELECT id FROM remote_host_secrets WHERE host_id = ? AND kind = ?').get(hostId, kind);
    if (plaintext === '' || plaintext === null) {
      if (existing) {
        db.prepare('DELETE FROM remote_host_secrets WHERE id = ?').run(existing.id);
        return { changed: true, secretId: null };
      }
      return { changed: false, secretId: null };
    }
    const encrypted = await encryptAsync(String(plaintext));
    const secretId = existing ? existing.id : randomUUID();
    if (existing) {
      db.prepare('UPDATE remote_host_secrets SET value = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(encrypted), now, secretId);
    } else {
      db.prepare('INSERT INTO remote_host_secrets(id, host_id, kind, value, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(secretId, hostId, kind, JSON.stringify(encrypted), now);
    }
    return { changed: true, secretId };
  }

  async function saveHost(input = {}) {
    const studio = resolveDb();
    const db = studio.db;
    const now = Date.now();

    const name = normalizeSingleLine(input.name, '主机名称', { required: true, max: 100 });
    const groupName = normalizeSingleLine(input.groupName, '分组名称', { required: false, max: 64 });
    const host = normalizeSingleLine(input.host, '主机地址', { required: true, max: 253 });
    if (/\s/.test(host)) throw new Error('主机地址不能包含空格');
    const port = normalizePort(input.port);
    const username = normalizeSingleLine(input.username, '用户名', { required: true, max: 128 });
    if (/\s/.test(username)) throw new Error('用户名不能包含空格');
    const riskTier = input.riskTier || 'dev';
    if (!VALID_RISK_TIERS.has(riskTier)) throw new Error(`不支持的风险等级：${riskTier}`);
    const authMethod = input.authMethod || 'agent';
    if (!VALID_AUTH_METHODS.has(authMethod)) throw new Error(`不支持的认证方式：${authMethod}`);
    const privateKeyPath = normalizeSingleLine(input.privateKeyPath, '私钥路径', { required: false, max: 512 });
    const agentSocketPath = normalizeSingleLine(input.agentSocketPath, 'SSH Agent Socket 路径', { required: false, max: 512 });
    const defaultWorkdir = normalizeSingleLine(input.defaultWorkdir, '默认工作目录', { required: false, max: 512 });
    const tags = normalizeTags(input.tags);
    const customProbeCommands = normalizeCustomProbeCommands(input.customProbeCommands);

    const existing = input.id
      ? db.prepare('SELECT * FROM remote_hosts WHERE id = ?').get(input.id)
      : null;

    const id = existing ? existing.id : randomUUID();

    // Validate jumpHostId (single-level jump topology, zero self-loops or chains)
    let jumpHostId = input.jumpHostId === undefined
      ? (existing?.jump_host_id || null)
      : (typeof input.jumpHostId === 'string' && input.jumpHostId.trim() ? input.jumpHostId.trim() : null);
    if (jumpHostId) {
      if (jumpHostId === id) {
        throw new Error('主机不能将自身设为跳板机');
      }
      const jumpRow = db.prepare('SELECT id, name, jump_host_id FROM remote_hosts WHERE id = ?').get(jumpHostId);
      if (!jumpRow) {
        throw new Error('所选跳板机不存在');
      }
      if (jumpRow.jump_host_id) {
        throw new Error(`「${jumpRow.name}」本身已通过跳板机连接，暂仅支持单层跳板机`);
      }
      if (existing) {
        const dependent = db.prepare('SELECT name FROM remote_hosts WHERE jump_host_id = ? LIMIT 1').get(id);
        if (dependent) {
          throw new Error(`当前主机正被「${dependent.name}」用作跳板机，不能再为其指定上级跳板机`);
        }
      }
    }

    // Encrypt any updated secrets BEFORE modifying SQLite so safeStorage failure fails closed.
    const encryptedOps = [];
    if (input.password !== undefined) {
      encryptedOps.push({ kind: 'password', plaintext: input.password });
    }
    if (input.privateKeyContent !== undefined) {
      encryptedOps.push({ kind: 'private_key', plaintext: input.privateKeyContent });
    }
    if (input.passphrase !== undefined) {
      encryptedOps.push({ kind: 'passphrase', plaintext: input.passphrase });
    }

    // Pre-encrypt non-empty secrets outside SQLite transaction
    const preparedSecrets = [];
    for (const op of encryptedOps) {
      if (op.plaintext === '' || op.plaintext === null) {
        preparedSecrets.push({ kind: op.kind, clear: true });
      } else {
        const envelope = await encryptAsync(String(op.plaintext));
        preparedSecrets.push({ kind: op.kind, clear: false, encoded: JSON.stringify(envelope) });
      }
    }

    const endpointChanged = Boolean(
      existing && (existing.host !== host || Number(existing.port) !== port),
    );
    const securityChanged = Boolean(
      existing && (
        endpointChanged
        || existing.username !== username
        || existing.auth_method !== authMethod
        || (existing.private_key_path || '') !== privateKeyPath
        || (existing.agent_socket_path || '') !== agentSocketPath
        || (existing.jump_host_id || null) !== jumpHostId
        || existing.risk_tier !== riskTier
        || preparedSecrets.length > 0
      ),
    );

    const nextRevision = existing
      ? Number(existing.host_revision || 1) + (securityChanged ? 1 : 0)
      : 1;
    const nextAlgo = endpointChanged ? '' : (existing?.host_key_algorithm || '');
    const nextFingerprint = endpointChanged ? '' : (existing?.host_key_fingerprint || '');

    studio.transaction(() => {
      if (existing) {
        db.prepare(`
          UPDATE remote_hosts SET
            name = ?, group_name = ?, tags_json = ?, risk_tier = ?,
            host_revision = ?, host = ?, port = ?, username = ?,
            auth_method = ?, private_key_path = ?, agent_socket_path = ?,
            jump_host_id = ?, default_workdir = ?, host_key_algorithm = ?,
            host_key_fingerprint = ?, custom_probe_commands_json = ?, updated_at = ?
          WHERE id = ?
        `).run(
          name, groupName, JSON.stringify(tags), riskTier,
          nextRevision, host, port, username,
          authMethod, privateKeyPath, agentSocketPath,
          jumpHostId, defaultWorkdir, nextAlgo,
          nextFingerprint, JSON.stringify(customProbeCommands), now, id,
        );
      } else {
        db.prepare(`
          INSERT INTO remote_hosts(
            id, name, group_name, tags_json, kind, risk_tier, host_revision,
            host, port, username, auth_method, private_key_path, agent_socket_path,
            jump_host_id, default_workdir, host_key_algorithm, host_key_fingerprint,
            custom_probe_commands_json, capabilities_json, last_status,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'ssh', ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, '{}', 'unknown', ?, ?)
        `).run(
          id, name, groupName, JSON.stringify(tags), riskTier,
          host, port, username, authMethod, privateKeyPath, agentSocketPath,
          jumpHostId, defaultWorkdir, JSON.stringify(customProbeCommands), now, now,
        );
      }

      let secretId = existing?.secret_id || null;
      let passphraseSecretId = existing?.passphrase_secret_id || null;

      for (const op of preparedSecrets) {
        const cur = db.prepare('SELECT id FROM remote_host_secrets WHERE host_id = ? AND kind = ?').get(id, op.kind);
        if (op.clear) {
          if (cur) db.prepare('DELETE FROM remote_host_secrets WHERE id = ?').run(cur.id);
          if (op.kind === 'passphrase') passphraseSecretId = null;
          else if (cur && cur.id === secretId) secretId = null;
        } else {
          const sid = cur ? cur.id : randomUUID();
          if (cur) {
            db.prepare('UPDATE remote_host_secrets SET value = ?, updated_at = ? WHERE id = ?')
              .run(op.encoded, now, sid);
          } else {
            db.prepare('INSERT INTO remote_host_secrets(id, host_id, kind, value, updated_at) VALUES (?, ?, ?, ?, ?)')
              .run(sid, id, op.kind, op.encoded, now);
          }
          if (op.kind === 'passphrase') passphraseSecretId = sid;
          else secretId = sid;
        }
      }

      db.prepare('UPDATE remote_hosts SET secret_id = ?, passphrase_secret_id = ? WHERE id = ?')
        .run(secretId, passphraseSecretId, id);
    });

    return getHost(id);
  }

  function trustFingerprint(id, { algorithm, fingerprint, reset = false } = {}) {
    const db = resolveDb().db;
    const existing = db.prepare('SELECT host_revision, last_status FROM remote_hosts WHERE id = ?').get(id);
    if (!existing) throw new Error('远程主机不存在');
    const now = Date.now();
    const nextRevision = Number(existing.host_revision || 1) + 1;
    const nextStatus = existing.last_status === 'fingerprint_mismatch' ? 'unknown' : existing.last_status;
    if (reset) {
      db.prepare(`
        UPDATE remote_hosts
        SET host_key_algorithm = '', host_key_fingerprint = '', host_revision = ?, last_status = ?, updated_at = ?
        WHERE id = ?
      `).run(nextRevision, nextStatus, now, id);
      return getHost(id);
    }
    const algo = normalizeSingleLine(algorithm, '主机密钥算法', { required: true, max: 128 });
    const fp = normalizeSingleLine(fingerprint, '主机密钥指纹', { required: true, max: 256 });
    db.prepare(`
      UPDATE remote_hosts
      SET host_key_algorithm = ?, host_key_fingerprint = ?, host_revision = ?, last_status = ?, updated_at = ?
      WHERE id = ?
    `).run(algo, fp, nextRevision, nextStatus, now, id);
    return getHost(id);
  }

  function recordProbeResult(id, { status, latencyMs = null, capabilities } = {}) {
    const db = resolveDb().db;
    const existing = db.prepare('SELECT id, capabilities_json FROM remote_hosts WHERE id = ?').get(id);
    if (!existing) return null;
    const safeStatus = VALID_STATUSES.has(status) ? status : 'unknown';
    const now = Date.now();
    const nextCapabilitiesJson = capabilities !== undefined
      ? JSON.stringify(capabilities)
      : existing.capabilities_json;
    db.prepare(`
      UPDATE remote_hosts
      SET last_status = ?, last_latency_ms = ?, last_checked_at = ?, capabilities_json = ?
      WHERE id = ?
    `).run(safeStatus, latencyMs, now, nextCapabilitiesJson, id);
    return getHost(id);
  }

  async function readHostSecrets(id) {
    const db = resolveDb().db;
    const rows = db.prepare('SELECT kind, value FROM remote_host_secrets WHERE host_id = ?').all(id);
    const result = {};
    for (const row of rows) {
      const envelope = parseJson(row.value, undefined);
      const decrypted = await decryptAsync(envelope);
      if (typeof decrypted === 'string') {
        if (row.kind === 'password') result.password = decrypted;
        else if (row.kind === 'private_key') result.privateKey = decrypted;
        else if (row.kind === 'passphrase') result.passphrase = decrypted;
      }
    }
    return result;
  }

  function deleteHost(id) {
    const studio = resolveDb();
    const db = studio.db;
    const dependents = db.prepare('SELECT name FROM remote_hosts WHERE jump_host_id = ?').all(id);
    if (dependents.length > 0) {
      const names = dependents.map((row) => row.name).slice(0, 3).join('、');
      throw new Error(`该主机正被「${names}」用作跳板机，请先解除跳板机绑定后再删除`);
    }
    studio.transaction(() => {
      db.prepare('DELETE FROM remote_workspaces WHERE host_id = ?').run(id);
      db.prepare('DELETE FROM remote_tunnels WHERE host_id = ?').run(id);
      db.prepare('DELETE FROM remote_host_secrets WHERE host_id = ?').run(id);
      db.prepare('DELETE FROM remote_hosts WHERE id = ?').run(id);
    });
    return { ok: true };
  }

  return {
    listHosts,
    getHost,
    saveHost,
    trustFingerprint,
    recordProbeResult,
    readHostSecrets,
    deleteHost,
  };
}

module.exports = {
  VALID_COMMAND_NAME_RE,
  VALID_RISK_TIERS,
  VALID_AUTH_METHODS,
  isValidProbeCommandName,
  normalizeCustomProbeCommands,
  createRemoteHostStore,
};
