'use strict';

// Manual OpenUI diagram redraw & reading projection.
// Automatic secondary Observer generation is disabled: the main model streams
// official OpenUI Lang (@openuidev/react-ui) directly in a single pass.
const { createHash, randomUUID } = require('node:crypto');
const { getTeamSettings } = require('./team-store.cjs');
const { getThread, getThreadEvent, listThreadEvents, nativeAnswerSession, updateThreadEvent } = require('./team-thread-store.cjs');
const { METRICS_EXTENSION_ID, recordBoardDiagramRequest } = require('../usage/index.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { redactToolSecrets } = require('../secrets/index.cjs');
const { redactDrawingText } = require('./board-records.cjs');
const { compileBoardHtmlDiagram, parseBoardHtmlCard, projectBoardHtmlCard } = require('./board-html-card.cjs');
const { OPENUI_REDRAW_PROMPT } = require('../../core/openui-prompt.cjs');
const { parseOpenUI, parseOpenUIWithReason, MAX_BYTES } = require('./board-openui.cjs');
const { enabledRuntimeModel, getStudioModelsRuntime, splitModelRef } = require('../models/index.cjs');
const { projectBoardPresentation } = require('./board-evolution-service.cjs');
const { extractAnswerText } = require('./board-answer.cjs');

const jobs = new Map();
const digest = value => createHash('sha256').update(value).digest('hex');
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const styles = {
  paragraphs: ['w-stack', 'w-lead'], comparison: ['w-grid', 'w-card'],
  focus: ['w-stack', 'w-callout'], sequence: ['w-steps', 'w-step'], quote: ['w-stack', 'w-quote'],
};

const OBSERVER_TIMEOUT_MS = 90_000;

function logObserverEvent(level, eventName, message, { model, meta }) {
  try {
    const logger = require('../logs/index.cjs').getAppLogger();
    const fn = level === 'info' ? logger.info : logger.warn;
    fn.call(logger, 'model', eventName, message, {
      ...(model ? { ctx: { model } } : {}),
      meta,
    });
  } catch { /* best effort */ }
}

// Retain at most the latest applied diagram plus the latest attempt record so
// repeated manual redraws never accumulate unbounded OpenUI blobs or noise.
function compactReadingLog(entries) {
  if (!Array.isArray(entries) || entries.length <= 1) return Array.isArray(entries) ? entries : [];
  const last = entries[entries.length - 1];
  if (last && last.outcome === 'applied') return [last];
  let latestApplied = null;
  for (let i = entries.length - 2; i >= 0; i--) {
    if (entries[i]?.outcome === 'applied') {
      latestApplied = entries[i];
      break;
    }
  }
  return latestApplied ? [latestApplied, last] : [last];
}

function compose(recipe, sources) {
  if (!recipe || !Object.hasOwn(styles, recipe.layout) || !Array.isArray(recipe.ids)
    || !sources.length || recipe.ids.length !== sources.length
    || sources.some((s, i) => s.id !== recipe.ids[i])) return null;
  const [wrapper, child] = styles[recipe.layout];
  const html = `<div class="w-reading ${wrapper}">` + sources.map(s =>
    `<div class="${child}"><span>${escape(s.text)}</span></div>`).join('') + '</div>';
  return parseBoardHtmlCard({ version: 1, kind: 'html', alt: '原文编排', html });
}

function sourcesFor(event, related) {
  const sources = [];
  const add = (id, text) => {
    if (!text || text.length > 420 || text.length < 8 || /[\r\n`]|(?:^#{1,6} )|[*_]{2}|\]\(/.test(text)) return;
    const clean = redactDrawingText(text);
    if (clean && clean === text) sources.push({ id, text, hash: digest(id + '\0' + text) });
  };
  const blocks = event.content.split(/\n\s*\n/);
  let code = false;
  for (const [i, block] of blocks.entries()) {
    const fenced = (block.match(/^ *(?:```|~~~)/gm) || []).length;
    if (!code && !fenced && (event.resolved || i < blocks.length - 1)) add(event.id + '/' + i, block.trim());
    if (fenced % 2) code = !code;
  }
  for (const e of related) {
    if (e.payload.answerEventId !== event.id) continue;
    if (['plan_proposal', 'child_receipt', 'system_notice'].includes(e.kind)) add(e.id, e.content);
  }
  return sources;
}

