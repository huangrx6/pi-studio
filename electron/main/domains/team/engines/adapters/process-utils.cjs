'use strict';

/**
 * Shared subprocess lifecycle and bounded-memory buffer utilities for external
 * CLI adapters (`stream-cli`, `acp`, `pty`).
 */

const DETACHED_SPAWN = process.platform !== 'win32';

/**
 * Terminate a child process and (on POSIX when spawned with `detached: true`)
 * its entire process group so subshells (`npm test`, `vite`, `pytest`, etc.)
 * are never left behind as orphan background processes.
 */
function killProcessTree(child, signal = 'SIGTERM') {
  if (!child || typeof child.pid !== 'number' || child.pid <= 0) return;
  if (DETACHED_SPAWN) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (err) {
      // ESRCH means the process group already exited; fall through to direct kill on EPERM.
      if (err && err.code === 'ESRCH') return;
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore already-exited child.
  }
}

/**
 * Bounded tail-preserving text accumulator.
 * Prevents unbounded heap growth when an external CLI emits megabytes of output
 * while guaranteeing the most recent content (final answer / error) is retained.
 */
function createTailBuffer(maxChars = 196_608, separator = '') {
  const chunks = [];
  let totalChars = 0;

  function push(text) {
    const str = String(text || '');
    if (!str) return;
    if (str.length >= maxChars) {
      chunks.length = 0;
      const tail = str.slice(-maxChars);
      chunks.push(tail);
      totalChars = tail.length;
      return;
    }
    chunks.push(str);
    totalChars += str.length;
    while (totalChars > maxChars && chunks.length > 1) {
      const removed = chunks.shift();
      totalChars -= removed.length;
    }
    if (totalChars > maxChars && chunks.length === 1) {
      chunks[0] = chunks[0].slice(-maxChars);
      totalChars = chunks[0].length;
    }
  }

  function clear() {
    chunks.length = 0;
    totalChars = 0;
  }

  function toString(extra = '') {
    const tail = String(extra || '');
    if (!chunks.length) return tail.length > maxChars ? tail.slice(-maxChars) : tail;
    const joined = chunks.join(separator);
    if (!tail) return joined.length > maxChars ? joined.slice(-maxChars) : joined;
    const merged = separator ? `${joined}${separator}${tail}` : `${joined}${tail}`;
    return merged.length > maxChars ? merged.slice(-maxChars) : merged;
  }

  function length() {
    return totalChars;
  }

  return { push, clear, toString, length };
}

/**
 * Truncate arbitrary tool-call arguments so a single tool call containing a
 * multi-megabyte file dump cannot bloat in-memory transcripts or SQLite rows.
 */
function truncateToolArguments(args, maxFieldChars = 1_500, maxKeys = 16) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return {};
  }
  const out = {};
  const keys = Object.keys(args).slice(0, maxKeys);
  for (const key of keys) {
    const val = args[key];
    if (typeof val === 'string') {
      out[key] = val.length > maxFieldChars ? `${val.slice(0, maxFieldChars)}…` : val;
    } else if (typeof val === 'number' || typeof val === 'boolean' || val === null) {
      out[key] = val;
    } else if (val !== undefined) {
      try {
        const serialized = JSON.stringify(val);
        out[key] = serialized.length > maxFieldChars ? `${serialized.slice(0, maxFieldChars)}…` : val;
      } catch {
        out[key] = '[unserializable]';
      }
    }
  }
  return out;
}

// Split long public reasoning summaries across the same bounded queue as tools.
// Reassemble before trimming so a chunk boundary cannot remove whitespace.
function appendThought(timeline, push, id, text, { live = false, replace = false, separate = false } = {}) {
  const limit = 64_000;
  let tail = timeline.at(-1);
  if (tail?.type === 'thinking' && tail.live && replace) {
    id = tail.id;
    while (timeline.at(-1)?.id === id && timeline.at(-1)?.type === 'thinking') timeline.pop();
    tail = undefined;
  }
  if (tail?.type === 'thinking' && tail.live === live) {
    id = tail.id;
    if (separate && !tail.thinking.endsWith('\n')) text = '\n' + text;
    const remaining = limit - tail.thinking.length;
    tail.thinking += text.slice(0, remaining);
    text = text.slice(remaining);
  }
  for (let i = 0; i < text.length; i += limit) {
    push({ type: 'thinking', id, thinking: text.slice(i, i + limit), live });
  }
}

function* transcriptTimeline(timeline) {
  for (let i = 0; i < timeline.length; i++) {
    const item = timeline[i];
    if (item.type !== 'thinking') {
      yield item;
      continue;
    }
    let text = item.thinking;
    while (timeline[i + 1]?.type === 'thinking' && timeline[i + 1].id === item.id) {
      text += timeline[++i].thinking;
    }
    yield { ...item, thinking: text };
  }
}

module.exports = {
  appendThought,
  transcriptTimeline,
  DETACHED_SPAWN,
  createTailBuffer,
  killProcessTree,
  truncateToolArguments,
};
