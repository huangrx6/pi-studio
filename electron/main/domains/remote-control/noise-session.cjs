/**
 * Noise session wrapper for both XXpsk0 (pairing) and IK (authenticated reconnect).
 *
 * Enforces Security Invariants:
 * - Invariant 4: ANY AEAD decrypt failure, nonce error, or invalid frame is fatal
 *   and immediately destroys the session and closes the transport.
 * - Invariant 6: On IK responder, Message 1 produces ZERO side effects; the session
 *   stays in `awaiting_confirm` until the first valid encrypted transport frame
 *   arrives using the `ee + se` split keys.
 */

const {
  buildPrologue,
  bytesToUtf8,
  ChunkReassembler,
  DEFAULT_REKEY_INTERVAL,
  encodeControlFrame,
  encodeDataChunks,
  FRAME_KIND,
  HandshakeState,
  NOISE_PROTOCOLS,
  padPlaintext,
  PROTOCOL_VERSION,
  unpadPlaintext,
  utf8ToBytes,
} = require('@pi-studio/remote-protocol');

const EMPTY_AD = new Uint8Array(0);
const HANDSHAKE_TIMEOUT_MS = 10_000;
const APP_PING_INTERVAL_MS = 20_000;
const APP_IDLE_TIMEOUT_MS = 60_000;

class NoiseTransportSession {
  /**
   * @param {object} opts
   * @param {'XXpsk0'|'IK'} opts.mode
   * @param {'relay'|'direct'} [opts.transportKind]
   * @param {boolean} opts.initiator
   * @param {{ privateKey: Uint8Array, publicKey: Uint8Array }} opts.localStatic
   * @param {Uint8Array} [opts.remoteStaticPublicKey] - required for IK initiator
   * @param {Uint8Array} [opts.psk] - required for XXpsk0
   * @param {(bytes: Uint8Array) => void} opts.sendRaw - writes binary WS frame
   * @param {(remoteStaticPub: Uint8Array) => boolean | Promise<boolean>} [opts.authorizeRemoteStatic] - IK responder lookup
   * @param {(info: { remoteStaticPub: Uint8Array, handshakeHash: Uint8Array }) => void} [opts.onReady]
   * @param {(message: object) => void} [opts.onMessage]
   * @param {(reason: string, fatal: boolean) => void} [opts.onFatal]
   */
  constructor({
    mode,
    transportKind = 'relay',
    initiator,
    localStatic,
    remoteStaticPublicKey = null,
    psk = null,
    sendRaw,
    authorizeRemoteStatic = null,
    onReady = () => {},
    onMessage = () => {},
    onFatal = () => {},
    handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS,
    pingIntervalMs = APP_PING_INTERVAL_MS,
    idleTimeoutMs = APP_IDLE_TIMEOUT_MS,
    rekeyInterval = DEFAULT_REKEY_INTERVAL,
  }) {
    this.mode = mode;
    this.initiator = Boolean(initiator);
    this.sendRaw = sendRaw;
    this.authorizeRemoteStatic = authorizeRemoteStatic;
    this.onReady = onReady;
    this.onMessage = onMessage;
    this.onFatal = onFatal;
    this._pingIntervalMs = pingIntervalMs;
    this._idleTimeoutMs = idleTimeoutMs;

    this.state = 'handshaking'; // handshaking | awaiting_confirm | ready | closed
    this.remoteStaticPublicKey = remoteStaticPublicKey ? remoteStaticPublicKey.slice() : null;
    this.handshakeHash = null;
    this._sendCipher = null;
    this._recvCipher = null;
    this._reassembler = new ChunkReassembler();
    this._nextMsgId = 1;
    this._lastInboundAt = Date.now();
    this._handshakeTimer = null;
    this._pingTimer = null;

    const protocolName = mode === 'XXpsk0' ? NOISE_PROTOCOLS.XXpsk0 : NOISE_PROTOCOLS.IK;
    this._hs = new HandshakeState({
      protocolName,
      initiator: this.initiator,
      prologue: buildPrologue(transportKind),
      s: localStatic,
      rs: remoteStaticPublicKey,
      psk,
      rekeyInterval,
    });

    if (handshakeTimeoutMs > 0) {
      this._handshakeTimer = setTimeout(() => {
        if (this.state === 'handshaking' || this.state === 'awaiting_confirm') {
          this._abort('handshake_timeout', true);
        }
      }, handshakeTimeoutMs);
      this._handshakeTimer.unref?.();
    }
  }

  start(initialCaps = []) {
    if (!this.initiator || this.state !== 'handshaking') return;
    try {
      const payload = this.mode === 'IK'
        ? utf8ToBytes(JSON.stringify({ v: PROTOCOL_VERSION, caps: initialCaps }))
        : utf8ToBytes(JSON.stringify({ v: PROTOCOL_VERSION }));
      const res = this._hs.writeMessage(payload);
      this.sendRaw(res.message);
    } catch (err) {
      this._abort(err.message || 'handshake_write_failed', true);
    }
  }

