'use strict';

/**
 * 语音听写语言清单、本地离线模型目录（sherpa-onnx）与云端预设。
 * 本地模型按所选语言动态评分并支持官方 GitHub Releases / 国内镜像双源下载。
 */

const fs = require('node:fs');
const path = require('node:path');

const SPEECH_LANGUAGES = Object.freeze([
  { id: 'auto', label: '自动检测', whisperCode: '', senseVoiceCode: 'auto' },
  { id: 'zh', label: '中文（普通话）', whisperCode: 'zh', senseVoiceCode: 'zh' },
  { id: 'zh-en', label: '中英混合', whisperCode: '', senseVoiceCode: 'auto' },
  { id: 'en', label: '英语', whisperCode: 'en', senseVoiceCode: 'en' },
  { id: 'ja', label: '日语', whisperCode: 'ja', senseVoiceCode: 'ja' },
  { id: 'ko', label: '韩语', whisperCode: 'ko', senseVoiceCode: 'ko' },
  { id: 'de', label: '德语', whisperCode: 'de', senseVoiceCode: 'auto' },
  { id: 'fr', label: '法语', whisperCode: 'fr', senseVoiceCode: 'auto' },
  { id: 'es', label: '西班牙语', whisperCode: 'es', senseVoiceCode: 'auto' },
]);

const CLOUD_SPEECH_MODEL_PRESETS = Object.freeze([
  { id: 'gpt-4o-mini-transcribe', label: 'gpt-4o-mini-transcribe', description: '速度快、成本低，适合日常高频听写' },
  { id: 'gpt-4o-transcribe', label: 'gpt-4o-transcribe', description: 'OpenAI 高精度转写，中英混说表现好' },
  { id: 'whisper-1', label: 'whisper-1', description: '经典 OpenAI Whisper 兼容接口' },
  { id: 'whisper-large-v3-turbo', label: 'whisper-large-v3-turbo', description: 'Groq / 自建 Faster-Whisper 极速模型' },
]);

const GITHUB_RELEASE_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const MIRROR_PREFIX = 'https://gh-proxy.com/';

const SILERO_VAD_ASSET = Object.freeze({
  id: '_vad',
  filename: 'silero_vad.onnx',
  officialUrl: `${GITHUB_RELEASE_BASE}/silero_vad.onnx`,
  sizeBytes: 2_300_000,
});

const EUROPEAN_LANGUAGES = new Set(['en', 'de', 'fr', 'es']);
const CJK_LANGUAGES = new Set(['zh', 'zh-en', 'ja', 'ko']);

const LOCAL_MODEL_SPECS = Object.freeze([
  {
    id: 'sensevoice',
    name: 'SenseVoice',
    description: '速度快，适用于中文、英文、日语和韩语。',
    sizeBytes: 240 * 1024 * 1024,
    sizeLabel: '240 MB',
    streaming: false,
    engineFamily: 'sensevoice',
    archiveName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2',
    officialUrl: `${GITHUB_RELEASE_BASE}/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2`,
    supportsLanguage: (lang) => lang === 'auto' || CJK_LANGUAGES.has(lang) || lang === 'en',
    score: (lang) => (CJK_LANGUAGES.has(lang) ? 'good' : 'fair'),
    recommended: (lang) => lang === 'zh' || lang === 'zh-en' || lang === 'auto',
  },
  {
    id: 'whisper-large-v3-turbo',
    name: 'Whisper Large v3 Turbo',
    description: '语言最多，约 100 种。没有 GPU 时较慢。',
    sizeBytes: 886 * 1024 * 1024,
    sizeLabel: '886 MB',
    streaming: false,
    engineFamily: 'whisper',
    archiveName: 'sherpa-onnx-whisper-turbo.tar.bz2',
    officialUrl: `${GITHUB_RELEASE_BASE}/sherpa-onnx-whisper-turbo.tar.bz2`,
    supportsLanguage: () => true,
    score: (lang) => (lang === 'zh' || lang === 'zh-en' ? 'great' : 'good'),
    recommended: (lang) => lang === 'auto' || lang === 'zh' || lang === 'zh-en' || lang === 'ja' || lang === 'ko',
  },
  {
    id: 'whisper-tiny',
    name: 'Whisper Tiny',
    description: '下载最小，适合快速试用本地听写。',
    sizeBytes: 112 * 1024 * 1024,
    sizeLabel: '112 MB',
    streaming: false,
    engineFamily: 'whisper',
    archiveName: 'sherpa-onnx-whisper-tiny.tar.bz2',
    officialUrl: `${GITHUB_RELEASE_BASE}/sherpa-onnx-whisper-tiny.tar.bz2`,
    supportsLanguage: () => true,
    score: () => 'poor',
    recommended: () => false,
  },
  {
    id: 'parakeet-tdt-v2',
    name: 'Parakeet TDT v2',
    description: '速度快，仅支持英语，英语最准确。',
    sizeBytes: 661 * 1024 * 1024,
    sizeLabel: '661 MB',
    streaming: false,
    engineFamily: 'parakeet',
    archiveName: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2',
    officialUrl: `${GITHUB_RELEASE_BASE}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2`,
    supportsLanguage: (lang) => lang === 'en',
    score: (lang) => (lang === 'en' ? 'great' : 'unsupported'),
    recommended: (lang) => lang === 'en',
  },
  {
    id: 'parakeet-tdt-v3',
    name: 'Parakeet TDT v3',
    description: '速度快，支持 25 种欧洲语言。',
    sizeBytes: 670 * 1024 * 1024,
    sizeLabel: '670 MB',
    streaming: false,
    engineFamily: 'parakeet',
    archiveName: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2',
    officialUrl: `${GITHUB_RELEASE_BASE}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`,
    supportsLanguage: (lang) => EUROPEAN_LANGUAGES.has(lang),
    score: (lang) => (EUROPEAN_LANGUAGES.has(lang) ? 'good' : 'unsupported'),
    recommended: (lang) => lang === 'de' || lang === 'fr' || lang === 'es',
  },
]);

