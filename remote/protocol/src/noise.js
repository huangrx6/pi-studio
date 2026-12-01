import { x25519 } from '@noble/curves/ed25519.js';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { concatBytes, equalBytes, randomBytes, utf8ToBytes, zeroBytes } from './bytes.js';

export const NOISE_MAX_MESSAGE_BYTES = 65_535;
export const NOISE_TAG_BYTES = 16;
export const NOISE_MAX_PLAINTEXT_BYTES = NOISE_MAX_MESSAGE_BYTES - NOISE_TAG_BYTES; // 65,519
export const DEFAULT_REKEY_INTERVAL = 1 << 20; // 1,048,576 frames per direction

const MAX_NONCE = (1n << 64n) - 1n;
const ZERO_32 = new Uint8Array(32);
const EMPTY = new Uint8Array(0);

export const NOISE_PROTOCOLS = Object.freeze({
  XXpsk0: 'Noise_XXpsk0_25519_ChaChaPoly_SHA256',
  IK: 'Noise_IK_25519_ChaChaPoly_SHA256',
});

const PATTERNS = {
  [NOISE_PROTOCOLS.XXpsk0]: {
    psk: true,
    preInitiator: [],
    preResponder: [],
    messages: [
      ['psk', 'e'],
      ['e', 'ee', 's', 'es'],
      ['s', 'se'],
    ],
  },
  [NOISE_PROTOCOLS.IK]: {
    psk: false,
    preInitiator: [],
    preResponder: ['s'],
    messages: [
      ['e', 'es', 's', 'ss'],
      ['e', 'ee', 'se'],
    ],
  },
};

export function generateX25519Keypair() {
  const privateKey = randomBytes(32);
  const publicKey = x25519.getPublicKey(privateKey);
  return { privateKey, publicKey };
}

export function buildPrologue(transportKind) {
  if (transportKind !== 'relay' && transportKind !== 'direct') {
    throw new Error(`Invalid transportKind for Noise prologue: ${transportKind}`);
  }
  return concatBytes(utf8ToBytes('pi-remote/1'), new Uint8Array([0]), utf8ToBytes(transportKind));
}

function dh(privateKey, publicKey) {
  const shared = x25519.getSharedSecret(privateKey, publicKey);
  if (equalBytes(shared, ZERO_32)) {
    throw new Error('Noise DH produced all-zero shared secret');
  }
  return shared;
}

function noiseHkdf(chainingKey, inputKeyMaterial, numOutputs) {
  const tempKey = hmac(sha256, chainingKey, inputKeyMaterial);
  const output1 = hmac(sha256, tempKey, new Uint8Array([0x01]));
  if (numOutputs === 1) return [output1];
  const output2 = hmac(sha256, tempKey, concatBytes(output1, new Uint8Array([0x02])));
  if (numOutputs === 2) return [output1, output2];
  if (numOutputs === 3) {
    const output3 = hmac(sha256, tempKey, concatBytes(output2, new Uint8Array([0x03])));
    return [output1, output2, output3];
  }
  throw new Error(`Unsupported HKDF output count: ${numOutputs}`);
}

