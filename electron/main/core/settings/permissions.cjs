const path = require('node:path');
const { normalizeProfileIcon } = require('../profile-icon.cjs');
const { getStudioDatabase } = require('../studio-db.cjs');
const {
  defaultPolicy: defaultPermissionPolicy,
  normalizePolicy: normalizePermissionPolicy,
  normalizePolicyStore: normalizePermissionStore,
  presetDefault: permissionPresetDefault,
} = require('./permission-policy.cjs');
const {
  KEYS,
  RESERVED_OBJECT_KEYS,
  clone,
  canonicalWorkspaceKey,
  normalizeWorkspaceScope,
  assertWorkspaceScope,
} = require('./store.cjs');

const PERMISSION_MODES = new Set(['ask', 'smart', 'full']);

const MAX_SESSION_POLICY_ID = 256;

function safePermissionTools(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => !RESERVED_OBJECT_KEYS.has(name)),
  );
}

function normalizePermissionPolicySource(value, fallbackPreset) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
  return {
    preset: PERMISSION_MODES.has(source.preset) ? source.preset : fallbackPreset,
    default: source.default,
    tools: safePermissionTools(source.tools),
    rules: source.rules,
  };
}

function normalizePermissionScopeMap(value, fallbackPreset, scope) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, policy]) => {
      const validId = scope === 'workspace'
        ? path.isAbsolute(id)
        : id.trim() && id.length <= MAX_SESSION_POLICY_ID;
      const normalizedId = scope === 'workspace' ? path.resolve(id) : id.trim();
      return !RESERVED_OBJECT_KEYS.has(id) && validId
        ? [[normalizedId, normalizePermissionPolicySource(policy, fallbackPreset)]]
        : [];
    }),
  );
}

function assertSafePermissionPolicy(value) {
  const tools = value && typeof value === 'object' && !Array.isArray(value)
    ? value.tools
    : undefined;
  if (tools && typeof tools === 'object' && !Array.isArray(tools)) {
    if (Object.keys(tools).some((key) => RESERVED_OBJECT_KEYS.has(key))) {
      throw new Error('工具权限不能使用原型敏感名称');
    }
  }
}

function assertSafePermissionStore(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  assertSafePermissionPolicy(value.user);
  for (const [scope, map] of [
    ['workspace', value.workspaces],
    ['session', value.sessions],
  ]) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const [id, policy] of Object.entries(map)) {
      if (RESERVED_OBJECT_KEYS.has(id)) {
        throw new Error(`权限 ${scope} 范围不能使用原型敏感名称`);
      }
      assertSafePermissionPolicy(policy);
    }
  }
}

function getPermissionMode() {
  return getPermissionPolicyStore().user.preset;
}

function getPermissionPolicyStore() {
  const db = getStudioDatabase();
  const legacyMode = db.getSettingWithRecovery(
    KEYS.permissionMode,
    'smart',
    (value) => (PERMISSION_MODES.has(value) ? value : 'smart'),
  );
  const rawPolicy = db.getSetting(KEYS.permissionPolicy, undefined);
  const policyMode = rawPolicy
    && typeof rawPolicy === 'object'
    && !Array.isArray(rawPolicy)
    && rawPolicy.user
    && typeof rawPolicy.user === 'object'
    && !Array.isArray(rawPolicy.user)
    && PERMISSION_MODES.has(rawPolicy.user.preset)
    ? rawPolicy.user.preset
    : '';
  const fallbackMode = policyMode || legacyMode;
  const store = db.getSettingWithRecovery(
    KEYS.permissionPolicy,
    undefined,
    (value) => {
      const source = value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : {};
      return normalizePermissionStore({
        version: 1,
        user: normalizePermissionPolicySource(
          source.user || defaultPermissionPolicy(fallbackMode),
          fallbackMode,
        ),
        workspaces: normalizePermissionScopeMap(source.workspaces, 'smart', 'workspace'),
        sessions: normalizePermissionScopeMap(source.sessions, 'smart', 'session'),
      });
    },
  );
  if (store.user.preset !== legacyMode) {
    try {
      db.setSetting(KEYS.permissionMode, store.user.preset);
    } catch {
      // The policy remains authoritative for this read even if legacy mirrors lag.
    }
  }
  return store;
}

