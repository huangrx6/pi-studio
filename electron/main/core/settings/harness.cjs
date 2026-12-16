const path = require('node:path');
const { normalizeProfileIcon } = require('../profile-icon.cjs');
const { getStudioDatabase } = require('../studio-db.cjs');
const {
  globalInstructionFile,
  globalInstructionStatus,
} = require('../studio-paths.cjs');
const {
  KEYS,
  RESERVED_OBJECT_KEYS,
  clone,
  readSettingWithRecovery,
  canonicalWorkspaceKey,
  resolveWorkspaceScopeKey,
  absoluteScopedEntries,
} = require('./store.cjs');
const { RUNTIME_POLICY_DEFAULTS, getRuntimePolicy } = require('./runtime-policy.cjs');
const { DEFAULT_SECTION_CONTENT } = require('./harness-prompts.cjs');

const HARNESS_PROFILE_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const RESERVED_HARNESS_PROFILE_IDS = new Set(['constructor', 'prototype']);
const MAX_HARNESS_PROFILES = 16;
const MAX_HARNESS_INSTRUCTIONS = 64 * 1024;
const MAX_HARNESS_SECTION_OVERRIDE = 32 * 1024;
const MAX_TOOL_GUIDANCE_ENTRIES = 64;
const TOOL_GUIDANCE_NAME = /^[A-Za-z0-9_.:-]{1,120}$/;
const HARNESS_SECTIONS = Object.freeze([
  {
    id: 'preamble',
    label: '编码身份',
    description: '声明 Weave 的编码 Agent 身份、工作方式和完成标准。',
  },
  {
    id: 'tools',
    label: '工具策略',
    description: '根据本次请求实际开放的工具体系注入使用策略。',
  },
  {
    id: 'rules',
    label: '编码规则',
    description: '约束代码检查、最小修改、验证和安全边界。',
  },
  {
    id: 'repositoryDocs',
    label: '仓库文档',
    description: '列出工作区内可用的说明文档，提醒优先读取事实来源。',
  },
  {
    id: 'projectContext',
    label: '项目指令',
    description: '先加载应用级 AGENTS.md，再从最近的 Git 或 Studio 项目边界加载到当前目录。',
  },
  {
    id: 'skills',
    label: '技能',
    description: '注入 Studio 用户级和项目级 SKILL.md。',
  },
  {
    id: 'cwd',
    label: '工作区',
    description: '告知模型当前主工作目录。',
  },
  {
    id: 'openui',
    label: '交互画板（OpenUI）',
    description: '团队画板开启自动绘图时，按需指示主模型在回答中单次流式输出官方 OpenUI Lang 画板。',
  },
  {
    id: 'addendum',
    label: '自定义补充',
    description: '注入当前 profile 的自定义 harness 指令。',
  },
]);
const HARNESS_SECTION_IDS = Object.freeze(HARNESS_SECTIONS.map((section) => section.id));
const DEFAULT_HARNESS_SECTIONS = Object.freeze(Object.fromEntries(
  HARNESS_SECTION_IDS.map((id) => [id, true]),
));
const DEFAULT_HARNESS_PROFILE = Object.freeze({
  id: 'studio-coding',
  name: 'Studio 编码基线',
  builtin: true,
  icon: null,
  sections: DEFAULT_HARNESS_SECTIONS,
  sectionOverrides: {},
  customInstructions: '',
  toolGuidance: {},
});
const TEMPORARY_HARNESS_SECTIONS = Object.freeze({
  preamble: true,
  tools: true,
  rules: false,
  repositoryDocs: false,
  projectContext: false,
  skills: false,
  cwd: false,
  openui: false,
  addendum: true,
});
const DEFAULT_TEMPORARY_HARNESS_PROFILE = Object.freeze({
  id: 'studio-temporary',
  name: '临时对话基线',
  builtin: true,
  icon: null,
  sections: TEMPORARY_HARNESS_SECTIONS,
  sectionOverrides: {},
  customInstructions: '',
  toolGuidance: {},
});
const DEFAULT_OPENUI_HARNESS_PROFILE = Object.freeze({
  id: 'studio-openui',
  name: 'OpenUI 交互画板',
  builtin: true,
  icon: null,
  sections: DEFAULT_HARNESS_SECTIONS,
  sectionOverrides: {},
  customInstructions: '',
  toolGuidance: {},
});
const BUILTIN_HARNESS_PROFILES = Object.freeze({
  [DEFAULT_HARNESS_PROFILE.id]: DEFAULT_HARNESS_PROFILE,
  [DEFAULT_TEMPORARY_HARNESS_PROFILE.id]: DEFAULT_TEMPORARY_HARNESS_PROFILE,
  [DEFAULT_OPENUI_HARNESS_PROFILE.id]: DEFAULT_OPENUI_HARNESS_PROFILE,
});

