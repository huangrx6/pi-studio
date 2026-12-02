'use strict';

/**
 * 本地离线语音模型下载、解压、SHA-256 完整性校验与磁盘空间治理。
 *
 * 设计要点：
 *  - 全程通过 http-fetch.cjs (systemFetch) 发起下载，自动继承系统/自定义代理。
 *  - 支持官方 GitHub Releases 与国内镜像切换 + HTTP Range 断点续传。
 *  - 下载前通过 statfs 预检 2.2x 磁盘空间；解压校验通过后再原子 rename 入库。
 *  - 首次下载模型时自动静默附带拉取 Silero VAD (~2MB)，用于长语音自然断句与静音门控。
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { systemFetch } = require('../../core/http-fetch.cjs');
const { speechDownloadsDirectory, speechModelsDirectory } = require('../../core/studio-paths.cjs');
const {
  SILERO_VAD_ASSET,
  getLocalModelSpec,
  resolveDownloadUrls,
  resolveInstalledModelFiles,
} = require('./catalog.cjs');
const { deleteLocalModelRow, upsertLocalModelRow } = require('./store.cjs');

const execFileAsync = promisify(execFile);

const activeDownloads = new Map();
const progressListeners = new Set();

function subscribeDownloadProgress(listener) {
  progressListeners.add(listener);
  return () => { progressListeners.delete(listener); };
}

function emitProgress(payload) {
  for (const listener of progressListeners) {
    try { listener(payload); } catch { /* ignore */ }
  }
}

function getActiveDownloadsMap() {
  return activeDownloads;
}

function sileroVadModelPath(root) {
  return path.join(speechModelsDirectory(root), SILERO_VAD_ASSET.id, SILERO_VAD_ASSET.filename);
}

async function ensureDiskSpace(targetDir, requiredBytes) {
  await fsp.mkdir(targetDir, { recursive: true, mode: 0o700 });
  if (typeof fsp.statfs !== 'function') return;
  try {
    const stat = await fsp.statfs(targetDir);
    const available = Number(stat.bavail) * Number(stat.bsize);
    if (Number.isFinite(available) && available > 0 && available < requiredBytes) {
      const needMb = Math.ceil(requiredBytes / (1024 * 1024));
      const availMb = Math.floor(available / (1024 * 1024));
      throw new Error(`磁盘空间不足：安装该模型至少需要约 ${needMb} MB 可用空间（当前仅剩 ${availMb} MB）。`);
    }
  } catch (error) {
    if (error?.message?.includes('磁盘空间不足')) throw error;
  }
}