function savePermissionPolicyStore(value) {
  assertSafePermissionStore(value);
  const next = normalizePermissionStore(value, { strict: true });
  getStudioDatabase().setSetting(KEYS.permissionPolicy, next);
  return next;
}

const PERMISSION_PROFILE_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const MAX_PERMISSION_PROFILES = 24;
const DEFAULT_PERMISSION_PROFILE_IDS = Object.freeze({
  smart: 'smart-default',
  ask: 'strict-ask',
  full: 'full-access',
});

function builtinPermissionProfiles(userPolicy) {
  return {
    [DEFAULT_PERMISSION_PROFILE_IDS.smart]: {
      id: DEFAULT_PERMISSION_PROFILE_IDS.smart,
      name: '帮我批准（默认）',
      description: '只自动允许明确的只读工具；风险或未知工具仍会确认。',
      builtin: true,
      icon: null,
      policy: userPolicy?.preset === 'smart'
        ? normalizePermissionPolicy(userPolicy)
        : defaultPermissionPolicy('smart'),
    },
    [DEFAULT_PERMISSION_PROFILE_IDS.ask]: {
      id: DEFAULT_PERMISSION_PROFILE_IDS.ask,
      name: '严格确认',
      description: '所有工具调用逐次确认，适合临时对话或高敏感操作。',
      builtin: true,
      icon: null,
      policy: userPolicy?.preset === 'ask'
        ? normalizePermissionPolicy(userPolicy)
        : defaultPermissionPolicy('ask'),
    },
    [DEFAULT_PERMISSION_PROFILE_IDS.full]: {
      id: DEFAULT_PERMISSION_PROFILE_IDS.full,
      name: '完全权限',
      description: '普通工具直接执行，仅拦截高危命令与显式规则。',
      builtin: true,
      icon: null,
      policy: userPolicy?.preset === 'full'
        ? normalizePermissionPolicy(userPolicy)
        : defaultPermissionPolicy('full'),
    },
  };
}

function isBuiltinPermissionProfileId(id) {
  return id === DEFAULT_PERMISSION_PROFILE_IDS.smart
    || id === DEFAULT_PERMISSION_PROFILE_IDS.ask
    || id === DEFAULT_PERMISSION_PROFILE_IDS.full;
}

/** 内置方案与自己代表的模式绑定；读路径会「自愈」漂移，因此写入必须直接拒绝。 */
const BUILTIN_PROFILE_PRESETS = Object.freeze({
  [DEFAULT_PERMISSION_PROFILE_IDS.smart]: 'smart',
  [DEFAULT_PERMISSION_PROFILE_IDS.ask]: 'ask',
  [DEFAULT_PERMISSION_PROFILE_IDS.full]: 'full',
});

function normalizePermissionProfile(value, fallback, { strict = false } = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const base = fallback || builtinPermissionProfiles()[DEFAULT_PERMISSION_PROFILE_IDS.smart];
  const id = typeof source.id === 'string' && PERMISSION_PROFILE_ID.test(source.id) && !RESERVED_OBJECT_KEYS.has(source.id)
    ? source.id
    : base.id;
  const name = typeof source.name === 'string' && source.name.trim()
    ? source.name.trim().slice(0, 80)
    : base.name;
  const description = typeof source.description === 'string'
    ? source.description.trim().slice(0, 240)
    : (base.description || '');
  const policySource = source.policy && typeof source.policy === 'object' && !Array.isArray(source.policy)
    ? source.policy
    : base.policy;
  const policy = normalizePermissionPolicy(policySource, { strict });
  return {
    id,
    name,
    description,
    builtin: isBuiltinPermissionProfileId(id),
    icon: normalizeProfileIcon(source.icon === undefined ? base.icon : source.icon),
    policy,
  };
}

function initialMainProfileIdForUserPolicy(policy) {
  if (policy?.preset === 'full') return DEFAULT_PERMISSION_PROFILE_IDS.full;
  if (policy?.preset === 'ask') return DEFAULT_PERMISSION_PROFILE_IDS.ask;
  return DEFAULT_PERMISSION_PROFILE_IDS.smart;
}

