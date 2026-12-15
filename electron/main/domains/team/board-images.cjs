'use strict';

const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { redactString } = require('../logs/index.cjs');
const { getThreadEvent, isFinishedAnswer, updateThreadEvent } = require('./team-thread-store.cjs');
const { normalizeReferencedFiles } = require('./team-turn-context.cjs');
const { safeText } = require('./board-scene.cjs');

const MAX_BYTES = 6 * 1024 * 1024;
const MAX_IMAGES = 6;
const MAX_BOARD_FILES = 20;
const ASSET_ID = /^asset_[a-f0-9-]{36}$/;
const pendingImages = new Map();

function getAnswer(threadId, eventId) {
  const event = getThreadEvent(eventId);
  return event?.threadId === threadId && isFinishedAnswer(event) ? event : null;
}

function checkImageSlot(eventId) {
  const { n } = getStudioDatabase().db.prepare('SELECT COUNT(*) AS n FROM weave_team_board_images WHERE event_id = ?').get(eventId);
  if (n + Number(pendingImages.has(eventId)) >= MAX_IMAGES) throw new Error('每轮最多可贴 6 张图片');
}

// Reserve capacity before contacting a paid provider. A concurrent local
// upload must never steal the last slot while generation is in progress.
function reserveBoardImage(eventId, revisionId = '') {
  if (pendingImages.has(eventId)) throw new Error('该画板正在生成配图');
  checkImageSlot(eventId);
  pendingImages.set(eventId, revisionId);
  return () => pendingImages.delete(eventId);
}

function generatingBoardImage(eventId, revisionId) {
  return pendingImages.get(eventId) === revisionId;
}

// Image pixels live in Studio, with a foreign key to the answer. Event lists
// project only IDs and captions. No filesystem path or external URL is read.
function listBoardAssets(events) {
  const ids = events.filter(isFinishedAnswer).map(e => e.id);
  const map = new Map();
  if (!ids.length) return map;
  const rows = getStudioDatabase().db.prepare(
    'SELECT event_id, asset_id, alt FROM weave_team_board_images WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
  ).all(JSON.stringify(ids));
  for (const row of rows) {
    if (!ASSET_ID.test(row.asset_id)) continue;
    const assets = map.get(row.event_id) || [];
    assets.push({ assetId: row.asset_id, alt: caption(row.alt), removable: true });
    map.set(row.event_id, assets);
  }
  return map;
}

function caption(alt) {
  const text = typeof alt === 'string' ? redactString(alt.trim().slice(0, 120)) : '';
  return text && safeText(text) ? text : '画板配图';
}

function boundedDimensions(w, h) {
  return w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16_777_216;
}

function validRaster(bytes, mime) {
  if (!bytes.length || bytes.length > MAX_BYTES) return false;
  if (mime === 'image/png') {
    return bytes.length >= 45 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.toString('ascii', 12, 16) === 'IHDR' && boundedDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) &&
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND';
  }
  if (mime === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' &&
      bytes.readUInt32LE(4) + 8 === bytes.length && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && !(bytes[20] & 2)) {
      return boundedDimensions(1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3));
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const size = bytes.readUInt32LE(21);
      return boundedDimensions(1 + (size & 0x3fff), 1 + ((size >>> 14) & 0x3fff));
    }
    if (chunk === 'VP8 ' && bytes.readUIntBE(23, 3) === 0x9d012a) {
      return boundedDimensions(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
    }
  }
  if (mime !== 'image/jpeg' || bytes.length < 14 || bytes.readUInt16BE() !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  // Find the JPEG start-of-frame marker without decoding attacker-sized images.
  let offset = 2;
  while (offset + 8 < bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return false;
    if (marker >= 0xc0 && marker <= 0xc3) {
      return length >= 8 && boundedDimensions(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5));
    }
    offset += length + 2;
  }
  return false;
}

function getThreadImageEvent(threadId, eventId) {
  const event = getThreadEvent(eventId);
  if (!event || event.threadId !== threadId) return null;
  if (event.kind === 'user_message') return event;
  return isFinishedAnswer(event) ? event : null;
}

function parseImageDataUrl(dataUrl) {
  const match = typeof dataUrl === 'string' && dataUrl.length <= MAX_BYTES * 4 / 3 + 32
    && /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error('请选择不超过 6 MB 的 PNG、JPEG 或 WebP 图片');
  const bytes = Buffer.from(match[2], 'base64');
  if (!validRaster(bytes, match[1])) throw new Error('图片格式或尺寸无效');
  return { mime: match[1], bytes };
}