function normalizeHarnessSections(value, fallback = DEFAULT_HARNESS_SECTIONS) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(HARNESS_SECTION_IDS.map((id) => [
    id,
    typeof source[id] === 'boolean' ? source[id] : fallback[id] !== false,
  ]));
}

function normalizeToolGuidance(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .flatMap(([name, guidance]) => {
      const clean = typeof guidance === 'string' ? guidance.trim().slice(0, 1_200) : '';
      return (
        !RESERVED_OBJECT_KEYS.has(name)
        && TOOL_GUIDANCE_NAME.test(name)
        && clean
      ) ? [[name, clean]] : [];
    })
    .slice(0, MAX_TOOL_GUIDANCE_ENTRIES));
}

function normalizeSectionOverrides(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(HARNESS_SECTION_IDS.flatMap((id) => {
    const text = typeof value[id] === 'string'
      ? value[id].slice(0, MAX_HARNESS_SECTION_OVERRIDE)
      : '';
    return text.trim() ? [[id, text]] : [];
  }));
}

function normalizeHarnessProfile(value, fallback) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const fallbackProfile = fallback || DEFAULT_HARNESS_PROFILE;
  const id = typeof source.id === 'string' && HARNESS_PROFILE_ID.test(source.id)
    ? source.id
    : fallbackProfile.id;
  const name = typeof source.name === 'string' && source.name.trim()
    ? source.name.trim().slice(0, 80)
    : fallbackProfile.name;
  const customInstructions = typeof source.customInstructions === 'string'
    ? source.customInstructions.slice(0, MAX_HARNESS_INSTRUCTIONS)
    : fallbackProfile.customInstructions;
  const icon = source.icon === undefined ? fallbackProfile.icon : source.icon;
  return {
    id,
    name,
    builtin: Object.hasOwn(BUILTIN_HARNESS_PROFILES, id),
    icon: normalizeProfileIcon(icon),
    sections: normalizeHarnessSections(source.sections, fallbackProfile.sections),
    sectionOverrides: normalizeSectionOverrides(
      source.sectionOverrides === undefined
        ? fallbackProfile.sectionOverrides
        : source.sectionOverrides,
    ),
    customInstructions,
    toolGuidance: normalizeToolGuidance(
      source.toolGuidance === undefined ? fallbackProfile.toolGuidance : source.toolGuidance,
    ),
  };
}

function defaultHarnessStore() {
  return {
    version: 1,
    activeProfileId: DEFAULT_HARNESS_PROFILE.id,
    temporaryProfileId: DEFAULT_TEMPORARY_HARNESS_PROFILE.id,
    workspaceProfiles: {},
    profiles: {
      [DEFAULT_HARNESS_PROFILE.id]: clone(DEFAULT_HARNESS_PROFILE),
      [DEFAULT_TEMPORARY_HARNESS_PROFILE.id]: clone(DEFAULT_TEMPORARY_HARNESS_PROFILE),
      [DEFAULT_OPENUI_HARNESS_PROFILE.id]: clone(DEFAULT_OPENUI_HARNESS_PROFILE),
    },
  };
}