function getPermissionProfilesStore() {
  const db = getStudioDatabase();
  const policyStore = getPermissionPolicyStore();
  const builtins = builtinPermissionProfiles(policyStore.user);
  const raw = db.getSetting(KEYS.permissionProfiles, undefined);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      version: 1,
      mainProfileId: initialMainProfileIdForUserPolicy(policyStore.user),
      workspaceProfiles: {},
      temporaryProfileId: DEFAULT_PERMISSION_PROFILE_IDS.ask,
      profiles: builtins,
    };
  }
  const rawProfiles = raw.profiles && typeof raw.profiles === 'object' && !Array.isArray(raw.profiles)
    ? raw.profiles
    : {};
  let smartProfile = normalizePermissionProfile(
    rawProfiles[DEFAULT_PERMISSION_PROFILE_IDS.smart],
    builtins[DEFAULT_PERMISSION_PROFILE_IDS.smart],
  );
  let askProfile = normalizePermissionProfile(
    rawProfiles[DEFAULT_PERMISSION_PROFILE_IDS.ask],
    builtins[DEFAULT_PERMISSION_PROFILE_IDS.ask],
  );
  let fullProfile = normalizePermissionProfile(
    rawProfiles[DEFAULT_PERMISSION_PROFILE_IDS.full],
    builtins[DEFAULT_PERMISSION_PROFILE_IDS.full],
  );
  let migratedMainId = '';
  let needsHealPersist = false;
  // Guard against older migrations / mode-sync writes that corrupted a builtin profile's preset.
  if (smartProfile.policy.preset !== 'smart') {
    const misassignedPreset = smartProfile.policy.preset;
    migratedMainId = initialMainProfileIdForUserPolicy(smartProfile.policy);
    if (misassignedPreset === 'full' && !rawProfiles[DEFAULT_PERMISSION_PROFILE_IDS.full]) {
      fullProfile = { ...fullProfile, policy: clone(smartProfile.policy) };
    } else if (misassignedPreset === 'ask' && !rawProfiles[DEFAULT_PERMISSION_PROFILE_IDS.ask]) {
      askProfile = { ...askProfile, policy: clone(smartProfile.policy) };
    }
    smartProfile = { ...smartProfile, policy: defaultPermissionPolicy('smart') };
    needsHealPersist = true;
  }
  if (askProfile.policy.preset !== 'ask') {
    if (!migratedMainId && raw.mainProfileId === DEFAULT_PERMISSION_PROFILE_IDS.ask) {
      migratedMainId = initialMainProfileIdForUserPolicy(askProfile.policy);
    }
    askProfile = { ...askProfile, policy: defaultPermissionPolicy('ask') };
    needsHealPersist = true;
  }
  if (fullProfile.policy.preset !== 'full') {
    if (!migratedMainId && raw.mainProfileId === DEFAULT_PERMISSION_PROFILE_IDS.full) {
      migratedMainId = initialMainProfileIdForUserPolicy(fullProfile.policy);
    }
    fullProfile = { ...fullProfile, policy: defaultPermissionPolicy('full') };
    needsHealPersist = true;
  }
  const profiles = {
    [DEFAULT_PERMISSION_PROFILE_IDS.smart]: smartProfile,
    [DEFAULT_PERMISSION_PROFILE_IDS.ask]: askProfile,
    [DEFAULT_PERMISSION_PROFILE_IDS.full]: fullProfile,
  };
  for (const [id, entry] of Object.entries(rawProfiles)) {
    if (Object.keys(profiles).length >= MAX_PERMISSION_PROFILES) break;
    if (!PERMISSION_PROFILE_ID.test(id) || RESERVED_OBJECT_KEYS.has(id) || isBuiltinPermissionProfileId(id)) continue;
    profiles[id] = {
      ...normalizePermissionProfile({ ...(entry || {}), id }, {
        id,
        name: id,
        description: '',
        builtin: false,
        policy: defaultPermissionPolicy('smart'),
      }),
      builtin: false,
    };
  }
  const workspaceProfiles = {};
  if (raw.workspaceProfiles && typeof raw.workspaceProfiles === 'object' && !Array.isArray(raw.workspaceProfiles)) {
    for (const [rawCwd, profileId] of Object.entries(raw.workspaceProfiles)) {
      if (RESERVED_OBJECT_KEYS.has(rawCwd)) continue;
      const cwd = canonicalWorkspaceKey(rawCwd);
      if (!cwd || !path.isAbsolute(cwd) || typeof profileId !== 'string' || !Object.hasOwn(profiles, profileId)) continue;
      workspaceProfiles[cwd] = profileId;
    }
  }
  let mainProfileId = typeof raw.mainProfileId === 'string' && Object.hasOwn(profiles, raw.mainProfileId)
    ? raw.mainProfileId
    : initialMainProfileIdForUserPolicy(policyStore.user);
  if (migratedMainId && isBuiltinPermissionProfileId(mainProfileId)) {
    mainProfileId = migratedMainId;
  }
  const temporaryProfileId = typeof raw.temporaryProfileId === 'string' && Object.hasOwn(profiles, raw.temporaryProfileId)
    ? raw.temporaryProfileId
    : DEFAULT_PERMISSION_PROFILE_IDS.ask;
  const resolved = {
    version: 1,
    mainProfileId,
    workspaceProfiles,
    temporaryProfileId,
    profiles,
  };
  if (needsHealPersist) {
    db.setSetting(KEYS.permissionProfiles, resolved);
  }
  return resolved;
}

