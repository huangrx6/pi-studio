'use strict';

// Publish the first snapshot immediately and the latest one after a burst,
// including when the engine goes quiet while a tool or model is still running.
function createStreamUpdates(intervalMs, publish) {
  let lastPublished = 0;
  let timer;
  let pending = false;
  let latest;

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    pending = false;
    const value = latest;
    latest = undefined;
    lastPublished = Date.now();
    try {
      publish(value);
    } catch {
      console.warn('[pi-studio] unable to publish team stream update');
    }
  }

  function schedule(value) {
    latest = value;
    pending = true;
    const remaining = intervalMs - (Date.now() - lastPublished);
    if (remaining <= 0) flush();
    else if (!timer) timer = setTimeout(flush, remaining);
  }

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    pending = false;
    latest = undefined;
  }

  return { schedule, flush, cancel };
}

module.exports = { createStreamUpdates };
