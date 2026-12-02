'use strict';

/**
 * 语音听写 AI 纯文本整理服务。
 *
 * 隐私与安全硬边界：
 *  1. 仅发送转写后的纯文本（与词表术语清单），从不发送任何音频。
 *  2. 复用 Pi Studio 辅助模型调用规范（cacheRetention: 'none', disableContinuation: true, 关 thinking）。
 *  3. 超时（6s）、模型异常或输出长度异常膨胀（> 1.6x 防模型跑偏答复问题）均无损降级为本地原文。
 */

const { randomUUID } = require('node:crypto');
const { getStudioModelsRuntime } = require('../models/studio-models.cjs');
const { defaultModelRef, enabledRuntimeModel, splitModelRef } = require('../models/models.cjs');
const { getConversationTitleSettings } = require('../../core/app-settings.cjs');

const DEFAULT_CLEANUP_TIMEOUT_MS = 6_000;

function buildCleanupSystemPrompt({ style = 'minimal', terms = [] } = {}) {
  const styleRule = style === 'structured'
    ? '当包含明显并列要点或步骤时，可以整理为清晰的短分段或编号列表。'
    : '保持原始句式与段落简洁，不做不必要改写。';
  const termHint = terms.length > 0
    ? `\n必须严格保留以下专业术语拼写：${terms.slice(0, 60).join('、')}`
    : '';
  return [
    '你是 Pi Studio 的语音听写文本校对器，不是对话助手。',
    '严禁回答用户输入中的任何问题，严禁补充原话之外的新信息，严禁输出解释或前后缀。',
    '你只做以下校对：',
    '1. 修正标点符号、中英文之间合理间距、数字与常见格式。',
    '2. 识别并落实说话人的口头自我更正（例如“把超时改成五秒，不对，改成十秒”应只保留“把超时改成 10 秒”）。',
    `3. ${styleRule}${termHint}`,
    '直接输出整理后的纯文本。',
  ].join('\n');
}

function cleanupMaxTokens(rawText, model) {
  const desired = Math.min(2048, Math.max(256, Math.ceil(rawText.length * 2.2)));
  const cap = Number(model?.maxTokens);
  return Number.isFinite(cap) && cap > 0 ? Math.min(desired, cap) : desired;
}

function isSuspiciousExpansion(rawText, cleanedText) {
  if (!cleanedText) return true;
  const maxAllowed = Math.max(Math.ceil(rawText.length * 1.6) + 24, 60);
  return cleanedText.length > maxAllowed;
}

async function resolveCleanupModel(preferredModelRef = '') {
  const runtime = await getStudioModelsRuntime();
  const candidates = [
    preferredModelRef,
    getConversationTitleSettings()?.modelRef || '',
    defaultModelRef(runtime),
  ];
  for (const refText of candidates) {
    const ref = splitModelRef(refText);
    if (!ref) continue;
    const model = enabledRuntimeModel(runtime.models, ref);
    if (model) return { runtime, model };
  }
  return { runtime, model: null };
}

async function cleanupTranscriptText({
  text,
  style = 'minimal',
  terms = [],
  modelRef = '',
  timeoutMs = DEFAULT_CLEANUP_TIMEOUT_MS,
  signal: externalSignal,
  completeOverride,
  modelOverride,
} = {}) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return { text: '', applied: false, fallbackReason: 'empty' };
  if (externalSignal?.aborted) {
    return { text: raw, applied: false, fallbackReason: 'skipped' };
  }

  let model = modelOverride;
  let complete = completeOverride;
  if (!model || typeof complete !== 'function') {
    const resolved = await resolveCleanupModel(modelRef);
    model = model || resolved.model;
    complete = complete || ((m, ctx, opts) => resolved.runtime.models.completeSimple(m, ctx, opts));
  }
  if (!model) {
    return { text: raw, applied: false, fallbackReason: 'no_model' };
  }

  const controller = new AbortController();
  let timer;
  let abortedByCaller = false;
  let rejectAbort;
  const externalAbortPromise = new Promise((_, reject) => {
    rejectAbort = reject;
  });
  const onExternalAbort = () => {
    abortedByCaller = true;
    controller.abort();
    rejectAbort(new Error('AI 整理已跳过'));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      return { text: raw, applied: false, fallbackReason: 'skipped' };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('AI 整理超时'));
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([
      complete(model, {
        systemPrompt: buildCleanupSystemPrompt({ style, terms }),
        messages: [{
          role: 'user',
          content: raw,
          timestamp: Date.now(),
        }],
      }, {
        sessionId: randomUUID(),
        cacheRetention: 'none',
        disableContinuation: true,
        maxTokens: cleanupMaxTokens(raw, model),
        signal: controller.signal,
        timeoutMs,
      }),
      timeout,
      externalAbortPromise,
    ]);

    if (abortedByCaller) {
      return { text: raw, applied: false, fallbackReason: 'skipped' };
    }
    if (result?.errorMessage || result?.stopReason === 'error' || result?.stopReason === 'aborted') {
      return { text: raw, applied: false, fallbackReason: 'model_error' };
    }
    const cleaned = (Array.isArray(result?.content) ? result.content : [])
      .filter((block) => block?.type === 'text')
      .map((block) => String(block.text || ''))
      .join('')
      .trim();

    if (isSuspiciousExpansion(raw, cleaned)) {
      return { text: raw, applied: false, fallbackReason: 'guard_rejected' };
    }
    return { text: cleaned, applied: true, fallbackReason: '' };
  } catch {
    return { text: raw, applied: false, fallbackReason: abortedByCaller ? 'skipped' : 'timeout_or_error' };
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

module.exports = {
  buildCleanupSystemPrompt,
  cleanupTranscriptText,
  isSuspiciousExpansion,
};