function getPermissionProfilesSnapshot(cwd = '') {
  const store = getPermissionProfilesStore();
  const workspace = canonicalWorkspaceKey(cwd);
  const workspaceProfileId = workspace ? store.workspaceProfiles[workspace] || '' : '';
  return {
    version: store.version,
    mainProfileId: store.mainProfileId,
    workspaceProfileId,
    activeMainProfileId: workspaceProfileId || store.mainProfileId,
    temporaryProfileId: store.temporaryProfileId,
    profiles: Object.values(store.profiles)
      .sort((left, right) => Number(right.builtin) - Number(left.builtin) || left.name.localeCompare(right.name))
      .map(clone),
    storage: `SQLite · ${KEYS.permissionProfiles}`,
  };
}

function getPermissionProfileById(id) {
  if (!id) return undefined;
  const store = getPermissionProfilesStore();
  return store.profiles[id] ? clone(store.profiles[id]) : undefined;
}

function getTemporaryPermissionPolicy() {
  const store = getPermissionProfilesStore();
  const profile = store.profiles[store.temporaryProfileId] || store.profiles[DEFAULT_PERMISSION_PROFILE_IDS.ask];
  return clone(profile.policy);
}

function syncUserPermissionProfile(policy) {
  const db = getStudioDatabase();
  if (!Object.hasOwn(db.getSettings(), KEYS.permissionProfiles)) return;
  const store = getPermissionProfilesStore();
  let targetId = store.mainProfileId;
  // Never overwrite a builtin profile with a different preset when switching quick modes;
  // switch mainProfileId to the matching builtin profile instead.
  if (isBuiltinPermissionProfileId(targetId)) {
    const matchingBuiltinId = initialMainProfileIdForUserPolicy(policy);
    if (Object.hasOwn(store.profiles, matchingBuiltinId)) {
      targetId = matchingBuiltinId;
      store.mainProfileId = matchingBuiltinId;
    }
  }
  if (Object.hasOwn(store.profiles, targetId)) {
    store.profiles[targetId] = {
      ...store.profiles[targetId],
      policy: clone(policy),
    };
    db.setSetting(KEYS.permissionProfiles, store);
  }
}

