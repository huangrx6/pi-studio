'use strict';

// Generate OpenUI for public answers. Failure leaves the source and last good revision intact.
const { createHash, randomUUID } = require('node:crypto');
const { getTeamSettings } = require('./team-store.cjs');
const { getThread, getThreadEvent, listThreadEvents, updateThreadEvent } = require('./team-thread-store.cjs');
const { redactToolSecrets } = require('../secrets/index.cjs');
const { parseBoardJson } = require('./board-kit/normalizer.cjs');
const { redactDrawingText } = require('./board-records.cjs');
const { compileBoardHtmlDiagram, parseBoardHtmlCard, projectBoardHtmlCard } = require('./board-html-card.cjs');
const { OPENUI_PROMPT, parseOpenUI, parseOpenUIWithReason, MAX_BYTES } = require('./board-openui.cjs');
const { enabledRuntimeModel, getStudioModelsRuntime } = require('../models/index.cjs');
const {
  reserveAutoBudget,
  markBudgetDispatched,
  markBudgetFinished,
  releaseUndispatchedBudget,
} = require('./board-budget-store.cjs');
const { needsModelEnhancement, extractClosedProposalOperations, validateBoardProposal } = require('./board-evolution.cjs');
const { BOARD_EDITOR_PROMPT } = require('./board-kit/prompt.cjs');
const { prepareBoardEditor, stageOrApplyBoardProposal, projectBoardPresentation } = require('./board-evolution-service.cjs');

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

// Compact immutable milestones for local-only tasks as well as edited ones.
// Source prefixes are read back only while the recorded digest still matches.
function trackMilestones() {
  let previous;
  let checklist = '';
  const records = [];
  return (live, now = Date.now()) => {
    const tools = live.steps.reduce((n, step) => n + Number(step.kind === 'tool'), 0);
    const chars = live.text.length;
    const list = JSON.stringify(live.todos || []);
    const changed = live.todos && checklist !== list;
    const due = !previous ? tools > 0 || chars >= 120 || changed
      : changed || tools >= previous.tools + 5 || (chars >= previous.chars + 200 && now - previous.at > 15_000);
    if (!due) return undefined;
    if (live.todos) checklist = list;
    previous = { at: now, tools, chars, hash: digest(live.text),
      ...(live.todos ? { tasks: live.todos.length, done: live.todos.filter(t => ['completed','done'].includes(t.status)).length } : {}) };
    records.push(previous);
    return records.slice();
  };
}

// Legacy layout composer kept for backward-compatible rendering of older readingLog entries.
function compose(recipe, sources) {
  if (!recipe || !Object.hasOwn(styles, recipe.layout) || !Array.isArray(recipe.ids)
    || !sources.length || recipe.ids.length !== sources.length
    || sources.some((s, i) => s.id !== recipe.ids[i])) return null;
  const [wrapper, child] = styles[recipe.layout];
  const html = `<div class="w-reading ${wrapper}">` + sources.map(s =>
    `<div class="${child}"><span>${escape(s.text)}</span></div>`).join('') + '</div>';
  return parseBoardHtmlCard({ version: 1, kind: 'html', alt: '原文编排', html });
}

