import { Platform } from 'react-native';
import * as Device from 'expo-device';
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
  encodeManualPairingCode,
  formatFingerprint,
  FRAME_KIND,
  HandshakeState,
  NOISE_PROTOCOLS,
  padPlaintext,
  parsePairingQrUrl,
  PROTOCOL_VERSION,
  RELAY_CLOSE_CODES,
  RELAY_SUBPROTOCOL,
  unpadPlaintext,
  utf8ToBytes,
  zeroBytes,
  type CipherState,
} from '@pi-studio/remote-protocol';
import type { DeviceKeypair, NativeRemoteStorage } from './storage';
import type {
  ConnectionPhase,
  HostStatusSnapshot,
  PairedHostRecord,
  PairingProgress,
  RemoteConversationEvent,
  RemoteScope,
} from './types';

const EMPTY_AD = new Uint8Array(0);
const RPC_TIMEOUT_MS = 15_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const PAIRING_CONFIRM_WAIT_MS = 90_000;
const PING_INTERVAL_MS = 20_000;
const BACKOFF_INITIAL_MS = 600;
const BACKOFF_MAX_MS = 20_000;

export function toRelayWsUrl(relayOrigin: string): string {
  const url = new URL(relayOrigin);
  const proto = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${url.host}/v1/ws`;
}

export function generateUuidV4(): string {
  const bytes = new Uint8Array(16);
  const gCrypto = (globalThis as unknown as { crypto: { getRandomValues(arr: Uint8Array): Uint8Array } }).crypto;
  gCrypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function extractQrPairingPayload(raw: string): { relayOrigin: string; manualCode: string } | null {
  try {
    const parsed = parsePairingQrUrl(raw.trim());
    if (!parsed) return null;
    try {
      return {
        relayOrigin: parsed.relayOrigin,
        manualCode: encodeManualPairingCode(parsed.secretBytes),
      };
    } finally {
      zeroBytes(parsed.secretBytes);
    }
  } catch {
    return null;
  }
}

const GENERIC_DEVICE_NAMES = new Set([
  'iphone',
  'ipad',
  'ipod',
  'ipod touch',
  'android',
  'unknown',
  'simulator',
  'ios simulator',
]);

export function detectDefaultDeviceName(): string {
  const assigned = typeof Device.deviceName === 'string' ? Device.deviceName.trim() : '';
  if (assigned && !GENERIC_DEVICE_NAMES.has(assigned.toLowerCase())) {
    return assigned.slice(0, 32);
  }
  const model = typeof Device.modelName === 'string' ? Device.modelName.trim() : '';
  const brand = typeof Device.brand === 'string' ? Device.brand.trim() : '';
  if (model) {
    if (Platform.OS === 'android' && brand && !model.toLowerCase().includes(brand.toLowerCase())) {
      const prettyBrand = brand.charAt(0).toUpperCase() + brand.slice(1);
      return `${prettyBrand} ${model}`.slice(0, 32);
    }
    return model.slice(0, 32);
  }
  if (assigned) return assigned.slice(0, 32);
  return Platform.OS === 'ios' ? 'iPhone' : Platform.OS === 'android' ? 'Android' : 'Pi Mobile';
}

function defaultDeviceName(): string {
  return detectDefaultDeviceName();
}

function detectPlatform(): string {
  const isTablet =
    Device.deviceType === Device.DeviceType.TABLET ||
    /ipad/i.test(Device.modelName || '');
  if (Platform.OS === 'ios') return isTablet ? 'ipad' : 'ios';
  if (Platform.OS === 'android') return isTablet ? 'android-tablet' : 'android';
  return 'mobile';
}

function extractBinary(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

class NativeNoiseChannel {
  state: 'handshaking' | 'ready' | 'closed' = 'handshaking';
  remoteStaticPub: Uint8Array | null = null;
  private hs: HandshakeState | null;
  private sendCipher: CipherState | null = null;
  private recvCipher: CipherState | null = null;
  private reassembler = new ChunkReassembler();
  private nextMsgId = 1;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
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
    if (this.handshakeTimer) clearTimeout(this.handshakeTimer);
    this.handshakeTimer = setTimeout(() => {
      if (this.state === 'handshaking') {
        this.abort('handshake_timeout');
      }
    }, HANDSHAKE_TIMEOUT_MS);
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
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.sendCipher = sendCipher;
    this.recvCipher = recvCipher;
    this.hs = null;
    this.state = 'ready';
    this.pingTimer = setInterval(() => {
      if (this.state === 'ready') {
        this.sendFrame(encodeControlFrame(FRAME_KIND.PING, this.nextMsgId++));
      }
    }, PING_INTERVAL_MS);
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
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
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

function sendBinaryWs(ws: WebSocket, bytes: Uint8Array) {
  if (ws.readyState !== 1) return;
  const copy = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes
    : bytes.slice();
  ws.send(copy.buffer as ArrayBuffer);
}

export interface PairWithHostOptions {
  relayOrigin: string;
  manualCode: string;
  deviceName?: string;
  storage: NativeRemoteStorage;
  onProgress?: (progress: PairingProgress) => void;
  signal?: AbortSignal;
}

export async function pairWithHost(opts: PairWithHostOptions): Promise<PairedHostRecord> {
  const origin = new URL(opts.relayOrigin).origin;
  const secret = decodeManualPairingCode(opts.manualCode);
  const { proofKey, pskKey } = derivePairingKeys(secret);
  const deviceKeypair = await opts.storage.getOrCreateDeviceKeypair();
  const deviceName = (opts.deviceName || '').trim() || defaultDeviceName();

  return new Promise<PairedHostRecord>((resolve, reject) => {
    let settled = false;
    let ws: WebSocket | null = null;
    let noise: NativeNoiseChannel | null = null;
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

    opts.onProgress?.({
      phase: 'connecting',
      deviceFingerprint: deviceKeypair.fingerprint,
    });

    try {
      ws = new WebSocket(toRelayWsUrl(origin), [RELAY_SUBPROTOCOL]);
      (ws as WebSocket & { binaryType: string }).binaryType = 'arraybuffer';
    } catch (err) {
      fail(err instanceof Error ? err.message : '无法连接中继服务器');
      return;
    }

    ws.onopen = () => {
      ws?.send(
        JSON.stringify({
          v: 1,
          role: 'pair-device',
          token: base64UrlEncode(proofKey),
        })
      );
    };

    ws.onmessage = (event) => {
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
            fail(msg.code === 'pairing_busy' ? '已有另一台设备正在配对，请稍后重试' : '配对码无效或已过期');
          }
          return;
        }
        if (msg.t === 'peer_online') {
          noise?.destroy();
          noise = new NativeNoiseChannel({
            mode: 'XXpsk0',
            localStatic: deviceKeypair,
            psk: pskKey,
            sendRaw: (bytes) => {
              if (ws) sendBinaryWs(ws, bytes);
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
    };

    ws.onclose = () => {
      if (!settled) fail('与中继服务器的连接已断开');
    };

    ws.onerror = () => {
      if (!settled) fail('无法连接到中继服务器，请检查地址与网络');
    };
  });
}

export interface NativeRemoteHostClientOptions {
  host: PairedHostRecord;
  storage: NativeRemoteStorage;
  onPhaseChange?: (phase: ConnectionPhase, detail?: string) => void;
  onStatus?: (status: HostStatusSnapshot) => void;
  onEvent?: (event: RemoteConversationEvent) => void;
  onRevoked?: () => void;
}

export class NativeRemoteHostClient {
  private readonly host: PairedHostRecord;
  private readonly storage: NativeRemoteStorage;
  private readonly onPhaseChange: (phase: ConnectionPhase, detail?: string) => void;
  private readonly onStatus: (status: HostStatusSnapshot) => void;
  private readonly onEvent: (event: RemoteConversationEvent) => void;
  private readonly onRevoked: () => void;

  private ws: WebSocket | null = null;
  private noise: NativeNoiseChannel | null = null;
  private stopped = false;
  private authed = false;
  private phase: ConnectionPhase = 'idle';
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private deviceKeypair: DeviceKeypair | null = null;
  private pendingRpc = new Map<
    string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(opts: NativeRemoteHostClientOptions) {
    this.host = opts.host;
    this.storage = opts.storage;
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

  async rpc<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.noise || this.noise.state !== 'ready') {
      throw new Error('当前未连接到桌面端');
    }
    const id = generateUuidV4();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`请求超时（${method}）`));
      }, RPC_TIMEOUT_MS);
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
    const ws = new WebSocket(toRelayWsUrl(this.host.relayOrigin), [RELAY_SUBPROTOCOL]);
    (ws as WebSocket & { binaryType: string }).binaryType = 'arraybuffer';
    this.ws = ws;
    this.authed = false;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      ws.send(
        JSON.stringify({
          v: 1,
          role: 'device',
          route: this.host.routeId,
          token: this.host.devTokB64,
        })
      );
    };

    ws.onmessage = (event) => {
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
    };

    ws.onclose = (ev) => {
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
        this.setPhase('replaced', '当前连接已被新会话接管');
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
      }
    };

    ws.onerror = () => {
      // handled by onclose retry
    };
  }

  private startIkHandshake() {
    if (!this.deviceKeypair) return;
    this.noise?.destroy();
    this.setPhase('handshaking');
    const pinnedHostPub = base64UrlDecode(this.host.hostStaticPubB64);

    this.noise = new NativeNoiseChannel({
      mode: 'IK',
      localStatic: this.deviceKeypair,
      remoteStaticPublicKey: pinnedHostPub,
      sendRaw: (bytes) => {
        if (this.ws) sendBinaryWs(this.ws, bytes);
      },
      onReady: () => {
        void this.rpc<HostStatusSnapshot>('status.get')
          .then(async (status) => {
            this.host.hostName = status.hostName || this.host.hostName;
            this.host.scopes = status.scopes || this.host.scopes;
            this.host.lastConnectedAt = Date.now();
            await this.storage.saveHost(this.host).catch(() => {});
            this.setPhase('online');
            this.onStatus(status);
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
    this.setPhase('revoked', '该设备已被撤销，请重新配对');
    void this.storage.deleteHost(this.host.hostId).catch(() => {});
    this.onRevoked();
  }
}
