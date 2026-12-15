const {
  DEFAULT_REASONING_LEVELS,
  THINKING_LEVELS,
  defaultThinkingLevels,
  effectiveThinkingLevels,
  normalizeThinkingLevels,
} = require('../../core/settings/thinking-levels.cjs');

/**
 * Build a Pi-compatible map from Studio's selected public levels.
 *
 * For standard levels (`off` through `high`) an absent map entry keeps Pi's
 * provider default. XHigh/Max are opt-in in Pi, so those selected levels need
 * an explicit non-null entry. Unselected levels are disabled with null.
 */
function thinkingLevelMapForLevels(value, baseMap) {
  const selected = new Set(effectiveThinkingLevels(value, true));
  const map = {};
  for (const level of THINKING_LEVELS) {
    if (!selected.has(level)) {
      map[level] = null;
      continue;
    }
    const mapped = baseMap?.[level];
    if (typeof mapped === 'string') map[level] = mapped;
    else if (level === 'xhigh' || level === 'max') map[level] = level;
  }
  return map;
}

/** Mirrors pi-ai getSupportedThinkingLevels() for capability-only projections. */
function thinkingLevelsFromMap(map) {
  return THINKING_LEVELS.filter((level) => {
    const mapped = map?.[level];
    if (mapped === null) return false;
    if (level === 'xhigh' || level === 'max') return mapped !== undefined;
    return true;
  });
}

module.exports = {
  DEFAULT_REASONING_LEVELS,
  THINKING_LEVELS,
  defaultThinkingLevels,
  effectiveThinkingLevels,
  normalizeThinkingLevels,
  thinkingLevelMapForLevels,
  thinkingLevelsFromMap,
};
