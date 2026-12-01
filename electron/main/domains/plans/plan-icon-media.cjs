/**
 * Plan custom icon image storage & validation.
 *
 * Pure Node module (zero Electron imports) so path traversal, extension checks,
 * size bounds, and cleanup are directly unit-testable. Files live strictly inside
 * `<studioDataDirectory>/data/plan-icons/` and reach the renderer only as
 * `pi-media://plan-icon/<fileName>` URLs.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PLAN_ICON_SCHEME = 'pi-media';
const PLAN_ICON_HOST = 'plan-icon';
const PLAN_ICON_DIRECTORY = path.join('data', 'plan-icons');
const MAX_PLAN_ICON_BYTES = 5 * 1024 * 1024;

const PLAN_ICON_MIME_TYPES = Object.freeze({
  avif: 'image/avif',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
});

const PLAN_ICON_EXTENSIONS = Object.freeze(Object.keys(PLAN_ICON_MIME_TYPES));

function extensionOf(filePath) {
  return path.extname(String(filePath || '')).slice(1).toLowerCase();
}

function planIconMimeTypeForPath(filePath) {
  return PLAN_ICON_MIME_TYPES[extensionOf(filePath)] || null;
}

function planIconDirectory(userDataPath) {
  if (typeof userDataPath !== 'string' || !userDataPath) {
    throw new Error('应用数据目录无效');
  }
  return path.join(userDataPath, PLAN_ICON_DIRECTORY);
}

function isPlanIconUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === `${PLAN_ICON_SCHEME}:` && parsed.hostname === PLAN_ICON_HOST;
  } catch {
    return false;
  }
}

function planIconFileNameFromUrl(value) {
  if (typeof value !== 'string') throw new Error('计划图标地址无效');
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('计划图标地址无效');
  }
  if (parsed.protocol !== `${PLAN_ICON_SCHEME}:` || parsed.hostname !== PLAN_ICON_HOST) {
    throw new Error('计划图标地址不受支持');
  }
  const rawName = parsed.pathname.replace(/^\/+/, '');
  if (!rawName || rawName.includes('/')) throw new Error('计划图标地址无效');
  let fileName;
  try {
    fileName = decodeURIComponent(rawName);
  } catch {
    throw new Error('计划图标地址无效');
  }
  if (fileName !== path.basename(fileName) || !planIconMimeTypeForPath(fileName)) {
    throw new Error('计划图标格式不受支持');
  }
  return fileName;
}

function planIconUrlForFileName(fileName) {
  if (fileName !== path.basename(fileName) || !planIconMimeTypeForPath(fileName)) {
    throw new Error('计划图标格式不受支持');
  }
  return `${PLAN_ICON_SCHEME}://${PLAN_ICON_HOST}/${encodeURIComponent(fileName)}`;
}

function resolvePlanIconMediaPath(userDataPath, value) {
  const root = path.resolve(planIconDirectory(userDataPath));
  const fileName = planIconFileNameFromUrl(value);
  const resolved = path.resolve(root, fileName);
  if (path.dirname(resolved) !== root) throw new Error('计划图标路径越界');
  return resolved;
}

async function importPlanIconMedia(userDataPath, sourcePath, id = crypto.randomUUID()) {
  const mime = planIconMimeTypeForPath(sourcePath);
  if (!mime) {
    throw new Error('请选择 PNG、WebP、JPEG、GIF 或 AVIF 图片文件');
  }

  const source = path.resolve(sourcePath);
  const stat = await fs.promises.stat(source);
  if (!stat.isFile()) throw new Error('选择的图标不是文件');
  if (stat.size <= 0) throw new Error('选择的图标文件为空');
  if (stat.size > MAX_PLAN_ICON_BYTES) {
    throw new Error('计划图标图片不能超过 5 MB');
  }

  const extension = extensionOf(source);
  const safeId = String(id).replace(/[^a-zA-Z0-9-]/g, '');
  if (!safeId) throw new Error('无法生成计划图标标识');
  const fileName = `${safeId}.${extension}`;
  const directory = planIconDirectory(userDataPath);
  const destination = path.join(directory, fileName);

  await fs.promises.mkdir(directory, { recursive: true });
  try {
    await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    await fs.promises.rm(destination, { force: true }).catch(() => {});
    throw error;
  }

  return {
    url: planIconUrlForFileName(fileName),
    name: path.basename(source),
    mime,
    bytes: stat.size,
  };
}

async function discardPlanIconMedia(userDataPath, value) {
  let mediaPath;
  try {
    mediaPath = resolvePlanIconMediaPath(userDataPath, value);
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
  MAX_PLAN_ICON_BYTES,
  PLAN_ICON_DIRECTORY,
  PLAN_ICON_EXTENSIONS,
  PLAN_ICON_HOST,
  PLAN_ICON_SCHEME,
  discardPlanIconMedia,
  importPlanIconMedia,
  isPlanIconUrl,
  planIconDirectory,
  planIconFileNameFromUrl,
  planIconMimeTypeForPath,
  planIconUrlForFileName,
  resolvePlanIconMediaPath,
};
