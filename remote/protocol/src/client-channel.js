import { PROTOCOL_VERSION } from './constants.js';
import { bytesToUtf8, utf8ToBytes } from './bytes.js';
import { buildPrologue, DEFAULT_REKEY_INTERVAL, HandshakeState, NOISE_PROTOCOLS } from './noise.js';
import {
  ChunkReassembler,
  encodeControlFrame,
  encodeDataChunks,
  FRAME_KIND,
  padPlaintext,
  unpadPlaintext,
} from './framing.js';

const EMPTY_AD = new Uint8Array(0);
const PING_INTERVAL_MS = 20_000;

export function extractBinary(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

// The transport owns WebSocket lifecycle, reconnect policy and device storage.
export class ClientNoiseChannel {
  constructor(opts) {
    this.state = 'handshaking';
    this.sendCipher = null;
    this.recvCipher = null;
    this.reassembler = new ChunkReassembler();
    this.nextMsgId = 1;
    this.handshakeTimeoutMs = opts.handshakeTimeoutMs;
    this.handshakeTimer = null;
    this.pingTimer = null;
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

  start(caps) {
    if (!this.hs || this.state !== 'handshaking') return;
    if (this.handshakeTimer !== null) clearTimeout(this.handshakeTimer);
    if (this.handshakeTimeoutMs > 0) {
      this.handshakeTimer = setTimeout(() => {
        if (this.state === 'handshaking') this.abort('handshake_timeout');
      }, this.handshakeTimeoutMs);
    }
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

  handleBinary(bytes) {
    if (this.state === 'closed') return;
    if (this.state === 'handshaking') {
      if (!this.hs) return;
      try {
        const readRes = this.hs.readMessage(bytes);
        if (readRes.remoteStaticPublicKey) {
          this.remoteStaticPub = readRes.remoteStaticPublicKey;
        }
        if (readRes.done) {
          this.installCiphers(readRes.sendCipher, readRes.recvCipher);
          return;
        }
        const writeRes = this.hs.writeMessage(utf8ToBytes(JSON.stringify({ v: PROTOCOL_VERSION })));
        this.sendRaw(writeRes.message);
        if (writeRes.done) {
          this.installCiphers(writeRes.sendCipher, writeRes.recvCipher);
        }
      } catch (err) {
        this.abort(err instanceof Error ? err.message : 'handshake_failed');
      }
      return;
    }

    let plaintext;
    try {
      const padded = this.recvCipher.decryptWithAd(EMPTY_AD, bytes);
      plaintext = unpadPlaintext(padded);
    } catch (err) {
      this.abort(err instanceof Error ? err.message : 'decrypt_failed');
      return;
    }

    let assembled;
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
    if (assembled.kind !== 'message') return;

    try {
      const decoded = JSON.parse(bytesToUtf8(assembled.payload));
      this.onMessage(decoded);
    } catch {
      this.abort('invalid_json');
    }
  }

  installCiphers(sendCipher, recvCipher) {
    if (this.handshakeTimer !== null) {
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
    this.pingTimer.unref?.();
    this.onReady(this.remoteStaticPub);
  }

  sendJson(obj) {
    if (this.state !== 'ready') throw new Error(`Session not ready (${this.state})`);
    const payload = utf8ToBytes(JSON.stringify(obj));
    const chunks = encodeDataChunks(payload, this.nextMsgId++);
    for (const chunk of chunks) {
      this.sendFrame(chunk);
    }
  }

  sendFrame(frameBytes) {
    if (!this.sendCipher || this.state === 'closed') return;
    try {
      const encrypted = this.sendCipher.encryptWithAd(EMPTY_AD, padPlaintext(frameBytes));
      this.sendRaw(encrypted);
    } catch (err) {
      this.abort(err instanceof Error ? err.message : 'encrypt_failed');
    }
  }

  abort(reason) {
    if (this.state === 'closed') return;
    this.destroy();
    this.onFatal(reason);
  }

  destroy() {
    if (this.state === 'closed') return;
    this.state = 'closed';
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    if (this.pingTimer !== null) {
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
