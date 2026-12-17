'use strict';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { splitModelRef } = require('../models/index.cjs');
const {
  findSubagentProfile, listSubagentProfiles, roleResources, removeSubagentProfile, saveSubagentProfile,
} = require('../subagents/index.cjs');
const { composeUnifiedAgent } = require('./agent-resolver.cjs');
const { migrateUnifiedAgents } = require('./agent-migration.cjs');
const { rolePortraits: AVATAR_CATALOG, portraitId, defaultPortrait } = require('../../core/role-portraits.cjs');
const {
  CAPABILITY_MODES,
  ENGINE_LAUNCH_MODES,
  ENGINE_PERMISSION_MODES,
  ENGINE_REASONING_LEVELS,
  isValidEngineId,
} = require('./engines/catalog.cjs');
const { discoverLocalEngines, listExecutionHosts } = require('./engines/discovery.cjs');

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
  defaultEngineId: '',
  visualTheme: 'anime',
  boardAutoDraw: true,
  boardDefaultMode: 'auto',
  boardModelRef: '',
  boardAutoImage: false,
  boardImageModelRef: '',
  idleTerminalHibernateMinutes: 5,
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
    harnessProfileId: typeof raw.harnessProfileId === 'string' ? raw.harnessProfileId.trim().slice(0, 120) : '',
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
    lead: 'weave-02',
    worker: 'weave-06',
    reviewer: 'weave-08',
    researcher: 'weave-27',
  };
  const used = new Set((existingBots || []).map((bot) => bot.avatarId).filter(Boolean));
  const preferred = preferredByRole[roleKind];
  if (preferred && AVATAR_CATALOG[preferred] && !used.has(preferred)) return preferred;
  const unused = AVATAR_IDS.find((id) => !used.has(id));
  return unused || defaultPortrait;
}

