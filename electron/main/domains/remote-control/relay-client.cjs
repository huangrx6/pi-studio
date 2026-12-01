/**
 * Relay HTTP Control API client (Ed25519 raw-body signatures) +
 * Outbound WSS client (`pi-relay.v1`) with exponential backoff, 4001 replacement
 * handling, peer_offline Noise reset, and failed-handshake storm breaker (30/min -> 60s pause).
 */

const {
  base64UrlEncode,
  RELAY_CLOSE_CODES,
  RELAY_SUBPROTOCOL,
  signControlRequest,
  utf8ToBytes,
} = require('@pi-studio/remote-protocol');
const { systemFetch } = require('../../core/http-fetch.cjs');

const BACKOFF_INITIAL_MS = 500;
const BACKOFF_MAX_MS = 30_000;
const HANDSHAKE_FAILURE_WINDOW_MS = 60_000;
const HANDSHAKE_FAILURE_LIMIT = 30;
const HANDSHAKE_PAUSE_MS = 60_000;
const CONTROL_FETCH_TIMEOUT_MS = 10_000;

function formatRelayFetchError(origin, err) {
  const cause = err && typeof err === 'object' ? err.cause : null;
  const code = String(cause?.code || err?.code || '');
  const rawMessage = String(cause?.message || err?.message || err || '网络请求失败');
  const combined = `${err?.name || ''} ${code} ${rawMessage}`;

  let reason;
  if (/TimeoutError|AbortError|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT/i.test(combined)) {
    reason = '连接超时，请检查中继地址、网络或代理设置';
  } else if (/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(combined)) {
    reason = '连接被拒绝，请确认中继服务已启动';
  } else if (/ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED/i.test(combined)) {
    reason = '域名解析失败，请检查中继地址或网络设置';
  } else if (/CERT_|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|ERR_CERT_|ERR_SSL_/i.test(combined)) {
    reason = `TLS 证书校验失败（${code || rawMessage}）`;
  } else {
    reason = code && code !== rawMessage ? `${rawMessage} (${code})` : rawMessage;
  }

  const wrapped = new Error(`无法连接中继服务器 ${origin}：${reason}`);
  if (err && typeof err === 'object') wrapped.cause = err;
  return wrapped;
}

