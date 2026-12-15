'use strict';

const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { systemFetch } = require('../../core/http-fetch.cjs');
const { resolveProviderApiKey, splitModelRef } = require('../models/index.cjs');
const { getAnswer, reserveBoardImage, teamBoardAttachImage } = require('./board-images.cjs');

const { getTeamSettings } = require('./team-store.cjs');
const { readBoardDrawing, updateImageSlot } = require('./board-drawing.cjs');

function teamBoardImageModels() {
  return getStudioDatabase().listProviders().filter(p => p.enabled && p.baseUrl)
    .flatMap(p => (p.mediaModels?.image || []).map(id => ({ value: p.id + '/' + id, label: p.name + ' · ' + id })));
}

// Never resolve a URL returned by a provider or accept endpoint or credential overrides from the UI.
async function requestBoardImage({ baseUrl, model, prompt, apiKey }, fetcher = systemFetch) {
  const url = new URL(baseUrl);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('配图服务地址无效');
  url.search = url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/images/generations')) {
    url.pathname = url.pathname.replace(/\/$/, '') + '/images/generations';
  }
  const response = await fetcher(url.href, {
    method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(120_000),
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}) },
    body: JSON.stringify({
      model, prompt, n: 1,
      ...(/^gpt-image-/.test(model) ? {} : { response_format: 'b64_json' }),
    }),
  });
  if (!response.ok || !response.body) throw new Error('生成配图失败');
  const bytes = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 16 * 1024 * 1024) throw new Error('返回的配图过大');
    bytes.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(bytes).toString('utf8'))?.data?.[0]?.b64_json;
  if (typeof data !== 'string' || data.length > 8 * 1024 * 1024 ||
      !/^(?:\/9j\/|UklGR|iVBORw0KGgo)[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('未返回图片数据');
  const type = data.startsWith('/9j/') ? 'jpeg' : data.startsWith('UklGR') ? 'webp' : 'png';
  return 'data:image/' + type + ';base64,' + data;
}

function slotFor(answer, revisionId) {
  if (!answer || typeof revisionId !== 'string' || !revisionId || answer.payload?.boardDrawing?.revisionId !== revisionId) {
    throw new Error('插画位置已更新，请重新选择画板');
  }
  const drawing = readBoardDrawing(answer);
  const slot = drawing.scene?.imageSlot;
  if (!slot || drawing.revisionId !== revisionId) throw new Error('该图解没有可用的插画位置');
  return slot;
}

function defaultImageModel(settings) {
  return settings.boardImageModelRef || teamBoardImageModels()[0]?.value;
}

function notifyImage(threadId) {
  require('./team-thread-orchestrator.cjs').emitTeamChange({ kind: 'thread', id: threadId, meta: true });
}

async function teamBoardGenerateImage(threadId, { answerEventId, revisionId, modelRef, prompt } = {},
  { fetcher = systemFetch, resolveKey = resolveProviderApiKey, automatic = false, notify = notifyImage } = {}) {
  const answer = getAnswer(threadId, answerEventId);
  if (!answer) throw new Error('请先选择已完成的回答');
  const settings = getTeamSettings();
  if (automatic && (!settings.boardAutoImage || settings.boardModelRef === 'local' || !revisionId)) return;
  const slot = revisionId === undefined ? null : slotFor(answer, revisionId);
  if (slot?.assetId) {
    // A second click for the same completed slot must not incur another charge.
    return readBoardDrawing(answer).assets.find(asset => asset.assetId === slot.assetId);
  }
  const selected = automatic || !modelRef ? defaultImageModel(settings) : modelRef;
  const description = automatic || prompt === undefined ? slot?.prompt : prompt;
  const ref = splitModelRef(selected);
  const provider = ref && getStudioDatabase().getProvider(ref.provider);
  if (!provider?.enabled || !provider.baseUrl || !provider.mediaModels?.image?.includes(ref.modelId)) {
    if (automatic) return;
    throw new Error('请选择已启用的图像生成模型');
  }
  if (typeof description !== 'string' || !description.trim() || description.length > 2000) {
    throw new Error('请填写 1 至 2000 字配图描述');
  }
  const release = reserveBoardImage(answer.id, revisionId);
  try {
    if (slot) notify(threadId);
    const apiKey = await resolveKey(provider.id);
    const current = getStudioDatabase().getProvider(provider.id);
    const latest = getAnswer(threadId, answer.id);
    if (!latest || !current?.enabled || current.baseUrl !== provider.baseUrl ||
        !current.mediaModels?.image?.includes(ref.modelId)) throw new Error('画板或模型已变更');
    if (slot && slotFor(latest, revisionId).prompt !== slot.prompt) throw new Error('插画位置已更新');
    if (automatic) {
      const preferences = getTeamSettings();
      if (!preferences.boardAutoImage || preferences.boardModelRef === 'local' ||
          defaultImageModel(preferences) !== selected) return;
    }
    const dataUrl = await requestBoardImage({
      baseUrl: provider.baseUrl, model: ref.modelId, prompt: description.trim(), apiKey,
    }, fetcher);
    // No async gap between the final revision check, storing the pixels and
    // linking the slot. A late response must not replace a newer composition.
    release();
    return getStudioDatabase().transaction(() => {
      const target = getAnswer(threadId, answer.id);
      if (slot && slotFor(target, revisionId).prompt !== slot.prompt) throw new Error('插画位置已更新');
      const asset = teamBoardAttachImage(threadId, {
        answerEventId, dataUrl, alt: slot?.caption || description.trim().slice(0, 80),
      });
      if (slot) updateImageSlot(target, revisionId, asset);
      return asset;
    });
  } catch {
    const target = getAnswer(threadId, answer.id);
    if (slot && target?.payload?.boardDrawing?.revisionId === revisionId) updateImageSlot(target, revisionId, null);
    throw new Error('生成配图失败，请检查模型配置或稍后重试。服务需支持兼容的图像生成接口并返回图片数据。');
  } finally {
    release();
    notify(threadId);
  }
}

module.exports = { teamBoardImageModels, teamBoardGenerateImage, requestBoardImage };
