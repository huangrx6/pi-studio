/** One quit boundary for Dock, application menu and tray. Window close is separate. */
function installApplicationShutdown({ app, updaterOwnsQuit, confirmQuit, stopUi, steps, onBeforeExit, report = console.error }) {
  let confirming;
  let closing;
  let complete = false;

  function flushFinal() {
    try {
      onBeforeExit?.();
    } catch {
      // Final sync flush must never block process exit.
    }
  }

  async function runStep({ label, run, timeoutMs }) {
    let timer;
    try {
      await Promise.race([
        Promise.resolve().then(run),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} shutdown timed out`)), timeoutMs);
        }),
      ]);
    } catch (error) {
      report(`[pi-studio] ${label} shutdown failed`, error);
    } finally {
      clearTimeout(timer);
    }
  }

  function startShutdown(onConfirmed) {
    if (closing) return;
    app.isQuitting = true;
    closing = (async () => {
      try {
        if (typeof onConfirmed === 'function') {
          await runStep({ label: 'quit confirmation action', run: onConfirmed, timeoutMs: 2_000 });
        }
        // Remove tray and completion listeners immediately, before asynchronous cleanup.
        await runStep({ label: 'UI', run: stopUi, timeoutMs: 1_000 });
        for (const group of steps) await Promise.all(group.map(runStep));
      } catch (error) {
        report('[pi-studio] shutdown failed', error);
      } finally {
        flushFinal();
        complete = true;
        app.exit(0);
      }
    })();
  }

  app.on('before-quit', event => {
    // Updating must retain the updater's native quit/install path.
    if (complete || updaterOwnsQuit()) {
      app.isQuitting = true;
      flushFinal();
      return;
    }
    event.preventDefault();
    if (closing || confirming) return;
    if (typeof confirmQuit !== 'function') {
      startShutdown();
      return;
    }
    confirming = (async () => {
      try {
        const decision = await confirmQuit();
        const proceed = typeof decision === 'boolean' ? decision : Boolean(decision?.proceed);
        if (!proceed) {
          app.isQuitting = false;
          return;
        }
        startShutdown(typeof decision === 'object' ? decision?.onConfirmed : undefined);
      } catch (error) {
        report('[pi-studio] quit confirmation failed', error);
        startShutdown();
      } finally {
        confirming = undefined;
      }
    })();
  });
  // Do not cancel will-quit: it is the final native termination phase, not a
  // second cleanup gate. Cancelling there can leave a windowless app alive.
}

module.exports = { installApplicationShutdown };