function toWsUrl(relayOrigin) {
  const url = new URL(relayOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/v1/ws';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function createRelayControlClient({ relayOrigin, identity, fetchFn = systemFetch, timeoutMs = CONTROL_FETCH_TIMEOUT_MS }) {
  const origin = new URL(relayOrigin).origin;

  async function runFetch(url, init) {
    const signal = timeoutMs > 0 && typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
    try {
      return await fetchFn(url, signal ? { ...init, signal } : init);
    } catch (err) {
      throw formatRelayFetchError(origin, err);
    }
  }

  async function signedFetch(method, path, bodyObj) {
    const rawBody = bodyObj !== undefined && bodyObj !== null
      ? utf8ToBytes(JSON.stringify(bodyObj))
      : new Uint8Array(0);
    const headers = signControlRequest({
      method,
      path,
      bodyBytes: rawBody,
      hostSigPrivateKey: identity.hostSig.privateKey,
      hostSigPublicKey: identity.hostSig.publicKey,
    });
    const res = await runFetch(`${origin}${path}`, {
      method,
      headers: {
        ...headers,
        ...(rawBody.length > 0 ? { 'Content-Type': 'application/json' } : {}),
      },
      body: rawBody.length > 0 ? rawBody : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      // ignore non-json
    }
    return { status: res.status, ok: res.ok, data };
  }

  return {
    origin,
    async health() {
      const start = Date.now();
      const res = await runFetch(`${origin}/v1/health`, { method: 'GET' });
      const data = await res.json().catch(() => null);
      return { ok: res.ok, status: res.status, rttMs: Date.now() - start, data };
    },
    registerHost() {
      return signedFetch('POST', '/v1/hosts', { sigPub: identity.sigPubB64 });
    },
    createPairing(payload) {
      return signedFetch('POST', '/v1/pairings', payload);
    },
    upsertRoute(routeId, { hostTokHash, devTokHash }) {
      return signedFetch('PUT', `/v1/routes/${encodeURIComponent(routeId)}`, {
        hostTokHash,
        devTokHash,
      });
    },
    deleteRoute(routeId) {
      return signedFetch('DELETE', `/v1/routes/${encodeURIComponent(routeId)}`, null);
    },
  };
}

function jitteredBackoff(attempt) {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_INITIAL_MS * (2 ** Math.min(attempt, 10)));
  const factor = 0.8 + Math.random() * 0.4; // +/- 20%
  return Math.round(base * factor);
}

class RelayRouteConnection {
  constructor({
    relayOrigin,
    role,
    routeId = '',
    tokenBytes,
    WebSocketImpl = globalThis.WebSocket,
    onAuthenticated = () => {},
    onPeerOnline = () => {},
    onPeerOffline = () => {},
    onBinary = () => {},
    onRevoked = () => {},
    onStateChange = () => {},
    autoReconnect = true,
  }) {
    this.relayOrigin = relayOrigin;
    this.role = role;
    this.routeId = routeId;
    this.tokenB64 = base64UrlEncode(tokenBytes);
    this.WebSocketImpl = WebSocketImpl;
    this.onAuthenticated = onAuthenticated;
    this.onPeerOnline = onPeerOnline;
    this.onPeerOffline = onPeerOffline;
    this.onBinary = onBinary;
    this.onRevoked = onRevoked;
    this.onStateChange = onStateChange;
    this.autoReconnect = autoReconnect;

    this._ws = null;
    this._stopped = false;
    this._authed = false;
    this._attempt = 0;
    this._reconnectTimer = null;
    this._failureTimes = [];
    this._pausedUntil = 0;
  }

  start() {
    this._stopped = false;
    this._connect();
  }

  recordHandshakeFailure() {
    const now = Date.now();
    this._failureTimes = this._failureTimes.filter((ts) => now - ts <= HANDSHAKE_FAILURE_WINDOW_MS);
    this._failureTimes.push(now);
    if (this._failureTimes.length >= HANDSHAKE_FAILURE_LIMIT) {
      this._pausedUntil = now + HANDSHAKE_PAUSE_MS;
      this._failureTimes = [];
      this.onStateChange('paused_failure_storm');
      if (this._ws) {
        try { this._ws.close(1000, 'paused'); } catch { /* ignore */ }
      }
      return true;
    }
    return false;
  }

  sendBinary(bytes) {
    if (!this._ws || this._ws.readyState !== 1 || !this._authed) return false;
    this._ws.send(bytes);
    return true;
  }

  _connect() {
    if (this._stopped) return;
    const now = Date.now();
    if (this._pausedUntil > now) {
      this._scheduleReconnect(this._pausedUntil - now);
      return;
    }
    this.onStateChange('connecting');
    const ws = new this.WebSocketImpl(toWsUrl(this.relayOrigin), [RELAY_SUBPROTOCOL]);
    ws.binaryType = 'arraybuffer';
    this._ws = ws;
    this._authed = false;

    ws.addEventListener('open', () => {
      if (this._ws !== ws) return;
      const auth = {
        v: 1,
        role: this.role,
        ...(this.routeId ? { route: this.routeId } : {}),
        token: this.tokenB64,
      };
      ws.send(JSON.stringify(auth));
    });

    ws.addEventListener('message', (event) => {
      if (this._ws !== ws) return;
      if (typeof event.data === 'string') {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!this._authed) {
          if (msg.t === 'ok') {
            this._authed = true;
            this._attempt = 0;
            this.onStateChange('connected');
            this.onAuthenticated();
          } else if (msg.t === 'err') {
            if (msg.code === 'route_revoked') {
              this._stopped = true;
              this.onRevoked();
            }
            try { ws.close(1000, msg.code || 'err'); } catch { /* ignore */ }
          }
          return;
        }
        if (msg.t === 'peer_online') {
          this.onPeerOnline();
        } else if (msg.t === 'peer_offline') {
          this.onPeerOffline();
        } else if (msg.t === 'revoked') {
          this._stopped = true;
          this.onRevoked();
          try { ws.close(RELAY_CLOSE_CODES.REVOKED, 'revoked'); } catch { /* ignore */ }
        }
        return;
      }

      if (!this._authed) return;
      if (event.data instanceof ArrayBuffer) {
        this.onBinary(new Uint8Array(event.data));
      } else if (ArrayBuffer.isView(event.data)) {
        this.onBinary(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength));
      }
    });

    ws.addEventListener('close', (event) => {
      if (this._ws !== ws) return;
      this._ws = null;
      const wasAuthed = this._authed;
      this._authed = false;
      if (wasAuthed) this.onPeerOffline();
      if (event?.code === RELAY_CLOSE_CODES.REVOKED) {
        this._stopped = true;
        this.onRevoked();
        this.onStateChange('revoked');
        return;
      }
      this.onStateChange('disconnected');
      if (!this._stopped && this.autoReconnect) {
        this._attempt += 1;
        this._scheduleReconnect(jitteredBackoff(this._attempt));
      }
    });

    ws.addEventListener('error', () => {
      // Close event handles cleanup & reconnect.
    });
  }

  _scheduleReconnect(delayMs) {
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connect();
    }, delayMs);
    this._reconnectTimer.unref?.();
  }

  stop() {
    this._stopped = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._ws) {
      const ws = this._ws;
      this._ws = null;
      try { ws.close(1000, 'stopped'); } catch { /* ignore */ }
    }
    this.onStateChange('stopped');
  }
}

module.exports = {
  createRelayControlClient,
  formatRelayFetchError,
  RelayRouteConnection,
  toWsUrl,
  CONTROL_FETCH_TIMEOUT_MS,
};