function savePermissionProfile(input = {}) {
  const db = getStudioDatabase();
  const payload = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const source = payload.profile && typeof payload.profile === 'object' && !Array.isArray(payload.profile)
    ? payload.profile
    : payload;
  return db.transaction(() => {
    const store = getPermissionProfilesStore();
    const id = typeof source.id === 'string' ? source.id.trim() : store.mainProfileId;
    if (!PERMISSION_PROFILE_ID.test(id) || RESERVED_OBJECT_KEYS.has(id)) {
      throw new Error('权限方案 ID 需要 2–64 个小写字母、数字、点、横线或下划线');
    }
    const exists = Object.hasOwn(store.profiles, id);
    if (payload.mode === 'create' && exists) throw new Error('这个权限方案 ID 已存在，请使用其他 ID。');
    if (payload.mode === 'edit' && !exists) throw new Error('这份权限方案已被删除。');
    if (!exists && Object.keys(store.profiles).length >= MAX_PERMISSION_PROFILES) {
      throw new Error(`最多保存 ${MAX_PERMISSION_PROFILES} 个权限方案`);
    }
    const fallback = store.profiles[id] || {
      id,
      name: id,
      description: '',
      builtin: false,
      policy: defaultPermissionPolicy('smart'),
    };
    assertSafePermissionPolicy(source.policy);
    const next = normalizePermissionProfile({ ...fallback, ...source, id }, fallback, { strict: true });
    if (isBuiltinPermissionProfileId(id) && next.policy.preset !== BUILTIN_PROFILE_PRESETS[id]) {
      // 读路径会把内置方案重置回它代表的模式，静默写库只会让用户的修改凭空消失。
      throw new Error('内置权限方案的模式固定，请另存为自定义方案，或在顶部快速切换模式');
    }
    if (!isBuiltinPermissionProfileId(id)) next.builtin = false;
    store.profiles[id] = next;
    db.setSetting(KEYS.permissionProfiles, store);

    if (source.policy === undefined) return getPermissionProfilesSnapshot(payload.cwd);
    const policyStore = getPermissionPolicyStore();
    let policyChanged = false;
    if (store.mainProfileId === id) {
      policyStore.user = clone(next.policy);
      db.setSetting(KEYS.permissionMode, next.policy.preset);
      policyChanged = true;
    }
    for (const [workspace, boundId] of Object.entries(store.workspaceProfiles)) {
      if (boundId === id) {
        policyStore.workspaces[workspace] = clone(next.policy);
        policyChanged = true;
      }
    }
    if (policyChanged) savePermissionPolicyStore(policyStore);
    return getPermissionProfilesSnapshot(payload.cwd);
  });
}

function selectPermissionProfile(payload = {}) {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const scope = input.scope;
  if (!['global', 'workspace', 'inherit', 'temporary'].includes(scope)) {
    throw new Error('权限方案应用范围无效');
  }
  const requestedCwd = typeof input.cwd === 'string' ? input.cwd.trim() : '';
  const workspace = requestedCwd && path.isAbsolute(requestedCwd) ? path.resolve(requestedCwd) : '';
  if ((scope === 'workspace' || scope === 'inherit') && !workspace) {
    throw new Error('工作区权限范围需要绝对工作区路径');
  }
  const db = getStudioDatabase();
  return db.transaction(() => {
    const store = getPermissionProfilesStore();
    const policyStore = getPermissionPolicyStore();
    if (scope === 'inherit') {
      delete store.workspaceProfiles[workspace];
      delete policyStore.workspaces[workspace];
      db.setSetting(KEYS.permissionProfiles, store);
      savePermissionPolicyStore(policyStore);
      return getPermissionProfilesSnapshot(workspace);
    }
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (!PERMISSION_PROFILE_ID.test(id) || !Object.hasOwn(store.profiles, id)) {
      throw new Error('指定的权限方案不存在');
    }
    const chosen = store.profiles[id];
    if (scope === 'temporary') {
      store.temporaryProfileId = id;
    } else if (scope === 'workspace') {
      store.workspaceProfiles[workspace] = id;
      policyStore.workspaces[workspace] = clone(chosen.policy);
      savePermissionPolicyStore(policyStore);
    } else {
      store.mainProfileId = id;
      policyStore.user = clone(chosen.policy);
      db.setSetting(KEYS.permissionMode, chosen.policy.preset);
      savePermissionPolicyStore(policyStore);
    }
    db.setSetting(KEYS.permissionProfiles, store);
    return getPermissionProfilesSnapshot(scope === 'global' ? '' : workspace || requestedCwd);
  });
}