  async handleBinary(rawBytes) {
    if (this.state === 'closed') return;
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    this._lastInboundAt = Date.now();

    if (this.state === 'handshaking') {
      await this._handleHandshakeMessage(bytes);
      return;
    }

    // Transport phase (both `awaiting_confirm` and `ready`)
    let plaintext;
    try {
      const padded = this._recvCipher.decryptWithAd(EMPTY_AD, bytes);
      plaintext = unpadPlaintext(padded);
    } catch (err) {
      // Security Invariant 4: single decrypt/padding error is fatal.
      this._abort(err.message || 'decrypt_failed', true);
      return;
    }

    // Security Invariant 6: promote IK responder from `awaiting_confirm` to `ready`
    // ONLY AFTER successfully decrypting the first transport frame with `ee + se` keys!
    if (this.state === 'awaiting_confirm') {
      this._promoteReady();
    }

    let assembled;
    try {
      assembled = this._reassembler.push(plaintext);
    } catch (err) {
      this._abort(err.message || 'frame_invalid', true);
      return;
    }

    if (!assembled) return;
    if (assembled.kind === 'ping') {
      this._sendFrame(encodeControlFrame(FRAME_KIND.PONG, assembled.msgId));
      return;
    }
    if (assembled.kind === 'pong') return;

    let decoded;
    try {
      decoded = JSON.parse(bytesToUtf8(assembled.payload));
    } catch {
      this._abort('invalid_json', true);
      return;
    }
    this.onMessage(decoded);
  }

  async _handleHandshakeMessage(bytes) {
    let readRes;
    try {
      readRes = this._hs.readMessage(bytes);
    } catch (err) {
      this._abort(err.message || 'handshake_read_failed', true);
      return;
    }

    if (readRes.remoteStaticPublicKey) {
      this.remoteStaticPublicKey = readRes.remoteStaticPublicKey;
    }

    // IK responder checks remote static key against local device registry BEFORE sending msg 2.
    if (this.mode === 'IK' && !this.initiator && !readRes.done && this.authorizeRemoteStatic) {
      let allowed = false;
      try {
        allowed = Boolean(await this.authorizeRemoteStatic(this.remoteStaticPublicKey));
      } catch {
        allowed = false;
      }
      if (!allowed) {
        // Section 7.3: silent close, no error frame.
        this._abort('unauthorized_device', true);
        return;
      }
    }

    if (readRes.done) {
      this._installCiphers(readRes);
      if (this.mode === 'IK' && !this.initiator) {
        // IK responder finishes on writeMessage below, never readMessage; keep guard defensive.
        this.state = 'awaiting_confirm';
      } else {
        this._promoteReady();
      }
      return;
    }

    // Now write our reply message
    try {
      const replyPayload = utf8ToBytes(JSON.stringify({ v: PROTOCOL_VERSION }));
      const writeRes = this._hs.writeMessage(replyPayload);
      this.sendRaw(writeRes.message);
      if (writeRes.done) {
        this._installCiphers(writeRes);
        if (this.mode === 'IK' && !this.initiator) {
          // Security Invariant 6: wait for client's first encrypted transport frame!
          this.state = 'awaiting_confirm';
        } else {
          this._promoteReady();
        }
      }
    } catch (err) {
      this._abort(err.message || 'handshake_reply_failed', true);
    }
  }

  _installCiphers(splitRes) {
    this._sendCipher = splitRes.sendCipher;
    this._recvCipher = splitRes.recvCipher;
    this.handshakeHash = splitRes.handshakeHash;
    this._hs = null;
  }

  _promoteReady() {
    if (this.state === 'ready' || this.state === 'closed') return;
    this.state = 'ready';
    if (this._handshakeTimer) {
      clearTimeout(this._handshakeTimer);
      this._handshakeTimer = null;
    }
    this._startKeepalive();
    this.onReady({
      remoteStaticPub: this.remoteStaticPublicKey,
      handshakeHash: this.handshakeHash,
    });
  }

  _startKeepalive() {
    if (this._pingIntervalMs <= 0) return;
    this._pingTimer = setInterval(() => {
      if (this.state !== 'ready') return;
      if (Date.now() - this._lastInboundAt > this._idleTimeoutMs) {
        this._abort('idle_timeout', true);
        return;
      }
      const msgId = this._nextMsgId++;
      this._sendFrame(encodeControlFrame(FRAME_KIND.PING, msgId));
    }, this._pingIntervalMs);
    this._pingTimer.unref?.();
  }

  sendJson(obj) {
    if (this.state !== 'ready') {
      throw new Error(`Cannot send RPC in session state ${this.state}`);
    }
    const payload = utf8ToBytes(JSON.stringify(obj));
    const msgId = this._nextMsgId++;
    const chunks = encodeDataChunks(payload, msgId);
    for (const chunk of chunks) {
      this._sendFrame(chunk);
    }
  }

  _sendFrame(frameBytes) {
    if (!this._sendCipher || this.state === 'closed') return;
    try {
      const padded = padPlaintext(frameBytes);
      const encrypted = this._sendCipher.encryptWithAd(EMPTY_AD, padded);
      this.sendRaw(encrypted);
    } catch (err) {
      this._abort(err.message || 'encrypt_failed', true);
    }
  }

  _abort(reason, fatal) {
    if (this.state === 'closed') return;
    this.destroy();
    this.onFatal(reason, fatal);
  }

  destroy() {
    if (this.state === 'closed') return;
    this.state = 'closed';
    if (this._handshakeTimer) {
      clearTimeout(this._handshakeTimer);
      this._handshakeTimer = null;
    }
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
    if (this._hs) {
      this._hs.destroy();
      this._hs = null;
    }
    if (this._sendCipher) {
      this._sendCipher.destroy();
      this._sendCipher = null;
    }
    if (this._recvCipher) {
      this._recvCipher.destroy();
      this._recvCipher = null;
    }
    this._reassembler.clear();
  }
}

module.exports = { NoiseTransportSession };
