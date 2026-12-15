'use strict';

const { rolePortraits } = require('../role-portraits.cjs');

// v56. Allocate by record order, independent of any previous artwork.
// The caller owns the transaction. Do not touch execution-only FK rows.
function replaceRolePortraits(db) {
  const key = 'studio.subagentProfiles.v1';
  // Leave malformed settings intact for recovery without blocking startup.
  const setting = db.prepare('SELECT value FROM weave_settings WHERE key=? AND json_valid(value)').get(key);
  const stored = setting ? JSON.parse(setting.value) : [];
  const roles = Array.isArray(stored) && stored.every(row => row && typeof row === 'object' && !Array.isArray(row))
    ? stored : [];
  const bots = db.prepare("SELECT id, avatar_id AS avatarId FROM weave_team_bots WHERE name <> '' OR avatar_id <> '' ORDER BY rowid").all();
  const templates = db.prepare('SELECT id, avatar_id AS avatarId FROM weave_team_bot_templates ORDER BY rowid').all();
  const counts = new Map(Object.keys(rolePortraits).map(id => [id, 0]));
  for (const { avatarId } of [...roles, ...bots, ...templates]) {
    if (counts.has(avatarId)) counts.set(avatarId, counts.get(avatarId) + 1);
  }
  function allocate() {
    const min = Math.min(...counts.values());
    for (const [id, count] of counts) {
      if (count === min) {
        counts.set(id, count + 1);
        return id;
      }
    }
  }
  let changed = false;
  for (const role of roles) {
    if (counts.has(role.avatarId)) continue;
    role.avatarId = allocate();
    changed = true;
  }
  if (changed) db.prepare('UPDATE weave_settings SET value=?, updated_at=? WHERE key=?').run(JSON.stringify(roles), Date.now(), key);
  for (const [table, rows] of [['weave_team_bots', bots], ['weave_team_bot_templates', templates]]) {
    const update = db.prepare(`UPDATE ${table} SET avatar_id=? WHERE id=?`);
    for (const row of rows) {
      if (!counts.has(row.avatarId)) update.run(allocate(), row.id);
    }
  }
}

module.exports = { replaceRolePortraits };
