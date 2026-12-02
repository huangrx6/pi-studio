'use strict';

/**
 * 语音听写领域总协调器。
 *
 * 职责：
 *  1. 维护全局唯一活跃听写会话（防止多窗口同时抢麦）与纯内存 PCM 缓冲（绝不落盘）
 *  2. 串联：PCM 能量门控 -> 双轨引擎（本地 sherpa-onnx 隔离推理 / 云端 OpenAI 兼容 STT）
 *     -> 四段开发者后处理 -> 可选 AI 纯文本整理
 *  3. 管理本地模型下载/取消/删除与工作区词表导出/术语推荐
 */

const { randomUUID } = require('node:crypto');
const {
  CLOUD_SPEECH_MODEL_PRESETS,
  SPEECH_LANGUAGES,
  getLocalModelSpec,
  isLocalRuntimeAvailable,
  listLocalModelCatalog,
  resolveInstalledModelFiles,
} = require('./catalog.cjs');
const {
  addVocabularyEntry,
  deleteVocabularyEntry,
  effectiveVocabulary,
  exportWorkspaceVocabularyToProject,
  getSpeechSettings,
  listLocalModelRows,
  listVocabulary,
  saveSpeechSettings,
  suggestWorkspaceTerms,
  updateVocabularyEntry,
} = require('./store.cjs');
const { analyzePcm16 } = require('./wav.cjs');
const { buildAsrPrompt, extractRepoHints, postProcessTranscript } = require('./post-process.cjs');
const { cleanupTranscriptText } = require('./ai-cleanup.cjs');
const { listCloudSpeechProviders, testCloudSpeechConnection, transcribeWithCloud } = require('./cloud-transcriber.cjs');
const {
  abortAllDownloads,
  cancelLocalModelDownload,
  deleteLocalModel,
  downloadLocalModel,
  getActiveDownloadsMap,
  subscribeDownloadProgress,
} = require('./model-manager.cjs');
const { prewarmLocalModel, stopLocalRunner, transcribeWithLocal, unloadLocalModel } = require('./local-runner.cjs');
const {
  getMicrophonePermissionStatus,
  openMicrophonePrivacySettings,
  requestMicrophonePermission,
} = require('./permissions.cjs');

const MAX_SESSION_DURATION_MS = 10 * 60 * 1000; // 10 分钟硬上限
const SESSION_WATCHDOG_MS = MAX_SESSION_DURATION_MS + 30_000;
const MAX_PCM_BYTES = 16_000 * 2 * (MAX_SESSION_DURATION_MS / 1000); // ~19.2 MB
const RECENT_HISTORY_LIMIT = 5;

let activeSession = null;
let activeSessionWatchdog = null;
let activeCleanupController = null;
const recentHistory = [];
const runtimeEventListeners = new Set();

function subscribeSpeechRuntimeEvents(listener) {
  runtimeEventListeners.add(listener);
  return () => { runtimeEventListeners.delete(listener); };
}

function emitRuntimeEvent(payload) {
  for (const listener of runtimeEventListeners) {
    try { listener(payload); } catch { /* ignore */ }
  }
}

function clearSessionWatchdog() {
  if (activeSessionWatchdog) {
    clearTimeout(activeSessionWatchdog);
    activeSessionWatchdog = null;
  }
}

function clearSessionBuffers(session) {
  if (!session) return;
  for (const chunk of session.chunks) {
    if (Buffer.isBuffer(chunk)) chunk.fill(0);
  }
  session.chunks = [];
  session.totalBytes = 0;
}

function recordRecentHistory(entry) {
  recentHistory.unshift(entry);
  if (recentHistory.length > RECENT_HISTORY_LIMIT) {
    recentHistory.length = RECENT_HISTORY_LIMIT;
  }
}

async function getSpeechState({ workspacePath = '' } = {}) {
  const settings = getSpeechSettings();
  const installedMap = listLocalModelRows();
  const [cloudProviders, vocabulary] = await Promise.all([
    listCloudSpeechProviders(),
    Promise.resolve(listVocabulary({ workspacePath })),
  ]);
  const permission = getMicrophonePermissionStatus();
  const localModels = listLocalModelCatalog({
    language: settings.language,
    installedMap,
    activeDownloads: getActiveDownloadsMap(),
  });
  const localDiskUsageBytes = localModels
    .filter((m) => m.installed)
    .reduce((sum, m) => sum + (Number(m.sizeBytes) || 0), 0);

  const activeCloudReady = settings.engine === 'cloud'
    && Boolean(settings.cloudProviderId)
    && cloudProviders.some((p) => p.id === settings.cloudProviderId && p.ready);
  const activeLocalReady = settings.engine === 'local'
    && Boolean(settings.localModelId)
    && localModels.some((m) => m.id === settings.localModelId && m.installed && m.runtimeReady);

  return {
    settings,
    ready: activeCloudReady || activeLocalReady,
    activeSessionId: activeSession?.id || null,
    permission,
    languages: SPEECH_LANGUAGES,
    localModels,
    localRuntimeAvailable: isLocalRuntimeAvailable(),
    localDiskUsageBytes,
    cloudProviders,
    cloudModelPresets: CLOUD_SPEECH_MODEL_PRESETS,
    vocabulary,
    suggestedTerms: suggestWorkspaceTerms(workspacePath),
    repoHints: extractRepoHints(workspacePath),
    recentHistory: recentHistory.slice(0, RECENT_HISTORY_LIMIT),
  };
}

