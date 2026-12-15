/**
 * SQLite + safeStorage repository for Remote Control (`electron/main/domains/remote-control`).
 *
 * Security invariants:
 * - Private keys and route bearer tokens live ONLY in `remote_control_secrets`
 *   encrypted via Electron `safeStorage` (`secure-value.cjs`).
 * - Public DTOs never expose raw secrets or token plaintext.
 * - Audit records retain 90 days and never store message plaintext or tokens.
 * - Submit idempotency retains 24 hours per (device_id, client_request_id).
 */

const os = require('node:os');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { encryptValueAsync, decryptValueAsync } = require('../secrets/index.cjs');
const {
  DEFAULT_DEVICE_SCOPES,
  REMOTE_SCOPES,
  sanitizePeerString,
} = require('@pi-studio/remote-protocol');

const VALID_SCOPES = new Set(REMOTE_SCOPES);
const VALID_DEVICE_STATUSES = new Set(['pending_first_connect', 'active', 'revoked']);
const VALID_ROUTE_STATES = new Set(['pending_pair', 'accepted_pending_activation', 'active', 'revoked']);
const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000;

function parseJson(raw, fallback) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function normalizeScopes(scopes, fallback = [...DEFAULT_DEVICE_SCOPES]) {
  if (!Array.isArray(scopes)) return [...fallback];
  const seen = new Set();
  const out = [];
  for (const item of scopes) {
    if (typeof item === 'string' && VALID_SCOPES.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out.length ? out : ['read'];
}

function normalizeOrigin(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return '';
  const url = new URL(trimmed);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('地址必须使用 https 或 http 协议');
  }
  return url.origin;
}

function normalizeAppOrigin(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return '';
  const url = new URL(trimmed);
  if (url.protocol === 'pistudio:') {
    return 'pistudio://pair';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('地址必须使用 https、http 或 pistudio://pair 协议');
  }
  return url.origin;
}

function createRemoteControlStore({
  database,
  encryptAsync = encryptValueAsync,
  decryptAsync = decryptValueAsync,
  now = () => Date.now(),
} = {}) {
  const resolveDb = () => {
    const db = database || getStudioDatabase();
    return db?.db ? db.db : db;
  };

  function getSettings() {
    const db = resolveDb();
    const row = db.prepare(`
      SELECT enabled, relay_origin, app_origin, direct_endpoint, host_name,
             auto_keep_awake, default_scopes_json, updated_at
      FROM weave_remote_control_settings WHERE id = 1
    `).get();
    if (!row) {
      return {
        enabled: false,
        relayOrigin: '',
        appOrigin: '',
        directEndpoint: '',
        hostName: sanitizePeerString(os.hostname()) || 'Weave',
        autoKeepAwake: true,
        defaultScopes: [...DEFAULT_DEVICE_SCOPES],
        updatedAt: 0,
      };
    }
    return {
      enabled: Boolean(row.enabled),
      relayOrigin: row.relay_origin || '',
      appOrigin: row.app_origin || '',
      directEndpoint: row.direct_endpoint || '',
      hostName: sanitizePeerString(row.host_name) || sanitizePeerString(os.hostname()) || 'Weave',
      autoKeepAwake: Boolean(row.auto_keep_awake),
      defaultScopes: normalizeScopes(parseJson(row.default_scopes_json, DEFAULT_DEVICE_SCOPES)),
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function updateSettings(patch = {}) {
    const db = resolveDb();
    const current = getSettings();
    const next = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
      relayOrigin: patch.relayOrigin !== undefined ? normalizeOrigin(patch.relayOrigin) : current.relayOrigin,
      appOrigin: patch.appOrigin !== undefined ? normalizeAppOrigin(patch.appOrigin) : current.appOrigin,
      directEndpoint: patch.directEndpoint !== undefined ? normalizeOrigin(patch.directEndpoint) : current.directEndpoint,
      hostName: patch.hostName !== undefined
        ? (sanitizePeerString(patch.hostName) || current.hostName)
        : current.hostName,
      autoKeepAwake: typeof patch.autoKeepAwake === 'boolean' ? patch.autoKeepAwake : current.autoKeepAwake,
      defaultScopes: patch.defaultScopes !== undefined ? normalizeScopes(patch.defaultScopes) : current.defaultScopes,
      updatedAt: now(),
    };
    db.prepare(`
      INSERT INTO weave_remote_control_settings (
        id, enabled, relay_origin, app_origin, direct_endpoint, host_name,
        auto_keep_awake, default_scopes_json, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        enabled = excluded.enabled,
        relay_origin = excluded.relay_origin,
        app_origin = excluded.app_origin,
        direct_endpoint = excluded.direct_endpoint,
        host_name = excluded.host_name,
        auto_keep_awake = excluded.auto_keep_awake,
        default_scopes_json = excluded.default_scopes_json,
        updated_at = excluded.updated_at
    `).run(
      next.enabled ? 1 : 0,
      next.relayOrigin,
      next.appOrigin,
      next.directEndpoint,
      next.hostName,
      next.autoKeepAwake ? 1 : 0,
      JSON.stringify(next.defaultScopes),
      next.updatedAt,
    );
    return next;
  }

  async function writeSecret(key, value) {
    const db = resolveDb();
    const envelope = await encryptAsync(value);
    db.prepare(`
      INSERT INTO weave_remote_control_secrets(key, value_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(String(key), JSON.stringify(envelope), now());
  }

  async function readSecret(key) {
    const db = resolveDb();
    const row = db.prepare(`SELECT value_json FROM weave_remote_control_secrets WHERE key = ?`).get(String(key));
    if (!row) return undefined;
    const envelope = parseJson(row.value_json, undefined);
    if (!envelope) return undefined;
    return decryptAsync(envelope);
  }

  function deleteSecret(key) {
    const db = resolveDb();
    db.prepare(`DELETE FROM weave_remote_control_secrets WHERE key = ?`).run(String(key));
  }

  function deleteSecretsByPrefix(prefix) {
    const db = resolveDb();
    db.prepare(`DELETE FROM weave_remote_control_secrets WHERE key LIKE ?`).run(`${prefix}%`);
  }

  function deviceRowToDto(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: sanitizePeerString(row.name) || 'Remote Device',
      platform: sanitizePeerString(row.platform) || 'web',
      devStaticPub: row.dev_static_pub,
      routeId: row.route_id,
      scopes: normalizeScopes(parseJson(row.scopes_json, DEFAULT_DEVICE_SCOPES)),
      allowWorkspaceEditApprove: Boolean(row.allow_workspace_edit_approve),
      status: VALID_DEVICE_STATUSES.has(row.status) ? row.status : 'revoked',
      createdAt: Number(row.created_at) || 0,
      lastSeenAt: row.last_seen_at === null || row.last_seen_at === undefined ? null : Number(row.last_seen_at),
      lastTransport: row.last_transport || '',
    };
  }

  function createDeviceAndRoute({
    deviceId,
    name,
    platform,
    devStaticPub,
    routeId,
    scopes,
    devTokHash,
    hostTokHash,
    hostTokRef,
    deviceStatus = 'pending_first_connect',
    routeState = 'accepted_pending_activation',
  }) {
    const db = resolveDb();
    const ts = now();
    const cleanName = sanitizePeerString(name) || 'Remote Device';
    const cleanPlatform = sanitizePeerString(platform) || 'web';
    const cleanScopes = normalizeScopes(scopes);

    const replacedRoutes = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      // Allow a previously revoked or orphaned device (same static pubkey / deviceId)
      // to re-pair onto a brand-new route while keeping any old route permanently revoked.
      const existingRows = db.prepare(`
        SELECT id, route_id FROM weave_remote_devices
        WHERE id = ? OR dev_static_pub = ?
      `).all(deviceId, devStaticPub);

      for (const prev of existingRows) {
        if (prev.route_id && prev.route_id !== routeId) {
          replacedRoutes.push(prev.route_id);
          db.prepare(`
            UPDATE weave_remote_routes SET state = 'revoked', updated_at = ?
            WHERE route_id = ?
          `).run(ts, prev.route_id);
        }
        db.prepare(`DELETE FROM weave_remote_devices WHERE id = ?`).run(prev.id);
      }

      db.prepare(`
        INSERT INTO weave_remote_devices (
          id, name, platform, dev_static_pub, route_id, scopes_json,
          allow_workspace_edit_approve, status, created_at, last_seen_at, last_transport
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, '')
      `).run(deviceId, cleanName, cleanPlatform, devStaticPub, routeId, JSON.stringify(cleanScopes), deviceStatus, ts);

      db.prepare(`
        INSERT INTO weave_remote_routes (
          route_id, device_id, dev_tok_hash, host_tok_hash, state, host_tok_ref, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(route_id) DO UPDATE SET
          device_id = excluded.device_id,
          dev_tok_hash = excluded.dev_tok_hash,
          host_tok_hash = excluded.host_tok_hash,
          state = excluded.state,
          host_tok_ref = excluded.host_tok_ref,
          updated_at = excluded.updated_at
      `).run(routeId, deviceId, devTokHash, hostTokHash, routeState, hostTokRef, ts, ts);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    for (const oldRouteId of replacedRoutes) {
      deleteSecret(`remote_control.host_tok:${oldRouteId}`);
    }
    return getDevice(deviceId);
  }

  function listDevices({ includeRevoked = false } = {}) {
    const db = resolveDb();
    const rows = includeRevoked
      ? db.prepare(`SELECT * FROM weave_remote_devices ORDER BY created_at DESC`).all()
      : db.prepare(`SELECT * FROM weave_remote_devices WHERE status != 'revoked' ORDER BY created_at DESC`).all();
    return rows.map(deviceRowToDto);
  }

  function getDevice(deviceId) {
    const db = resolveDb();
    return deviceRowToDto(db.prepare(`SELECT * FROM weave_remote_devices WHERE id = ?`).get(String(deviceId)));
  }

  function getDeviceByStaticPub(devStaticPub) {
    const db = resolveDb();
    return deviceRowToDto(db.prepare(`SELECT * FROM weave_remote_devices WHERE dev_static_pub = ?`).get(String(devStaticPub)));
  }

  function markDeviceConnected(deviceId, transport = 'relay') {
    const db = resolveDb();
    const ts = now();
    db.prepare(`
      UPDATE weave_remote_devices
      SET status = CASE WHEN status = 'pending_first_connect' THEN 'active' ELSE status END,
          last_seen_at = ?,
          last_transport = ?
      WHERE id = ? AND status != 'revoked'
    `).run(ts, String(transport || 'relay'), String(deviceId));
    return getDevice(deviceId);
  }

  function updateDevice(deviceId, patch = {}) {
    const db = resolveDb();
    const current = getDevice(deviceId);
    if (!current || current.status === 'revoked') return null;
    const nextName = patch.name !== undefined ? (sanitizePeerString(patch.name) || current.name) : current.name;
    const nextScopes = patch.scopes !== undefined ? normalizeScopes(patch.scopes) : current.scopes;
    const nextWorkspaceApprove = typeof patch.allowWorkspaceEditApprove === 'boolean'
      ? patch.allowWorkspaceEditApprove
      : current.allowWorkspaceEditApprove;
    db.prepare(`
      UPDATE weave_remote_devices
      SET name = ?, scopes_json = ?, allow_workspace_edit_approve = ?
      WHERE id = ?
    `).run(nextName, JSON.stringify(nextScopes), nextWorkspaceApprove ? 1 : 0, current.id);
    return getDevice(current.id);
  }

  function revokeDevice(deviceId) {
    const db = resolveDb();
    const device = getDevice(deviceId);
    if (!device) return null;
    const ts = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`UPDATE weave_remote_devices SET status = 'revoked' WHERE id = ?`).run(device.id);
      db.prepare(`UPDATE weave_remote_routes SET state = 'revoked', updated_at = ? WHERE route_id = ?`).run(ts, device.routeId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    deleteSecret(`remote_control.host_tok:${device.routeId}`);
    return getDevice(device.id);
  }

  function listSyncableRoutes() {
    const db = resolveDb();
    return db.prepare(`
      SELECT r.route_id, r.device_id, r.dev_tok_hash, r.host_tok_hash, r.state, r.host_tok_ref
      FROM weave_remote_routes r
      JOIN weave_remote_devices d ON d.id = r.device_id
      WHERE r.state IN ('accepted_pending_activation', 'active')
        AND d.status != 'revoked'
    `).all().map((row) => ({
      routeId: row.route_id,
      deviceId: row.device_id,
      devTokHash: row.dev_tok_hash,
      hostTokHash: row.host_tok_hash,
      state: row.state,
      hostTokRef: row.host_tok_ref,
    }));
  }

  function setRouteState(routeId, state) {
    if (!VALID_ROUTE_STATES.has(state)) throw new Error(`Invalid route state: ${state}`);
    const db = resolveDb();
    db.prepare(`UPDATE weave_remote_routes SET state = ?, updated_at = ? WHERE route_id = ?`).run(state, now(), String(routeId));
  }

  function clearAllDevicesAndRoutes() {
    const db = resolveDb();
    const routes = db.prepare(`SELECT route_id FROM weave_remote_routes WHERE state != 'revoked'`).all().map((r) => r.route_id);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`DELETE FROM weave_remote_devices`).run();
      db.prepare(`DELETE FROM weave_remote_routes`).run();
      db.prepare(`DELETE FROM weave_remote_submit_idempotency`).run();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    deleteSecretsByPrefix('remote_control.host_tok:');
    return routes;
  }

  function getIdempotentSubmit(deviceId, clientRequestId) {
    const db = resolveDb();
    const cutoff = now() - IDEMPOTENCY_RETENTION_MS;
    const row = db.prepare(`
      SELECT result_json FROM weave_remote_submit_idempotency
      WHERE device_id = ? AND client_request_id = ? AND created_at >= ?
    `).get(String(deviceId), String(clientRequestId), cutoff);
    if (!row) return null;
    return parseJson(row.result_json, null);
  }

  function saveIdempotentSubmit(deviceId, clientRequestId, conversationId, result) {
    const db = resolveDb();
    const ts = now();
    db.prepare(`DELETE FROM weave_remote_submit_idempotency WHERE created_at < ?`).run(ts - IDEMPOTENCY_RETENTION_MS);
    db.prepare(`
      INSERT INTO weave_remote_submit_idempotency(device_id, client_request_id, conversation_id, result_json, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(device_id, client_request_id) DO NOTHING
    `).run(String(deviceId), String(clientRequestId), String(conversationId), JSON.stringify(result), ts);
  }

  function appendAudit(event, deviceId = '', detail = {}) {
    const db = resolveDb();
    const ts = now();
    // Strip any potentially sensitive keys defensively (Security Invariant 3).
    const safeDetail = {};
    if (detail && typeof detail === 'object') {
      for (const [k, v] of Object.entries(detail)) {
        if (/token|secret|key|priv|password|text|prompt|content|body/i.test(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          safeDetail[k] = typeof v === 'string' ? sanitizePeerString(v, 96) : v;
        }
      }
    }
    db.prepare(`
      INSERT INTO weave_remote_audit(ts, event, device_id, detail_json) VALUES (?, ?, ?, ?)
    `).run(ts, String(event), String(deviceId || ''), JSON.stringify(safeDetail));
    db.prepare(`DELETE FROM weave_remote_audit WHERE ts < ?`).run(ts - AUDIT_RETENTION_MS);
  }

  function listAudit({ limit = 100 } = {}) {
    const db = resolveDb();
    const bounded = Math.max(1, Math.min(500, Number(limit) || 100));
    return db.prepare(`
      SELECT id, ts, event, device_id, detail_json FROM weave_remote_audit ORDER BY ts DESC, id DESC LIMIT ?
    `).all(bounded).map((row) => ({
      id: Number(row.id),
      ts: Number(row.ts),
      event: row.event,
      deviceId: row.device_id || '',
      detail: parseJson(row.detail_json, {}),
    }));
  }

  return {
    getSettings,
    updateSettings,
    writeSecret,
    readSecret,
    deleteSecret,
    createDeviceAndRoute,
    listDevices,
    getDevice,
    getDeviceByStaticPub,
    markDeviceConnected,
    updateDevice,
    revokeDevice,
    listSyncableRoutes,
    setRouteState,
    clearAllDevicesAndRoutes,
    getIdempotentSubmit,
    saveIdempotentSubmit,
    appendAudit,
    listAudit,
  };
}

module.exports = {
  createRemoteControlStore,
  normalizeScopes,
};
