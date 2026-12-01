import {
  base64UrlDecode,
  base64UrlEncode,
  buildPrologue,
  bytesToUtf8,
  ChunkReassembler,
  decodeManualPairingCode,
  DEFAULT_REKEY_INTERVAL,
  derivePairingKeys,
  encodeControlFrame,
  encodeDataChunks,
  formatFingerprint,
  FRAME_KIND,
  HandshakeState,
  NOISE_PROTOCOLS,
  padPlaintext,
  PROTOCOL_VERSION,
  RELAY_CLOSE_CODES,
  RELAY_SUBPROTOCOL,
  unpadPlaintext,
  utf8ToBytes,
  zeroBytes,
  type CipherState,
} from '@pi-studio/remote-protocol';
import type { RemoteStorage } from './storage.ts';
import type {
  ConnectionPhase,
  HostStatusSnapshot,
  PairedHostRecord,
  PairingProgress,
  RemoteConversationEvent,
  RemoteScope,
} from './types.ts';

const EMPTY_AD = new Uint8Array(0);
const RPC_TIMEOUT_MS = 15_000;
const PAIRING_CONFIRM_WAIT_MS = 90_000;
const PING_INTERVAL_MS = 20_000;
const BACKOFF_INITIAL_MS = 600;
const BACKOFF_MAX_MS = 20_000;

export function toRelayWsUrl(relayOrigin: string): string {
  const url = new URL(relayOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/v1/ws';
  url.search = '';
  url.hash = '';
  return url.toString();
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

function detectPlatform(): string {
  if (typeof navigator === 'undefined') return 'web';
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Mac OS X/i.test(ua)) return 'macos';
  if (/Windows/i.test(ua)) return 'windows';
  return 'web';
}

function defaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Pi Remote Web';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  return 'Remote Browser';
}

