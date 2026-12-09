const { getSubagentConfig } = require('../../core/app-settings.cjs');
const { getToolProfilesSnapshot, matches } = require('../tools/tool-profiles.cjs');
const { evaluateSubagentBudget } = require('./subagent-budget.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { roleHarness } = require('./profiles.cjs');
const { THINKING_LEVELS, isFileToolPreset, resolveRoleDefaults, SUBAGENT_TOOL_NAMES } = require('./subagent-config.cjs');
const { subagentUsage } = require('./usage.cjs');

function runDefaults(cwd, profile) {
  return resolveRoleDefaults(getSubagentConfig('user'), getSubagentConfig('project', cwd || ''), profile?.runtimeOverrides);
}

function assertSpawnAvailable(defaults, state, profile, parentDefaults) {
  const total = Object.keys(state.agents).length;
  const parentLimit = parentDefaults?.maxSpawns;
  if (parentLimit !== undefined && total >= parentLimit) {
    throw new Error(`当前会话最多创建 ${parentLimit} 个子智能体`);
  }
  const scoped = profile?.runtimeOverrides?.maxSpawns !== undefined;
  const children = Object.values(state.agents).filter(child => !scoped || child.profileId === profile.id);
  if (children.length >= defaults.maxSpawns) {
    throw new Error(`当前会话最多创建 ${defaults.maxSpawns} 个${scoped ? '「' + profile.name + '」' : '子智能体'}`);
  }
}

function assertBudgetAvailable(parentConversationId, defaults, state, profile, parentDefaults = defaults, estimate) {
  const overrides = profile?.runtimeOverrides || {};
  const total = subagentUsage(state);
  const warnings = [];
  function check(limits, usage, label) {
    const budget = evaluateSubagentBudget(limits, usage);
    const tokens = budget.tokens + usage.reservedTokens + usage.unconfirmedTokens;
    const cost = budget.costUsd + usage.reservedCostUsd + usage.unconfirmedCostUsd;
    if (!(limits.budgetTokens > 0 && (tokens >= limits.budgetTokens || tokens + (estimate?.tokens || 0) > limits.budgetTokens))
      && !(limits.budgetCostUsd > 0 && (cost >= limits.budgetCostUsd || cost + (estimate?.costUsd || 0) > limits.budgetCostUsd))) return;
    const reason = label + (estimate ? '预计超出预算' : '预算已用尽') + '（含已用、在途及未确认估算）';
    if (limits.budgetAction === 'stop') throw new Error(reason);
    warnings.push(reason);
  }
  check(parentDefaults, total, '子智能体');
  let usage = total;
  if (overrides.budgetAction === 'stop' && parentDefaults.budgetAction === 'warn') {
    check({ budgetAction: 'stop', budgetTokens: overrides.budgetTokens === undefined ? parentDefaults.budgetTokens : 0,
      budgetCostUsd: overrides.budgetCostUsd === undefined ? parentDefaults.budgetCostUsd : 0 }, total, '「' + profile.name + '」继承的');
  }
  if (Object.hasOwn(overrides, 'budgetTokens') || Object.hasOwn(overrides, 'budgetCostUsd')) {
    usage = subagentUsage(state, undefined, profile.id);
    check({ budgetTokens: overrides.budgetTokens, budgetCostUsd: overrides.budgetCostUsd,
      budgetAction: defaults.budgetAction }, usage, '「' + profile.name + '」');
  }
  return { ...usage, parentConversationId, ...(warnings.length ? { warning: warnings.join('\n') } : {}) };
}

const INHERIT_MODEL_TOKENS = new Set(['parent', 'inherit', 'default']);

function modelRef(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash === trimmed.length - 1) return undefined;
  return { provider: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) };
}

function parentModelLabel(agent) {
  return agent?.model?.provider && agent?.model?.modelId
    ? `${agent.model.provider}/${agent.model.modelId}`
    : '';
}

