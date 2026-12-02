'use strict';

/**
 * 云端语音转写适配器（OpenAI 兼容 /audio/transcriptions）。
 * 复用 Studio 现有 Provider 配置、safeStorage 凭据与 http-fetch 代理通道；
 * 凭据严格留在主进程，绝不透传渲染进程或写入日志。
 */

const { systemFetch } = require('../../core/http-fetch.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getStudioModelsRuntime } = require('../models/studio-models.cjs');
const { providerBaseUrl, resolveProviderApiKey } = require('../models/models.cjs');
const { whisperLanguageCode } = require('./catalog.cjs');
const { createSilentWav, encodePcm16ToWav } = require('./wav.cjs');

const DEFAULT_TRANSCRIBE_TIMEOUT_MS = 45_000;
const TEST_TIMEOUT_MS = 12_000;

function isOpenAiCompatibleProvider(provider) {
  if (!provider) return false;
  const api = String(provider.api || '').toLowerCase();
  const id = String(provider.id || '').toLowerCase();
  if (api.includes('openai')) return true;
  if (id.includes('openai') || id.includes('groq') || id.includes('deepinfra') || id.includes('together') || id.includes('siliconflow')) {
    return true;
  }
  return Boolean(provider.baseUrl);
}

function resolveTranscriptionEndpoint(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/u, '');
  if (!trimmed) return '';
  if (/\/audio\/transcriptions$/i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/u, '');
    if (!pathname) return `${trimmed}/v1/audio/transcriptions`;
  } catch {
    // 非法 URL 走下方默认拼接并在请求时报错
  }
  return `${trimmed}/audio/transcriptions`;
}

async function listCloudSpeechProviders() {
  const db = getStudioDatabase();
  const runtime = await getStudioModelsRuntime().catch(() => null);
  const providers = db.listProviders().filter((p) => p && p.enabled && isOpenAiCompatibleProvider(p));

  const results = [];
  for (const provider of providers) {
    const runtimeProvider = runtime?.models?.getProvider?.(provider.id);
    const baseUrl = provider.baseUrl || providerBaseUrl(runtimeProvider) || '';
    const apiKey = await resolveProviderApiKey(provider.id).catch(() => '');
    const isLocalEndpoint = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?/i.test(baseUrl);
    results.push({
      id: provider.id,
      name: provider.name || provider.id,
      baseUrl,
      hasApiKey: Boolean(apiKey),
      ready: Boolean(baseUrl && (apiKey || isLocalEndpoint)),
      isLocalEndpoint,
      api: provider.api || '',
    });
  }
  return results;
}

async function resolveCloudProviderCredentials(providerId) {
  const cleanId = String(providerId || '').trim();
  if (!cleanId) throw new Error('请先在「设置 → 语音」中选择一个云端语音服务来源。');

  const db = getStudioDatabase();
  const provider = db.getProvider(cleanId);
  if (!provider || !provider.enabled) {
    throw new Error(`所选语音服务来源「${cleanId}」不可用或已停用。`);
  }
  const runtime = await getStudioModelsRuntime().catch(() => null);
  const runtimeProvider = runtime?.models?.getProvider?.(provider.id);
  const baseUrl = provider.baseUrl || providerBaseUrl(runtimeProvider) || '';
  const endpoint = resolveTranscriptionEndpoint(baseUrl);
  if (!endpoint) {
    throw new Error(`语音服务来源「${provider.name || provider.id}」缺少有效的接口地址。`);
  }
  const apiKey = await resolveProviderApiKey(provider.id).catch(() => '');
  const isLocalEndpoint = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?/i.test(baseUrl);
  if (!apiKey && !isLocalEndpoint) {
    throw new Error(`请先在「设置 → 模型配置」中为「${provider.name || provider.id}」填写 API Key。`);
  }
  return { endpoint, apiKey, providerName: provider.name || provider.id };
}

function friendlyHttpError(status, detail, providerName) {
  if (status === 401 || status === 403) return `${providerName} 鉴权失败（HTTP ${status}），请检查 API Key 权限。`;
  if (status === 404) return `${providerName} 不支持 /audio/transcriptions 转写接口或模型不存在（HTTP 404）。`;
  if (status === 429) return `${providerName} 请求过于频繁或额度不足（HTTP 429）。`;
  if (status >= 500) return `${providerName} 服务暂时不可用（HTTP ${status}）。`;
  return detail ? `${providerName} 转写失败（HTTP ${status}）：${detail}` : `${providerName} 转写失败（HTTP ${status}）。`;
}

async function postAudioTranscription({
  wavBuffer,
  endpoint,
  apiKey,
  providerName,
  modelId,
  language = 'auto',
  prompt = '',
  timeoutMs = DEFAULT_TRANSCRIBE_TIMEOUT_MS,
  fetchImpl = systemFetch,
}) {
  const form = new FormData();
  const blob = new Blob([wavBuffer], { type: 'audio/wav' });
  form.append('file', blob, 'dictation.wav');
  form.append('model', String(modelId || 'gpt-4o-mini-transcribe').trim());
  form.append('response_format', 'json');
  const langCode = whisperLanguageCode(language);
  if (langCode) form.append('language', langCode);
  if (prompt) form.append('prompt', prompt);

  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    });
    const rawBody = await response.text();
    let parsed = null;
    try {
      parsed = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const detail = parsed?.error?.message || parsed?.message || rawBody.slice(0, 160);
      throw new Error(friendlyHttpError(response.status, detail, providerName));
    }
    const text = typeof parsed?.text === 'string'
      ? parsed.text
      : (typeof rawBody === 'string' ? rawBody : '');
    return {
      text: text.trim(),
      language: typeof parsed?.language === 'string' ? parsed.language : '',
    };
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`${providerName} 语音转写请求超时，请检查网络连接或代理配置。`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeWithCloud({
  pcmBuffer,
  sampleRate = 16_000,
  providerId,
  modelId,
  language = 'auto',
  prompt = '',
  fetchImpl,
}) {
  const { endpoint, apiKey, providerName } = await resolveCloudProviderCredentials(providerId);
  const wavBuffer = encodePcm16ToWav(pcmBuffer, sampleRate, 1);
  try {
    return await postAudioTranscription({
      wavBuffer,
      endpoint,
      apiKey,
      providerName,
      modelId,
      language,
      prompt,
      fetchImpl,
    });
  } finally {
    if (Buffer.isBuffer(wavBuffer)) wavBuffer.fill(0);
  }
}

async function testCloudSpeechConnection({ providerId, modelId, fetchImpl } = {}) {
  const startedAt = Date.now();
  try {
    const { endpoint, apiKey, providerName } = await resolveCloudProviderCredentials(providerId);
    const wavBuffer = createSilentWav(500, 16_000);
    await postAudioTranscription({
      wavBuffer,
      endpoint,
      apiKey,
      providerName,
      modelId: modelId || 'gpt-4o-mini-transcribe',
      language: 'auto',
      timeoutMs: TEST_TIMEOUT_MS,
      fetchImpl,
    });
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      message: `连接成功（${Date.now() - startedAt} ms）`,
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

module.exports = {
  listCloudSpeechProviders,
  resolveTranscriptionEndpoint,
  testCloudSpeechConnection,
  transcribeWithCloud,
};