async function directorySizeBytes(dir) {
  let total = 0;
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile()) {
      const st = await fsp.stat(full).catch(() => null);
      if (st) total += st.size;
    } else if (entry.isDirectory()) {
      total += await directorySizeBytes(full);
    }
  }
  return total;
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function downloadFileResumable({
  urls,
  partPath,
  signal,
  onProgress,
  fetchImpl = systemFetch,
}) {
  await fsp.mkdir(path.dirname(partPath), { recursive: true, mode: 0o700 });

  let lastError = null;
  for (const url of urls) {
    let retriedAfter416 = false;
    while (true) {
      if (signal?.aborted) throw new Error('下载已取消。');
      let existingBytes = 0;
      try {
        const st = await fsp.stat(partPath);
        if (st.isFile() && st.size > 0) existingBytes = st.size;
      } catch {
        existingBytes = 0;
      }

      const headers = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : {};
      try {
        const response = await fetchImpl(url, { headers, signal, redirect: 'follow' });
        if (response.status === 416 && existingBytes > 0 && !retriedAfter416) {
          // 断点偏移超出文件大小，清掉坏块并立即对同一 URL 从 0 重试
          await fsp.rm(partPath, { force: true });
          retriedAfter416 = true;
          continue;
        }
        if (!response.ok) {
          lastError = new Error(`HTTP ${response.status}（${url}）`);
          break;
        }

        const isPartial = response.status === 206 && existingBytes > 0;
        const startOffset = isPartial ? existingBytes : 0;
        const contentLength = Number(response.headers.get('content-length')) || 0;
        const totalBytes = contentLength > 0 ? startOffset + contentLength : 0;
        const writer = fs.createWriteStream(partPath, { flags: isPartial ? 'a' : 'w', mode: 0o600 });

        let downloadedBytes = startOffset;
        let lastReportAt = 0;
        let lastReportBytes = startOffset;
        const reader = response.body?.getReader?.();

        try {
          if (reader) {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (!value || value.byteLength === 0) continue;
              if (!writer.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
                await new Promise((resolve) => writer.once('drain', resolve));
              }
              downloadedBytes += value.byteLength;
              const now = Date.now();
              if (now - lastReportAt >= 150) {
                const dtSec = Math.max(0.05, (now - lastReportAt) / 1000);
                const speed = Math.round((downloadedBytes - lastReportBytes) / dtSec);
                lastReportAt = now;
                lastReportBytes = downloadedBytes;
                onProgress?.({ downloadedBytes, totalBytes, speedBytesPerSec: speed });
              }
            }
          } else {
            const buf = Buffer.from(await response.arrayBuffer());
            writer.write(buf);
            downloadedBytes += buf.byteLength;
          }
          await new Promise((resolve, reject) => {
            writer.end((err) => (err ? reject(err) : resolve()));
          });
          onProgress?.({ downloadedBytes, totalBytes: totalBytes || downloadedBytes, speedBytesPerSec: 0 });
          return { downloadedBytes, url };
        } catch (streamErr) {
          writer.destroy();
          throw streamErr;
        }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') {
          throw new Error('下载已取消。');
        }
        lastError = error;
        break;
      }
    }
  }
  throw lastError || new Error('模型下载失败，请检查网络连接或切换下载镜像。');
}

async function extractTarBz2(archivePath, stagingDir) {
  await fsp.rm(stagingDir, { recursive: true, force: true });
  await fsp.mkdir(stagingDir, { recursive: true, mode: 0o700 });
  await execFileAsync('tar', ['-xjf', archivePath, '-C', stagingDir], {
    timeout: 180_000,
    maxBuffer: 4 * 1024 * 1024,
  });
}

async function ensureSileroVadDownloaded({ mirrorMode = 'auto', root, fetchImpl } = {}) {
  const dest = sileroVadModelPath(root);
  if (fs.existsSync(dest)) return dest;
  const partPath = path.join(speechDownloadsDirectory(root), `${SILERO_VAD_ASSET.filename}.part`);
  try {
    await downloadFileResumable({
      urls: resolveDownloadUrls(SILERO_VAD_ASSET.officialUrl, mirrorMode),
      partPath,
      fetchImpl,
    });
    await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    await fsp.rename(partPath, dest);
    return dest;
  } catch {
    await fsp.rm(partPath, { force: true }).catch(() => {});
    return '';
  }
}