function mapBotBinding(row) {
  if (!row?.binding_configured) return null;
  return {
    id: row.id,
    title: row.title,
    roleKind: row.role_kind,
    engineId: row.engine_id,
    engineModel: row.engine_model,
    engineReasoning: row.engine_reasoning,
    enginePermissionMode: row.engine_permission_mode,
    engineLaunchMode: row.engine_launch_mode,
    executionHostId: row.execution_host_id,
    capabilityMode: row.capability_mode,
    enableTeamMcp: row.enable_team_mcp !== 0,
    customEngine: parseJson(row.custom_engine_json, {}),
    defaultIsolation: row.default_isolation,
    autoAcceptTasks: row.auto_accept_tasks !== 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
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
    avatarId: portraitId(row.avatar_id),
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

function studioModelRef(value, saving = false) {
  const ref = typeof value === 'string' ? value.trim() : '';
  if (splitModelRef(ref) && !/[\s\u0000-\u001f\u007f]/u.test(ref)) return ref;
  if (saving && value !== '') throw new Error('绘图模型标识无效，请重新选择');
  return '';
}

// The empty preference follows the current enabled Studio model. Preserve
// an explicit opt-out even when an unrelated team setting changes.
function boardModelRef(value, saving = false) {
  return value === 'title' || value === 'local' ? value : studioModelRef(value, saving);
}

function getTeamSettings() {
  const studio = getStudioDatabase();
  const raw = studio.getSetting(TEAM_SETTINGS_KEY, {});
  const boardImageModelRef = studioModelRef(raw?.boardImageModelRef);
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
    defaultEngineId: typeof raw?.defaultEngineId === 'string' && isValidEngineId(raw.defaultEngineId)
      ? raw.defaultEngineId
      : DEFAULT_TEAM_SETTINGS.defaultEngineId,
    visualTheme: raw?.visualTheme === 'sculpture' ? 'sculpture' : 'anime',
    boardAutoDraw: raw?.boardAutoDraw === undefined ? DEFAULT_TEAM_SETTINGS.boardAutoDraw : raw.boardAutoDraw === true,
    boardDefaultMode: ['auto', 'html', 'sketch', 'interactive', 'image'].includes(raw?.boardDefaultMode)
      ? raw.boardDefaultMode
      : DEFAULT_TEAM_SETTINGS.boardDefaultMode,
    boardModelRef: boardModelRef(raw?.boardModelRef),
    boardAutoImage: raw?.boardAutoImage === true && (!raw.boardImageModelRef || Boolean(boardImageModelRef)),
    boardImageModelRef,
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
      defaultEngineId: patch.defaultEngineId !== undefined
        ? (typeof patch.defaultEngineId === 'string' && isValidEngineId(patch.defaultEngineId) ? patch.defaultEngineId : '')
        : current.defaultEngineId,
      visualTheme: patch.visualTheme === 'anime' || patch.visualTheme === 'sculpture'
        ? patch.visualTheme
        : current.visualTheme,
      boardAutoDraw: patch.boardAutoDraw === undefined ? current.boardAutoDraw : patch.boardAutoDraw === true,
      boardDefaultMode: patch.boardDefaultMode === undefined
        ? current.boardDefaultMode
        : (['auto', 'html', 'sketch', 'interactive', 'image'].includes(patch.boardDefaultMode) ? patch.boardDefaultMode : current.boardDefaultMode),
      boardModelRef: patch.boardModelRef === undefined ? current.boardModelRef : boardModelRef(patch.boardModelRef, true),
      boardAutoImage: patch.boardAutoImage === undefined ? current.boardAutoImage : patch.boardAutoImage === true,
      boardImageModelRef: patch.boardImageModelRef === undefined ? current.boardImageModelRef : studioModelRef(patch.boardImageModelRef, true),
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

function agentDatabase() {
  const studio = getStudioDatabase();
  migrateUnifiedAgents(studio);
  return studio;
}

function listTeamBots() {
  const studio = agentDatabase();
  const rows = studio.db.prepare('SELECT * FROM weave_team_bots WHERE binding_configured=1').all();
  const bindings = new Map(rows.map(row => [row.id, mapBotBinding(row)]));
  const defaults = getTeamSettings();
  return listSubagentProfiles().map(role => composeUnifiedAgent(role, bindings.get(role.id), defaults));
}

function getTeamBot(id) {
  if (typeof id !== 'string' || !id.trim()) return null;
  const studio = agentDatabase();
  const role = findSubagentProfile(id.trim());
  if (!role) return null;
  const binding = mapBotBinding(studio.db.prepare('SELECT * FROM weave_team_bots WHERE id=?').get(role.id));
  return composeUnifiedAgent(role, binding, getTeamSettings());
}

function ensureTeamBotBindingRow(id) {
  const studio = agentDatabase();
  const role = findSubagentProfile(id);
  if (!role) throw new Error('该智能体已不存在，请重新选择');
  studio.db.prepare(`INSERT INTO weave_team_bots(id, name, binding_configured)
    VALUES (?, '', 0) ON CONFLICT(id) DO NOTHING`).run(role.id);
}

function saveBinding(studio, role, input, existing) {
  const engineId = input.engineId ?? existing?.engineId ?? 'pi-studio';
  if (!isValidEngineId(engineId)) throw new Error('无效的执行引擎');
  const roleKind = input.roleKind ?? existing?.roleKind ?? 'worker';
  if (!ROLE_KINDS.has(roleKind)) throw new Error('无效的岗位角色');
  const sameEngine = existing?.engineId === engineId;
  const engineModel = engineId === 'pi-studio' ? ''
    : cleanSingleLine(input.engineModel ?? (sameEngine ? existing.engineModel : ''), '引擎模型', 256, false);
  const title = cleanSingleLine(input.title ?? existing?.title, '岗位头衔', 60, false);
  const customEngine = cleanCustomEngine(input.customEngine ?? (sameEngine ? existing.customEngine : {}));
  const pick = (key, choices, fallback) => {
    const value = input[key] ?? (sameEngine || key === 'defaultIsolation' ? existing?.[key] : undefined) ?? fallback;
    if (!choices.has(value)) throw new Error(`无效的执行配置 ${key}`);
    return value;
  };
  const engineReasoning = engineId === 'pi-studio'
    ? 'default'
    : pick('engineReasoning', ENGINE_REASONING_SET, 'default');
  const host = cleanSingleLine(input.executionHostId ?? (sameEngine ? existing.executionHostId : 'local'), '执行主机', 128);
  const now = Date.now();
  studio.db.prepare(`
    INSERT INTO weave_team_bots(id, name, binding_configured, title, role_kind, default_isolation, auto_accept_tasks,
      engine_id, engine_model, engine_reasoning, engine_permission_mode, engine_launch_mode, execution_host_id,
      capability_mode, enable_team_mcp, custom_engine_json, created_at, updated_at)
    VALUES (?, '', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET binding_configured=1, title=excluded.title, role_kind=excluded.role_kind,
      default_isolation=excluded.default_isolation, auto_accept_tasks=excluded.auto_accept_tasks,
      engine_id=excluded.engine_id, engine_model=excluded.engine_model, engine_reasoning=excluded.engine_reasoning,
      engine_permission_mode=excluded.engine_permission_mode, engine_launch_mode=excluded.engine_launch_mode,
      execution_host_id=excluded.execution_host_id, capability_mode=excluded.capability_mode,
      enable_team_mcp=excluded.enable_team_mcp, custom_engine_json=excluded.custom_engine_json,
      created_at=excluded.created_at, updated_at=excluded.updated_at
  `).run(role.id, title, roleKind, pick('defaultIsolation', ISOLATION_MODES, getTeamSettings().defaultIsolation),
    (input.autoAcceptTasks ?? existing?.autoAcceptTasks ?? true) ? 1 : 0,
    engineId, engineModel, engineReasoning,
    pick('enginePermissionMode', ENGINE_PERMISSION_SET, 'cli_default'), pick('engineLaunchMode', ENGINE_LAUNCH_SET, 'chat'),
    host, pick('capabilityMode', CAPABILITY_MODE_SET, 'cli_native'), (input.enableTeamMcp ?? existing?.enableTeamMcp ?? true) ? 1 : 0,
    JSON.stringify(customEngine), existing?.createdAt || now, now);
}

function saveTeamBot(input = {}) {
  const studio = agentDatabase();
  const write = () => {
    const prior = input.id ? findSubagentProfile(input.id) : null;
    if (input.id && !prior) throw new Error('该智能体已不存在，请重新选择');
    const binding = prior && mapBotBinding(studio.db.prepare('SELECT * FROM weave_team_bots WHERE id=?').get(prior.id));
    const engineId = input.engineId ?? binding?.engineId ?? 'pi-studio';
    const name = input.name ?? prior?.name ?? '';
    // An empty CLI selector on a switch back to Weave does not clear the role model.
    const model = input.model ?? (engineId === 'pi-studio' && input.engineModel || prior?.model || '');
    const rows = saveSubagentProfile({
      id: prior?.id, revision: input.revision ?? prior?.revision,
      name, model, avatarId: input.avatarId || prior?.avatarId || pickDefaultAvatar(listSubagentProfiles(), input.roleKind),
      description: input.description?.trim() || prior?.description || input.title?.trim() || name,
      instructions: input.instructions ?? prior?.instructions ?? '',
      mcpServers: input.mcpServers === undefined ? (prior?.mcpServers ?? null) : input.mcpServers,
      skills: input.skills === undefined ? (prior?.skills ?? null) : input.skills,
      harnessId: input.harnessId ?? prior?.harnessId ?? '',
      toolProfileId: input.toolProfileId ?? prior?.toolProfileId ?? '',
      permissionProfileId: input.permissionProfileId ?? prior?.permissionProfileId ?? '',
      runtimeOverrides: input.runtimeOverrides,
    });
    const role = prior ? rows.find(row => row.id === prior.id) : rows.at(-1);
    if (input.hasExecutionBinding === false) {
      // Retain the FK anchor if it is already referenced. Reset all overrides.
      studio.db.prepare(`UPDATE weave_team_bots SET binding_configured=0, title='', role_kind='worker', engine_id='pi-studio',
        engine_model='', engine_reasoning='default', engine_permission_mode='cli_default', execution_host_id='local',
        default_isolation='worktree', engine_launch_mode='chat', capability_mode='cli_native', enable_team_mcp=1,
        custom_engine_json='{}', auto_accept_tasks=1 WHERE id=?`).run(role.id);
    } else if (binding || input.hasExecutionBinding || input.engineId || input.roleKind || input.executionHostId
      || input.engineReasoning || input.enginePermissionMode || input.defaultIsolation || input.title) {
      saveBinding(studio, role, input, binding);
    }
    return getTeamBot(role.id);
  };
  return studio.db.isTransaction ? write() : studio.transaction(write);
}

function deleteTeamBot(id, revision) {
  const studio = agentDatabase();
  const write = () => {
    const role = findSubagentProfile(id);
    if (!role) throw new Error('该智能体已不存在');
    removeSubagentProfile({ id, revision: revision ?? role.revision });
    studio.db.prepare('DELETE FROM weave_team_bots WHERE id=?').run(id);
    return { ok: true, id };
  };
  return studio.db.isTransaction ? write() : studio.transaction(write);
}

function listTeamBotTemplates() {
  const studio = getStudioDatabase();
  return studio.db.prepare(
    'SELECT * FROM weave_team_bot_templates ORDER BY updated_at DESC, created_at DESC',
  ).all().map(mapBotTemplateRow);
}

function getTeamBotTemplate(id) {
  const clean = typeof id === 'string' ? id.trim() : '';
  if (!clean) return null;
  const studio = getStudioDatabase();
  return mapBotTemplateRow(studio.db.prepare('SELECT * FROM weave_team_bot_templates WHERE id = ?').get(clean));
}

function saveTeamBotTemplate(input = {}) {
  const studio = getStudioDatabase();
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : '';
  if (!name) throw new Error('模板名称不能为空');
  const now = Date.now();
  const existing = typeof input.id === 'string' && input.id.trim()
    ? studio.db.prepare('SELECT * FROM weave_team_bot_templates WHERE id = ?').get(input.id.trim())
    : null;
  const id = existing ? existing.id : randomUUID();

  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 80) : (existing?.title || '');
  const category = TEMPLATE_CATEGORIES.has(input.category)
    ? input.category
    : (existing && TEMPLATE_CATEGORIES.has(existing.category) ? existing.category : 'custom');
  const avatarId = portraitId(input.avatarId, portraitId(existing?.avatar_id));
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
      UPDATE weave_team_bot_templates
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
      INSERT INTO weave_team_bot_templates (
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
  const res = studio.db.prepare('DELETE FROM weave_team_bot_templates WHERE id = ?').run(clean);
  return { ok: res.changes > 0, id: clean };
}

async function teamBotResources(cwd) {
  agentDatabase();
  const resources = await roleResources(cwd || process.cwd());
  const engines = await discoverLocalEngines({ binaryOverrides: getEngineBinaryOverrides() });
  return {
    ...resources,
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
  ensureTeamBotBindingRow,
  initializeAgentLibrary: agentDatabase,
  getEngineBinaryOverrides,
  getTeamBot,
  getTeamBotTemplate,
  getTeamSettings,
  listTeamBots,
  listTeamBotTemplates,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  setProjectDefaultDelivery,
  teamBotResources,
};
