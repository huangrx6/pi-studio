/**
 * Pi Studio SQLite 数据库 Schema 迁移与升级前快照备份（从 studio-db.cjs 拆分）。
 */

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { migrationBackupPath } = require('../database-backups.cjs');
const {
  decryptValue,
  decryptValueAsync,
  encryptValue,
  encryptValueAsync,
  isEncryptedEnvelope,
} = require('../secure-value.cjs');
const { migrateUsageProjects } = require('./usage-projects.cjs');
const { migrateWorktreeLayouts } = require('./worktree-layout-migration.cjs');
const { migrateInstalledPluginPanels } = require('./installed-plugin-panels.cjs');
const {
  USAGE_REQUEST_LEDGER_LIMIT,
  encode,
  encodeSecretMap,
  encodeSecretMapAsync,
  json,
} = require('./db-helpers.cjs');

const { replaceRolePortraits } = require('./replace-role-portraits.cjs');

const { migrateManagedPaths } = require('./managed-path-migration.cjs');
const { migrateTableNames, installSchemaComments } = require('./schema-comments.cjs');

const SCHEMA_VERSION = 61;

class MigrationsRepo {
  backupBeforeMigration(current) {
    const backup = migrationBackupPath(this.filename, current, SCHEMA_VERSION);
    function verify(file) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) return false;
      let copy;
      try {
        copy = new DatabaseSync(file, { readOnly: true });
        return copy.prepare('PRAGMA quick_check').get().quick_check === 'ok'
          && Number(copy.prepare('PRAGMA user_version').get().user_version) === current;
      } catch { return false; }
      finally { try { copy?.close(); } catch { /* preserve the validation result */ } }
    }
    if (verify(backup)) return backup;
    // Publish only a complete snapshot. Retain pre-existing files, even when verification fails.
    const partial = backup + '.' + randomUUID() + '.partial';
    try {
      fs.closeSync(fs.openSync(partial, 'wx', 0o600));
      this.db.prepare('VACUUM INTO ?').run(partial);
      if (!verify(partial)) throw new Error('数据库升级快照未通过校验');
      for (let i = 0; ; i++) {
        const target = i ? backup.replace(/\.sqlite$/, '-copy-' + i + '.sqlite') : backup;
        try {
          try { fs.linkSync(partial, target); }
          catch (error) {
            if (!['EPERM', 'ENOTSUP', 'EXDEV', 'EOPNOTSUPP'].includes(error.code)) throw error;
            fs.copyFileSync(partial, target, fs.constants.COPYFILE_EXCL);
          }
          return target;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if (verify(target)) return target;
        }
      }
    } finally { fs.rmSync(partial, { force: true }); }
  }

  migrate(currentVersion) {
    const current = Number.isSafeInteger(currentVersion)
      ? currentVersion
      : Number(this.db.prepare('PRAGMA user_version').get().user_version) || 0;
    if (current >= SCHEMA_VERSION) return;
    const needsTableRebuild = current > 0 && current < 51;
    if (needsTableRebuild) this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.transaction(() => {
        if (current < 59) migrateTableNames(this.db);
        this.db.exec(`
        CREATE TABLE IF NOT EXISTS weave_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_workspaces (
          cwd TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          hidden INTEGER NOT NULL DEFAULT 0,
          position INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_team_bots (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          avatar_id TEXT NOT NULL DEFAULT '',
          role_kind TEXT NOT NULL DEFAULT 'worker'
            CHECK(role_kind IN ('lead', 'worker', 'reviewer', 'researcher')),
          description TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          mcp_servers_json TEXT,
          skills_json TEXT,
          harness_id TEXT NOT NULL DEFAULT '',
          tool_profile_id TEXT NOT NULL DEFAULT '',
          permission_profile_id TEXT NOT NULL DEFAULT '',
          runtime_overrides_json TEXT NOT NULL DEFAULT '{}',
          default_isolation TEXT NOT NULL DEFAULT 'worktree'
            CHECK(default_isolation IN ('worktree', 'workspace')),
          auto_accept_tasks INTEGER NOT NULL DEFAULT 1,
          engine_id TEXT NOT NULL DEFAULT 'pi-studio',
          engine_model TEXT NOT NULL DEFAULT '',
          engine_reasoning TEXT NOT NULL DEFAULT 'default',
          engine_permission_mode TEXT NOT NULL DEFAULT 'cli_default',
          engine_launch_mode TEXT NOT NULL DEFAULT 'chat'
            CHECK(engine_launch_mode IN ('chat', 'terminal')),
          execution_host_id TEXT NOT NULL DEFAULT 'local',
          capability_mode TEXT NOT NULL DEFAULT 'cli_native'
            CHECK(capability_mode IN ('cli_native', 'overlay_studio')),
          enable_team_mcp INTEGER NOT NULL DEFAULT 1,
          custom_engine_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS weave_team_bot_templates (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'engineering'
            CHECK(category IN ('lead', 'engineering', 'quality', 'research', 'custom')),
          avatar_id TEXT NOT NULL DEFAULT '',
          role_kind TEXT NOT NULL DEFAULT 'worker'
            CHECK(role_kind IN ('lead', 'worker', 'reviewer', 'researcher')),
          engine_id TEXT NOT NULL DEFAULT '',
          engine_model TEXT NOT NULL DEFAULT '',
          engine_reasoning TEXT NOT NULL DEFAULT 'default',
          engine_permission_mode TEXT NOT NULL DEFAULT 'cli_default',
          engine_launch_mode TEXT NOT NULL DEFAULT 'chat'
            CHECK(engine_launch_mode IN ('chat', 'terminal')),
          execution_host_id TEXT NOT NULL DEFAULT 'local',
          capability_mode TEXT NOT NULL DEFAULT 'cli_native'
            CHECK(capability_mode IN ('cli_native', 'overlay_studio')),
          enable_team_mcp INTEGER NOT NULL DEFAULT 1,
          default_isolation TEXT NOT NULL DEFAULT 'worktree'
            CHECK(default_isolation IN ('worktree', 'workspace')),
          tags_json TEXT NOT NULL DEFAULT '[]',
          description TEXT NOT NULL DEFAULT '',
          instructions TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS weave_team_threads (
          id TEXT PRIMARY KEY,
          seq_no INTEGER NOT NULL,
          workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'standalone'
            CHECK(kind IN ('standalone', 'orchestrator', 'worker', 'race_group')),
          parent_thread_id TEXT REFERENCES weave_team_threads(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          acceptance_criteria TEXT NOT NULL DEFAULT '',
          display_state TEXT NOT NULL DEFAULT 'pending'
            CHECK(display_state IN ('pending', 'running', 'needs_you', 'ready', 'settled')),
          internal_substate TEXT NOT NULL DEFAULT 'draft',
          bot_preset_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
          engine_id TEXT NOT NULL DEFAULT 'pi-studio',
          model TEXT NOT NULL DEFAULT '',
          reasoning TEXT NOT NULL DEFAULT 'default',
          permission_mode TEXT NOT NULL DEFAULT 'cli_default',
          isolation TEXT NOT NULL DEFAULT 'worktree'
            CHECK(isolation IN ('worktree', 'workspace')),
          worktree_id TEXT NOT NULL DEFAULT '',
          branch_name TEXT NOT NULL DEFAULT '',
          base_branch TEXT NOT NULL DEFAULT '',
          execution_host_id TEXT NOT NULL DEFAULT 'local',
          engine_session_id TEXT NOT NULL DEFAULT '',
          durable_conversation_id TEXT NOT NULL DEFAULT '',
          input_keys_json TEXT NOT NULL DEFAULT '[]',
          result_envelope_json TEXT NOT NULL DEFAULT 'null',
          verify_status TEXT NOT NULL DEFAULT 'none'
            CHECK(verify_status IN ('none', 'running', 'passed', 'failed')),
          verify_summary_json TEXT NOT NULL DEFAULT '{}',
          review_verdict TEXT NOT NULL DEFAULT ''
            CHECK(review_verdict IN ('', 'approved', 'commented', 'changes_requested')),
          added_lines INTEGER NOT NULL DEFAULT 0,
          removed_lines INTEGER NOT NULL DEFAULT 0,
          changed_files INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          total_cost_usd REAL NOT NULL DEFAULT 0,
          auto_relay_count INTEGER NOT NULL DEFAULT 0,
          auto_advance INTEGER NOT NULL DEFAULT 1,
          winner_thread_id TEXT NOT NULL DEFAULT '',
          last_error TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          settled_at INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS team_threads_workspace_seq_idx
          ON weave_team_threads(workspace, seq_no);
        CREATE INDEX IF NOT EXISTS team_threads_workspace_state_idx
          ON weave_team_threads(workspace, display_state, updated_at DESC);
        CREATE INDEX IF NOT EXISTS team_threads_parent_idx
          ON weave_team_threads(parent_thread_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS weave_team_thread_blackboard (
          root_thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
          entry_key TEXT NOT NULL,
          producer_thread_id TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          data_json TEXT NOT NULL DEFAULT '{}',
          artifacts_json TEXT NOT NULL DEFAULT '[]',
          code_ref_json TEXT NOT NULL DEFAULT '{}',
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (root_thread_id, entry_key)
        );
        CREATE INDEX IF NOT EXISTS team_thread_blackboard_root_idx
          ON weave_team_thread_blackboard(root_thread_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS weave_team_thread_dependencies (
          thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
          depends_on_thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
          PRIMARY KEY (thread_id, depends_on_thread_id),
          CHECK (thread_id <> depends_on_thread_id)
        );
        CREATE INDEX IF NOT EXISTS team_thread_deps_depends_idx
          ON weave_team_thread_dependencies(depends_on_thread_id);

        CREATE TABLE IF NOT EXISTS weave_team_thread_events (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
          turn_no INTEGER NOT NULL DEFAULT 0,
          kind TEXT NOT NULL CHECK(kind IN (
            'user_message', 'agent_turn', 'plan_proposal',
            'permission_request', 'escalation', 'child_receipt', 'system_notice'
          )),
          content TEXT NOT NULL DEFAULT '',
          payload_json TEXT NOT NULL DEFAULT '{}',
          resolved INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS team_thread_events_thread_idx
          ON weave_team_thread_events(thread_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS weave_review_annotations (
          id TEXT PRIMARY KEY,
          scope_kind TEXT NOT NULL CHECK(scope_kind IN ('team_thread', 'conversation')),
          scope_id TEXT NOT NULL,
          target_kind TEXT NOT NULL DEFAULT 'diff_line'
            CHECK(target_kind IN ('diff_line', 'file_line', 'browser_element', 'screenshot_region')),
          file_path TEXT NOT NULL DEFAULT '',
          side TEXT NOT NULL DEFAULT 'right' CHECK(side IN ('left', 'right')),
          start_line INTEGER,
          end_line INTEGER,
          code_snippet TEXT NOT NULL DEFAULT '',
          dom_selector TEXT NOT NULL DEFAULT '',
          attachment_path TEXT NOT NULL DEFAULT '',
          author_type TEXT NOT NULL DEFAULT 'human' CHECK(author_type IN ('human', 'reviewer_bot')),
          author_id TEXT NOT NULL DEFAULT '',
          severity TEXT NOT NULL DEFAULT 'must_fix'
            CHECK(severity IN ('must_fix', 'suggestion', 'question')),
          body TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK(status IN ('draft', 'submitted', 'resolved', 'outdated')),
          round_no INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS review_annotations_scope_idx
          ON weave_review_annotations(scope_kind, scope_id, status, created_at);

        CREATE TABLE IF NOT EXISTS weave_plans (
          id TEXT PRIMARY KEY,
          project_cwd TEXT REFERENCES weave_workspaces(cwd) ON DELETE SET NULL,
          workspace TEXT NOT NULL DEFAULT '',
          workdir TEXT NOT NULL DEFAULT '',
          output_dir TEXT NOT NULL DEFAULT '',
          read_roots TEXT NOT NULL DEFAULT '[]',
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          schedule TEXT NOT NULL,
          misfire_policy TEXT NOT NULL DEFAULT 'coalesce' CHECK(misfire_policy IN ('coalesce', 'skip')),
          permission_policy TEXT NOT NULL DEFAULT '{}',
          model_ref TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'completed', 'needs_confirmation')),
          next_at INTEGER,
          consecutive_failures INTEGER NOT NULL DEFAULT 0,
          pause_reason TEXT NOT NULL DEFAULT '',
          risk_ack_fingerprint TEXT NOT NULL DEFAULT '',
          risk_ack_at INTEGER,
          risk_policy_version INTEGER NOT NULL DEFAULT 0,
          retention_count INTEGER NOT NULL DEFAULT 30,
          retention_days INTEGER NOT NULL DEFAULT 90,
          retention_max_mb INTEGER NOT NULL DEFAULT 512
        );
        CREATE INDEX IF NOT EXISTS plans_due_idx ON weave_plans(next_at) WHERE status = 'active';
        CREATE TABLE IF NOT EXISTS weave_plan_runs (
          id TEXT PRIMARY KEY,
          plan_id TEXT REFERENCES weave_plans(id) ON DELETE SET NULL,
          project_cwd TEXT,
          workspace TEXT NOT NULL DEFAULT '',
          workdir TEXT NOT NULL DEFAULT '',
          output_dir TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          trigger TEXT NOT NULL CHECK(trigger IN ('scheduled', 'manual')),
          due_at INTEGER NOT NULL, queued_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER,
          status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_review')),
          stop_reason TEXT NOT NULL DEFAULT '',
          detail TEXT NOT NULL DEFAULT '',
          report_summary TEXT NOT NULL DEFAULT '',
          config_snapshot TEXT NOT NULL DEFAULT '',
          artifacts TEXT NOT NULL DEFAULT '[]',
          model_ref TEXT NOT NULL DEFAULT '',
          run_dir TEXT NOT NULL DEFAULT '',
          legacy INTEGER NOT NULL DEFAULT 0,
          needs_review_lock INTEGER NOT NULL DEFAULT 0,
          policy_blocked_count INTEGER NOT NULL DEFAULT 0,
          session_id TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS plan_runs_active_idx ON weave_plan_runs(plan_id) WHERE status IN ('queued','running');
        CREATE INDEX IF NOT EXISTS plan_runs_queue_idx ON weave_plan_runs(status, queued_at);
        CREATE INDEX IF NOT EXISTS plan_runs_history_idx ON weave_plan_runs(queued_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS plan_runs_plan_history_idx ON weave_plan_runs(plan_id, queued_at DESC, id DESC);
        CREATE TABLE IF NOT EXISTS weave_plan_run_actions (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES weave_plan_runs(id) ON DELETE CASCADE,
          conversation_id TEXT NOT NULL DEFAULT '',
          tool_call_id TEXT NOT NULL DEFAULT '',
          tool_name TEXT NOT NULL,
          category TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT '',
          summary TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK(status IN ('pending', 'succeeded', 'failed', 'blocked', 'unknown')),
          settlement_interrupted INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          finished_at INTEGER,
          detail TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS plan_run_actions_run_idx ON weave_plan_run_actions(run_id, created_at);
        CREATE INDEX IF NOT EXISTS plan_run_actions_call_idx ON weave_plan_run_actions(run_id, tool_call_id);
        CREATE INDEX IF NOT EXISTS plan_run_actions_created_idx ON weave_plan_run_actions(created_at);

        CREATE TABLE IF NOT EXISTS weave_conversations (
          id TEXT PRIMARY KEY,
          public_id TEXT NOT NULL UNIQUE,
          workspace TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('conversation', 'durable')),
          title TEXT NOT NULL,
          title_source TEXT NOT NULL DEFAULT 'auto',
          goal TEXT NOT NULL DEFAULT '',
          pinned INTEGER NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_duration_ms INTEGER,
          last_request_id TEXT NOT NULL DEFAULT '',
          last_error TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS conversations_workspace_idx
          ON weave_conversations(workspace, archived, pinned, updated_at DESC);

        CREATE TABLE IF NOT EXISTS weave_temporary_chats (
          id TEXT PRIMARY KEY,
          durable_id INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          title_source TEXT NOT NULL DEFAULT 'auto',
          archived INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          model_ref TEXT NOT NULL,
          thinking_level TEXT NOT NULL,
          has_images INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS temporary_chats_updated_idx
          ON weave_temporary_chats(updated_at DESC, id);

        CREATE TABLE IF NOT EXISTS weave_model_providers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          base_url TEXT NOT NULL,
          api TEXT NOT NULL,
          icon TEXT NOT NULL DEFAULT '',
          models_url TEXT NOT NULL DEFAULT '',
          builtin INTEGER NOT NULL DEFAULT 0,
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_model_catalog (
          provider_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          name TEXT NOT NULL,
          api TEXT NOT NULL,
          context_window INTEGER,
          max_tokens INTEGER,
          supports_images INTEGER NOT NULL DEFAULT 0,
          reasoning INTEGER NOT NULL DEFAULT 0,
          thinking_levels TEXT,
          metadata_source TEXT NOT NULL DEFAULT 'legacy',
          enabled INTEGER NOT NULL DEFAULT 1,
          source TEXT NOT NULL CHECK (source IN ('builtin', 'custom', 'override')),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (provider_id, model_id),
          FOREIGN KEY (provider_id) REFERENCES weave_model_providers(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS model_catalog_enabled_idx
          ON weave_model_catalog(enabled, provider_id);

        CREATE TABLE IF NOT EXISTS weave_credentials (
          provider_id TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_secret_values (
          name TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_mcp_oauth_states (
          server_url TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_asset_pending (
          entry_id INTEGER PRIMARY KEY, historical INTEGER NOT NULL, retry_after INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS weave_conversation_file_cleanup (
          conversation_id INTEGER PRIMARY KEY,
          public_id TEXT NOT NULL,
          attachment_owner TEXT
        );
        CREATE INDEX IF NOT EXISTS studio_asset_pending_order ON weave_asset_pending(historical, entry_id);

        CREATE TABLE IF NOT EXISTS weave_managed_worktrees (
          id TEXT PRIMARY KEY,
          parent_conversation_id TEXT NOT NULL,
          child_conversation_id TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          workspace TEXT NOT NULL,
          repository_root TEXT NOT NULL,
          storage_root TEXT NOT NULL DEFAULT '',
          path TEXT NOT NULL UNIQUE,
          base_commit TEXT NOT NULL,
          branch_name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK (
            status IN ('active', 'finished', 'applied', 'discarded', 'removed', 'failed')
          ),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          finished_at INTEGER,
          error TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS managed_worktrees_status_idx
          ON weave_managed_worktrees(status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS managed_worktrees_parent_idx
          ON weave_managed_worktrees(parent_conversation_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS weave_skill_sources (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('directory', 'registry')),
          location TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          last_synced_at INTEGER,
          item_count INTEGER NOT NULL DEFAULT 0,
          last_error TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_skill_installations (
          path TEXT PRIMARY KEY,
          source_id TEXT NOT NULL,
          listing_id TEXT NOT NULL,
          name TEXT NOT NULL,
          version TEXT NOT NULL DEFAULT '0.0.0',
          sha256 TEXT NOT NULL,
          owner_plugin_id TEXT NOT NULL DEFAULT '',
          origin TEXT NOT NULL DEFAULT 'user',
          managed INTEGER NOT NULL DEFAULT 0,
          user_override INTEGER NOT NULL DEFAULT 0,
          installed_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS skill_installations_source_idx
          ON weave_skill_installations(source_id, listing_id);

        CREATE TABLE IF NOT EXISTS weave_turn_diffs (
          conversation_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (conversation_id, at)
        );
        CREATE INDEX IF NOT EXISTS turn_diffs_conversation_idx
          ON weave_turn_diffs(conversation_id, at DESC);

        CREATE TABLE IF NOT EXISTS weave_extensions (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          version TEXT NOT NULL,
          scope TEXT NOT NULL CHECK (scope IN ('builtin', 'user', 'project')),
          source TEXT NOT NULL,
          manifest TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          trusted INTEGER NOT NULL DEFAULT 0,
          content_hash TEXT NOT NULL DEFAULT '',
          owner_plugin_id TEXT NOT NULL DEFAULT '',
          origin TEXT NOT NULL DEFAULT 'user',
          managed INTEGER NOT NULL DEFAULT 0,
          user_override INTEGER NOT NULL DEFAULT 0,
          installed_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS studio_extensions_enabled_idx
          ON weave_extensions(enabled, scope, name);

        CREATE TABLE IF NOT EXISTS weave_mcp_servers (
          name TEXT PRIMARY KEY,
          transport TEXT NOT NULL CHECK (transport IN ('stdio', 'http')),
          command TEXT NOT NULL DEFAULT '',
          args TEXT NOT NULL DEFAULT '[]',
          cwd TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          env TEXT NOT NULL DEFAULT '{}',
          headers TEXT NOT NULL DEFAULT '{}',
          exposure TEXT NOT NULL DEFAULT 'deferred',
          tool_exposure TEXT NOT NULL DEFAULT '{}',
          method_access TEXT NOT NULL DEFAULT '{}',
          timeout_seconds INTEGER NOT NULL DEFAULT 60,
          enabled INTEGER NOT NULL DEFAULT 1,
          owner_plugin_id TEXT NOT NULL DEFAULT '',
          origin TEXT NOT NULL DEFAULT 'user',
          managed INTEGER NOT NULL DEFAULT 0,
          user_override INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS weave_plugins (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          version TEXT NOT NULL,
          publisher TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          icon TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT '',
          homepage TEXT NOT NULL DEFAULT '',
          source_path TEXT NOT NULL DEFAULT '',
          install_path TEXT NOT NULL DEFAULT '',
          provides TEXT NOT NULL DEFAULT '{}',
          enabled INTEGER NOT NULL DEFAULT 1,
          content_hash TEXT NOT NULL DEFAULT '',
          installed_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS studio_plugins_enabled_idx
          ON weave_plugins(enabled, name);

        CREATE TABLE IF NOT EXISTS weave_project_resource_trust (
          workspace TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('skill', 'mcp')),
          resource_path TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          trusted INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (workspace, kind, resource_path)
        );

        CREATE TABLE IF NOT EXISTS weave_usage_request_ledger (
          request_id TEXT PRIMARY KEY,
          recorded_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS usage_request_ledger_time_idx
          ON weave_usage_request_ledger(recorded_at DESC);

        CREATE TABLE IF NOT EXISTS weave_conversation_metric_requests (
          request_id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('done', 'failed')),
          provider_id TEXT NOT NULL DEFAULT 'unknown',
          model_id TEXT NOT NULL DEFAULT 'unknown',
          tps REAL NOT NULL DEFAULT 0,
          ttft_ms REAL,
          duration_ms REAL NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cache_read_tokens INTEGER NOT NULL DEFAULT 0,
          cache_write_tokens INTEGER NOT NULL DEFAULT 0,
          cost REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS conversation_metric_requests_conversation_idx
          ON weave_conversation_metric_requests(conversation_id, finished_at DESC);

        CREATE TABLE IF NOT EXISTS weave_conversation_request_traces (
          conversation_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (conversation_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS conversation_request_traces_conversation_idx
          ON weave_conversation_request_traces(conversation_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS weave_request_events (
          request_id TEXT PRIMARY KEY,
          started_at INTEGER NOT NULL,
          finished_at INTEGER NOT NULL,
          day TEXT NOT NULL,
          conversation_id TEXT NOT NULL DEFAULT '',
          conversation_public_id TEXT NOT NULL DEFAULT '',
          conversation_title TEXT NOT NULL DEFAULT '',
          workspace TEXT NOT NULL DEFAULT '',
          source_kind TEXT NOT NULL DEFAULT 'conversation'
            CHECK (source_kind IN (
              'conversation', 'temporary', 'subagent', 'plan', 'compaction', 'title', 'other'
            )),
          provider_id TEXT NOT NULL DEFAULT 'unknown',
          model_id TEXT NOT NULL DEFAULT 'unknown',
          api TEXT NOT NULL DEFAULT '',
          reasoning TEXT NOT NULL DEFAULT '',
          service_tier TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK (status IN ('done', 'failed')),
          stop_reason TEXT NOT NULL DEFAULT '',
          error_message TEXT NOT NULL DEFAULT '',
          provider_response_id TEXT NOT NULL DEFAULT '',
          tps REAL NOT NULL DEFAULT 0,
          ttft_ms REAL,
          duration_ms REAL NOT NULL DEFAULT 0,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cache_read_tokens INTEGER NOT NULL DEFAULT 0,
          cache_write_tokens INTEGER NOT NULL DEFAULT 0,
          cache_write_1h_tokens INTEGER NOT NULL DEFAULT 0,
          usage_incomplete INTEGER NOT NULL DEFAULT 0,
          cost_usd REAL NOT NULL DEFAULT 0,
          cost_native REAL NOT NULL DEFAULT 0,
          cost_currency TEXT NOT NULL DEFAULT 'USD'
            CHECK (cost_currency IN ('USD', 'CNY')),
          fx_rate_to_usd REAL NOT NULL DEFAULT 1.0,
          pricing_status TEXT NOT NULL DEFAULT 'unpriced'
            CHECK (pricing_status IN (
              'provider_reported', 'user_override', 'catalog_exact',
              'catalog_inferred', 'plan', 'free', 'unpriced'
            )),
          cost_breakdown_json TEXT NOT NULL DEFAULT '',
          durable_task_id TEXT NOT NULL DEFAULT '',
          attempt INTEGER NOT NULL DEFAULT 1,
          trace_conversation_key TEXT NOT NULL DEFAULT '',
          trace_request_id TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS request_events_finished_idx
          ON weave_request_events(finished_at DESC, request_id DESC);
        CREATE INDEX IF NOT EXISTS request_events_conversation_idx
          ON weave_request_events(conversation_public_id, finished_at DESC);
        CREATE INDEX IF NOT EXISTS request_events_model_idx
          ON weave_request_events(provider_id, model_id, finished_at DESC);
        CREATE INDEX IF NOT EXISTS request_events_day_idx
          ON weave_request_events(day, finished_at DESC);
        CREATE INDEX IF NOT EXISTS request_events_task_idx
          ON weave_request_events(conversation_public_id, durable_task_id)
          WHERE durable_task_id <> '';
      `);

      const conversationColumns = new Set(
        this.db.prepare('PRAGMA table_info(weave_conversations)').all().map((row) => row.name),
      );
      if (!conversationColumns.has('public_id')) {
        this.db.exec('ALTER TABLE weave_conversations ADD COLUMN public_id TEXT');
      }
      if (!conversationColumns.has('last_duration_ms')) {
        this.db.exec('ALTER TABLE weave_conversations ADD COLUMN last_duration_ms INTEGER');
        this.db.exec(`
          UPDATE weave_conversations
          SET last_duration_ms = (
            SELECT CAST(ROUND(metric.duration_ms) AS INTEGER)
            FROM weave_conversation_metric_requests AS metric
            WHERE metric.conversation_id = weave_conversations.id
              OR metric.conversation_id = weave_conversations.public_id
            ORDER BY metric.finished_at DESC, metric.request_id DESC
            LIMIT 1
          )
          WHERE last_duration_ms IS NULL
        `);
      }
      const conversationIds = this.db.prepare(
        'SELECT id, public_id FROM weave_conversations ORDER BY id',
      ).all();
      const setPublicId = this.db.prepare(
        'UPDATE weave_conversations SET public_id = ? WHERE id = ?',
      );
      for (const row of conversationIds) {
        if (typeof row.public_id !== 'string' || !row.public_id.trim()) {
          row.public_id = randomUUID();
          setPublicId.run(row.public_id, row.id);
        }
      }
      this.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS conversations_public_id_idx
          ON weave_conversations(public_id);
      `);

      // Older development builds keyed turn diffs and session permissions by
      // Durable's internal numeric conversation ID. Preserve them while moving
      // every renderer-facing key to the stable public UUID.
      const moveTurnDiff = this.db.prepare(`
        INSERT OR IGNORE INTO weave_turn_diffs(conversation_id, at, payload)
        SELECT ?, at, payload FROM weave_turn_diffs WHERE conversation_id = ?
      `);
      const deleteOldTurnDiffs = this.db.prepare(
        'DELETE FROM weave_turn_diffs WHERE conversation_id = ?',
      );
      for (const row of conversationIds) {
        if (!row.public_id || row.public_id === row.id) continue;
        moveTurnDiff.run(row.public_id, row.id);
        deleteOldTurnDiffs.run(row.id);
      }
      if (this.hasDurableConversations()) {
        this.db.exec(`
          DELETE FROM weave_turn_diffs AS diff
          WHERE NOT EXISTS (
            SELECT 1 FROM weave_conversations
            WHERE id = diff.conversation_id OR public_id = diff.conversation_id
          ) AND NOT EXISTS (
            SELECT 1 FROM weave_durable_conversations
            WHERE id = CAST(diff.conversation_id AS INTEGER) AND CAST(id AS TEXT) = diff.conversation_id
          )
        `);
      }
      const policyRow = this.db.prepare(
        "SELECT value FROM weave_settings WHERE key = 'studio.permissions.policy'",
      ).get();
      if (policyRow) {
        const policy = json(policyRow.value, undefined);
        if (policy?.sessions && typeof policy.sessions === 'object') {
          const migrated = {};
          for (const row of conversationIds) {
            if (Object.hasOwn(policy.sessions, row.id)) {
              migrated[row.public_id] = policy.sessions[row.id];
            }
          }
          for (const [key, value] of Object.entries(policy.sessions)) {
            const conversation = conversationIds.find((row) => row.id === key);
            if (!conversation) migrated[key] = value;
          }
          policy.sessions = migrated;
          this.db.prepare(
            'UPDATE weave_settings SET value = ?, updated_at = ? WHERE key = ?',
          ).run(encode(policy), Date.now(), 'studio.permissions.policy');
        }
      }

      // v2 databases already have mcp_servers. Add new columns without
      // rebuilding the table, and migrate plaintext env maps exactly once.
      const columns = new Set(
        this.db.prepare('PRAGMA table_info(weave_mcp_servers)').all().map((row) => row.name),
      );
      const addColumn = (name, definition) => {
        if (!columns.has(name)) this.db.exec(`ALTER TABLE weave_mcp_servers ADD COLUMN ${name} ${definition}`);
      };
      addColumn('headers', "TEXT NOT NULL DEFAULT '{}'");
      addColumn('exposure', "TEXT NOT NULL DEFAULT 'deferred'");
      addColumn('tool_exposure', "TEXT NOT NULL DEFAULT '{}'");
      addColumn('method_access', "TEXT NOT NULL DEFAULT '{}'");
      addColumn('timeout_seconds', 'INTEGER NOT NULL DEFAULT 60');
      addColumn('cwd', "TEXT NOT NULL DEFAULT ''");
      addColumn('owner_plugin_id', "TEXT NOT NULL DEFAULT ''");
      addColumn('origin', "TEXT NOT NULL DEFAULT 'user'");
      addColumn('managed', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('user_override', 'INTEGER NOT NULL DEFAULT 0');

      const extensionColumns = new Set(
        this.db.prepare('PRAGMA table_info(weave_extensions)').all().map((row) => row.name),
      );
      if (!extensionColumns.has('content_hash')) {
        this.db.exec("ALTER TABLE weave_extensions ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''");
        // Trust created by older schemas was not bound to extension code. Project
        // extensions must be reviewed again before the host can load them.
        this.db.exec("UPDATE weave_extensions SET trusted = 0 WHERE scope = 'project'");
      }
      const addExtensionColumn = (name, definition) => {
        if (!extensionColumns.has(name)) {
          this.db.exec(`ALTER TABLE weave_extensions ADD COLUMN ${name} ${definition}`);
          extensionColumns.add(name);
        }
      };
      addExtensionColumn('owner_plugin_id', "TEXT NOT NULL DEFAULT ''");
      addExtensionColumn('origin', "TEXT NOT NULL DEFAULT 'user'");
      addExtensionColumn('managed', 'INTEGER NOT NULL DEFAULT 0');
      addExtensionColumn('user_override', 'INTEGER NOT NULL DEFAULT 0');
      this.db.exec(`CREATE TABLE IF NOT EXISTS weave_extension_trust (
        extension_id TEXT NOT NULL, workspace TEXT NOT NULL, manifest_path TEXT NOT NULL, content_hash TEXT NOT NULL,
        grant_source TEXT NOT NULL, granted_at INTEGER NOT NULL,
        PRIMARY KEY (extension_id, workspace)
      )`);
      if (current < 36) {
        this.db.exec(`UPDATE weave_extensions SET trusted = 0
          WHERE scope != 'builtin' AND json_valid(manifest) AND json_extract(manifest, '$.runtime.durableEntry') != ''
          AND NOT EXISTS (SELECT 1 FROM weave_extension_trust WHERE extension_id = weave_extensions.id)`);
      }
      // Builtin-scoped rows are product-owned, not marketplace plugins.
      this.db.exec("UPDATE weave_extensions SET origin = 'builtin' WHERE scope = 'builtin' AND (origin = '' OR origin = 'user')");

      const skillInstallColumns = new Set(
        this.db.prepare('PRAGMA table_info(weave_skill_installations)').all().map((row) => row.name),
      );
      const addSkillInstallColumn = (name, definition) => {
        if (!skillInstallColumns.has(name)) {
          this.db.exec(`ALTER TABLE weave_skill_installations ADD COLUMN ${name} ${definition}`);
          skillInstallColumns.add(name);
        }
      };
      addSkillInstallColumn('owner_plugin_id', "TEXT NOT NULL DEFAULT ''");
      addSkillInstallColumn('origin', "TEXT NOT NULL DEFAULT 'user'");
      addSkillInstallColumn('managed', 'INTEGER NOT NULL DEFAULT 0');
      addSkillInstallColumn('user_override', 'INTEGER NOT NULL DEFAULT 0');

      const modelColumns = new Set(
        this.db.prepare('PRAGMA table_info(weave_model_catalog)').all().map((row) => row.name),
      );
      if (!modelColumns.has('thinking_levels')) {
        this.db.exec('ALTER TABLE weave_model_catalog ADD COLUMN thinking_levels TEXT');
      }
      if (!modelColumns.has('metadata_source')) {
        this.db.exec("ALTER TABLE weave_model_catalog ADD COLUMN metadata_source TEXT NOT NULL DEFAULT 'legacy'");
      }
      if (!this.db.prepare('PRAGMA table_info(weave_workspaces)').all().some(row => row.name === 'worktree_info')) {
        this.db.exec('ALTER TABLE weave_workspaces ADD COLUMN worktree_info TEXT');
      }
      if (!this.db.prepare('PRAGMA table_info(weave_managed_worktrees)').all().some(row => row.name === 'storage_root')) {
        this.db.exec("ALTER TABLE weave_managed_worktrees ADD COLUMN storage_root TEXT NOT NULL DEFAULT ''");
      }
      if (current < 19 && !this.db.prepare('PRAGMA table_info(weave_model_providers)').all().some(row => row.name === 'quota_config')) {
        this.db.exec('ALTER TABLE weave_model_providers ADD COLUMN quota_config TEXT');
      }
      if (current < 23 && !this.db.prepare('PRAGMA table_info(weave_model_providers)').all().some(row => row.name === 'media_models')) {
        this.db.exec('ALTER TABLE weave_model_providers ADD COLUMN media_models TEXT');
      }

      const legacyUsageRequests = this.db.prepare(`
        SELECT 1 AS found FROM sqlite_master
        WHERE type = 'table' AND name = 'usage_requests'
      `).get();
      if (legacyUsageRequests) {
        this.db.exec(`
          INSERT OR IGNORE INTO weave_usage_request_ledger(request_id, recorded_at)
          SELECT request_id, created_at
          FROM usage_requests
          ORDER BY created_at DESC
          LIMIT ${USAGE_REQUEST_LEDGER_LIMIT};
          DROP TABLE usage_requests;
        `);
      }
      // v17: request history is capped at eight UI rows. Keep the minimal
      // accounting projection separately so totals and replay deduplication
      // survive that cap. Already-pruned historical requests cannot be rebuilt.
      if (current < 17) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_conversation_metric_ledger (
            request_id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            tokens INTEGER NOT NULL,
            cost REAL NOT NULL
          );
          CREATE INDEX IF NOT EXISTS conversation_metric_ledger_conversation_idx
            ON weave_conversation_metric_ledger(conversation_id);
          INSERT OR IGNORE INTO weave_conversation_metric_ledger
            SELECT request_id, conversation_id,
              input_tokens + output_tokens + cache_read_tokens + cache_write_tokens, cost
            FROM weave_conversation_metric_requests;
        `);
      }
      migrateUsageProjects(this.db);
      this.pruneUsageRequestLedger();

      if (current < 18) {
        // Rebuild the CHECK constraint while preserving source IDs and install ownership.
        this.db.exec(`
          CREATE TABLE skill_sources_v18 (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            type TEXT NOT NULL CHECK (type IN ('directory', 'registry', 'github')),
            location TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            last_synced_at INTEGER,
            item_count INTEGER NOT NULL DEFAULT 0,
            last_error TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          INSERT INTO skill_sources_v18 SELECT * FROM weave_skill_sources;
          DROP TABLE weave_skill_sources;
          ALTER TABLE skill_sources_v18 RENAME TO weave_skill_sources;
        `);
      }

      const secretRows = this.db.prepare('SELECT name, env, headers FROM weave_mcp_servers').all();
      const updateSecrets = this.db.prepare(
        'UPDATE weave_mcp_servers SET env = ?, headers = ? WHERE name = ?',
      );
      for (const row of secretRows) {
        try {
          const rawEnv = json(row.env, {});
          const rawHeaders = json(row.headers, {});
          const env = isEncryptedEnvelope(rawEnv) ? row.env : encodeSecretMap(decryptValue(rawEnv));
          const headers = isEncryptedEnvelope(rawHeaders) ? row.headers : encodeSecretMap(decryptValue(rawHeaders));
          if (env !== row.env || headers !== row.headers) updateSecrets.run(env, headers, row.name);
        } catch (error) {
          if (error?.code !== 'SECURE_STORAGE_UNAVAILABLE') throw error;
          // Electron's async safeStorage API is available after startup. The
          // legacy row is kept readable and re-encrypted by the async pass.
        }
      }

      const credentialRows = this.db.prepare(
        'SELECT provider_id, value FROM weave_credentials',
      ).all();
      const updateCredential = this.db.prepare(
        'UPDATE weave_credentials SET value = ?, updated_at = ? WHERE provider_id = ?',
      );
      for (const row of credentialRows) {
        try {
          const stored = json(row.value, undefined);
          if (isEncryptedEnvelope(stored)) continue;
          const plaintext = decryptValue(stored);
          if (plaintext === undefined) continue;
          updateCredential.run(encode(encryptValue(plaintext)), Date.now(), row.provider_id);
        } catch (error) {
          if (error?.code !== 'SECURE_STORAGE_UNAVAILABLE') throw error;
        }
      }
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS weave_session_layouts (
          owner TEXT NOT NULL, surface TEXT NOT NULL, layout TEXT NOT NULL,
          PRIMARY KEY (owner, surface)
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS conversation_layout_cleanup AFTER DELETE ON weave_conversations BEGIN
          DELETE FROM weave_session_layouts WHERE owner = 'conversation:' || OLD.public_id;
        END;
        CREATE TABLE IF NOT EXISTS weave_deleted_temporary_layouts (id TEXT PRIMARY KEY) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS temporary_layout_cleanup AFTER DELETE ON weave_temporary_chats BEGIN
          INSERT OR IGNORE INTO weave_deleted_temporary_layouts VALUES (OLD.id);
          DELETE FROM weave_session_layouts WHERE owner = 'temporary:' || OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS temporary_layout_create AFTER INSERT ON weave_temporary_chats BEGIN
          DELETE FROM weave_deleted_temporary_layouts WHERE id = NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS thread_layout_cleanup AFTER DELETE ON weave_team_threads BEGIN
          DELETE FROM weave_session_layouts WHERE owner = 'thread:' || OLD.id;
        END;
      `);
      if (current < 32) migrateWorktreeLayouts(this);
      if (current < 33) migrateInstalledPluginPanels(this.db);
      if (current < 34) {
        this.db.exec(`
          INSERT OR IGNORE INTO weave_session_layouts (owner, surface, layout)
          SELECT 'conversation:' || c.public_id, 'inspector', json_object(
            'mode', CASE WHEN json_extract(l.layout, '$.panelCollapsed') THEN 'hidden' ELSE 'expanded' END,
            'tab', json_extract(l.layout, '$.inspector'),
            'progressPage', json_extract(l.layout, '$.progressPage'),
            'childKey', json_extract(l.layout, '$.childKey'))
          FROM weave_session_layouts l JOIN weave_conversations c ON c.public_id = json_extract(l.layout, '$.lastConversationId')
          WHERE l.surface = 'center' AND l.owner GLOB 'worktree:*'
            AND json_extract(l.layout, '$.inspector') IN ('progress', 'trace', 'subagents');
          UPDATE weave_session_layouts SET layout = json_remove(layout, '$.inspector', '$.progressPage', '$.childKey')
          WHERE surface = 'center' AND owner GLOB 'worktree:*' AND json_type(layout, '$.inspector') IS NOT NULL;
        `);
      }
      if (current > 0 && current < 35) {
        // A missing field in an existing installation meant unlimited. Materialize
        // that choice once; a new database picks up the current product defaults.
        const old = this.getSetting('studio.subagents', { version: 2, projects: {} });
        if (old && typeof old === 'object' && !Array.isArray(old)) {
          const legacyBudget = { budgetTokens: 0, budgetCostUsd: 0, budgetAction: 'warn' };
          const projects = { ...old.projects };
          if (!(old.version >= 2)) {
            for (const key of Object.keys(projects)) projects[key] = { ...legacyBudget, ...projects[key] };
          }
          this.setSetting('studio.subagents', { ...old, user: { ...legacyBudget, ...old.user }, projects });
        }
      }
      if (current < 39) {
        const planCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_plans)').all().map((row) => row.name),
        );
        if (!planCols.has('project_cwd')) {
          const oldPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM weave_plans').get().count);
          const oldRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM weave_plan_runs').get().count);
          this.db.exec(`
            CREATE TABLE plans_v35 (
              id TEXT PRIMARY KEY,
              project_cwd TEXT REFERENCES weave_workspaces(cwd) ON DELETE SET NULL,
              workspace TEXT NOT NULL DEFAULT '',
              workdir TEXT NOT NULL DEFAULT '',
              output_dir TEXT NOT NULL DEFAULT '',
              read_roots TEXT NOT NULL DEFAULT '[]',
              name TEXT NOT NULL,
              prompt TEXT NOT NULL,
              schedule TEXT NOT NULL,
              misfire_policy TEXT NOT NULL DEFAULT 'coalesce' CHECK(misfire_policy IN ('coalesce', 'skip')),
              permission_policy TEXT NOT NULL DEFAULT '{}',
              model_ref TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'completed')),
              next_at INTEGER,
              consecutive_failures INTEGER NOT NULL DEFAULT 0,
              pause_reason TEXT NOT NULL DEFAULT '',
              retention_count INTEGER NOT NULL DEFAULT 30,
              retention_days INTEGER NOT NULL DEFAULT 90,
              retention_max_mb INTEGER NOT NULL DEFAULT 512
            );
            INSERT INTO plans_v35 (
              id, project_cwd, workspace, workdir, output_dir, read_roots,
              name, prompt, schedule, misfire_policy, permission_policy, model_ref,
              status, next_at, consecutive_failures, pause_reason,
              retention_count, retention_days, retention_max_mb
            )
            SELECT
              p.id,
              CASE WHEN EXISTS (SELECT 1 FROM weave_workspaces w WHERE w.cwd = p.workspace) THEN p.workspace ELSE NULL END,
              p.workspace,
              p.workspace,
              '',
              '[]',
              p.name,
              p.prompt,
              p.schedule,
              'coalesce',
              '{}',
              '',
              p.status,
              p.next_at,
              0,
              '',
              30,
              90,
              512
            FROM weave_plans p;

            CREATE TABLE plan_runs_v35 (
              id TEXT PRIMARY KEY,
              plan_id TEXT REFERENCES weave_plans(id) ON DELETE SET NULL,
              project_cwd TEXT,
              workspace TEXT NOT NULL DEFAULT '',
              workdir TEXT NOT NULL DEFAULT '',
              output_dir TEXT NOT NULL DEFAULT '',
              name TEXT NOT NULL,
              prompt TEXT NOT NULL,
              trigger TEXT NOT NULL CHECK(trigger IN ('scheduled', 'manual')),
              due_at INTEGER NOT NULL,
              queued_at INTEGER NOT NULL,
              started_at INTEGER,
              finished_at INTEGER,
              status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
              stop_reason TEXT NOT NULL DEFAULT '',
              detail TEXT NOT NULL DEFAULT '',
              report_summary TEXT NOT NULL DEFAULT '',
              config_snapshot TEXT NOT NULL DEFAULT '',
              artifacts TEXT NOT NULL DEFAULT '[]',
              model_ref TEXT NOT NULL DEFAULT '',
              run_dir TEXT NOT NULL DEFAULT '',
              legacy INTEGER NOT NULL DEFAULT 0,
              session_id TEXT
            );
            INSERT INTO plan_runs_v35 (
              id, plan_id, project_cwd, workspace, workdir, output_dir,
              name, prompt, trigger, due_at, queued_at, started_at, finished_at,
              status, stop_reason, detail, report_summary, config_snapshot,
              artifacts, model_ref, run_dir, legacy, session_id
            )
            SELECT
              r.id,
              CASE WHEN r.plan_id IS NOT NULL AND EXISTS (SELECT 1 FROM plans_v35 p WHERE p.id = r.plan_id) THEN r.plan_id ELSE NULL END,
              r.workspace,
              r.workspace,
              r.workspace,
              '',
              r.name,
              r.prompt,
              r.trigger,
              r.due_at,
              r.queued_at,
              r.started_at,
              r.finished_at,
              r.status,
              r.stop_reason,
              r.detail,
              substr(r.detail, 1, 320),
              '',
              '[]',
              '',
              '',
              1,
              r.session_id
            FROM weave_plan_runs r;
          `);
          const newPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plans_v35').get().count);
          const newRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plan_runs_v35').get().count);
          if (newPlansCount !== oldPlansCount || newRunsCount !== oldRunsCount) {
            throw new Error(`计划表 v35 迁移行数不一致：plans ${oldPlansCount}->${newPlansCount}, plan_runs ${oldRunsCount}->${newRunsCount}`);
          }
          this.db.exec(`
            DROP TABLE weave_plan_runs;
            DROP TABLE weave_plans;
            ALTER TABLE plans_v35 RENAME TO weave_plans;
            ALTER TABLE plan_runs_v35 RENAME TO weave_plan_runs;
            CREATE INDEX IF NOT EXISTS plans_due_idx ON weave_plans(next_at) WHERE status = 'active';
            CREATE INDEX IF NOT EXISTS plans_project_idx ON weave_plans(project_cwd);
            CREATE UNIQUE INDEX IF NOT EXISTS plan_runs_active_idx ON weave_plan_runs(plan_id) WHERE status IN ('queued','running');
            CREATE INDEX IF NOT EXISTS plan_runs_queue_idx ON weave_plan_runs(status, queued_at);
            CREATE INDEX IF NOT EXISTS plan_runs_history_idx ON weave_plan_runs(queued_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS plan_runs_plan_history_idx ON weave_plan_runs(plan_id, queued_at DESC, id DESC);
          `);
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS plans_project_idx ON weave_plans(project_cwd)');
      }
      if (current < 39) {
        const runCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_plan_runs)').all().map((row) => row.name),
        );
        if (!runCols.has('needs_review_lock')) {
          const oldRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM weave_plan_runs').get().count);
          const hasPolicyBlocked = runCols.has('policy_blocked_count');
          this.db.exec(`
            CREATE TABLE plan_runs_v36 (
              id TEXT PRIMARY KEY,
              plan_id TEXT REFERENCES weave_plans(id) ON DELETE SET NULL,
              project_cwd TEXT,
              workspace TEXT NOT NULL DEFAULT '',
              workdir TEXT NOT NULL DEFAULT '',
              output_dir TEXT NOT NULL DEFAULT '',
              name TEXT NOT NULL,
              prompt TEXT NOT NULL,
              trigger TEXT NOT NULL CHECK(trigger IN ('scheduled', 'manual')),
              due_at INTEGER NOT NULL,
              queued_at INTEGER NOT NULL,
              started_at INTEGER,
              finished_at INTEGER,
              status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'needs_review')),
              stop_reason TEXT NOT NULL DEFAULT '',
              detail TEXT NOT NULL DEFAULT '',
              report_summary TEXT NOT NULL DEFAULT '',
              config_snapshot TEXT NOT NULL DEFAULT '',
              artifacts TEXT NOT NULL DEFAULT '[]',
              model_ref TEXT NOT NULL DEFAULT '',
              run_dir TEXT NOT NULL DEFAULT '',
              legacy INTEGER NOT NULL DEFAULT 0,
              needs_review_lock INTEGER NOT NULL DEFAULT 0,
              policy_blocked_count INTEGER NOT NULL DEFAULT 0,
              session_id TEXT
            );
            INSERT INTO plan_runs_v36 (
              id, plan_id, project_cwd, workspace, workdir, output_dir,
              name, prompt, trigger, due_at, queued_at, started_at, finished_at,
              status, stop_reason, detail, report_summary, config_snapshot,
              artifacts, model_ref, run_dir, legacy, needs_review_lock, policy_blocked_count, session_id
            )
            SELECT
              id, plan_id, project_cwd, workspace, workdir, output_dir,
              name, prompt, trigger, due_at, queued_at, started_at, finished_at,
              status, stop_reason, detail, report_summary, config_snapshot,
              artifacts, model_ref, run_dir, legacy, 0, ${hasPolicyBlocked ? 'COALESCE(policy_blocked_count, 0)' : '0'}, session_id
            FROM weave_plan_runs;
          `);
          const newRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plan_runs_v36').get().count);
          if (newRunsCount !== oldRunsCount) {
            throw new Error(`计划表 v36 迁移行数不一致：plan_runs ${oldRunsCount}->${newRunsCount}`);
          }
          this.db.exec(`
            DROP TABLE weave_plan_runs;
            ALTER TABLE plan_runs_v36 RENAME TO weave_plan_runs;
            CREATE UNIQUE INDEX IF NOT EXISTS plan_runs_active_idx ON weave_plan_runs(plan_id) WHERE status IN ('queued','running');
            CREATE INDEX IF NOT EXISTS plan_runs_queue_idx ON weave_plan_runs(status, queued_at);
            CREATE INDEX IF NOT EXISTS plan_runs_history_idx ON weave_plan_runs(queued_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS plan_runs_plan_history_idx ON weave_plan_runs(plan_id, queued_at DESC, id DESC);
          `);
        }
        const actionCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_plan_run_actions)').all().map((row) => row.name),
        );
        if (!actionCols.has('conversation_id')) {
          this.db.exec("ALTER TABLE weave_plan_run_actions ADD COLUMN conversation_id TEXT NOT NULL DEFAULT ''");
        }
        if (!actionCols.has('settlement_interrupted')) {
          this.db.exec('ALTER TABLE weave_plan_run_actions ADD COLUMN settlement_interrupted INTEGER NOT NULL DEFAULT 0');
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS plan_run_actions_call_idx ON weave_plan_run_actions(run_id, tool_call_id)');
      }
      if (current < 39) {
        const planCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_plans)').all().map((row) => row.name),
        );
        if (!planCols.has('risk_ack_fingerprint')) {
          const oldPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM weave_plans').get().count);
          this.db.exec(`
            CREATE TABLE plans_v37 (
              id TEXT PRIMARY KEY,
              project_cwd TEXT REFERENCES weave_workspaces(cwd) ON DELETE SET NULL,
              workspace TEXT NOT NULL DEFAULT '',
              workdir TEXT NOT NULL DEFAULT '',
              output_dir TEXT NOT NULL DEFAULT '',
              read_roots TEXT NOT NULL DEFAULT '[]',
              name TEXT NOT NULL,
              prompt TEXT NOT NULL,
              schedule TEXT NOT NULL,
              misfire_policy TEXT NOT NULL DEFAULT 'coalesce' CHECK(misfire_policy IN ('coalesce', 'skip')),
              permission_policy TEXT NOT NULL DEFAULT '{}',
              model_ref TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'completed', 'needs_confirmation')),
              next_at INTEGER,
              consecutive_failures INTEGER NOT NULL DEFAULT 0,
              pause_reason TEXT NOT NULL DEFAULT '',
              risk_ack_fingerprint TEXT NOT NULL DEFAULT '',
              risk_ack_at INTEGER,
              risk_policy_version INTEGER NOT NULL DEFAULT 0,
              retention_count INTEGER NOT NULL DEFAULT 30,
              retention_days INTEGER NOT NULL DEFAULT 90,
              retention_max_mb INTEGER NOT NULL DEFAULT 512
            );
            INSERT INTO plans_v37 (
              id, project_cwd, workspace, workdir, output_dir, read_roots,
              name, prompt, schedule, misfire_policy, permission_policy, model_ref,
              status, next_at, consecutive_failures, pause_reason,
              risk_ack_fingerprint, risk_ack_at, risk_policy_version,
              retention_count, retention_days, retention_max_mb
            )
            SELECT
              id, project_cwd, workspace, workdir, output_dir, read_roots,
              name, prompt, schedule, misfire_policy, permission_policy, model_ref,
              status, next_at, consecutive_failures, pause_reason,
              '', NULL, 0,
              retention_count, retention_days, retention_max_mb
            FROM weave_plans;
          `);
          const newPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plans_v37').get().count);
          if (newPlansCount !== oldPlansCount) {
            throw new Error(`计划表 v37 迁移行数不一致：plans ${oldPlansCount}->${newPlansCount}`);
          }
          this.db.exec(`
            DROP TABLE weave_plans;
            ALTER TABLE plans_v37 RENAME TO weave_plans;
            CREATE INDEX IF NOT EXISTS plans_due_idx ON weave_plans(next_at) WHERE status = 'active';
            CREATE INDEX IF NOT EXISTS plans_project_idx ON weave_plans(project_cwd);
          `);
        }
      }
      if (current < 39) {
        const runCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_plan_runs)').all().map((row) => row.name),
        );
        if (!runCols.has('policy_blocked_count')) {
          this.db.exec('ALTER TABLE weave_plan_runs ADD COLUMN policy_blocked_count INTEGER NOT NULL DEFAULT 0');
        }
        const actionCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_plan_run_actions)').all().map((row) => row.name),
        );
        if (!actionCols.has('target')) {
          this.db.exec("ALTER TABLE weave_plan_run_actions ADD COLUMN target TEXT NOT NULL DEFAULT ''");
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS plan_run_actions_created_idx ON weave_plan_run_actions(created_at)');
      }
      const providerBillingColumns = new Set(
        this.db.prepare('PRAGMA table_info(weave_model_providers)').all().map((row) => row.name),
      );
      if (!providerBillingColumns.has('billing_mode')) {
        this.db.exec("ALTER TABLE weave_model_providers ADD COLUMN billing_mode TEXT NOT NULL DEFAULT 'auto'");
      }
      if (!providerBillingColumns.has('pricing_multiplier')) {
        this.db.exec('ALTER TABLE weave_model_providers ADD COLUMN pricing_multiplier REAL NOT NULL DEFAULT 1.0');
      }
      if (!providerBillingColumns.has('pricing_currency')) {
        this.db.exec("ALTER TABLE weave_model_providers ADD COLUMN pricing_currency TEXT NOT NULL DEFAULT ''");
      }
      if (!providerBillingColumns.has('allow_inferred_pricing')) {
        this.db.exec('ALTER TABLE weave_model_providers ADD COLUMN allow_inferred_pricing INTEGER NOT NULL DEFAULT 1');
      }
      const modelPricingColumns = new Set(
        this.db.prepare('PRAGMA table_info(weave_model_catalog)').all().map((row) => row.name),
      );
      if (!modelPricingColumns.has('pricing_json')) {
        this.db.exec("ALTER TABLE weave_model_catalog ADD COLUMN pricing_json TEXT NOT NULL DEFAULT ''");
      }
      if (current < 38) {
        this.db.exec(`
          INSERT OR IGNORE INTO weave_request_events(
            request_id, started_at, finished_at, day,
            conversation_id, conversation_public_id, conversation_title, workspace, source_kind,
            provider_id, model_id, api, reasoning, service_tier,
            status, stop_reason, error_message, provider_response_id,
            tps, ttft_ms, duration_ms,
            input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens,
            usage_incomplete,
            cost_usd, cost_native, cost_currency, fx_rate_to_usd, pricing_status, cost_breakdown_json,
            durable_task_id, attempt, trace_conversation_key, trace_request_id
          )
          SELECT
            m.request_id,
            m.started_at,
            m.finished_at,
            date(m.started_at / 1000, 'unixepoch', 'localtime'),
            m.conversation_id,
            COALESCE(c.public_id, ''),
            COALESCE(c.title, ''),
            COALESCE(c.workspace, ''),
            'conversation',
            m.provider_id,
            m.model_id,
            '',
            '',
            '',
            m.status,
            CASE WHEN m.status = 'failed' THEN 'error' ELSE 'stop' END,
            '',
            '',
            m.tps,
            m.ttft_ms,
            m.duration_ms,
            m.input_tokens,
            m.output_tokens,
            m.cache_read_tokens,
            m.cache_write_tokens,
            0,
            0,
            m.cost,
            m.cost,
            'USD',
            1.0,
            CASE WHEN m.cost > 0 THEN 'catalog_exact' ELSE 'unpriced' END,
            '',
            '',
            1,
            COALESCE(c.public_id, ''),
            ''
          FROM weave_conversation_metric_requests m
          LEFT JOIN weave_conversations c
            ON c.id = m.conversation_id OR c.public_id = m.conversation_id;
        `);
      }
      if (current < 40) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_remote_hosts (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            group_name TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            kind TEXT NOT NULL DEFAULT 'ssh',
            risk_tier TEXT NOT NULL DEFAULT 'dev',
            host_revision INTEGER NOT NULL DEFAULT 1,
            host TEXT NOT NULL,
            port INTEGER NOT NULL DEFAULT 22,
            username TEXT NOT NULL,
            auth_method TEXT NOT NULL DEFAULT 'agent',
            private_key_path TEXT NOT NULL DEFAULT '',
            agent_socket_path TEXT NOT NULL DEFAULT '',
            secret_id TEXT,
            passphrase_secret_id TEXT,
            jump_host_id TEXT,
            default_workdir TEXT NOT NULL DEFAULT '',
            host_key_algorithm TEXT NOT NULL DEFAULT '',
            host_key_fingerprint TEXT NOT NULL DEFAULT '',
            custom_probe_commands_json TEXT NOT NULL DEFAULT '[]',
            capabilities_json TEXT NOT NULL DEFAULT '{}',
            last_status TEXT NOT NULL DEFAULT 'unknown',
            last_latency_ms INTEGER,
            last_checked_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_hosts_group ON weave_remote_hosts(group_name, name);

          CREATE TABLE IF NOT EXISTS weave_remote_host_secrets (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL REFERENCES weave_remote_hosts(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_host_secrets_host ON weave_remote_host_secrets(host_id);
        `);
      }
      if (current < 41) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_remote_tunnels (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL REFERENCES weave_remote_hosts(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            local_host TEXT NOT NULL DEFAULT '127.0.0.1',
            local_port INTEGER NOT NULL,
            remote_host TEXT NOT NULL DEFAULT '127.0.0.1',
            remote_port INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_tunnels_host ON weave_remote_tunnels(host_id);
        `);
      }
      if (current < 42) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_remote_workspaces (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL REFERENCES weave_remote_hosts(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            remote_path TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(host_id, remote_path)
          );
          CREATE INDEX IF NOT EXISTS idx_remote_workspaces_host ON weave_remote_workspaces(host_id);
        `);
      }
      if (current < 43) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_remote_host_ownership (
            host_id TEXT PRIMARY KEY REFERENCES weave_remote_hosts(id) ON DELETE CASCADE,
            home_instance_id TEXT NOT NULL,
            owner_generation INTEGER NOT NULL DEFAULT 1,
            claimed_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS weave_team_tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            parent_task_id TEXT REFERENCES weave_team_tasks(id) ON DELETE SET NULL,
            nesting_depth INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            consecutive_failures INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_team_tasks_status ON weave_team_tasks(status, updated_at DESC);

          CREATE TABLE IF NOT EXISTS weave_team_dispatches (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL REFERENCES weave_team_tasks(id) ON DELETE CASCADE,
            host_id TEXT NOT NULL REFERENCES weave_remote_hosts(id) ON DELETE CASCADE,
            workspace_id TEXT,
            driver TEXT NOT NULL DEFAULT 'custom',
            consumer_generation INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'queued',
            fenced_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_team_dispatches_task ON weave_team_dispatches(task_id, consumer_generation DESC);
          CREATE INDEX IF NOT EXISTS idx_team_dispatches_host ON weave_team_dispatches(host_id, status);

          CREATE TABLE IF NOT EXISTS weave_remote_placements (
            request_key TEXT PRIMARY KEY,
            dispatch_id TEXT NOT NULL REFERENCES weave_team_dispatches(id) ON DELETE CASCADE,
            host_id TEXT NOT NULL REFERENCES weave_remote_hosts(id) ON DELETE CASCADE,
            host_revision INTEGER NOT NULL,
            owner_generation INTEGER NOT NULL,
            host_boot_id TEXT NOT NULL DEFAULT '',
            agent_pid INTEGER,
            agent_proc_start_time TEXT NOT NULL DEFAULT '',
            wrapper_pid INTEGER,
            wrapper_proc_start_time TEXT NOT NULL DEFAULT '',
            consumer_generation INTEGER NOT NULL DEFAULT 1,
            launch_token_sha256 TEXT NOT NULL,
            workdir TEXT NOT NULL DEFAULT '',
            command_summary TEXT NOT NULL DEFAULT '',
            has_tmux INTEGER NOT NULL DEFAULT 0,
            tmux_session TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL DEFAULT 'reserved',
            dispatch_started_at INTEGER,
            never_sent_at INTEGER,
            accepted_at INTEGER,
            finished_at INTEGER,
            exit_code_hint INTEGER,
            exit_signal_hint TEXT NOT NULL DEFAULT '',
            failure_reason TEXT NOT NULL DEFAULT '',
            adjudication_note TEXT NOT NULL DEFAULT '',
            advisory_conflict INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_placements_host_state ON weave_remote_placements(host_id, state);
          CREATE INDEX IF NOT EXISTS idx_remote_placements_dispatch ON weave_remote_placements(dispatch_id);

          CREATE TABLE IF NOT EXISTS weave_team_messages (
            id TEXT PRIMARY KEY,
            request_key TEXT NOT NULL REFERENCES weave_remote_placements(request_key) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            direction TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'text',
            payload_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'queued',
            created_at INTEGER NOT NULL,
            delivered_at INTEGER,
            UNIQUE(request_key, seq)
          );
          CREATE INDEX IF NOT EXISTS idx_team_messages_request ON weave_team_messages(request_key, seq);
        `);
      }
      if (currentVersion < 44) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_remote_control_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            enabled INTEGER NOT NULL DEFAULT 0,
            relay_origin TEXT NOT NULL DEFAULT '',
            app_origin TEXT NOT NULL DEFAULT '',
            direct_endpoint TEXT NOT NULL DEFAULT '',
            host_name TEXT NOT NULL DEFAULT '',
            auto_keep_awake INTEGER NOT NULL DEFAULT 1,
            default_scopes_json TEXT NOT NULL DEFAULT '["read","write"]',
            updated_at INTEGER NOT NULL DEFAULT 0
          );

          CREATE TABLE IF NOT EXISTS weave_remote_control_secrets (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS weave_remote_devices (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            platform TEXT NOT NULL DEFAULT 'web',
            dev_static_pub TEXT NOT NULL UNIQUE,
            route_id TEXT NOT NULL UNIQUE,
            scopes_json TEXT NOT NULL DEFAULT '["read","write"]',
            allow_workspace_edit_approve INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending_first_connect',
            created_at INTEGER NOT NULL,
            last_seen_at INTEGER,
            last_transport TEXT NOT NULL DEFAULT ''
          );
          CREATE INDEX IF NOT EXISTS idx_remote_devices_status ON weave_remote_devices(status, last_seen_at DESC);

          CREATE TABLE IF NOT EXISTS weave_remote_routes (
            route_id TEXT PRIMARY KEY,
            device_id TEXT NOT NULL DEFAULT '',
            dev_tok_hash TEXT NOT NULL,
            host_tok_hash TEXT NOT NULL,
            state TEXT NOT NULL DEFAULT 'pending_pair',
            host_tok_ref TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_routes_state ON weave_remote_routes(state);

          CREATE TABLE IF NOT EXISTS weave_remote_submit_idempotency (
            device_id TEXT NOT NULL,
            client_request_id TEXT NOT NULL,
            conversation_id TEXT NOT NULL,
            result_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (device_id, client_request_id)
          );
          CREATE INDEX IF NOT EXISTS idx_remote_submit_idem_created ON weave_remote_submit_idempotency(created_at);

          CREATE TABLE IF NOT EXISTS weave_remote_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts INTEGER NOT NULL,
            event TEXT NOT NULL,
            device_id TEXT NOT NULL DEFAULT '',
            detail_json TEXT NOT NULL DEFAULT '{}'
          );
          CREATE INDEX IF NOT EXISTS idx_remote_audit_ts ON weave_remote_audit(ts DESC);
        `);
      }
      if (current < 45) {
        const tempColumns = new Set(
          this.db.prepare('PRAGMA table_info(weave_temporary_chats)').all().map((row) => row.name),
        );
        if (!tempColumns.has('title_source')) {
          this.db.exec("ALTER TABLE weave_temporary_chats ADD COLUMN title_source TEXT NOT NULL DEFAULT 'auto'");
        }
        if (!tempColumns.has('archived')) {
          this.db.exec('ALTER TABLE weave_temporary_chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
        }
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS temporary_chats_archived_updated_idx
            ON weave_temporary_chats(archived, updated_at DESC, id);
        `);
      }
      if (current < 46) {
        const botColumns = new Set(
          this.db.prepare('PRAGMA table_info(weave_team_bots)').all().map((row) => row.name),
        );
        const addBotColumn = (name, ddl) => {
          if (!botColumns.has(name)) this.db.exec(`ALTER TABLE weave_team_bots ADD COLUMN ${ddl}`);
        };
        addBotColumn('title', "title TEXT NOT NULL DEFAULT ''");
        addBotColumn('avatar_id', "avatar_id TEXT NOT NULL DEFAULT ''");
        addBotColumn('role_kind', "role_kind TEXT NOT NULL DEFAULT 'worker'");
        addBotColumn('description', "description TEXT NOT NULL DEFAULT ''");
        addBotColumn('instructions', "instructions TEXT NOT NULL DEFAULT ''");
        addBotColumn('model', "model TEXT NOT NULL DEFAULT ''");
        addBotColumn('mcp_servers_json', 'mcp_servers_json TEXT');
        addBotColumn('skills_json', 'skills_json TEXT');
        addBotColumn('harness_id', "harness_id TEXT NOT NULL DEFAULT ''");
        addBotColumn('tool_profile_id', "tool_profile_id TEXT NOT NULL DEFAULT ''");
        addBotColumn('permission_profile_id', "permission_profile_id TEXT NOT NULL DEFAULT ''");
        addBotColumn('runtime_overrides_json', "runtime_overrides_json TEXT NOT NULL DEFAULT '{}'");
        addBotColumn('default_isolation', "default_isolation TEXT NOT NULL DEFAULT 'worktree'");
        addBotColumn('auto_accept_tasks', 'auto_accept_tasks INTEGER NOT NULL DEFAULT 1');
        addBotColumn('created_at', 'created_at INTEGER NOT NULL DEFAULT 0');
        addBotColumn('updated_at', 'updated_at INTEGER NOT NULL DEFAULT 0');

        const roomColumns = new Set(
          this.db.prepare('PRAGMA table_info(team_rooms)').all().map((row) => row.name),
        );
        const addRoomColumn = (name, ddl) => {
          if (roomColumns.size > 0 && !roomColumns.has(name)) this.db.exec(`ALTER TABLE team_rooms ADD COLUMN ${ddl}`);
        };
        addRoomColumn('kind', "kind TEXT NOT NULL DEFAULT 'channel'");
        addRoomColumn('lead_bot_id', 'lead_bot_id TEXT');
        addRoomColumn('squad_id', 'squad_id TEXT');
        addRoomColumn('archived', 'archived INTEGER NOT NULL DEFAULT 0');
        addRoomColumn('created_at', 'created_at INTEGER NOT NULL DEFAULT 0');
        addRoomColumn('updated_at', 'updated_at INTEGER NOT NULL DEFAULT 0');

        const wtColumns = new Set(
          this.db.prepare('PRAGMA table_info(weave_managed_worktrees)').all().map((row) => row.name),
        );
        if (!wtColumns.has('branch_name')) {
          this.db.exec("ALTER TABLE weave_managed_worktrees ADD COLUMN branch_name TEXT NOT NULL DEFAULT ''");
        }

        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_team_squads (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            member_specs_json TEXT NOT NULL DEFAULT '[]',
            builtin INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
          );

          CREATE TABLE IF NOT EXISTS team_board_tasks (
            id TEXT PRIMARY KEY,
            seq_no INTEGER NOT NULL,
            workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
            room_id TEXT REFERENCES team_rooms(id) ON DELETE SET NULL,
            parent_task_id TEXT REFERENCES team_board_tasks(id) ON DELETE SET NULL,
            fanout_group_id TEXT NOT NULL DEFAULT '',
            fanout_label TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            acceptance_criteria TEXT NOT NULL DEFAULT '',
            plan_markdown TEXT NOT NULL DEFAULT '',
            require_plan_approval INTEGER NOT NULL DEFAULT 0,
            priority TEXT NOT NULL DEFAULT 'medium'
              CHECK(priority IN ('urgent', 'high', 'medium', 'low')),
            status TEXT NOT NULL DEFAULT 'backlog' CHECK(status IN (
              'backlog', 'planning', 'queued', 'in_progress', 'blocked',
              'auto_reviewing', 'in_review', 'changes_requested', 'done', 'cancelled'
            )),
            assignee_bot_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
            reviewer_bot_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
            conversation_id TEXT NOT NULL DEFAULT '',
            worktree_id TEXT NOT NULL DEFAULT '',
            branch_name TEXT NOT NULL DEFAULT '',
            base_branch TEXT NOT NULL DEFAULT '',
            verify_status TEXT NOT NULL DEFAULT 'none'
              CHECK(verify_status IN ('none', 'running', 'passed', 'failed')),
            verify_summary_json TEXT NOT NULL DEFAULT '{}',
            review_verdict TEXT NOT NULL DEFAULT ''
              CHECK(review_verdict IN ('', 'approved', 'commented', 'changes_requested')),
            budget_usd REAL,
            max_turns INTEGER,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            total_cost_usd REAL NOT NULL DEFAULT 0,
            last_error TEXT NOT NULL DEFAULT '',
            sort_order REAL NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            completed_at INTEGER
          );
          CREATE UNIQUE INDEX IF NOT EXISTS team_board_tasks_workspace_seq_idx
            ON team_board_tasks(workspace, seq_no);
          CREATE INDEX IF NOT EXISTS team_board_tasks_workspace_status_idx
            ON team_board_tasks(workspace, status, sort_order, created_at);
          CREATE INDEX IF NOT EXISTS team_board_tasks_room_idx
            ON team_board_tasks(room_id, created_at);

          CREATE TABLE IF NOT EXISTS team_board_task_dependencies (
            task_id TEXT NOT NULL REFERENCES team_board_tasks(id) ON DELETE CASCADE,
            depends_on_task_id TEXT NOT NULL REFERENCES team_board_tasks(id) ON DELETE CASCADE,
            kind TEXT NOT NULL DEFAULT 'blocks',
            PRIMARY KEY (task_id, depends_on_task_id),
            CHECK (task_id <> depends_on_task_id)
          );
          CREATE INDEX IF NOT EXISTS team_board_task_deps_depends_idx
            ON team_board_task_dependencies(depends_on_task_id);

          CREATE TABLE IF NOT EXISTS team_board_task_runs (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL REFERENCES team_board_tasks(id) ON DELETE CASCADE,
            run_no INTEGER NOT NULL,
            trigger TEXT NOT NULL DEFAULT 'dispatch'
              CHECK(trigger IN ('dispatch', 'review_feedback', 'auto_review_fix', 'manual_steer', 'conflict_resolve')),
            bot_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
            conversation_id TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'running'
              CHECK(status IN ('queued', 'running', 'completed', 'failed', 'stopped')),
            base_tree TEXT NOT NULL DEFAULT '',
            end_tree TEXT NOT NULL DEFAULT '',
            added_lines INTEGER NOT NULL DEFAULT 0,
            removed_lines INTEGER NOT NULL DEFAULT 0,
            changed_files INTEGER NOT NULL DEFAULT 0,
            tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd REAL NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            summary TEXT NOT NULL DEFAULT '',
            error TEXT NOT NULL DEFAULT '',
            verify_result_json TEXT NOT NULL DEFAULT '{}',
            started_at INTEGER NOT NULL,
            finished_at INTEGER
          );
          CREATE INDEX IF NOT EXISTS team_board_task_runs_task_idx
            ON team_board_task_runs(task_id, run_no DESC);

          CREATE TABLE IF NOT EXISTS team_room_messages (
            id TEXT PRIMARY KEY,
            room_id TEXT NOT NULL REFERENCES team_rooms(id) ON DELETE CASCADE,
            task_id TEXT REFERENCES team_board_tasks(id) ON DELETE SET NULL,
            sender_type TEXT NOT NULL CHECK(sender_type IN ('human', 'bot', 'system')),
            sender_bot_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
            target_bot_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
            message_kind TEXT NOT NULL DEFAULT 'chat' CHECK(message_kind IN (
              'chat', 'task_card', 'plan_approval', 'escalation',
              'review_ready', 'peer_handoff', 'merge_receipt'
            )),
            content TEXT NOT NULL DEFAULT '',
            payload_json TEXT NOT NULL DEFAULT '{}',
            resolved INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS team_room_messages_room_idx
            ON team_room_messages(room_id, created_at ASC);

          CREATE TABLE IF NOT EXISTS weave_review_annotations (
            id TEXT PRIMARY KEY,
            scope_kind TEXT NOT NULL CHECK(scope_kind IN ('team_task', 'conversation')),
            scope_id TEXT NOT NULL,
            target_kind TEXT NOT NULL DEFAULT 'diff_line'
              CHECK(target_kind IN ('diff_line', 'file_line', 'browser_element', 'screenshot_region')),
            file_path TEXT NOT NULL DEFAULT '',
            side TEXT NOT NULL DEFAULT 'right' CHECK(side IN ('left', 'right')),
            start_line INTEGER,
            end_line INTEGER,
            code_snippet TEXT NOT NULL DEFAULT '',
            dom_selector TEXT NOT NULL DEFAULT '',
            attachment_path TEXT NOT NULL DEFAULT '',
            author_type TEXT NOT NULL DEFAULT 'human' CHECK(author_type IN ('human', 'reviewer_bot')),
            author_id TEXT NOT NULL DEFAULT '',
            severity TEXT NOT NULL DEFAULT 'must_fix'
              CHECK(severity IN ('must_fix', 'suggestion', 'question')),
            body TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'draft'
              CHECK(status IN ('draft', 'submitted', 'resolved', 'outdated')),
            round_no INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS review_annotations_scope_idx
            ON weave_review_annotations(scope_kind, scope_id, status, created_at);
        `);
      }
      if (current < 47) {
        const ensureColumns = (table, cols) => {
          const existing = new Set(
            this.db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name),
          );
          if (existing.size === 0) return;
          for (const [name, ddl] of cols) {
            if (!existing.has(name)) {
              this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
            }
          }
        };
        ensureColumns('weave_team_bots', [
          ['engine_id', "engine_id TEXT NOT NULL DEFAULT 'pi-studio'"],
          ['engine_model', "engine_model TEXT NOT NULL DEFAULT ''"],
          ['engine_reasoning', "engine_reasoning TEXT NOT NULL DEFAULT 'default'"],
          ['engine_permission_mode', "engine_permission_mode TEXT NOT NULL DEFAULT 'cli_default'"],
          ['engine_launch_mode', "engine_launch_mode TEXT NOT NULL DEFAULT 'chat'"],
          ['execution_host_id', "execution_host_id TEXT NOT NULL DEFAULT 'local'"],
          ['capability_mode', "capability_mode TEXT NOT NULL DEFAULT 'cli_native'"],
          ['enable_team_mcp', 'enable_team_mcp INTEGER NOT NULL DEFAULT 1'],
          ['custom_engine_json', "custom_engine_json TEXT NOT NULL DEFAULT '{}'"],
        ]);
        ensureColumns('team_board_tasks', [
          ['engine_session_id', "engine_session_id TEXT NOT NULL DEFAULT ''"],
        ]);
        ensureColumns('team_board_task_runs', [
          ['engine_id', "engine_id TEXT NOT NULL DEFAULT 'pi-studio'"],
          ['engine_session_id', "engine_session_id TEXT NOT NULL DEFAULT ''"],
          ['transcript_json', "transcript_json TEXT NOT NULL DEFAULT '[]'"],
        ]);
      }
      if (current < 48) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_team_bot_templates (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT 'engineering'
              CHECK(category IN ('lead', 'engineering', 'quality', 'research', 'custom')),
            avatar_id TEXT NOT NULL DEFAULT '',
            role_kind TEXT NOT NULL DEFAULT 'worker'
              CHECK(role_kind IN ('lead', 'worker', 'reviewer', 'researcher')),
            engine_id TEXT NOT NULL DEFAULT '',
            engine_model TEXT NOT NULL DEFAULT '',
            engine_reasoning TEXT NOT NULL DEFAULT 'default',
            engine_permission_mode TEXT NOT NULL DEFAULT 'cli_default',
            engine_launch_mode TEXT NOT NULL DEFAULT 'chat'
              CHECK(engine_launch_mode IN ('chat', 'terminal')),
            execution_host_id TEXT NOT NULL DEFAULT 'local',
            capability_mode TEXT NOT NULL DEFAULT 'cli_native'
              CHECK(capability_mode IN ('cli_native', 'overlay_studio')),
            enable_team_mcp INTEGER NOT NULL DEFAULT 1,
            default_isolation TEXT NOT NULL DEFAULT 'worktree'
              CHECK(default_isolation IN ('worktree', 'workspace')),
            tags_json TEXT NOT NULL DEFAULT '[]',
            description TEXT NOT NULL DEFAULT '',
            instructions TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
          );
        `);
      }
      if (current < 49) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_speech_settings (
            id TEXT PRIMARY KEY CHECK(id = 'default'),
            enabled INTEGER NOT NULL DEFAULT 0,
            trigger_mode TEXT NOT NULL DEFAULT 'auto'
              CHECK(trigger_mode IN ('auto', 'hold', 'toggle')),
            engine TEXT NOT NULL DEFAULT 'cloud'
              CHECK(engine IN ('local', 'cloud')),
            local_model_id TEXT NOT NULL DEFAULT '',
            cloud_provider_id TEXT NOT NULL DEFAULT '',
            cloud_model_id TEXT NOT NULL DEFAULT '',
            language TEXT NOT NULL DEFAULT 'auto',
            microphone_device_id TEXT NOT NULL DEFAULT 'default',
            silence_timeout_sec INTEGER NOT NULL DEFAULT 60,
            remove_fillers INTEGER NOT NULL DEFAULT 1,
            use_repo_name_hint INTEGER NOT NULL DEFAULT 1,
            ai_cleanup_enabled INTEGER NOT NULL DEFAULT 0,
            ai_cleanup_model_ref TEXT NOT NULL DEFAULT '',
            ai_cleanup_style TEXT NOT NULL DEFAULT 'minimal'
              CHECK(ai_cleanup_style IN ('minimal', 'structured')),
            use_gpu INTEGER NOT NULL DEFAULT 1,
            keep_loaded_minutes INTEGER NOT NULL DEFAULT 15,
            download_mirror TEXT NOT NULL DEFAULT 'auto'
              CHECK(download_mirror IN ('auto', 'official', 'hf-mirror')),
            updated_at INTEGER NOT NULL DEFAULT 0
          );

          CREATE TABLE IF NOT EXISTS weave_speech_vocabulary (
            id TEXT PRIMARY KEY,
            scope_type TEXT NOT NULL CHECK(scope_type IN ('global', 'workspace')),
            workspace_path TEXT NOT NULL DEFAULT '',
            term TEXT NOT NULL,
            misheard_json TEXT NOT NULL DEFAULT '[]',
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0,
            UNIQUE(scope_type, workspace_path, term)
          );

          CREATE INDEX IF NOT EXISTS idx_speech_vocab_scope
            ON weave_speech_vocabulary(scope_type, workspace_path);

          CREATE TABLE IF NOT EXISTS weave_speech_local_models (
            model_id TEXT PRIMARY KEY,
            version TEXT NOT NULL DEFAULT '1',
            install_dir TEXT NOT NULL DEFAULT '',
            size_bytes INTEGER NOT NULL DEFAULT 0,
            sha256 TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'ready'
              CHECK(status IN ('downloading', 'verifying', 'ready', 'corrupted')),
            downloaded_at INTEGER NOT NULL DEFAULT 0,
            last_used_at INTEGER NOT NULL DEFAULT 0
          );
        `);
      }
      if (current < 50) {
        // v50: 修复 after-run 钩子清空 run.inputs 触发误重置 runStartedAt 导致的假性 0s（<1000ms）耗时记录。
        this.db.exec(`
          UPDATE weave_conversations
          SET last_duration_ms = (
            SELECT CAST(ROUND(metric.duration_ms) AS INTEGER)
            FROM weave_conversation_metric_requests AS metric
            WHERE (metric.conversation_id = weave_conversations.id
                OR metric.conversation_id = weave_conversations.public_id)
              AND metric.duration_ms >= 1000
            ORDER BY metric.finished_at DESC, metric.request_id DESC
            LIMIT 1
          )
          WHERE last_duration_ms IS NOT NULL AND last_duration_ms < 1000
        `);
      }
      if (current < 51) {
        // v51: Multi-Agent Workbench v2.0 — retire v1 rooms/board/squads tables and install
        // unified team_threads + team_thread_blackboard + team_thread_dependencies + team_thread_events.
        this.db.exec(`
          DROP TRIGGER IF EXISTS room_layout_cleanup;
          DROP TABLE IF EXISTS team_room_messages;
          DROP TABLE IF EXISTS team_room_bots;
          DROP TABLE IF EXISTS team_board_task_runs;
          DROP TABLE IF EXISTS team_board_task_dependencies;
          DROP TABLE IF EXISTS team_board_tasks;
          DROP TABLE IF EXISTS team_rooms;
          DROP TABLE IF EXISTS weave_team_squads;
          DELETE FROM weave_session_layouts WHERE owner LIKE 'room:%';

          CREATE TABLE IF NOT EXISTS weave_team_threads (
            id TEXT PRIMARY KEY,
            seq_no INTEGER NOT NULL,
            workspace TEXT NOT NULL REFERENCES weave_workspaces(cwd) ON DELETE CASCADE,
            kind TEXT NOT NULL DEFAULT 'standalone'
              CHECK(kind IN ('standalone', 'orchestrator', 'worker', 'race_group')),
            parent_thread_id TEXT REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            acceptance_criteria TEXT NOT NULL DEFAULT '',
            display_state TEXT NOT NULL DEFAULT 'pending'
              CHECK(display_state IN ('pending', 'running', 'needs_you', 'ready', 'settled')),
            internal_substate TEXT NOT NULL DEFAULT 'draft',
            bot_preset_id TEXT REFERENCES weave_team_bots(id) ON DELETE SET NULL,
            engine_id TEXT NOT NULL DEFAULT 'pi-studio',
            model TEXT NOT NULL DEFAULT '',
            reasoning TEXT NOT NULL DEFAULT 'default',
            permission_mode TEXT NOT NULL DEFAULT 'cli_default',
            isolation TEXT NOT NULL DEFAULT 'worktree'
              CHECK(isolation IN ('worktree', 'workspace')),
            worktree_id TEXT NOT NULL DEFAULT '',
            branch_name TEXT NOT NULL DEFAULT '',
            base_branch TEXT NOT NULL DEFAULT '',
            execution_host_id TEXT NOT NULL DEFAULT 'local',
            engine_session_id TEXT NOT NULL DEFAULT '',
            durable_conversation_id TEXT NOT NULL DEFAULT '',
            input_keys_json TEXT NOT NULL DEFAULT '[]',
            result_envelope_json TEXT NOT NULL DEFAULT 'null',
            verify_status TEXT NOT NULL DEFAULT 'none'
              CHECK(verify_status IN ('none', 'running', 'passed', 'failed')),
            verify_summary_json TEXT NOT NULL DEFAULT '{}',
            review_verdict TEXT NOT NULL DEFAULT ''
              CHECK(review_verdict IN ('', 'approved', 'commented', 'changes_requested')),
            added_lines INTEGER NOT NULL DEFAULT 0,
            removed_lines INTEGER NOT NULL DEFAULT 0,
            changed_files INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            total_cost_usd REAL NOT NULL DEFAULT 0,
            auto_relay_count INTEGER NOT NULL DEFAULT 0,
            auto_advance INTEGER NOT NULL DEFAULT 1,
            winner_thread_id TEXT NOT NULL DEFAULT '',
            last_error TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            settled_at INTEGER
          );
          CREATE UNIQUE INDEX IF NOT EXISTS team_threads_workspace_seq_idx
            ON weave_team_threads(workspace, seq_no);
          CREATE INDEX IF NOT EXISTS team_threads_workspace_state_idx
            ON weave_team_threads(workspace, display_state, updated_at DESC);
          CREATE INDEX IF NOT EXISTS team_threads_parent_idx
            ON weave_team_threads(parent_thread_id, created_at ASC);

          CREATE TABLE IF NOT EXISTS weave_team_thread_blackboard (
            root_thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            entry_key TEXT NOT NULL,
            producer_thread_id TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL DEFAULT '',
            data_json TEXT NOT NULL DEFAULT '{}',
            artifacts_json TEXT NOT NULL DEFAULT '[]',
            code_ref_json TEXT NOT NULL DEFAULT '{}',
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (root_thread_id, entry_key)
          );
          CREATE INDEX IF NOT EXISTS team_thread_blackboard_root_idx
            ON weave_team_thread_blackboard(root_thread_id, updated_at DESC);

          CREATE TABLE IF NOT EXISTS weave_team_thread_dependencies (
            thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            depends_on_thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            PRIMARY KEY (thread_id, depends_on_thread_id),
            CHECK (thread_id <> depends_on_thread_id)
          );
          CREATE INDEX IF NOT EXISTS team_thread_deps_depends_idx
            ON weave_team_thread_dependencies(depends_on_thread_id);

          CREATE TABLE IF NOT EXISTS weave_team_thread_events (
            id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            turn_no INTEGER NOT NULL DEFAULT 0,
            kind TEXT NOT NULL CHECK(kind IN (
              'user_message', 'agent_turn', 'plan_proposal',
              'permission_request', 'escalation', 'child_receipt', 'system_notice'
            )),
            content TEXT NOT NULL DEFAULT '',
            payload_json TEXT NOT NULL DEFAULT '{}',
            resolved INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS team_thread_events_thread_idx
            ON weave_team_thread_events(thread_id, created_at ASC);

          CREATE TRIGGER IF NOT EXISTS thread_layout_cleanup AFTER DELETE ON weave_team_threads BEGIN
            DELETE FROM weave_session_layouts WHERE owner = 'thread:' || OLD.id;
          END;

          CREATE TABLE IF NOT EXISTS review_annotations_v51 (
            id TEXT PRIMARY KEY,
            scope_kind TEXT NOT NULL CHECK(scope_kind IN ('team_thread', 'conversation')),
            scope_id TEXT NOT NULL,
            target_kind TEXT NOT NULL DEFAULT 'diff_line'
              CHECK(target_kind IN ('diff_line', 'file_line', 'browser_element', 'screenshot_region')),
            file_path TEXT NOT NULL DEFAULT '',
            side TEXT NOT NULL DEFAULT 'right' CHECK(side IN ('left', 'right')),
            start_line INTEGER,
            end_line INTEGER,
            code_snippet TEXT NOT NULL DEFAULT '',
            dom_selector TEXT NOT NULL DEFAULT '',
            attachment_path TEXT NOT NULL DEFAULT '',
            author_type TEXT NOT NULL DEFAULT 'human' CHECK(author_type IN ('human', 'reviewer_bot')),
            author_id TEXT NOT NULL DEFAULT '',
            severity TEXT NOT NULL DEFAULT 'must_fix'
              CHECK(severity IN ('must_fix', 'suggestion', 'question')),
            body TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'draft'
              CHECK(status IN ('draft', 'submitted', 'resolved', 'outdated')),
            round_no INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          INSERT OR IGNORE INTO review_annotations_v51
            SELECT * FROM weave_review_annotations WHERE scope_kind IN ('team_thread', 'conversation');
          DROP TABLE IF EXISTS weave_review_annotations;
          ALTER TABLE review_annotations_v51 RENAME TO weave_review_annotations;
          CREATE INDEX IF NOT EXISTS review_annotations_scope_idx
            ON weave_review_annotations(scope_kind, scope_id, status, created_at);
        `);
      }
      if (current < 52) {
        // v52: Spatial Studio v3 — persist L0 Decision Board snapshot & lightweight SVG thumbnail
        // on team_threads so Desktop Folders and Project Gallery render instant live previews.
        const threadCols = new Set(
          this.db.prepare('PRAGMA table_info(weave_team_threads)').all().map((row) => row.name),
        );
        if (!threadCols.has('board_nodes_json')) {
          this.db.exec("ALTER TABLE weave_team_threads ADD COLUMN board_nodes_json TEXT NOT NULL DEFAULT '[]'");
        }
        if (!threadCols.has('board_thumbnail_svg')) {
          this.db.exec("ALTER TABLE weave_team_threads ADD COLUMN board_thumbnail_svg TEXT NOT NULL DEFAULT ''");
        }
      }
      if (current < 53) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_team_board_images (
            asset_id TEXT PRIMARY KEY,
            event_id TEXT NOT NULL REFERENCES weave_team_thread_events(id) ON DELETE CASCADE,
            alt TEXT NOT NULL,
            mime TEXT NOT NULL,
            data BLOB NOT NULL
          );
          CREATE INDEX IF NOT EXISTS team_board_images_event ON weave_team_board_images(event_id);
          CREATE INDEX IF NOT EXISTS team_events_by_turn ON weave_team_thread_events(thread_id, kind, turn_no);
          CREATE UNIQUE INDEX IF NOT EXISTS team_events_by_request
            ON weave_team_thread_events(thread_id, json_extract(payload_json, '$.requestId'))
            WHERE kind = 'user_message' AND json_valid(payload_json);
        `);
      }
      // A thread can reference a role without configuring an execution override.
      // Existing presets are bindings. New FK-only records explicitly opt out.
      if (current < 54 && !this.db.prepare('PRAGMA table_info(weave_team_bots)').all().some(row => row.name === 'binding_configured')) {
        this.db.exec('ALTER TABLE weave_team_bots ADD COLUMN binding_configured INTEGER NOT NULL DEFAULT 1');
      }
      if (current < 55) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_team_board_artifacts (
            revision_id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            event_id TEXT NOT NULL REFERENCES weave_team_thread_events(id) ON DELETE CASCADE,
            mode TEXT NOT NULL,
            kind TEXT NOT NULL,
            alt TEXT NOT NULL DEFAULT '',
            content_hash TEXT NOT NULL,
            body_text TEXT NOT NULL,
            state_json TEXT NOT NULL DEFAULT '{}',
            meta_json TEXT NOT NULL DEFAULT '{}',
            is_active INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS team_board_artifacts_event_idx
            ON weave_team_board_artifacts(event_id, is_active DESC, created_at DESC);
          CREATE INDEX IF NOT EXISTS team_board_artifacts_thread_idx
            ON weave_team_board_artifacts(thread_id, event_id);
        `);
      }
      if (current < 56) replaceRolePortraits(this.db);
      if (current < 57) {
        const columns = this.db.prepare('PRAGMA table_info(weave_team_threads)').all();
        if (columns.length && !columns.some(col => col.name === 'board_style')) {
          this.db.exec("ALTER TABLE weave_team_threads ADD COLUMN board_style TEXT NOT NULL DEFAULT ''");
        }
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_team_board_whiteboards (
            event_id TEXT PRIMARY KEY REFERENCES weave_team_thread_events(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL,
            body_json TEXT NOT NULL
          );
        `);
      }
      if (current < 58) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS weave_team_board_budgets (
            thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            budget_key TEXT NOT NULL,
            answer_event_id TEXT NOT NULL,
            status TEXT NOT NULL,
            model_ref TEXT NOT NULL DEFAULT '',
            job_id TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (thread_id, budget_key)
          );
          CREATE TABLE IF NOT EXISTS weave_team_board_snapshots (
            id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL REFERENCES weave_team_threads(id) ON DELETE CASCADE,
            event_id TEXT NOT NULL REFERENCES weave_team_thread_events(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL,
            base_revision INTEGER NOT NULL DEFAULT 0,
            source_hash TEXT NOT NULL DEFAULT '',
            job_id TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL DEFAULT 'local',
            snapshot_json TEXT NOT NULL,
            inverse_json TEXT NOT NULL DEFAULT '{}',
            summary_json TEXT NOT NULL DEFAULT '{}',
            is_active INTEGER NOT NULL DEFAULT 0,
            protected INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            UNIQUE(event_id, revision)
          );
          CREATE INDEX IF NOT EXISTS team_board_snapshots_event_idx
            ON weave_team_board_snapshots(event_id, is_active DESC, revision DESC);
        `);
      }
      if (current < 59) {
        if (current > 0) migrateManagedPaths(this.db, this.filename);
        installSchemaComments(this.db);
      }
      if (current < 60) {
        const tempColumns = new Set(
          this.db.prepare('PRAGMA table_info(weave_temporary_chats)').all().map((row) => row.name),
        );
        if (tempColumns.size > 0 && !tempColumns.has('mounted_plugins_json')) {
          this.db.exec("ALTER TABLE weave_temporary_chats ADD COLUMN mounted_plugins_json TEXT NOT NULL DEFAULT '[]'");
        }
        installSchemaComments(this.db);
      }
      if (current < 61) {
        const hasTeamEvents = Boolean(
          this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'weave_team_thread_events'").get(),
        );
        if (hasTeamEvents) {
          this.db.exec(`
            UPDATE weave_team_thread_events
            SET payload_json = json_remove(payload_json, '$.readingSnapshots')
            WHERE payload_json LIKE '%"readingSnapshots"%'
              AND json_valid(payload_json) = 1
          `);
        }
      }
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    } finally {
      if (needsTableRebuild) this.db.exec('PRAGMA foreign_keys = ON');
    }
    if (needsTableRebuild) {
      const fkViolations = this.db.prepare('PRAGMA foreign_key_check').all();
      if (fkViolations.length > 0) {
        throw new Error(`计划表迁移外键校验失败：${JSON.stringify(fkViolations.slice(0, 5))}`);
      }
    }
  }

  async migrateSecureValuesAsync() {
    const mcpRows = this.db.prepare('SELECT name, env, headers FROM weave_mcp_servers').all();
    const updateMcp = this.db.prepare(
      'UPDATE weave_mcp_servers SET env = ?, headers = ? WHERE name = ?',
    );
    for (const row of mcpRows) {
      const rawEnv = json(row.env, {});
      const rawHeaders = json(row.headers, {});
      const env = isEncryptedEnvelope(rawEnv)
        ? row.env
        : await encodeSecretMapAsync(await decryptValueAsync(rawEnv));
      const headers = isEncryptedEnvelope(rawHeaders)
        ? row.headers
        : await encodeSecretMapAsync(await decryptValueAsync(rawHeaders));
      if (env !== row.env || headers !== row.headers) updateMcp.run(env, headers, row.name);
    }

    const credentialRows = this.db.prepare('SELECT provider_id, value FROM weave_credentials').all();
    const updateCredential = this.db.prepare(
      'UPDATE weave_credentials SET value = ?, updated_at = ? WHERE provider_id = ?',
    );
    for (const row of credentialRows) {
      const stored = json(row.value, undefined);
      if (isEncryptedEnvelope(stored)) continue;
      const plaintext = await decryptValueAsync(stored);
      if (plaintext === undefined) continue;
      updateCredential.run(encode(await encryptValueAsync(plaintext)), Date.now(), row.provider_id);
    }
  }

}

module.exports = {
  SCHEMA_VERSION,
  migrationsRepoPrototype: MigrationsRepo.prototype,
};
