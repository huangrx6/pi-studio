'use strict';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { findSubagentProfile, listSubagentProfiles, roleResources } = require('../subagents/index.cjs');
const avatarGroups = require('../../../../assets/settings/team-avatars.json');
const {
  CAPABILITY_MODES,
  ENGINE_LAUNCH_MODES,
  ENGINE_PERMISSION_MODES,
  ENGINE_REASONING_LEVELS,
  isValidEngineId,
} = require('./engines/catalog.cjs');
const { discoverLocalEngines, listExecutionHosts } = require('./engines/discovery.cjs');

const AVATAR_CATALOG = Object.assign({}, ...Object.values(avatarGroups));
const AVATAR_IDS = Object.keys(AVATAR_CATALOG);

const TEAM_SETTINGS_KEY = 'studio.teamSettings.v1';

const ROLE_KINDS = new Set(['lead', 'worker', 'reviewer', 'researcher']);
const ISOLATION_MODES = new Set(['worktree', 'workspace']);
const ENGINE_PERMISSION_SET = new Set(ENGINE_PERMISSION_MODES);
const ENGINE_LAUNCH_SET = new Set(ENGINE_LAUNCH_MODES);
const ENGINE_REASONING_SET = new Set(ENGINE_REASONING_LEVELS);
const CAPABILITY_MODE_SET = new Set(CAPABILITY_MODES);
const DELIVERY_MODES = new Set(['merge', 'apply', 'pr']);
const TEMPLATE_CATEGORIES = new Set(['lead', 'engineering', 'quality', 'research', 'custom']);

const DEFAULT_TEAM_SETTINGS = Object.freeze({
  maxConcurrentTasks: 3,
  globalConcurrencyCap: 8,
  defaultDeliveryByWorkspace: {},
  maxAutoRelays: 12,
  autoReviewOnComplete: false,
  defaultReviewerBotId: '',
  autoCleanupWorktreeOnDelivery: true,
  defaultIsolation: 'worktree',
  visualTheme: 'anime',
  idleTerminalHibernateMinutes: 15,
  engines: {},
});

function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function parseJsonArraySafe(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function cleanSingleLine(value, label, maxLength = 100, required = true) {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((required && !text) || text.length > maxLength || /[\x00-\x1f\x7f]/u.test(text)) {
    throw new Error(`请输入 1 至 ${maxLength} 个字符的单行${label}`);
  }
  return text;
}

function cleanMultiline(value, label, maxLength = 16_000) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new Error(`${label}长度不能超过 ${maxLength} 个字符`);
  }
  return value.trim();
}

function cleanResourceList(value, label) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value) || value.length > 256) {
    throw new Error(`${label}选择无效`);
  }
  return [...new Set(
    value
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 256),
  )];
}

function cleanRuntimeOverrides(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const next = {};
  if (typeof value.thinkingLevel === 'string' && value.thinkingLevel.trim()) {
    next.thinkingLevel = value.thinkingLevel.trim().slice(0, 32);
  }
  if (Number.isFinite(Number(value.maxTurns)) && Number(value.maxTurns) > 0) {
    next.maxTurns = Math.min(200, Math.max(1, Math.floor(Number(value.maxTurns))));
  }
  if (typeof value.worktreeIsolation === 'string' && ['auto', 'always', 'never'].includes(value.worktreeIsolation)) {
    next.worktreeIsolation = value.worktreeIsolation;
  }
  return next;
}

function cleanCustomEngine(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const next = {};
  if (typeof value.binaryPath === 'string' && value.binaryPath.trim()) {
    next.binaryPath = value.binaryPath.trim().slice(0, 512);
  }
  if (Array.isArray(value.args)) {
    next.args = value.args
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 32);
  }
  if (value.env && typeof value.env === 'object' && !Array.isArray(value.env)) {
    const env = {};
    let count = 0;
    for (const [k, v] of Object.entries(value.env)) {
      if (count >= 32) break;
      if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === 'string') {
        env[k] = v.slice(0, 2_048);
        count += 1;
      }
    }
    if (count > 0) next.env = env;
  }
  return next;
}