function normalizeHarnessStore(value) {
  const fallback = defaultHarnessStore();
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const profiles = {};
  const rawProfiles = source.profiles && typeof source.profiles === 'object' && !Array.isArray(source.profiles)
    ? source.profiles
    : {};
  profiles[DEFAULT_HARNESS_PROFILE.id] = normalizeHarnessProfile(
    rawProfiles[DEFAULT_HARNESS_PROFILE.id],
    DEFAULT_HARNESS_PROFILE,
  );
  profiles[DEFAULT_TEMPORARY_HARNESS_PROFILE.id] = normalizeHarnessProfile(
    rawProfiles[DEFAULT_TEMPORARY_HARNESS_PROFILE.id],
    DEFAULT_TEMPORARY_HARNESS_PROFILE,
  );
  profiles[DEFAULT_OPENUI_HARNESS_PROFILE.id] = normalizeHarnessProfile(
    rawProfiles[DEFAULT_OPENUI_HARNESS_PROFILE.id],
    DEFAULT_OPENUI_HARNESS_PROFILE,
  );
  for (const [id, profile] of Object.entries(rawProfiles)) {
    if (Object.keys(profiles).length >= MAX_HARNESS_PROFILES) break;
    if (
      !HARNESS_PROFILE_ID.test(id)
      || RESERVED_HARNESS_PROFILE_IDS.has(id)
      || Object.hasOwn(BUILTIN_HARNESS_PROFILES, id)
    ) continue;
    const normalized = normalizeHarnessProfile({ ...(profile || {}), id }, {
      ...DEFAULT_HARNESS_PROFILE,
      id,
      name: id,
      builtin: false,
      customInstructions: '',
    });
    profiles[id] = { ...normalized, builtin: false };
  }
  const workspaceProfiles = {};
  if (source.workspaceProfiles && typeof source.workspaceProfiles === 'object' && !Array.isArray(source.workspaceProfiles)) {
    for (const [cwd, profileId] of Object.entries(source.workspaceProfiles)) {
      if (
        typeof cwd === 'string'
        && cwd
        && !RESERVED_OBJECT_KEYS.has(cwd)
        && path.isAbsolute(cwd)
        && typeof profileId === 'string'
        && Object.hasOwn(profiles, profileId)
      ) {
        workspaceProfiles[cwd] = profileId;
      }
    }
  }
  const activeProfileId = typeof source.activeProfileId === 'string'
    && Object.hasOwn(profiles, source.activeProfileId)
    ? source.activeProfileId
    : fallback.activeProfileId;
  const temporaryProfileId = typeof source.temporaryProfileId === 'string'
    && Object.hasOwn(profiles, source.temporaryProfileId)
    ? source.temporaryProfileId
    : fallback.temporaryProfileId;
  return {
    version: 1,
    activeProfileId,
    temporaryProfileId,
    workspaceProfiles,
    profiles,
  };
}

function getHarnessStore() {
  return readSettingWithRecovery(
    KEYS.harness,
    defaultHarnessStore(),
    (value) => {
      const source = value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : {};
      return normalizeHarnessStore({
        ...source,
        workspaceProfiles: absoluteScopedEntries(source.workspaceProfiles),
      });
    },
  );
}

function harnessProfileIdForWorkspace(store, cwd) {
  const direct = canonicalWorkspaceKey(cwd);
  if (
    direct
    && store.workspaceProfiles[direct]
    && Object.hasOwn(store.profiles, store.workspaceProfiles[direct])
  ) {
    return store.workspaceProfiles[direct];
  }
  const owner = direct ? resolveWorkspaceScopeKey(direct) : '';
  if (
    owner
    && owner !== direct
    && store.workspaceProfiles[owner]
    && Object.hasOwn(store.profiles, store.workspaceProfiles[owner])
  ) {
    return store.workspaceProfiles[owner];
  }
  return store.activeProfileId;
}

