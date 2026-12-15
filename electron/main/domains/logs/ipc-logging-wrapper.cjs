/**
 * Metadata-only IPC error & slow-call observer.
 *
 * Wraps `ipcMain.handle`, `ipcMain.on`, `ipcMain.once`, and their listener
 * removal counterparts (`removeListener`, `off`, `removeAllListeners`) once
 * during primary-instance boot so every registered IPC channel logs handler
 * failures (`ipc.handler_failed`) and unexpected slow calls (`ipc.slow_call`
 * > 2000ms) without ever logging IPC arguments or payloads.
 *
 * Compatibility guarantees:
 * - Duplicate `ipcMain.handle(channel, ...)` delegates to Electron natively.
 * - Original `event` object is passed untouched (preserving `event.returnValue`
 *   for synchronous IPC and `event.reply(...)`).
 * - `removeListener` / `off` / `removeAllListeners` resolve wrapped listeners
 *   by the caller's original function reference.
 *
 * Slow-call exclusions use an explicit channel allowlist so any newly added
 * channel defaults to monitored (`tracked`). Code reviewers adding a new
 * long-running or streaming channel must explicitly declare it here.
 */

const DEFAULT_SLOW_THRESHOLD_MS = 2_000;

/**
 * Explicit list of channels expected to wait on user interaction (OS pickers,
 * confirmation/OAuth dialogs), streaming/agent execution, startup bootstrap,
 * large filesystem scans, or remote network downloads/installs.
 * Excluded channels still log `ipc.handler_failed` if they throw.
 */
const SLOW_CALL_EXCLUDED_CHANNELS = Object.freeze(new Set([
  // Startup & storage scans
  'pi:startup-ready',
  'pi:device-storage',
  'pi:device-storage-cleanup',
  // OS pickers & interactive dialogs
  'pi:background-media-choose',
  'pi:remote-host-cover-choose',
  'pi:remote-host-pick-key',
  'pi:plan-icon-choose',
  'pi:plan-pick-directory',
  'pi:browser-pick-download-directory',
  'pi:choose-workspace',
  'pi:pick-attachments',
  'pi:pick-extension-source',
  'pi:pick-plugin-registry-file',
  'pi:pick-plugin-source',
  'pi:pick-plugin-source-directory',
  'pi:pick-skill-registry-file',
  'pi:pick-skill-source-directory',
  'pi:pick-worktree-parent',
  'pi:add-skill',
  'pi:add-extension',
  'pi:extension-publisher-trust',
  'pi:logs-export',
  'pi:logs-open-dir',
  // Interactive OAuth / browser / terminal / confirmation channels
  'pi:mcp-oauth-start',
  'pi:browser-clear-data',
  'pi:browser-extension-load',
  'pi:browser-external-attach',
  'pi:terminal-create',
  'pi:terminal-write',
  'pi:terminal-resize',
  'pi:confirm-response',
  // Streaming / agent execution / search
  'pi:conversation-submit',
  'pi:conversation-edit',
  'pi:conversation-compact',
  'pi:temporary-prompt',
  'pi:search-file-contents',
  'pi:git-workspace-changes',
  // Team board LLM drawing, image generation, worktree/command execution & engine discovery
  'pi:team-board-draw',
  'pi:team-board-generate-image',
  'pi:team-draw-decision-microdiagrams',
  'pi:team-thread-auto-title',
  'pi:team-thread-delete',
  'pi:team-thread-deliver',
  'pi:team-thread-verify',
  'pi:team-thread-run-cmd',
  'pi:team-thread-review',
  'pi:team-engine-models',
  'pi:team-probe-engine',
  // Remote network tests, discovery, downloads, and package installs/updates
  'pi:test-mcp',
  'pi:test-saved-mcp',
  'pi:models-refresh',
  'pi:discover-provider-models',
  'pi:provider-quota',
  'pi:skill-hub',
  'pi:prepare-skill-install',
  'pi:install-prepared-skill',
  'pi:plugin-market',
  'pi:plugin-market-prepare',
  'pi:plugin-prepare',
  'pi:plugin-install',
  'pi:plugin-uninstall',
  'pi:extension-prepare',
  'pi:extension-install',
  'pi:extension-rollback',
  'pi:extensions-check-updates',
  'pi:official-extension-prepare',
  'pi:check-for-updates',
  'pi:download-update',
  'pi:install-update',
]));

function isSlowCallExcluded(channel, extraExclusions) {
  if (typeof channel !== 'string' || !channel) return true;
  if (SLOW_CALL_EXCLUDED_CHANNELS.has(channel)) return true;
  if (extraExclusions && extraExclusions.has(channel)) return true;
  return false;
}

function classifyIpcChannel(channel, extraExclusions) {
  return isSlowCallExcluded(channel, extraExclusions) ? 'slow-excluded' : 'tracked';
}