function extractBinary(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

class BrowserNoiseChannel {
  state: 'handshaking' | 'ready' | 'closed' = 'handshaking';
  remoteStaticPub: Uint8Array | null = null;
  private hs: HandshakeState | null;
  private sendCipher: CipherState | null = null;
  private recvCipher: CipherState | null = null;
  private reassembler = new ChunkReassembler();
  private nextMsgId = 1;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private readonly sendRaw: (bytes: Uint8Array) => void;
  private readonly onReady: (remotePub: Uint8Array) => void;
  private readonly onMessage: (msg: Record<string, unknown>) => void;
  private readonly onFatal: (reason: string) => void;

  constructor(opts: {
    mode: 'XXpsk0' | 'IK';
    localStatic: { privateKey: Uint8Array; publicKey: Uint8Array };
    remoteStaticPublicKey?: Uint8Array;
    psk?: Uint8Array;
    sendRaw: (bytes: Uint8Array) => void;
    onReady: (remotePub: Uint8Array) => void;
    onMessage: (msg: Record<string, unknown>) => void;
    onFatal: (reason: string) => void;
  }) {
    this.sendRaw = opts.sendRaw;
    this.onReady = opts.onReady;
    this.onMessage = opts.onMessage;
    this.onFatal = opts.onFatal;
    this.remoteStaticPub = opts.remoteStaticPublicKey ? opts.remoteStaticPublicKey.slice() : null;
    this.hs = new HandshakeState({
      protocolName: opts.mode === 'XXpsk0' ? NOISE_PROTOCOLS.XXpsk0 : NOISE_PROTOCOLS.IK,
      initiator: true,
      prologue: buildPrologue('relay'),
      s: opts.localStatic,
      rs: opts.remoteStaticPublicKey || null,
      psk: opts.psk || null,
      rekeyInterval: DEFAULT_REKEY_INTERVAL,
    });
  }

  start(caps?: string[]) {
    if (!this.hs || this.state !== 'handshaking') return;
    try {
      const payload = utf8ToBytes(
        JSON.stringify(caps ? { v: PROTOCOL_VERSION, caps } : { v: PROTOCOL_VERSION })
      );
      const res = this.hs.writeMessage(payload);
      this.sendRaw(res.message);
    } catch (err) {
      this.abort(err instanceof Error ? err.message : 'handshake_write_failed');
    }
  }

  handleBinary(bytes: Uint8Array) {
    if (this.state === 'closed') return;
    if (this.state === 'handshaking') {
      if (!this.hs) return;
      try {
        const readRes = this.hs.readMessage(bytes);
        if (readRes.remoteStaticPublicKey) {
          this.remoteStaticPub = readRes.remoteStaticPublicKey;
        }
        if (readRes.done) {
          this.installCiphers(readRes.sendCipher!, readRes.recvCipher!);
          return;
        }
        const writeRes = this.hs.writeMessage(utf8ToBytes(JSON.stringify({ v: PROTOCOL_VERSION })));
        this.sendRaw(writeRes.message);
        if (writeRes.done) {
          this.installCiphers(writeRes.sendCipher!, writeRes.recvCipher!);
        }
      } catch (err) {
        this.abort(err instanceof Error ? err.message : 'handshake_failed');
      }
      return;
    }

    let plaintext: Uint8Array;
    try {
      const padded = this.recvCipher!.decryptWithAd(EMPTY_AD, bytes);
      plaintext = unpadPlaintext(padded);
    } catch (err) {
      this.abort(err instanceof Error ? err.message : 'decrypt_failed');
      return;
    }

    let assembled: ReturnType<ChunkReassembler['push']>;
    try {
      assembled = this.reassembler.push(plaintext);
    } catch (err) {
      this.abort(err instanceof Error ? err.message : 'frame_invalid');
      return;
    }
    if (!assembled) return;
    if (assembled.kind === 'ping') {
      this.sendFrame(encodeControlFrame(FRAME_KIND.PONG, assembled.msgId));
      return;
    }
    if (assembled.kind === 'pong') return;
    if (assembled.kind !== 'message') return;

    try {
      const decoded = JSON.parse(bytesToUtf8(assembled.payload)) as Record<string, unknown>;
      this.onMessage(decoded);
    } catch {
      this.abort('invalid_json');
    }
  }

  private installCiphers(sendCipher: CipherState, recvCipher: CipherState) {
    this.sendCipher = sendCipher;
    this.recvCipher = recvCipher;
    this.hs = null;
    this.state = 'ready';
    this.pingTimer = setInterval(() => {
      if (this.state === 'ready') {
        this.sendFrame(encodeControlFrame(FRAME_KIND.PING, this.nextMsgId++));
      }
    }, PING_INTERVAL_MS);
    (this.pingTimer as unknown as { unref?: () => void }).unref?.();
    this.onReady(this.remoteStaticPub!);
  }

  sendJson(obj: Record<string, unknown>) {
    if (this.state !== 'ready') throw new Error(`Session not ready (${this.state})`);
    const payload = utf8ToBytes(JSON.stringify(obj));
    const chunks = encodeDataChunks(payload, this.nextMsgId++);
    for (const chunk of chunks) {
      this.sendFrame(chunk);
    }
  }

  private sendFrame(frameBytes: Uint8Array) {
    if (!this.sendCipher || this.state === 'closed') return;
    try {
      const encrypted = this.sendCipher.encryptWithAd(EMPTY_AD, padPlaintext(frameBytes));
      this.sendRaw(encrypted);
    } catch (err) {
      this.abort(err instanceof Error ? err.message : 'encrypt_failed');
    }
  }

  private abort(reason: string) {
    if (this.state === 'closed') return;
    this.destroy();
    this.onFatal(reason);
  }

  destroy() {
    if (this.state === 'closed') return;
    this.state = 'closed';
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.hs?.destroy();
    this.hs = null;
    this.sendCipher?.destroy();
    this.sendCipher = null;
    this.recvCipher?.destroy();
    this.recvCipher = null;
    this.reassembler.clear();
  }
}

export interface PairWithHostOptions {
  relayOrigin: string;
  manualCode: string;
  deviceName?: string;
  storage: RemoteStorage;
  WebSocketImpl?: typeof WebSocket;
  onProgress?: (progress: PairingProgress) => void;
  signal?: AbortSignal;
}

/**
 * Executes full Noise_XXpsk0 pairing with a desktop Pi Studio host over the blind relay.
 * Zeroes pairing secret S, proofKey, and pskKey in memory immediately upon finish/abort.
 */
export async function pairWithHost(opts: PairWithHostOptions): Promise<PairedHostRecord> {
  const WS = opts.WebSocketImpl || globalThis.WebSocket;
  const origin = new URL(opts.relayOrigin).origin;
  const secret = decodeManualPairingCode(opts.manualCode);
  const { proofKey, pskKey } = derivePairingKeys(secret);
  const deviceKeypair = await opts.storage.getOrCreateDeviceKeypair();
  const deviceName = (opts.deviceName || '').trim() || defaultDeviceName();

  return new Promise<PairedHostRecord>((resolve, reject) => {
    let settled = false;
    let ws: WebSocket | null = null;
    let noise: BrowserNoiseChannel | null = null;
    let authed = false;

    const cleanup = () => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      noise?.destroy();
      noise = null;
      if (ws) {
        const cur = ws;
        ws = null;
        try { cur.close(1000, 'done'); } catch { /* ignore */ }
      }
      zeroBytes(secret);
      zeroBytes(proofKey);
      zeroBytes(pskKey);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      opts.onProgress?.({ phase: 'failed', error: message });
      cleanup();
      reject(new Error(message));
    };

    const onAbort = () => fail('已取消配对');
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => fail('配对确认超时，请重新扫码或输入配对码'), PAIRING_CONFIRM_WAIT_MS);
    (timer as unknown as { unref?: () => void }).unref?.();

    opts.onProgress?.({
      phase: 'connecting',
      deviceFingerprint: deviceKeypair.fingerprint,
    });

    try {
      ws = new WS(toRelayWsUrl(origin), [RELAY_SUBPROTOCOL]);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      fail(err instanceof Error ? err.message : '无法连接中继服务器');
      return;
    }

    ws.addEventListener('open', () => {
      ws?.send(
        JSON.stringify({
          v: 1,
          role: 'pair-device',
          token: base64UrlEncode(proofKey),
        })
      );
    });

    ws.addEventListener('message', (event) => {
      if (typeof event.data === 'string') {
        let msg: { t?: string; code?: string };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!authed) {
          if (msg.t === 'ok') {
            authed = true;
            opts.onProgress?.({
              phase: 'handshaking',
              deviceFingerprint: deviceKeypair.fingerprint,
            });
          } else if (msg.t === 'err') {
            const label =
              msg.code === 'pairing_busy'
                ? '已有另一台设备正在配对，请稍后重试'
                : '配对码无效或已过期';
            fail(label);
          }
          return;
        }
        if (msg.t === 'peer_online') {
          noise?.destroy();
          noise = new BrowserNoiseChannel({
            mode: 'XXpsk0',
            localStatic: deviceKeypair,
            psk: pskKey,
            sendRaw: (bytes) => {
              if (ws && ws.readyState === 1) ws.send(bytes);
            },
            onReady: (remoteStaticPub) => {
              const hostFingerprint = formatFingerprint(remoteStaticPub);
              opts.onProgress?.({
                phase: 'awaiting_confirm',
                hostFingerprint,
                deviceFingerprint: deviceKeypair.fingerprint,
              });
              noise?.sendJson({
                t: 'req',
                id: 'pair_1',
                method: 'pair.request',
                params: {
                  name: deviceName,
                  platform: detectPlatform(),
                  protocol: PROTOCOL_VERSION,
                },
              });
            },
            onMessage: async (reply) => {
              if (reply.t !== 'res' || reply.id !== 'pair_1') return;
              if (!reply.ok) {
                fail('桌面端已拒绝本次配对请求');
                return;
              }
              const result = (reply.result || {}) as {
                routeId?: string;
                devTok?: string;
                relayOrigin?: string;
                hostId?: string;
                hostName?: string;
                scopes?: RemoteScope[];
              };
              const hostPub = noise?.remoteStaticPub;
              if (!hostPub || !result.routeId || !result.devTok || !result.hostId) {
                fail('配对响应缺少必要凭据');
                return;
              }
              const record: PairedHostRecord = {
                hostId: result.hostId,
                hostName: result.hostName || 'Pi Studio',
                hostStaticPubB64: base64UrlEncode(hostPub),
                hostFingerprint: formatFingerprint(hostPub),
                routeId: result.routeId,
                devTokB64: result.devTok,
                relayOrigin: result.relayOrigin || origin,
                scopes: Array.isArray(result.scopes) && result.scopes.length ? result.scopes : ['read', 'write'],
                pairedAt: Date.now(),
                lastConnectedAt: null,
              };
              try {
                await opts.storage.saveHost(record);
              } catch (err) {
                fail(err instanceof Error ? err.message : '保存配对凭据失败');
                return;
              }
              if (!settled) {
                settled = true;
                opts.onProgress?.({
                  phase: 'accepted',
                  hostFingerprint: record.hostFingerprint,
                  deviceFingerprint: deviceKeypair.fingerprint,
                });
                cleanup();
                resolve(record);
              }
            },
            onFatal: (reason) => fail(`加密握手失败（${reason}）`),
          });
          noise.start();
        } else if (msg.t === 'peer_offline' && !settled) {
          fail('桌面端已关闭或取消了配对窗口');
        }
        return;
      }

      if (!authed || !noise) return;
      const bin = extractBinary(event.data);
      if (bin) noise.handleBinary(bin);
    });

    ws.addEventListener('close', () => {
      if (!settled) fail('与中继服务器的连接已断开');
    });

    ws.addEventListener('error', () => {
      if (!settled) fail('无法连接到中继服务器，请检查地址与网络');
    });
  });
}