function resetPermissionProfile(payload = {}) {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = typeof input.id === 'string' ? input.id.trim() : DEFAULT_PERMISSION_PROFILE_IDS.smart;
  const db = getStudioDatabase();
  return db.transaction(() => {
    const store = getPermissionProfilesStore();
    if (!Object.hasOwn(store.profiles, id)) throw new Error('指定的权限方案不存在');
    const current = store.profiles[id];
    const builtins = builtinPermissionProfiles();
    const baseline = builtins[id] || {
      id,
      name: current.name,
      description: '',
      builtin: false,
      policy: defaultPermissionPolicy('smart'),
    };
    store.profiles[id] = {
      ...clone(baseline),
      id,
      name: current.builtin ? baseline.name : current.name,
      builtin: current.builtin,
      icon: current.icon,
    };
    db.setSetting(KEYS.permissionProfiles, store);
    const policyStore = getPermissionPolicyStore();
    let policyChanged = false;
    if (store.mainProfileId === id) {
      policyStore.user = clone(store.profiles[id].policy);
      db.setSetting(KEYS.permissionMode, store.profiles[id].policy.preset);
      policyChanged = true;
    }
    for (const [workspace, boundId] of Object.entries(store.workspaceProfiles)) {
      if (boundId === id) {
        policyStore.workspaces[workspace] = clone(store.profiles[id].policy);
        policyChanged = true;
      }
    }
    if (policyChanged) savePermissionPolicyStore(policyStore);
    return getPermissionProfilesSnapshot(input.cwd);
  });
}

function deletePermissionProfile(payload = {}) {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (isBuiltinPermissionProfileId(id)) throw new Error('内置默认权限方案不能删除');
  const db = getStudioDatabase();
  return db.transaction(() => {
    const store = getPermissionProfilesStore();
    if (!PERMISSION_PROFILE_ID.test(id) || !Object.hasOwn(store.profiles, id)) {
      throw new Error('指定的权限方案不存在');
    }
    delete store.profiles[id];
    const policyStore = getPermissionPolicyStore();
    let policyChanged = false;
    for (const [workspace, boundId] of Object.entries(store.workspaceProfiles)) {
      if (boundId === id) {
        delete store.workspaceProfiles[workspace];
        delete policyStore.workspaces[workspace];
        policyChanged = true;
      }
    }
    if (store.mainProfileId === id) {
      store.mainProfileId = DEFAULT_PERMISSION_PROFILE_IDS.smart;
      policyStore.user = clone(store.profiles[DEFAULT_PERMISSION_PROFILE_IDS.smart].policy);
      db.setSetting(KEYS.permissionMode, policyStore.user.preset);
      policyChanged = true;
    }
    if (store.temporaryProfileId === id) {
      store.temporaryProfileId = DEFAULT_PERMISSION_PROFILE_IDS.ask;
    }
    if (policyChanged) savePermissionPolicyStore(policyStore);
    db.setSetting(KEYS.permissionProfiles, store);
    return getPermissionProfilesSnapshot(input.cwd);
  });
}

function canonicalPermissionSessionId(value) {
  const sessionId = typeof value === 'string' ? value.trim() : '';
  if (!sessionId) return '';
  try {
    return String(getStudioDatabase().getConversation(sessionId)?.publicId || sessionId);
  } catch {
    return sessionId;
  }
}

function assertSessionScope(sessionId) {
  if (
    !sessionId
    || RESERVED_OBJECT_KEYS.has(sessionId)
    || sessionId.length > MAX_SESSION_POLICY_ID
  ) {
    throw new Error('会话权限范围需要有效会话 ID');
  }
}