function installIpcLogging(ipcMain, {
  getLogger,
  slowThresholdMs = DEFAULT_SLOW_THRESHOLD_MS,
  now = () => Number(process.hrtime.bigint() / 1_000_000n),
  excludeSlowChannels,
} = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    return () => {};
  }
  const originalHandle = ipcMain.handle.bind(ipcMain);
  const originalOn = typeof ipcMain.on === 'function' ? ipcMain.on.bind(ipcMain) : null;
  const originalOnce = typeof ipcMain.once === 'function' ? ipcMain.once.bind(ipcMain) : null;
  const originalRemoveListener = typeof ipcMain.removeListener === 'function'
    ? ipcMain.removeListener.bind(ipcMain)
    : null;
  const originalOff = typeof ipcMain.off === 'function' ? ipcMain.off.bind(ipcMain) : null;
  const originalRemoveAllListeners = typeof ipcMain.removeAllListeners === 'function'
    ? ipcMain.removeAllListeners.bind(ipcMain)
    : null;
  const extraExclusions = Array.isArray(excludeSlowChannels)
    ? new Set(excludeSlowChannels)
    : excludeSlowChannels instanceof Set
      ? excludeSlowChannels
      : null;

  // Map<channel, Map<originalListener, wrappedListener[]>> so removeListener/off work by original ref.
  const listenerMap = new Map();

  function trackListener(channel, original, wrapped) {
    let byFn = listenerMap.get(channel);
    if (!byFn) {
      byFn = new Map();
      listenerMap.set(channel, byFn);
    }
    let list = byFn.get(original);
    if (!list) {
      list = [];
      byFn.set(original, list);
    }
    list.push(wrapped);
  }

  function untrackListener(channel, original, specificWrapped) {
    const byFn = listenerMap.get(channel);
    if (!byFn) return undefined;
    const list = byFn.get(original);
    if (!list || list.length === 0) return undefined;
    let removed;
    if (specificWrapped) {
      const idx = list.indexOf(specificWrapped);
      if (idx !== -1) removed = list.splice(idx, 1)[0];
    } else {
      removed = list.shift();
    }
    if (list.length === 0) byFn.delete(original);
    if (byFn.size === 0) listenerMap.delete(channel);
    return removed;
  }

  function logFailure(channel, startedAt, error) {
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    try {
      const logger = typeof getLogger === 'function' ? getLogger() : null;
      logger?.error?.('ipc', 'ipc.handler_failed', 'IPC handler failed', {
        ctx: { channel },
        meta: { durationMs },
        err: error,
      });
    } catch {
      // Observer errors must never mask the handler's original error.
    }
  }

  function logSlow(channel, startedAt) {
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    if (durationMs <= slowThresholdMs) return;
    try {
      const logger = typeof getLogger === 'function' ? getLogger() : null;
      logger?.warn?.('ipc', 'ipc.slow_call', 'IPC handler exceeded slow call threshold', {
        ctx: { channel },
        meta: { durationMs, thresholdMs: slowThresholdMs },
      });
    } catch {
      // Observer errors must never alter IPC return values.
    }
  }

  ipcMain.handle = function wrappedHandle(channel, listener) {
    if (typeof listener !== 'function') {
      return originalHandle(channel, listener);
    }
    const skipSlow = isSlowCallExcluded(channel, extraExclusions);
    return originalHandle(channel, async (event, ...args) => {
      const startedAt = now();
      try {
        const result = await listener(event, ...args);
        if (!skipSlow) logSlow(channel, startedAt);
        return result;
      } catch (error) {
        logFailure(channel, startedAt, error);
        throw error;
      }
    });
  };

  function wrapEventListener(channel, listener, { once = false } = {}) {
    const skipSlow = isSlowCallExcluded(channel, extraExclusions);
    const wrapped = function wrappedEventListener(event, ...args) {
      if (once) untrackListener(channel, listener, wrapped);
      const startedAt = now();
      try {
        // Pass the original `event` object untouched so `event.returnValue` and `event.reply` work natively.
        const result = listener(event, ...args);
        if (result && typeof result.then === 'function') {
          result.then(
            () => { if (!skipSlow) logSlow(channel, startedAt); },
            (error) => { logFailure(channel, startedAt, error); },
          );
          return result;
        }
        if (!skipSlow) logSlow(channel, startedAt);
        return result;
      } catch (error) {
        logFailure(channel, startedAt, error);
        throw error;
      }
    };
    return wrapped;
  }

  if (originalOn) {
    ipcMain.on = function wrappedOn(channel, listener) {
      if (typeof listener !== 'function') return originalOn(channel, listener);
      const wrapped = wrapEventListener(channel, listener, { once: false });
      trackListener(channel, listener, wrapped);
      return originalOn(channel, wrapped);
    };
  }

  if (originalOnce) {
    ipcMain.once = function wrappedOnce(channel, listener) {
      if (typeof listener !== 'function') return originalOnce(channel, listener);
      const wrapped = wrapEventListener(channel, listener, { once: true });
      trackListener(channel, listener, wrapped);
      return originalOnce(channel, wrapped);
    };
  }

  if (originalRemoveListener) {
    ipcMain.removeListener = function wrappedRemoveListener(channel, listener) {
      const target = untrackListener(channel, listener) || listener;
      return originalRemoveListener(channel, target);
    };
  }

  if (originalOff) {
    ipcMain.off = function wrappedOff(channel, listener) {
      const target = untrackListener(channel, listener) || listener;
      return originalOff(channel, target);
    };
  }

  if (originalRemoveAllListeners) {
    ipcMain.removeAllListeners = function wrappedRemoveAllListeners(channel) {
      if (channel === undefined) listenerMap.clear();
      else listenerMap.delete(channel);
      return originalRemoveAllListeners(channel);
    };
  }

  return function uninstallIpcLogging() {
    ipcMain.handle = originalHandle;
    if (originalOn) ipcMain.on = originalOn;
    if (originalOnce) ipcMain.once = originalOnce;
    if (originalRemoveListener) ipcMain.removeListener = originalRemoveListener;
    if (originalOff) ipcMain.off = originalOff;
    if (originalRemoveAllListeners) ipcMain.removeAllListeners = originalRemoveAllListeners;
    listenerMap.clear();
  };
}

module.exports = {
  DEFAULT_SLOW_THRESHOLD_MS,
  SLOW_CALL_EXCLUDED_CHANNELS,
  classifyIpcChannel,
  installIpcLogging,
  isSlowCallExcluded,
};
