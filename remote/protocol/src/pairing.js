import { ed25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  base64UrlDecode,
  base64UrlEncode,
  bytesToHex,
  derivePublicId,
  randomBytes,
  sha256Hex,
  utf8ToBytes,
} from './bytes.js';

const EMPTY_SALT = new Uint8Array(0);
const INFO_PROOF = utf8ToBytes('pi-remote/v1/proof');
const INFO_PSK = utf8ToBytes('pi-remote/v1/psk');

export const PAIRING_TTL_MS = 300_000;
export const PAIRING_CONFIRM_TIMEOUT_MS = 60_000;
export const CONTROL_API_CLOCK_SKEW_MS = 120_000;

export function generateEd25519Keypair() {
  const privateKey = randomBytes(32);
  const publicKey = ed25519.getPublicKey(privateKey);
  return { privateKey, publicKey };
}

export function generatePairingSecret() {
  return randomBytes(16);
}

export function generateRouteToken() {
  return randomBytes(32);
}

export function derivePairingKeys(secretBytes) {
  if (!(secretBytes instanceof Uint8Array) || secretBytes.length !== 16) {
    throw new Error('Pairing secret S must be 16 bytes');
  }
  const proofKey = hkdf(sha256, secretBytes, EMPTY_SALT, INFO_PROOF, 32);
  const pskKey = hkdf(sha256, secretBytes, EMPTY_SALT, INFO_PSK, 32);
  const proofHashHex = sha256Hex(proofKey);
  return { proofKey, pskKey, proofHashHex };
}

export const NATIVE_PAIRING_APP_ORIGIN = 'pistudio://pair';

export function isLocalOrPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1' || h.endsWith('.local')) {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function buildPairingQrUrl(appOrigin, relayOrigin, secretBytes) {
  const relay = new URL(relayOrigin);
  if (relay.protocol !== 'https:' && relay.protocol !== 'http:') {
    throw new Error('Relay origin must use https or http');
  }
  const frag = `r=${encodeURIComponent(relay.origin)}&s=${base64UrlEncode(secretBytes)}`;
  const rawApp = typeof appOrigin === 'string' ? appOrigin.trim() : '';
  if (!rawApp) {
    return `${NATIVE_PAIRING_APP_ORIGIN}#${frag}`;
  }
  const app = new URL(rawApp);
  if (app.protocol === 'pistudio:') {
    return `${NATIVE_PAIRING_APP_ORIGIN}#${frag}`;
  }
  if (app.protocol !== 'https:' && !(app.protocol === 'http:' && isLocalOrPrivateHost(app.hostname))) {
    throw new Error('App origin must use https, pistudio://pair, or http on local/LAN address');
  }
  return `${app.origin}/pair#${frag}`;
}

export function parsePairingQrUrl(rawUrl) {
  const url = new URL(rawUrl);
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
  const params = new URLSearchParams(hash);
  const relayOrigin = params.get('r') || '';
  const secretStr = params.get('s') || '';
  if (!relayOrigin || !secretStr) {
    throw new Error('二维码缺少中继地址或配对秘密');
  }
  const relay = new URL(relayOrigin);
  const secretBytes = base64UrlDecode(secretStr);
  if (secretBytes.length !== 16) {
    throw new Error('配对秘密长度无效');
  }
  return { relayOrigin: relay.origin, secretBytes };
}

export function buildControlSigningInput({ method, path, ts, nonce, bodyBytes }) {
  const body = bodyBytes instanceof Uint8Array ? bodyBytes : utf8ToBytes(bodyBytes || '');
  const canonical = `${String(method).toUpperCase()}\n${path}\n${String(ts)}\n${String(nonce)}\n${sha256Hex(body)}`;
  return utf8ToBytes(canonical);
}

export function signControlRequest({ method, path, bodyBytes = new Uint8Array(0), hostSigPrivateKey, hostSigPublicKey, ts = Date.now(), nonce = bytesToHex(randomBytes(16)) }) {
  const pub = hostSigPublicKey || ed25519.getPublicKey(hostSigPrivateKey);
  const hostId = derivePublicId(pub);
  const signingInput = buildControlSigningInput({ method, path, ts, nonce, bodyBytes });
  const sig = ed25519.sign(signingInput, hostSigPrivateKey);
  return {
    'X-Pi-Host': hostId,
    'X-Pi-Ts': String(ts),
    'X-Pi-Nonce': String(nonce),
    'X-Pi-Sig': base64UrlEncode(sig),
  };
}

export function verifyControlRequest({ method, path, ts, nonce, bodyBytes = new Uint8Array(0), hostSigPublicKey, sigBase64Url }) {
  try {
    const sig = base64UrlDecode(sigBase64Url);
    if (sig.length !== 64) return false;
    const signingInput = buildControlSigningInput({ method, path, ts, nonce, bodyBytes });
    return ed25519.verify(sig, signingInput, hostSigPublicKey);
  } catch {
    return false;
  }
}
