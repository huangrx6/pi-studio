'use strict';

const { getPermissionProfilesSnapshot } = require('../../core/app-settings.cjs');
const { requestedProfile, roleHarness } = require('./profiles.cjs');
const { createProtocol } = require('./protocol.cjs');
const { resolveRoleDefaults, isFileToolPreset, THINKING_LEVELS } = require('./subagent-config.cjs');

// A primary conversation may run as a role without becoming a child. Keep
// its native delegation tools unless the selected tool policy excludes them.
function executionRole(id, cwd, fileAccess) {
  if (!id) return null;
  const profile = requestedProfile(id);
  if (profile.permissionProfileId && !getPermissionProfilesSnapshot(cwd).profiles.some(p => p.id === profile.permissionProfileId)) {
    throw new Error(`「${profile.name}」的权限方案已不存在，请重新选择。`);
  }
  const ceiling = isFileToolPreset(fileAccess)
    ? new Set(resolveRoleDefaults({}, {}, { allowedTools: fileAccess }).allowedTools) : null;
  const access = profile.runtimeOverrides.allowedTools;
  const fileOnly = isFileToolPreset(access);
  const restricted = fileOnly || Array.isArray(access);
  const tools = new Set(resolveRoleDefaults({}, {}, profile.runtimeOverrides).allowedTools);
  return {
    profileId: profile.toolProfileId,
    permissionProfileId: profile.permissionProfileId,
    rolePrompt: { harness: roleHarness(profile, cwd), workspace: cwd, skills: profile.skills },
    filterTool({ extension, tool }) {
      if (ceiling && (!ceiling.has(tool.name) || extension.name !== (['ls', 'find', 'grep'].includes(tool.name) ? 'studio-filesystem-tools' : 'coding-tools'))) return false;
      if (extension.name.startsWith('studio-mcp:')) {
        return !fileOnly && (profile.mcpServers === null || profile.mcpServers.includes(extension.name.slice('studio-mcp:'.length)));
      }
      if (!restricted) return true;
      if (!tools.has(tool.name)) return false;
      return !fileOnly || extension.name === (['ls', 'find', 'grep'].includes(tool.name) ? 'studio-filesystem-tools' : 'coding-tools');
    },
  };
}

function executionThinking(requested, overrides = {}) {
  const thinking = requested && requested !== 'default' ? requested : overrides.defaultThinking;
  const limit = overrides.maxThinking;
  if (limit && (!thinking || THINKING_LEVELS.indexOf(thinking) > THINKING_LEVELS.indexOf(limit))) return limit;
  return thinking || 'default';
}

// Reuse the existing Durable role context at a request boundary. No parent
// link is created. Clearing the role must also clear a reused session.
async function setExecutionRole(conversation, runtime, role) {
  const { ChildContext } = createProtocol(runtime.durable);
  await conversation.commit(async tx => {
    const context = await tx.doc(ChildContext, Number(conversation.id));
    if (context.parentConversationId) throw new Error('不能更改子会话的角色');
    context.permissionProfileId = role?.permissionProfileId || '';
    context.rolePrompt = role?.rolePrompt || null;
  }, runtime.context);
}

module.exports = { executionRole, executionThinking, setExecutionRole };