function encodeNoiseNonce(n) {
  const nonce = new Uint8Array(12);
  let v = n;
  for (let i = 4; i < 12; i += 1) {
    nonce[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return nonce;
}

export class CipherState {
  constructor(key = null, { rekeyInterval = 0 } = {}) {
    this._k = key ? key.slice() : null;
    this._n = 0n;
    this._rekeyInterval = rekeyInterval > 0 ? BigInt(rekeyInterval) : 0n;
    this._rekeyCount = 0;
    this._destroyed = false;
  }

  get nonce() {
    return this._n;
  }

  get rekeyCount() {
    return this._rekeyCount;
  }

  hasKey() {
    return this._k !== null && !this._destroyed;
  }

  initializeKey(key) {
    if (this._k) zeroBytes(this._k);
    this._k = key ? key.slice() : null;
    this._n = 0n;
  }

  setNonce(n) {
    const next = typeof n === 'bigint' ? n : BigInt(n);
    if (next < 0n || next > MAX_NONCE) throw new Error('Noise nonce out of range');
    this._n = next;
  }

  rekey() {
    if (!this._k || this._destroyed) throw new Error('CipherState has no key for rekey');
    const cipher = chacha20poly1305(this._k, encodeNoiseNonce(MAX_NONCE), EMPTY);
    const nextKey = cipher.encrypt(ZERO_32).subarray(0, 32);
    zeroBytes(this._k);
    this._k = nextKey;
    this._rekeyCount += 1;
  }

  encryptWithAd(ad, plaintext) {
    if (this._destroyed) throw new Error('CipherState is destroyed');
    if (!this._k) return plaintext.slice();
    if (this._n >= MAX_NONCE) {
      this.destroy();
      throw new Error('Noise nonce exhausted');
    }
    const cipher = chacha20poly1305(this._k, encodeNoiseNonce(this._n), ad);
    const out = cipher.encrypt(plaintext);
    this._n += 1n;
    if (this._rekeyInterval > 0n && this._n % this._rekeyInterval === 0n) {
      this.rekey();
    }
    return out;
  }

  decryptWithAd(ad, ciphertext) {
    if (this._destroyed) throw new Error('CipherState is destroyed');
    if (!this._k) return ciphertext.slice();
    if (this._n >= MAX_NONCE) {
      this.destroy();
      throw new Error('Noise nonce exhausted');
    }
    if (ciphertext.length < NOISE_TAG_BYTES) {
      this.destroy();
      throw new Error('Ciphertext shorter than AEAD tag');
    }
    let out;
    try {
      const cipher = chacha20poly1305(this._k, encodeNoiseNonce(this._n), ad);
      out = cipher.decrypt(ciphertext);
    } catch {
      // Fatal per Noise spec & Security Invariant 4.
      this.destroy();
      throw new Error('Noise AEAD decryption failed');
    }
    this._n += 1n;
    if (this._rekeyInterval > 0n && this._n % this._rekeyInterval === 0n) {
      this.rekey();
    }
    return out;
  }

  destroy() {
    if (this._k) {
      zeroBytes(this._k);
      this._k = null;
    }
    this._destroyed = true;
  }
}

export class SymmetricState {
  constructor(protocolName) {
    const nameBytes = utf8ToBytes(protocolName);
    if (nameBytes.length <= 32) {
      this._h = new Uint8Array(32);
      this._h.set(nameBytes, 0);
    } else {
      this._h = sha256(nameBytes);
    }
    this._ck = this._h.slice();
    this._cipher = new CipherState(null);
  }

  mixKey(ikm) {
    const [nextCk, tempK] = noiseHkdf(this._ck, ikm, 2);
    zeroBytes(this._ck);
    this._ck = nextCk;
    this._cipher.initializeKey(tempK);
    zeroBytes(tempK);
  }

  mixHash(data) {
    this._h = sha256(concatBytes(this._h, data));
  }

  mixKeyAndHash(ikm) {
    const [nextCk, tempH, tempK] = noiseHkdf(this._ck, ikm, 3);
    zeroBytes(this._ck);
    this._ck = nextCk;
    this.mixHash(tempH);
    this._cipher.initializeKey(tempK);
    zeroBytes(tempH);
    zeroBytes(tempK);
  }

  getHandshakeHash() {
    return this._h.slice();
  }

  encryptAndHash(plaintext) {
    const ciphertext = this._cipher.encryptWithAd(this._h, plaintext);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext) {
    const plaintext = this._cipher.decryptWithAd(this._h, ciphertext);
    this.mixHash(ciphertext);
    return plaintext;
  }

  split({ rekeyInterval = DEFAULT_REKEY_INTERVAL } = {}) {
    const [tempK1, tempK2] = noiseHkdf(this._ck, EMPTY, 2);
    zeroBytes(this._ck);
    this._cipher.destroy();
    const c1 = new CipherState(tempK1, { rekeyInterval });
    const c2 = new CipherState(tempK2, { rekeyInterval });
    zeroBytes(tempK1);
    zeroBytes(tempK2);
    return [c1, c2];
  }

  destroy() {
    zeroBytes(this._ck);
    this._cipher.destroy();
  }
}

export class HandshakeState {
  /**
   * @param {object} options
   * @param {'Noise_XXpsk0_25519_ChaChaPoly_SHA256'|'Noise_IK_25519_ChaChaPoly_SHA256'} options.protocolName
   * @param {boolean} options.initiator
   * @param {Uint8Array} [options.prologue]
   * @param {{ privateKey: Uint8Array, publicKey: Uint8Array }} [options.s]
   * @param {{ privateKey: Uint8Array, publicKey: Uint8Array }} [options.e] - deterministic override for test vectors only
   * @param {Uint8Array} [options.rs] - remote static public key (required for IK initiator)
   * @param {Uint8Array} [options.psk] - 32-byte PSK (required for XXpsk0)
   * @param {number} [options.rekeyInterval] - deterministic transport Rekey interval (defaults to 2^20; pass 0 for raw vectors)
   */
  constructor({
    protocolName,
    initiator,
    prologue = EMPTY,
    s = null,
    e = null,
    rs = null,
    psk = null,
    rekeyInterval = DEFAULT_REKEY_INTERVAL,
  }) {
    const spec = PATTERNS[protocolName];
    if (!spec) throw new Error(`Unsupported Noise protocol: ${protocolName}`);
    if (spec.psk) {
      if (!(psk instanceof Uint8Array) || psk.length !== 32) {
        throw new Error(`${protocolName} requires a 32-byte psk`);
      }
    }
    this._protocolName = protocolName;
    this._spec = spec;
    this._initiator = Boolean(initiator);
    this._rekeyInterval = rekeyInterval;
    this._symmetric = new SymmetricState(protocolName);
    this._symmetric.mixHash(prologue);

    this._s = s ? { privateKey: s.privateKey.slice(), publicKey: s.publicKey.slice() } : null;
    this._presetE = e ? { privateKey: e.privateKey.slice(), publicKey: e.publicKey.slice() } : null;
    this._e = null;
    this._rs = rs ? rs.slice() : null;
    this._re = null;
    this._psk = psk ? psk.slice() : null;
    this._step = 0;
    this._finished = false;
    this._failed = false;

    // Pre-messages per Noise Revision 34
    for (const token of spec.preInitiator) {
      if (token === 's') {
        const key = this._initiator ? this._s?.publicKey : this._rs;
        if (!key) throw new Error('Missing initiator pre-message static key');
        this._symmetric.mixHash(key);
      }
    }
    for (const token of spec.preResponder) {
      if (token === 's') {
        const key = this._initiator ? this._rs : this._s?.publicKey;
        if (!key) throw new Error('Missing responder pre-message static key');
        this._symmetric.mixHash(key);
      }
    }
  }

  get remoteStaticPublicKey() {
    return this._rs ? this._rs.slice() : null;
  }

  get isComplete() {
    return this._finished;
  }

  isMyTurn() {
    if (this._finished || this._failed) return false;
    const initiatorTurn = this._step % 2 === 0;
    return this._initiator ? initiatorTurn : !initiatorTurn;
  }

  writeMessage(payload = EMPTY) {
    if (this._failed || this._finished) throw new Error('Handshake already ended');
    if (!this.isMyTurn()) throw new Error('Out-of-turn Noise writeMessage');

    const tokens = this._spec.messages[this._step];
    const parts = [];
    try {
      for (const token of tokens) {
        if (token === 'e') {
          this._e = this._presetE || generateX25519Keypair();
          this._presetE = null;
          parts.push(this._e.publicKey);
          this._symmetric.mixHash(this._e.publicKey);
          if (this._spec.psk) this._symmetric.mixKey(this._e.publicKey);
        } else if (token === 's') {
          if (!this._s) throw new Error('Missing local static keypair');
          parts.push(this._symmetric.encryptAndHash(this._s.publicKey));
        } else if (token === 'ee') {
          this._symmetric.mixKey(dh(this._e.privateKey, this._re));
        } else if (token === 'es') {
          this._symmetric.mixKey(
            this._initiator
              ? dh(this._e.privateKey, this._rs)
              : dh(this._s.privateKey, this._re),
          );
        } else if (token === 'se') {
          this._symmetric.mixKey(
            this._initiator
              ? dh(this._s.privateKey, this._re)
              : dh(this._e.privateKey, this._rs),
          );
        } else if (token === 'ss') {
          this._symmetric.mixKey(dh(this._s.privateKey, this._rs));
        } else if (token === 'psk') {
          this._symmetric.mixKeyAndHash(this._psk);
        } else {
          throw new Error(`Unsupported Noise token: ${token}`);
        }
      }
      parts.push(this._symmetric.encryptAndHash(payload));
      const message = concatBytes(...parts);
      if (message.length > NOISE_MAX_MESSAGE_BYTES) {
        throw new Error('Noise handshake message exceeds 65535 bytes');
      }
      this._step += 1;
      return this._maybeSplit(message, null);
    } catch (err) {
      this._fail();
      throw err;
    }
  }

  readMessage(message) {
    if (this._failed || this._finished) throw new Error('Handshake already ended');
    if (this.isMyTurn()) throw new Error('Out-of-turn Noise readMessage');
    if (!(message instanceof Uint8Array) || message.length > NOISE_MAX_MESSAGE_BYTES) {
      this._fail();
      throw new Error('Invalid Noise handshake message length');
    }

    const tokens = this._spec.messages[this._step];
    let offset = 0;
    try {
      for (const token of tokens) {
        if (token === 'e') {
          if (offset + 32 > message.length) throw new Error('Truncated ephemeral key');
          this._re = message.subarray(offset, offset + 32).slice();
          offset += 32;
          this._symmetric.mixHash(this._re);
          if (this._spec.psk) this._symmetric.mixKey(this._re);
        } else if (token === 's') {
          const len = this._symmetric._cipher.hasKey() ? 32 + NOISE_TAG_BYTES : 32;
          if (offset + len > message.length) throw new Error('Truncated static key');
          const temp = message.subarray(offset, offset + len);
          offset += len;
          this._rs = this._symmetric.decryptAndHash(temp);
        } else if (token === 'ee') {
          this._symmetric.mixKey(dh(this._e.privateKey, this._re));
        } else if (token === 'es') {
          this._symmetric.mixKey(
            this._initiator
              ? dh(this._e.privateKey, this._rs)
              : dh(this._s.privateKey, this._re),
          );
        } else if (token === 'se') {
          this._symmetric.mixKey(
            this._initiator
              ? dh(this._s.privateKey, this._re)
              : dh(this._e.privateKey, this._rs),
          );
        } else if (token === 'ss') {
          this._symmetric.mixKey(dh(this._s.privateKey, this._rs));
        } else if (token === 'psk') {
          this._symmetric.mixKeyAndHash(this._psk);
        } else {
          throw new Error(`Unsupported Noise token: ${token}`);
        }
      }
      const payload = this._symmetric.decryptAndHash(message.subarray(offset));
      this._step += 1;
      return this._maybeSplit(null, payload);
    } catch (err) {
      this._fail();
      throw err;
    }
  }

  _maybeSplit(message, payload) {
    if (this._step < this._spec.messages.length) {
      return {
        done: false,
        message,
        payload,
        remoteStaticPublicKey: this.remoteStaticPublicKey,
      };
    }
    this._finished = true;
    const handshakeHash = this._symmetric.getHandshakeHash();
    const [c1, c2] = this._symmetric.split({ rekeyInterval: this._rekeyInterval });
    this._zeroSecrets();
    const sendCipher = this._initiator ? c1 : c2;
    const recvCipher = this._initiator ? c2 : c1;
    return {
      done: true,
      message,
      payload,
      handshakeHash,
      remoteStaticPublicKey: this.remoteStaticPublicKey,
      sendCipher,
      recvCipher,
    };
  }

  _zeroSecrets() {
    if (this._e) {
      zeroBytes(this._e.privateKey);
      this._e = null;
    }
    if (this._presetE) {
      zeroBytes(this._presetE.privateKey);
      this._presetE = null;
    }
    if (this._s) {
      zeroBytes(this._s.privateKey);
      this._s = null;
    }
    if (this._psk) {
      zeroBytes(this._psk);
      this._psk = null;
    }
  }

  _fail() {
    this._failed = true;
    this._zeroSecrets();
    this._symmetric.destroy();
  }

  destroy() {
    this._fail();
  }
}