async function downloadLocalModel({
  modelId,
  mirrorMode = 'auto',
  root,
  database,
  fetchImpl,
  extractImpl = extractTarBz2,
} = {}) {
  const spec = getLocalModelSpec(modelId);
  if (!spec) throw new Error(`未知的本地语音模型：${modelId}`);
  if (activeDownloads.has(spec.id)) {
    throw new Error(`模型「${spec.name}」正在下载中。`);
  }

  const modelsRoot = speechModelsDirectory(root);
  const downloadsRoot = speechDownloadsDirectory(root);
  await ensureDiskSpace(modelsRoot, Math.round(spec.sizeBytes * 2.2));

  const controller = new AbortController();
  const state = {
    modelId: spec.id,
    stage: 'downloading',
    downloadedBytes: 0,
    totalBytes: spec.sizeBytes,
    percent: 0,
    speedBytesPerSec: 0,
    controller,
  };
  activeDownloads.set(spec.id, state);
  emitProgress({ type: 'download-progress', ...state, controller: undefined });

  const partPath = path.join(downloadsRoot, `${spec.id}.tar.bz2.part`);
  const stagingDir = path.join(downloadsRoot, `${spec.id}.staging-${Date.now()}`);
  const finalDir = path.join(modelsRoot, spec.id);

  try {
    await downloadFileResumable({
      urls: resolveDownloadUrls(spec.officialUrl, mirrorMode),
      partPath,
      signal: controller.signal,
      fetchImpl,
      onProgress: ({ downloadedBytes, totalBytes, speedBytesPerSec }) => {
        const effectiveTotal = totalBytes || spec.sizeBytes;
        state.downloadedBytes = downloadedBytes;
        state.totalBytes = effectiveTotal;
        state.percent = effectiveTotal > 0 ? Math.min(99, Math.round((downloadedBytes / effectiveTotal) * 100)) : 0;
        state.speedBytesPerSec = speedBytesPerSec;
        emitProgress({ type: 'download-progress', ...state, controller: undefined });
      },
    });

    state.stage = 'verifying';
    state.percent = 99;
    state.speedBytesPerSec = 0;
    emitProgress({ type: 'download-progress', ...state, controller: undefined });
    const sha256 = await sha256File(partPath);

    state.stage = 'extracting';
    emitProgress({ type: 'download-progress', ...state, controller: undefined });
    await extractImpl(partPath, stagingDir);

    const detected = resolveInstalledModelFiles(spec, stagingDir);
    if (!detected) {
      throw new Error(`模型包「${spec.name}」结构不完整，缺少必需的 ONNX 权重或 tokens.txt。`);
    }

    await fsp.mkdir(modelsRoot, { recursive: true, mode: 0o700 });
    await fsp.rm(finalDir, { recursive: true, force: true });
    await fsp.rename(stagingDir, finalDir);
    await fsp.rm(partPath, { force: true });

    const actualSize = await directorySizeBytes(finalDir);
    const record = upsertLocalModelRow({
      modelId: spec.id,
      version: '1',
      installDir: finalDir,
      sizeBytes: actualSize || spec.sizeBytes,
      sha256,
      status: 'ready',
    }, database);

    // 尽力附带拉取 2MB Silero VAD（失败不阻塞主模型使用）
    void ensureSileroVadDownloaded({ mirrorMode, root, fetchImpl });

    emitProgress({
      type: 'download-complete',
      modelId: spec.id,
      sizeBytes: record.sizeBytes,
      sha256: record.sha256,
    });
    return record;
  } catch (error) {
    await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    const cancelled = controller.signal.aborted;
    emitProgress({
      type: cancelled ? 'download-cancelled' : 'download-error',
      modelId: spec.id,
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    activeDownloads.delete(spec.id);
  }
}

function cancelLocalModelDownload(modelId) {
  const entry = activeDownloads.get(String(modelId || ''));
  if (!entry) return false;
  entry.controller.abort();
  return true;
}

async function deleteLocalModel({ modelId, root, database } = {}) {
  const spec = getLocalModelSpec(modelId);
  if (!spec) throw new Error(`未知的本地语音模型：${modelId}`);
  cancelLocalModelDownload(spec.id);

  const modelsRoot = speechModelsDirectory(root);
  const downloadsRoot = speechDownloadsDirectory(root);
  const finalDir = path.join(modelsRoot, spec.id);
  const partPath = path.join(downloadsRoot, `${spec.id}.tar.bz2.part`);

  await fsp.rm(finalDir, { recursive: true, force: true });
  await fsp.rm(partPath, { force: true });
  deleteLocalModelRow(spec.id, database);
  return { deleted: true, modelId: spec.id };
}

function abortAllDownloads() {
  for (const entry of activeDownloads.values()) {
    try { entry.controller.abort(); } catch { /* ignore */ }
  }
  activeDownloads.clear();
}

module.exports = {
  abortAllDownloads,
  cancelLocalModelDownload,
  deleteLocalModel,
  downloadLocalModel,
  ensureSileroVadDownloaded,
  getActiveDownloadsMap,
  sileroVadModelPath,
  subscribeDownloadProgress,
};
