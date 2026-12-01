import { NOISE_MAX_PLAINTEXT_BYTES } from './noise.js';

export const PADDING_BUCKET_BYTES = 256;
export const FRAME_HEADER_BYTES = 9;
export const MAX_CHUNK_PAYLOAD_BYTES = 60_000;
export const MAX_LOGICAL_MESSAGE_BYTES = 8 * 1024 * 1024; // 8 MiB
export const MAX_CHUNKS_PER_MESSAGE = 140;
export const CHUNK_IDLE_TIMEOUT_MS = 15_000;
export const CHUNK_TOTAL_TIMEOUT_MS = 120_000;
export const MAX_PENDING_ASSEMBLIES = 16;

export const FRAME_KIND = Object.freeze({
  DATA_CHUNK: 1,
  PING: 3,
  PONG: 4,
});

/**
 * Pads a binary application frame with a 2-byte big-endian length prefix and
 * trailing zero bytes to a multiple of 256 bytes (up to 65,519 bytes).
 */
export function padPlaintext(frame) {
  if (!(frame instanceof Uint8Array)) throw new Error('Frame must be a Uint8Array');
  const minLen = 2 + frame.length;
  if (minLen > NOISE_MAX_PLAINTEXT_BYTES) {
    throw new Error(`Frame too large for Noise plaintext (${frame.length} bytes)`);
  }
  const bucketed = Math.ceil(minLen / PADDING_BUCKET_BYTES) * PADDING_BUCKET_BYTES;
  const totalLen = Math.min(bucketed, NOISE_MAX_PLAINTEXT_BYTES);
  const out = new Uint8Array(totalLen);
  out[0] = (frame.length >>> 8) & 0xff;
  out[1] = frame.length & 0xff;
  out.set(frame, 2);
  return out;
}

/**
 * Unpads a Noise plaintext frame and strictly verifies bucket alignment and zero padding.
 */
export function unpadPlaintext(padded) {
  if (!(padded instanceof Uint8Array)) throw new Error('Padded frame must be a Uint8Array');
  if (padded.length < PADDING_BUCKET_BYTES || padded.length > NOISE_MAX_PLAINTEXT_BYTES) {
    throw new Error(`Invalid padded plaintext length: ${padded.length}`);
  }
  if (padded.length !== NOISE_MAX_PLAINTEXT_BYTES && padded.length % PADDING_BUCKET_BYTES !== 0) {
    throw new Error(`Unaligned padded plaintext length: ${padded.length}`);
  }
  const len = (padded[0] << 8) | padded[1];
  if (2 + len > padded.length) {
    throw new Error('Declared frame length exceeds padded buffer');
  }
  for (let i = 2 + len; i < padded.length; i += 1) {
    if (padded[i] !== 0) throw new Error('Non-zero padding byte detected');
  }
  return padded.subarray(2, 2 + len);
}

function writeHeader(kind, msgId, idx, total, payloadLength) {
  const out = new Uint8Array(FRAME_HEADER_BYTES + payloadLength);
  const view = new DataView(out.buffer, out.byteOffset, FRAME_HEADER_BYTES);
  view.setUint8(0, kind);
  view.setUint32(1, msgId >>> 0, false);
  view.setUint16(5, idx, false);
  view.setUint16(7, total, false);
  return out;
}

export function encodeDataChunks(payload, msgId) {
  if (!(payload instanceof Uint8Array)) throw new Error('Payload must be a Uint8Array');
  if (payload.length > MAX_LOGICAL_MESSAGE_BYTES) {
    throw new Error(`Logical message exceeds 8 MiB limit (${payload.length} bytes)`);
  }
  const total = Math.max(1, Math.ceil(payload.length / MAX_CHUNK_PAYLOAD_BYTES));
  if (total > MAX_CHUNKS_PER_MESSAGE) {
    throw new Error(`Chunk count exceeds limit (${total} > ${MAX_CHUNKS_PER_MESSAGE})`);
  }
  const frames = new Array(total);
  for (let idx = 0; idx < total; idx += 1) {
    const start = idx * MAX_CHUNK_PAYLOAD_BYTES;
    const slice = payload.subarray(start, Math.min(payload.length, start + MAX_CHUNK_PAYLOAD_BYTES));
    const frame = writeHeader(FRAME_KIND.DATA_CHUNK, msgId, idx, total, slice.length);
    frame.set(slice, FRAME_HEADER_BYTES);
    frames[idx] = frame;
  }
  return frames;
}

export function encodeControlFrame(kind, msgId = 0) {
  if (kind !== FRAME_KIND.PING && kind !== FRAME_KIND.PONG) {
    throw new Error(`Invalid control frame kind: ${kind}`);
  }
  return writeHeader(kind, msgId, 0, 1, 0);
}

