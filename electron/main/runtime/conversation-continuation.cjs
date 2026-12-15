'use strict';

function deriveContinueState(contextView, liveSnapshot, running = false) {
  if (running) {
    return { canContinue: false, continueReason: undefined };
  }
  const messages = Array.isArray(contextView?.messages) ? contextView.messages : [];
  let lastNonSystem;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = messages[index];
    if (candidate && candidate.role !== 'system') {
      lastNonSystem = candidate;
      break;
    }
  }
  if (!lastNonSystem || (lastNonSystem.role !== 'user' && lastNonSystem.role !== 'toolResult')) {
    return { canContinue: false, continueReason: undefined };
  }

  let continueReason;
  const failureReason = liveSnapshot?.runFailure?.reason;
  if (typeof failureReason === 'string' && failureReason) {
    if (failureReason === 'aborted') continueReason = 'aborted';
    else if (failureReason === 'turn_limit') continueReason = 'turn_limit';
    else continueReason = 'error';
  } else {
    const entries = Array.isArray(contextView?.entries) ? contextView.entries : [];
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.kind === 'pi.user' || entry?.kind === 'studio.user') break;
      if (entry?.kind === 'pi.tool-result') {
        const resultMsg = entry.model?.[0];
        const diagnostics = Array.isArray(entry.data?.diagnostics) ? entry.data.diagnostics : [];
        if (
          resultMsg?.isError
          && (resultMsg?.details?.reason === 'aborted'
            || diagnostics.some((item) => item?.code === 'aborted' || item?.code === 'abandoned'))
        ) {
          continueReason = 'aborted';
          break;
        }
        continue;
      }
      if (entry?.kind !== 'pi.assistant') continue;
      const stopReason = entry.model?.[0]?.stopReason;
      if (stopReason === 'aborted') continueReason = 'aborted';
      else if (stopReason === 'error') continueReason = 'error';
      break;
    }
  }
  return {
    canContinue: true,
    continueReason: continueReason || 'unanswered',
  };
}

async function readContinueState(conversation, liveSnapshot, running, runtime) {
  if (running || typeof conversation?.context !== 'function') {
    return { canContinue: false, continueReason: undefined };
  }
  try {
    const contextView = await conversation.context(runtime.context);
    return deriveContinueState(contextView, liveSnapshot, running);
  } catch {
    return { canContinue: false, continueReason: undefined };
  }
}

module.exports = {
  deriveContinueState,
  readContinueState,
};