function getHarnessProfile(cwd = '') {
  const store = getHarnessStore();
  return clone(store.profiles[harnessProfileIdForWorkspace(store, cwd)]);
}

function getHarnessProfileById(id) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return undefined;
  const store = getHarnessStore();
  return Object.hasOwn(store.profiles, key) ? clone(store.profiles[key]) : undefined;
}

function getTemporaryHarnessProfile() {
  const store = getHarnessStore();
  return clone(store.profiles[store.temporaryProfileId] || store.profiles[DEFAULT_TEMPORARY_HARNESS_PROFILE.id]);
}

function getHarnessSettings(cwd = '') {
  const store = getHarnessStore();
  const workspace = canonicalWorkspaceKey(cwd);
  const activeProfileId = harnessProfileIdForWorkspace(store, cwd);
  return {
    version: store.version,
    activeProfileId,
    globalProfileId: store.activeProfileId,
    temporaryProfileId: store.temporaryProfileId,
    workspaceProfileId: workspace ? store.workspaceProfiles[workspace] || '' : '',
    sections: HARNESS_SECTIONS.map((section) => ({
      ...section,
      ...(DEFAULT_SECTION_CONTENT[section.id] ? { defaultContent: DEFAULT_SECTION_CONTENT[section.id] } : {}),
    })),
    profiles: Object.values(store.profiles)
      .sort((left, right) => Number(right.builtin) - Number(left.builtin) || left.name.localeCompare(right.name))
      .map(clone),
    activeProfile: clone(store.profiles[activeProfileId]),
    path: `SQLite · ${KEYS.harness}`,
    globalInstructionsPath: globalInstructionFile(),
    globalInstructionsStatus: globalInstructionStatus(),
    runtimePolicy: getRuntimePolicy(),
    runtimePolicyDefaults: clone(RUNTIME_POLICY_DEFAULTS),
    runtimePolicyPath: `SQLite · ${KEYS.runtimePolicy}`,
  };
}

function saveHarnessProfile(input = {}) {
  const db = getStudioDatabase();
  const store = getHarnessStore();
  const payload = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const source = payload.profile
    && typeof payload.profile === 'object'
    && !Array.isArray(payload.profile)
    ? payload.profile
    : payload;
  const requestedId = typeof source.id === 'string' ? source.id : store.activeProfileId;
  if (!HARNESS_PROFILE_ID.test(requestedId) || RESERVED_HARNESS_PROFILE_IDS.has(requestedId)) {
    throw new Error('Harness profile id 需要 2–64 个小写字母、数字、点、横线或下划线');
  }
  const exists = Object.hasOwn(store.profiles, requestedId);
  if (payload.mode === 'create' && exists) throw new Error('这个配置 ID 已存在，请使用其他 ID。');
  if (payload.mode === 'edit' && !exists) throw new Error('这份 Harness 配置已被删除。');
  if (!exists && Object.keys(store.profiles).length >= MAX_HARNESS_PROFILES) {
    throw new Error(`最多保存 ${MAX_HARNESS_PROFILES} 个 Harness profile`);
  }
  const current = store.profiles[requestedId] || {
    ...DEFAULT_HARNESS_PROFILE,
    id: requestedId,
    name: requestedId,
    builtin: false,
    customInstructions: '',
    toolGuidance: {},
  };
  store.profiles[requestedId] = normalizeHarnessProfile({
    ...current,
    ...source,
    id: requestedId,
    builtin: Object.hasOwn(BUILTIN_HARNESS_PROFILES, requestedId),
  }, current);
  db.setSetting(KEYS.harness, store);
  return getHarnessSettings(payload.cwd);
}