function startSpeechSession({ workspacePath = '', sampleRate = 16_000, ownerWindowId = 0 } = {}) {
  const settings = getSpeechSettings();
  if (!settings.enabled) {
    throw new Error('语音听写尚未开启，请先在「设置 → 语音」中启用。');
  }
  if (settings.engine === 'local') {
    if (!isLocalRuntimeAvailable()) {
      throw new Error('当前环境缺少本地语音推理运行时（sherpa-onnx-node），请切换至云端模型。');
    }
    const spec = getLocalModelSpec(settings.localModelId);
    const row = spec ? listLocalModelRows().get(spec.id) : null;
    if (!spec || !row || row.status !== 'ready' || !resolveInstalledModelFiles(spec, row.installDir)) {
      throw new Error('请先在「设置 → 语音」下载并启用一个本地语音模型。');
    }
  } else if (!settings.cloudProviderId) {
    throw new Error('尚未选择云端语音服务来源，请先在「设置 → 语音」中配置。');
  }

  if (activeSession) {
    clearSessionWatchdog();
    clearSessionBuffers(activeSession);
    activeSession = null;
  }

  const session = {
    id: randomUUID(),
    workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
    sampleRate: Number.isFinite(Number(sampleRate)) && Number(sampleRate) >= 8000 && Number(sampleRate) <= 48000
      ? Math.round(Number(sampleRate))
      : 16_000,
    ownerWindowId: Number(ownerWindowId) || 0,
    startedAt: Date.now(),
    chunks: [],
    totalBytes: 0,
    capped: false,
  };
  activeSession = session;
  activeSessionWatchdog = setTimeout(() => {
    if (activeSession?.id === session.id) {
      clearSessionBuffers(activeSession);
      activeSession = null;
    }
    activeSessionWatchdog = null;
  }, SESSION_WATCHDOG_MS);
  activeSessionWatchdog.unref?.();

  // 本地模式开口瞬间并行预热模型，避免用户说完再等待冷启动
  if (settings.engine === 'local') {
    prewarmLocalModel({
      modelId: settings.localModelId,
      language: settings.language,
      useGpu: settings.useGpu,
      keepLoadedMinutes: settings.keepLoadedMinutes,
    });
  }

  return {
    sessionId: session.id,
    maxDurationMs: MAX_SESSION_DURATION_MS,
    silenceTimeoutSec: settings.silenceTimeoutSec,
  };
}

function appendSpeechAudioChunk({ sessionId, chunk }) {
  if (!activeSession || activeSession.id !== sessionId) {
    return { accepted: false, capped: false, totalBytes: 0 };
  }
  const buf = Buffer.isBuffer(chunk)
    ? chunk
    : ArrayBuffer.isView(chunk)
      ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      : chunk instanceof ArrayBuffer
        ? Buffer.from(chunk)
        : null;
  if (!buf || buf.length === 0) {
    return { accepted: true, capped: activeSession.capped, totalBytes: activeSession.totalBytes };
  }
  if (activeSession.totalBytes + buf.length > MAX_PCM_BYTES) {
    activeSession.capped = true;
    return { accepted: false, capped: true, totalBytes: activeSession.totalBytes };
  }
  activeSession.chunks.push(Buffer.from(buf));
  activeSession.totalBytes += buf.length;
  return { accepted: true, capped: false, totalBytes: activeSession.totalBytes };
}

function cancelSpeechSession({ sessionId } = {}) {
  if (!activeSession) return { cancelled: false };
  if (sessionId && activeSession.id !== sessionId) return { cancelled: false };
  clearSessionWatchdog();
  clearSessionBuffers(activeSession);
  activeSession = null;
  return { cancelled: true };
}

