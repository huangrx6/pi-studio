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
const TASK_PRIORITIES = new Set(['urgent', 'high', 'medium', 'low']);
const TASK_STATUSES = new Set([
  'backlog',
  'planning',
  'queued',
  'in_progress',
  'blocked',
  'auto_reviewing',
  'in_review',
  'changes_requested',
  'done',
  'cancelled',
]);
const DELIVERY_MODES = new Set(['merge', 'apply', 'pr']);

const DEFAULT_TEAM_SETTINGS = Object.freeze({
  maxConcurrentTasks: 3,
  globalConcurrencyCap: 8,
  defaultDeliveryByWorkspace: {},
  maxRoomRelayDepth: 2,
  autoDispatchDag: true,
  autoReviewOnComplete: false,
  defaultReviewerBotId: '',
  autoCleanupWorktreeOnDelivery: true,
  defaultIsolation: 'worktree',
  visualTheme: 'anime',
  defaultRoomViewMode: 'chat',
  cliWallIsolationMode: 'worktree',
  maxActiveBotTerminals: 8,
  idleTerminalHibernateMinutes: 15,
  engines: {},
});

const BUILTIN_SQUADS = Object.freeze([
  {
    id: 'builtin-squad-fullstack',
    name: '敏捷全栈小队',
    description: '架构 Lead 统筹拆解，前端与后端并行在独立 Worktree 实现，代码审阅官把关质量。',
    builtin: true,
    members: [
      {
        name: '架构 Lead',
        title: '团队负责人',
        avatarId: 'bot-cobalt-visor',
        roleKind: 'lead',
        description: '分析复杂需求，拆解并行子任务与依赖关系，把控技术方案与最终验收。',
        instructions: '先通读相关代码与约定再给出清晰的拆解与实现计划；关注模块边界、兼容性和验证步骤。',
        defaultIsolation: 'worktree',
      },
      {
        name: '前端工程师',
        title: 'UI 与交互实现',
        avatarId: 'bot-mint-cube',
        roleKind: 'worker',
        description: '负责组件开发、状态管理、样式打磨与前端单测。',
        instructions: '严格沿用项目现有设计变量与组件模式，注重交互细节、无障碍访问与窄屏适配，完成后执行相关测试。',
        defaultIsolation: 'worktree',
      },
      {
        name: '后端工程师',
        title: '服务与数据层实现',
        avatarId: 'bot-octo-coder',
        roleKind: 'worker',
        description: '负责主进程领域服务、SQLite 迁移、IPC 契约与后端自动化测试。',
        instructions: '坚持最小侵入、清晰事务边界与可序列化 JSON 契约，补齐单元与集成测试并验证边界异常。',
        defaultIsolation: 'worktree',
      },
      {
        name: '代码审阅官',
        title: '独立质量把关',
        avatarId: 'bot-obsidian-owl',
        roleKind: 'reviewer',
        description: '独立审阅分支 Diff，排查回归风险、安全漏洞与测试缺口。',
        instructions: '按影响级别列出真实可复现的缺陷与修改建议，避免风格吹毛求疵，明确给出验证方式。',
        defaultIsolation: 'workspace',
      },
    ],
  },
  {
    id: 'builtin-squad-bughunter',
    name: 'Bug 猎手小队',
    description: '先精准定位根因与复现脚本，再隔离修复，最后补齐回归测试验证。',
    builtin: true,
    members: [
      {
        name: '排障诊断师',
        title: '根因分析',
        avatarId: 'bot-duck-debug',
        roleKind: 'researcher',
        description: '复现问题、追踪日志与调用链，定位最小根因。',
        instructions: '优先用一手日志、源码与最小复现脚本证实根因，区分已验证事实与推测。',
        defaultIsolation: 'workspace',
      },
      {
        name: '修复工程师',
        title: '缺陷修复',
        avatarId: 'bot-copper-retro',
        roleKind: 'worker',
        description: '针对已确认根因实施最小精准修复并验证无副作用。',
        instructions: '仅修改与根因直接相关的代码，附上修复前后的行为对比与验证命令输出。',
        defaultIsolation: 'worktree',
      },
      {
        name: '回归测试员',
        title: '测试与防回归',
        avatarId: 'bot-shiba-scout',
        roleKind: 'reviewer',
        description: '编写回归测试用例并验证核心链路全部通过。',
        instructions: '为修复点补充自动化回归测试，覆盖边界条件并确认原有测试套件无退化。',
        defaultIsolation: 'worktree',
      },
    ],
  },
  {
    id: 'builtin-squad-fanout',
    name: '方案竞速小队',
    description: '面向高难度架构或性能难题，先做调研再并行产出两套独立方案横向对比择优。',
    builtin: true,
    members: [
      {
        name: '资料研究员',
        title: '技术调研',
        avatarId: 'bot-amber-lens',
        roleKind: 'researcher',
        description: '梳理代码现状、行业最佳实践与权衡维度，产出调研简报。',
        instructions: '整理清晰的可追溯依据与方案评估维度，为并行实现提供准确上下文。',
        defaultIsolation: 'workspace',
      },
      {
        name: '方案工程师 A',
        title: '稳健方案实现',
        avatarId: 'bot-panda-core',
        roleKind: 'worker',
        description: '偏向低侵入、高可维护性的稳健实现路径。',
        instructions: '优先保持与现有架构高度一致、改动面收敛且易于长期维护。',
        defaultIsolation: 'worktree',
      },
      {
        name: '方案工程师 B',
        title: '极致体验实现',
        avatarId: 'bot-fox-mech',
        roleKind: 'worker',
        description: '探索性能或交互上限更高的突破性实现方案。',
        instructions: '在满足安全与稳定边界的前提下，追求最优性能或最顺滑的用户体验。',
        defaultIsolation: 'worktree',
      },
    ],
  },
]);

function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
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
  return [...new Set(value.map((item) => cleanSingleLine(item, label, 256, true)))];
}

function requireRegisteredWorkspace(studio, cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !studio.getWorkspace(cwd)) {
    throw new Error('请选择已登记的项目');
  }
  return path.resolve(cwd);
}

function pickDefaultAvatar(existingBots = [], roleKind = 'worker') {
  const used = new Set(existingBots.map((bot) => bot.avatarId).filter(Boolean));
  const preferredByRole = {
    lead: ['bot-cobalt-visor', 'bot-whale-architect', 'bot-violet-orb'],
    reviewer: ['bot-obsidian-owl', 'bot-slate-knight', 'bot-shiba-scout'],
    researcher: ['bot-amber-lens', 'bot-astro-helm', 'bot-duck-debug'],
    worker: ['bot-mint-cube', 'bot-fox-mech', 'bot-octo-coder', 'bot-coral-ears', 'bot-copper-retro', 'bot-jade-cat'],
  };
  for (const candidate of preferredByRole[roleKind] || []) {
    if (AVATAR_CATALOG[candidate] && !used.has(candidate)) return candidate;
  }
  const unused = AVATAR_IDS.find((id) => !used.has(id));
  return unused || AVATAR_IDS[0] || 'bot-cobalt-visor';
}

function normalizeRuntimeOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next = {};
  if (typeof raw.defaultThinking === 'string') next.defaultThinking = raw.defaultThinking;
  if (typeof raw.maxThinking === 'string') next.maxThinking = raw.maxThinking;
  if (raw.maxConcurrent !== undefined && raw.maxConcurrent !== null && raw.maxConcurrent !== '') {
    const n = Number(raw.maxConcurrent);
    if (Number.isFinite(n) && n >= 1 && n <= 16) next.maxConcurrent = Math.floor(n);
  }
  if (raw.taskTimeoutMs !== undefined && raw.taskTimeoutMs !== null && raw.taskTimeoutMs !== '') {
    const n = Number(raw.taskTimeoutMs);
    if (Number.isFinite(n) && n >= 10_000) next.taskTimeoutMs = Math.floor(n);
  }
  if (raw.budgetCostUsd !== undefined && raw.budgetCostUsd !== null && raw.budgetCostUsd !== '') {
    const n = Number(raw.budgetCostUsd);
    if (Number.isFinite(n) && n > 0) next.budgetCostUsd = Math.round(n * 1000) / 1000;
  }
  if (raw.budgetTokens !== undefined && raw.budgetTokens !== null && raw.budgetTokens !== '') {
    const n = Number(raw.budgetTokens);
    if (Number.isFinite(n) && n >= 1_000) next.budgetTokens = Math.floor(n);
  }
  return next;
}

function normalizeCustomEngine(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next = {};
  if (typeof raw.binaryPath === 'string' && raw.binaryPath.trim()) {
    next.binaryPath = cleanSingleLine(raw.binaryPath, '自定义可执行路径', 512, false);
  }
  if (Array.isArray(raw.args)) {
    next.args = raw.args
      .slice(0, 64)
      .map((item) => cleanSingleLine(String(item ?? ''), '启动参数', 512, false))
      .filter(Boolean);
  }
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    const env = {};
    for (const [k, v] of Object.entries(raw.env).slice(0, 32)) {
      if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(k) && typeof v === 'string') {
        env[k] = v.slice(0, 4_096);
      }
    }
    if (Object.keys(env).length) next.env = env;
  }
  return next;
}

function mapBotRow(row) {
  if (!row) return null;
  const roleKind = ROLE_KINDS.has(row.role_kind) ? row.role_kind : 'worker';
  const avatarId = AVATAR_CATALOG[row.avatar_id] ? row.avatar_id : pickDefaultAvatar([], roleKind);
  const engineId = isValidEngineId(row.engine_id) ? row.engine_id : 'pi-studio';
  const engineModel = row.engine_model || (engineId === 'pi-studio' ? row.model || '' : '');
  return {
    id: row.id,
    name: row.name,
    title: row.title || '',
    avatarId,
    roleKind,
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
    customEngine: normalizeCustomEngine(parseJson(row.custom_engine_json, {})),
    model: row.model || '',
    mcpServers: row.mcp_servers_json === null || row.mcp_servers_json === undefined
      ? null
      : parseJson(row.mcp_servers_json, []),
    skills: row.skills_json === null || row.skills_json === undefined
      ? null
      : parseJson(row.skills_json, []),
    harnessId: row.harness_id || '',
    toolProfileId: row.tool_profile_id || '',
    permissionProfileId: row.permission_profile_id || '',
    runtimeOverrides: normalizeRuntimeOverrides(parseJson(row.runtime_overrides_json, {})),
    defaultIsolation: ISOLATION_MODES.has(row.default_isolation) ? row.default_isolation : 'worktree',
    autoAcceptTasks: row.auto_accept_tasks !== 0,
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function mapSquadRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    members: parseJson(row.member_specs_json, []),
    builtin: Boolean(row.builtin),
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function mapRunRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    taskId: row.task_id,
    runNo: Number(row.run_no || 1),
    trigger: row.trigger || 'dispatch',
    botId: row.bot_id || '',
    conversationId: row.conversation_id || '',
    engineId: isValidEngineId(row.engine_id) ? row.engine_id : 'pi-studio',
    engineSessionId: row.engine_session_id || '',
    transcript: parseJson(row.transcript_json, []),
    status: row.status || 'running',
    baseTree: row.base_tree || '',
    endTree: row.end_tree || '',
    addedLines: Number(row.added_lines || 0),
    removedLines: Number(row.removed_lines || 0),
    changedFiles: Number(row.changed_files || 0),
    tokens: Number(row.tokens || 0),
    costUsd: Number(row.cost_usd || 0),
    durationMs: Number(row.duration_ms || 0),
    summary: row.summary || '',
    error: row.error || '',
    verifyResult: parseJson(row.verify_result_json, {}),
    startedAt: Number(row.started_at || 0),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? undefined : Number(row.finished_at),
  };
}

function mapTaskRow(row, { dependsOnIds = [], blockedByOpenIds = [], latestRun = null, worktree = null } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    seqNo: Number(row.seq_no),
    workspace: row.workspace,
    roomId: row.room_id || '',
    parentTaskId: row.parent_task_id || '',
    fanoutGroupId: row.fanout_group_id || '',
    fanoutLabel: row.fanout_label || '',
    title: row.title,
    description: row.description || '',
    acceptanceCriteria: row.acceptance_criteria || '',
    planMarkdown: row.plan_markdown || '',
    requirePlanApproval: Boolean(row.require_plan_approval),
    priority: TASK_PRIORITIES.has(row.priority) ? row.priority : 'medium',
    status: TASK_STATUSES.has(row.status) ? row.status : 'backlog',
    assigneeBotId: row.assignee_bot_id || '',
    reviewerBotId: row.reviewer_bot_id || '',
    conversationId: row.conversation_id || '',
    engineSessionId: row.engine_session_id || '',
    worktreeId: row.worktree_id || '',
    branchName: row.branch_name || '',
    baseBranch: row.base_branch || '',
    verifyStatus: row.verify_status || 'none',
    verifySummary: parseJson(row.verify_summary_json, {}),
    reviewVerdict: row.review_verdict || '',
    budgetUsd: row.budget_usd === null || row.budget_usd === undefined ? undefined : Number(row.budget_usd),
    maxTurns: row.max_turns === null || row.max_turns === undefined ? undefined : Number(row.max_turns),
    totalTokens: Number(row.total_tokens || 0),
    totalCostUsd: Number(row.total_cost_usd || 0),
    lastError: row.last_error || '',
    sortOrder: Number(row.sort_order || 0),
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
    completedAt: row.completed_at === null || row.completed_at === undefined ? undefined : Number(row.completed_at),
    dependsOnIds,
    blockedByOpenIds,
    latestRun,
    worktreeStatus: worktree?.status || '',
  };
}

function ensureBuiltinSquads(studio) {
  const existingRows = studio.db.prepare('SELECT id, member_specs_json FROM team_squads WHERE builtin = 1').all();
  const existingMap = new Map(existingRows.map((row) => [row.id, row.member_specs_json]));
  const now = Date.now();
  const insert = studio.db.prepare(`
    INSERT INTO team_squads(id, name, description, member_specs_json, builtin, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
  `);
  const update = studio.db.prepare(`
    UPDATE team_squads SET member_specs_json = ?, updated_at = ? WHERE id = ? AND builtin = 1
  `);
  for (const squad of BUILTIN_SQUADS) {
    const serialized = JSON.stringify(squad.members);
    if (!existingMap.has(squad.id)) {
      insert.run(squad.id, squad.name, squad.description, serialized, now, now);
    } else if (existingMap.get(squad.id) !== serialized) {
      update.run(serialized, now, squad.id);
    }
  }
}