let runtimeAvailableCache = false;

function isLocalRuntimeAvailable() {
  if (runtimeAvailableCache) return true;
  try {
    require.resolve('sherpa-onnx-node');
    runtimeAvailableCache = true;
    return true;
  } catch {
    return false;
  }
}

function getLocalModelSpec(modelId) {
  return LOCAL_MODEL_SPECS.find((item) => item.id === modelId) || null;
}

function resolveDownloadUrls(officialUrl, mirrorMode = 'auto') {
  const mirrorUrl = `${MIRROR_PREFIX}${officialUrl}`;
  if (mirrorMode === 'official') return [officialUrl];
  if (mirrorMode === 'hf-mirror') return [mirrorUrl, officialUrl];
  return [officialUrl, mirrorUrl];
}

function walkFiles(dir, maxDepth = 3, depth = 0) {
  if (depth > maxDepth) return [];
  const results = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile()) results.push(full);
    else if (entry.isDirectory()) results.push(...walkFiles(full, maxDepth, depth + 1));
  }
  return results;
}

/** 在解压后的模型目录中定位 ONNX 权重与 tokens.txt，兼容顶层或嵌套目录结构。 */
function resolveInstalledModelFiles(modelSpec, modelDir) {
  if (!modelSpec || !modelDir || !fs.existsSync(modelDir)) return null;
  const files = walkFiles(modelDir, 3);
  const byName = (regex) => files.find((f) => regex.test(path.basename(f)));
  const tokens = byName(/tokens\.txt$/i);
  if (!tokens) return null;

  if (modelSpec.engineFamily === 'sensevoice') {
    const model = byName(/model\.int8\.onnx$/i) || byName(/model\.onnx$/i);
    return model ? { family: 'sensevoice', model, tokens } : null;
  }

  if (modelSpec.engineFamily === 'whisper') {
    const encoder = byName(/encoder\.int8\.onnx$/i) || byName(/encoder\.onnx$/i);
    const decoder = byName(/decoder\.int8\.onnx$/i) || byName(/decoder\.onnx$/i);
    return encoder && decoder ? { family: 'whisper', encoder, decoder, tokens } : null;
  }

  if (modelSpec.engineFamily === 'parakeet') {
    const encoder = byName(/encoder\.int8\.onnx$/i) || byName(/encoder\.onnx$/i);
    const decoder = byName(/decoder\.int8\.onnx$/i) || byName(/decoder\.onnx$/i);
    const joiner = byName(/joiner\.int8\.onnx$/i) || byName(/joiner\.onnx$/i);
    return encoder && decoder && joiner ? { family: 'parakeet', encoder, decoder, joiner, tokens } : null;
  }

  return null;
}

function normalizeLanguage(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  return SPEECH_LANGUAGES.some((item) => item.id === clean) ? clean : 'auto';
}

function whisperLanguageCode(language) {
  const found = SPEECH_LANGUAGES.find((item) => item.id === normalizeLanguage(language));
  return found?.whisperCode || '';
}

function senseVoiceLanguageCode(language) {
  const found = SPEECH_LANGUAGES.find((item) => item.id === normalizeLanguage(language));
  return found?.senseVoiceCode || 'auto';
}

function listLocalModelCatalog({ language = 'auto', installedMap = new Map(), activeDownloads = new Map() } = {}) {
  const lang = normalizeLanguage(language);
  const runtimeReady = isLocalRuntimeAvailable();
  return LOCAL_MODEL_SPECS.map((spec) => {
    const installed = installedMap.get(spec.id) || null;
    const download = activeDownloads.get(spec.id) || null;
    const supported = spec.supportsLanguage(lang);
    const filesValid = Boolean(installed && installed.status === 'ready' && resolveInstalledModelFiles(spec, installed.installDir));
    return {
      id: spec.id,
      name: spec.name,
      description: spec.description,
      sizeBytes: installed?.sizeBytes || spec.sizeBytes,
      sizeLabel: spec.sizeLabel,
      streaming: spec.streaming,
      engineFamily: spec.engineFamily,
      supported,
      quality: supported ? spec.score(lang) : 'unsupported',
      recommended: supported && spec.recommended(lang),
      runtimeReady,
      installed: filesValid,
      status: download ? download.stage : (filesValid ? 'ready' : 'not_installed'),
      downloadProgress: download ? {
        stage: download.stage,
        downloadedBytes: download.downloadedBytes,
        totalBytes: download.totalBytes,
        percent: download.percent,
        speedBytesPerSec: download.speedBytesPerSec,
      } : null,
    };
  });
}

module.exports = {
  CLOUD_SPEECH_MODEL_PRESETS,
  LOCAL_MODEL_SPECS,
  SILERO_VAD_ASSET,
  SPEECH_LANGUAGES,
  getLocalModelSpec,
  isLocalRuntimeAvailable,
  listLocalModelCatalog,
  normalizeLanguage,
  resolveDownloadUrls,
  resolveInstalledModelFiles,
  senseVoiceLanguageCode,
  whisperLanguageCode,
};
