/**
 * Main-process and Electron child/renderer crash logging hooks.
 *
 * Uses Node's `uncaughtExceptionMonitor` so fatal exceptions are recorded and
 * flushed synchronously WITHOUT replacing or suppressing Node/Electron's native
 * error dialog, stack trace output, or non-zero exit behavior.
 */

function safeFlushSync(logger) {
  try {
    logger?.flushSync?.();
  } catch {
    // Crash flush must never throw back into the process error path.
  }
}

function isBenignPipeError(error) {
  const code = error && typeof error === 'object' ? error.code : '';
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED';
}

function installCrashLogging({ processObj = process, app, getLogger } = {}) {
  let handlingUncaught = false;
  let handlingRejection = false;

  // Detached dev terminals or closed stdio pipes emit async EPIPE on stdout/stderr.
  // Swallowing EPIPE on stdio streams prevents console mirroring from crashing Electron.
  const onStdioError = (error) => {
    if (!isBenignPipeError(error)) {
      throw error;
    }
  };
  processObj?.stdout?.on?.('error', onStdioError);
  processObj?.stderr?.on?.('error', onStdioError);

  const onUncaughtException = (error, origin) => {
    if (isBenignPipeError(error)) return;
    if (handlingUncaught) return;
    handlingUncaught = true;
    try {
      const logger = typeof getLogger === 'function' ? getLogger() : null;
      if (logger) {
        try {
          logger.fatal('app', 'crash.uncaught_exception', 'Uncaught exception in main process', {
            meta: origin ? { origin: String(origin) } : undefined,
            err: error,
          });
        } catch {
          // Ignore logging error during fatal crash.
        }
        safeFlushSync(logger);
      }
    } finally {
      handlingUncaught = false;
    }
  };

  const onUnhandledRejection = (reason) => {
    if (handlingRejection) return;
    handlingRejection = true;
    try {
      const logger = typeof getLogger === 'function' ? getLogger() : null;
      if (logger) {
        try {
          logger.error('app', 'crash.unhandled_rejection', 'Unhandled promise rejection in main process', {
            err: reason instanceof Error ? reason : new Error(String(reason)),
          });
        } catch {
          // Never re-throw from rejection observer.
        }
      }
    } finally {
      handlingRejection = false;
    }
  };

  const onRenderProcessGone = (_event, _webContents, details) => {
    try {
      const logger = typeof getLogger === 'function' ? getLogger() : null;
      if (!logger) return;
      logger.fatal('renderer', 'crash.render_process_gone', 'Renderer process terminated unexpectedly', {
        meta: {
          reason: details?.reason || 'unknown',
          ...(Number.isInteger(details?.exitCode) ? { exitCode: details.exitCode } : {}),
        },
      });
      safeFlushSync(logger);
    } catch {
      // Never disrupt Electron lifecycle listeners.
    }
  };

  const onChildProcessGone = (_event, details) => {
    try {
      const logger = typeof getLogger === 'function' ? getLogger() : null;
      if (!logger) return;
      logger.error('app', 'crash.child_process_gone', 'Child process terminated unexpectedly', {
        meta: {
          type: details?.type || 'unknown',
          reason: details?.reason || 'unknown',
          ...(Number.isInteger(details?.exitCode) ? { exitCode: details.exitCode } : {}),
          ...(details?.serviceName ? { serviceName: String(details.serviceName) } : {}),
          ...(details?.name ? { name: String(details.name) } : {}),
        },
      });
      safeFlushSync(logger);
    } catch {
      // Never disrupt Electron lifecycle listeners.
    }
  };

  processObj?.on?.('uncaughtExceptionMonitor', onUncaughtException);
  processObj?.on?.('unhandledRejection', onUnhandledRejection);
  app?.on?.('render-process-gone', onRenderProcessGone);
  app?.on?.('child-process-gone', onChildProcessGone);

  return function uninstallCrashLogging() {
    processObj?.stdout?.off?.('error', onStdioError);
    processObj?.stderr?.off?.('error', onStdioError);
    processObj?.off?.('uncaughtExceptionMonitor', onUncaughtException);
    processObj?.off?.('unhandledRejection', onUnhandledRejection);
    app?.off?.('render-process-gone', onRenderProcessGone);
    app?.off?.('child-process-gone', onChildProcessGone);
  };
}

module.exports = { installCrashLogging };
