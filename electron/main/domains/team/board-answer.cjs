'use strict';

function stripControlFences(text) {
  return String(text || '')
    .replace(/^ *```pi-(?:dag|result|decision)\b[\s\S]*?(?:^ *```|$)/gm, '')
    .replace(/^ *:::(?:card|board)\b[^\n]*\n[\s\S]*?(?:^ *:::|$)/gm, '')
    .trim();
}

/**
 * Extract the clean public answer text for an agent_turn.
 * For finished turns with execution steps, keeps only the trailing final text
 * after the last tool/thinking step so obsolete mid-execution chatter does not
 * pollute the final diagram. Never touches thinking or tool call payloads.
 */
function extractAnswerText(event) {
  if (!event) return '';
  if (!event.resolved) return event.content || '';
  if (typeof event.payload?.finalContent === 'string' && event.payload.finalContent.trim()) {
    return stripControlFences(event.payload.finalContent);
  }
  const steps = Array.isArray(event.payload?.steps) ? event.payload.steps : [];
  if (steps.length > 0) {
    const trailing = [];
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      if (step && step.kind === 'text') {
        const chunk = typeof step.text === 'string' ? step.text.trim() : '';
        if (chunk) trailing.unshift(chunk);
      } else {
        break;
      }
    }
    if (trailing.length > 0) {
      const joined = stripControlFences(trailing.join('\n\n'));
      if (joined) return joined;
    }
  }
  return stripControlFences(event.content || '');
}

module.exports = { extractAnswerText };
