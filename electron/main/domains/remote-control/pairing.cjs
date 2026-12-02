/**
 * Desktop-side Pairing Manager (Noise_XXpsk0_25519_ChaChaPoly_SHA256).
 *
 * Security & durability guarantees (Section 5):
 * - Single active pending pairing at a time; 300s TTL, 60s manual confirm timeout.
 * - Mandatory human confirmation on desktop; zero auto-accept.
 * - Peer disconnecting during confirmation immediately cancels pairing.
 * - On accept: persists device as `pending_first_connect` and route as
 *   `accepted_pending_activation`, replies `pair.accepted`, then activates via
 *   PUT /v1/routes/{routeId} (replayed on restart/reconnect if PUT fails).
 * - Pairing secret S and derived proofKey/pskKey are zeroed on completion/cancel.
 */

const { randomUUID } = require('node:crypto');
const {
  base64UrlEncode,
  buildPairingQrUrl,
  derivePairingKeys,
  derivePublicId,
  encodeManualPairingCode,
  formatFingerprint,
  generatePairingSecret,
  generateRouteToken,
  isLocalOrPrivateHost,
  NATIVE_PAIRING_APP_ORIGIN,
  PAIRING_CONFIRM_TIMEOUT_MS,
  PAIRING_TTL_MS,
  sanitizePeerString,
  sha256Hex,
  zeroBytes,
} = require('@pi-studio/remote-protocol');
const { NoiseTransportSession } = require('./noise-session.cjs');
const { RelayRouteConnection } = require('./relay-client.cjs');

