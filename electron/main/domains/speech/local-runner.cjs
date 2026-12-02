'use strict';

/**
 * 本地离线推理子进程守护管理器。
 *
 * 核心治理能力：
 *  - 子进程隔离（ELECTRON_RUN_AS_NODE=1 + serialization: 'advanced' 零 Base64 二进制传输）：
 *    崩溃不波及主进程与 Pi Durable，且音频直传无 33% 编码膨胀。
 *  - 首句并行预热 + 加载去重：开口说话瞬间并行加载模型，避免松手后再干等冷启动。
 *  - GPU/CPU 自动熔断降级：macOS CoreML 异常自动切换 CPU 重试当前内存音频（不丢话），
 *    连续失败 2 次自动关闭 useGpu 并通知设置层。
 *  - 空闲自动卸载 & 系统休眠释放：达到 keepLoadedMinutes 或 powerMonitor.suspend 时
 *    终止 worker，100% 归还系统内存。
 */

const path = require('node:path');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const {
  getLocalModelSpec,
  resolveInstalledModelFiles,
  senseVoiceLanguageCode,
  whisperLanguageCode,
} = require('./catalog.cjs');
const { sileroVadModelPath } = require('./model-manager.cjs');
const { listLocalModelRows, touchLocalModelUsed } = require('./store.cjs');

const WORKER_ENTRY = path.join(__dirname, 'local-worker.cjs');
const LOAD_TIMEOUT_MS = 30_000;
const GPU_LOAD_TIMEOUT_MS = 10_000;
const TRANSCRIBE_TIMEOUT_MS = 90_000;

let worker = null;
let loadedKey = '';
let loadingKey = '';
let loadingPromise = null;
let idleTimer = null;
let suspendHookInstalled = false;
let consecutiveGpuFailures = 0;
const pendingRequests = new Map();

function clearIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function rejectAllPending(reason) {
  for (const [id, entry] of pendingRequests) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pendingRequests.delete(id);
  }
}

function killWorker() {
  clearIdleTimer();
  const current = worker;
  worker = null;
  loadedKey = '';
  loadingKey = '';
  loadingPromise = null;
  if (current) {
    current.removeAllListeners();
    try { current.kill('SIGTERM'); } catch { /* ignore */ }
  }
  rejectAllPending('本地语音推理进程已停止。');
}

function installSuspendHook() {
  if (suspendHookInstalled) return;
  suspendHookInstalled = true;
  try {
    const { powerMonitor } = require('electron');
    if (typeof powerMonitor?.on === 'function') {
      powerMonitor.on('suspend', () => {
        killWorker();
      });
    }
  } catch {
    // 非 Electron 单元测试环境忽略
  }
}

function ensureWorker() {
  installSuspendHook();
  if (worker && worker.connected && !worker.killed) return worker;

  const child = fork(WORKER_ENTRY, [], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    serialization: 'advanced',
  });
  let stderrTail = '';
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + String(chunk)).slice(-1000);
  });
  child.on('message', (msg) => {
    const entry = pendingRequests.get(msg?.id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingRequests.delete(msg.id);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(msg.error || '本地语音推理失败。'));
  });
  child.on('exit', (code, signal) => {
    if (worker === child) {
      worker = null;
      loadedKey = '';
      loadingKey = '';
      loadingPromise = null;
    }
    clearIdleTimer();
    const detail = signal ? `信号 ${signal}` : `退出码 ${code}`;
    rejectAllPending(`本地语音推理进程异常退出（${detail}）${stderrTail ? `：${stderrTail.trim().slice(-160)}` : ''}`);
  });
  worker = child;
  return child;
}

function sendWorkerRequest(type, payload, timeoutMs) {
  const child = ensureWorker();
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      killWorker();
      reject(new Error('本地语音推理超时。'));
    }, timeoutMs);
    pendingRequests.set(id, { resolve, reject, timer });
    try {
      child.send({ id, type, payload });
    } catch (error) {
      clearTimeout(timer);
      pendingRequests.delete(id);
      reject(error);
    }
  });
}

function scheduleIdleUnload(keepLoadedMinutes) {
  clearIdleTimer();
  const minutes = Number(keepLoadedMinutes);
  if (minutes === -1) return; // 始终保持
  if (minutes === 0) {
    killWorker();
    return;
  }
  const delayMs = Math.max(1, minutes || 15) * 60 * 1000;
  idleTimer = setTimeout(() => {
    killWorker();
  }, delayMs);
  idleTimer.unref?.();
}

function isQuantizedInt8Files(files) {
  if (!files || typeof files !== 'object') return false;
  const candidates = [files.model, files.encoder, files.decoder, files.joiner].filter(Boolean);
  return candidates.some((filePath) => /\.int8\.onnx$/i.test(String(filePath)));
}

function preferredProvider({ useGpu, files } = {}) {
  if (!useGpu) return 'cpu';
  // ONNX Runtime CoreML EP 对动态长度 INT8 量化语音图（SenseVoice / Whisper / Parakeet int8）存在严重图编译阻塞；
  // 多线程 CPU（Apple Silicon NEON/AMX）在实测中可稳定达到 20x~28x 实时，直接走 CPU 避免 45s 级卡死。
  if (isQuantizedInt8Files(files)) return 'cpu';
  if (process.platform === 'darwin') return 'coreml';
  return 'cpu';
}

