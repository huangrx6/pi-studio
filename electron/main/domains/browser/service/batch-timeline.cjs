/**
 * Recent browser_batch traces for the native guest. Store only the metadata
 * needed by the tool panel, even when an action fails with page-authored text.
 */
const HISTORY_LIMIT = 20;
const timelines = new WeakMap();
const listeners = new Set();
let nextBatchId = 0;

function projectCondition(condition) {
  if (condition) return { timeoutMs: condition.timeoutMs, checks: [...condition.checks] };
}

function scheduleChange(contents, history) {
  if (history.pending) return;
  history.pending = true;
  setImmediate(() => {
    history.pending = false;
    if (contents.isDestroyed() || timelines.get(contents) !== history) return;
    for (const listener of listeners) {
      try { listener(contents, history.tabId); } catch { /* The panel may have closed. */ }
    }
  });
}

function beginBatchTimeline(contents, tabId, total) {
  if (!contents || contents.isDestroyed()) return undefined;
  let history = timelines.get(contents);
  if (!history || history.tabId !== tabId) {
    history = { tabId, batches: [], pending: false };
    timelines.set(contents, history);
  }
  const batch = { id: ++nextBatchId, startedAt: Date.now(), status: 'running', total, steps: [] };
  history.batches.unshift(batch);
  if (history.batches.length > HISTORY_LIMIT) history.batches.pop();
  const changed = () => scheduleChange(contents, history);
  changed();
  return {
    updateStep({ step, action, status, diagnostic, wait, expect, scope, code }) {
      const { target, input, durationMs, phases } = diagnostic;
      batch.steps[step - 1] = {
        step, action, status, input, durationMs, scope, code,
        target: { kind: target.kind, ref: target.ref },
        phases: phases.map(({ phase, status, durationMs, code, reason }) => ({ phase, status, durationMs, code, reason })),
        wait: projectCondition(wait),
        expect: projectCondition(expect),
      };
      changed();
    },
    finish(status) {
      batch.status = status;
      changed();
    },
  };
}

function readBatchTimeline(contents, tabId) {
  const history = contents && timelines.get(contents);
  return history?.tabId === tabId ? history.batches : [];
}

function subscribeBatchTimeline(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

module.exports = { beginBatchTimeline, readBatchTimeline, subscribeBatchTimeline };