function sanitizeEnginePreference(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  const defaultModel = typeof raw.defaultModel === 'string' ? raw.defaultModel.trim().slice(0, 180) : '';
  const defaultReasoning = ENGINE_REASONING_SET.has(raw.defaultReasoning) ? raw.defaultReasoning : 'default';
  const defaultPermissionMode = ENGINE_PERMISSION_SET.has(raw.defaultPermissionMode) ? raw.defaultPermissionMode : 'cli_default';
  const extraArgs = typeof raw.extraArgs === 'string' ? raw.extraArgs.trim().slice(0, 400) : '';
  const binaryOverride = typeof raw.binaryOverride === 'string' ? raw.binaryOverride.trim().slice(0, 400) : '';
  return {
    enabled,
    defaultModel,
    defaultReasoning,
    defaultPermissionMode,
    extraArgs,
    binaryOverride,
  };
}

function sanitizeEnginesMap(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object') return result;
  for (const [engineId, pref] of Object.entries(raw)) {
    if (!isValidEngineId(engineId)) continue;
    const clean = sanitizeEnginePreference(pref);
    if (clean) result[engineId] = clean;
  }
  return result;
}

function getTeamSettings() {
  const studio = getStudioDatabase();
  const raw = studio.getSetting(TEAM_SETTINGS_KEY, DEFAULT_TEAM_SETTINGS);
  const maxConcurrentTasks = Math.max(1, Math.min(8, Math.floor(Number(raw?.maxConcurrentTasks) || DEFAULT_TEAM_SETTINGS.maxConcurrentTasks)));
  const capRaw = raw?.globalConcurrencyCap;
  const globalConcurrencyCap = capRaw === 0
    ? 0
    : Math.max(0, Math.min(32, Math.floor(Number(capRaw ?? DEFAULT_TEAM_SETTINGS.globalConcurrencyCap))));
  const map = {};
  if (raw?.defaultDeliveryByWorkspace && typeof raw.defaultDeliveryByWorkspace === 'object') {
    for (const [key, mode] of Object.entries(raw.defaultDeliveryByWorkspace)) {
      if (typeof key === 'string' && DELIVERY_MODES.has(mode)) map[key] = mode;
    }
  }
  const relayRaw = raw?.maxRoomRelayDepth;
  const maxRoomRelayDepth = relayRaw === undefined || relayRaw === null
    ? DEFAULT_TEAM_SETTINGS.maxRoomRelayDepth
    : Math.max(0, Math.min(5, Math.floor(Number(relayRaw) || 0)));
  return {
    maxConcurrentTasks,
    globalConcurrencyCap,
    defaultDeliveryByWorkspace: map,
    maxRoomRelayDepth,
    autoDispatchDag: raw?.autoDispatchDag === undefined ? DEFAULT_TEAM_SETTINGS.autoDispatchDag : Boolean(raw.autoDispatchDag),
    autoReviewOnComplete: raw?.autoReviewOnComplete === undefined ? DEFAULT_TEAM_SETTINGS.autoReviewOnComplete : Boolean(raw.autoReviewOnComplete),
    defaultReviewerBotId: typeof raw?.defaultReviewerBotId === 'string' ? raw.defaultReviewerBotId.trim().slice(0, 120) : '',
    autoCleanupWorktreeOnDelivery: raw?.autoCleanupWorktreeOnDelivery === undefined
      ? DEFAULT_TEAM_SETTINGS.autoCleanupWorktreeOnDelivery
      : Boolean(raw.autoCleanupWorktreeOnDelivery),
    defaultIsolation: ISOLATION_MODES.has(raw?.defaultIsolation) ? raw.defaultIsolation : DEFAULT_TEAM_SETTINGS.defaultIsolation,
    visualTheme: raw?.visualTheme === 'sculpture' ? 'sculpture' : 'anime',
    defaultRoomViewMode: ['cli-wall', 'split'].includes(raw?.defaultRoomViewMode) ? raw.defaultRoomViewMode : 'chat',
    cliWallIsolationMode: raw?.cliWallIsolationMode === 'shared' ? 'shared' : 'worktree',
    maxActiveBotTerminals: Number.isFinite(Number(raw?.maxActiveBotTerminals))
      ? Math.max(2, Math.min(16, Math.floor(Number(raw.maxActiveBotTerminals))))
      : DEFAULT_TEAM_SETTINGS.maxActiveBotTerminals,
    idleTerminalHibernateMinutes: raw?.idleTerminalHibernateMinutes !== undefined && Number.isFinite(Number(raw.idleTerminalHibernateMinutes))
      ? Math.max(0, Math.min(240, Math.floor(Number(raw.idleTerminalHibernateMinutes))))
      : DEFAULT_TEAM_SETTINGS.idleTerminalHibernateMinutes,
    engines: sanitizeEnginesMap(raw?.engines),
  };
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
      maxRoomRelayDepth: patch.maxRoomRelayDepth !== undefined
        ? Math.max(0, Math.min(5, Math.floor(Number(patch.maxRoomRelayDepth) || 0)))
        : current.maxRoomRelayDepth,
      autoDispatchDag: patch.autoDispatchDag !== undefined
        ? Boolean(patch.autoDispatchDag)
        : current.autoDispatchDag,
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
      defaultRoomViewMode: ['chat', 'split', 'cli-wall'].includes(patch.defaultRoomViewMode)
        ? patch.defaultRoomViewMode
        : current.defaultRoomViewMode,
      cliWallIsolationMode: patch.cliWallIsolationMode === 'worktree' || patch.cliWallIsolationMode === 'shared'
        ? patch.cliWallIsolationMode
        : current.cliWallIsolationMode,
      maxActiveBotTerminals: patch.maxActiveBotTerminals !== undefined
        ? Math.max(2, Math.min(16, Math.floor(Number(patch.maxActiveBotTerminals) || current.maxActiveBotTerminals)))
        : current.maxActiveBotTerminals,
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
  const studio = getStudioDatabase();
  const workspace = requireRegisteredWorkspace(studio, cwd);
  const current = getTeamSettings();
  return saveTeamSettings({
    defaultDeliveryByWorkspace: {
      ...current.defaultDeliveryByWorkspace,
      [workspace]: mode,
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

function saveTeamBotInTx(studio, input = {}) {
    const all = listTeamBots();
    const existing = input.id ? all.find((bot) => bot.id === input.id) : null;
    if (input.id && !existing) throw new Error('该 AI 成员已不存在');
    const name = cleanSingleLine(input.name, '成员名称', 100, true);
    if (all.some((bot) => bot.id !== existing?.id && bot.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new Error('已有同名 AI 成员，请换一个名称');
    }
    const roleKind = input.roleKind !== undefined
      ? (ROLE_KINDS.has(input.roleKind) ? input.roleKind : (() => { throw new Error('无效的成员岗位类型'); })())
      : (existing?.roleKind || 'worker');
    const avatarId = input.avatarId
      ? (AVATAR_CATALOG[input.avatarId] ? input.avatarId : (() => { throw new Error('请选择一个内置头像'); })())
      : (existing?.avatarId || pickDefaultAvatar(all, roleKind));
    const engineId = input.engineId !== undefined
      ? (isValidEngineId(input.engineId) ? input.engineId : (() => { throw new Error('无效的 Agent 执行引擎'); })())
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
      ? (ENGINE_REASONING_SET.has(input.engineReasoning) ? input.engineReasoning : (() => { throw new Error('无效的思考档位'); })())
      : (existing?.engineReasoning || 'default');
    const enginePermissionMode = input.enginePermissionMode !== undefined
      ? (ENGINE_PERMISSION_SET.has(input.enginePermissionMode) ? input.enginePermissionMode : (() => { throw new Error('无效的引擎权限策略'); })())
      : (existing?.enginePermissionMode || 'cli_default');
    const engineLaunchMode = input.engineLaunchMode !== undefined
      ? (ENGINE_LAUNCH_SET.has(input.engineLaunchMode) ? input.engineLaunchMode : (() => { throw new Error('无效的启动模式'); })())
      : (existing?.engineLaunchMode || 'chat');
    const executionHostId = input.executionHostId !== undefined
      ? cleanSingleLine(input.executionHostId || 'local', '执行主机', 128, true)
      : (existing?.executionHostId || 'local');
    const capabilityMode = input.capabilityMode !== undefined
      ? (CAPABILITY_MODE_SET.has(input.capabilityMode) ? input.capabilityMode : (() => { throw new Error('无效的能力挂载模式'); })())
      : (existing?.capabilityMode || 'cli_native');
    const enableTeamMcp = input.enableTeamMcp !== undefined
      ? Boolean(input.enableTeamMcp)
      : (existing?.enableTeamMcp ?? true);
    const customEngine = input.customEngine !== undefined
      ? normalizeCustomEngine(input.customEngine)
      : (existing?.customEngine || {});
    const defaultIsolation = input.defaultIsolation !== undefined
      ? (ISOLATION_MODES.has(input.defaultIsolation) ? input.defaultIsolation : (() => { throw new Error('无效的隔离模式'); })())
      : (existing?.defaultIsolation || 'worktree');
    const title = input.title !== undefined ? cleanSingleLine(input.title, '岗位头衔', 60, false) : (existing?.title || '');
    const description = input.description !== undefined ? cleanMultiline(input.description, '职责说明', 400) : (existing?.description || '');
    const instructions = input.instructions !== undefined ? cleanMultiline(input.instructions, '成员指令', 16_000) : (existing?.instructions || '');
    const mcpServers = input.mcpServers !== undefined ? cleanResourceList(input.mcpServers, 'MCP 服务') : (existing?.mcpServers ?? null);
    const skills = input.skills !== undefined ? cleanResourceList(input.skills, '技能') : (existing?.skills ?? null);
    const harnessId = input.harnessId !== undefined ? cleanSingleLine(input.harnessId, 'Harness 配置', 128, false) : (existing?.harnessId || '');
    const toolProfileId = input.toolProfileId !== undefined ? cleanSingleLine(input.toolProfileId, '工具方案', 128, false) : (existing?.toolProfileId || '');
    const permissionProfileId = input.permissionProfileId !== undefined ? cleanSingleLine(input.permissionProfileId, '权限策略方案', 128, false) : (existing?.permissionProfileId || '');
    const runtimeOverrides = input.runtimeOverrides !== undefined
      ? normalizeRuntimeOverrides(input.runtimeOverrides)
      : (existing?.runtimeOverrides || {});
    const autoAcceptTasks = input.autoAcceptTasks !== undefined ? Boolean(input.autoAcceptTasks) : (existing?.autoAcceptTasks ?? true);
    const now = Date.now();
    const id = existing?.id || randomUUID();

    if (existing) {
      studio.db.prepare(`
        UPDATE team_bots
        SET name = ?, title = ?, avatar_id = ?, role_kind = ?, description = ?,
            instructions = ?, model = ?, mcp_servers_json = ?, skills_json = ?,
            harness_id = ?, tool_profile_id = ?, permission_profile_id = ?,
            runtime_overrides_json = ?, default_isolation = ?, auto_accept_tasks = ?,
            engine_id = ?, engine_model = ?, engine_reasoning = ?, engine_permission_mode = ?,
            engine_launch_mode = ?, execution_host_id = ?, capability_mode = ?,
            enable_team_mcp = ?, custom_engine_json = ?, updated_at = ?
        WHERE id = ?
      `).run(
        name,
        title,
        avatarId,
        roleKind,
        description,
        instructions,
        model,
        mcpServers === null ? null : JSON.stringify(mcpServers),
        skills === null ? null : JSON.stringify(skills),
        harnessId,
        toolProfileId,
        permissionProfileId,
        JSON.stringify(runtimeOverrides),
        defaultIsolation,
        autoAcceptTasks ? 1 : 0,
        engineId,
        engineModel,
        engineReasoning,
        enginePermissionMode,
        engineLaunchMode,
        executionHostId,
        capabilityMode,
        enableTeamMcp ? 1 : 0,
        JSON.stringify(customEngine),
        now,
        id,
      );
    } else {
      studio.db.prepare(`
        INSERT INTO team_bots(
          id, name, title, avatar_id, role_kind, description, instructions, model,
          mcp_servers_json, skills_json, harness_id, tool_profile_id, permission_profile_id,
          runtime_overrides_json, default_isolation, auto_accept_tasks,
          engine_id, engine_model, engine_reasoning, engine_permission_mode,
          engine_launch_mode, execution_host_id, capability_mode, enable_team_mcp,
          custom_engine_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        name,
        title,
        avatarId,
        roleKind,
        description,
        instructions,
        model,
        mcpServers === null ? null : JSON.stringify(mcpServers),
        skills === null ? null : JSON.stringify(skills),
        harnessId,
        toolProfileId,
        permissionProfileId,
        JSON.stringify(runtimeOverrides),
        defaultIsolation,
        autoAcceptTasks ? 1 : 0,
        engineId,
        engineModel,
        engineReasoning,
        enginePermissionMode,
        engineLaunchMode,
        executionHostId,
        capabilityMode,
        enableTeamMcp ? 1 : 0,
        JSON.stringify(customEngine),
        now,
        now,
      );
    }
    return getTeamBot(id);
}

function saveTeamBot(input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => saveTeamBotInTx(studio, input));
}

function deleteTeamBot(id) {
  if (typeof id !== 'string' || !id) throw new Error('请选择要删除的 AI 成员');
  const studio = getStudioDatabase();
  const result = studio.db.prepare('DELETE FROM team_bots WHERE id = ?').run(id);
  if (result.changes === 0) throw new Error('该 AI 成员已不存在');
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
    title: overrides.title || '团队成员',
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

function listTeamSquads() {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    ensureBuiltinSquads(studio);
    return studio.db.prepare('SELECT * FROM team_squads ORDER BY builtin DESC, created_at ASC, name ASC')
      .all()
      .map(mapSquadRow);
  });
}

function saveTeamSquad(input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    ensureBuiltinSquads(studio);
    const existing = input.id
      ? studio.db.prepare('SELECT * FROM team_squads WHERE id = ?').get(input.id)
      : null;
    if (existing?.builtin) throw new Error('内置编队模板不可直接修改，请另存为自定义编队');
    const name = cleanSingleLine(input.name, '编队名称', 80, true);
    const description = cleanMultiline(input.description, '编队说明', 400);
    const rawMembers = Array.isArray(input.members) ? input.members : [];
    if (!rawMembers.length) throw new Error('编队至少需要包含 1 名成员');
    const members = rawMembers.map((member) => ({
      name: cleanSingleLine(member.name, '成员名称', 100, true),
      title: cleanSingleLine(member.title || '', '岗位头衔', 60, false),
      avatarId: AVATAR_CATALOG[member.avatarId] ? member.avatarId : '',
      roleKind: ROLE_KINDS.has(member.roleKind) ? member.roleKind : 'worker',
      description: cleanMultiline(member.description || '', '职责说明', 400),
      instructions: cleanMultiline(member.instructions || '', '成员指令', 8_000),
      defaultIsolation: ISOLATION_MODES.has(member.defaultIsolation) ? member.defaultIsolation : 'worktree',
    }));
    const id = existing?.id || randomUUID();
    const now = Date.now();
    if (existing) {
      studio.db.prepare(`
        UPDATE team_squads SET name = ?, description = ?, member_specs_json = ?, updated_at = ?
        WHERE id = ?
      `).run(name, description, JSON.stringify(members), now, id);
    } else {
      studio.db.prepare(`
        INSERT INTO team_squads(id, name, description, member_specs_json, builtin, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, ?)
      `).run(id, name, description, JSON.stringify(members), now, now);
    }
    return mapSquadRow(studio.db.prepare('SELECT * FROM team_squads WHERE id = ?').get(id));
  });
}

function deleteTeamSquad(id) {
  const studio = getStudioDatabase();
  const row = studio.db.prepare('SELECT builtin FROM team_squads WHERE id = ?').get(id);
  if (!row) throw new Error('编队模板不存在');
  if (row.builtin) throw new Error('内置编队模板不可删除');
  studio.db.prepare('DELETE FROM team_squads WHERE id = ?').run(id);
  return { ok: true, id };
}

function applySquadToProject(cwd, squadId, { roomName } = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const workspace = requireRegisteredWorkspace(studio, cwd);
    ensureBuiltinSquads(studio);
    const squadRow = studio.db.prepare('SELECT * FROM team_squads WHERE id = ?').get(squadId);
    if (!squadRow) throw new Error('编队模板不存在');
    const squad = mapSquadRow(squadRow);

    const existingBots = listTeamBots();
    const byName = new Map(existingBots.map((bot) => [bot.name.toLocaleLowerCase(), bot]));
    const assignedBotIds = [];
    const createdBotIds = [];
    let leadBotId = null;

    for (const spec of squad.members) {
      let bot = byName.get(spec.name.toLocaleLowerCase());
      if (!bot) {
        bot = saveTeamBotInTx(studio, {
          name: spec.name,
          title: spec.title || '',
          avatarId: spec.avatarId || undefined,
          roleKind: spec.roleKind || 'worker',
          description: spec.description || '',
          instructions: spec.instructions || '',
          defaultIsolation: spec.defaultIsolation || 'worktree',
        });
        byName.set(bot.name.toLocaleLowerCase(), bot);
        createdBotIds.push(bot.id);
      }
      if (!assignedBotIds.includes(bot.id)) assignedBotIds.push(bot.id);
      if (!leadBotId && bot.roleKind === 'lead') leadBotId = bot.id;
    }

    const finalRoomName = cleanSingleLine(roomName || squad.name, '群聊名称', 100, true);
    const roomId = randomUUID();
    const now = Date.now();
    studio.db.prepare(`
      INSERT INTO team_rooms(id, workspace, name, kind, lead_bot_id, squad_id, archived, created_at, updated_at)
      VALUES (?, ?, ?, 'channel', ?, ?, 0, ?, ?)
    `).run(roomId, workspace, finalRoomName, leadBotId, squad.id, now, now);

    const addMember = studio.db.prepare(
      'INSERT INTO team_room_bots(room_id, bot_id, position) VALUES (?, ?, ?)',
    );
    assignedBotIds.forEach((botId, index) => addMember.run(roomId, botId, index));

    return {
      room: {
        id: roomId,
        name: finalRoomName,
        botIds: assignedBotIds,
        kind: 'channel',
        leadBotId: leadBotId || '',
        squadId: squad.id,
      },
      createdBotIds,
      bots: listTeamBots(),
    };
  });
}

function listProjectRooms(studio, workspace) {
  const rows = studio.db.prepare(`
    SELECT room.id, room.name, room.kind, room.lead_bot_id, room.squad_id, room.archived,
           member.bot_id
      FROM team_rooms room
      LEFT JOIN team_room_bots member ON member.room_id = room.id
     WHERE room.workspace = ? AND room.archived = 0
     ORDER BY room.rowid ASC, member.position ASC
  `).all(workspace);
  const rooms = [];
  for (const row of rows) {
    if (rooms.at(-1)?.id !== row.id) {
      rooms.push({
        id: row.id,
        name: row.name,
        kind: row.kind || 'channel',
        leadBotId: row.lead_bot_id || '',
        squadId: row.squad_id || '',
        botIds: [],
      });
    }
    if (row.bot_id !== null) rooms.at(-1).botIds.push(row.bot_id);
  }
  return rooms;
}

function detectCycle(studio, taskId, newDependsOnIds) {
  if (!newDependsOnIds.length) return false;
  if (newDependsOnIds.includes(taskId)) return true;
  const rows = studio.db.prepare('SELECT task_id, depends_on_task_id FROM team_board_task_dependencies').all();
  const adj = new Map();
  for (const row of rows) {
    if (row.task_id === taskId) continue;
    if (!adj.has(row.task_id)) adj.set(row.task_id, []);
    adj.get(row.task_id).push(row.depends_on_task_id);
  }
  adj.set(taskId, [...newDependsOnIds]);

  const visited = new Set();
  const stack = [...newDependsOnIds];
  while (stack.length) {
    const node = stack.pop();
    if (node === taskId) return true;
    if (visited.has(node)) continue;
    visited.add(node);
    for (const next of adj.get(node) || []) {
      stack.push(next);
    }
  }
  return false;
}

function hydrateTasks(studio, taskRows) {
  if (!taskRows.length) return [];
  const ids = taskRows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const depRows = studio.db.prepare(`
    SELECT dep.task_id, dep.depends_on_task_id, target.status AS dep_status
      FROM team_board_task_dependencies dep
      JOIN team_board_tasks target ON target.id = dep.depends_on_task_id
     WHERE dep.task_id IN (${placeholders})
  `).all(...ids);

  const depsByTask = new Map();
  const openDepsByTask = new Map();
  for (const row of depRows) {
    if (!depsByTask.has(row.task_id)) depsByTask.set(row.task_id, []);
    depsByTask.get(row.task_id).push(row.depends_on_task_id);
    if (row.dep_status !== 'done') {
      if (!openDepsByTask.has(row.task_id)) openDepsByTask.set(row.task_id, []);
      openDepsByTask.get(row.task_id).push(row.depends_on_task_id);
    }
  }

  const runRows = studio.db.prepare(`
    SELECT r.*
      FROM team_board_task_runs r
      JOIN (
        SELECT task_id, MAX(run_no) AS max_run_no
          FROM team_board_task_runs
         WHERE task_id IN (${placeholders})
         GROUP BY task_id
      ) latest ON latest.task_id = r.task_id AND latest.max_run_no = r.run_no
  `).all(...ids);
  const runByTask = new Map(runRows.map((row) => [row.task_id, mapRunRow(row)]));

  const wtIds = [...new Set(taskRows.map((r) => r.worktree_id).filter(Boolean))];
  const worktreesById = new Map();
  for (const wtId of wtIds) {
    const wt = studio.getManagedWorktree(wtId);
    if (wt) worktreesById.set(wtId, wt);
  }

  return taskRows.map((row) => mapTaskRow(row, {
    dependsOnIds: depsByTask.get(row.id) || [],
    blockedByOpenIds: openDepsByTask.get(row.id) || [],
    latestRun: runByTask.get(row.id) || null,
    worktree: row.worktree_id ? worktreesById.get(row.worktree_id) : null,
  }));
}

function listTeamTasks(cwd, { roomId, status } = {}) {
  const studio = getStudioDatabase();
  const workspace = requireRegisteredWorkspace(studio, cwd);
  const clauses = ['workspace = ?'];
  const params = [workspace];
  if (roomId) {
    clauses.push('room_id = ?');
    params.push(roomId);
  }
  if (status && TASK_STATUSES.has(status)) {
    clauses.push('status = ?');
    params.push(status);
  }
  const rows = studio.db.prepare(`
    SELECT * FROM team_board_tasks
    WHERE ${clauses.join(' AND ')}
    ORDER BY sort_order ASC, seq_no DESC
  `).all(...params);
  return hydrateTasks(studio, rows);
}

function listActiveRoomTasks(roomId) {
  const studio = getStudioDatabase();
  return studio.db.prepare(`
    SELECT t.id, t.seq_no AS seqNo, t.title, t.status,
           COALESCE(t.assignee_bot_id, '') AS assigneeBotId,
           COALESCE((SELECT started_at FROM team_board_task_runs WHERE task_id = t.id ORDER BY run_no DESC LIMIT 1),
                    t.updated_at, t.created_at) AS startedAt
    FROM team_board_tasks t
    WHERE t.room_id = ? AND t.status IN ('in_progress', 'auto_reviewing', 'queued')
    ORDER BY t.sort_order ASC, t.seq_no DESC
    LIMIT 2
  `).all(roomId);
}

function getTeamTask(taskId) {
  if (typeof taskId !== 'string' || !taskId) return null;
  const studio = getStudioDatabase();
  const row = studio.db.prepare('SELECT * FROM team_board_tasks WHERE id = ?').get(taskId);
  if (!row) return null;
  return hydrateTasks(studio, [row])[0] || null;
}

function setTeamTaskDependenciesInTx(studio, taskId, dependsOnIds = []) {
    const task = studio.db.prepare('SELECT id, workspace FROM team_board_tasks WHERE id = ?').get(taskId);
    if (!task) throw new Error('任务不存在');
    const unique = [...new Set((dependsOnIds || []).filter((id) => typeof id === 'string' && id.trim()))];
    for (const depId of unique) {
      const target = studio.db.prepare('SELECT id, workspace FROM team_board_tasks WHERE id = ?').get(depId);
      if (!target || target.workspace !== task.workspace) {
        throw new Error('前置依赖任务不存在或不属于同一项目');
      }
    }
    if (detectCycle(studio, taskId, unique)) {
      throw new Error('任务依赖不能形成循环引用');
    }
    studio.db.prepare('DELETE FROM team_board_task_dependencies WHERE task_id = ?').run(taskId);
    const insert = studio.db.prepare(
      'INSERT INTO team_board_task_dependencies(task_id, depends_on_task_id, kind) VALUES (?, ?, ?)',
    );
    for (const depId of unique) {
      insert.run(taskId, depId, 'blocks');
    }
    studio.db.prepare('UPDATE team_board_tasks SET updated_at = ? WHERE id = ?').run(Date.now(), taskId);
    return getTeamTask(taskId);
}

function setTeamTaskDependencies(taskId, dependsOnIds = []) {
  const studio = getStudioDatabase();
  return studio.transaction(() => setTeamTaskDependenciesInTx(studio, taskId, dependsOnIds));
}

function createTeamTaskInTx(studio, cwd, input = {}) {
  const workspace = requireRegisteredWorkspace(studio, cwd);
  const title = cleanSingleLine(input.title, '任务标题', 180, true);
  const description = cleanMultiline(input.description || '', '任务描述', 16_000);
  const acceptanceCriteria = cleanMultiline(input.acceptanceCriteria || '', '验收标准', 8_000);
  const priority = input.priority ? (TASK_PRIORITIES.has(input.priority) ? input.priority : 'medium') : 'medium';
  const status = input.status && TASK_STATUSES.has(input.status) ? input.status : 'backlog';
  const assigneeBotId = input.assigneeBotId || null;
  const reviewerBotId = input.reviewerBotId || null;
  const roomId = input.roomId || null;
  if (assigneeBotId && !studio.db.prepare('SELECT id FROM team_bots WHERE id = ?').get(assigneeBotId)) {
    throw new Error('指派的 AI 成员不存在');
  }
  if (reviewerBotId && !studio.db.prepare('SELECT id FROM team_bots WHERE id = ?').get(reviewerBotId)) {
    throw new Error('指定的审阅官不存在');
  }
  if (roomId && !studio.db.prepare('SELECT id FROM team_rooms WHERE id = ? AND workspace = ?').get(roomId, workspace)) {
    throw new Error('关联的群聊频道不存在');
  }
  const maxSeq = studio.db.prepare('SELECT COALESCE(MAX(seq_no), 0) AS max_seq FROM team_board_tasks WHERE workspace = ?').get(workspace);
  const seqNo = Number(maxSeq?.max_seq || 0) + 1;
  const id = randomUUID();
  const now = Date.now();
  const budgetUsd = input.budgetUsd !== undefined && input.budgetUsd !== null && input.budgetUsd !== ''
    ? Math.max(0.01, Number(input.budgetUsd))
    : null;
  const maxTurns = input.maxTurns !== undefined && input.maxTurns !== null && input.maxTurns !== ''
    ? Math.max(1, Math.floor(Number(input.maxTurns)))
    : null;

  studio.db.prepare(`
    INSERT INTO team_board_tasks(
      id, seq_no, workspace, room_id, parent_task_id, fanout_group_id, fanout_label,
      title, description, acceptance_criteria, plan_markdown, require_plan_approval,
      priority, status, assignee_bot_id, reviewer_bot_id, budget_usd, max_turns,
      sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    seqNo,
    workspace,
    roomId,
    input.parentTaskId || null,
    input.fanoutGroupId || '',
    input.fanoutLabel || '',
    title,
    description,
    acceptanceCriteria,
    cleanMultiline(input.planMarkdown || '', '方案说明', 16_000),
    input.requirePlanApproval ? 1 : 0,
    priority,
    status,
    assigneeBotId,
    reviewerBotId,
    Number.isFinite(budgetUsd) ? budgetUsd : null,
    Number.isFinite(maxTurns) ? maxTurns : null,
    Number(input.sortOrder ?? now),
    now,
    now,
  );

  if (Array.isArray(input.dependsOnIds) && input.dependsOnIds.length) {
    setTeamTaskDependenciesInTx(studio, id, input.dependsOnIds);
  }
  return getTeamTask(id);
}

function createTeamTask(cwd, input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => createTeamTaskInTx(studio, cwd, input));
}

function updateTeamTask(taskId, patch = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const current = studio.db.prepare('SELECT * FROM team_board_tasks WHERE id = ?').get(taskId);
    if (!current) throw new Error('任务不存在');

    const title = patch.title !== undefined ? cleanSingleLine(patch.title, '任务标题', 180, true) : current.title;
    const description = patch.description !== undefined ? cleanMultiline(patch.description, '任务描述', 16_000) : current.description;
    const acceptanceCriteria = patch.acceptanceCriteria !== undefined ? cleanMultiline(patch.acceptanceCriteria, '验收标准', 8_000) : current.acceptance_criteria;
    const planMarkdown = patch.planMarkdown !== undefined ? cleanMultiline(patch.planMarkdown, '方案说明', 16_000) : current.plan_markdown;
    const requirePlanApproval = patch.requirePlanApproval !== undefined ? (patch.requirePlanApproval ? 1 : 0) : current.require_plan_approval;
    const priority = patch.priority !== undefined
      ? (TASK_PRIORITIES.has(patch.priority) ? patch.priority : (() => { throw new Error('无效的优先级'); })())
      : current.priority;
    const status = patch.status !== undefined
      ? (TASK_STATUSES.has(patch.status) ? patch.status : (() => { throw new Error('无效的任务状态'); })())
      : current.status;
    const assigneeBotId = patch.assigneeBotId !== undefined ? (patch.assigneeBotId || null) : current.assignee_bot_id;
    const reviewerBotId = patch.reviewerBotId !== undefined ? (patch.reviewerBotId || null) : current.reviewer_bot_id;
    const roomId = patch.roomId !== undefined ? (patch.roomId || null) : current.room_id;

    if (assigneeBotId && !studio.db.prepare('SELECT id FROM team_bots WHERE id = ?').get(assigneeBotId)) {
      throw new Error('指派的 AI 成员不存在');
    }
    if (reviewerBotId && !studio.db.prepare('SELECT id FROM team_bots WHERE id = ?').get(reviewerBotId)) {
      throw new Error('指定的审阅官不存在');
    }
    if (roomId && !studio.db.prepare('SELECT id FROM team_rooms WHERE id = ? AND workspace = ?').get(roomId, current.workspace)) {
      throw new Error('关联的群聊频道不存在');
    }

    const now = Date.now();
    const completedAt = status === 'done'
      ? (current.completed_at || now)
      : (patch.status !== undefined ? null : current.completed_at);

    studio.db.prepare(`
      UPDATE team_board_tasks
      SET title = ?, description = ?, acceptance_criteria = ?, plan_markdown = ?,
          require_plan_approval = ?, priority = ?, status = ?, assignee_bot_id = ?,
          reviewer_bot_id = ?, room_id = ?, conversation_id = ?, engine_session_id = ?,
          worktree_id = ?, branch_name = ?, base_branch = ?, verify_status = ?,
          verify_summary_json = ?, review_verdict = ?, budget_usd = ?, max_turns = ?,
          total_tokens = ?, total_cost_usd = ?, last_error = ?, sort_order = ?,
          updated_at = ?, completed_at = ?
      WHERE id = ?
    `).run(
      title,
      description,
      acceptanceCriteria,
      planMarkdown,
      requirePlanApproval,
      priority,
      status,
      assigneeBotId,
      reviewerBotId,
      roomId,
      patch.conversationId !== undefined ? String(patch.conversationId || '') : current.conversation_id,
      patch.engineSessionId !== undefined ? String(patch.engineSessionId || '') : (current.engine_session_id || ''),
      patch.worktreeId !== undefined ? String(patch.worktreeId || '') : current.worktree_id,
      patch.branchName !== undefined ? String(patch.branchName || '') : current.branch_name,
      patch.baseBranch !== undefined ? String(patch.baseBranch || '') : current.base_branch,
      patch.verifyStatus !== undefined ? String(patch.verifyStatus || 'none') : current.verify_status,
      patch.verifySummary !== undefined ? JSON.stringify(patch.verifySummary || {}) : current.verify_summary_json,
      patch.reviewVerdict !== undefined ? String(patch.reviewVerdict || '') : current.review_verdict,
      patch.budgetUsd !== undefined ? (patch.budgetUsd === null || patch.budgetUsd === '' ? null : Number(patch.budgetUsd)) : current.budget_usd,
      patch.maxTurns !== undefined ? (patch.maxTurns === null || patch.maxTurns === '' ? null : Math.floor(Number(patch.maxTurns))) : current.max_turns,
      patch.totalTokens !== undefined ? Math.max(0, Math.floor(Number(patch.totalTokens) || 0)) : current.total_tokens,
      patch.totalCostUsd !== undefined ? Math.max(0, Number(patch.totalCostUsd) || 0) : current.total_cost_usd,
      patch.lastError !== undefined ? String(patch.lastError || '').slice(0, 4_000) : current.last_error,
      patch.sortOrder !== undefined ? Number(patch.sortOrder) : current.sort_order,
      now,
      completedAt,
      taskId,
    );

    if (Array.isArray(patch.dependsOnIds)) {
      setTeamTaskDependenciesInTx(studio, taskId, patch.dependsOnIds);
    }
    return getTeamTask(taskId);
  });
}

function deleteTeamTask(taskId, { force = false } = {}) {
  const studio = getStudioDatabase();
  const row = studio.db.prepare('SELECT id, workspace, status, worktree_id FROM team_board_tasks WHERE id = ?').get(taskId);
  if (!row) throw new Error('任务不存在');
  if (!force && (row.status === 'in_progress' || row.status === 'auto_reviewing')) {
    throw new Error('任务正在运行中，请先停止后再删除');
  }
  studio.transaction(() => {
    studio.db.prepare(`
      UPDATE team_room_messages
      SET resolved = 1,
          payload_json = json_set(COALESCE(NULLIF(payload_json, ''), '{}'), '$.taskDeleted', json('true'))
      WHERE task_id = ?
    `).run(taskId);
    studio.db.prepare('DELETE FROM team_board_tasks WHERE id = ?').run(taskId);
  });
  return { ok: true, id: taskId, workspace: row.workspace, worktreeId: row.worktree_id || '' };
}

function listTaskRuns(taskId) {
  const studio = getStudioDatabase();
  return studio.db.prepare('SELECT * FROM team_board_task_runs WHERE task_id = ? ORDER BY run_no DESC')
    .all(taskId)
    .map(mapRunRow);
}

function createTaskRun(taskId, input = {}) {
  const studio = getStudioDatabase();
  return studio.transaction(() => {
    const maxRun = studio.db.prepare('SELECT COALESCE(MAX(run_no), 0) AS max_no FROM team_board_task_runs WHERE task_id = ?').get(taskId);
    const runNo = Number(maxRun?.max_no || 0) + 1;
    const id = randomUUID();
    const now = Date.now();
    studio.db.prepare(`
      INSERT INTO team_board_task_runs(
        id, task_id, run_no, trigger, bot_id, conversation_id, engine_id,
        engine_session_id, transcript_json, status, started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      taskId,
      runNo,
      input.trigger || 'dispatch',
      input.botId || null,
      input.conversationId || '',
      isValidEngineId(input.engineId) ? input.engineId : 'pi-studio',
      input.engineSessionId || '',
      JSON.stringify(Array.isArray(input.transcript) ? input.transcript : []),
      input.status || 'running',
      now,
    );
    return mapRunRow(studio.db.prepare('SELECT * FROM team_board_task_runs WHERE id = ?').get(id));
  });
}

function updateTaskRun(runId, patch = {}) {
  const studio = getStudioDatabase();
  const current = studio.db.prepare('SELECT * FROM team_board_task_runs WHERE id = ?').get(runId);
  if (!current) return null;
  studio.db.prepare(`
    UPDATE team_board_task_runs
    SET conversation_id = ?, engine_session_id = ?, transcript_json = ?,
        status = ?, base_tree = ?, end_tree = ?,
        added_lines = ?, removed_lines = ?, changed_files = ?,
        tokens = ?, cost_usd = ?, duration_ms = ?, summary = ?, error = ?,
        verify_result_json = ?, finished_at = ?
    WHERE id = ?
  `).run(
    patch.conversationId ?? current.conversation_id,
    patch.engineSessionId ?? (current.engine_session_id || ''),
    patch.transcript !== undefined ? JSON.stringify(Array.isArray(patch.transcript) ? patch.transcript : []) : (current.transcript_json || '[]'),
    patch.status ?? current.status,
    patch.baseTree ?? current.base_tree,
    patch.endTree ?? current.end_tree,
    patch.addedLines ?? current.added_lines,
    patch.removedLines ?? current.removed_lines,
    patch.changedFiles ?? current.changed_files,
    patch.tokens ?? current.tokens,
    patch.costUsd ?? current.cost_usd,
    patch.durationMs ?? current.duration_ms,
    String(patch.summary ?? current.summary ?? '').slice(0, 8_000),
    String(patch.error ?? current.error ?? '').slice(0, 4_000),
    patch.verifyResult !== undefined ? JSON.stringify(patch.verifyResult || {}) : current.verify_result_json,
    patch.finishedAt === undefined ? current.finished_at : patch.finishedAt,
    runId,
  );
  return mapRunRow(studio.db.prepare('SELECT * FROM team_board_task_runs WHERE id = ?').get(runId));
}

function countActiveTeamRuns(studio = getStudioDatabase()) {
  const row = studio.db.prepare(
    "SELECT COUNT(*) AS count FROM team_board_tasks WHERE status IN ('in_progress', 'auto_reviewing')",
  ).get();
  return Number(row?.count || 0);
}

function teamOverview(cwd) {
  const studio = getStudioDatabase();
  const bots = listTeamBots();
  const squads = listTeamSquads();
  const settings = getTeamSettings();
  const rooms = cwd ? listProjectRooms(studio, requireRegisteredWorkspace(studio, cwd)) : [];
  const tasks = cwd ? listTeamTasks(cwd) : [];
  const activeCount = tasks.filter((t) => t.status === 'in_progress' || t.status === 'auto_reviewing').length;
  const queuedCount = tasks.filter((t) => t.status === 'queued').length;
  const blockedCount = tasks.filter((t) => t.status === 'blocked' || t.status === 'planning').length;
  const reviewCount = tasks.filter((t) => t.status === 'in_review').length;
  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const totalCostUsd = tasks.reduce((sum, t) => sum + (t.totalCostUsd || 0), 0);
  const workspaceKey = cwd ? path.resolve(cwd) : '';
  const defaultDelivery = (workspaceKey && settings.defaultDeliveryByWorkspace[workspaceKey]) || 'merge';
  return {
    bots,
    squads,
    rooms,
    tasks,
    settings,
    defaultDelivery,
    fleet: {
      active: activeCount,
      globalActive: countActiveTeamRuns(studio),
      maxConcurrent: settings.maxConcurrentTasks,
      globalConcurrencyCap: settings.globalConcurrencyCap,
      queued: queuedCount,
      blocked: blockedCount,
      inReview: reviewCount,
      done: doneCount,
      totalCostUsd: Math.round(totalCostUsd * 10_000) / 10_000,
    },
  };
}

function getTeamRoomContext(cwd) {
  const studio = getStudioDatabase();
  return {
    bots: listTeamBots(),
    rooms: listProjectRooms(studio, requireRegisteredWorkspace(studio, cwd)),
    defaultViewMode: getTeamSettings().defaultRoomViewMode,
  };
}

/**
 * Zero-config bootstrap: opening a project in Team automatically ensures a
 * default collaboration room and at least one Lead member so users can start
 * talking immediately without filling setup forms first.
 */
function ensureProjectDefaultRoom(cwd) {
  const studio = getStudioDatabase();
  const workspace = requireRegisteredWorkspace(studio, cwd);
  let bots = listTeamBots();
  let rooms = listProjectRooms(studio, workspace);
  let bootstrapped = false;

  if (bots.length === 0) {
    const defaultLead = saveTeamBot({
      name: '主控助手',
      title: '团队主控',
      avatarId: 'bot-cobalt-visor',
      roleKind: 'lead',
      engineId: 'pi-studio',
      defaultIsolation: 'worktree',
      description: '默认团队主控，负责理解需求、统筹拆解并行任务与汇总结果。',
      instructions: '直接自然回复用户需求；需要拆解并行开发时优先使用 team_propose_dag 提出清晰计划并协调成员执行。',
    });
    bots = [defaultLead];
    bootstrapped = true;
  }

  if (rooms.length === 0) {
    const leadBot = bots.find((b) => b.roleKind === 'lead') || bots[0];
    const initialMemberIds = [
      ...(leadBot ? [leadBot.id] : []),
      ...bots.filter((b) => b.id !== leadBot?.id).slice(0, 3).map((b) => b.id),
    ];
    const roomId = randomUUID();
    const now = Date.now();
    studio.transaction(() => {
      studio.db.prepare(
        'INSERT INTO team_rooms(id, workspace, name, kind, lead_bot_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(roomId, workspace, '主协作频道', 'general', leadBot?.id || '', now);
      const insertMember = studio.db.prepare(
        'INSERT INTO team_room_bots(room_id, bot_id, position) VALUES (?, ?, ?)',
      );
      initialMemberIds.forEach((botId, pos) => insertMember.run(roomId, botId, pos));
    });
    rooms = listProjectRooms(studio, workspace);
    bootstrapped = true;
  }

  return {
    bots,
    rooms,
    room: rooms[0] || null,
    defaultViewMode: getTeamSettings().defaultRoomViewMode,
    bootstrapped,
  };
}

function getEngineBinaryOverrides() {
  const enginesMap = getTeamSettings().engines || {};
  const overrides = {};
  for (const [id, pref] of Object.entries(enginesMap)) {
    if (pref?.binaryOverride) overrides[id] = pref.binaryOverride;
  }
  return overrides;
}

async function teamBotResources(cwd) {
  const [resources, engines] = await Promise.all([
    roleResources(cwd || ''),
    discoverLocalEngines({ binaryOverrides: getEngineBinaryOverrides() }),
  ]);
  const subagentProfiles = listSubagentProfiles().map((p) => ({
    id: p.id,
    name: p.name,
    avatarId: p.avatarId,
    description: p.description,
    model: p.model,
  }));
  return {
    ...resources,
    avatars: AVATAR_IDS,
    subagentProfiles,
    engines,
    hosts: listExecutionHosts(),
  };
}

const TEMPLATE_CATEGORIES = new Set(['lead', 'engineering', 'quality', 'research', 'custom']);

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

function listTeamBotTemplates() {
  const studio = getStudioDatabase();
  const rows = studio.db.prepare(
    'SELECT * FROM team_bot_templates ORDER BY updated_at DESC, created_at DESC',
  ).all();
  return rows.map(mapBotTemplateRow);
}

function getTeamBotTemplate(id) {
  const clean = typeof id === 'string' ? id.trim() : '';
  if (!clean) return null;
  const studio = getStudioDatabase();
  const row = studio.db.prepare('SELECT * FROM team_bot_templates WHERE id = ?').get(clean);
  return mapBotTemplateRow(row);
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

module.exports = {
  AVATAR_CATALOG,
  AVATAR_IDS,
  BUILTIN_SQUADS,
  DEFAULT_TEAM_SETTINGS,
  DELIVERY_MODES,
  ISOLATION_MODES,
  ROLE_KINDS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TEMPLATE_CATEGORIES,
  applySquadToProject,
  countActiveTeamRuns,
  createTaskRun,
  createTeamTask,
  createTeamTaskInTx,
  deleteTeamBot,
  deleteTeamBotTemplate,
  deleteTeamSquad,
  deleteTeamTask,
  ensureProjectDefaultRoom,
  getTeamBot,
  getTeamBotTemplate,
  getTeamSettings,
  getEngineBinaryOverrides,
  getTeamTask,
  importTeamBotFromSubagent,
  listTaskRuns,
  listTeamBots,
  listTeamBotTemplates,
  listTeamSquads,
  listTeamTasks,
  listActiveRoomTasks,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  saveTeamSquad,
  setProjectDefaultDelivery,
  setTeamTaskDependencies,
  setTeamTaskDependenciesInTx,
  teamBotResources,
  teamOverview,
  getTeamRoomContext,
  updateTaskRun,
  updateTeamTask,
};