function sanitizeEnginePreference(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    enabled: raw.enabled === undefined ? true : Boolean(raw.enabled),
    defaultModel: typeof raw.defaultModel === 'string' ? raw.defaultModel.trim().slice(0, 200) : '',
    defaultReasoning: ENGINE_REASONING_SET.has(raw.defaultReasoning) ? raw.defaultReasoning : 'default',
    defaultPermissionMode: ENGINE_PERMISSION_SET.has(raw.defaultPermissionMode) ? raw.defaultPermissionMode : 'cli_default',
    extraArgs: typeof raw.extraArgs === 'string' ? raw.extraArgs.trim().slice(0, 500) : '',
    binaryOverride: typeof raw.binaryOverride === 'string' ? raw.binaryOverride.trim().slice(0, 512) : '',
  };
}

function sanitizeEnginesMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [engineId, pref] of Object.entries(raw)) {
    if (!isValidEngineId(engineId)) continue;
    const clean = sanitizeEnginePreference(pref);
    if (clean) out[engineId] = clean;
  }
  return out;
}

function pickDefaultAvatar(existingBots, roleKind) {
  const preferredByRole = {
    lead: 'anime-samurai-jin',
    worker: 'anime-dev-sora',
    reviewer: 'anime-qa-yuzu',
    researcher: 'anime-data-akira',
  };
  const used = new Set((existingBots || []).map((bot) => bot.avatarId).filter(Boolean));
  const preferred = preferredByRole[roleKind];
  if (preferred && AVATAR_CATALOG[preferred] && !used.has(preferred)) return preferred;
  const unused = AVATAR_IDS.find((id) => !used.has(id));
  return unused || AVATAR_IDS[0] || 'bot-cobalt-visor';
}