function neutralizeSchemesForDiagram(text) {
  return String(text || '')
    .replace(/\bhttps?:\/\//gi, '')
    .replace(/\b([a-z][\w+.-]{1,16}):\/\//gi, '$1 协议 ')
    .replace(/\b(file|javascript|vbscript|data|blob|pi-ext|pi-media|mailto):/gi, '$1 ');
}

function diagramInputFor(event, related = []) {
  const rawAnswer = extractAnswerText(event);
  const fullRedactedAnswer = rawAnswer ? redactDrawingText(rawAnswer, Infinity) : '';
  if (rawAnswer && typeof fullRedactedAnswer !== 'string') return null;

  const relatedItems = [];
  for (const e of related) {
    if (!e || e.payload?.answerEventId !== event.id) continue;
    if (!['plan_proposal', 'child_receipt', 'system_notice'].includes(e.kind)) continue;
    const rawRel = typeof e.content === 'string' ? e.content.trim() : '';
    if (!rawRel) continue;
    const cleanRelFull = redactDrawingText(rawRel, Infinity);
    if (typeof cleanRelFull !== 'string' || !cleanRelFull.trim()) continue;
    relatedItems.push({ id: e.id, kind: e.kind, text: neutralizeSchemesForDiagram(cleanRelFull) });
  }

  const answer = neutralizeSchemesForDiagram(fullRedactedAnswer);
  if (!answer && !relatedItems.length) return null;

  const sourceHash = digest(JSON.stringify({ answer: rawAnswer, related: relatedItems.map(r => [r.id, r.text]) }));
  return {
    answer,
    related: relatedItems,
    sourceHash,
    ids: [event.id, ...relatedItems.map(r => r.id)],
  };
}

function budgetAllows(log, phase) {
  return phase === 'manual';
}

function state(threadId, id) {
  const events = listThreadEvents(threadId);
  const event = events.find(e => e.id === id);
  if (!event || event.kind !== 'agent_turn') return null;
  if (!event.resolved || event.payload?.streaming) return null;
  const key = threadId + '/' + (event.payload?.userEventId || id || threadId);
  const attempts = events.filter(e => e.kind === 'agent_turn' && e.payload?.userEventId === event.payload?.userEventId);
  const log = attempts.flatMap(e => e.payload?.readingLog || []);
  return { key, event, events, log };
}

function beginRedrawRequest(threadId, answerId, record, model) {
  try {
    if (getStudioDatabase().getExtension(METRICS_EXTENSION_ID)?.enabled === false) return;
    const thread = getThread(threadId);
    if (!thread) return;
    const ref = splitModelRef(record.model);
    const conversationId = nativeAnswerSession(threadId, answerId);
    const at = Date.now();
    const started = performance.now();
    let ttftMs;
    let response;
    return {
      firstToken() { ttftMs ??= performance.now() - started; },
      received(message) {
        if (!message) return;
        response = { usage: message.usage, stopReason: message.stopReason, providerResponseId: message.responseId };
      },
      finish(outcome, outputChars) {
        const durationMs = performance.now() - started;
        recordBoardDiagramRequest({
          answerId, redrawId: record.id, thread, conversationId,
          providerId: ref?.provider || model.provider, modelId: ref?.modelId || model.id, api: model.api,
          at, finishedAt: at + durationMs, durationMs, ttftMs, outcome, outputChars, ...response,
        });
      },
    };
  } catch {
    // A missing analytics store must not block generation.
  }
}

async function generateManualOpenUI(threadId, id, notify, { timeoutMs = OBSERVER_TIMEOUT_MS } = {}) {
  const settings = getTeamSettings();
  if (!settings.boardAutoDraw || settings.boardModelRef === 'local') {
    return { ok: false, reason: 'local' };
  }
  const current = state(threadId, id);
  if (!current) return null;
  const { key, event, events } = current;
  const inputPack = diagramInputFor(event, events);
  if (!inputPack) return null;

  jobs.get(key)?.controller.abort('superseded');
  const controller = new AbortController();
  const token = { id, phase: 'manual', controller };
  jobs.set(key, token);

  const aborted = new Promise((_, reject) => {
    if (controller.signal.aborted) {
      reject(controller.signal.reason ?? new Error('aborted'));
      return;
    }
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? new Error('aborted')), { once: true });
  });
  aborted.catch(() => {});

  const started = performance.now();
  let deadline = started + timeoutMs;
  let textBuf = '';
  const throwIfAborted = () => {
    if (performance.now() >= deadline) controller.abort('timeout');
    if (controller.signal.aborted) throw (controller.signal.reason ?? new Error('aborted'));
  };
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
  const activity = () => {
    throwIfAborted();
    deadline = performance.now() + timeoutMs;
    timer.refresh();
  };

  let record;
  let request;
  let recordPersisted = false;
  let outcome = 'failed';
  let patch;

  try {
    throwIfAborted();
    const { models } = await Promise.race([aborted, getStudioModelsRuntime()]);
    throwIfAborted();
    const ref = require('./board-drawing.cjs').resolveBoardModel(event, models);
    const model = ref && enabledRuntimeModel(models, ref);
    if (!model || !getTeamSettings().boardAutoDraw || !state(threadId, id)) {
      return { ok: false, reason: 'no_model' };
    }

    record = {
      at: Date.now(),
      id: randomUUID(),
      model: ref,
      phase: 'manual',
      kind: 'diagram',
      ids: inputPack.ids,
      hashes: [inputPack.sourceHash],
      sourceHash: inputPack.sourceHash,
      outcome: 'pending',
    };

    const userPayload = {
      answer: inputPack.answer,
      ...(inputPack.related.length ? { related: inputPack.related.map(({ kind, text }) => ({ kind, text })) } : {}),
    };
    const safe = await Promise.race([aborted, redactToolSecrets(userPayload)]);
    throwIfAborted();

    const fresh = state(threadId, id);
    if (!fresh || !safe || (diagramInputFor(fresh.event, fresh.events)?.sourceHash !== inputPack.sourceHash)) {
      return { ok: false, reason: 'skipped' };
    }

    updateThreadEvent(id, { payload: { readingLog: compactReadingLog([...(fresh.event.payload?.readingLog || []), record]) } });
    recordPersisted = true;
    token.recordId = record.id;
    notify();
    throwIfAborted();

    const callContext = {
      systemPrompt: OPENUI_REDRAW_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(safe), timestamp: Date.now() }],
    };
    const callOptions = {
      sessionId: randomUUID(),
      cacheRetention: 'none',
      disableContinuation: true,
      signal: controller.signal,
    };

    if (typeof models.streamSimple === 'function') {
      request = beginRedrawRequest(threadId, id, record, model);
      const stream = models.streamSimple(model, callContext, callOptions);
      let receivedBytes = 0;
      let lastPushAt = 0;
      let lastFingerprint = '';
      let trailingTimer = null;
      const clearTrailing = () => {
        if (trailingTimer) { clearTimeout(trailingTimer); trailingTimer = null; }
      };
      const publish = (force = false) => {
        if (controller.signal.aborted || jobs.get(key) !== token) return;
        const now = Date.now();
        if (!force && now - lastPushAt < 120) {
          if (!trailingTimer) {
            trailingTimer = setTimeout(() => { trailingTimer = null; publish(true); }, 130);
            trailingTimer.unref?.();
          }
          return;
        }
        clearTrailing();
        lastPushAt = now;
        const partial = parseOpenUIWithReason(textBuf, { streaming: true });
        const fp = partial.scene?.response || '';
        if (!fp || fp === lastFingerprint) return;
        lastFingerprint = fp;
        token.preview = { scene: partial.scene, model: ref };
        notify();
      };
      try {
        const iter = stream[Symbol.asyncIterator]();
        while (true) {
          const step = await Promise.race([aborted, iter.next()]);
          throwIfAborted();
          if (step.done) break;
          const ev = step.value;
          if (ev.type === 'error') {
            request?.received(ev.error);
            throw new Error('OpenUI provider failed');
          }
          if (ev.type === 'thinking_delta') {
            if (ev.delta) request?.firstToken();
            activity();
            if (!token.stage) { token.stage = 'thinking'; notify(); }
          } else if (ev.type === 'text_delta' && ev.delta) {
            request?.firstToken();
            activity();
            if (token.stage !== 'drawing') { token.stage = 'drawing'; }
            receivedBytes += Buffer.byteLength(ev.delta, 'utf8');
            if (receivedBytes > MAX_BYTES) {
              controller.abort('size');
              throw new Error('size');
            }
            textBuf += ev.delta;
            publish();
          } else if (ev.type === 'done' && ev.message) {
            request?.received(ev.message);
            const finalText = ev.message.content?.filter(b => b.type === 'text').map(b => b.text).join('') || '';
            if (finalText.length > textBuf.length) textBuf = finalText;
          }
        }
      } finally {
        clearTrailing();
      }
    } else if (typeof models.completeSimple === 'function') {
      request = beginRedrawRequest(threadId, id, record, model);
      const response = await Promise.race([aborted, models.completeSimple(model, callContext, callOptions)]);
      request?.received(response);
      throwIfAborted();
      if (response?.stopReason === 'error' || response?.stopReason === 'aborted') throw new Error('OpenUI provider failed');
      textBuf = response?.content?.filter(b => b.type === 'text').map(b => b.text).join('') || '';
    }

    const parsed = parseOpenUIWithReason(textBuf, { streaming: false });
    if (!parsed.scene) {
      outcome = 'invalid_openui';
      patch = { detail: parsed.reason };
      logObserverEvent('warn', 'team.board_openui_failed', 'Manual OpenUI redraw failed validation', {
        model: ref, meta: { threadId, eventId: id, reason: parsed.reason },
      });
      return { ok: false, reason: outcome, detail: parsed.reason };
    }
    outcome = 'applied';
    patch = { alt: parsed.scene.alt, openui: parsed.scene.response };
    return { ok: true, outcome, alt: parsed.scene.alt };
  } catch {
    if (controller.signal.reason === 'size') {
      outcome = 'invalid_openui';
      patch = { detail: 'size' };
      return { ok: false, reason: outcome, detail: 'size' };
    }
    const timedOut = controller.signal.aborted && controller.signal.reason === 'timeout';
    outcome = timedOut ? 'timeout' : (controller.signal.aborted ? 'cancelled' : 'provider_error');
    if (timedOut || !controller.signal.aborted) {
      logObserverEvent('warn', 'team.board_openui_failed', timedOut ? 'Manual OpenUI redraw timed out' : 'Manual OpenUI redraw threw error', {
        model: record?.model || '',
        meta: { threadId, eventId: id, phase: 'manual', outcome, ...(timedOut ? { timeoutMs } : {}) },
      });
    }
    return { ok: false, reason: outcome };
  } finally {
    clearTimeout(timer);
    try {
      request?.finish(outcome, textBuf.length);
    } catch {
      logObserverEvent('warn', 'team.board_usage_failed', 'Could not record diagram request', {
        model: record?.model, meta: { threadId, eventId: id },
      });
    }
    if (jobs.get(key) === token) jobs.delete(key);
    const timedOut = controller.signal.aborted && controller.signal.reason === 'timeout';
    const userCancelled = controller.signal.aborted && controller.signal.reason === 'user_cancel';
    if (record && recordPersisted) {
      const latest = getThreadEvent(id);
      const readingLog = latest?.payload?.readingLog?.map(r => {
        if (r.id !== record.id) return r;
        if (timedOut) return { ...record, outcome: 'timeout' };
        if (controller.signal.aborted && controller.signal.reason !== 'size') return { ...record, outcome: 'cancelled' };
        return { ...record, outcome, ...patch };
      });
      if (readingLog) {
        updateThreadEvent(id, { payload: { readingLog: compactReadingLog(readingLog) } });
        notify();
      }
    } else if (timedOut || userCancelled) {
      const latest = getThreadEvent(id);
      if (latest) {
        const settledRecord = {
          ...(record || {
            at: Date.now(),
            id: randomUUID(),
            model: '',
            phase: 'manual',
            kind: 'diagram',
            ids: inputPack.ids,
            hashes: [inputPack.sourceHash],
            sourceHash: inputPack.sourceHash,
          }),
          outcome: timedOut ? 'timeout' : 'cancelled',
        };
        updateThreadEvent(id, {
          payload: { readingLog: compactReadingLog([...(latest.payload?.readingLog || []), settledRecord]) },
        });
        notify();
      }
    }
  }
}

