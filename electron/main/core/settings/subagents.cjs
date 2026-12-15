const path = require('node:path');
const { getStudioDatabase } = require('../studio-db.cjs');
const {
  MODEL_REF: SUBAGENT_MODEL_REF,
  TOOL_NAME: SUBAGENT_TOOL_NAME,
  THINKING_LEVELS: SUBAGENT_THINKING_LEVELS,
  normalizeConfig: normalizeSubagentConfig,
} = require('./subagent-defaults.cjs');
const {
  KEYS,
  RESERVED_OBJECT_KEYS,
  readSettingWithRecovery,
  canonicalWorkspaceKey,
} = require('./store.cjs');


const SUBAGENT_INTEGER_BOUNDS = Object.freeze({
  maxConcurrent: [1, 16],
  maxSpawns: [1, 100],
  waitTimeoutMs: [1_000, 600_000],
  taskTimeoutMs: [1_000, 86_400_000],
  supervisorTimeoutMs: [1_000, 86_400_000],
  worktreeLimit: [1, 50],
  budgetTokens: [0, 100_000_000],
});

function getSubagentConfig(scope = 'user', cwd = '') {
  const settings = getSubagentStore();
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return {};
  const user = settings.user && typeof settings.user === 'object' && !Array.isArray(settings.user)
    ? settings.user
    : {};
  if (scope === 'project') {
    const workspace = canonicalWorkspaceKey(cwd);
    const project = settings.projects && typeof settings.projects === 'object'
      ? settings.projects[workspace]
      : undefined;
    if (!project || typeof project !== 'object' || Array.isArray(project)) return {};
    if (Number(settings.version) >= 2) return project;
    // Project settings are overrides. Older builds stored a normalized copy of
    // every field, which silently froze workspace rows when the user defaults
    // changed. Treat values equal to the user row as inherited overrides.
    return Object.fromEntries(Object.entries(project).filter(([key, value]) => (
      !Object.hasOwn(user, key)
      || JSON.stringify(value) !== JSON.stringify(user[key])
    )));
  }
  return user;
}

function reconcileSubagentThinking(config) {
  const output = { ...config };
  const defaultRank = SUBAGENT_THINKING_LEVELS.indexOf(output.defaultThinking);
  const maximumRank = SUBAGENT_THINKING_LEVELS.indexOf(output.maxThinking);
  if (defaultRank > maximumRank && defaultRank >= 0 && maximumRank >= 0) {
    output.defaultThinking = output.maxThinking;
  }
  return output;
}

function validSubagentInteger(value, [minimum, maximum]) {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= minimum
    && value <= maximum;
}

function normalizeSubagentOverridesV2(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const source = value;
  const picked = {};
  if (typeof source.defaultModel === 'string') {
    const model = source.defaultModel.trim();
    if (!model || SUBAGENT_MODEL_REF.test(model)) picked.defaultModel = model;
  }
  for (const key of ['defaultThinking', 'maxThinking']) {
    if (
      typeof source[key] === 'string'
      && (source[key] === '' || SUBAGENT_THINKING_LEVELS.includes(source[key]))
    ) {
      picked[key] = source[key];
    }
  }
  if (Array.isArray(source.allowedTools)) {
    picked.allowedTools = [...new Set(source.allowedTools
      .filter((name) => typeof name === 'string')
      .map((name) => name.trim())
      .filter((name) => SUBAGENT_TOOL_NAME.test(name)))]
      .slice(0, 256);
  }
  for (const key of ['backgroundEnabled', 'supervisorEnabled']) {
    if (typeof source[key] === 'boolean') picked[key] = source[key];
  }
  if (source.defaultMode === 'foreground' || source.defaultMode === 'background') {
    picked.defaultMode = source.defaultMode;
  }
  for (const [key, bounds] of Object.entries(SUBAGENT_INTEGER_BOUNDS)) {
    if (validSubagentInteger(source[key], bounds)) picked[key] = source[key];
  }
  if (
    typeof source.worktreeIsolation === 'string'
    && ['off', 'background', 'always'].includes(source.worktreeIsolation)
  ) {
    picked.worktreeIsolation = source.worktreeIsolation;
  }
  if (typeof source.worktreeParent === 'string' && (!source.worktreeParent || path.isAbsolute(source.worktreeParent))) {
    picked.worktreeParent = source.worktreeParent ? path.resolve(source.worktreeParent) : '';
  }
  if (
    typeof source.budgetCostUsd === 'number'
    && Number.isFinite(source.budgetCostUsd)
    && source.budgetCostUsd >= 0
    && source.budgetCostUsd <= 100_000
  ) {
    picked.budgetCostUsd = source.budgetCostUsd;
  }
  if (source.budgetAction === 'warn' || source.budgetAction === 'stop') {
    picked.budgetAction = source.budgetAction;
  }

  const normalized = normalizeSubagentConfig(picked, { strict: false });
  const output = Object.fromEntries(
    Object.keys(picked).map((key) => [key, normalized[key]]),
  );
  if (
    Object.hasOwn(picked, 'defaultModel')
    && Object.hasOwn(source, 'defaultProvider')
    && typeof source.defaultProvider === 'string'
    && source.defaultProvider === normalized.defaultProvider
  ) {
    output.defaultProvider = normalized.defaultProvider;
  }
  return reconcileSubagentThinking(output);
}

