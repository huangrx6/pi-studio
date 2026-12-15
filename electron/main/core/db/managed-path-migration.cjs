const path = require('node:path');
const { STUDIO_DATA_DIRECTORY, STUDIO_DEV_DATA_DIRECTORY, DATABASE_NAME } = require('../studio-paths.cjs');

// Only rewrite managed path columns. Conversation text, encrypted values, remote
// paths and user-provided snippets may legitimately refer to the old name.
const pathColumns = {
  weave_skill_sources: ['location'],
  weave_skill_installations: ['path'],
  weave_plugins: ['source_path', 'install_path'],
  weave_extensions: ['source'],
  weave_extension_trust: ['manifest_path', 'workspace'],
  weave_project_resource_trust: ['workspace', 'resource_path'],
  weave_speech_local_models: ['install_dir'],
  weave_speech_vocabulary: ['workspace_path'],
  weave_video_storyboards: ['workspace'],
  weave_video_storyboard_sources: ['source_path'],
  weave_managed_worktrees: ['path', 'storage_root', 'repository_root'],
  weave_review_annotations: ['attachment_path', 'file_path'],
  weave_plans: ['workdir', 'output_dir', 'project_cwd', 'workspace'],
  weave_plan_runs: ['workdir', 'output_dir', 'project_cwd', 'workspace', 'run_dir'],
  weave_conversations: ['workspace'],
  weave_team_threads: ['workspace'],
  weave_usage_daily: ['workspace'],
  weave_usage_project_names: ['workspace'],
  weave_request_events: ['workspace'],
  weave_workspaces: ['cwd'],
};

function migrateManagedPaths(db, filename) {
  const root = path.dirname(filename);
  const folder = path.basename(root);
  if (path.basename(filename) !== DATABASE_NAME || ![STUDIO_DATA_DIRECTORY, STUDIO_DEV_DATA_DIRECTORY].includes(folder)) return;
  const old = path.join(path.dirname(root), folder === STUDIO_DEV_DATA_DIRECTORY ? '.pi-studio-dev' : '.pi-studio');
  db.exec('PRAGMA defer_foreign_keys = ON');
  for (const [table, columns] of Object.entries(pathColumns)) {
    const present = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
    for (const column of columns) {
      if (!present.has(column)) continue;
      db.prepare(`UPDATE ${table} SET ${column} = ?1 || substr(${column}, length(?2) + 1)
        WHERE ${column} = ?2 OR instr(${column}, ?3) = 1`).run({ 1: root, 2: old, 3: old + path.sep });
    }
  }
}
module.exports = { migrateManagedPaths };
