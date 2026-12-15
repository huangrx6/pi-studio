// 仅校验和规范化持久化规则。工具调用的风险判断与决策由 permissions 负责。
const PERMISSION_MODES = Object.freeze(['ask', 'smart', 'full']);
const PERMISSION_DECISIONS = Object.freeze(['allow', 'ask', 'deny']);
const PRESET_DEFAULTS = Object.freeze({
  ask: 'ask',
  smart: 'ask',
  full: 'allow',
});
const MAX_TOOL_ENTRIES = 256;
const MAX_RULES = 128;
const MAX_WORKSPACE_POLICIES = 512;
const MAX_SESSION_POLICIES = 2_000;
const MAX_PATTERN_LENGTH = 200;
const MAX_RULE_LABEL = 120;
const TOOL_PATTERN = /^[A-Za-z0-9_.:*-]{1,160}$/;
const RULE_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function presetDefault(mode) {
  return PRESET_DEFAULTS[mode] || PRESET_DEFAULTS.smart;
}

function defaultPolicy(mode = 'smart') {
  const preset = PERMISSION_MODES.includes(mode) ? mode : 'smart';
  return {
    version: 1,
    preset,
    default: presetDefault(preset),
    tools: {},
    rules: [],
  };
}

function normalizeToolPattern(value) {
  if (typeof value !== 'string') return '';
  const pattern = value.trim();
  if (!TOOL_PATTERN.test(pattern) || RESERVED_OBJECT_KEYS.has(pattern)) return '';
  // A wildcard is allowed, arbitrary regex syntax is not.
  if (/[^A-Za-z0-9_.:*-]/.test(pattern)) return '';
  return pattern;
}

function safeString(value, maximum) {
  return typeof value === 'string' ? value.slice(0, maximum) : '';
}

function normalizePathPattern(value) {
  return safeString(value, MAX_PATTERN_LENGTH)
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\//, '');
}

function normalizeRule(value, index, strict) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (strict) throw new Error(`权限规则 ${index + 1} 必须是对象`);
    return undefined;
  }
  const decision = PERMISSION_DECISIONS.includes(value.decision) ? value.decision : '';
  const tool = normalizeToolPattern(value.match?.tool || value.tool);
  if (!decision || !tool) {
    if (strict) throw new Error(`权限规则 ${index + 1} 需要有效的 tool 和 decision`);
    return undefined;
  }
  const commandPrefix = safeString(value.match?.commandPrefix, MAX_PATTERN_LENGTH).trim();
  const commandExact = safeString(value.match?.commandExact, MAX_PATTERN_LENGTH).trim();
  const pathGlob = normalizePathPattern(value.match?.pathGlob);
  const pathExact = normalizePathPattern(value.match?.pathExact);
  const pathWithin = value.match?.pathWithin === 'workspace' ? 'workspace' : '';
  if (commandPrefix && commandExact) {
    if (strict) throw new Error(`权限规则 ${index + 1} 不能同时设置 commandPrefix 和 commandExact`);
    return undefined;
  }
  if ([pathGlob, pathExact, pathWithin].filter(Boolean).length > 1) {
    if (strict) throw new Error(`权限规则 ${index + 1} 只能设置一种路径条件`);
    return undefined;
  }
  const id = typeof value.id === 'string' && RULE_ID.test(value.id)
    ? value.id
    : `rule-${index + 1}`;
  const label = safeString(value.label, MAX_RULE_LABEL).trim();
  return {
    id,
    label,
    decision,
    match: {
      tool,
      ...(commandPrefix ? { commandPrefix } : {}),
      ...(commandExact ? { commandExact } : {}),
      ...(pathGlob ? { pathGlob } : {}),
      ...(pathExact ? { pathExact } : {}),
      ...(pathWithin ? { pathWithin } : {}),
    },
  };
}

