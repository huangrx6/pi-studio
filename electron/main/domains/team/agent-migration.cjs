'use strict';

const { portraitId, defaultPortrait } = require('../../core/role-portraits.cjs');
const {
  importSubagentProfile, listSubagentProfiles, saveSubagentProfile, THINKING_LEVELS,
} = require('../subagents/index.cjs');

const MIGRATION_KEY = 'studio.team.unifiedRolesMigrated.v2';

function availableName(name, names) {
  const base = name.trim() || '智能体';
  let unique = base;
  for (let n = 2; names.has(unique.toLocaleLowerCase()); n++) {
    const suffix = ` (${n})`;
    unique = base.slice(0, 100 - suffix.length) + suffix;
  }
  names.add(unique.toLocaleLowerCase());
  return unique;
}

function legacySelection(raw, key, unmapped) {
  if (raw == null) return null;
  try {
    const list = JSON.parse(raw);
    if (list === null || (Array.isArray(list) && list.length <= 256 &&
      list.every(item => typeof item === 'string' && item.trim() && item.length <= 256))) return list;
  } catch { /* Preserve the original value below for recovery. */ }
  // Do not turn a damaged allowlist into unrestricted inheritance.
  unmapped[key] = raw;
  return [];
}

function migrateOverrides(raw, unmapped) {
  let settings;
  try { settings = JSON.parse(raw || '{}'); } catch { /* Preserve the original below. */ }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    unmapped.runtimeOverrides = raw;
    return {};
  }
  const { thinkingLevel, maxTurns, worktreeIsolation, ...extra } = settings;
  const overrides = {};
  if (thinkingLevel && THINKING_LEVELS.includes(thinkingLevel)) overrides.defaultThinking = thinkingLevel;
  else if (thinkingLevel) unmapped.thinkingLevel = thinkingLevel;
  if (worktreeIsolation) {
    const mode = { never: 'off', auto: 'background', always: 'always' };
    if (Object.hasOwn(mode, worktreeIsolation)) overrides.worktreeIsolation = mode[worktreeIsolation];
    else unmapped.worktreeIsolation = worktreeIsolation;
  }
  // maxTurns has no equivalent in role budgets. Never reinterpret it as a
  // spawn count or discard it during migration.
  if (maxTurns != null) unmapped.maxTurns = maxTurns;
  if (Object.keys(extra).length) unmapped.runtimeOverrides = extra;
  return overrides;
}

function migrateUnifiedAgents(studio) {
  if (studio.getSetting(MIGRATION_KEY, false)) return;
  const migrate = () => {
    if (studio.getSetting(MIGRATION_KEY, false)) return;
    const v1 = studio.getSetting('studio.team.unifiedRolesMigrated.v1', false);
    const profiles = new Map(listSubagentProfiles().map(role => [role.id, role]));
    const names = new Set([...profiles.values()].map(role => role.name.toLocaleLowerCase()));
    const legacy = Object.create(null);
    const rows = studio.db.prepare("SELECT * FROM weave_team_bots WHERE name <> '' ORDER BY rowid").all();
    for (const row of rows) {
      const role = profiles.get(row.id);
      // In v1 a removed role could leave a stale snapshot. Its presence is
      // not authority to recreate the role. Existing thread IDs remain valid.
      if (v1 && !role) continue;
      const builtin = row.engine_id === 'pi-studio';
      const model = row.model || (builtin ? row.engine_model : '') || '';
      const avatarId = portraitId(row.avatar_id, '');
      const extra = {};
      const runtimeOverrides = migrateOverrides(row.runtime_overrides_json, extra);
      if (!role) {
        const skills = legacySelection(row.skills_json, 'skills', extra);
        const mcpServers = legacySelection(row.mcp_servers_json, 'mcpServers', extra);
        const validModel = !model || model === 'parent' || /^[^\s/]+\/.+$/u.test(model);
        if (!validModel) extra.model = model;
        importSubagentProfile({
          id: row.id, name: availableName(row.name, names), avatarId: avatarId || defaultPortrait,
          description: row.description || row.title || row.name, instructions: row.instructions,
          model: validModel ? model : '', skills, mcpServers, harnessId: row.harness_id,
          toolProfileId: row.tool_profile_id, permissionProfileId: row.permission_profile_id, runtimeOverrides,
        });
      } else if (v1 && role.revision === 1) {
        // Repair identifiable v1 conversion artifacts only. Never overwrite a
        // later role edit with the model copied into a thread's FK row.
        const repair = {};
        if (role.description.length === 180 && row.description.length > 180 && row.description.startsWith(role.description)) {
          repair.description = row.description;
        }
        if (role.name.length === 48 && row.name.length > 48 && row.name.startsWith(role.name) &&
            !names.has(row.name.toLocaleLowerCase())) {
          repair.name = row.name;
          names.add(row.name.toLocaleLowerCase());
        }
        if (Object.keys(runtimeOverrides).length) repair.runtimeOverrides = { ...runtimeOverrides, ...role.runtimeOverrides };
        if (!role.model && builtin && !row.engine_model && /^[^\s/]+\/.+$/u.test(model)) repair.model = model;
        if (Object.keys(repair).length) saveSubagentProfile({ ...role, ...repair });
      }
      if (Object.keys(extra).length) legacy[row.id] = extra;
    }
    if (Object.keys(legacy).length) studio.setSetting('studio.team.unmappedRoleOptions.v2', legacy);
    // Retain the referenced primary keys and execution columns in place.
    // The v53 role columns are now unused, including the NOT NULL name.
    studio.db.exec(`UPDATE weave_team_bots SET name='', avatar_id='', description='', instructions='', model='',
      skills_json=NULL, mcp_servers_json=NULL, harness_id='', tool_profile_id='', permission_profile_id='',
      runtime_overrides_json='{}', engine_model=CASE WHEN engine_id='pi-studio' THEN '' ELSE engine_model END
      WHERE name <> ''`);
    studio.setSetting(MIGRATION_KEY, true);
  };
  if (studio.db.isTransaction) migrate();
  else studio.transaction(migrate);
}

module.exports = { migrateUnifiedAgents };
