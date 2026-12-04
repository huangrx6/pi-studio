/**
 * Shared AbortSignal + bounded-timeout helpers for main-process tool execution.
 *
 * Pi Durable cannot finalize a conversation abort until the currently running
 * tool's `execute()` promise settles. Any Electron/Chromium IPC call that hangs
 * indefinitely (such as `webContents.capturePage()` on an occluded background
 * tab or `executeJavaScript()` on a frozen renderer) must therefore be raced
 * against both `context.abortSignal` and an explicit timeout.
 */

function createAbortError(message = '操作已取消') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
}

function createTimeoutError(message = '操作超时') {
  const error = new Error(message);
  error.name = 'TimeoutError';
  error.code = 'ETIMEDOUT';
  return error;
}

/**
 * Run `work()` while racing against `signal`. If `signal` aborts while the
 * underlying operation is still pending, rejects immediately with an AbortError
 * and suppresses any late rejection from the abandoned operation.
 */
function raceWithAbort(work, signal, message = '操作已取消') {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(message));
  }
  let workPromise;
  try {
    workPromise = Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
  if (!signal) return workPromise;

  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      // Suppress late rejection from the orphaned underlying promise.
      workPromise.catch(() => {});
      reject(createAbortError(message));
    };
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    workPromise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * Bound a promise by `timeoutMs` and an optional `AbortSignal`.
 * Suppresses late rejections from the underlying promise if timeout/abort wins.
 */
function withTimeout(promise, timeoutMs, message = '操作超时', signal) {
  if (signal?.aborted) {
    Promise.resolve(promise).catch(() => {});
    return Promise.reject(createAbortError('操作已取消'));
  }
  const target = Promise.resolve(promise);
  const ms = Number(timeoutMs);
  if (!Number.isFinite(ms) || ms <= 0) {
    return signal ? raceWithAbort(() => target, signal) : target;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onTimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      target.catch(() => {});
      reject(createTimeoutError(message));
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      target.catch(() => {});
      reject(createAbortError('操作已取消'));
    };
    const timer = setTimeout(onTimeout, ms);
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    target.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

module.exports = {
  createAbortError,
  createTimeoutError,
  raceWithAbort,
  withTimeout,
};