// Legacy paragraph source extractor kept exported for compatibility.
function sourcesFor(event, related) {
  const sources = [];
  const add = (id, text) => {
    if (!text || text.length > 420 || text.length < 8 || /[\r\n`]|(?:^#{1,6} )|[*_]{2}|\]\(/.test(text)) return;
    const clean = redactDrawingText(text);
    // Do not let even the redacted version replace the source.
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

const { extractAnswerText } = require('./board-answer.cjs');

function neutralizeSchemesForDiagram(text) {
  return String(text || '')
    .replace(/\bhttps?:\/\//gi, '')
    .replace(/\b([a-z][\w+.-]{1,16}):\/\//gi, '$1 协议 ')
    .replace(/\b(file|javascript|vbscript|data|blob|pi-ext|pi-media|mailto):/gi, '$1 ');
}

/**
 * Build the clean, branch-scoped observer input payload for a turn.
 * Strictly excludes thinking, toolCalls/commands, and raw user prompts.
 */
function diagramInputFor(event, related = []) {
  const rawAnswer = extractAnswerText(event);
  // Keep the entire public answer, including conclusions at the end of long turns.
  const fullRedactedAnswer = rawAnswer ? redactDrawingText(rawAnswer, Infinity) : '';
  // Fail closed only if redaction itself threw (undefined).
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

// Process updates stay local (0 paid calls). At most one automatic final pass per user turn.
function budgetAllows(log, phase) {
  return phase === 'manual' || (phase === 'final' && !log.some(r => r.phase === 'final'));
}

function state(threadId, id, { allowManual = false } = {}) {
  const events = listThreadEvents(threadId);
  const event = events.find(e => e.id === id);
  if (!event || event.kind !== 'agent_turn') return null;
  if (!event.resolved || event.payload?.streaming) return null;
  if (!allowManual && !event.payload?.readingVersion) return null;
  const key = threadId + '/' + (event.payload?.userEventId || id || threadId);
  const attempts = events.filter(e => e.kind === 'agent_turn' && e.payload?.userEventId === event.payload?.userEventId);
  const log = attempts.flatMap(e => e.payload?.readingLog || []);
  if (!allowManual) {
    if (attempts.at(-1)?.id !== id || event.payload.stopped || event.payload.error || event.payload.interrupted) return null;
  }
  return { key, event, events, log };
}

const isPlan = text => /^\s*(?:\x60{3}(?:json)?\s*)?\{/.test(text);

function parsePlan(text) {
  try {
    const proposal = parseBoardJson(text.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''));
    const checked = validateBoardProposal(proposal);
    return checked.valid ? { proposal } : { reason: 'plan:' + checked.reason, diagnostic: { issues: checked.errors } };
  } catch { return { reason: 'plan:syntax' }; }
}

async function edit(threadId, id, phase, notify, { timeoutMs = OBSERVER_TIMEOUT_MS } = {}) {
  const manual = phase === 'manual';
  if (phase === 'progress') return null;
  const settings = getTeamSettings();
  if (!settings.boardAutoDraw || settings.boardModelRef === 'local') {
    return manual ? { ok: false, reason: 'local' } : null;
  }
  const current = state(threadId, id, { allowManual: manual });
  if (!current || !budgetAllows(current.log, phase)) return null;
  const { key, event, events, log } = current;
  const job = jobs.get(key);
  if (job && !manual && job.id === id) return null;
  const inputPack = diagramInputFor(event, events);
  if (!inputPack) return null;
  const editor = prepareBoardEditor(threadId, id);
  if (!manual && !needsModelEnhancement(editor.snapshot)) return null;
  const { baseRevision, baseSourceHash, aliasToBlockId, userRevision } = editor;
  const sources = {};
  for (const [name, raw] of Object.entries(editor.payload.sources)) {
    if (!raw) continue;
    sources[name] = neutralizeSchemesForDiagram(raw);
  }
  const request = { baseRevision, baseSourceHash, aliasToBlockId, userRevision,
    allowedSources: Object.keys(sources), jobId: randomUUID() };

  if (!manual) {
    const alreadyCovered = log.some(r =>
      r.kind === 'diagram' && r.outcome === 'applied' && r.sourceHash === inputPack.sourceHash,
    );
    if (alreadyCovered) return null;
  }

  job?.controller.abort('superseded');
  const controller = new AbortController();
  const token = { id, phase, controller };
  jobs.set(key, token);
  // Manage timeout and cancellation from task creation across EVERY async step
  // (model runtime initialization, secret redaction, notification, streaming, and save).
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
  const stats = {};
  let textBuf = '';
  const throwIfAborted = () => {
    // A synchronous callback or parser can exhaust the deadline before timers run.
    if (performance.now() >= deadline) controller.abort('timeout');
    if (controller.signal.aborted) {
      throw (controller.signal.reason ?? new Error('aborted'));
    }
  };
  const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
  // Keep explicit awaited calls (`manual`) ref'd so Node 22 does not exit the
  // event loop before the timeout fires when awaiting a stalled provider stream.
  if (!manual) timer.unref?.();
  // Only real progress extends the idle deadline. Never buffer private reasoning.
  const activity = () => {
    throwIfAborted();
    deadline = performance.now() + timeoutMs;
    timer.refresh();
  };
  let record;
  let recordPersisted = false;
  let outcome = 'failed';
  let patch;
  const budgetKey = event.payload?.userEventId || id;
  let reservedBudgetJobId = '';
  let budgetDispatched = false;
  try {
    throwIfAborted();
    const { models } = await Promise.race([aborted, getStudioModelsRuntime()]);
    throwIfAborted();
    const ref = require('./board-drawing.cjs').resolveBoardModel(event, models);
    const model = ref && enabledRuntimeModel(models, ref);
    if (!model || !getTeamSettings().boardAutoDraw
        || !state(threadId, id, { allowManual: manual })) {
      return manual ? { ok: false, reason: 'no_model' } : null;
    }
    if (!manual) {
      const budgetRes = reserveAutoBudget({
        threadId,
        budgetKey,
        answerEventId: id,
        modelRef: ref,
        jobId: randomUUID(),
      });
      if (!budgetRes.reserved) {
        return null;
      }
      reservedBudgetJobId = budgetRes.jobId;
    }
    const threadStyle = getThread(threadId)?.boardStyle;
    const cardStyle = event.payload?.boardStyle === 'poster' || event.payload?.boardStyle === 'sketch'
      ? event.payload.boardStyle
      : (threadStyle === 'poster' ? 'poster' : 'sketch');
    record = {
      at: Date.now(),
      id: randomUUID(),
      model: ref,
      phase,
      kind: 'diagram',
      style: cardStyle,
      ids: inputPack.ids,
      hashes: [inputPack.sourceHash],
      sourceHash: inputPack.sourceHash,
      outcome: 'pending',
    };
    // Ignore blocks whose evidence did not survive redaction.
    const blocks = Object.fromEntries(Object.entries(editor.payload.blocks)
      .filter(([, block]) => block.sources.length && block.sources.every(s => Object.hasOwn(sources, s))));
    for (const alias of Object.keys(aliasToBlockId)) {
      if (!Object.hasOwn(blocks, alias)) delete aliasToBlockId[alias];
    }
    const userPayload = {
      phase,
      ...(manual || !request.allowedSources.length ? { answer: inputPack.answer } : { ...editor.payload, sources, blocks }),
      ...(inputPack.related.length ? { related: inputPack.related.map(({ kind, text }) => ({ kind, text })) } : {}),
    };
    const safe = await Promise.race([aborted, redactToolSecrets(userPayload)]);
    throwIfAborted();
    const fresh = state(threadId, id, { allowManual: manual });
    if (!fresh || !safe ||
        (diagramInputFor(fresh.event, fresh.events)?.sourceHash !== inputPack.sourceHash) ||
        !getTeamSettings().boardAutoDraw ||
        require('./board-drawing.cjs').resolveBoardModel(fresh.event, models) !== ref) {
      return manual ? { ok: false, reason: 'skipped' } : null;
    }
    const previous = fresh.event.payload;
    updateThreadEvent(id, { payload: { readingLog: [...(previous.readingLog || []), record] } });
    recordPersisted = true;
    token.recordId = record.id;
    notify();
    // Re-check immediately after notify(): a synchronous cancellation during the
    // first pending notification must abort before dispatching to the model adapter.
    throwIfAborted();

    const callContext = {
      systemPrompt: manual || !request.allowedSources.length ? OPENUI_PROMPT : BOARD_EDITOR_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(safe), timestamp: Date.now() }],
    };
    // Pi derives the output budget from the model and actual context.
    const callOptions = {
      sessionId: randomUUID(),
      cacheRetention: 'none',
      disableContinuation: true,
      signal: controller.signal,
    };

    if (Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0) stats.maxTokens = model.maxTokens;
    let response;
    if (reservedBudgetJobId) {
      if (!markBudgetDispatched(threadId, budgetKey, reservedBudgetJobId)) {
        outcome = 'stale';
        return { ok: false, reason: outcome };
      }
      budgetDispatched = true;
    }
    if (typeof models.streamSimple === 'function') {
      const stream = models.streamSimple(model, callContext, callOptions);
      let receivedBytes = 0;
      let lastPushAt = 0;
      let lastResponse;
      let trailingTimer = null;
      const clearTrailing = () => {
        if (trailingTimer) { clearTimeout(trailingTimer); trailingTimer = null; }
      };
      const publish = (force = false) => {
        if (controller.signal.aborted || jobs.get(key) !== token) return;
        const now = Date.now();
        if (!force && now - lastPushAt < 100) {
          if (!trailingTimer) {
            trailingTimer = setTimeout(() => { trailingTimer = null; publish(true); }, 110);
            trailingTimer.unref?.();
          }
          return;
        }
        clearTrailing();
        lastPushAt = now;
        const plan = isPlan(textBuf);
        const operations = plan ? extractClosedProposalOperations(textBuf) : null;
        const partial = plan ? null : parseOpenUIWithReason(textBuf, { final: false });
        const fingerprint = plan ? operations.length : partial.scene?.response;
        if (!fingerprint || fingerprint === lastResponse || (!plan && !partial.itemCount)) return;
        const latestState = state(threadId, id, { allowManual: manual });
        if (!latestState || !getTeamSettings().boardAutoDraw ||
            diagramInputFor(latestState.event, latestState.events)?.sourceHash !== inputPack.sourceHash) return;
        const result = stageOrApplyBoardProposal(threadId, id, { version: 1, operations }, {
          ...request, preview: true, legacyScene: partial?.scene,
        });
        if (result.status !== 'applied') return;
        lastResponse = fingerprint;
        token.preview = { baseRevision, baseSourceHash, userRevision, snapshot: result.nextSnapshot };
        if (plan) {
          notify();
          return;
        }
        token.partial = partial.scene;
        const cur = latestState.event;
        const readingLog = cur.payload?.readingLog?.map(r => r.id === record.id
          ? { ...r, alt: partial.scene.alt, openui: partial.scene.response } : r);
        if (readingLog) {
          updateThreadEvent(id, { payload: { readingLog } });
          notify();
        }
      };
      const consume = (async () => {
        try {
          for await (const ev of stream) {
            if (controller.signal.aborted) break;
            if ((ev?.type === 'thinking_delta' || ev?.type === 'text_delta') && ev.delta) {
              activity();
              const stage = ev.type === 'thinking_delta' ? 'thinking' : 'drawing';
              if (stage !== token.stage && !token.preview) {
                token.stage = stage;
                notify();
                throwIfAborted();
              }
            }
            if (ev?.type === 'text_delta' && typeof ev.delta === 'string' && ev.delta) {
              receivedBytes += Buffer.byteLength(ev.delta);
              stats.firstTextMs ??= Math.round(performance.now() - started);
              stats.outputBytes = receivedBytes;
              textBuf += ev.delta;
              if (receivedBytes > MAX_BYTES && !isPlan(textBuf) && !/\broot\s*=/.test(textBuf)) {
                // Stop the provider as well as the local iterator. The abort race
                // settles even if the iterator's return() hangs on cleanup.
                controller.abort('size');
                return;
              }
              if (ev.delta.includes('\n') || ev.delta.includes(')') || ev.delta.includes('）') || ev.delta.includes('}')) publish(false);
            }
          }
          publish(true);
          return stream.result();
        } finally {
          clearTrailing();
        }
      })();
      response = await Promise.race([aborted, consume]);
    } else {
      response = await Promise.race([aborted, models.completeSimple(model, callContext, callOptions)]);
    }

    throwIfAborted();
    // Preserve leading blank lines for diagnostics against the original output.
    const text = (response.content || []).filter(c => c.type === 'text').map(c => c.text).join('') || textBuf;
    stats.outputBytes = Buffer.byteLength(text);
    stats.outputChars = text.length;
    if (Number.isFinite(response.usage?.output)) stats.outputTokens = response.usage.output;
    stats.durationMs = Math.round(performance.now() - started);
    record.metrics = stats;
    const latest = state(threadId, id, { allowManual: manual });
    const latestInput = latest ? diagramInputFor(latest.event, latest.events) : null;
    if (controller.signal.aborted) {
      outcome = controller.signal.reason === 'timeout' ? 'timeout' : 'cancelled';
      return { ok: false, reason: outcome };
    }
    if (!latest || !getTeamSettings().boardAutoDraw ||
        require('./board-drawing.cjs').resolveBoardModel(latest.event, models) !== ref ||
        latestInput?.sourceHash !== inputPack.sourceHash) {
      outcome = 'stale';
      return { ok: false, reason: outcome };
    }

    if (response.errorMessage || ['error', 'aborted', 'length', 'toolUse'].includes(response.stopReason)) {
      outcome = response.stopReason === 'length' ? 'incomplete' : 'provider_error';
      // Keep validated, closed items as a separate history revision. Never
      // apply a truncated replacement, merge, archive or highlight to the board.
      if (outcome === 'incomplete') {
        let scene;
        if (isPlan(text)) {
          const additions = extractClosedProposalOperations(text).filter(op => op.op === 'add');
          if (additions.length) {
            const draft = stageOrApplyBoardProposal(threadId, id, { version: 1, operations: additions }, { ...request, preview: true });
            if (draft.status === 'applied' && draft.inverse?.addedIds.length) {
              scene = require('./board-presentation.cjs').snapshotScene({ ...draft.nextSnapshot, order: draft.inverse.addedIds });
            }
          }
        } else {
          const parsed = parseOpenUIWithReason(text, { final: false });
          scene = parsed.itemCount ? parsed.scene : token.partial;
        }
        const checked = scene && parseOpenUIWithReason(scene.response);
        if (checked?.itemCount) {
          stats.completedBlocks = checked.itemCount;
          patch = { openui: checked.scene.response, alt: checked.scene.alt };
        }
      }
      logObserverEvent('warn', 'team.board_openui_failed', 'Board OpenUI model call did not complete cleanly', {
        model: ref,
        meta: {
          threadId,
          eventId: id,
          phase,
          outcome, ...stats,
          stopReason: ['error', 'aborted', 'length', 'toolUse', 'stop'].includes(response.stopReason)
            ? response.stopReason : 'unknown',
        },
      });
      return { ok: false, reason: outcome, completedBlocks: stats.completedBlocks };
    }
    // Normalize locally. A failed diagram never triggers a second model request.
    const parsed = isPlan(text) ? parsePlan(text) : parseOpenUIWithReason(text);
    throwIfAborted();
    if (!parsed.scene && !parsed.proposal) {
      outcome = 'invalid_openui';
      if (parsed.reason) patch = { detail: parsed.reason };
      const diag = parsed.diagnostic || {};
      // Default logs record structured diagnostics only; raw output previews require explicit opt-in
      // and are always redacted on the full text before slicing.
      const includePreview = process.env.PI_STUDIO_BOARD_LOG_PREVIEW === '1';
      let linePreview = '';
      let outputHead = '';
      let outputTail = '';
      if (includePreview && Buffer.byteLength(text) <= MAX_BYTES) {
        const redacted = redactDrawingText(text, Infinity) || '';
        if (diag.lineNumber) {
          linePreview = redacted.split(/\r?\n/)[diag.lineNumber - 1]?.trim().slice(0, 120) || '';
        }
        outputHead = redacted.slice(0, 120);
        if (redacted.length > 160) outputTail = redacted.slice(-120);
      }
      logObserverEvent('warn', 'team.board_openui_failed', 'Board OpenUI output failed validation', {
        model: ref,
        meta: {
          threadId,
          eventId: id,
          phase,
          outcome,
          reason: parsed.reason?.replace(/^syntax:unknown_component:.+$/, 'syntax:unknown_component') || 'invalid_openui',
          ...(diag.componentId ? { componentId: diag.componentId } : {}),
          ...(diag.lineNumber ? { lineNumber: diag.lineNumber } : {}),
          ...(diag.field ? { field: diag.field } : {}),
          ...(diag.expectedColumns !== undefined ? { expectedColumns: diag.expectedColumns } : {}),
          ...(diag.actualColumns !== undefined ? { actualColumns: diag.actualColumns } : {}),
          ...(diag.detail ? { detail: diag.detail } : {}),
          ...(diag.issues?.length ? { issueCount: diag.issues.length } : {}),
          ...stats,
          ...(linePreview ? { linePreview } : {}),
          ...(outputHead ? { outputHead } : {}),
          ...(outputTail ? { outputTail } : {}),
        },
      });
      return { ok: false, reason: outcome, detail: parsed.reason };
    }
    const result = stageOrApplyBoardProposal(threadId, id, parsed.proposal || {}, { ...request,
      legacyScene: parsed.scene });
    if (!result.ok) {
      outcome = ['stale_source', 'revision_conflict'].includes(result.reason) ? 'stale' : 'rejected';
      patch = { detail: result.reason };
      logObserverEvent('warn', 'team.board_openui_failed', 'Board proposal rejected', {
        model: ref, meta: { threadId, eventId: id, phase, outcome, reason: result.reason },
      });
      return { ok: false, reason: outcome, detail: result.reason };
    }
    outcome = result.status;
    patch = { snapshotRevision: result.saved?.revision, ...(parsed.scene && outcome === 'applied'
      ? { alt: parsed.scene.alt, openui: parsed.scene.response } : {}) };
    return { ok: true, outcome, alt: parsed.scene?.alt };
  } catch {
    if (controller.signal.reason === 'size') {
      outcome = 'invalid_openui';
      patch = { detail: 'size' };
      logObserverEvent('warn', 'team.board_openui_failed', 'Board OpenUI output exceeded size limit', {
        model: record?.model || '', meta: { threadId, eventId: id, phase, outcome, ...stats, reason: 'size' },
      });
      return { ok: false, reason: outcome, detail: 'size' };
    }
    const timedOut = controller.signal.aborted && controller.signal.reason === 'timeout';
    outcome = timedOut ? 'timeout' : (controller.signal.aborted ? 'cancelled' : 'provider_error');
    if (timedOut || !controller.signal.aborted) {
      logObserverEvent('warn', 'team.board_openui_failed', timedOut ? 'Board OpenUI generation timed out' : 'Board OpenUI generation threw error', {
        model: record?.model || '',
        meta: {
          threadId,
          eventId: id,
          phase,
          outcome,
          ...stats, ...(timedOut ? { timeoutMs } : {}),
        },
      });
    }
    return { ok: false, reason: outcome };
  } finally {
    clearTimeout(timer);
    if (reservedBudgetJobId) {
      if (!budgetDispatched) {
        releaseUndispatchedBudget(threadId, budgetKey, reservedBudgetJobId);
      } else {
        markBudgetFinished(threadId, budgetKey, reservedBudgetJobId, ['applied', 'noop', 'deferred'].includes(outcome) ? 'completed' : 'failed');
      }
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
        updateThreadEvent(id, { payload: { readingLog } });
        notify();
      }
    } else if (timedOut || userCancelled) {
      // Persist terminal timeout/cancel outcome even if aborted during preparation
      // (model runtime init or secret redaction) before pending record insertion.
      const latest = getThreadEvent(id);
      if (latest) {
        const settledRecord = {
          ...(record || {
            at: Date.now(),
            id: randomUUID(),
            model: '',
            phase,
            kind: 'diagram',
            ids: inputPack.ids,
            hashes: [inputPack.sourceHash],
            sourceHash: inputPack.sourceHash,
          }),
          outcome: timedOut ? 'timeout' : 'cancelled',
        };
        updateThreadEvent(id, {
          payload: { readingLog: [...(latest.payload?.readingLog || []), settledRecord] },
        });
        notify();
      }
    }
  }
}

function observeReading(threadId, id, phase, notify) {
  setImmediate(() => { void edit(threadId, id, phase, notify).catch(() => {
    logObserverEvent('warn', 'team.board_openui_failed', 'Board preparation failed', {
      meta: { threadId, eventId: id, phase, outcome: 'preparation_failed' },
    });
  }); });
}

async function generateReadingDiagramNow(threadId, id, notify, options) {
  return edit(threadId, id, 'manual', notify, options);
}

function cancelReading(threadId, id) {
  for (const [key, job] of jobs) if (key.startsWith(threadId + '/') && job.id === id) {
    job.controller.abort('user_cancel');
    return true;
  }
  return false;
}

// Revalidate stored programs. Never forward the unvalidated text or legacy component tree.
function projectReading(event) {
  const log = event.payload?.readingLog;
  const snapshots = event.payload?.readingSnapshots;
  const job = event.threadId ? jobs.get(event.threadId + '/' + (event.payload?.userEventId || event.id)) : undefined;
  const boardPresentation = projectBoardPresentation(event, job && event.id && job.id === event.id ? job.preview : null);
  if (!log?.length && !snapshots?.length && boardPresentation === undefined) return event;
  // A resumed or corrected reply may no longer contain the same prefix.
  const readingSnapshots = snapshots?.map((r, i) => ({
    ...r, available: i >= snapshots.length - 8 && digest(event.content.slice(0, r.chars)) === r.hash,
  }));
  const readingLog = log?.map(r => {
    if (r.outcome === 'pending' && job?.recordId === r.id && job?.stage && !Object.hasOwn(r, 'openui') && !Object.hasOwn(r, 'spec')) {
      return { ...r, stage: job.stage };
    }
    if (Object.hasOwn(r, 'openui') || Object.hasOwn(r, 'spec')) {
      const { openui, spec, ...metadata } = r;
      // publish() has already removed unfinished input. Both snapshots are complete programs.
      const scene = openui && (r.outcome === 'pending' || r.outcome === 'applied' || r.outcome === 'incomplete')
        ? parseOpenUI(openui)
        : null;
      // Retired component revisions keep their history entry and original answer.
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
  return { ...event, payload: { ...event.payload, readingLog, readingSnapshots, boardPresentation } };
}

module.exports = {
  trackMilestones,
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