export interface RemoteHostClientOptions {
  host: PairedHostRecord;
  storage: RemoteStorage;
  WebSocketImpl?: typeof WebSocket;
  onPhaseChange?: (phase: ConnectionPhase, detail?: string) => void;
  onStatus?: (status: HostStatusSnapshot) => void;
  onEvent?: (event: RemoteConversationEvent) => void;
  onRevoked?: () => void;
}

/**
 * Authenticated Noise_IK client for a single paired Pi Studio host.
 * Handles auto-reconnect, `status.get` first-frame confirmation, `4001` replacement,
 * `4002`/revoked cleanup, and RPC multiplexing.
 */
export class RemoteHostClient {
  private readonly host: PairedHostRecord;
  private readonly storage: RemoteStorage;
  private readonly WS: typeof WebSocket;
  private readonly onPhaseChange: (phase: ConnectionPhase, detail?: string) => void;
  private readonly onStatus: (status: HostStatusSnapshot) => void;
  private readonly onEvent: (event: RemoteConversationEvent) => void;
  private readonly onRevoked: () => void;

  private ws: WebSocket | null = null;
  private noise: BrowserNoiseChannel | null = null;
  private stopped = false;
  private authed = false;
  private phase: ConnectionPhase = 'idle';
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private deviceKeypair: { privateKey: Uint8Array; publicKey: Uint8Array; fingerprint: string } | null = null;
  private pendingRpc = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readyWaiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  constructor(opts: RemoteHostClientOptions) {
    this.host = opts.host;
    this.storage = opts.storage;
    this.WS = opts.WebSocketImpl || globalThis.WebSocket;
    this.onPhaseChange = opts.onPhaseChange || (() => {});
    this.onStatus = opts.onStatus || (() => {});
    this.onEvent = opts.onEvent || (() => {});
    this.onRevoked = opts.onRevoked || (() => {});
  }