function normalizePolicy(value, options = {}) {
  const strict = options.strict === true;
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const preset = PERMISSION_MODES.includes(source.preset)
    ? source.preset
    : strict
      ? undefined
      : 'smart';
  if (!preset && strict) throw new Error('无效的权限模式');
  const fallback = preset || 'smart';
  if (strict && source.default !== undefined && !PERMISSION_DECISIONS.includes(source.default)) {
    throw new Error('无效的默认权限决定');
  }
  const defaultDecision = PERMISSION_DECISIONS.includes(source.default)
    ? source.default
    : presetDefault(fallback);
  if (strict && source.tools !== undefined && (
    !source.tools
    || typeof source.tools !== 'object'
    || Array.isArray(source.tools)
  )) {
    throw new Error('工具权限必须是对象');
  }
  const rawTools = source.tools && typeof source.tools === 'object' && !Array.isArray(source.tools)
    ? source.tools
    : {};
  const tools = {};
  for (const [rawPattern, rawDecision] of Object.entries(rawTools).slice(0, MAX_TOOL_ENTRIES)) {
    const pattern = normalizeToolPattern(rawPattern);
    if (!pattern || !PERMISSION_DECISIONS.includes(rawDecision)) {
      if (strict) throw new Error(`无效的工具权限：${rawPattern}`);
      continue;
    }
    Object.defineProperty(tools, pattern, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: rawDecision,
    });
  }
  if (strict && source.rules !== undefined && !Array.isArray(source.rules)) {
    throw new Error('权限规则必须是数组');
  }
  const rawRules = Array.isArray(source.rules) ? source.rules.slice(0, MAX_RULES) : [];
  const rules = rawRules
    .map((rule, index) => normalizeRule(rule, index, strict))
    .filter(Boolean);
  const ids = new Set();
  for (const rule of rules) {
    let suffix = 2;
    while (ids.has(rule.id)) rule.id = `${rule.id}-${suffix++}`;
    ids.add(rule.id);
  }
  return {
    version: 1,
    preset: fallback,
    default: defaultDecision,
    tools,
    rules,
  };
}

function normalizePolicyStore(value, options = {}) {
  const strict = options.strict === true;
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const workspaces = {};
  const workspaceEntries = Object.entries(
    source.workspaces && typeof source.workspaces === 'object' && !Array.isArray(source.workspaces)
      ? source.workspaces
      : {},
  ).filter(([cwd]) => (
    typeof cwd === 'string'
    && cwd.trim()
    && !RESERVED_OBJECT_KEYS.has(cwd)
  ));
  for (const [cwd, policy] of workspaceEntries.slice(-MAX_WORKSPACE_POLICIES)) {
    try {
      workspaces[cwd] = normalizePolicy(policy, { strict });
    } catch (error) {
      if (strict) throw error;
    }
  }
  const sessions = {};
  const sessionEntries = Object.entries(
    source.sessions && typeof source.sessions === 'object' && !Array.isArray(source.sessions)
      ? source.sessions
      : {},
  ).filter(([sessionId]) => (
    typeof sessionId === 'string'
    && sessionId.trim()
    && sessionId.length <= 256
    && !RESERVED_OBJECT_KEYS.has(sessionId)
  ));
  for (const [sessionId, policy] of sessionEntries.slice(-MAX_SESSION_POLICIES)) {
    try {
      sessions[sessionId] = normalizePolicy(policy, { strict });
    } catch (error) {
      if (strict) throw error;
    }
  }
  return {
    version: 1,
    user: normalizePolicy(source.user, { strict }),
    workspaces,
    sessions,
  };
}

module.exports = {
  MAX_PATTERN_LENGTH,
  MAX_RULE_LABEL,
  PERMISSION_DECISIONS,
  PERMISSION_MODES,
  PRESET_DEFAULTS,
  defaultPolicy,
  normalizePolicy,
  normalizePolicyStore,
  normalizeToolPattern,
  presetDefault,
  safeString,
};