function resolveModelArgument(rawValue, models, agent) {
  if (typeof rawValue !== 'string') return { ref: undefined, inherited: true };
  const trimmed = rawValue.trim();
  if (!trimmed || INHERIT_MODEL_TOKENS.has(trimmed.toLowerCase())) {
    return { ref: undefined, inherited: true };
  }
  const explicit = modelRef(trimmed);
  if (explicit) return { ref: explicit, inherited: false };

  const parentProvider = agent?.model?.provider;
  if (parentProvider && models?.getModel?.(parentProvider, trimmed)) {
    return { ref: { provider: parentProvider, modelId: trimmed }, inherited: false };
  }
  const catalog = typeof models?.getModels === 'function' ? models.getModels() : [];
  const exactMatches = catalog.filter((item) => item?.id === trimmed && item?.provider);
  const matches = exactMatches.length > 0
    ? exactMatches
    : catalog.filter((item) => typeof item?.id === 'string' && item.id.toLowerCase() === trimmed.toLowerCase() && item?.provider);
  if (matches.length === 1) {
    return { ref: { provider: matches[0].provider, modelId: matches[0].id }, inherited: false };
  }
  const parentLabel = parentModelLabel(agent);
  const inheritHint = `如无需切换模型，请省略 model 参数以继承当前会话模型${parentLabel ? `（${parentLabel}）` : ''}。`;
  if (matches.length > 1) {
    const candidates = matches.slice(0, 5).map((item) => `${item.provider}/${item.id}`).join('、');
    throw new Error(`子智能体模型必须使用 provider/modelId 格式：「${trimmed}」匹配到多个来源（${candidates}）。${inheritHint}`);
  }
  throw new Error(`子智能体模型必须使用 provider/modelId 格式（未找到已启用的模型「${trimmed}」）。${inheritHint}`);
}

function thinkingRank(level) {
  return THINKING_LEVELS.indexOf(level);
}

function roleModelSettings(args, profile, defaults, models, piAi, agent) {
  let requestedModel;
  if (profile?.model) {
    requestedModel = profile.model === 'parent' ? undefined : modelRef(profile.model);
  } else if (typeof args.model === 'string' && args.model.trim()) {
    const resolved = resolveModelArgument(args.model, models, agent);
    requestedModel = resolved.inherited ? modelRef(defaults.defaultModel) : resolved.ref;
  } else {
    requestedModel = modelRef(defaults.defaultModel);
  }
  if (profile?.model && requestedModel) {
    const db = getStudioDatabase();
    if (!db.getProvider(requestedModel.provider)?.enabled || !db.getModel(requestedModel.provider, requestedModel.modelId)?.enabled) {
      throw new Error(`「${profile.name}」的模型已停用或移除，请重新选择。`);
    }
  }
  let requestedThinking = args.thinkingLevel || defaults.defaultThinking || undefined;
  // An inherited level also obeys an explicit ceiling. A conflicting call argument is rejected.
  if (!args.thinkingLevel && defaults.maxThinking && thinkingRank(requestedThinking || agent.thinkingLevel) > thinkingRank(defaults.maxThinking)) {
    requestedThinking = defaults.maxThinking;
  }
  if (requestedThinking && !THINKING_LEVELS.includes(requestedThinking)) {
    throw new Error(`子智能体 thinking 强度无效：${requestedThinking}`);
  }
  if (
    requestedThinking
    && defaults.maxThinking
    && thinkingRank(requestedThinking) > thinkingRank(defaults.maxThinking)
  ) {
    throw new Error(`子智能体 thinking 强度不能高于 ${defaults.maxThinking}`);
  }
  const childModel = requestedModel
    ? models.getModel(requestedModel.provider, requestedModel.modelId)
    : undefined;
  if (requestedModel && !childModel) {
    const parentLabel = parentModelLabel(agent);
    throw new Error(
      `子智能体模型不存在或尚未启用：${requestedModel.provider}/${requestedModel.modelId}。请省略 model 参数以继承当前会话模型${parentLabel ? `（${parentLabel}）` : ''}，或使用设置中已启用的 provider/modelId。`,
    );
  }
  const effectiveModel = childModel || (requestedThinking && agent.model && models?.getModel(agent.model.provider, agent.model.modelId));
  if (effectiveModel && requestedThinking) {
    const levels = piAi.getSupportedThinkingLevels(effectiveModel);
    if (!levels.includes(requestedThinking)) {
      if (!profile?.model || args.thinkingLevel || profile.runtimeOverrides.defaultThinking) {
        throw new Error(`模型 ${effectiveModel.provider}/${effectiveModel.id} 不支持 thinking=${requestedThinking}`);
      }
      requestedThinking = levels.filter(level => thinkingRank(level) <= thinkingRank(requestedThinking)).at(-1);
      if (!requestedThinking) throw new Error('角色模型没有符合当前思考强度上限的选项');
    }
  }
  return { requestedModel, requestedThinking };
}

