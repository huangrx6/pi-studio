'use strict';

const { redactString } = require('../logs/index.cjs');
const { getCachedSecretValues } = require('../secrets/index.cjs');
const { parseBoardScene, MAX_RESPONSE_BYTES } = require('./board-scene.cjs');

function redactDrawingText(text, maxChars = MAX_RESPONSE_BYTES) {
  if (!text || typeof text !== 'string') return undefined;
  try {
    return redactString(text, { secretValues: getCachedSecretValues() })
      .replace(/\{\{secret:[^}]+\}\}/g, '[凭据]').slice(0, maxChars);
  } catch {
    return undefined;
  }
}

// Only completed array entries can enter a preview. Never instantiate
// streaming HTML, reference images, or use this frame as the final result.
function previewDrawing(text) {
  if (!text || text.length > MAX_RESPONSE_BYTES) return;
  const end = text.lastIndexOf('}');
  if (end < 0) return;
  const prefix = text.slice(0, end + 1).replace(/^\s*\x60{3}(?:json)?\s*/i, '');
  let data;
  try { data = JSON.parse(prefix + ']}'); } catch { return; }
  if (!data || !['diagram', 'canvas', 'series'].includes(data.kind) || data.imageSlot) return;
  if (data.kind === 'diagram') {
    if (!Array.isArray(data.nodes) || !data.nodes.length) return;
    // References to nodes that haven't arrived may not resolve yet.
    if (!data.nodes.some(node => node?.id === data.focus || node?.label === data.focus)) delete data.focus;
  }
  const frame = parseBoardScene(data, { tolerateMinorOvershoot: true });
  if (frame?.kind === 'canvas' && !frame.elements.some(el => el.kind === 'image')) return frame;
}

// Validate the separately stored revision metadata at the same boundary
// as the scene. Never ship internal keys, provider responses or raw widgets.
function recordedTrace(trace) {
  if (!trace || typeof trace !== 'object') return;
  const thinking = redactDrawingText(trace.thinking);
  return {
    model: redactDrawingText(trace.model)?.slice(0, 256) || '',
    mode: String(trace.mode || '').slice(0, 24),
    status: String(trace.status || '').slice(0, 24),
    durationMs: Number(trace.durationMs) || 0,
    completedAt: Number(trace.completedAt) || 0,
    thinkingChars: Number(trace.thinkingChars) || 0,
    textChars: Number(trace.textChars) || 0,
    ...(thinking ? { thinking } : {}),
  };
}

// Retain the last render of each mode in scenesByMode. Only displaced
// renders go into the bounded history. Read them lazily on detail open.
function previousRenders(cache, answerHash, replaced) {
  if (!cache || cache.answerHash !== answerHash) return [];
  const recent = Array.isArray(cache.previousRenders) ? cache.previousRenders : [];
  return (replaced ? [replaced, ...recent] : recent).slice(0, 5);
}

function widgetTranscript(scene) {
  // Only extract text from a widget that has passed parseBoardScene.
  // Its code belongs exclusively in the CSP-wrapped document.
  const text = scene.html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^>]+>/g, '\n').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  return redactDrawingText(text);
}

function projectRecords(entries, assets) {
  const result = [];
  for (const entry of entries) {
    const id = entry?.revisionId;
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || result.some(r => r.revisionId === id)) continue;
    const scene = parseBoardScene(entry.scene, { assets, allowMissingImages: true });
    if (!scene) continue;
    const projected = scene.kind === 'widget'
      ? require('./board-widget.cjs').projectBoardWidget(scene)
      : scene.kind === 'html'
        ? require('./board-html-card.cjs').projectBoardHtmlCard(scene)
        : scene;
    if (!projected) continue;
    result.push({
      revisionId: id, scene: projected, trace: recordedTrace(entry.trace),
      ...(scene.kind === 'canvas' && entry.output ? { output: redactDrawingText(entry.output) } : {}),
      ...(scene.kind === 'widget' ? { widgetText: widgetTranscript(scene) } : {}),
      ...(scene.kind === 'html' ? { widgetText: require('./board-html-card.cjs').htmlCardTranscript(scene) } : {}),
    });
  }
  return result.sort((a, b) => (b.trace?.completedAt || 0) - (a.trace?.completedAt || 0));
}

const CONCRETE_MODES = ['html', 'sketch', 'interactive', 'image'];

function sceneModeOf(scene) {
  if (!scene || typeof scene !== 'object') return undefined;
  if (scene.kind === 'html') return 'html';
  if (scene.kind === 'widget') return 'interactive';
  if (scene.kind === 'canvas') return scene.imageSlot ? 'image' : 'sketch';
  return undefined;
}

function sceneFromArtifact(artifact, context) {
  if (!artifact || typeof artifact.bodyText !== 'string') return null;
  if (artifact.kind === 'html') {
    return parseBoardScene({ version: 1, kind: 'html', alt: artifact.alt || '画板卡片', html: artifact.bodyText }, context);
  }
  if (artifact.kind === 'widget') {
    return parseBoardScene({ version: 1, kind: 'widget', alt: artifact.alt || '交互演示', html: artifact.bodyText }, context);
  }
  if (artifact.kind === 'canvas') {
    try {
      return parseBoardScene(JSON.parse(artifact.bodyText), context);
    } catch {
      return null;
    }
  }
  return null;
}

function validModeScenes(cache, answerHash, context) {
  const out = {};
  if (!cache || typeof cache !== 'object' || cache.answerHash !== answerHash) return out;
  const accept = (rawScene, revisionId, meta = {}) => {
    if (!rawScene || typeof revisionId !== 'string' || !/^[a-f0-9-]{36}$/.test(revisionId)) return;
    const parsed = parseBoardScene(rawScene, context);
    if (!parsed) return;
    const key = sceneModeOf(parsed);
    if (!key) return;
    out[key] = {
      revisionId,
      scene: parsed,
      ...(typeof meta.key === 'string' ? { key: meta.key } : {}),
      ...(typeof meta.inputKey === 'string' ? { inputKey: meta.inputKey } : {}),
      ...(meta.trace ? { trace: recordedTrace(meta.trace) } : {}),
      ...(parsed.kind === 'canvas' && meta.output ? { output: redactDrawingText(meta.output) } : {}),
    };
  };
  if (cache.scenesByMode && typeof cache.scenesByMode === 'object') {
    for (const m of CONCRETE_MODES) {
      const entry = cache.scenesByMode[m];
      if (entry && typeof entry === 'object') accept(entry.scene, entry.revisionId, entry);
    }
  }
  // Seed from legacy single-slot fields so existing rounds keep their sketch fallback without regenerating.
  if (cache.fallbackScene?.kind === 'canvas' && !out.sketch) {
    accept(cache.fallbackScene, cache.fallbackRevisionId || cache.revisionId);
  }
  if (cache.scene) {
    const activeMode = sceneModeOf(cache.scene);
    if (activeMode && !out[activeMode]) {
      accept(cache.scene, cache.revisionId, cache);
    }
  }
  return out;
}

module.exports = { CONCRETE_MODES, sceneModeOf, sceneFromArtifact, validModeScenes, previewDrawing, redactDrawingText, recordedTrace, previousRenders, projectRecords };