function createPairingManager({
  store,
  identityManager,
  getControlClient,
  onEvent = () => {},
  onRouteActivated = () => {},
  WebSocketImpl = globalThis.WebSocket,
  pairingTtlMs = PAIRING_TTL_MS,
  confirmTimeoutMs = PAIRING_CONFIRM_TIMEOUT_MS,
}) {
  let active = null;

  function cleanupActive(reason) {
    if (!active) return;
    const cur = active;
    active = null;
    if (cur.ttlTimer) clearTimeout(cur.ttlTimer);
    if (cur.confirmTimer) clearTimeout(cur.confirmTimer);
    if (cur.noise) cur.noise.destroy();
    if (cur.conn) cur.conn.stop();
    zeroBytes(cur.secret);
    zeroBytes(cur.proofKey);
    zeroBytes(cur.pskKey);
    zeroBytes(cur.devTok);
    if (reason) {
      onEvent({ type: 'pairing.ended', pairingId: cur.pairingId, reason });
    }
  }

  async function startPairing({ scopes } = {}) {
    if (active) {
      await cancelPairing(active.pairingId);
    }
    const settings = store.getSettings();
    if (!settings.relayOrigin) {
      throw new Error('请先配置中继服务器地址');
    }
    const identity = await identityManager.loadOrCreate();
    const control = await getControlClient();

    // Ensure host is registered before creating pairing.
    const reg = await control.registerHost();
    if (!reg.ok) {
      throw new Error(`注册主机失败（HTTP ${reg.status}）`);
    }

    const secret = generatePairingSecret();
    const { proofKey, pskKey, proofHashHex } = derivePairingKeys(secret);
    const routeId = `rt_${randomUUID().replace(/-/g, '')}`;
    const pairingId = `pr_${randomUUID().replace(/-/g, '')}`;
    const hostTok = generateRouteToken();
    const devTok = generateRouteToken();
    const hostTokHash = sha256Hex(hostTok);
    const devTokHash = sha256Hex(devTok);
    const expiresAt = Date.now() + pairingTtlMs;

    const manualCode = encodeManualPairingCode(secret);
    const relayUrl = new URL(settings.relayOrigin);
    const relayCanBeWebApp = relayUrl.protocol === 'https:' || isLocalOrPrivateHost(relayUrl.hostname);
    const trimmedAppOrigin = typeof settings.appOrigin === 'string' ? settings.appOrigin.trim() : '';
    const appOrigin = !trimmedAppOrigin || (trimmedAppOrigin === relayUrl.origin && !relayCanBeWebApp)
      ? (relayCanBeWebApp ? relayUrl.origin : NATIVE_PAIRING_APP_ORIGIN)
      : trimmedAppOrigin;
    const qrUrl = buildPairingQrUrl(appOrigin, settings.relayOrigin, secret);
    const grantedScopes = Array.isArray(scopes) && scopes.length ? scopes : settings.defaultScopes;

    const createRes = await control.createPairing({
      pairingId,
      hostId: identity.hostId,
      proofHash: proofHashHex,
      routeId,
      hostTokHash,
      devTokHash,
      expiresAt,
    });
    if (!createRes.ok) {
      zeroBytes(secret);
      zeroBytes(proofKey);
      zeroBytes(pskKey);
      zeroBytes(hostTok);
      zeroBytes(devTok);
      throw new Error(`创建配对失败（${createRes.data?.error || createRes.status}）`);
    }

    const state = {
      pairingId,
      routeId,
      secret,
      proofKey,
      pskKey,
      hostTok,
      devTok,
      hostTokHash,
      devTokHash,
      expiresAt,
      grantedScopes,
      relayOrigin: settings.relayOrigin,
      hostName: settings.hostName,
      identity,
      conn: null,
      noise: null,
      pendingRequest: null,
      deciding: false,
      ttlTimer: null,
      confirmTimer: null,
    };
    active = state;

    state.ttlTimer = setTimeout(() => {
      if (active === state && !state.deciding) {
        store.appendAudit('pairing.expired', '', { routeId: state.routeId.slice(0, 8) });
        void control.deleteRoute(state.routeId).catch(() => {});
        cleanupActive('expired');
      }
    }, pairingTtlMs);
    state.ttlTimer.unref?.();

    const conn = new RelayRouteConnection({
      relayOrigin: settings.relayOrigin,
      role: 'pair-host',
      tokenBytes: proofKey,
      WebSocketImpl,
      autoReconnect: false,
      onPeerOnline: () => {
        if (active !== state || state.deciding) return;
        state.noise = new NoiseTransportSession({
          mode: 'XXpsk0',
          transportKind: 'relay',
          initiator: false,
          localStatic: identity.hostStatic,
          psk: pskKey,
          sendRaw: (bytes) => conn.sendBinary(bytes),
          onMessage: (msg) => {
            if (active !== state || state.deciding) return;
            handlePairingRpc(state, msg);
          },
          onFatal: (reason) => {
            if (active !== state || state.deciding) return;
            store.appendAudit('pairing.failed', '', { reason });
            void control.deleteRoute(state.routeId).catch(() => {});
            cleanupActive(reason);
          },
        });
      },
      onPeerOffline: () => {
        if (active !== state || state.deciding) return;
        // Section 5.3: phone disconnecting during confirmation cancels pairing immediately.
        store.appendAudit('pairing.peer_disconnected', '', { hadRequest: Boolean(state.pendingRequest) });
        void control.deleteRoute(state.routeId).catch(() => {});
        cleanupActive('peer_disconnected');
      },
      onBinary: (bytes) => {
        if (active === state && state.noise) {
          void state.noise.handleBinary(bytes);
        }
      },
    });
    state.conn = conn;
    conn.start();

    store.appendAudit('pairing.started', '', { routeId: routeId.slice(0, 8) });
    return {
      pairingId,
      routeId,
      qrUrl,
      manualCode,
      hostFingerprint: identity.fingerprint,
      expiresAt,
    };
  }

  function handlePairingRpc(state, msg) {
    if (!msg || msg.t !== 'req' || msg.method !== 'pair.request' || state.pendingRequest) {
      return;
    }
    const remotePub = state.noise?.remoteStaticPublicKey;
    if (!remotePub) return;

    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const name = sanitizePeerString(params.name) || 'Remote Device';
    const platform = sanitizePeerString(params.platform) || 'web';
    const deviceId = derivePublicId(remotePub);
    const deviceFingerprint = formatFingerprint(remotePub);

    state.pendingRequest = {
      reqId: String(msg.id || ''),
      deviceId,
      devStaticPub: base64UrlEncode(remotePub),
      deviceFingerprint,
      name,
      platform,
    };

    state.confirmTimer = setTimeout(() => {
      if (active === state && state.pendingRequest) {
        void decidePairing(state.pairingId, 'deny', 'confirm_timeout');
      }
    }, confirmTimeoutMs);
    state.confirmTimer.unref?.();

    onEvent({
      type: 'pairing.confirmation_required',
      pairingId: state.pairingId,
      deviceIdShort: deviceId.slice(0, 8),
      deviceName: name,
      platform,
      hostFingerprint: state.identity.fingerprint,
      deviceFingerprint,
      expiresAt: Date.now() + confirmTimeoutMs,
    });
  }

  async function decidePairing(pairingId, decision, reason = 'user_denied') {
    if (!active || active.pairingId !== pairingId || !active.pendingRequest) {
      if (decision !== 'allow') {
        return { accepted: false };
      }
      throw new Error('没有待确认的配对请求');
    }
    if (active.deciding) {
      if (decision !== 'allow') {
        cleanupActive(reason);
        return { accepted: false };
      }
      throw new Error('正在处理该配对请求');
    }
    const state = active;
    state.deciding = true;
    const req = state.pendingRequest;
    if (state.ttlTimer) {
      clearTimeout(state.ttlTimer);
      state.ttlTimer = null;
    }
    if (state.confirmTimer) {
      clearTimeout(state.confirmTimer);
      state.confirmTimer = null;
    }
    let control;
    try {
      control = await getControlClient();
    } catch (err) {
      state.deciding = false;
      throw err;
    }

    if (decision !== 'allow') {
      try {
        state.noise?.sendJson({
          t: 'res',
          id: req.reqId,
          ok: false,
          error: { code: 'unauthorized', message: 'pair.rejected' },
        });
      } catch { /* peer may already be gone */ }
      store.appendAudit('pairing.rejected', req.deviceId, { reason });
      await control.deleteRoute(state.routeId).catch(() => {});
      cleanupActive(reason);
      return { accepted: false };
    }

    // 1. Persist hostTok into safeStorage & write device (`pending_first_connect`) + route (`accepted_pending_activation`)
    const hostTokRef = `remote_control.host_tok:${state.routeId}`;
    let device;
    try {
      await store.writeSecret(hostTokRef, base64UrlEncode(state.hostTok));
      device = store.createDeviceAndRoute({
        deviceId: req.deviceId,
        name: req.name,
        platform: req.platform,
        devStaticPub: req.devStaticPub,
        routeId: state.routeId,
        scopes: state.grantedScopes,
        devTokHash: state.devTokHash,
        hostTokHash: state.hostTokHash,
        hostTokRef,
        deviceStatus: 'pending_first_connect',
        routeState: 'accepted_pending_activation',
      });
    } catch (err) {
      state.deciding = false;
      throw err;
    }

    // 2. Reply pair.accepted over encrypted XXpsk0 channel
    try {
      state.noise?.sendJson({
        t: 'res',
        id: req.reqId,
        ok: true,
        result: {
          routeId: state.routeId,
          devTok: base64UrlEncode(state.devTok),
          relayOrigin: state.relayOrigin,
          hostId: state.identity.hostId,
          hostName: state.hostName,
          scopes: device.scopes,
        },
      });
    } catch {
      // Orphan device case (Section 5.3): device stays `pending_first_connect` for user to remove if needed.
    }

    // 3. Activate route on relay via PUT (if PUT fails, route stays `accepted_pending_activation` and replays on reconnect/startup)
    let activated = false;
    try {
      const putRes = await control.upsertRoute(state.routeId, {
        hostTokHash: state.hostTokHash,
        devTokHash: state.devTokHash,
      });
      if (putRes.ok) {
        store.setRouteState(state.routeId, 'active');
        activated = true;
      }
    } catch {
      // Replay will recover
    }

    store.appendAudit('pairing.accepted', device.id, {
      routeId: state.routeId.slice(0, 8),
      activated,
    });

    // Give the WS frame a brief tick to flush before closing pair channel.
    const routeId = state.routeId;
    const hostTokCopy = state.hostTok.slice();
    setTimeout(() => {
      if (active === state) cleanupActive('completed');
    }, 80).unref?.();
    // Detach immediately so state isn't mutated by subsequent events
    active = null;
    if (state.ttlTimer) clearTimeout(state.ttlTimer);
    setTimeout(() => {
      if (state.noise) state.noise.destroy();
      if (state.conn) state.conn.stop();
      zeroBytes(state.secret);
      zeroBytes(state.proofKey);
      zeroBytes(state.pskKey);
      zeroBytes(state.devTok);
      zeroBytes(state.hostTok);
    }, 100).unref?.();

    onRouteActivated({ device, routeId, hostTok: hostTokCopy, activated });
    return { accepted: true, device, activated };
  }

  async function cancelPairing(pairingId) {
    if (!active) return false;
    if (pairingId && active.pairingId !== pairingId) return false;
    const routeId = active.routeId;
    cleanupActive('cancelled');
    try {
      const control = await getControlClient();
      await control.deleteRoute(routeId);
    } catch { /* best effort */ }
    store.appendAudit('pairing.cancelled', '', { routeId: routeId.slice(0, 8) });
    return true;
  }

  function currentPairing() {
    if (!active) return null;
    return {
      pairingId: active.pairingId,
      routeId: active.routeId,
      expiresAt: active.expiresAt,
      hasPendingRequest: Boolean(active.pendingRequest),
    };
  }

  return {
    startPairing,
    decidePairing,
    cancelPairing,
    currentPairing,
    dispose: () => cleanupActive('disposed'),
  };
}

module.exports = { createPairingManager };