function childExtensionsFor(agent, profile, channel, managerName = 'studio-subagents') {
  const fileOnly = isFileToolPreset(profile?.runtimeOverrides?.allowedTools);
  const selected = (agent.extensions || []).filter(extension => {
    if (extension.name === managerName || extension.name === channel.name || extension.name === 'studio-long-task') return false;
    if (extension.name === 'studio-mcp-catalog' && fileOnly) return false;
    if (!extension.name.startsWith('studio-mcp:')) return true;
    return !fileOnly && (!profile?.mcpServers || profile.mcpServers.includes(extension.name.slice('studio-mcp:'.length)));
  });
  return [...selected, channel];
}

function childInstructions(name, parentId, supervisor, roleInstruction, taskInstruction) {
  const directions = [
    `You are Studio subagent "${name}" (parent conversation ${parentId}).`,
    'Work only within the tools and workspace granted to this child conversation.',
    'Never claim to have created another subagent. Child conversations cannot spawn children.',
    ...(supervisor ? ['Use contact_supervisor only when parent approval or missing context blocks safe progress. The request is asynchronous; continue with independent work while awaiting a reply.'] : []),
  ];
  return [roleInstruction, taskInstruction, directions.join('\n')].filter(Boolean).join('\n\n');
}

function childToolsFor(agent, defaults, childSupervisorTool, profile, { background = true } = {}) {
  const access = profile?.runtimeOverrides?.allowedTools;
  const toolProfile = profile?.toolProfileId
    ? getToolProfilesSnapshot().profiles.find(item => item.id === profile.toolProfileId)
    : undefined;
  const mcpServers = profile?.mcpServers ?? (toolProfile?.mcpMode === 'picked' ? toolProfile.mcpServers : null);
  const allowed = defaults.allowedTools.length > 0 || Array.isArray(access)
    ? new Set(defaults.allowedTools)
    : undefined;
  const modelTools = [];
  const enabledTools = [];
  const enabledNames = new Set();
  // Durable resolves duplicate tool names in extension order. File presets only trust
  // the registered coding/filesystem implementations, including their permission wraps.
  const owners = new Map();
  for (const extension of agent.extensions || []) {
    for (const tool of extension.tools || []) owners.set(tool.name, extension.name);
  }
  const fileOnly = isFileToolPreset(access);
  const mcpAllowed = name => {
    if (!name.startsWith('mcp__')) return true;
    if (toolProfile && toolProfile.mcpMode === 'none' && !profile?.mcpServers) return false;
    if (!mcpServers && access === undefined) return true;
    const owner = owners.get(name);
    return owner?.startsWith('studio-mcp:') && (!mcpServers || mcpServers.includes(owner.slice('studio-mcp:'.length)));
  };
  const toolProfileAllowed = (name) => {
    if (!toolProfile || access !== undefined) return true;
    if (name.startsWith('mcp__')) return true;
    return toolProfile.enabled.some((pattern) => matches(pattern, name));
  };
  const canExpose = (tool) => (
    tool?.name
    && !SUBAGENT_TOOL_NAMES.has(tool.name)
    && tool.name !== 'long_task'
    && mcpAllowed(tool.name)
    && toolProfileAllowed(tool.name)
    && (!fileOnly || owners.get(tool.name) === (['ls', 'find', 'grep'].includes(tool.name) ? 'studio-filesystem-tools' : 'coding-tools'))
    && (!allowed || allowed.has(tool.name) || (Array.isArray(access) && tool.name.startsWith('mcp__')))
  );
  const add = (target, names, tool) => {
    if (!canExpose(tool) || names.has(tool.name)) return;
    names.add(tool.name);
    target.push(tool);
  };
  const modelNames = new Set();
  for (const tool of Array.isArray(agent.tools) ? agent.tools : []) {
    add(enabledTools, enabledNames, tool);
    add(modelTools, modelNames, tool);
  }
  // agent.callable contains tools available to nested/codemode calls even when
  // the model is not offered them directly. It is an expansion of `tools`, not
  // a replacement for the model-facing filter.
  for (const tool of Array.isArray(agent.callable) ? agent.callable : []) {
    add(enabledTools, enabledNames, tool);
  }
  for (const tool of agent.deferred || []) add(enabledTools, enabledNames, tool);
  if (Array.isArray(access) && enabledTools.some(tool => tool.deferred) && !modelNames.has('tool_search')) {
    const search = agent.tools?.find(tool => tool.name === 'tool_search');
    if (search && owners.get('tool_search') === 'tool-search') {
      if (!enabledNames.has(search.name)) enabledTools.push(search);
      modelTools.push(search);
    }
  }
  if (access === undefined && defaults.allowedTools.length > 0 && enabledTools.length === 0) {
    throw new Error(
      `子智能体的工具白名单与父智能体当前工具没有交集：${defaults.allowedTools.join(', ')}`,
    );
  }
  if (background && defaults.supervisorEnabled && childSupervisorTool) {
    const addSupervisorTool = (target, names) => {
      if (names.has(childSupervisorTool.name)) return;
      names.add(childSupervisorTool.name);
      target.push(childSupervisorTool);
    };
    addSupervisorTool(enabledTools, enabledNames);
    addSupervisorTool(modelTools, modelNames);
  }
  return { enabledTools, modelTools };
}