function selectHarnessProfile(payload = {}) {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = typeof input.id === 'string' ? input.id : '';
  const store = getHarnessStore();
  if (
    input.scope !== undefined
    && !['global', 'workspace', 'inherit', 'temporary'].includes(input.scope)
  ) {
    throw new Error('Harness 应用范围无效');
  }
  const explicitWorkspace = input.scope === 'workspace' || input.scope === 'inherit';
  const requestedCwd = typeof input.cwd === 'string' ? input.cwd.trim() : '';
  if (explicitWorkspace && (!requestedCwd || !path.isAbsolute(requestedCwd))) {
    throw new Error('Harness 工作区范围需要绝对工作区路径');
  }
  const workspace = requestedCwd && path.isAbsolute(requestedCwd)
    ? path.resolve(requestedCwd)
    : '';
  if (input.scope === 'inherit') {
    delete store.workspaceProfiles[workspace];
    getStudioDatabase().setSetting(KEYS.harness, store);
    return getHarnessSettings(workspace);
  }
  if (!HARNESS_PROFILE_ID.test(id) || !Object.hasOwn(store.profiles, id)) {
    throw new Error('Harness profile 不存在');
  }
  if (input.scope === 'temporary') {
    store.temporaryProfileId = id;
    getStudioDatabase().setSetting(KEYS.harness, store);
    return getHarnessSettings(workspace);
  }
  const cwd = input.scope === 'global' ? '' : workspace;
  if (cwd) store.workspaceProfiles[cwd] = id;
  else store.activeProfileId = id;
  getStudioDatabase().setSetting(KEYS.harness, store);
  return getHarnessSettings(cwd);
}

function resetHarnessProfile(payload = {}) {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = typeof input.id === 'string' ? input.id : DEFAULT_HARNESS_PROFILE.id;
  const store = getHarnessStore();
  if (!Object.hasOwn(store.profiles, id)) throw new Error('Harness profile 不存在');
  const current = store.profiles[id];
  const baseline = BUILTIN_HARNESS_PROFILES[id] || DEFAULT_HARNESS_PROFILE;
  store.profiles[id] = {
    ...clone(baseline),
    id,
    name: current.builtin ? baseline.name : current.name,
    builtin: current.builtin,
    icon: current.icon,
  };
  getStudioDatabase().setSetting(KEYS.harness, store);
  return getHarnessSettings(input.cwd);
}

function deleteHarnessProfile(payload = {}) {
  const input = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const id = typeof input.id === 'string' ? input.id : '';
  if (Object.hasOwn(BUILTIN_HARNESS_PROFILES, id)) throw new Error('默认 Harness profile 不能删除');
  const store = getHarnessStore();
  if (!HARNESS_PROFILE_ID.test(id) || !Object.hasOwn(store.profiles, id)) {
    throw new Error('Harness profile 不存在');
  }
  delete store.profiles[id];
  for (const [cwd, profileId] of Object.entries(store.workspaceProfiles)) {
    if (profileId === id) delete store.workspaceProfiles[cwd];
  }
  if (store.activeProfileId === id) store.activeProfileId = DEFAULT_HARNESS_PROFILE.id;
  if (store.temporaryProfileId === id) store.temporaryProfileId = DEFAULT_TEMPORARY_HARNESS_PROFILE.id;
  getStudioDatabase().setSetting(KEYS.harness, store);
  return getHarnessSettings(input.cwd);
}

module.exports = {
  DEFAULT_HARNESS_PROFILE,
  DEFAULT_HARNESS_SECTIONS,
  DEFAULT_TEMPORARY_HARNESS_PROFILE,
  HARNESS_SECTIONS,
  HARNESS_SECTION_IDS,
  TEMPORARY_HARNESS_SECTIONS,
  defaultHarnessStore,
  deleteHarnessProfile,
  getHarnessProfile,
  getHarnessProfileById,
  getHarnessSettings,
  getHarnessStore,
  getTemporaryHarnessProfile,
  normalizeHarnessProfile,
  normalizeHarnessSections,
  normalizeHarnessStore,
  normalizeSectionOverrides,
  normalizeToolGuidance,
  resetHarnessProfile,
  saveHarnessProfile,
  selectHarnessProfile,
};