async function finishSpeechSession({ sessionId, skipAiCleanup = false } = {}) {
  if (!activeSession || activeSession.id !== sessionId) {
    throw new Error('听写会话已结束或不存在。');
  }
  const session = activeSession;
  activeSession = null;
  clearSessionWatchdog();

  const pcmBuffer = session.chunks.length > 0 ? Buffer.concat(session.chunks) : Buffer.alloc(0);
  clearSessionBuffers(session);

  try {
    const analysis = analyzePcm16(pcmBuffer, session.sampleRate);
    if (analysis.durationMs < 200 || analysis.activeSpeechMs < 100) {
      return {
        empty: true,
        reason: 'no_speech',
        text: '',
        rawText: '',
        postProcessedText: '',
        aiCleaned: false,
        durationMs: analysis.durationMs,
      };
    }

    const settings = getSpeechSettings();
    const vocab = effectiveVocabulary(session.workspacePath);
    const repoHints = extractRepoHints(session.workspacePath);
    const prompt = buildAsrPrompt({
      vocabulary: vocab,
      repoHints,
      useRepoNameHint: settings.useRepoNameHint,
    });

    let transcribed;
    if (settings.engine === 'local') {
      transcribed = await transcribeWithLocal({
        pcmBuffer,
        sampleRate: session.sampleRate,
        modelId: settings.localModelId,
        language: settings.language,
        useGpu: settings.useGpu,
        keepLoadedMinutes: settings.keepLoadedMinutes,
        onGpuAutoDisabled: () => {
          saveSpeechSettings({ useGpu: false });
        },
      });
    } else {
      transcribed = await transcribeWithCloud({
        pcmBuffer,
        sampleRate: session.sampleRate,
        providerId: settings.cloudProviderId,
        modelId: settings.cloudModelId,
        language: settings.language,
        prompt,
      });
    }

    const processed = postProcessTranscript({
      rawText: transcribed.text,
      activeSpeechMs: analysis.activeSpeechMs,
      removeFillers: settings.removeFillers,
      vocabulary: vocab,
    });

    if (!processed.text) {
      return {
        empty: true,
        reason: processed.filteredHallucination ? 'filtered_hallucination' : 'no_speech',
        text: '',
        rawText: processed.rawText,
        postProcessedText: '',
        aiCleaned: false,
        durationMs: analysis.durationMs,
      };
    }

    let finalText = processed.text;
    let aiCleaned = false;
    let aiFallbackReason = '';

    if (settings.aiCleanupEnabled && !skipAiCleanup) {
      const cleanupController = new AbortController();
      activeCleanupController = cleanupController;
      emitRuntimeEvent({ type: 'session-phase', sessionId: session.id, phase: 'cleaning' });
      try {
        const cleaned = await cleanupTranscriptText({
          text: processed.text,
          style: settings.aiCleanupStyle,
          terms: vocab.map((item) => item.term),
          modelRef: settings.aiCleanupModelRef,
          signal: cleanupController.signal,
        });
        finalText = cleaned.text || processed.text;
        aiCleaned = cleaned.applied;
        aiFallbackReason = cleaned.fallbackReason;
      } finally {
        if (activeCleanupController === cleanupController) {
          activeCleanupController = null;
        }
      }
    }

    const result = {
      id: randomUUID(),
      empty: false,
      reason: '',
      text: finalText,
      rawText: processed.rawText,
      postProcessedText: processed.text,
      aiCleaned,
      aiFallbackReason,
      replacements: processed.replacements,
      durationMs: analysis.durationMs,
      createdAt: Date.now(),
    };
    recordRecentHistory(result);
    return result;
  } finally {
    if (Buffer.isBuffer(pcmBuffer)) pcmBuffer.fill(0);
  }
}

async function downloadLocalSpeechModel({ modelId, workspacePath = '' } = {}) {
  const settings = getSpeechSettings();
  await downloadLocalModel({
    modelId,
    mirrorMode: settings.downloadMirror,
  });
  // 下载首个模型后自动选中为当前本地模型，降低配置步数
  if (!settings.localModelId) {
    saveSpeechSettings({ localModelId: modelId });
  }
  return getSpeechState({ workspacePath });
}

function cancelLocalSpeechModelDownload({ modelId } = {}) {
  return { cancelled: cancelLocalModelDownload(modelId) };
}

async function deleteLocalSpeechModel({ modelId, workspacePath = '' } = {}) {
  const settings = getSpeechSettings();
  if (settings.localModelId === modelId) {
    unloadLocalModel();
  }
  await deleteLocalModel({ modelId });
  if (settings.localModelId === modelId) {
    const remaining = Array.from(listLocalModelRows().values()).find((row) => row.status === 'ready');
    saveSpeechSettings({ localModelId: remaining?.modelId || '' });
  }
  return getSpeechState({ workspacePath });
}

function skipActiveSpeechCleanup() {
  if (!activeCleanupController) return { skipped: false };
  activeCleanupController.abort();
  activeCleanupController = null;
  return { skipped: true };
}

function stopSpeechRuntime() {
  if (activeCleanupController) {
    activeCleanupController.abort();
    activeCleanupController = null;
  }
  clearSessionWatchdog();
  abortAllDownloads();
  stopLocalRunner();
  if (activeSession) {
    clearSessionBuffers(activeSession);
    activeSession = null;
  }
  recentHistory.length = 0;
}

module.exports = {
  addVocabularyEntry,
  appendSpeechAudioChunk,
  cancelLocalSpeechModelDownload,
  cancelSpeechSession,
  deleteLocalSpeechModel,
  deleteVocabularyEntry,
  downloadLocalSpeechModel,
  exportWorkspaceVocabularyToProject,
  finishSpeechSession,
  getMicrophonePermissionStatus,
  getSpeechSettings,
  getSpeechState,
  openMicrophonePrivacySettings,
  requestMicrophonePermission,
  saveSpeechSettings,
  skipActiveSpeechCleanup,
  startSpeechSession,
  stopSpeechRuntime,
  subscribeDownloadProgress,
  subscribeSpeechRuntimeEvents,
  testCloudSpeechConnection,
  unloadLocalModel,
  updateVocabularyEntry,
};