// A named background child can receive new input long after it was created.
// Reconcile the role before delivering that input, retaining its existing worktree and history.
async function refreshBackgroundRole(durable, runtime, child, parent, defaults, profile, ChildContext, context) {
  if (!defaults.backgroundEnabled) throw new Error('此角色已关闭后台运行');
  const channel = runtime.registry.extension('studio-subagent-channel');
  if (!channel) throw new Error('无法确认子智能体运行上下文');
  const childState = await runtime.snapshot(ChildContext, child.id, context);
  if (!childState) throw new Error('无法读取子智能体运行上下文');
  const { enabledTools, modelTools } = childToolsFor(parent, defaults, channel.tools.find(tool => tool.name === 'contact_supervisor'), profile);
  const { requestedModel, requestedThinking } = roleModelSettings(childState?.modelArguments || {}, profile, defaults, runtime.models,
    await import('@earendil-works/pi-ai'), parent);
  const rolePrompt = profile ? { harness: roleHarness(profile, parent.cwd), skills: profile.skills, workspace: parent.cwd || '' } : null;
  await runtime.commit(async tx => {
    await durable.configure(tx, child.id, {
      extensions: childExtensionsFor(parent, profile, channel), tools: enabledTools, modelTools,
      ...(profile || childState.modelArguments ? { model: requestedModel || parent.model, thinkingLevel: requestedThinking || parent.thinkingLevel } : {}),
      // Older children only store the compiled instructions. Preserve their caller's text.
      ...(typeof childState.taskInstruction === 'string' ? { instructions: childInstructions(childState.name,
        childState.parentConversationId, defaults.supervisorEnabled, profile?.instructions, childState.taskInstruction) } : {}),
    });
    const stored = await tx.doc(ChildContext, child.id);
    stored.supervisorEnabled = defaults.supervisorEnabled;
    stored.permissionProfileId = profile?.permissionProfileId || '';
    stored.rolePrompt = rolePrompt;
  }, context);
}

module.exports = { roleModelSettings, refreshBackgroundRole, runDefaults, assertBudgetAvailable, assertSpawnAvailable, childExtensionsFor, childToolsFor, childInstructions };