function resolveModelLanguageParam(spec, language) {
  if (spec.engineFamily === 'sensevoice') return senseVoiceLanguageCode(language);
  if (spec.engineFamily === 'whisper') return whisperLanguageCode(language);
  return '';
}

async function ensureModelLoaded({ spec, files, language, provider, root }) {
  const key = `${spec.id}|${files.tokens}|${language}|${provider}`;
  if (loadedKey === key && worker?.connected) return;
  if (loadingPromise && loadingKey === key) {
    await loadingPromise;
    return;
  }
  loadingKey = key;
  const loadTimeout = provider === 'cpu' ? LOAD_TIMEOUT_MS : GPU_LOAD_TIMEOUT_MS;
  const promise = sendWorkerRequest('load', {
    modelId: spec.id,
    files,
    language,
    provider,
    vadModelPath: sileroVadModelPath(root),
  }, loadTimeout).then(() => {
    loadedKey = key;
  }).finally(() => {
    if (loadingPromise === promise) {
      loadingPromise = null;
      loadingKey = '';
    }
  });
  loadingPromise = promise;
  await promise;
}

async function runWithProvider({ spec, files, language, provider, pcmBuffer, sampleRate, root }) {
  await ensureModelLoaded({ spec, files, language, provider, root });
  return sendWorkerRequest('transcribe', {
    pcmBuffer,
    sampleRate,
  }, TRANSCRIBE_TIMEOUT_MS);
}

/** 录音开始时异步预热模型，与说话时间重叠以消除首句冷启动等待。 */
function prewarmLocalModel({
  modelId,
  language = 'auto',
  useGpu = true,
  keepLoadedMinutes = 15,
  root,
  database,
} = {}) {
  const spec = getLocalModelSpec(modelId);
  if (!spec) return;
  const row = listLocalModelRows(database).get(spec.id);
  const files = row ? resolveInstalledModelFiles(spec, row.installDir) : null;
  if (!row || row.status !== 'ready' || !files) return;

  const langParam = resolveModelLanguageParam(spec, language);
  const provider = preferredProvider({ useGpu, files });
  void ensureModelLoaded({ spec, files, language: langParam, provider, root })
    .then(() => {
      if (Number(keepLoadedMinutes) > 0) {
        scheduleIdleUnload(keepLoadedMinutes);
      }
    })
    .catch(() => {
      // 预热失败静默忽略，实际转写时走完整的 GPU->CPU 降级逻辑
    });
}

async function transcribeWithLocal({
  pcmBuffer,
  sampleRate = 16_000,
  modelId,
  language = 'auto',
  useGpu = true,
  keepLoadedMinutes = 15,
  root,
  database,
  onGpuAutoDisabled,
} = {}) {
  const spec = getLocalModelSpec(modelId);
  if (!spec) throw new Error('尚未选择有效的本地语音模型，请先在「设置 → 语音」中下载并启用。');

  const row = listLocalModelRows(database).get(spec.id);
  const files = row ? resolveInstalledModelFiles(spec, row.installDir) : null;
  if (!row || row.status !== 'ready' || !files) {
    throw new Error(`本地语音模型「${spec.name}」尚未下载完成，请先在「设置 → 语音」中下载。`);
  }

  const langParam = resolveModelLanguageParam(spec, language);
  const firstProvider = preferredProvider({ useGpu, files });

  try {
    const result = await runWithProvider({
      spec,
      files,
      language: langParam,
      provider: firstProvider,
      pcmBuffer,
      sampleRate,
      root,
    });
    if (firstProvider !== 'cpu') consecutiveGpuFailures = 0;
    touchLocalModelUsed(spec.id, database);
    scheduleIdleUnload(keepLoadedMinutes);
    return {
      text: String(result?.text || '').trim(),
      language: String(result?.language || ''),
      providerUsed: firstProvider,
      gpuFallback: false,
    };
  } catch (error) {
    // GPU 模式异常：立即自动降级 CPU 重试当前内存中的音频，不丢用户的话
    if (firstProvider !== 'cpu') {
      consecutiveGpuFailures += 1;
      killWorker();
      if (consecutiveGpuFailures >= 2) {
        onGpuAutoDisabled?.();
      }
      const fallbackResult = await runWithProvider({
        spec,
        files,
        language: langParam,
        provider: 'cpu',
        pcmBuffer,
        sampleRate,
        root,
      });
      touchLocalModelUsed(spec.id, database);
      scheduleIdleUnload(keepLoadedMinutes);
      return {
        text: String(fallbackResult?.text || '').trim(),
        language: String(fallbackResult?.language || ''),
        providerUsed: 'cpu',
        gpuFallback: true,
      };
    }
    throw error;
  }
}

function unloadLocalModel() {
  killWorker();
}

function stopLocalRunner() {
  killWorker();
}

module.exports = {
  preferredProvider,
  prewarmLocalModel,
  stopLocalRunner,
  transcribeWithLocal,
  unloadLocalModel,
};