// Automatic secondary Observer pass is disabled; main model streams OpenUI directly.
function observeReading() {
  return undefined;
}

async function generateReadingDiagramNow(threadId, id, notify, options) {
  return generateManualOpenUI(threadId, id, notify, options);
}

function cancelReading(threadId, id) {
  for (const [key, job] of jobs) if (key.startsWith(threadId + '/') && job.id === id) {
    job.controller.abort('user_cancel');
    return true;
  }
  return false;
}

function projectReading(event) {
  const log = event.payload?.readingLog;
  const hasLegacySnapshots = Boolean(event.payload && Object.hasOwn(event.payload, 'readingSnapshots'));
  const job = event.threadId ? jobs.get(event.threadId + '/' + (event.payload?.userEventId || event.id)) : undefined;
  const boardPresentation = projectBoardPresentation(event, job && event.id && job.id === event.id ? job.preview : null);
  if (!log?.length && !hasLegacySnapshots && boardPresentation === undefined) return event;
  const readingLog = log?.map(r => {
    if (r.outcome === 'pending' && job?.recordId === r.id && job?.stage && !Object.hasOwn(r, 'openui') && !Object.hasOwn(r, 'spec')) {
      return { ...r, stage: job.stage };
    }
    if (Object.hasOwn(r, 'openui') || Object.hasOwn(r, 'spec')) {
      const { openui, spec, ...metadata } = r;
      const scene = openui && (r.outcome === 'pending' || r.outcome === 'applied' || r.outcome === 'incomplete')
        ? parseOpenUI(openui)
        : null;
      return { ...metadata, scene, ...(spec ? { archived: true } : {}) };
    }
    if (r.outcome !== 'applied') return r;
    if (r.kind === 'diagram' && typeof r.html === 'string') {
      const card = compileBoardHtmlDiagram(r.html, r.alt || '内容图解');
      return { ...r, scene: card ? projectBoardHtmlCard(card) : null };
    }
    if (!r.texts) return r;
    const card = compose(r, r.ids.map((id, i) => ({ id, text: r.texts[i] })));
    return { ...r, scene: card ? projectBoardHtmlCard(card) : null };
  });
  const { readingSnapshots: _droppedSnapshots, ...restPayload } = event.payload || {};
  return { ...event, payload: { ...restPayload, ...(readingLog ? { readingLog } : {}), ...(boardPresentation !== undefined ? { boardPresentation } : {}) } };
}

module.exports = {
  compactReadingLog,
  observeReading,
  generateReadingDiagramNow,
  cancelReading,
  projectReading,
  extractAnswerText,
  diagramInputFor,
  compose,
  sourcesFor,
  budgetAllows,
};