function mapBotRow(row) {
  if (!row) return null;
  const engineId = isValidEngineId(row.engine_id) ? row.engine_id : 'pi-studio';
  const legacyModel = row.model || '';
  const engineModel = row.engine_model || (engineId === 'pi-studio' ? legacyModel : '');
  return {
    id: row.id,
    name: row.name,
    title: row.title || '',
    avatarId: AVATAR_CATALOG[row.avatar_id] ? row.avatar_id : (AVATAR_IDS[0] || 'bot-cobalt-visor'),
    roleKind: ROLE_KINDS.has(row.role_kind) ? row.role_kind : 'worker',
    description: row.description || '',
    instructions: row.instructions || '',
    engineId,
    engineModel,
    engineReasoning: ENGINE_REASONING_SET.has(row.engine_reasoning) ? row.engine_reasoning : 'default',
    enginePermissionMode: ENGINE_PERMISSION_SET.has(row.engine_permission_mode) ? row.engine_permission_mode : 'cli_default',
    engineLaunchMode: ENGINE_LAUNCH_SET.has(row.engine_launch_mode) ? row.engine_launch_mode : 'chat',
    executionHostId: row.execution_host_id || 'local',
    capabilityMode: CAPABILITY_MODE_SET.has(row.capability_mode) ? row.capability_mode : 'cli_native',
    enableTeamMcp: row.enable_team_mcp !== 0,
    customEngine: parseJson(row.custom_engine_json, {}),
    model: legacyModel,
    mcpServers: parseJson(row.mcp_servers_json, null),
    skills: parseJson(row.skills_json, null),
    harnessId: row.harness_id || '',
    toolProfileId: row.tool_profile_id || '',
    permissionProfileId: row.permission_profile_id || '',
    runtimeOverrides: parseJson(row.runtime_overrides_json, {}),
    defaultIsolation: ISOLATION_MODES.has(row.default_isolation) ? row.default_isolation : 'worktree',
    autoAcceptTasks: row.auto_accept_tasks !== 0,
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function mapBotTemplateRow(row) {
  if (!row) return null;
  const tags = parseJsonArraySafe(row.tags_json)
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 8);
  return {
    id: row.id,
    name: row.name,
    title: row.title || '',
    category: TEMPLATE_CATEGORIES.has(row.category) ? row.category : 'custom',
    avatarId: row.avatar_id || AVATAR_IDS[0] || 'bot-cobalt-visor',
    roleKind: ROLE_KINDS.has(row.role_kind) ? row.role_kind : 'worker',
    engineId: row.engine_id || '',
    engineModel: row.engine_model || '',
    engineReasoning: ENGINE_REASONING_SET.has(row.engine_reasoning) ? row.engine_reasoning : 'default',
    enginePermissionMode: ENGINE_PERMISSION_SET.has(row.engine_permission_mode) ? row.engine_permission_mode : 'cli_default',
    engineLaunchMode: ENGINE_LAUNCH_SET.has(row.engine_launch_mode) ? row.engine_launch_mode : 'chat',
    executionHostId: row.execution_host_id || 'local',
    capabilityMode: CAPABILITY_MODE_SET.has(row.capability_mode) ? row.capability_mode : 'cli_native',
    enableTeamMcp: row.enable_team_mcp !== 0,
    defaultIsolation: ISOLATION_MODES.has(row.default_isolation) ? row.default_isolation : 'worktree',
    tags,
    description: row.description || '',
    instructions: row.instructions || '',
    builtin: false,
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function getTeamSettings() {
  const studio = getStudioDatabase();
  const raw = studio.getSetting(TEAM_SETTINGS_KEY, {});
  const maxConcurrentTasks = Number.isFinite(Number(raw?.maxConcurrentTasks))
    ? Math.max(1, Math.min(8, Math.floor(Number(raw.maxConcurrentTasks))))
    : DEFAULT_TEAM_SETTINGS.maxConcurrentTasks;
  const globalConcurrencyCap = raw?.globalConcurrencyCap !== undefined && Number.isFinite(Number(raw.globalConcurrencyCap))
    ? Math.max(0, Math.min(32, Math.floor(Number(raw.globalConcurrencyCap))))
    : DEFAULT_TEAM_SETTINGS.globalConcurrencyCap;
  const maxAutoRelays = raw?.maxAutoRelays !== undefined && Number.isFinite(Number(raw.maxAutoRelays))
    ? Math.max(1, Math.min(50, Math.floor(Number(raw.maxAutoRelays))))
    : DEFAULT_TEAM_SETTINGS.maxAutoRelays;
  const deliveryMap = {};
  if (raw?.defaultDeliveryByWorkspace && typeof raw.defaultDeliveryByWorkspace === 'object') {
    for (const [key, mode] of Object.entries(raw.defaultDeliveryByWorkspace)) {
      if (typeof key === 'string' && DELIVERY_MODES.has(mode)) deliveryMap[key] = mode;
    }
  }
  return {
    maxConcurrentTasks,
    globalConcurrencyCap,
    defaultDeliveryByWorkspace: deliveryMap,
    maxAutoRelays,
    autoReviewOnComplete: raw?.autoReviewOnComplete === undefined
      ? DEFAULT_TEAM_SETTINGS.autoReviewOnComplete
      : Boolean(raw.autoReviewOnComplete),
    defaultReviewerBotId: typeof raw?.defaultReviewerBotId === 'string' ? raw.defaultReviewerBotId.trim().slice(0, 120) : '',
    autoCleanupWorktreeOnDelivery: raw?.autoCleanupWorktreeOnDelivery === undefined
      ? DEFAULT_TEAM_SETTINGS.autoCleanupWorktreeOnDelivery
      : Boolean(raw.autoCleanupWorktreeOnDelivery),
    defaultIsolation: ISOLATION_MODES.has(raw?.defaultIsolation) ? raw.defaultIsolation : DEFAULT_TEAM_SETTINGS.defaultIsolation,
    visualTheme: raw?.visualTheme === 'sculpture' ? 'sculpture' : 'anime',
    idleTerminalHibernateMinutes: raw?.idleTerminalHibernateMinutes !== undefined && Number.isFinite(Number(raw.idleTerminalHibernateMinutes))
      ? Math.max(0, Math.min(240, Math.floor(Number(raw.idleTerminalHibernateMinutes))))
      : DEFAULT_TEAM_SETTINGS.idleTerminalHibernateMinutes,
    engines: sanitizeEnginesMap(raw?.engines),
  };
}

function getEngineBinaryOverrides() {
  const settings = getTeamSettings();
  const overrides = {};
  for (const [engineId, pref] of Object.entries(settings.engines || {})) {
    if (pref?.binaryOverride) overrides[engineId] = pref.binaryOverride;
  }
  return overrides;
}

function saveTeamSettings(patch = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const current = getTeamSettings();
    const nextEngines = { ...current.engines };
    if (patch.engines && typeof patch.engines === 'object') {
      for (const [engineId, enginePatch] of Object.entries(patch.engines)) {
        if (!isValidEngineId(engineId)) continue;
        if (enginePatch === null) {
          delete nextEngines[engineId];
          continue;
        }
        if (enginePatch && typeof enginePatch === 'object') {
          const merged = sanitizeEnginePreference({
            ...(current.engines[engineId] || {}),
            ...enginePatch,
          });
          if (merged) nextEngines[engineId] = merged;
        }
      }
    }
    const next = {
      maxConcurrentTasks: patch.maxConcurrentTasks !== undefined
        ? Math.max(1, Math.min(8, Math.floor(Number(patch.maxConcurrentTasks) || current.maxConcurrentTasks)))
        : current.maxConcurrentTasks,
      globalConcurrencyCap: patch.globalConcurrencyCap !== undefined
        ? Math.max(0, Math.min(32, Math.floor(Number(patch.globalConcurrencyCap))))
        : current.globalConcurrencyCap,
      defaultDeliveryByWorkspace: { ...current.defaultDeliveryByWorkspace },
      maxAutoRelays: patch.maxAutoRelays !== undefined
        ? Math.max(1, Math.min(50, Math.floor(Number(patch.maxAutoRelays) || current.maxAutoRelays)))
        : current.maxAutoRelays,
      autoReviewOnComplete: patch.autoReviewOnComplete !== undefined
        ? Boolean(patch.autoReviewOnComplete)
        : current.autoReviewOnComplete,
      defaultReviewerBotId: patch.defaultReviewerBotId !== undefined
        ? (typeof patch.defaultReviewerBotId === 'string' ? patch.defaultReviewerBotId.trim().slice(0, 120) : '')
        : current.defaultReviewerBotId,
      autoCleanupWorktreeOnDelivery: patch.autoCleanupWorktreeOnDelivery !== undefined
        ? Boolean(patch.autoCleanupWorktreeOnDelivery)
        : current.autoCleanupWorktreeOnDelivery,
      defaultIsolation: patch.defaultIsolation !== undefined && ISOLATION_MODES.has(patch.defaultIsolation)
        ? patch.defaultIsolation
        : current.defaultIsolation,
      visualTheme: patch.visualTheme === 'anime' || patch.visualTheme === 'sculpture'
        ? patch.visualTheme
        : current.visualTheme,
      idleTerminalHibernateMinutes: patch.idleTerminalHibernateMinutes !== undefined
        ? Math.max(0, Math.min(240, Math.floor(Number(patch.idleTerminalHibernateMinutes))))
        : current.idleTerminalHibernateMinutes,
      engines: nextEngines,
    };
    if (patch.defaultDeliveryByWorkspace && typeof patch.defaultDeliveryByWorkspace === 'object') {
      for (const [key, mode] of Object.entries(patch.defaultDeliveryByWorkspace)) {
        if (typeof key === 'string' && DELIVERY_MODES.has(mode)) {
          next.defaultDeliveryByWorkspace[key] = mode;
        }
      }
    }
    studio.setSetting(TEAM_SETTINGS_KEY, next);
    return next;
  });
}

function setProjectDefaultDelivery(cwd, mode) {
  if (!DELIVERY_MODES.has(mode)) throw new Error('无效的交付方式');
  const resolved = path.resolve(String(cwd || ''));
  const current = getTeamSettings();
  return saveTeamSettings({
    defaultDeliveryByWorkspace: {
      ...current.defaultDeliveryByWorkspace,
      [resolved]: mode,
    },
  });
}

function listTeamBots() {
  const studio = getStudioDatabase();
  return studio.db.prepare('SELECT * FROM team_bots ORDER BY rowid ASC').all().map(mapBotRow);
}

function getTeamBot(id) {
  if (typeof id !== 'string' || !id) return null;
  const studio = getStudioDatabase();
  return mapBotRow(studio.db.prepare('SELECT * FROM team_bots WHERE id = ?').get(id));
}

function saveTeamBot(input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const all = listTeamBots();
    const existing = input.id ? all.find((bot) => bot.id === input.id) : null;
    if (input.id && !existing) throw new Error('该 Bot 预设已不存在');
    const name = cleanSingleLine(input.name, 'Bot 名称', 100, true);
    if (all.some((bot) => bot.id !== existing?.id && bot.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new Error('已有同名 Bot 预设，请换一个名称');
    }
    const roleKind = input.roleKind !== undefined
      ? (ROLE_KINDS.has(input.roleKind) ? input.roleKind : (() => { throw new Error('无效的岗位角色'); })())
      : (existing?.roleKind || 'worker');
    const avatarId = input.avatarId
      ? (AVATAR_CATALOG[input.avatarId] ? input.avatarId : (() => { throw new Error('请选择一个内置头像'); })())
      : (existing?.avatarId || pickDefaultAvatar(all, roleKind));
    const engineId = input.engineId !== undefined
      ? (isValidEngineId(input.engineId) ? input.engineId : (() => { throw new Error('无效的执行引擎'); })())
      : (existing?.engineId || 'pi-studio');
    const engineModel = input.engineModel !== undefined
      ? cleanSingleLine(input.engineModel, '引擎模型', 256, false)
      : (input.model !== undefined
        ? cleanSingleLine(input.model, '模型', 256, false)
        : (existing?.engineModel || existing?.model || ''));
    const model = engineId === 'pi-studio'
      ? (input.model !== undefined
        ? cleanSingleLine(input.model, '模型', 256, false)
        : (engineModel || existing?.model || ''))
      : '';
    if (engineId === 'pi-studio' && model && !/^[^\s/]+\/.+$/u.test(model)) {
      throw new Error('请选择有效的模型');
    }
    const engineReasoning = input.engineReasoning !== undefined
      ? (ENGINE_REASONING_SET.has(input.engineReasoning) ? input.engineReasoning : 'default')
      : (existing?.engineReasoning || 'default');
    const enginePermissionMode = input.enginePermissionMode !== undefined
      ? (ENGINE_PERMISSION_SET.has(input.enginePermissionMode) ? input.enginePermissionMode : 'cli_default')
      : (existing?.enginePermissionMode || 'cli_default');
    const engineLaunchMode = input.engineLaunchMode !== undefined
      ? (ENGINE_LAUNCH_SET.has(input.engineLaunchMode) ? input.engineLaunchMode : 'chat')
      : (existing?.engineLaunchMode || 'chat');
    const executionHostId = input.executionHostId !== undefined
      ? (typeof input.executionHostId === 'string' && input.executionHostId.trim() ? input.executionHostId.trim().slice(0, 128) : 'local')
      : (existing?.executionHostId || 'local');
    const capabilityMode = input.capabilityMode !== undefined
      ? (CAPABILITY_MODE_SET.has(input.capabilityMode) ? input.capabilityMode : 'cli_native')
      : (existing?.capabilityMode || 'cli_native');
    const enableTeamMcp = input.enableTeamMcp !== undefined
      ? Boolean(input.enableTeamMcp)
      : (existing ? existing.enableTeamMcp !== false : true);
    const customEngine = input.customEngine !== undefined
      ? cleanCustomEngine(input.customEngine)
      : (existing?.customEngine || {});
    const title = input.title !== undefined ? cleanSingleLine(input.title, '岗位头衔', 60, false) : (existing?.title || '');
    const description = input.description !== undefined ? cleanMultiline(input.description, '职责说明', 500) : (existing?.description || '');
    const instructions = input.instructions !== undefined ? cleanMultiline(input.instructions, '专属指令', 16_000) : (existing?.instructions || '');
    const mcpServers = input.mcpServers !== undefined ? cleanResourceList(input.mcpServers, 'MCP 服务') : (existing?.mcpServers ?? null);
    const skills = input.skills !== undefined ? cleanResourceList(input.skills, '技能') : (existing?.skills ?? null);
    const harnessId = input.harnessId !== undefined ? cleanSingleLine(input.harnessId, 'Harness', 120, false) : (existing?.harnessId || '');
    const toolProfileId = input.toolProfileId !== undefined ? cleanSingleLine(input.toolProfileId, '工具方案', 120, false) : (existing?.toolProfileId || '');
    const permissionProfileId = input.permissionProfileId !== undefined ? cleanSingleLine(input.permissionProfileId, '权限方案', 120, false) : (existing?.permissionProfileId || '');
    const runtimeOverrides = input.runtimeOverrides !== undefined ? cleanRuntimeOverrides(input.runtimeOverrides) : (existing?.runtimeOverrides || {});
    const defaultIsolation = input.defaultIsolation !== undefined
      ? (ISOLATION_MODES.has(input.defaultIsolation) ? input.defaultIsolation : 'worktree')
      : (existing?.defaultIsolation || 'worktree');
    const autoAcceptTasks = input.autoAcceptTasks !== undefined ? Boolean(input.autoAcceptTasks) : (existing ? existing.autoAcceptTasks : true);

    const now = Date.now();
    const id = existing?.id || randomUUID();
    if (existing) {
      studio.db.prepare(`
        UPDATE team_bots
        SET name = ?, title = ?, avatar_id = ?, role_kind = ?, description = ?, instructions = ?,
            model = ?, mcp_servers_json = ?, skills_json = ?, harness_id = ?, tool_profile_id = ?,
            permission_profile_id = ?, runtime_overrides_json = ?, default_isolation = ?,
            auto_accept_tasks = ?, engine_id = ?, engine_model = ?, engine_reasoning = ?,
            engine_permission_mode = ?, engine_launch_mode = ?, execution_host_id = ?,
            capability_mode = ?, enable_team_mcp = ?, custom_engine_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        name, title, avatarId, roleKind, description, instructions,
        model, mcpServers === null ? null : JSON.stringify(mcpServers),
        skills === null ? null : JSON.stringify(skills),
        harnessId, toolProfileId, permissionProfileId,
        JSON.stringify(runtimeOverrides), defaultIsolation,
        autoAcceptTasks ? 1 : 0, engineId, engineModel, engineReasoning,
        enginePermissionMode, engineLaunchMode, executionHostId,
        capabilityMode, enableTeamMcp ? 1 : 0, JSON.stringify(customEngine), now, id,
      );
    } else {
      studio.db.prepare(`
        INSERT INTO team_bots(
          id, name, title, avatar_id, role_kind, description, instructions, model,
          mcp_servers_json, skills_json, harness_id, tool_profile_id, permission_profile_id,
          runtime_overrides_json, default_isolation, auto_accept_tasks,
          engine_id, engine_model, engine_reasoning, engine_permission_mode, engine_launch_mode,
          execution_host_id, capability_mode, enable_team_mcp, custom_engine_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, name, title, avatarId, roleKind, description, instructions, model,
        mcpServers === null ? null : JSON.stringify(mcpServers),
        skills === null ? null : JSON.stringify(skills),
        harnessId, toolProfileId, permissionProfileId,
        JSON.stringify(runtimeOverrides), defaultIsolation,
        autoAcceptTasks ? 1 : 0, engineId, engineModel, engineReasoning,
        enginePermissionMode, engineLaunchMode, executionHostId,
        capabilityMode, enableTeamMcp ? 1 : 0, JSON.stringify(customEngine), now, now,
      );
    }
    return getTeamBot(id);
  });
}

function deleteTeamBot(id) {
  if (typeof id !== 'string' || !id) throw new Error('请选择要删除的 Bot 预设');
  const studio = getStudioDatabase();
  const result = studio.db.prepare('DELETE FROM team_bots WHERE id = ?').run(id);
  if (result.changes === 0) throw new Error('该 Bot 预设已不存在');
  return { ok: true, id };
}

function importTeamBotFromSubagent(profileId, overrides = {}) {
  const profile = findSubagentProfile(profileId);
  if (!profile) throw new Error('未找到对应的子智能体角色');
  const existingNames = new Set(listTeamBots().map((bot) => bot.name.toLocaleLowerCase()));
  let candidateName = typeof overrides.name === 'string' && overrides.name.trim()
    ? overrides.name.trim()
    : profile.name;
  if (existingNames.has(candidateName.toLocaleLowerCase())) {
    let index = 2;
    while (existingNames.has(`${candidateName} ${index}`.toLocaleLowerCase())) index += 1;
    candidateName = `${candidateName} ${index}`;
  }
  const model = profile.model && profile.model !== 'parent' ? profile.model : '';
  return saveTeamBot({
    name: candidateName,
    title: overrides.title || '角色预设',
    avatarId: AVATAR_CATALOG[profile.avatarId] ? profile.avatarId : undefined,
    roleKind: ROLE_KINDS.has(overrides.roleKind) ? overrides.roleKind : 'worker',
    description: profile.description || '',
    instructions: profile.instructions || '',
    model,
    mcpServers: profile.mcpServers === null ? null : [...(profile.mcpServers || [])],
    skills: profile.skills === null ? null : [...(profile.skills || [])],
    harnessId: profile.harnessId || '',
    toolProfileId: profile.toolProfileId || '',
    permissionProfileId: profile.permissionProfileId || '',
    runtimeOverrides: structuredClone(profile.runtimeOverrides || {}),
    defaultIsolation: overrides.defaultIsolation || (profile.runtimeOverrides?.worktreeIsolation === 'never' ? 'workspace' : 'worktree'),
  });
}

function listTeamBotTemplates() {
  const studio = getStudioDatabase();
  return studio.db.prepare(
    'SELECT * FROM team_bot_templates ORDER BY updated_at DESC, created_at DESC',
  ).all().map(mapBotTemplateRow);
}

function getTeamBotTemplate(id) {
  const clean = typeof id === 'string' ? id.trim() : '';
  if (!clean) return null;
  const studio = getStudioDatabase();
  return mapBotTemplateRow(studio.db.prepare('SELECT * FROM team_bot_templates WHERE id = ?').get(clean));
}

function saveTeamBotTemplate(input = {}) {
  const studio = getStudioDatabase();
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : '';
  if (!name) throw new Error('模板名称不能为空');
  const now = Date.now();
  const existing = typeof input.id === 'string' && input.id.trim()
    ? studio.db.prepare('SELECT * FROM team_bot_templates WHERE id = ?').get(input.id.trim())
    : null;
  const id = existing ? existing.id : randomUUID();

  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 80) : (existing?.title || '');
  const category = TEMPLATE_CATEGORIES.has(input.category)
    ? input.category
    : (existing && TEMPLATE_CATEGORIES.has(existing.category) ? existing.category : 'custom');
  const avatarId = typeof input.avatarId === 'string' && AVATAR_CATALOG[input.avatarId]
    ? input.avatarId
    : (existing?.avatar_id || AVATAR_IDS[0] || 'bot-cobalt-visor');
  const roleKind = ROLE_KINDS.has(input.roleKind)
    ? input.roleKind
    : (existing && ROLE_KINDS.has(existing.role_kind) ? existing.role_kind : 'worker');
  const rawEngineId = typeof input.engineId === 'string' ? input.engineId.trim() : (existing?.engine_id || '');
  const engineId = rawEngineId && isValidEngineId(rawEngineId) ? rawEngineId : '';
  const engineModel = typeof input.engineModel === 'string' ? input.engineModel.trim().slice(0, 160) : (existing?.engine_model || '');
  const engineReasoning = ENGINE_REASONING_SET.has(input.engineReasoning)
    ? input.engineReasoning
    : (existing?.engine_reasoning || 'default');
  const enginePermissionMode = ENGINE_PERMISSION_SET.has(input.enginePermissionMode)
    ? input.enginePermissionMode
    : (existing?.engine_permission_mode || 'cli_default');
  const engineLaunchMode = ENGINE_LAUNCH_SET.has(input.engineLaunchMode)
    ? input.engineLaunchMode
    : (existing?.engine_launch_mode || 'chat');
  const executionHostId = typeof input.executionHostId === 'string' && input.executionHostId.trim()
    ? input.executionHostId.trim().slice(0, 120)
    : (existing?.execution_host_id || 'local');
  const capabilityMode = CAPABILITY_MODE_SET.has(input.capabilityMode)
    ? input.capabilityMode
    : (existing?.capability_mode || 'cli_native');
  const enableTeamMcp = input.enableTeamMcp === undefined
    ? (existing ? existing.enable_team_mcp : 1)
    : (input.enableTeamMcp ? 1 : 0);
  const defaultIsolation = ISOLATION_MODES.has(input.defaultIsolation)
    ? input.defaultIsolation
    : (existing?.default_isolation || 'worktree');
  const tags = Array.isArray(input.tags)
    ? [...new Set(input.tags.map((t) => String(t || '').trim().slice(0, 24)).filter(Boolean))].slice(0, 8)
    : parseJsonArraySafe(existing?.tags_json);
  const description = typeof input.description === 'string'
    ? input.description.trim().slice(0, 600)
    : (existing?.description || '');
  const instructions = typeof input.instructions === 'string'
    ? input.instructions.trim().slice(0, 12_000)
    : (existing?.instructions || '');

  if (existing) {
    studio.db.prepare(`
      UPDATE team_bot_templates
      SET name = ?, title = ?, category = ?, avatar_id = ?, role_kind = ?,
          engine_id = ?, engine_model = ?, engine_reasoning = ?,
          engine_permission_mode = ?, engine_launch_mode = ?,
          execution_host_id = ?, capability_mode = ?, enable_team_mcp = ?,
          default_isolation = ?, tags_json = ?, description = ?, instructions = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      name, title, category, avatarId, roleKind,
      engineId, engineModel, engineReasoning,
      enginePermissionMode, engineLaunchMode,
      executionHostId, capabilityMode, enableTeamMcp,
      defaultIsolation, JSON.stringify(tags), description, instructions,
      now, id,
    );
  } else {
    studio.db.prepare(`
      INSERT INTO team_bot_templates (
        id, name, title, category, avatar_id, role_kind,
        engine_id, engine_model, engine_reasoning,
        engine_permission_mode, engine_launch_mode,
        execution_host_id, capability_mode, enable_team_mcp,
        default_isolation, tags_json, description, instructions,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, name, title, category, avatarId, roleKind,
      engineId, engineModel, engineReasoning,
      enginePermissionMode, engineLaunchMode,
      executionHostId, capabilityMode, enableTeamMcp,
      defaultIsolation, JSON.stringify(tags), description, instructions,
      now, now,
    );
  }
  return getTeamBotTemplate(id);
}

function deleteTeamBotTemplate(id) {
  const clean = typeof id === 'string' ? id.trim() : '';
  if (!clean) return { ok: false, id: '' };
  const studio = getStudioDatabase();
  const res = studio.db.prepare('DELETE FROM team_bot_templates WHERE id = ?').run(clean);
  return { ok: res.changes > 0, id: clean };
}

async function teamBotResources(cwd) {
  const resources = await roleResources(cwd || process.cwd());
  const subagentProfiles = listSubagentProfiles().map((profile) => ({
    id: profile.id,
    name: profile.name,
    avatarId: profile.avatarId || '',
    description: profile.description || '',
    model: profile.model || '',
  }));
  const engines = await discoverLocalEngines({ binaryOverrides: getEngineBinaryOverrides() });
  return {
    ...resources,
    avatars: AVATAR_IDS,
    subagentProfiles,
    engines,
    hosts: listExecutionHosts(),
  };
}

module.exports = {
  AVATAR_CATALOG,
  AVATAR_IDS,
  DEFAULT_TEAM_SETTINGS,
  DELIVERY_MODES,
  ISOLATION_MODES,
  ROLE_KINDS,
  TEMPLATE_CATEGORIES,
  deleteTeamBot,
  deleteTeamBotTemplate,
  getEngineBinaryOverrides,
  getTeamBot,
  getTeamBotTemplate,
  getTeamSettings,
  importTeamBotFromSubagent,
  listTeamBots,
  listTeamBotTemplates,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  setProjectDefaultDelivery,
  teamBotResources,
};
