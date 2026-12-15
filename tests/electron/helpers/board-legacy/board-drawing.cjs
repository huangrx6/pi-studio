'use strict';

// Offline writer for reproducing revisions from before OpenUI. Requires an
// explicit fixture completion and has no connection to a model provider.
const { createHash, randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../../../electron/main/core/studio-db.cjs');
const { getAnswer, listBoardAssets } = require('../../../../electron/main/domains/team/board-images.cjs');
const { resolveBoardModel, readBoardDrawing } = require('../../../../electron/main/domains/team/board-drawing.cjs');
const { sceneModeOf, sceneFromArtifact, validModeScenes, redactDrawingText, previousRenders } = require('../../../../electron/main/domains/team/board-records.cjs');
const { saveBoardArtifact, getBoardArtifactByMode, activateBoardArtifact } = require('../../../../electron/main/domains/team/board-artifacts-store.cjs');
const { redactString } = require('../../../../electron/main/domains/logs/index.cjs');
const { redactToolSecrets } = require('../../../../electron/main/domains/secrets/index.cjs');
const { getTeamSettings } = require('../../../../electron/main/domains/team/team-store.cjs');
const { getThreadEvent, updateThreadEvent } = require('../../../../electron/main/domains/team/team-thread-store.cjs');
const { parseBoardSceneWithDiagnostic, MAX_RESPONSE_BYTES } = require('../../../../electron/main/domains/team/board-scene.cjs');
const { createStreamUpdates } = require('../../../../electron/main/domains/team/team-stream-updates.cjs');
const { SYSTEM_PROMPT, directorPrompt, isRetryIssue } = require('./board-director.cjs');
const { $defs } = require('../../../../electron/main/domains/team/board-scene.v2.schema.json');

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const PROMPT_VERSION = hash(SYSTEM_PROMPT);
const PERMANENT_CACHE_REASONS = new Set(['skipped', 'local']);
// Stream-activity watchdog: resets on every incoming token so actively thinking
// or drafting models are never cut off by a rigid short wall-clock timer.
const IDLE_TIMEOUT_MS = 180_000;
const MAX_TOTAL_TIMEOUT_MS = 900_000;
const REASONING_MAX_TOKENS_CAP = 65_536;
const STANDARD_MAX_TOKENS_CAP = Object.freeze({ auto: 16_384, html: 16_384, sketch: 12_288, image: 12_288, interactive: 16_384 });
const activeDrawings = new Map();

function resolveDrawingMaxTokens(model, mode = 'auto') {
  const target = model?.reasoning
    ? REASONING_MAX_TOKENS_CAP
    : (STANDARD_MAX_TOKENS_CAP[mode] || STANDARD_MAX_TOKENS_CAP.auto);
  const modelCap = Number(model?.maxTokens);
  if (Number.isFinite(modelCap) && modelCap > 0) {
    return Math.min(target, Math.floor(modelCap));
  }
  return target;
}

function drawingReasoningOption() {
  // Never artificially throttle reasoning models; with stream-activity keepalive
  // and generous adaptive maxTokens, let models think as thoroughly as needed.
  return undefined;
}

function visibleText(value, limit) {
  let controlFence = '';
  let codeFence = '';
  let codeLines = 0;
  // Strip control fences (~~~...) completely; keep compact excerpts of normal
  // markdown code blocks (```...) so the director can read architecture & APIs.
  const text = value.slice(0, 96_000)
    .replace(/<(think|thinking|skill|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g, '')
    .split('\n').filter(line => {
      const tilde = /^\s*(~{3,})/.exec(line)?.[1];
      if (tilde && !codeFence) {
        if (!controlFence) controlFence = tilde;
        else if (tilde.startsWith(controlFence)) controlFence = '';
        return false;
      }
      if (controlFence) return false;
      const tick = /^\s*(\x60{3,})/.exec(line)?.[1];
      if (tick) {
        if (!codeFence) { codeFence = tick; codeLines = 0; return true; }
        if (tick.startsWith(codeFence)) { codeFence = ''; codeLines = 0; return true; }
      }
      if (codeFence) return ++codeLines <= 14;
      return true;
    }).join('\n');
  return redactString(text).replace(/(?:data:[^\s]+|\b[a-z]{1,16}:\/\/[^\s)]+|[a-z0-9+/=_-]{128,})/gi, '[资源]')
    .replace(/(?:^|[\s"'(\x60（：])(?:[A-Za-z]:\\|~\/|\/(?:Users|home|tmp|var|etc|opt|usr|System|Library|Applications|private|Volumes|root|proc|dev|mnt|bin|sbin)\/|\.\.\/)[^\s,，。)]+/gi, ' [路径]')
    .replace(/\{\{secret:[^}]+\}\}/g, '[凭据]')
    .trim().slice(0, limit);
}

function questionFor(answer) {
  if (answer.payload?.respondsToUser === false) return '';
  const linked = answer.payload?.userEventId;
  if (linked) {
    const ids = answer.payload?.userEventIds;
    if (Array.isArray(ids) && ids.length) {
      if (!ids.includes(linked) || !ids.every(id => typeof id === 'string') || new Set(ids).size !== ids.length) return '';
      const rows = getStudioDatabase().db.prepare(
        "SELECT e.content FROM json_each(?) j JOIN weave_team_thread_events e ON j.value = e.id " +
        "WHERE e.thread_id = ? AND e.kind = 'user_message' AND e.created_at <= ? ORDER BY j.key",
      ).all(JSON.stringify(ids), answer.threadId, answer.createdAt);
      return rows.length === ids.length ? rows.map(row => row.content).join('\n') : '';
    }
    const user = getThreadEvent(linked);
    return user?.kind === 'user_message' && user.threadId === answer.threadId && user.createdAt <= answer.createdAt
      ? user.content : '';
  }
  // Legacy turns have no explicit ID. Do not guess among multiple user inputs.
  const rows = getStudioDatabase().db.prepare(
    "SELECT content FROM weave_team_thread_events WHERE thread_id = ? AND kind = 'user_message' AND turn_no = ? AND created_at <= ? LIMIT 2",
  ).all(answer.threadId, answer.turnNo, answer.createdAt);
  return rows.length === 1 ? rows[0].content : '';
}

const CONCRETE_MODES = ['html', 'sketch', 'interactive', 'image'];

function persistSceneArtifact(threadId, eventId, { revisionId, mode, scene, meta = {}, activate = true }) {
  if (!threadId || !eventId || !scene || scene.kind !== 'html') return null;
  const resolvedMode = mode || sceneModeOf(scene);
  if (!resolvedMode) return null;
  try {
    return saveBoardArtifact({
      revisionId,
      threadId,
      eventId,
      mode: resolvedMode,
      kind: scene.kind,
      alt: scene.alt || '',
      bodyText: scene.html,
      meta,
      activate,
    });
  } catch {
    return null;
  }
}

function sceneHint(scene) {
  return scene && {
    kind: scene.kind,
    // Pass geometry only, never old labels, prompts, script or raw image data.
    elements: scene.elements?.map(e => {
      if ('x' in e) return [e.kind, e.x, e.y, e.w, e.h];
      if ('cx' in e) return [e.kind, e.cx, e.cy, e.rx, e.ry];
      if (e.kind === 'arrow') return [e.kind, e.from, e.to];
      return [e.kind, e.points[0], e.points.at(-1)];
    }),
    imageSlot: Boolean(scene.imageSlot),
  };
}

function matchesMode(scene, mode) {
  if (mode === 'auto') return true;
  if (mode === 'html') return scene.kind === 'html';
  if (mode === 'interactive') return scene.kind === 'widget';
  if (mode === 'image') return scene.kind === 'canvas' && Boolean(scene.imageSlot);
  return scene.kind === 'canvas' && !scene.imageSlot;
}

// Persist a small, closed category only. The next request can adapt its prompt
// without storing or replaying a rejected response, or initiating a paid retry.
function retryCategory({ reason, diagnostic }) {
  if (reason === 'timeout' || diagnostic?.stopReason === 'length') return 'incomplete';
  if (reason !== 'invalid_scene') return undefined;
  const stage = diagnostic?.stage || '';
  if (/size_limit|:budget|:maxItems/.test(stage)) return 'limit';
  if (/secret|safe_text|url_or_control|:host_only|:unbound/.test(stage)) return 'policy';
  if (stage.includes('/links/')) return 'references';
  if (stage.startsWith('series_')) return 'values';
  if (stage.startsWith('html_')) return 'html';
  if (stage.startsWith('widget_')) return 'widget';
  if (stage.startsWith('canvas_')) return 'canvas';
  if (stage === 'mode_mismatch') return 'mode';
  return 'format';
}

async function requestDrawing(request, previous, complete, controller, { idleTimeoutMs, onActivity } = {}) {
  const { ref, question, answer, assets, mode } = request;
  const { signal } = controller;
  const input = await redactToolSecrets({
    question, answer, mode, allowSkip: request.allowSkip, assets: assets.map(({ assetId, alt }) => ({ assetId, alt })),
    ...(previous && { previous: sceneHint(previous) }),
  });
  if (signal.aborted) return { reason: 'superseded' };
  const allowImage = mode === 'image' || Boolean(getTeamSettings().boardImageModelRef);
  const result = await complete(ref, {
    systemPrompt: directorPrompt(mode, { allowImage, retryIssue: request.retryIssue }),
    messages: [{ role: 'user', content: JSON.stringify(input), timestamp: Date.now() }],
  }, {
    sessionId: randomUUID(), cacheRetention: 'none', disableContinuation: true, signal, mode,
    idleTimeoutMs, onActivity,
    maxTokens: STANDARD_MAX_TOKENS_CAP[mode] || STANDARD_MAX_TOKENS_CAP.auto,
  });
  if (!result) return { reason: 'no_model' };
  const extractTrace = () => {
    let thinking = typeof result._trace?.thinking === 'string' ? result._trace.thinking : '';
    if (!thinking && Array.isArray(result.content)) {
      thinking = result.content
        .filter(p => p?.type === 'thinking' && typeof p.thinking === 'string')
        .map(p => p.thinking)
        .join('\n')
        .slice(-MAX_RESPONSE_BYTES);
    }
    const thinkingChars = Number(result._trace?.thinkingChars || thinking.length || 0);
    const textChars = Number(result._trace?.textChars || 0);
    return { thinking, thinkingChars, textChars };
  };
  const trace = extractTrace();
  if (result.errorMessage || ['error', 'aborted', 'toolUse'].includes(result.stopReason)) {
    return {
      reason: 'model_error',
      trace,
      diagnostic: { stopReason: ['error', 'aborted', 'toolUse'].includes(result.stopReason) ? result.stopReason : 'error' },
    };
  }
  let raw = '';
  for (const part of result.content || []) {
    if (part.type !== 'text' || typeof part.text !== 'string') continue;
    if (part.text.length + raw.length > MAX_RESPONSE_BYTES) {
      return { reason: 'invalid_scene', trace, diagnostic: { rawLength: part.text.length + raw.length, stage: 'size_limit' } };
    }
    raw += part.text;
  }
  trace.textChars = Math.max(trace.textChars, raw.length);
  if (Buffer.byteLength(raw) > MAX_RESPONSE_BYTES) {
    return { reason: 'invalid_scene', trace, diagnostic: { rawLength: Buffer.byteLength(raw), stage: 'size_limit' } };
  }
  // Some providers report the length boundary even after a complete object.
  // Never append missing braces or accept partial output.
  const { scene, rejectReason, parsedKind, skipped } = parseBoardSceneWithDiagnostic(raw, {
    assets, tolerateMinorOvershoot: true, allowSkip: request.allowSkip, requireSlot: mode === 'image',
  });
  if (skipped) return { reason: 'skipped', trace };
  if (!scene && result.stopReason === 'length' && rejectReason === 'json_parse') {
    return { reason: 'model_error', trace, diagnostic: { rawLength: raw.length, stage: rejectReason, stopReason: 'length' } };
  }
  // Compatible image services do not share one size parameter. Include
  // the intended composition in the editable prompt, never override edits.
  // Do not discard a complete, validated sketch or offer a second service
  // when a model volunteers an illustration the user did not request.
  if (mode === 'sketch' && scene?.imageSlot) delete scene.imageSlot;
  const slot = scene?.imageSlot;
  if (slot && !slot.prompt.includes(slot.aspectRatio)) {
    const prompt = slot.aspectRatio + ' 构图，' + slot.prompt;
    if (prompt.length <= $defs.imageSlot.properties.prompt.maxLength) slot.prompt = prompt;
  }
  if (scene && matchesMode(scene, mode)) {
    return { scene, trace, output: scene.kind === 'canvas' ? redactDrawingText(raw) : undefined };
  }
  return {
    reason: 'invalid_scene',
    trace,
    diagnostic: {
      rawLength: raw.length,
      stage: scene ? 'mode_mismatch' : (rejectReason || 'schema_validate'),
      sceneKind: scene?.kind || parsedKind || '',
    },
  };
}

function drawingInput(event, assets, ref, mode) {
  const question = visibleText(questionFor(event), 1600);
  const answer = visibleText(event.content, 8000);
  const inputKey = hash([event.threadId, event.id, question, answer, ref, PROMPT_VERSION, mode]);
  return { question, answer, assets, ref, mode, inputKey, key: hash([inputKey, assets]) };
}

const modes = new Set(['auto', 'html', 'sketch', 'interactive', 'image']);
const superseded = { scene: null, revisionId: '', assets: [], reason: 'superseded' };

function createBoardDrawer({
  complete, timeoutMs,
  generateImage,
} = {}) {
  const pending = new Map();
  async function teamBoardDraw(threadId, input = {}, { automatic = false, onStart, onProgress } = {}) {
    const { answerEventId, mode = 'auto' } = input;
    const redraw = input.redraw === true || (input.mode !== undefined && input.redraw !== false);
    if (!modes.has(mode)) throw new Error('未知的绘图模式');
    const event = getAnswer(threadId, answerEventId);
    if (!event) return { scene: null, revisionId: '', assets: [], reason: 'skipped' };
    const previous = readBoardDrawing(event);
    const answerHash = hash([event.threadId, event.id, event.content]);
    const rawCache = event.payload?.boardDrawing;
    // Instant zero-token mode switch: if the user switches to a mode that was
    // already generated for this answer (redraw === false), restore it directly
    // from `team_board_artifacts` or `scenesByMode` without calling the LLM again.
    if (!redraw && CONCRETE_MODES.includes(mode)) {
      const storedArtifact = getBoardArtifactByMode(threadId, event.id, mode);
      if (storedArtifact && (!storedArtifact.meta?.answerHash || storedArtifact.meta.answerHash === answerHash)) {
        const hydrated = sceneFromArtifact(storedArtifact, { assets: previous.assets, allowMissingImages: true });
        if (hydrated) {
          pending.get(event.id)?.controller.abort();
          const activated = activateBoardArtifact(threadId, event.id, storedArtifact.revisionId) || storedArtifact;
          const nextBoardDrawing = {
            ...(rawCache && typeof rawCache === 'object' ? rawCache : {}),
            key: storedArtifact.meta?.key || rawCache?.key || '',
            inputKey: storedArtifact.meta?.inputKey || rawCache?.inputKey || '',
            answerHash,
            artifactRef: activated.revisionId,
            revisionId: activated.revisionId,
            trace: storedArtifact.meta?.trace || rawCache?.trace,
            ...(hydrated.kind !== 'html' ? { scene: hydrated } : { scene: undefined }),
          };
          delete nextBoardDrawing.reason;
          delete nextBoardDrawing.retry;
          const updated = updateThreadEvent(event.id, { payload: { boardDrawing: nextBoardDrawing } });
          return readBoardDrawing(updated);
        }
      }
      const byMode = validModeScenes(rawCache, answerHash, { assets: previous.assets, allowMissingImages: true });
      const cachedMode = byMode[mode];
      if (cachedMode) {
        pending.get(event.id)?.controller.abort();
        // Deactivate any active HTML artifact in `team_board_artifacts` when switching to a canvas/widget mode.
        try {
          getStudioDatabase().db.prepare('UPDATE weave_team_board_artifacts SET is_active = 0 WHERE event_id = ? AND is_active = 1').run(event.id);
        } catch { /* ignore if table absent */ }
        const fallback = byMode.sketch?.scene || (previous.scene?.kind === 'canvas' ? previous.scene : previous.fallbackScene);
        const nextBoardDrawing = {
          ...(rawCache && typeof rawCache === 'object' ? rawCache : {}),
          key: cachedMode.key || rawCache?.key || '',
          inputKey: cachedMode.inputKey || rawCache?.inputKey || '',
          answerHash,
          scene: cachedMode.scene,
          revisionId: cachedMode.revisionId,
          trace: cachedMode.trace,
          scenesByMode: byMode,
          ...(cachedMode.scene.kind === 'widget' && fallback ? { fallbackScene: fallback } : {}),
        };
        delete nextBoardDrawing.artifactRef;
        delete nextBoardDrawing.reason;
        delete nextBoardDrawing.retry;
        const updated = updateThreadEvent(event.id, { payload: { boardDrawing: nextBoardDrawing } });
        return readBoardDrawing(updated);
      }
    }
    const gate = getStudioDatabase().db.prepare(
      "SELECT 1 FROM weave_team_thread_events WHERE thread_id = ? AND turn_no = ? AND resolved = 0 " +
      "AND kind IN ('plan_proposal', 'permission_request', 'escalation') LIMIT 1",
    ).get(threadId, event.turnNo);
    if (gate) return { ...previous, reason: 'skipped' };
    const ref = resolveBoardModel(event);
    if (!ref) {
      pending.get(event.id)?.controller.abort();
      if (!previous.scene && !previous.reason) updateThreadEvent(event.id, { payload: { boardDrawing: { reason: 'local' } } });
      return { ...previous, reason: 'local' };
    }
    const request = drawingInput(event, previous.assets, ref, mode);
    const retry = event.payload?.boardDrawing?.retry;
    if (retry?.key === request.key && retry.mode === mode && isRetryIssue(retry.issue)) request.retryIssue = retry.issue;
    if (!request.question || !request.answer) return { ...previous, reason: 'skipped' };
    request.allowSkip = automatic && mode === 'auto' && !redraw && !previous.scene;
    const current = pending.get(event.id);
    if (!redraw && current?.key === request.key) return current.promise;
    // Never permanently freeze transient failures (timeout / model_error / invalid_scene).
    if (!redraw && event.payload?.boardDrawing?.key === request.key &&
        (previous.scene || PERMANENT_CACHE_REASONS.has(previous.reason))) {
      return previous;
    }
    current?.controller.abort();
    const controller = new AbortController();
    const idleTimeoutMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : IDLE_TIMEOUT_MS;
    const totalTimeoutMs = typeof timeoutMs === 'number' && timeoutMs > 0
      ? Math.max(timeoutMs * 10, 60_000)
      : MAX_TOTAL_TIMEOUT_MS;
    const entry = { controller, key: request.key };
    pending.set(event.id, entry);
    const startedAt = Date.now();
    activeDrawings.set(event.id, { phase: 'connecting', thinkingChars: 0, textChars: 0, startedAt, mode, model: ref });
    if (typeof onStart === 'function') {
      try { onStart(); } catch {}
    }
    entry.promise = (async () => {
      let idleTimer;
      let ceilingTimer;
      let settled = false;
      const progressEmitter = typeof onProgress === 'function'
        ? createStreamUpdates(350, progress => {
            if (settled || pending.get(event.id) !== entry) return;
            onProgress({ answerEventId: event.id, ...progress });
          })
        : null;
      try {
        let triggerTimeout;
        const cancelled = new Promise(resolve => {
          triggerTimeout = () => {
            if (settled) return;
            settled = true;
            resolve({ reason: 'timeout' });
            controller.abort();
          };
          controller.signal.addEventListener('abort', () => {
            if (settled) return;
            settled = true;
            resolve({ reason: 'superseded' });
          }, { once: true });
          idleTimer = setTimeout(triggerTimeout, idleTimeoutMs);
          ceilingTimer = setTimeout(triggerTimeout, totalTimeoutMs);
        });
        const onActivity = (stats = {}) => {
          if (settled || pending.get(event.id) !== entry) return;
          clearTimeout(idleTimer);
          idleTimer = setTimeout(triggerTimeout, idleTimeoutMs);
          const thinkingTail = redactDrawingText(stats.thinkingTail);
          const textTail = redactDrawingText(stats.textTail);
          const next = {
            phase: stats.phase || 'drafting',
            thinkingChars: Number(stats.thinkingChars || 0),
            textChars: Number(stats.textChars || 0),
            ...(thinkingTail ? { thinkingTail } : {}),
            ...(textTail ? { textTail } : {}),
            ...(stats.preview ? { preview: stats.preview } : {}),
            mode,
            model: ref,
            startedAt,
          };
          activeDrawings.set(event.id, next);
          progressEmitter?.schedule(next);
        };
        const result = await Promise.race([
          requestDrawing(request, redraw && previous.scene, complete, controller, { idleTimeoutMs, onActivity })
            .catch(() => ({ reason: 'model_error', diagnostic: { stage: 'provider_exception' } })),
          cancelled,
        ]);
        settled = true;
        if (pending.get(event.id) !== entry || result.reason === 'superseded') return superseded;
        const latest = getAnswer(threadId, event.id);
        if (!latest) return superseded;
        const assets = listBoardAssets([latest]).get(latest.id) || [];
        if (drawingInput(latest, assets, resolveBoardModel(latest), mode).key !== request.key) return superseded;
        const durationMs = Math.max(0, Date.now() - startedAt);
        if (!result.scene && result.reason && result.reason !== 'skipped' && result.reason !== 'local') {
          try {
            require('../../../../electron/main/domains/logs/index.cjs').getAppLogger().warn('team', 'team.board_draw_failed', 'Board drawing failed', {
              meta: {
                ref,
                mode,
                reason: result.reason,
                durationMs,
                ...(result.diagnostic || {}),
              },
            });
          } catch { /* best effort */ }
        }
        const latestCache = latest.payload?.boardDrawing;
        const latestAnswerHash = hash([threadId, latest.id, latest.content]);
        const existingByMode = validModeScenes(latestCache, latestAnswerHash, { assets, allowMissingImages: true });
        const newRevisionId = randomUUID();
        const generatedMode = result.scene ? sceneModeOf(result.scene) : undefined;
        const sanitizedThinking = redactDrawingText(result.trace?.thinking || '');
        const drawingTrace = {
          model: ref,
          mode: generatedMode || mode,
          durationMs,
          thinkingChars: Number(result.trace?.thinkingChars || 0),
          textChars: Number(result.trace?.textChars || 0),
          ...(sanitizedThinking ? { thinking: sanitizedThinking } : {}),
          status: result.scene ? 'done' : (result.reason || 'failed'),
          completedAt: Date.now(),
        };
        if (result.scene && result.scene.kind !== 'html') {
          try {
            getStudioDatabase().db.prepare('UPDATE weave_team_board_artifacts SET is_active = 0 WHERE event_id = ? AND is_active = 1').run(event.id);
          } catch { /* ignore if table absent */ }
        }
        const savedArtifact = result.scene && result.scene.kind === 'html'
          ? persistSceneArtifact(threadId, event.id, {
              revisionId: newRevisionId,
              mode: generatedMode,
              scene: result.scene,
              meta: {
                answerHash: latestAnswerHash,
                key: request.key,
                inputKey: request.inputKey,
                trace: drawingTrace,
                source: redraw ? 'redraw' : 'auto',
                ...(result.output ? { output: result.output } : {}),
              },
              activate: true,
            })
          : null;
        const nextByMode = result.scene && generatedMode && result.scene.kind !== 'html'
          ? {
              ...existingByMode,
              [generatedMode]: {
                revisionId: newRevisionId,
                scene: result.scene,
                key: request.key,
                inputKey: request.inputKey,
                trace: drawingTrace,
                ...(result.output ? { output: result.output } : {}),
              },
            }
          : existingByMode;
        const fallback = nextByMode.sketch?.scene
          || (previous.scene?.kind === 'widget' ? previous.fallbackScene : previous.scene);
        const boardDrawing = result.scene ? {
          key: request.key, inputKey: request.inputKey, answerHash: latestAnswerHash,
          ...(savedArtifact ? { artifactRef: savedArtifact.revisionId } : {}),
          ...(result.scene.kind !== 'html' || !savedArtifact ? { scene: result.scene } : {}),
          revisionId: newRevisionId, durationMs,
          trace: drawingTrace,
          scenesByMode: nextByMode,
          previousRenders: previousRenders(latestCache, latestAnswerHash, existingByMode[generatedMode]),
          ...(result.scene.kind === 'widget' && fallback && { fallbackScene: fallback }),
        } : {
          ...(latestCache?.answerHash === latestAnswerHash ? latestCache : {}),
          answerHash: latestAnswerHash,
          ...(PERMANENT_CACHE_REASONS.has(result.reason) ? { key: request.key } : {}),
          reason: result.reason,
          retry: PERMANENT_CACHE_REASONS.has(result.reason) ? undefined
            : { key: request.key, mode, issue: retryCategory(result) },
          trace: drawingTrace,
          failedAt: Date.now(),
          durationMs,
        };
        const updated = updateThreadEvent(event.id, { payload: { boardDrawing } });
        if (pending.get(event.id) === entry) {
          pending.delete(event.id);
          activeDrawings.delete(event.id);
        }
        if (generateImage && result.scene?.imageSlot && (automatic || (redraw && mode === 'image')) && getTeamSettings().boardAutoImage) {
          // Let the sketch reach the renderer before contacting a second service.
          // Only the orchestrator can set automatic, never the renderer.
          setImmediate(() => {
            void generateImage(threadId, { answerEventId, revisionId: boardDrawing.revisionId },
              { automatic: true }).catch(() => {});
          });
        }
        return readBoardDrawing(updated);
      } finally {
        settled = true;
        progressEmitter?.cancel();
        clearTimeout(idleTimer);
        clearTimeout(ceilingTimer);
        if (pending.get(event.id) === entry) {
          pending.delete(event.id);
          activeDrawings.delete(event.id);
        }
      }
    })();
    return entry.promise;
  }
  teamBoardDraw.cancel = function cancelBoardDraw(answerEventId) {
    const id = typeof answerEventId === 'string' ? answerEventId.trim() : '';
    if (!id) return false;
    const entry = pending.get(id);
    activeDrawings.delete(id);
    if (!entry) return false;
    pending.delete(id);
    entry.controller.abort();
    return true;
  };
  return teamBoardDraw;
}

module.exports = { createBoardDrawer, IDLE_TIMEOUT_MS, resolveDrawingMaxTokens, drawingReasoningOption,
  progressOf: id => activeDrawings.get(id) };