function normalizeSubagentOverridesLegacy(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return reconcileSubagentThinking(
    normalizeSubagentConfig(value, { strict: false }),
  );
}

function normalizeSubagentOverridesV2ForUser(value, user) {
  const overrides = normalizeSubagentOverridesV2(value);
  if (overrides.defaultThinking && overrides.maxThinking) {
    return reconcileSubagentThinking(overrides);
  }
  const effectiveDefault = Object.hasOwn(overrides, 'defaultThinking')
    ? overrides.defaultThinking
    : user.defaultThinking || '';
  const effectiveMaximum = Object.hasOwn(overrides, 'maxThinking')
    ? overrides.maxThinking
    : user.maxThinking || '';
  const defaultRank = SUBAGENT_THINKING_LEVELS.indexOf(effectiveDefault);
  const maximumRank = SUBAGENT_THINKING_LEVELS.indexOf(effectiveMaximum);
  if (defaultRank > maximumRank && defaultRank >= 0 && maximumRank >= 0) {
    if (Object.hasOwn(overrides, 'defaultThinking')) delete overrides.defaultThinking;
    else if (Object.hasOwn(overrides, 'maxThinking')) delete overrides.maxThinking;
  }
  return overrides;
}

function normalizeSubagentStore(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
  const version = Number(source.version) >= 2 ? 2 : 1;
  const user = source.user
    && typeof source.user === 'object'
    && !Array.isArray(source.user)
    && Object.keys(source.user).length > 0
    ? reconcileSubagentThinking(
        normalizeSubagentConfig(source.user, { strict: false }),
      )
    : {};
  const rawProjects = source.projects
    && typeof source.projects === 'object'
    && !Array.isArray(source.projects)
    ? source.projects
    : {};
  const projects = Object.fromEntries(
    Object.entries(rawProjects).flatMap(([cwd, overrides]) => {
      if (
        RESERVED_OBJECT_KEYS.has(cwd)
        || typeof cwd !== 'string'
        || !path.isAbsolute(cwd)
      ) return [];
      return [[
        path.resolve(cwd),
        version >= 2
          ? normalizeSubagentOverridesV2ForUser(overrides, user)
          : normalizeSubagentOverridesLegacy(overrides),
      ]];
    }),
  );
  return { version, user, projects };
}

function getSubagentStore() {
  return readSettingWithRecovery(
    KEYS.subagents,
    { version: 1, user: {}, projects: {} },
    normalizeSubagentStore,
  );
}

function sameSettingValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Project subagent rows store overrides only. Before the override format was
 * introduced, saves copied the complete normalized user configuration, which
 * made later user-level changes appear frozen. Only the first v2 write drops
 * inherited fields from legacy full snapshots.
 */
function cleanInheritedSubagentOverrides(projects, previousUser) {
  return Object.fromEntries(Object.entries(projects).map(([workspace, raw]) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [workspace, raw];
    const project = { ...raw };
    for (const key of Object.keys(project)) {
      if (!Object.hasOwn(previousUser, key)) continue;
      if (sameSettingValue(project[key], previousUser[key])) {
        delete project[key];
      }
    }
    return [workspace, project];
  }));
}

function setSubagentConfig(scope, cwd, value) {
  if (scope !== 'user' && scope !== 'project') throw new Error('设置范围无效');
  const workspace = scope === 'project' ? canonicalWorkspaceKey(cwd) : '';
  if (scope === 'project' && (!workspace || !path.isAbsolute(workspace))) {
    throw new Error('工作区路径无效');
  }
  const db = getStudioDatabase();
  const settings = getSubagentStore();
  const next = {
    ...settings,
    projects: { ...settings.projects },
    user: { ...settings.user },
  };
  // Migrate snapshots once. After v2, equality with a later user setting does
  // not mean an explicit project override has become inherited.
  if ((Number(next.version) || 0) < 2) {
    next.projects = cleanInheritedSubagentOverrides(next.projects, next.user);
  }
  if (scope === 'project') next.projects[workspace] = value;
  else next.user = value;
  next.version = 2;
  db.setSetting(KEYS.subagents, next);
  return value;
}

module.exports = {
  getSubagentConfig,
  getSubagentStore,
  setSubagentConfig,
};
