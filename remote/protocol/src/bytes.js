import { sha256 } from '@noble/hashes/sha2.js';

const HEX_CHARS = '0123456789abcdef';
const RFC4648_BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
const CROCKFORD_DATA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CROCKFORD_CHECK = '0123456789ABCDEFGHJKMNPQRSTVWXYZ*~$=U';

const CROCKFORD_DECODE = new Map();
for (let i = 0; i < CROCKFORD_DATA.length; i += 1) {
  CROCKFORD_DECODE.set(CROCKFORD_DATA[i], i);
}
CROCKFORD_DECODE.set('O', 0);
CROCKFORD_DECODE.set('I', 1);
CROCKFORD_DECODE.set('L', 1);

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function randomBytes(length) {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function concatBytes(...arrays) {
  let total = 0;
  for (const arr of arrays) total += arr.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

/** Constant-time byte comparison. */
export function equalBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array)) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function zeroBytes(bytes) {
  if (bytes instanceof Uint8Array) bytes.fill(0);
}

export function utf8ToBytes(text) {
  return utf8Encoder.encode(String(text));
}

export function bytesToUtf8(bytes) {
  return utf8Decoder.decode(bytes);
}

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    out += HEX_CHARS[b >>> 4] + HEX_CHARS[b & 0x0f];
  }
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex || '').trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const BASE64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
  BASE64URL_LOOKUP[BASE64URL_ALPHABET.charCodeAt(i)] = i;
}

export function base64UrlEncode(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('base64UrlEncode expects Uint8Array');
  }
  let out = '';
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63] +
      BASE64URL_ALPHABET[(n >>> 12) & 63] +
      BASE64URL_ALPHABET[(n >>> 6) & 63] +
      BASE64URL_ALPHABET[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += BASE64URL_ALPHABET[(n >>> 18) & 63] + BASE64URL_ALPHABET[(n >>> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63] +
      BASE64URL_ALPHABET[(n >>> 12) & 63] +
      BASE64URL_ALPHABET[(n >>> 6) & 63];
  }
  return out;
}

export function base64UrlDecode(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error('Invalid base64url string');
  }
  const len = input.length;
  const rem = len % 4;
  if (rem === 1) {
    throw new Error('Invalid base64url string length');
  }
  const outLen = Math.floor(len / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  let i = 0;
  for (; i + 3 < len; i += 4) {
    const a = BASE64URL_LOOKUP[input.charCodeAt(i)];
    const b = BASE64URL_LOOKUP[input.charCodeAt(i + 1)];
    const c = BASE64URL_LOOKUP[input.charCodeAt(i + 2)];
    const d = BASE64URL_LOOKUP[input.charCodeAt(i + 3)];
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[outIdx++] = (n >>> 16) & 255;
    out[outIdx++] = (n >>> 8) & 255;
    out[outIdx++] = n & 255;
  }
  if (rem === 2) {
    const a = BASE64URL_LOOKUP[input.charCodeAt(i)];
    const b = BASE64URL_LOOKUP[input.charCodeAt(i + 1)];
    const n = (a << 18) | (b << 12);
    out[outIdx++] = (n >>> 16) & 255;
  } else if (rem === 3) {
    const a = BASE64URL_LOOKUP[input.charCodeAt(i)];
    const b = BASE64URL_LOOKUP[input.charCodeAt(i + 1)];
    const c = BASE64URL_LOOKUP[input.charCodeAt(i + 2)];
    const n = (a << 18) | (b << 12) | (c << 6);
    out[outIdx++] = (n >>> 16) & 255;
    out[outIdx++] = (n >>> 8) & 255;
  }
  return out;
}

export function sha256Bytes(bytes) {
  return sha256(bytes);
}

export function sha256Hex(bytes) {
  return bytesToHex(sha256(bytes));
}

export function base32Lower(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += RFC4648_BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += RFC4648_BASE32[(value << (5 - bits)) & 31];
  }
  return out;
}