  getPhase(): ConnectionPhase {
    return this.phase;
  }

  private setPhase(next: ConnectionPhase, detail?: string) {
    this.phase = next;
    this.onPhaseChange(next, detail);
  }

  async start() {
    this.stopped = false;
    this.deviceKeypair = await this.storage.getOrCreateDeviceKeypair();
    this.connect();
  }

  reconnectNow() {
    if (this.stopped) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.attempt = 0;
    this.teardownSocket();
    this.connect();
  }

  waitOnline(timeoutMs = 10_000): Promise<void> {
    if (this.phase === 'online') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接桌面端超时')), timeoutMs);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.readyWaiters.push({
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
  }

  async rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.noise || this.noise.state !== 'ready') {
      throw new Error('当前未连接到桌面端');
    }
    const id = randomId();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`请求超时（${method}）`));
      }, RPC_TIMEOUT_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
      this.pendingRpc.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });
      try {
        this.noise!.sendJson({ t: 'req', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(err instanceof Error ? err : new Error('发送加密帧失败'));
      }
    });
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardownSocket();
    this.rejectPending(new Error('连接已关闭'));
    this.setPhase('idle');
  }

  private teardownSocket() {
    this.noise?.destroy();
    this.noise = null;
    this.authed = false;
    if (this.ws) {
      const cur = this.ws;
      this.ws = null;
      try { cur.close(1000, 'client_stop'); } catch { /* ignore */ }
    }
  }

  private rejectPending(err: Error) {
    for (const [, p] of this.pendingRpc) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pendingRpc.clear();
  }

  private connect() {
    if (this.stopped || !this.deviceKeypair) return;
    this.setPhase(this.attempt === 0 ? 'connecting' : 'reconnecting');
    const ws = new this.WS(toRelayWsUrl(this.host.relayOrigin), [RELAY_SUBPROTOCOL]);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.authed = false;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      ws.send(
        JSON.stringify({
          v: 1,
          role: 'device',
          route: this.host.routeId,
          token: this.host.devTokB64,
        })
      );
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) return;
      if (typeof event.data === 'string') {
        let msg: { t?: string; code?: string };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!this.authed) {
          if (msg.t === 'ok') {
            this.authed = true;
            this.attempt = 0;
            this.setPhase('waiting_host');
          } else if (msg.t === 'err') {
            if (msg.code === 'route_revoked') {
              this.handleRevoked();
            } else {
              this.setPhase('error', msg.code || 'auth_failed');
            }
            try { ws.close(1000, msg.code || 'err'); } catch { /* ignore */ }
          }
          return;
        }
        if (msg.t === 'peer_online') {
          this.startIkHandshake();
        } else if (msg.t === 'peer_offline') {
          this.noise?.destroy();
          this.noise = null;
          this.rejectPending(new Error('桌面端暂时离线'));
          this.setPhase('waiting_host');
        } else if (msg.t === 'revoked') {
          this.handleRevoked();
        }
        return;
      }

      if (!this.authed || !this.noise) return;
      const bin = extractBinary(event.data);
      if (bin) this.noise.handleBinary(bin);
    });

    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.authed = false;
      this.noise?.destroy();
      this.noise = null;
      this.rejectPending(new Error('连接已断开'));

      if (ev.code === RELAY_CLOSE_CODES.REVOKED) {
        this.handleRevoked();
        return;
      }
      if (ev.code === RELAY_CLOSE_CODES.REPLACED) {
        this.stopped = true;
        this.setPhase('replaced', '当前连接已被新标签页或新会话接管');
        return;
      }
      if (!this.stopped) {
        this.attempt += 1;
        this.setPhase('reconnecting');
        const base = Math.min(BACKOFF_MAX_MS, BACKOFF_INITIAL_MS * 2 ** Math.min(this.attempt - 1, 8));
        const jitter = Math.round(base * (0.8 + Math.random() * 0.4));
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, jitter);
        (this.reconnectTimer as unknown as { unref?: () => void }).unref?.();
      }
    });

    ws.addEventListener('error', () => {
      // Close event manages retry & state transition
    });
  }

  private startIkHandshake() {
    if (!this.deviceKeypair) return;
    this.noise?.destroy();
    this.setPhase('handshaking');
    const pinnedHostPub = base64UrlDecode(this.host.hostStaticPubB64);

    this.noise = new BrowserNoiseChannel({
      mode: 'IK',
      localStatic: this.deviceKeypair,
      remoteStaticPublicKey: pinnedHostPub,
      sendRaw: (bytes) => {
        if (this.ws && this.ws.readyState === 1) this.ws.send(bytes);
      },
      onReady: () => {
        // Send first encrypted transport frame (`status.get`) so desktop promotes
        // IK responder out of `awaiting_confirm` cleanly (Security Invariant 6).
        void this.rpc<HostStatusSnapshot>('status.get')
          .then(async (status) => {
            this.host.hostName = status.hostName || this.host.hostName;
            this.host.scopes = status.scopes || this.host.scopes;
            this.host.lastConnectedAt = Date.now();
            await this.storage.saveHost(this.host).catch(() => {});
            this.setPhase('online');
            this.onStatus(status);
            const waiters = this.readyWaiters.splice(0);
            for (const w of waiters) w.resolve();
          })
          .catch((err) => {
            this.setPhase('error', err instanceof Error ? err.message : 'status_failed');
          });
      },
      onMessage: (msg) => {
        if (msg.t === 'res' && typeof msg.id === 'string' && this.pendingRpc.has(msg.id)) {
          const entry = this.pendingRpc.get(msg.id)!;
          this.pendingRpc.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) {
            entry.resolve(msg.result);
          } else {
            const errObj = msg.error as { code?: string; message?: string } | undefined;
            const err = new Error(errObj?.message || errObj?.code || 'rpc_error') as Error & { code?: string };
            err.code = errObj?.code;
            entry.reject(err);
          }
        } else if (msg.t === 'evt') {
          this.onEvent(msg as unknown as RemoteConversationEvent);
        }
      },
      onFatal: (reason) => {
        this.rejectPending(new Error(`加密通道异常（${reason}）`));
        if (this.ws) {
          try { this.ws.close(1000, reason); } catch { /* ignore */ }
        }
      },
    });
    this.noise.start(['p1']);
  }

  private handleRevoked() {
    this.stopped = true;
    this.teardownSocket();
    this.rejectPending(new Error('该设备已被撤销授权'));
    const waiters = this.readyWaiters.splice(0);
    for (const w of waiters) w.reject(new Error('该设备已被撤销授权'));
    this.setPhase('revoked', '该设备已被撤销，请重新配对');
    void this.storage.deleteHost(this.host.hostId).catch(() => {});
    this.onRevoked();
  }
}
