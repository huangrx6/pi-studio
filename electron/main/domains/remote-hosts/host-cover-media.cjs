/**
 * Remote host custom cover image storage & validation.
 *
 * Pure Node module (zero Electron imports) so path traversal, extension checks,
 * size bounds, and cleanup are directly testable. Files live strictly inside
 * `<studioDataDirectory>/data/remote-host-covers/` and reach the renderer only
 * as `pi-media://remote-host-cover/<fileName>` URLs.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const HOST_COVER_SCHEME = 'pi-media';
const HOST_COVER_HOST = 'remote-host-cover';
const HOST_COVER_DIRECTORY = path.join('data', 'remote-host-covers');
const MAX_HOST_COVER_BYTES = 15 * 1024 * 1024;

const HOST_COVER_MIME_TYPES = Object.freeze({
  avif: 'image/avif',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
});

const HOST_COVER_EXTENSIONS = Object.freeze(Object.keys(HOST_COVER_MIME_TYPES));

function extensionOf(filePath) {
  return path.extname(String(filePath || '')).slice(1).toLowerCase();
}

function hostCoverMimeTypeForPath(filePath) {
  return HOST_COVER_MIME_TYPES[extensionOf(filePath)] || null;
}

function hostCoverDirectory(userDataPath) {
  if (typeof userDataPath !== 'string' || !userDataPath) {
    throw new Error('应用数据目录无效');
  }
  return path.join(userDataPath, HOST_COVER_DIRECTORY);
}

function isHostCoverUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === `${HOST_COVER_SCHEME}:` && parsed.hostname === HOST_COVER_HOST;
  } catch {
    return false;
  }
}

function hostCoverFileNameFromUrl(value) {
  if (typeof value !== 'string') throw new Error('主机封面地址无效');
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('主机封面地址无效');
  }
  if (parsed.protocol !== `${HOST_COVER_SCHEME}:` || parsed.hostname !== HOST_COVER_HOST) {
    throw new Error('主机封面地址不受支持');
  }
  const rawName = parsed.pathname.replace(/^\/+/, '');
  if (!rawName || rawName.includes('/')) throw new Error('主机封面地址无效');
  let fileName;
  try {
    fileName = decodeURIComponent(rawName);
  } catch {
    throw new Error('主机封面地址无效');
  }
  if (fileName !== path.basename(fileName) || !hostCoverMimeTypeForPath(fileName)) {
    throw new Error('主机封面图片格式不受支持');
  }
  return fileName;
}

function hostCoverUrlForFileName(fileName) {
  if (fileName !== path.basename(fileName) || !hostCoverMimeTypeForPath(fileName)) {
    throw new Error('主机封面图片格式不受支持');
  }
  return `${HOST_COVER_SCHEME}://${HOST_COVER_HOST}/${encodeURIComponent(fileName)}`;
}

function resolveHostCoverMediaPath(userDataPath, value) {
  const root = path.resolve(hostCoverDirectory(userDataPath));
  const fileName = hostCoverFileNameFromUrl(value);
  const resolved = path.resolve(root, fileName);
  if (path.dirname(resolved) !== root) throw new Error('主机封面路径越界');
  return resolved;
}

async function importHostCoverMedia(userDataPath, sourcePath, id = crypto.randomUUID()) {
  const mime = hostCoverMimeTypeForPath(sourcePath);
  if (!mime) {
    throw new Error('请选择 PNG、JPEG、WebP、GIF 或 AVIF 图片文件');
  }

  const source = path.resolve(sourcePath);
  const stat = await fs.promises.stat(source);
  if (!stat.isFile()) throw new Error('选择的封面不是文件');
  if (stat.size <= 0) throw new Error('选择的图片文件为空');
  if (stat.size > MAX_HOST_COVER_BYTES) {
    throw new Error('主机封面图片不能超过 15 MB');
  }

  const extension = extensionOf(source);
  const safeId = String(id).replace(/[^a-zA-Z0-9-]/g, '');
  if (!safeId) throw new Error('无法生成主机封面标识');
  const fileName = `${safeId}.${extension}`;
  const directory = hostCoverDirectory(userDataPath);
  const destination = path.join(directory, fileName);

  await fs.promises.mkdir(directory, { recursive: true });
  try {
    await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    await fs.promises.rm(destination, { force: true }).catch(() => {});
    throw error;
  }

  return {
    url: hostCoverUrlForFileName(fileName),
    name: path.basename(source),
    mime,
    bytes: stat.size,
  };
}

async function discardHostCoverMedia(userDataPath, value) {
  let mediaPath;
  try {
    mediaPath = resolveHostCoverMediaPath(userDataPath, value);
  } catch {
    return false;
  }
  try {
    await fs.promises.unlink(mediaPath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = {
  HOST_COVER_DIRECTORY,
  HOST_COVER_EXTENSIONS,
  HOST_COVER_HOST,
  HOST_COVER_SCHEME,
  MAX_HOST_COVER_BYTES,
  discardHostCoverMedia,
  hostCoverDirectory,
  hostCoverFileNameFromUrl,
  hostCoverMimeTypeForPath,
  hostCoverUrlForFileName,
  importHostCoverMedia,
  isHostCoverUrl,
  resolveHostCoverMediaPath,
};