export function decodeFrame(frame) {
  if (!(frame instanceof Uint8Array) || frame.length < FRAME_HEADER_BYTES) {
    throw new Error('Truncated application frame');
  }
  const view = new DataView(frame.buffer, frame.byteOffset, FRAME_HEADER_BYTES);
  const kind = view.getUint8(0);
  const msgId = view.getUint32(1, false);
  const idx = view.getUint16(5, false);
  const total = view.getUint16(7, false);
  const payload = frame.subarray(FRAME_HEADER_BYTES);

  if (kind === FRAME_KIND.PING || kind === FRAME_KIND.PONG) {
    if (payload.length !== 0 || idx !== 0 || total !== 1) {
      throw new Error('Invalid ping/pong control frame');
    }
    return { kind, msgId, idx, total, payload };
  }
  if (kind !== FRAME_KIND.DATA_CHUNK) {
    throw new Error(`Unsupported frame kind: ${kind}`);
  }
  if (total < 1 || total > MAX_CHUNKS_PER_MESSAGE || idx >= total) {
    throw new Error(`Invalid chunk bounds: idx=${idx}, total=${total}`);
  }
  if (payload.length > MAX_CHUNK_PAYLOAD_BYTES) {
    throw new Error(`Chunk payload exceeds ${MAX_CHUNK_PAYLOAD_BYTES} bytes`);
  }
  return { kind, msgId, idx, total, payload };
}

export class ChunkReassembler {
  constructor({
    now = () => Date.now(),
    idleTimeoutMs = CHUNK_IDLE_TIMEOUT_MS,
    totalTimeoutMs = CHUNK_TOTAL_TIMEOUT_MS,
    maxPending = MAX_PENDING_ASSEMBLIES,
  } = {}) {
    this._now = now;
    this._idleTimeoutMs = idleTimeoutMs;
    this._totalTimeoutMs = totalTimeoutMs;
    this._maxPending = maxPending;
    this._pending = new Map();
  }

  get pendingCount() {
    return this._pending.size;
  }

  prune(nowMs = this._now()) {
    let pruned = 0;
    for (const [msgId, entry] of this._pending) {
      if (nowMs - entry.lastAt > this._idleTimeoutMs || nowMs - entry.createdAt > this._totalTimeoutMs) {
        this._pending.delete(msgId);
        pruned += 1;
      }
    }
    return pruned;
  }

  /**
   * Accepts a decoded application frame.
   * Returns:
   * - `{ kind: 'ping' | 'pong', msgId }`
   * - `{ kind: 'message', msgId, payload: Uint8Array }` when complete
   * - `null` when waiting for more chunks
   */
  push(frameBytes) {
    const nowMs = this._now();
    this.prune(nowMs);
    const decoded = decodeFrame(frameBytes);

    if (decoded.kind === FRAME_KIND.PING) return { kind: 'ping', msgId: decoded.msgId };
    if (decoded.kind === FRAME_KIND.PONG) return { kind: 'pong', msgId: decoded.msgId };

    if (decoded.total === 1) {
      return { kind: 'message', msgId: decoded.msgId, payload: decoded.payload.slice() };
    }

    let entry = this._pending.get(decoded.msgId);
    if (!entry) {
      if (this._pending.size >= this._maxPending) {
        throw new Error('Too many concurrent partial messages');
      }
      entry = {
        total: decoded.total,
        received: 0,
        bytes: 0,
        chunks: new Array(decoded.total),
        createdAt: nowMs,
        lastAt: nowMs,
      };
      this._pending.set(decoded.msgId, entry);
    } else if (entry.total !== decoded.total) {
      this._pending.delete(decoded.msgId);
      throw new Error('Mismatched chunk total for msgId');
    }

    if (entry.chunks[decoded.idx] !== undefined) {
      this._pending.delete(decoded.msgId);
      throw new Error('Duplicate chunk index');
    }

    const nextBytes = entry.bytes + decoded.payload.length;
    if (nextBytes > MAX_LOGICAL_MESSAGE_BYTES) {
      this._pending.delete(decoded.msgId);
      throw new Error('Reassembled message exceeds 8 MiB limit');
    }

    entry.chunks[decoded.idx] = decoded.payload.slice();
    entry.received += 1;
    entry.bytes = nextBytes;
    entry.lastAt = nowMs;

    if (entry.received < entry.total) return null;

    this._pending.delete(decoded.msgId);
    const out = new Uint8Array(entry.bytes);
    let offset = 0;
    for (let i = 0; i < entry.total; i += 1) {
      out.set(entry.chunks[i], offset);
      offset += entry.chunks[i].length;
    }
    return { kind: 'message', msgId: decoded.msgId, payload: out };
  }

  clear() {
    this._pending.clear();
  }
}
