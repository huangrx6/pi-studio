'use strict';

// Binding columns never override a role's identity or capabilities. The
// plain model is the Weave model even when a CLI is selected for execution.
function composeUnifiedAgent(role, binding, defaults = {}) {
  if (!role) return null;
  const engineId = binding?.engineId || 'pi-studio';
  const model = role.model === 'parent' ? '' : role.model;
  return {
    ...role,
    roleId: role.id,
    title: binding?.title || '',
    roleKind: binding?.roleKind || 'worker',
    defaultIsolation: binding?.defaultIsolation || defaults.defaultIsolation || 'worktree',
    autoAcceptTasks: binding?.autoAcceptTasks !== false,
    engineId,
    engineModel: engineId === 'pi-studio' ? model : (binding?.engineModel || ''),
    engineReasoning: binding?.engineReasoning || 'default',
    enginePermissionMode: binding?.enginePermissionMode || 'cli_default',
    engineLaunchMode: binding?.engineLaunchMode || 'chat',
    executionHostId: binding?.executionHostId || 'local',
    capabilityMode: binding?.capabilityMode || 'cli_native',
    enableTeamMcp: binding?.enableTeamMcp !== false,
    customEngine: binding?.customEngine || {},
    hasExecutionBinding: Boolean(binding),
    createdAt: binding?.createdAt ?? 0,
    updatedAt: binding?.updatedAt ?? 0,
  };
}

// Absence of a task-level choice means inherit. Do not take a CLI model or
// remote host from a binding for a different engine.
function resolveThreadExecution(input, preset, defaults = {}) {
  const engineId = input.engineId || preset?.engineId || 'pi-studio';
  const bound = preset?.engineId === engineId ? preset : null;
  return {
    engineId,
    model: input.model ?? bound?.engineModel
      ?? (engineId === 'pi-studio' && preset?.model && preset.model !== 'parent' ? preset.model : ''),
    reasoning: input.reasoning || bound?.engineReasoning || 'default',
    permissionMode: input.permissionMode || bound?.enginePermissionMode || 'cli_default',
    executionHostId: input.executionHostId || bound?.executionHostId || 'local',
    isolation: input.isolation || preset?.defaultIsolation || defaults.defaultIsolation || 'worktree',
  };
}

module.exports = { composeUnifiedAgent, resolveThreadExecution };