function setPermissionMode(mode, options = {}) {
  if (!PERMISSION_MODES.has(mode)) throw new Error('无效的权限模式');
  if (
    options.scope !== undefined
    && options.scope !== 'user'
    && options.scope !== 'workspace'
    && options.scope !== 'session'
  ) {
    throw new Error('无效的权限作用域');
  }
  const scope = options.scope ?? 'user';
  const cwd = normalizeWorkspaceScope(options.cwd, scope === 'workspace');
  const sessionId = canonicalPermissionSessionId(options.sessionId);
  const store = getPermissionPolicyStore();
  if (scope === 'session') assertSessionScope(sessionId);
  const current = scope === 'workspace'
    ? store.workspaces[cwd] || store.user
    : scope === 'session'
      ? store.sessions[sessionId]
        || (cwd ? store.workspaces[cwd] : undefined)
        || store.user
      : store.user;
  const nextPolicy = {
    ...current,
    preset: mode,
    default: permissionPresetDefault(mode),
  };
  if (scope === 'workspace') store.workspaces[cwd] = normalizePermissionPolicy(nextPolicy);
  else if (scope === 'session') store.sessions[sessionId] = normalizePermissionPolicy(nextPolicy);
  else store.user = normalizePermissionPolicy(nextPolicy);
  savePermissionPolicyStore(store);
  if (scope === 'user') {
    getStudioDatabase().setSetting(KEYS.permissionMode, mode);
    syncUserPermissionProfile(store.user);
  }
  return mode;
}

function setPermissionPolicy({ scope = 'user', cwd = '', sessionId = '', policy } = {}) {
  const store = getPermissionPolicyStore();
  const normalized = normalizePermissionPolicy(policy, { strict: true });
  if (scope === 'workspace') {
    store.workspaces[assertWorkspaceScope(cwd)] = normalized;
  } else if (scope === 'session') {
    const id = canonicalPermissionSessionId(sessionId);
    assertSessionScope(id);
    store.sessions[id] = normalized;
  } else if (scope === 'user') {
    store.user = normalized;
    getStudioDatabase().setSetting(KEYS.permissionMode, normalized.preset);
    syncUserPermissionProfile(normalized);
  } else {
    throw new Error('无效的权限策略范围');
  }
  savePermissionPolicyStore(store);
  return normalized;
}

function resetPermissionPolicy({ scope = 'user', cwd = '', sessionId = '' } = {}) {
  const store = getPermissionPolicyStore();
  if (scope === 'workspace') {
    delete store.workspaces[assertWorkspaceScope(cwd)];
  } else if (scope === 'session') {
    const id = canonicalPermissionSessionId(sessionId);
    assertSessionScope(id);
    delete store.sessions[id];
  } else if (scope === 'user') {
    store.user = defaultPermissionPolicy('smart');
    getStudioDatabase().setSetting(KEYS.permissionMode, 'smart');
    syncUserPermissionProfile(store.user);
  } else {
    throw new Error('无效的权限策略范围');
  }
  savePermissionPolicyStore(store);
  return store;
}

function deletePermissionPoliciesForWorkspace(cwd, sessionIds = []) {
  let workspace;
  try {
    workspace = normalizeWorkspaceScope(cwd, true);
  } catch {
    return false;
  }
  const store = getPermissionPolicyStore();
  let changed = false;
  if (Object.hasOwn(store.workspaces, workspace)) {
    delete store.workspaces[workspace];
    changed = true;
  }
  for (const sessionId of sessionIds) {
    const id = canonicalPermissionSessionId(sessionId);
    if (
      !id
      || id.length > MAX_SESSION_POLICY_ID
      || RESERVED_OBJECT_KEYS.has(id)
      || !Object.hasOwn(store.sessions, id)
    ) continue;
    delete store.sessions[id];
    changed = true;
  }
  if (changed) savePermissionPolicyStore(store);
  return changed;
}

module.exports = {
  DEFAULT_PERMISSION_PROFILE_IDS,
  MAX_SESSION_POLICY_ID,
  PERMISSION_MODES,
  canonicalPermissionSessionId,
  deletePermissionPoliciesForWorkspace,
  deletePermissionProfile,
  getPermissionMode,
  getPermissionPolicyStore,
  getPermissionProfileById,
  getPermissionProfilesSnapshot,
  getPermissionProfilesStore,
  getTemporaryPermissionPolicy,
  resetPermissionPolicy,
  resetPermissionProfile,
  savePermissionPolicyStore,
  savePermissionProfile,
  selectPermissionProfile,
  setPermissionMode,
  setPermissionPolicy,
};