/** 26-char (130-bit) lowercase Base32 identifier derived from SHA-256(publicKey). */
export function derivePublicId(publicKeyBytes) {
  if (!(publicKeyBytes instanceof Uint8Array) || publicKeyBytes.length !== 32) {
    throw new Error('Public key must be 32 bytes');
  }
  return base32Lower(sha256(publicKeyBytes)).slice(0, 26);
}

/** 6 groups of 4 uppercase hex chars from the first 96 bits (12 bytes) of SHA-256(publicKey). */
export function formatFingerprint(publicKeyBytes) {
  if (!(publicKeyBytes instanceof Uint8Array) || publicKeyBytes.length !== 32) {
    throw new Error('Public key must be 32 bytes');
  }
  const hex = bytesToHex(sha256(publicKeyBytes).subarray(0, 12)).toUpperCase();
  const groups = [];
  for (let i = 0; i < 24; i += 4) groups.push(hex.slice(i, i + 4));
  return groups.join('-');
}

function bytesToBigInt(bytes) {
  let acc = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    acc = (acc << 8n) | BigInt(bytes[i]);
  }
  return acc;
}

function bigIntToBytes(value, length) {
  const out = new Uint8Array(length);
  let cur = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = Number(cur & 0xffn);
    cur >>= 8n;
  }
  if (cur !== 0n) throw new Error('Value overflows target byte length');
  return out;
}

/**
 * Encodes a 128-bit (16-byte) pairing secret into a 27-char Crockford Base32 manual code:
 * 26 data characters (130-bit big-endian space, top 2 bits zero) + 1 Crockford mod-37 check char,
 * grouped as 5-5-5-5-5-2.
 */
export function encodeManualPairingCode(secretBytes) {
  if (!(secretBytes instanceof Uint8Array) || secretBytes.length !== 16) {
    throw new Error('Pairing secret must be exactly 16 bytes');
  }
  const num = bytesToBigInt(secretBytes);
  const chars = new Array(26);
  let cur = num;
  for (let i = 25; i >= 0; i -= 1) {
    chars[i] = CROCKFORD_DATA[Number(cur & 31n)];
    cur >>= 5n;
  }
  const check = CROCKFORD_CHECK[Number(num % 37n)];
  const full = chars.join('') + check;
  return `${full.slice(0, 5)}-${full.slice(5, 10)}-${full.slice(10, 15)}-${full.slice(15, 20)}-${full.slice(20, 25)}-${full.slice(25, 27)}`;
}

/**
 * Decodes and validates a 27-char Crockford Base32 manual pairing code.
 * Ignores whitespace and hyphens, normalizes I/L -> 1 and O -> 0, and verifies the mod-37 check char.
 */
export function decodeManualPairingCode(input) {
  if (typeof input !== 'string') throw new Error('Manual pairing code must be a string');
  const cleaned = input.replace(/[\s-]+/g, '').toUpperCase();
  if (cleaned.length !== 27) {
    throw new Error('配对码长度不正确（应为 27 位）');
  }
  let num = 0n;
  for (let i = 0; i < 26; i += 1) {
    const digit = CROCKFORD_DECODE.get(cleaned[i]);
    if (digit === undefined) {
      throw new Error('配对码包含无效字符');
    }
    num = (num << 5n) | BigInt(digit);
  }
  if (num >= (1n << 128n)) {
    throw new Error('配对码数值超出 128 位范围');
  }
  const expectedCheck = CROCKFORD_CHECK[Number(num % 37n)];
  const actualCheck = cleaned[26] === 'O' ? '0' : (cleaned[26] === 'I' || cleaned[26] === 'L') ? '1' : cleaned[26];
  if (actualCheck !== expectedCheck) {
    throw new Error('配对码校验失败，请检查输入是否有误');
  }
  return bigIntToBytes(num, 16);
}
