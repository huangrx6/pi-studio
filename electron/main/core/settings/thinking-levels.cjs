/**
 * Studio's canonical thinking-level capability model.
 *
 * Pi keeps the public UI vocabulary stable and maps each level to provider
 * specific request fields through Model.thinkingLevelMap. Studio only stores
 * which public levels a model exposes; provider wire values stay owned by the
 * matching Pi API adapter.
 */

const THINKING_LEVELS = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

const DEFAULT_REASONING_LEVELS = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
]);

const LEVEL_ALIASES = Object.freeze({
  none: 'off',
  disabled: 'off',
  false: 'off',
  minimum: 'minimal',
  min: 'minimal',
  mid: 'medium',
  normal: 'medium',
  extrahigh: 'xhigh',
  'extra-high': 'xhigh',
  extra_high: 'xhigh',
  'x-high': 'xhigh',
  veryhigh: 'xhigh',
  'very-high': 'xhigh',
  very_high: 'xhigh',
  maximum: 'max',
});

/**
 * Keys that vendors use for a declared level list. `supported` comes last
 * because OpenAI-style payloads also use it as a plain boolean capability flag.
 */
const LEVEL_LIST_KEYS = Object.freeze([
  'levels',
  'supported_levels',
  'supportedLevels',
  'efforts',
  'effort',
  'values',
  'enum',
  'supported',
]);

function listValue(candidate) {
  if (Array.isArray(candidate)) return candidate;
  if (typeof candidate === 'string') return candidate.split(/[\s,|/]+/);
  return undefined;
}

function levelList(value) {
  const direct = listValue(value);
  if (direct) return direct;
  if (!value || typeof value !== 'object') return [];
  for (const key of LEVEL_LIST_KEYS) {
    const nested = listValue(value[key]);
    if (nested) return nested;
  }
  return [];
}

function normalizeThinkingLevels(value, reasoning = true) {
  if (!reasoning) return [];
  const selected = new Set();
  for (const raw of levelList(value)) {
    const value = raw && typeof raw === 'object' ? raw.effort ?? raw.id ?? raw.value : raw;
    if (typeof value !== 'string') continue;
    const key = String(value).trim().toLowerCase().replace(/\s+/g, '');
    if (!key) continue;
    const level = LEVEL_ALIASES[key] || key;
    if (THINKING_LEVELS.includes(level)) selected.add(level);
  }
  return THINKING_LEVELS.filter((level) => selected.has(level));
}

function defaultThinkingLevels(reasoning = true) {
  return reasoning ? [...DEFAULT_REASONING_LEVELS] : [];
}

function effectiveThinkingLevels(value, reasoning = true) {
  if (!reasoning) return [];
  const normalized = normalizeThinkingLevels(value, true);
  return normalized.length > 0 ? normalized : defaultThinkingLevels(true);
}

module.exports = {
  DEFAULT_REASONING_LEVELS,
  THINKING_LEVELS,
  defaultThinkingLevels,
  effectiveThinkingLevels,
  normalizeThinkingLevels,
};
