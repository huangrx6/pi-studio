const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { KEYS, RESERVED_OBJECT_KEYS, normalizeWorkspaceScope } = require('../../core/settings/store.cjs');
const {
  MAX_SESSION_POLICY_ID,
  canonicalPermissionSessionId,
  getPermissionPolicyStore,
  getPermissionProfilesStore,
} = require('../../core/settings/permissions.cjs');
const { getHarnessStore } = require('../../core/settings/harness.cjs');
const { getSubagentStore } = require('../../core/settings/subagents.cjs');
const { deleteWorkspaceToolProfile } = require('../tools/index.cjs');

/**
 * Remove every Studio preference scoped to a workspace. Project instructions,
 * skills, MCP resources, and the real folder live inside the workspace and are
 * left untouched; this clears only host-owned overrides and trust state.
 */
function deleteWorkspaceScopedSettings(cwd, sessionIds = []) {
  const workspace = normalizeWorkspaceScope(cwd, true);
  const db = getStudioDatabase();
  return db.transaction(() => {
    const permissionStore = getPermissionPolicyStore();
    delete permissionStore.workspaces[workspace];
    for (const value of sessionIds) {
      const id = canonicalPermissionSessionId(value);
      if (
        id
        && id.length <= MAX_SESSION_POLICY_ID
        && !RESERVED_OBJECT_KEYS.has(id)
      ) delete permissionStore.sessions[id];
    }
    db.setSetting(KEYS.permissionPolicy, permissionStore);

    const subagentSettings = getSubagentStore();
    const nextSubagentSettings = {
      ...subagentSettings,
      projects: { ...subagentSettings.projects },
    };
    delete nextSubagentSettings.projects[workspace];
    db.setSetting(KEYS.subagents, nextSubagentSettings);

    const harnessStore = getHarnessStore();
    delete harnessStore.workspaceProfiles[workspace];
    db.setSetting(KEYS.harness, harnessStore);

    if (Object.hasOwn(db.getSettings(), KEYS.permissionProfiles)) {
      const permProfiles = getPermissionProfilesStore();
      delete permProfiles.workspaceProfiles[workspace];
      db.setSetting(KEYS.permissionProfiles, permProfiles);
    }

    deleteWorkspaceToolProfile(workspace, db);
    return true;
  });
}

module.exports = { deleteWorkspaceScopedSettings };