function attachEventImages(eventId, images) {
  if (!Array.isArray(images) || !images.length) return [];
  const db = getStudioDatabase().db;
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM weave_team_board_images WHERE event_id = ?').get(eventId);
  const remaining = Math.max(0, MAX_IMAGES - n);
  const out = [];
  for (const item of images.slice(0, remaining)) {
    if (!item || typeof item !== 'object') continue;
    const { mime, bytes } = parseImageDataUrl(item.dataUrl);
    const assetId = 'asset_' + randomUUID();
    const label = caption(item.alt);
    db.prepare('INSERT INTO weave_team_board_images(asset_id, event_id, alt, mime, data) VALUES(?, ?, ?, ?, ?)')
      .run(assetId, eventId, label, mime, bytes);
    out.push({ assetId, alt: label, removable: false, ownerEventId: eventId });
  }
  return out;
}

function readEventImages(eventId) {
  if (!eventId) return [];
  const rows = getStudioDatabase().db.prepare(
    'SELECT alt, mime, data FROM weave_team_board_images WHERE event_id = ? ORDER BY rowid',
  ).all(eventId);
  const out = [];
  for (const row of rows) {
    const bytes = Buffer.from(row.data);
    if (!validRaster(bytes, row.mime)) continue;
    out.push({
      type: 'image',
      data: bytes.toString('base64'),
      mimeType: row.mime,
      name: caption(row.alt),
    });
  }
  return out;
}

function teamBoardAttachImage(threadId, { answerEventId, dataUrl, alt } = {}) {
  const event = getAnswer(threadId, answerEventId);
  if (!event) throw new Error('无法将图片贴到该回答');
  checkImageSlot(event.id);
  const { mime, bytes } = parseImageDataUrl(dataUrl);
  const db = getStudioDatabase().db;
  const assetId = 'asset_' + randomUUID();
  const label = caption(alt);
  db.prepare('INSERT INTO weave_team_board_images(asset_id, event_id, alt, mime, data) VALUES(?, ?, ?, ?, ?)')
    .run(assetId, event.id, label, mime, bytes);
  return { assetId, alt: label, removable: true };
}

function teamBoardImage(threadId, { answerEventId, assetId } = {}) {
  if (typeof assetId !== 'string' || !ASSET_ID.test(assetId) || !getThreadImageEvent(threadId, answerEventId)) return null;
  const row = getStudioDatabase().db.prepare(
    'SELECT mime, data FROM weave_team_board_images WHERE event_id = ? AND asset_id = ?',
  ).get(answerEventId, assetId);
  if (!row) return null;
  const bytes = Buffer.from(row.data);
  return validRaster(bytes, row.mime) ? 'data:' + row.mime + ';base64,' + bytes.toString('base64') : null;
}

function teamBoardRemoveImage(threadId, { answerEventId, assetId } = {}) {
  if (typeof assetId !== 'string' || !ASSET_ID.test(assetId) || !getAnswer(threadId, answerEventId)) return false;
  const result = getStudioDatabase().db.prepare(
    'DELETE FROM weave_team_board_images WHERE event_id = ? AND asset_id = ?',
  ).run(answerEventId, assetId);
  return result.changes === 1;
}

function teamBoardAttachFiles(threadId, { answerEventId, files } = {}) {
  const event = getAnswer(threadId, answerEventId);
  if (!event) throw new Error('无法将文件挂载到该回答');
  const incoming = normalizeReferencedFiles(files, MAX_BOARD_FILES);
  if (!incoming.length) throw new Error('请选择至少一个有效文件');
  const existing = normalizeReferencedFiles(event.payload?.attachedFiles, MAX_BOARD_FILES);
  const merged = normalizeReferencedFiles([...existing, ...incoming], MAX_BOARD_FILES);
  updateThreadEvent(event.id, { payload: { attachedFiles: merged } });
  return merged;
}

function teamBoardRemoveFile(threadId, { answerEventId, path: filePath } = {}) {
  const event = getAnswer(threadId, answerEventId);
  if (!event || typeof filePath !== 'string' || !filePath.trim()) return false;
  const target = filePath.trim().replace(/\\/g, '/');
  const existing = normalizeReferencedFiles(event.payload?.attachedFiles, MAX_BOARD_FILES);
  const next = existing.filter(item => item.path !== target);
  if (next.length === existing.length) return false;
  updateThreadEvent(event.id, { payload: { attachedFiles: next } });
  return true;
}

module.exports = {
  getAnswer, isFinishedAnswer, listBoardAssets, reserveBoardImage, generatingBoardImage,
  attachEventImages, readEventImages,
  teamBoardAttachImage, teamBoardImage, teamBoardRemoveImage,
  teamBoardAttachFiles, teamBoardRemoveFile,
};
