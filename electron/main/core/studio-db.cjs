/**
 * Pi Studio 的应用数据库。
 *
 * Durable 自己使用 durable_* 表保存会话、任务和文档；这里保存 Studio 的
 * 配置与展示投影。两者位于同一个 SQLite 文件，但使用独立连接：
 * Durable 的异步存储需要自己的连接，Electron 的设置和窗口 API 则需要同步读取。
 * Durable 在独立线程提交事务，主线程等待写锁时它仍可提交并释放锁。
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { migrationBackupPath, organizeDatabaseBackups, pruneDatabaseBackups } = require('./database-backups.cjs');
const { studioDataDirectory } = require('./studio-paths.cjs');
const {
  decryptValue,
  decryptValueAsync,
  encryptValue,
  encryptValueAsync,
  isEncryptedEnvelope,
  secureStorageAsyncAvailable,
  SECURE_STORAGE_UNAVAILABLE,
} = require('../domains/secrets/secure-value.cjs');
const {
  normalizeThinkingLevels,
} = require('../domains/models/thinking-levels.cjs');

const { activeProjectIds, addDailyUsage, listUsageProjects, migrateUsageProjects, usageWorkspace } = require('../domains/usage/usage-projects.cjs');
const {
  DEFAULT_USD_TO_CNY_RATE,
  PRICING_STATUSES,
  normalizeCurrency,
  normalizeFxRate,
  normalizeModelPricingConfig,
  normalizeProviderBillingConfig,
} = require('../domains/usage/pricing-engine.cjs');

const DATABASE_NAME = 'pi-studio.sqlite';
const { migrateWorktreeLayouts } = require('../domains/git/worktree-layout-migration.cjs');
const { migrateInstalledPluginPanels } = require('../domains/extensions/installed-plugin-panels.cjs');
const SCHEMA_VERSION = 50;

// Uninstall stages the code directory before deleting its database row.
// Resolve the surviving parent so workspace aliases still revoke the same grant.
function extensionTrustPath(file) {
  const absolute = path.resolve(file);
  if (fs.existsSync(absolute)) return fs.realpathSync(absolute);
  const parent = path.dirname(absolute);
  return parent === absolute ? absolute : path.join(extensionTrustPath(parent), path.basename(absolute));
}
const USAGE_REQUEST_LEDGER_LIMIT = 8_192;
const USAGE_REQUEST_PRUNE_BATCH = 256;
const METRIC_REQUEST_HISTORY_LIMIT = 8;
const REQUEST_TRACE_HISTORY_LIMIT = 48;
const REQUEST_EVENTS_LIMIT = 50_000;
const REQUEST_EVENTS_PRUNE_BATCH = 256;
const REQUEST_EVENT_SOURCE_KINDS = new Set([
  'conversation',
  'temporary',
  'subagent',
  'plan',
  'compaction',
  'title',
  'other',
]);
const PRICING_STATUS_SET = new Set(PRICING_STATUSES);


const OWNERSHIP_ORIGINS = new Set(['plugin', 'user', 'builtin']);

function projectOwnership(row = {}) {
  const origin = OWNERSHIP_ORIGINS.has(row.origin) ? row.origin : 'user';
  const ownerPluginId = typeof row.owner_plugin_id === 'string'
    ? row.owner_plugin_id
    : (typeof row.ownerPluginId === 'string' ? row.ownerPluginId : '');
  return {
    ownerPluginId: ownerPluginId.trim(),
    origin,
    managed: Boolean(row.managed),
    userOverride: Boolean(row.user_override ?? row.userOverride),
  };
}

function resolveOwnership(input = {}, current) {
  const hasOrigin = OWNERSHIP_ORIGINS.has(input.origin);
  const hasOwner = typeof input.ownerPluginId === 'string';
  const hasManaged = input.managed === true || input.managed === false;
  const hasOverride = input.userOverride === true || input.userOverride === false;
  const origin = hasOrigin
    ? input.origin
    : (current?.origin && OWNERSHIP_ORIGINS.has(current.origin) ? current.origin : 'user');
  let ownerPluginId = hasOwner
    ? input.ownerPluginId.trim()
    : (current?.ownerPluginId || '');
  if (origin !== 'plugin') ownerPluginId = hasOwner ? ownerPluginId : '';
  const managed = hasManaged
    ? Boolean(input.managed)
    : (current ? Boolean(current.managed) : origin === 'plugin');
  const userOverride = hasOverride
    ? Boolean(input.userOverride)
    : Boolean(current?.userOverride);
  return {
    ownerPluginId: origin === 'plugin' ? ownerPluginId : '',
    origin,
    managed: origin === 'plugin' ? managed : false,
    userOverride,
  };
}


function encodeRequestTracePayload(trace) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(trace), 'utf8'), { level: 6 });
}

function decodeRequestTracePayload(raw) {
  if (raw === null || raw === undefined) return undefined;
  if (raw instanceof Uint8Array || Buffer.isBuffer(raw)) {
    const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    try {
      const text = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
        ? zlib.gunzipSync(buffer).toString('utf8')
        : buffer.toString('utf8');
      return json(text, undefined);
    } catch {
      return undefined;
    }
  }
  return json(raw, undefined);
}

/** Strip the heavy arrays, keep everything the trace header needs. */
function requestTraceSummary(trace) {
  const { messages, tools, ...rest } = trace;
  return {
    ...rest,
    snapshot: 'deferred',
    stats: {
      ...(trace.stats || {}),
      // The inspector still reports the size it will reveal.
      estimatedChars: trace.stats?.estimatedChars || 0,
    },
    toolCount: Array.isArray(tools) ? tools.length : 0,
    // Placement matches a trace to its user turn; the body is not shipped.
    userTimestamp: [...(Array.isArray(messages) ? messages : [])]
      .reverse()
      .find((message) => message?.role === 'user' && Number.isFinite(message.timestamp))?.timestamp,
  };
}

function json(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function encode(value) {
  return JSON.stringify(value ?? null);
}

function decodeSecretMap(value) {
  const decoded = decryptValueForRead(json(value, {}));
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return {};
  return Object.fromEntries(
    Object.entries(decoded)
      .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
  );
}

// Reading Studio metadata must remain available when the OS credential store
// is temporarily unavailable (for example while a development Electron
// process is starting). Keep encrypted values in SQLite untouched and expose
// an empty projection until safeStorage becomes available again. Writes still
// fail closed through encryptValue/encryptValueAsync.
function decryptValueForRead(value) {
  try {
    return decryptValue(value);
  } catch (error) {
    if (error?.code === SECURE_STORAGE_UNAVAILABLE) return undefined;
    throw error;
  }
}

async function decryptValueForReadAsync(value) {
  try {
    return await decryptValueAsync(value);
  } catch (error) {
    if (error?.code === SECURE_STORAGE_UNAVAILABLE) return undefined;
    throw error;
  }
}

function encodeSecretMap(value) {
  const normalized = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
      )
    : {};
  return encode(encryptValue(normalized));
}

async function decodeSecretMapAsync(value) {
  const decoded = await decryptValueAsync(json(value, {}));
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return {};
  return Object.fromEntries(
    Object.entries(decoded)
      .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
  );
}

async function encodeSecretMapAsync(value) {
  const normalized = value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([key, entry]) => typeof key === 'string' && typeof entry === 'string'),
      )
    : {};
  return encode(await encryptValueAsync(normalized));
}

function normalizeConversationRow(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    publicId: row.public_id,
    workspace: row.workspace,
    kind: row.kind,
    title: row.title,
    titleSource: row.title_source,
    goal: row.goal || '',
    pinned: Boolean(row.pinned),
    archived: Boolean(row.archived),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastDurationMs: row.last_duration_ms === null || row.last_duration_ms === undefined
      ? undefined
      : metricNumber(row.last_duration_ms),
    lastRequestId: row.last_request_id || '',
    lastError: row.last_error || '',
  };
}

function normalizeProviderRow(row) {
  if (!row) return undefined;
  const billing = normalizeProviderBillingConfig(row);
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    api: row.api,
    icon: row.icon || '',
    modelsUrl: row.models_url || '',
    quota: json(row.quota_config, null),
    mediaModels: json(row.media_models, { speech: [], image: [] }),
    billingMode: billing.billingMode,
    pricingMultiplier: billing.pricingMultiplier,
    pricingCurrency: billing.pricingCurrency,
    allowInferredPricing: billing.allowInferredPricing,
    builtin: Boolean(row.builtin),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeModelRow(row) {
  if (!row) return undefined;
  return {
    providerId: row.provider_id,
    modelId: row.model_id,
    name: row.name,
    api: row.api,
    contextWindow: row.context_window ?? undefined,
    maxTokens: row.max_tokens ?? undefined,
    supportsImages: Boolean(row.supports_images),
    reasoning: Boolean(row.reasoning),
    thinkingLevels: row.thinking_levels === null || row.thinking_levels === undefined
      ? undefined
      : normalizeThinkingLevels(json(row.thinking_levels, []), Boolean(row.reasoning)),
    metadataSource: row.metadata_source || 'legacy',
    pricing: normalizeModelPricingConfig(row.pricing_json),
    enabled: Boolean(row.enabled),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function tokenCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function usageCost(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function usageDay(value, at) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(Number.isFinite(at) ? at : Date.now());
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function normalizeUsageRow(row) {
  if (!row) return undefined;
  const input = tokenCount(row.input_tokens);
  const output = tokenCount(row.output_tokens);
  const cacheRead = tokenCount(row.cache_read_tokens);
  const cacheWrite = tokenCount(row.cache_write_tokens);
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: usageCost(row.cost),
    requests: tokenCount(row.requests),
  };
}

function metricNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function normalizeMetricRequestRow(row) {
  if (!row) return undefined;
  return {
    requestId: row.request_id,
    conversationId: row.conversation_id,
    startedAt: Number(row.started_at) || 0,
    finishedAt: Number(row.finished_at) || 0,
    status: row.status === 'failed' ? 'failed' : 'done',
    providerId: row.provider_id || 'unknown',
    modelId: row.model_id || 'unknown',
    tps: metricNumber(row.tps),
    ttftMs: row.ttft_ms === null ? undefined : metricNumber(row.ttft_ms),
    durationMs: metricNumber(row.duration_ms),
    input: tokenCount(row.input_tokens),
    output: tokenCount(row.output_tokens),
    cacheRead: tokenCount(row.cache_read_tokens),
    cacheWrite: tokenCount(row.cache_write_tokens),
    cost: usageCost(row.cost),
  };
}

function normalizeRequestEventRow(row) {
  if (!row) return undefined;
  const status = row.status === 'failed' ? 'failed' : 'done';
  const stopReason = typeof row.stop_reason === 'string' ? row.stop_reason : '';
  const outcome = status === 'failed' || stopReason === 'error'
    ? 'failed'
    : stopReason === 'aborted'
      ? 'aborted'
      : stopReason === 'length'
        ? 'length'
        : 'done';
  return {
    requestId: row.request_id,
    startedAt: Number(row.started_at) || 0,
    finishedAt: Number(row.finished_at) || 0,
    day: row.day || usageDay(undefined, Number(row.started_at) || 0),
    conversationId: row.conversation_id || '',
    conversationPublicId: row.conversation_public_id || '',
    conversationTitle: row.live_conversation_title || row.conversation_title || '',
    conversationExists: row.conversation_exists !== undefined
      ? Boolean(row.conversation_exists)
      : Boolean(row.conversation_public_id),
    workspace: row.workspace || '',
    sourceKind: REQUEST_EVENT_SOURCE_KINDS.has(row.source_kind) ? row.source_kind : 'conversation',
    providerId: row.provider_id || 'unknown',
    modelId: row.model_id || 'unknown',
    api: row.api || '',
    reasoning: row.reasoning || '',
    serviceTier: row.service_tier || '',
    status,
    stopReason,
    outcome,
    errorMessage: row.error_message || '',
    providerResponseId: row.provider_response_id || '',
    tps: metricNumber(row.tps),
    ttftMs: row.ttft_ms === null || row.ttft_ms === undefined ? null : metricNumber(row.ttft_ms),
    durationMs: metricNumber(row.duration_ms),
    inputTokens: tokenCount(row.input_tokens),
    outputTokens: tokenCount(row.output_tokens),
    cacheReadTokens: tokenCount(row.cache_read_tokens),
    cacheWriteTokens: tokenCount(row.cache_write_tokens),
    cacheWrite1hTokens: tokenCount(row.cache_write_1h_tokens),
    usageIncomplete: Boolean(row.usage_incomplete),
    costUsd: usageCost(row.cost_usd),
    costNative: usageCost(row.cost_native),
    costCurrency: normalizeCurrency(row.cost_currency, 'USD'),
    fxRateToUsd: Number.isFinite(Number(row.fx_rate_to_usd)) && Number(row.fx_rate_to_usd) > 0
      ? Number(row.fx_rate_to_usd)
      : 1,
    pricingStatus: PRICING_STATUS_SET.has(row.pricing_status) ? row.pricing_status : 'unpriced',
    costBreakdown: json(row.cost_breakdown_json, null),
    durableTaskId: row.durable_task_id || '',
    attempt: Number.isSafeInteger(Number(row.attempt)) && Number(row.attempt) > 0 ? Number(row.attempt) : 1,
    traceConversationKey: row.trace_conversation_key || '',
    traceRequestId: row.trace_request_id || '',
    hasTrace: Boolean(row.has_trace),
  };
}

function managedWorktreeRow(row) {
  if (!row) return undefined;
  return {
    id: row.id,
    parentConversationId: row.parent_conversation_id,
    childConversationId: row.child_conversation_id,
    name: row.name,
    workspace: row.workspace,
    repositoryRoot: row.repository_root,
    storageRoot: row.storage_root,
    path: row.path,
    baseCommit: row.base_commit,
    branchName: row.branch_name || '',
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at === null ? undefined : row.finished_at,
    error: row.error || '',
  };
}

class StudioDatabase {
  constructor(filename) {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    try { organizeDatabaseBackups(filename); }
    catch (error) { console.warn('[pi-studio] 旧备份归档未完成', error.message); }
    this.filename = filename;
    this.usageLedgerWrites = 0;
    this.requestEventWrites = 0;
    const isFreshDatabase = (() => {
      const stat = fs.statSync(filename, { throwIfNoEntry: false });
      return !stat || stat.size === 0;
    })();
    this.db = new DatabaseSync(filename, { timeout: 5_000 });
    // auto_vacuum must be configured before journal_mode=WAL initializes page 1.
    if (isFreshDatabase) {
      this.db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    }
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    // Durable storage shares this file with a 15s timeout; Studio writes must
    // wait at least as long so a long Durable commit does not fail them.
    this.db.exec('PRAGMA busy_timeout = 15000');
    const currentVersion = Number(this.db.prepare('PRAGMA user_version').get().user_version) || 0;
    const hasExistingSchema = Boolean(this.db.prepare(`
      SELECT 1 AS found FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      LIMIT 1
    `).get());
    try {
      if ((currentVersion > 0 || hasExistingSchema) && currentVersion < SCHEMA_VERSION) {
        this.migrationBackupPath = this.backupBeforeMigration(currentVersion);
      }
      this.migrate(currentVersion);
    } catch (error) {
      try { this.db.close(); } catch { /* preserve the migration/snapshot error */ }
      throw error;
    }
    try { pruneDatabaseBackups(filename); }
    catch (error) { console.warn('[pi-studio] 过期迁移备份清理未完成', error.message); }
    try { this.reclaimIdleDatabaseSpace(); }
    catch (error) { console.warn('[pi-studio] 数据库空闲页回收未完成', error.message); }
  }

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
    const needsTableRebuild = current > 0 && current < 39;
    if (needsTableRebuild) this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.transaction(() => {
        this.db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS workspaces (
          cwd TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          hidden INTEGER NOT NULL DEFAULT 0,
          position INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS team_bots (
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

        CREATE TABLE IF NOT EXISTS team_squads (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          member_specs_json TEXT NOT NULL DEFAULT '[]',
          builtin INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS team_bot_templates (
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

        CREATE TABLE IF NOT EXISTS team_rooms (
          id TEXT PRIMARY KEY,
          workspace TEXT NOT NULL REFERENCES workspaces(cwd) ON DELETE CASCADE,
          name TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'channel' CHECK(kind IN ('general', 'channel', 'feature')),
          lead_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
          squad_id TEXT REFERENCES team_squads(id) ON DELETE SET NULL,
          archived INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS team_rooms_workspace_idx ON team_rooms(workspace);

        CREATE TABLE IF NOT EXISTS team_board_tasks (
          id TEXT PRIMARY KEY,
          seq_no INTEGER NOT NULL,
          workspace TEXT NOT NULL REFERENCES workspaces(cwd) ON DELETE CASCADE,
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
          assignee_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
          reviewer_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
          conversation_id TEXT NOT NULL DEFAULT '',
          engine_session_id TEXT NOT NULL DEFAULT '',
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
          bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
          conversation_id TEXT NOT NULL DEFAULT '',
          engine_id TEXT NOT NULL DEFAULT 'pi-studio',
          engine_session_id TEXT NOT NULL DEFAULT '',
          transcript_json TEXT NOT NULL DEFAULT '[]',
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
          sender_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
          target_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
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

        CREATE TABLE IF NOT EXISTS review_annotations (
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
          ON review_annotations(scope_kind, scope_id, status, created_at);

        CREATE TABLE IF NOT EXISTS plans (
          id TEXT PRIMARY KEY,
          project_cwd TEXT REFERENCES workspaces(cwd) ON DELETE SET NULL,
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
        CREATE INDEX IF NOT EXISTS plans_due_idx ON plans(next_at) WHERE status = 'active';
        CREATE TABLE IF NOT EXISTS plan_runs (
          id TEXT PRIMARY KEY,
          plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL,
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
        CREATE UNIQUE INDEX IF NOT EXISTS plan_runs_active_idx ON plan_runs(plan_id) WHERE status IN ('queued','running');
        CREATE INDEX IF NOT EXISTS plan_runs_queue_idx ON plan_runs(status, queued_at);
        CREATE INDEX IF NOT EXISTS plan_runs_history_idx ON plan_runs(queued_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS plan_runs_plan_history_idx ON plan_runs(plan_id, queued_at DESC, id DESC);
        CREATE TABLE IF NOT EXISTS plan_run_actions (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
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
        CREATE INDEX IF NOT EXISTS plan_run_actions_run_idx ON plan_run_actions(run_id, created_at);
        CREATE INDEX IF NOT EXISTS plan_run_actions_call_idx ON plan_run_actions(run_id, tool_call_id);
        CREATE INDEX IF NOT EXISTS plan_run_actions_created_idx ON plan_run_actions(created_at);

        CREATE TABLE IF NOT EXISTS team_room_bots (
          room_id TEXT NOT NULL REFERENCES team_rooms(id) ON DELETE CASCADE,
          bot_id TEXT NOT NULL REFERENCES team_bots(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          PRIMARY KEY (room_id, bot_id)
        );

        CREATE TABLE IF NOT EXISTS conversations (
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
          ON conversations(workspace, archived, pinned, updated_at DESC);

        CREATE TABLE IF NOT EXISTS temporary_chats (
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
          ON temporary_chats(updated_at DESC, id);

        CREATE TABLE IF NOT EXISTS model_providers (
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

        CREATE TABLE IF NOT EXISTS model_catalog (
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
          FOREIGN KEY (provider_id) REFERENCES model_providers(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS model_catalog_enabled_idx
          ON model_catalog(enabled, provider_id);

        CREATE TABLE IF NOT EXISTS credentials (
          provider_id TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS secret_values (
          name TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mcp_oauth_states (
          server_url TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS studio_asset_pending (
          entry_id INTEGER PRIMARY KEY, historical INTEGER NOT NULL, retry_after INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS studio_conversation_file_cleanup (
          conversation_id INTEGER PRIMARY KEY,
          public_id TEXT NOT NULL,
          attachment_owner TEXT
        );
        CREATE INDEX IF NOT EXISTS studio_asset_pending_order ON studio_asset_pending(historical, entry_id);

        CREATE TABLE IF NOT EXISTS managed_worktrees (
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
          ON managed_worktrees(status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS managed_worktrees_parent_idx
          ON managed_worktrees(parent_conversation_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS skill_sources (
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

        CREATE TABLE IF NOT EXISTS skill_installations (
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
          ON skill_installations(source_id, listing_id);

        CREATE TABLE IF NOT EXISTS turn_diffs (
          conversation_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (conversation_id, at)
        );
        CREATE INDEX IF NOT EXISTS turn_diffs_conversation_idx
          ON turn_diffs(conversation_id, at DESC);

        CREATE TABLE IF NOT EXISTS studio_extensions (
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
          ON studio_extensions(enabled, scope, name);

        CREATE TABLE IF NOT EXISTS mcp_servers (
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

        CREATE TABLE IF NOT EXISTS studio_plugins (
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
          ON studio_plugins(enabled, name);

        CREATE TABLE IF NOT EXISTS project_resource_trust (
          workspace TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('skill', 'mcp')),
          resource_path TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          trusted INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (workspace, kind, resource_path)
        );

        CREATE TABLE IF NOT EXISTS usage_request_ledger (
          request_id TEXT PRIMARY KEY,
          recorded_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS usage_request_ledger_time_idx
          ON usage_request_ledger(recorded_at DESC);

        CREATE TABLE IF NOT EXISTS conversation_metric_requests (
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
          ON conversation_metric_requests(conversation_id, finished_at DESC);

        CREATE TABLE IF NOT EXISTS conversation_request_traces (
          conversation_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (conversation_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS conversation_request_traces_conversation_idx
          ON conversation_request_traces(conversation_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS request_events (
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
          ON request_events(finished_at DESC, request_id DESC);
        CREATE INDEX IF NOT EXISTS request_events_conversation_idx
          ON request_events(conversation_public_id, finished_at DESC);
        CREATE INDEX IF NOT EXISTS request_events_model_idx
          ON request_events(provider_id, model_id, finished_at DESC);
        CREATE INDEX IF NOT EXISTS request_events_day_idx
          ON request_events(day, finished_at DESC);
        CREATE INDEX IF NOT EXISTS request_events_task_idx
          ON request_events(conversation_public_id, durable_task_id)
          WHERE durable_task_id <> '';
      `);

      const conversationColumns = new Set(
        this.db.prepare('PRAGMA table_info(conversations)').all().map((row) => row.name),
      );
      if (!conversationColumns.has('public_id')) {
        this.db.exec('ALTER TABLE conversations ADD COLUMN public_id TEXT');
      }
      if (!conversationColumns.has('last_duration_ms')) {
        this.db.exec('ALTER TABLE conversations ADD COLUMN last_duration_ms INTEGER');
        this.db.exec(`
          UPDATE conversations
          SET last_duration_ms = (
            SELECT CAST(ROUND(metric.duration_ms) AS INTEGER)
            FROM conversation_metric_requests AS metric
            WHERE metric.conversation_id = conversations.id
              OR metric.conversation_id = conversations.public_id
            ORDER BY metric.finished_at DESC, metric.request_id DESC
            LIMIT 1
          )
          WHERE last_duration_ms IS NULL
        `);
      }
      const conversationIds = this.db.prepare(
        'SELECT id, public_id FROM conversations ORDER BY id',
      ).all();
      const setPublicId = this.db.prepare(
        'UPDATE conversations SET public_id = ? WHERE id = ?',
      );
      for (const row of conversationIds) {
        if (typeof row.public_id !== 'string' || !row.public_id.trim()) {
          row.public_id = randomUUID();
          setPublicId.run(row.public_id, row.id);
        }
      }
      this.db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS conversations_public_id_idx
          ON conversations(public_id);
      `);

      // Older development builds keyed turn diffs and session permissions by
      // Durable's internal numeric conversation ID. Preserve them while moving
      // every renderer-facing key to the stable public UUID.
      const moveTurnDiff = this.db.prepare(`
        INSERT OR IGNORE INTO turn_diffs(conversation_id, at, payload)
        SELECT ?, at, payload FROM turn_diffs WHERE conversation_id = ?
      `);
      const deleteOldTurnDiffs = this.db.prepare(
        'DELETE FROM turn_diffs WHERE conversation_id = ?',
      );
      for (const row of conversationIds) {
        if (!row.public_id || row.public_id === row.id) continue;
        moveTurnDiff.run(row.public_id, row.id);
        deleteOldTurnDiffs.run(row.id);
      }
      if (this.hasDurableConversations()) {
        this.db.exec(`
          DELETE FROM turn_diffs AS diff
          WHERE NOT EXISTS (
            SELECT 1 FROM conversations
            WHERE id = diff.conversation_id OR public_id = diff.conversation_id
          ) AND NOT EXISTS (
            SELECT 1 FROM durable_conversations
            WHERE id = CAST(diff.conversation_id AS INTEGER) AND CAST(id AS TEXT) = diff.conversation_id
          )
        `);
      }
      const policyRow = this.db.prepare(
        "SELECT value FROM settings WHERE key = 'studio.permissions.policy'",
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
            'UPDATE settings SET value = ?, updated_at = ? WHERE key = ?',
          ).run(encode(policy), Date.now(), 'studio.permissions.policy');
        }
      }

      // v2 databases already have mcp_servers. Add new columns without
      // rebuilding the table, and migrate plaintext env maps exactly once.
      const columns = new Set(
        this.db.prepare('PRAGMA table_info(mcp_servers)').all().map((row) => row.name),
      );
      const addColumn = (name, definition) => {
        if (!columns.has(name)) this.db.exec(`ALTER TABLE mcp_servers ADD COLUMN ${name} ${definition}`);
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
        this.db.prepare('PRAGMA table_info(studio_extensions)').all().map((row) => row.name),
      );
      if (!extensionColumns.has('content_hash')) {
        this.db.exec("ALTER TABLE studio_extensions ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''");
        // Trust created by older schemas was not bound to extension code. Project
        // extensions must be reviewed again before the host can load them.
        this.db.exec("UPDATE studio_extensions SET trusted = 0 WHERE scope = 'project'");
      }
      const addExtensionColumn = (name, definition) => {
        if (!extensionColumns.has(name)) {
          this.db.exec(`ALTER TABLE studio_extensions ADD COLUMN ${name} ${definition}`);
          extensionColumns.add(name);
        }
      };
      addExtensionColumn('owner_plugin_id', "TEXT NOT NULL DEFAULT ''");
      addExtensionColumn('origin', "TEXT NOT NULL DEFAULT 'user'");
      addExtensionColumn('managed', 'INTEGER NOT NULL DEFAULT 0');
      addExtensionColumn('user_override', 'INTEGER NOT NULL DEFAULT 0');
      this.db.exec(`CREATE TABLE IF NOT EXISTS studio_extension_trust (
        extension_id TEXT NOT NULL, workspace TEXT NOT NULL, manifest_path TEXT NOT NULL, content_hash TEXT NOT NULL,
        grant_source TEXT NOT NULL, granted_at INTEGER NOT NULL,
        PRIMARY KEY (extension_id, workspace)
      )`);
      if (current < 36) {
        this.db.exec(`UPDATE studio_extensions SET trusted = 0
          WHERE scope != 'builtin' AND json_valid(manifest) AND json_extract(manifest, '$.runtime.durableEntry') != ''
          AND NOT EXISTS (SELECT 1 FROM studio_extension_trust WHERE extension_id = studio_extensions.id)`);
      }
      // Builtin-scoped rows are product-owned, not marketplace plugins.
      this.db.exec("UPDATE studio_extensions SET origin = 'builtin' WHERE scope = 'builtin' AND (origin = '' OR origin = 'user')");

      const skillInstallColumns = new Set(
        this.db.prepare('PRAGMA table_info(skill_installations)').all().map((row) => row.name),
      );
      const addSkillInstallColumn = (name, definition) => {
        if (!skillInstallColumns.has(name)) {
          this.db.exec(`ALTER TABLE skill_installations ADD COLUMN ${name} ${definition}`);
          skillInstallColumns.add(name);
        }
      };
      addSkillInstallColumn('owner_plugin_id', "TEXT NOT NULL DEFAULT ''");
      addSkillInstallColumn('origin', "TEXT NOT NULL DEFAULT 'user'");
      addSkillInstallColumn('managed', 'INTEGER NOT NULL DEFAULT 0');
      addSkillInstallColumn('user_override', 'INTEGER NOT NULL DEFAULT 0');

      const modelColumns = new Set(
        this.db.prepare('PRAGMA table_info(model_catalog)').all().map((row) => row.name),
      );
      if (!modelColumns.has('thinking_levels')) {
        this.db.exec('ALTER TABLE model_catalog ADD COLUMN thinking_levels TEXT');
      }
      if (!modelColumns.has('metadata_source')) {
        this.db.exec("ALTER TABLE model_catalog ADD COLUMN metadata_source TEXT NOT NULL DEFAULT 'legacy'");
      }
      if (!this.db.prepare('PRAGMA table_info(workspaces)').all().some(row => row.name === 'worktree_info')) {
        this.db.exec('ALTER TABLE workspaces ADD COLUMN worktree_info TEXT');
      }
      if (!this.db.prepare('PRAGMA table_info(managed_worktrees)').all().some(row => row.name === 'storage_root')) {
        this.db.exec("ALTER TABLE managed_worktrees ADD COLUMN storage_root TEXT NOT NULL DEFAULT ''");
      }
      if (current < 19 && !this.db.prepare('PRAGMA table_info(model_providers)').all().some(row => row.name === 'quota_config')) {
        this.db.exec('ALTER TABLE model_providers ADD COLUMN quota_config TEXT');
      }
      if (current < 23 && !this.db.prepare('PRAGMA table_info(model_providers)').all().some(row => row.name === 'media_models')) {
        this.db.exec('ALTER TABLE model_providers ADD COLUMN media_models TEXT');
      }

      const legacyUsageRequests = this.db.prepare(`
        SELECT 1 AS found FROM sqlite_master
        WHERE type = 'table' AND name = 'usage_requests'
      `).get();
      if (legacyUsageRequests) {
        this.db.exec(`
          INSERT OR IGNORE INTO usage_request_ledger(request_id, recorded_at)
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
          CREATE TABLE IF NOT EXISTS conversation_metric_ledger (
            request_id TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL,
            tokens INTEGER NOT NULL,
            cost REAL NOT NULL
          );
          CREATE INDEX IF NOT EXISTS conversation_metric_ledger_conversation_idx
            ON conversation_metric_ledger(conversation_id);
          INSERT OR IGNORE INTO conversation_metric_ledger
            SELECT request_id, conversation_id,
              input_tokens + output_tokens + cache_read_tokens + cache_write_tokens, cost
            FROM conversation_metric_requests;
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
          INSERT INTO skill_sources_v18 SELECT * FROM skill_sources;
          DROP TABLE skill_sources;
          ALTER TABLE skill_sources_v18 RENAME TO skill_sources;
        `);
      }

      const secretRows = this.db.prepare('SELECT name, env, headers FROM mcp_servers').all();
      const updateSecrets = this.db.prepare(
        'UPDATE mcp_servers SET env = ?, headers = ? WHERE name = ?',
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
        'SELECT provider_id, value FROM credentials',
      ).all();
      const updateCredential = this.db.prepare(
        'UPDATE credentials SET value = ?, updated_at = ? WHERE provider_id = ?',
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
        CREATE TABLE IF NOT EXISTS session_layouts (
          owner TEXT NOT NULL, surface TEXT NOT NULL, layout TEXT NOT NULL,
          PRIMARY KEY (owner, surface)
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS conversation_layout_cleanup AFTER DELETE ON conversations BEGIN
          DELETE FROM session_layouts WHERE owner = 'conversation:' || OLD.public_id;
        END;
        CREATE TABLE IF NOT EXISTS deleted_temporary_layouts (id TEXT PRIMARY KEY) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS temporary_layout_cleanup AFTER DELETE ON temporary_chats BEGIN
          INSERT OR IGNORE INTO deleted_temporary_layouts VALUES (OLD.id);
          DELETE FROM session_layouts WHERE owner = 'temporary:' || OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS temporary_layout_create AFTER INSERT ON temporary_chats BEGIN
          DELETE FROM deleted_temporary_layouts WHERE id = NEW.id;
        END;
        CREATE TRIGGER IF NOT EXISTS room_layout_cleanup AFTER DELETE ON team_rooms BEGIN
          DELETE FROM session_layouts WHERE owner = 'room:' || OLD.id;
        END;
      `);
      if (current < 32) migrateWorktreeLayouts(this);
      if (current < 33) migrateInstalledPluginPanels(this.db);
      if (current < 34) {
        this.db.exec(`
          INSERT OR IGNORE INTO session_layouts (owner, surface, layout)
          SELECT 'conversation:' || c.public_id, 'inspector', json_object(
            'mode', CASE WHEN json_extract(l.layout, '$.panelCollapsed') THEN 'hidden' ELSE 'expanded' END,
            'tab', json_extract(l.layout, '$.inspector'),
            'progressPage', json_extract(l.layout, '$.progressPage'),
            'childKey', json_extract(l.layout, '$.childKey'))
          FROM session_layouts l JOIN conversations c ON c.public_id = json_extract(l.layout, '$.lastConversationId')
          WHERE l.surface = 'center' AND l.owner GLOB 'worktree:*'
            AND json_extract(l.layout, '$.inspector') IN ('progress', 'trace', 'subagents');
          UPDATE session_layouts SET layout = json_remove(layout, '$.inspector', '$.progressPage', '$.childKey')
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
          this.db.prepare('PRAGMA table_info(plans)').all().map((row) => row.name),
        );
        if (!planCols.has('project_cwd')) {
          const oldPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plans').get().count);
          const oldRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plan_runs').get().count);
          this.db.exec(`
            CREATE TABLE plans_v35 (
              id TEXT PRIMARY KEY,
              project_cwd TEXT REFERENCES workspaces(cwd) ON DELETE SET NULL,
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
              CASE WHEN EXISTS (SELECT 1 FROM workspaces w WHERE w.cwd = p.workspace) THEN p.workspace ELSE NULL END,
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
            FROM plans p;

            CREATE TABLE plan_runs_v35 (
              id TEXT PRIMARY KEY,
              plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL,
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
            FROM plan_runs r;
          `);
          const newPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plans_v35').get().count);
          const newRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plan_runs_v35').get().count);
          if (newPlansCount !== oldPlansCount || newRunsCount !== oldRunsCount) {
            throw new Error(`计划表 v35 迁移行数不一致：plans ${oldPlansCount}->${newPlansCount}, plan_runs ${oldRunsCount}->${newRunsCount}`);
          }
          this.db.exec(`
            DROP TABLE plan_runs;
            DROP TABLE plans;
            ALTER TABLE plans_v35 RENAME TO plans;
            ALTER TABLE plan_runs_v35 RENAME TO plan_runs;
            CREATE INDEX IF NOT EXISTS plans_due_idx ON plans(next_at) WHERE status = 'active';
            CREATE INDEX IF NOT EXISTS plans_project_idx ON plans(project_cwd);
            CREATE UNIQUE INDEX IF NOT EXISTS plan_runs_active_idx ON plan_runs(plan_id) WHERE status IN ('queued','running');
            CREATE INDEX IF NOT EXISTS plan_runs_queue_idx ON plan_runs(status, queued_at);
            CREATE INDEX IF NOT EXISTS plan_runs_history_idx ON plan_runs(queued_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS plan_runs_plan_history_idx ON plan_runs(plan_id, queued_at DESC, id DESC);
          `);
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS plans_project_idx ON plans(project_cwd)');
      }
      if (current < 39) {
        const runCols = new Set(
          this.db.prepare('PRAGMA table_info(plan_runs)').all().map((row) => row.name),
        );
        if (!runCols.has('needs_review_lock')) {
          const oldRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plan_runs').get().count);
          const hasPolicyBlocked = runCols.has('policy_blocked_count');
          this.db.exec(`
            CREATE TABLE plan_runs_v36 (
              id TEXT PRIMARY KEY,
              plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL,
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
            FROM plan_runs;
          `);
          const newRunsCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plan_runs_v36').get().count);
          if (newRunsCount !== oldRunsCount) {
            throw new Error(`计划表 v36 迁移行数不一致：plan_runs ${oldRunsCount}->${newRunsCount}`);
          }
          this.db.exec(`
            DROP TABLE plan_runs;
            ALTER TABLE plan_runs_v36 RENAME TO plan_runs;
            CREATE UNIQUE INDEX IF NOT EXISTS plan_runs_active_idx ON plan_runs(plan_id) WHERE status IN ('queued','running');
            CREATE INDEX IF NOT EXISTS plan_runs_queue_idx ON plan_runs(status, queued_at);
            CREATE INDEX IF NOT EXISTS plan_runs_history_idx ON plan_runs(queued_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS plan_runs_plan_history_idx ON plan_runs(plan_id, queued_at DESC, id DESC);
          `);
        }
        const actionCols = new Set(
          this.db.prepare('PRAGMA table_info(plan_run_actions)').all().map((row) => row.name),
        );
        if (!actionCols.has('conversation_id')) {
          this.db.exec("ALTER TABLE plan_run_actions ADD COLUMN conversation_id TEXT NOT NULL DEFAULT ''");
        }
        if (!actionCols.has('settlement_interrupted')) {
          this.db.exec('ALTER TABLE plan_run_actions ADD COLUMN settlement_interrupted INTEGER NOT NULL DEFAULT 0');
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS plan_run_actions_call_idx ON plan_run_actions(run_id, tool_call_id)');
      }
      if (current < 39) {
        const planCols = new Set(
          this.db.prepare('PRAGMA table_info(plans)').all().map((row) => row.name),
        );
        if (!planCols.has('risk_ack_fingerprint')) {
          const oldPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plans').get().count);
          this.db.exec(`
            CREATE TABLE plans_v37 (
              id TEXT PRIMARY KEY,
              project_cwd TEXT REFERENCES workspaces(cwd) ON DELETE SET NULL,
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
            FROM plans;
          `);
          const newPlansCount = Number(this.db.prepare('SELECT COUNT(*) AS count FROM plans_v37').get().count);
          if (newPlansCount !== oldPlansCount) {
            throw new Error(`计划表 v37 迁移行数不一致：plans ${oldPlansCount}->${newPlansCount}`);
          }
          this.db.exec(`
            DROP TABLE plans;
            ALTER TABLE plans_v37 RENAME TO plans;
            CREATE INDEX IF NOT EXISTS plans_due_idx ON plans(next_at) WHERE status = 'active';
            CREATE INDEX IF NOT EXISTS plans_project_idx ON plans(project_cwd);
          `);
        }
      }
      if (current < 39) {
        const runCols = new Set(
          this.db.prepare('PRAGMA table_info(plan_runs)').all().map((row) => row.name),
        );
        if (!runCols.has('policy_blocked_count')) {
          this.db.exec('ALTER TABLE plan_runs ADD COLUMN policy_blocked_count INTEGER NOT NULL DEFAULT 0');
        }
        const actionCols = new Set(
          this.db.prepare('PRAGMA table_info(plan_run_actions)').all().map((row) => row.name),
        );
        if (!actionCols.has('target')) {
          this.db.exec("ALTER TABLE plan_run_actions ADD COLUMN target TEXT NOT NULL DEFAULT ''");
        }
        this.db.exec('CREATE INDEX IF NOT EXISTS plan_run_actions_created_idx ON plan_run_actions(created_at)');
      }
      const providerBillingColumns = new Set(
        this.db.prepare('PRAGMA table_info(model_providers)').all().map((row) => row.name),
      );
      if (!providerBillingColumns.has('billing_mode')) {
        this.db.exec("ALTER TABLE model_providers ADD COLUMN billing_mode TEXT NOT NULL DEFAULT 'auto'");
      }
      if (!providerBillingColumns.has('pricing_multiplier')) {
        this.db.exec('ALTER TABLE model_providers ADD COLUMN pricing_multiplier REAL NOT NULL DEFAULT 1.0');
      }
      if (!providerBillingColumns.has('pricing_currency')) {
        this.db.exec("ALTER TABLE model_providers ADD COLUMN pricing_currency TEXT NOT NULL DEFAULT ''");
      }
      if (!providerBillingColumns.has('allow_inferred_pricing')) {
        this.db.exec('ALTER TABLE model_providers ADD COLUMN allow_inferred_pricing INTEGER NOT NULL DEFAULT 1');
      }
      const modelPricingColumns = new Set(
        this.db.prepare('PRAGMA table_info(model_catalog)').all().map((row) => row.name),
      );
      if (!modelPricingColumns.has('pricing_json')) {
        this.db.exec("ALTER TABLE model_catalog ADD COLUMN pricing_json TEXT NOT NULL DEFAULT ''");
      }
      if (current < 38) {
        this.db.exec(`
          INSERT OR IGNORE INTO request_events(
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
          FROM conversation_metric_requests m
          LEFT JOIN conversations c
            ON c.id = m.conversation_id OR c.public_id = m.conversation_id;
        `);
      }
      if (current < 40) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS remote_hosts (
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
          CREATE INDEX IF NOT EXISTS idx_remote_hosts_group ON remote_hosts(group_name, name);

          CREATE TABLE IF NOT EXISTS remote_host_secrets (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            value TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_host_secrets_host ON remote_host_secrets(host_id);
        `);
      }
      if (current < 41) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS remote_tunnels (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            local_host TEXT NOT NULL DEFAULT '127.0.0.1',
            local_port INTEGER NOT NULL,
            remote_host TEXT NOT NULL DEFAULT '127.0.0.1',
            remote_port INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_tunnels_host ON remote_tunnels(host_id);
        `);
      }
      if (current < 42) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS remote_workspaces (
            id TEXT PRIMARY KEY,
            host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            remote_path TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            UNIQUE(host_id, remote_path)
          );
          CREATE INDEX IF NOT EXISTS idx_remote_workspaces_host ON remote_workspaces(host_id);
        `);
      }
      if (current < 43) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS remote_host_ownership (
            host_id TEXT PRIMARY KEY REFERENCES remote_hosts(id) ON DELETE CASCADE,
            home_instance_id TEXT NOT NULL,
            owner_generation INTEGER NOT NULL DEFAULT 1,
            claimed_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS team_tasks (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            parent_task_id TEXT REFERENCES team_tasks(id) ON DELETE SET NULL,
            nesting_depth INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'pending',
            consecutive_failures INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_team_tasks_status ON team_tasks(status, updated_at DESC);

          CREATE TABLE IF NOT EXISTS team_dispatches (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL REFERENCES team_tasks(id) ON DELETE CASCADE,
            host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE CASCADE,
            workspace_id TEXT,
            driver TEXT NOT NULL DEFAULT 'custom',
            consumer_generation INTEGER NOT NULL DEFAULT 1,
            status TEXT NOT NULL DEFAULT 'queued',
            fenced_at INTEGER,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_team_dispatches_task ON team_dispatches(task_id, consumer_generation DESC);
          CREATE INDEX IF NOT EXISTS idx_team_dispatches_host ON team_dispatches(host_id, status);

          CREATE TABLE IF NOT EXISTS remote_placements (
            request_key TEXT PRIMARY KEY,
            dispatch_id TEXT NOT NULL REFERENCES team_dispatches(id) ON DELETE CASCADE,
            host_id TEXT NOT NULL REFERENCES remote_hosts(id) ON DELETE CASCADE,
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
          CREATE INDEX IF NOT EXISTS idx_remote_placements_host_state ON remote_placements(host_id, state);
          CREATE INDEX IF NOT EXISTS idx_remote_placements_dispatch ON remote_placements(dispatch_id);

          CREATE TABLE IF NOT EXISTS team_messages (
            id TEXT PRIMARY KEY,
            request_key TEXT NOT NULL REFERENCES remote_placements(request_key) ON DELETE CASCADE,
            seq INTEGER NOT NULL,
            direction TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'text',
            payload_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'queued',
            created_at INTEGER NOT NULL,
            delivered_at INTEGER,
            UNIQUE(request_key, seq)
          );
          CREATE INDEX IF NOT EXISTS idx_team_messages_request ON team_messages(request_key, seq);
        `);
      }
      if (currentVersion < 44) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS remote_control_settings (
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

          CREATE TABLE IF NOT EXISTS remote_control_secrets (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE IF NOT EXISTS remote_devices (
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
          CREATE INDEX IF NOT EXISTS idx_remote_devices_status ON remote_devices(status, last_seen_at DESC);

          CREATE TABLE IF NOT EXISTS remote_routes (
            route_id TEXT PRIMARY KEY,
            device_id TEXT NOT NULL DEFAULT '',
            dev_tok_hash TEXT NOT NULL,
            host_tok_hash TEXT NOT NULL,
            state TEXT NOT NULL DEFAULT 'pending_pair',
            host_tok_ref TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_remote_routes_state ON remote_routes(state);

          CREATE TABLE IF NOT EXISTS remote_submit_idempotency (
            device_id TEXT NOT NULL,
            client_request_id TEXT NOT NULL,
            conversation_id TEXT NOT NULL,
            result_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (device_id, client_request_id)
          );
          CREATE INDEX IF NOT EXISTS idx_remote_submit_idem_created ON remote_submit_idempotency(created_at);

          CREATE TABLE IF NOT EXISTS remote_audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts INTEGER NOT NULL,
            event TEXT NOT NULL,
            device_id TEXT NOT NULL DEFAULT '',
            detail_json TEXT NOT NULL DEFAULT '{}'
          );
          CREATE INDEX IF NOT EXISTS idx_remote_audit_ts ON remote_audit(ts DESC);
        `);
      }
      if (current < 45) {
        const tempColumns = new Set(
          this.db.prepare('PRAGMA table_info(temporary_chats)').all().map((row) => row.name),
        );
        if (!tempColumns.has('title_source')) {
          this.db.exec("ALTER TABLE temporary_chats ADD COLUMN title_source TEXT NOT NULL DEFAULT 'auto'");
        }
        if (!tempColumns.has('archived')) {
          this.db.exec('ALTER TABLE temporary_chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
        }
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS temporary_chats_archived_updated_idx
            ON temporary_chats(archived, updated_at DESC, id);
        `);
      }
      if (current < 46) {
        const botColumns = new Set(
          this.db.prepare('PRAGMA table_info(team_bots)').all().map((row) => row.name),
        );
        const addBotColumn = (name, ddl) => {
          if (!botColumns.has(name)) this.db.exec(`ALTER TABLE team_bots ADD COLUMN ${ddl}`);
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
          if (!roomColumns.has(name)) this.db.exec(`ALTER TABLE team_rooms ADD COLUMN ${ddl}`);
        };
        addRoomColumn('kind', "kind TEXT NOT NULL DEFAULT 'channel'");
        addRoomColumn('lead_bot_id', 'lead_bot_id TEXT');
        addRoomColumn('squad_id', 'squad_id TEXT');
        addRoomColumn('archived', 'archived INTEGER NOT NULL DEFAULT 0');
        addRoomColumn('created_at', 'created_at INTEGER NOT NULL DEFAULT 0');
        addRoomColumn('updated_at', 'updated_at INTEGER NOT NULL DEFAULT 0');

        const wtColumns = new Set(
          this.db.prepare('PRAGMA table_info(managed_worktrees)').all().map((row) => row.name),
        );
        if (!wtColumns.has('branch_name')) {
          this.db.exec("ALTER TABLE managed_worktrees ADD COLUMN branch_name TEXT NOT NULL DEFAULT ''");
        }

        this.db.exec(`
          CREATE TABLE IF NOT EXISTS team_squads (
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
            workspace TEXT NOT NULL REFERENCES workspaces(cwd) ON DELETE CASCADE,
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
            assignee_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
            reviewer_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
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
            bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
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
            sender_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
            target_bot_id TEXT REFERENCES team_bots(id) ON DELETE SET NULL,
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

          CREATE TABLE IF NOT EXISTS review_annotations (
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
            ON review_annotations(scope_kind, scope_id, status, created_at);
        `);
      }
      if (current < 47) {
        const ensureColumns = (table, cols) => {
          const existing = new Set(
            this.db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name),
          );
          for (const [name, ddl] of cols) {
            if (!existing.has(name)) {
              this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
            }
          }
        };
        ensureColumns('team_bots', [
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
          CREATE TABLE IF NOT EXISTS team_bot_templates (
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
          CREATE TABLE IF NOT EXISTS speech_settings (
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

          CREATE TABLE IF NOT EXISTS speech_vocabulary (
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
            ON speech_vocabulary(scope_type, workspace_path);

          CREATE TABLE IF NOT EXISTS speech_local_models (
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
          UPDATE conversations
          SET last_duration_ms = (
            SELECT CAST(ROUND(metric.duration_ms) AS INTEGER)
            FROM conversation_metric_requests AS metric
            WHERE (metric.conversation_id = conversations.id
                OR metric.conversation_id = conversations.public_id)
              AND metric.duration_ms >= 1000
            ORDER BY metric.finished_at DESC, metric.request_id DESC
            LIMIT 1
          )
          WHERE last_duration_ms IS NOT NULL AND last_duration_ms < 1000
        `);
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
    const mcpRows = this.db.prepare('SELECT name, env, headers FROM mcp_servers').all();
    const updateMcp = this.db.prepare(
      'UPDATE mcp_servers SET env = ?, headers = ? WHERE name = ?',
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

    const credentialRows = this.db.prepare('SELECT provider_id, value FROM credentials').all();
    const updateCredential = this.db.prepare(
      'UPDATE credentials SET value = ?, updated_at = ? WHERE provider_id = ?',
    );
    for (const row of credentialRows) {
      const stored = json(row.value, undefined);
      if (isEncryptedEnvelope(stored)) continue;
      const plaintext = await decryptValueAsync(stored);
      if (plaintext === undefined) continue;
      updateCredential.run(encode(await encryptValueAsync(plaintext)), Date.now(), row.provider_id);
    }
  }

  transaction(callback, { deferred = false } = {}) {
    this.db.exec(deferred ? 'BEGIN DEFERRED' : 'BEGIN IMMEDIATE');
    try {
      const value = callback();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The callback error remains the useful diagnostic.
      }
      throw error;
    }
  }

  /**
   * Request ids are needed only long enough to suppress a Durable replay. The
   * durable analytics remain as one row per local day and model.
   */
  pruneUsageRequestLedger() {
    this.db.prepare(`
      DELETE FROM usage_request_ledger
      WHERE request_id IN (
        SELECT request_id
        FROM usage_request_ledger
        ORDER BY recorded_at DESC, request_id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(USAGE_REQUEST_LEDGER_LIMIT);
  }

  close() {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      this.db.close();
    }
  }

  isOpen() {
    return this.db.isOpen;
  }

  supportsAsyncSecureStorage() {
    return secureStorageAsyncAvailable();
  }

  getSetting(key, fallback) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? json(row.value, fallback) : fallback;
  }

  getSettingWithRecovery(key, fallback, normalize) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    if (!row) return normalize(fallback);

    let value = fallback;
    let parsed = true;
    try {
      value = JSON.parse(row.value);
    } catch {
      parsed = false;
    }
    const normalized = normalize(value);
    const encoded = encode(normalized);
    if (parsed && encoded === row.value) return normalized;

    try {
      // Keep the recovery read non-throwing and compare-and-set so a concurrent
      // writer that already replaced this row is never overwritten by stale data.
      this.db.prepare(`
        UPDATE settings SET value = ?, updated_at = ?
        WHERE key = ? AND value = ?
      `).run(encoded, Date.now(), key, row.value);
    } catch {
      // The caller still receives a safe normalized value when repair cannot write.
    }
    return normalized;
  }

  setSetting(key, value) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, encode(value), at);
    return value;
  }

  deleteSetting(key) {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings ORDER BY key').all();
    return Object.fromEntries(rows.map((row) => [row.key, json(row.value, null)]));
  }

  listSecretNames() {
    return this.db.prepare('SELECT name, updated_at FROM secret_values ORDER BY name')
      .all()
      .map((row) => ({ name: row.name, updatedAt: row.updated_at }));
  }

  readSecretValues() {
    const rows = this.db.prepare('SELECT name, value FROM secret_values ORDER BY name').all();
    return Object.fromEntries(rows.flatMap((row) => {
      const value = decryptValueForRead(json(row.value, undefined));
      return typeof value === 'string' ? [[row.name, value]] : [];
    }));
  }

  async readSecretValuesAsync() {
    const rows = this.db.prepare('SELECT name, value FROM secret_values ORDER BY name').all();
    const values = await Promise.all(rows.map(async (row) => {
      const value = await decryptValueForReadAsync(json(row.value, undefined));
      return typeof value === 'string' ? [row.name, value] : undefined;
    }));
    return Object.fromEntries(values.filter(Boolean));
  }

  writeSecretValue(name, value) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO secret_values(name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(name, encode(encryptValue(value)), at);
    return { name, updatedAt: at };
  }

  async writeSecretValueAsync(name, value) {
    const at = Date.now();
    const encrypted = await encryptValueAsync(value);
    this.db.prepare(`
      INSERT INTO secret_values(name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(name, encode(encrypted), at);
    return { name, updatedAt: at };
  }

  deleteSecretValue(name) {
    this.db.prepare('DELETE FROM secret_values WHERE name = ?').run(name);
  }

  readMcpOAuthState(serverUrl) {
    const row = this.db.prepare('SELECT value FROM mcp_oauth_states WHERE server_url = ?')
      .get(serverUrl);
    return row ? decryptValueForRead(json(row.value, undefined)) : undefined;
  }

  async readMcpOAuthStateAsync(serverUrl) {
    const row = this.db.prepare('SELECT value FROM mcp_oauth_states WHERE server_url = ?')
      .get(serverUrl);
    return row ? decryptValueForReadAsync(json(row.value, undefined)) : undefined;
  }

  writeMcpOAuthState(serverUrl, value) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO mcp_oauth_states(server_url, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(server_url) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(serverUrl, encode(encryptValue(value)), at);
  }

  async writeMcpOAuthStateAsync(serverUrl, value) {
    const at = Date.now();
    const encrypted = await encryptValueAsync(value);
    this.db.prepare(`
      INSERT INTO mcp_oauth_states(server_url, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(server_url) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(serverUrl, encode(encrypted), at);
  }

  deleteMcpOAuthState(serverUrl) {
    this.db.prepare('DELETE FROM mcp_oauth_states WHERE server_url = ?').run(serverUrl);
  }

  listManagedWorktrees({ includeTerminal = false } = {}) {
    const rows = this.db.prepare(`
      SELECT * FROM managed_worktrees
      ${includeTerminal ? '' : "WHERE status IN ('active', 'finished', 'failed')"}
      ORDER BY created_at DESC
    `).all();
    return rows.map(managedWorktreeRow);
  }

  getManagedWorktree(id) {
    return managedWorktreeRow(this.db.prepare('SELECT * FROM managed_worktrees WHERE id = ?').get(id));
  }

  insertManagedWorktree(input) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO managed_worktrees(
        id, parent_conversation_id, child_conversation_id, name, workspace,
        repository_root, storage_root, path, base_commit, branch_name, status, created_at, updated_at,
        finished_at, error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.parentConversationId,
      input.childConversationId || '',
      input.name,
      input.workspace,
      input.repositoryRoot,
      input.storageRoot || '',
      input.path,
      input.baseCommit,
      input.branchName || '',
      input.status || 'active',
      at,
      at,
      input.finishedAt || null,
      input.error || '',
    );
    return this.getManagedWorktree(input.id);
  }

  updateManagedWorktree(id, patch = {}) {
    const current = this.getManagedWorktree(id);
    if (!current) throw new Error('托管工作树不存在');
    const status = ['active', 'finished', 'applied', 'discarded', 'removed', 'failed']
      .includes(patch.status) ? patch.status : current.status;
    const finishedAt = patch.finishedAt === undefined
      ? current.finishedAt ?? null
      : patch.finishedAt;
    this.db.prepare(`
      UPDATE managed_worktrees
      SET child_conversation_id = ?, status = ?, updated_at = ?, finished_at = ?, error = ?
      WHERE id = ?
    `).run(
      patch.childConversationId ?? current.childConversationId,
      status,
      Date.now(),
      finishedAt,
      String(patch.error ?? current.error ?? '').slice(0, 4_000),
      id,
    );
    return this.getManagedWorktree(id);
  }

  removeManagedWorktree(id) {
    this.db.prepare('DELETE FROM managed_worktrees WHERE id = ?').run(id);
  }

  listSkillSources() {
    return this.db.prepare('SELECT * FROM skill_sources ORDER BY created_at ASC, name ASC')
      .all()
      .map((row) => ({
        id: row.id,
        name: row.name,
        type: row.type,
        location: row.location,
        enabled: Boolean(row.enabled),
        lastSyncedAt: row.last_synced_at ?? undefined,
        itemCount: Number(row.item_count) || 0,
        lastError: row.last_error || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
  }

  upsertSkillSource(input) {
    const at = Date.now();
    const current = this.db.prepare('SELECT * FROM skill_sources WHERE id = ?').get(input.id);
    this.db.prepare(`
      INSERT INTO skill_sources(
        id, name, type, location, enabled, last_synced_at, item_count,
        last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        location = excluded.location,
        enabled = excluded.enabled,
        last_synced_at = excluded.last_synced_at,
        item_count = excluded.item_count,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.name,
      input.type,
      input.location,
      input.enabled === false ? 0 : 1,
      input.lastSyncedAt ?? current?.last_synced_at ?? null,
      Number(input.itemCount ?? current?.item_count) || 0,
      String(input.lastError ?? current?.last_error ?? '').slice(0, 4_000),
      current?.created_at || at,
      at,
    );
    return this.listSkillSources().find((item) => item.id === input.id);
  }

  setSkillSourceStatus(id, patch = {}) {
    const current = this.db.prepare('SELECT * FROM skill_sources WHERE id = ?').get(id);
    if (!current) throw new Error('技能源不存在');
    this.db.prepare(`
      UPDATE skill_sources
      SET last_synced_at = ?, item_count = ?, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(
      patch.lastSyncedAt ?? current.last_synced_at ?? null,
      Number(patch.itemCount ?? current.item_count) || 0,
      String(patch.lastError ?? current.last_error ?? '').slice(0, 4_000),
      Date.now(),
      id,
    );
    return this.listSkillSources().find((item) => item.id === id);
  }

  setSkillSourceEnabled(id, enabled) {
    const current = this.db.prepare('SELECT id FROM skill_sources WHERE id = ?').get(id);
    if (!current) throw new Error('技能源不存在');
    this.db.prepare('UPDATE skill_sources SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, Date.now(), id);
    return this.listSkillSources().find((item) => item.id === id);
  }

  removeSkillSource(id) {
    this.db.prepare('DELETE FROM skill_sources WHERE id = ?').run(id);
  }

  listSkillInstallations() {
    return this.db.prepare('SELECT * FROM skill_installations ORDER BY installed_at DESC')
      .all()
      .map((row) => ({
        path: row.path,
        sourceId: row.source_id,
        listingId: row.listing_id,
        name: row.name,
        version: row.version,
        sha256: row.sha256,
        ...projectOwnership(row),
        installedAt: row.installed_at,
      }));
  }

  getSkillInstallation(pathValue) {
    return this.listSkillInstallations().find((item) => item.path === path.resolve(pathValue));
  }

  upsertSkillInstallation(input) {
    const at = Date.now();
    const pathValue = path.resolve(input.path);
    const current = this.getSkillInstallation(pathValue);
    const ownership = resolveOwnership(input, current);
    this.db.prepare(`
      INSERT INTO skill_installations(
        path, source_id, listing_id, name, version, sha256,
        owner_plugin_id, origin, managed, user_override, installed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        source_id = excluded.source_id,
        listing_id = excluded.listing_id,
        name = excluded.name,
        version = excluded.version,
        sha256 = excluded.sha256,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        installed_at = excluded.installed_at
    `).run(
      pathValue,
      input.sourceId,
      input.listingId,
      input.name,
      input.version || '0.0.0',
      input.sha256,
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      at,
    );
    return this.getSkillInstallation(pathValue);
  }

  setSkillInstallationOwnership(pathValue, ownershipInput = {}) {
    const current = this.getSkillInstallation(pathValue);
    if (!current) throw new Error('技能安装记录不存在');
    const ownership = resolveOwnership({ ...current, ...ownershipInput }, current);
    this.db.prepare(`
      UPDATE skill_installations
      SET owner_plugin_id = ?, origin = ?, managed = ?, user_override = ?
      WHERE path = ?
    `).run(
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      path.resolve(pathValue),
    );
    return this.getSkillInstallation(pathValue);
  }

  removeSkillInstallation(pathValue) {
    this.db.prepare('DELETE FROM skill_installations WHERE path = ?')
      .run(path.resolve(pathValue));
  }

  workspaceTreeRecords() {
    return new Map(this.db.prepare('SELECT cwd, worktree_info FROM workspaces WHERE worktree_info IS NOT NULL')
      .all().map(row => [row.cwd, JSON.parse(row.worktree_info)]));
  }

  setWorkspaceTreeRecord(cwd, tree) {
    this.db.prepare('UPDATE workspaces SET worktree_info = ? WHERE cwd = ?').run(tree ? JSON.stringify(tree) : null, cwd);
  }

  listWorkspaces() {
    const { isManagedPlanPath } = require('../domains/plans/plan-storage.cjs');
    return this.db.prepare(`
      SELECT cwd, name, hidden, position, created_at, updated_at
      FROM workspaces ORDER BY position ASC, name COLLATE NOCASE ASC
    `).all()
      .filter((row) => !isManagedPlanPath(row.cwd))
      .map((row) => ({
        cwd: row.cwd,
        name: row.name,
        hidden: Boolean(row.hidden),
        position: row.position,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
  }

  listPlanRunSessionIds() {
    const ids = new Set();
    const rows = this.db.prepare('SELECT id, session_id AS sessionId FROM plan_runs').all();
    for (const row of rows) {
      if (row.id) ids.add(String(row.id));
      if (row.sessionId) ids.add(String(row.sessionId));
    }
    return ids;
  }

  getWorkspace(cwd) {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE cwd = ?').get(cwd);
    return row ? {
      cwd: row.cwd,
      name: row.name,
      hidden: Boolean(row.hidden),
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    } : undefined;
  }

  upsertWorkspace({ cwd, name, hidden, position }) {
    const at = Date.now();
    const current = this.getWorkspace(cwd);
    const next = {
      cwd,
      name: name || current?.name || path.basename(cwd) || cwd,
      hidden: hidden === undefined ? Boolean(current?.hidden) : Boolean(hidden),
      position: position === undefined ? current?.position ?? this.nextWorkspacePosition() : Number(position),
    };
    this.db.prepare(`
      INSERT INTO workspaces(cwd, name, hidden, position, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(cwd) DO UPDATE SET
        name = excluded.name,
        hidden = excluded.hidden,
        position = excluded.position,
        updated_at = excluded.updated_at
    `).run(next.cwd, next.name, next.hidden ? 1 : 0, next.position, current?.createdAt || at, at);
    return this.getWorkspace(cwd);
  }

  nextWorkspacePosition() {
    return Number(this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS value FROM workspaces').get().value) || 0;
  }

  removeWorkspace(cwd) {
    return this.transaction(() => {
      const count = Number(this.db.prepare('SELECT COUNT(*) AS count FROM conversations WHERE workspace = ?').get(cwd).count);
      if (count > 0) throw new Error('工作区仍有会话，不能删除');
      this.db.prepare('DELETE FROM project_resource_trust WHERE workspace = ?').run(cwd);
      this.db.prepare('DELETE FROM session_layouts WHERE owner = ?').run('draft:' + cwd);
      this.db.prepare("DELETE FROM session_layouts WHERE owner GLOB 'worktree:*' AND json_extract(substr(owner, 10), '$[0]') = ?").run(cwd);
      this.removeProjectExtensionsForWorkspace(cwd);
      this.db.prepare(`
        INSERT OR REPLACE INTO usage_project_names(workspace, name)
        SELECT cwd, name FROM workspaces WHERE cwd = ? AND EXISTS (SELECT 1 FROM usage_daily WHERE workspace = ?)
      `).run(cwd, cwd);
      // Removing a workspace detaches and pauses associated plans rather than cascading deletion of plans and run history.
      this.db.prepare(`
        UPDATE plans
        SET project_cwd = NULL,
            status = CASE WHEN status = 'active' THEN 'paused' ELSE status END,
            next_at = NULL,
            pause_reason = CASE WHEN pause_reason = '' THEN '关联的项目已移除，请重新指定工作目录后恢复' ELSE pause_reason END
        WHERE project_cwd = ?
      `).run(cwd);
      this.db.prepare('DELETE FROM workspaces WHERE cwd = ?').run(cwd);
    });
  }

  /**
   * Project extension rows are keyed by manifest id, while their source path
   * is the authoritative workspace binding. Remove only rows whose source
   * remains inside this workspace so an unrelated project with a colliding
   * manifest id is never deleted.
   */
  removeProjectExtensionsForWorkspace(cwd) {
    const workspace = path.resolve(cwd);
    this.db.prepare('DELETE FROM studio_extension_trust WHERE workspace = ?').run(extensionTrustPath(cwd));
    const rows = this.db.prepare(
      "SELECT id, source FROM studio_extensions WHERE scope = 'project'",
    ).all();
    const remove = this.db.prepare('DELETE FROM studio_extensions WHERE id = ?');
    const removed = [];
    for (const row of rows) {
      const source = path.resolve(String(row.source || ''));
      const relative = path.relative(workspace, source);
      if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
        remove.run(row.id);
        removed.push(row.id);
      }
    }
    return removed;
  }

  listTemporaryChats({ includeArchived = false } = {}) {
    const sql = includeArchived
      ? `SELECT id, title, title_source AS titleSource, archived, created_at AS createdAt, updated_at AS updatedAt,
                model_ref AS modelRef, thinking_level AS thinkingLevel
         FROM temporary_chats ORDER BY archived ASC, updated_at DESC, id`
      : `SELECT id, title, title_source AS titleSource, archived, created_at AS createdAt, updated_at AS updatedAt,
                model_ref AS modelRef, thinking_level AS thinkingLevel
         FROM temporary_chats WHERE archived = 0 ORDER BY updated_at DESC, id`;
    return this.db.prepare(sql).all().map((row) => ({
      ...row,
      archived: Boolean(row.archived),
    }));
  }

  adoptDraftTools(workspace, publicId) {
    this.db.prepare("UPDATE session_layouts SET owner = ? WHERE owner = ? AND surface = 'tools'")
      .run('conversation:' + publicId, 'draft:' + workspace);
  }

  getSessionLayout(owner, surface) {
    const row = this.db.prepare('SELECT layout FROM session_layouts WHERE owner = ? AND surface = ?').get(owner, surface);
    if (!row) return null;
    const layout = JSON.parse(row.layout);
    if (!owner.startsWith('worktree:') || !Array.isArray(layout?.tabs)) return layout;
    const [cwd] = JSON.parse(owner.slice('worktree:'.length));
    const sessions = new Set(this.db.prepare('SELECT public_id FROM conversations WHERE workspace = ? AND archived = 0').all(cwd).map(item => item.public_id));
    layout.tabs = layout.tabs.filter(tab => !tab.sessionId || (tab.kind === 'file' && tab.source === 'workspace') || sessions.has(tab.sessionId));
    if (layout.active !== 'chat' && !layout.tabs.some(tab => tab.id === layout.active)) layout.active = layout.tabs.at(-1)?.id ?? 'chat';
    if (layout.lastConversationId && !sessions.has(layout.lastConversationId)) {
      const next = layout.tabs.find(tab => tab.id === layout.active && tab.kind === 'conversation') ?? layout.tabs.find(tab => tab.kind === 'conversation');
      layout.lastConversationId = next?.sessionId;
    }
    return layout;
  }

  setSessionLayout(owner, surface, layout) {
    if (typeof owner !== 'string' || owner.length > 8192 || !/^(studio$|draft:.*$|(worktree|conversation|temporary|room):.+$)/u.test(owner)
      || (surface === 'inspector' && !owner.startsWith('conversation:'))
      || !['center', 'tools', 'navigation', 'inspector'].includes(surface)) throw new Error('无效的会话布局');
    if (owner.startsWith('conversation:') && !this.getConversation(owner.slice('conversation:'.length))) return;
    if (owner.startsWith('room:') && !this.sessionWorkspace(owner)) return;
    if (owner.startsWith('temporary:') && this.db.prepare('SELECT 1 FROM deleted_temporary_layouts WHERE id = ?').get(owner.slice('temporary:'.length))) return;
    if (owner.startsWith('worktree:')) {
      const scope = json(owner.slice('worktree:'.length), null);
      if (surface !== 'center' || !Array.isArray(scope) || scope.length !== 3 || typeof scope[0] !== 'string'
        || !['branch', 'detached', 'directory'].includes(scope[1]) || typeof scope[2] !== 'string') throw new Error('无效的工作树布局');
      if (!this.getWorkspace(scope[0])) return;
    }
    const serialized = JSON.stringify(layout);
    if (!serialized || serialized.length > 524288) throw new Error('会话布局超出存储限制');
    this.db.prepare(`INSERT INTO session_layouts(owner, surface, layout) VALUES (?, ?, ?)
      ON CONFLICT(owner, surface) DO UPDATE SET layout = excluded.layout`).run(owner, surface, serialized);
  }

  getTemporaryChat(id) {
    const row = this.db.prepare(`
      SELECT id, title, title_source AS titleSource, archived, created_at AS createdAt, updated_at AS updatedAt,
             model_ref AS modelRef, thinking_level AS thinkingLevel,
             durable_id AS durableId, has_images AS hasImages
      FROM temporary_chats WHERE id = ?
    `).get(id);
    if (!row) return undefined;
    return { ...row, archived: Boolean(row.archived) };
  }

  createTemporaryChat({ id, durableId, title, titleSource = 'auto', modelRef, thinkingLevel, hasImages }) {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO temporary_chats
        (id, durable_id, title, title_source, archived, created_at, updated_at, model_ref, thinking_level, has_images)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
    `).run(id, durableId, title, titleSource, now, now, modelRef, thinkingLevel, Number(hasImages));
  }

  updateTemporaryChat(id, patch = {}) {
    const existing = this.getTemporaryChat(id);
    if (!existing) return null;
    const title = patch.title !== undefined ? String(patch.title) : existing.title;
    const titleSource = patch.titleSource !== undefined ? String(patch.titleSource) : existing.titleSource;
    const archived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : (existing.archived ? 1 : 0);
    const updatedAt = patch.updatedAt !== undefined ? Number(patch.updatedAt) : existing.updatedAt;
    this.db.prepare(`
      UPDATE temporary_chats
      SET title = ?, title_source = ?, archived = ?, updated_at = ?
      WHERE id = ?
    `).run(title, titleSource, archived, updatedAt, id);
    return this.getTemporaryChat(id);
  }

  deleteTemporaryChat(id) {
    return this.transaction(() => {
      const existing = this.getTemporaryChat(id);
      if (!existing) return null;
      this.db.prepare('DELETE FROM temporary_chats WHERE id = ?').run(id);
      const durableId = Number(existing.durableId);
      if (Number.isSafeInteger(durableId) && durableId > 0) {
        const tableExists = (name) => Boolean(
          this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name),
        );
        const taskIds = tableExists('pi_temporary_tasks')
          ? this.db.prepare('SELECT id FROM pi_temporary_tasks WHERE conversation_id = ?')
            .all(durableId)
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];
        const entryIds = tableExists('pi_temporary_entries')
          ? this.db.prepare('SELECT id FROM pi_temporary_entries WHERE conversation_id = ?')
            .all(durableId)
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];
        const submissionIds = tableExists('pi_temporary_submissions')
          ? this.db.prepare('SELECT id FROM pi_temporary_submissions WHERE conversation_id = ?')
            .all(durableId)
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];
        const documentIds = tableExists('pi_temporary_documents')
          ? this.db.prepare(`
              SELECT id FROM pi_temporary_documents
              WHERE (scope_kind = 'conversation' AND owner_id = ?)
                OR (scope_kind = 'task' AND owner_id IN (SELECT value FROM json_each(?)))
            `).all(durableId, JSON.stringify(taskIds))
            .map((row) => Number(row.id))
            .filter((value) => Number.isSafeInteger(value) && value > 0)
          : [];

        if (documentIds.length) {
          const encodedDocuments = JSON.stringify(documentIds);
          if (tableExists('pi_temporary_document_revisions')) {
            this.db.prepare(`
              DELETE FROM pi_temporary_document_revisions
              WHERE document_id IN (SELECT value FROM json_each(?))
            `).run(encodedDocuments);
          }
          this.db.prepare(`
            DELETE FROM pi_temporary_documents
            WHERE id IN (SELECT value FROM json_each(?))
          `).run(encodedDocuments);
        }
        for (const [table, column] of [
          ['pi_temporary_submissions', 'conversation_id'],
          ['pi_temporary_tasks', 'conversation_id'],
          ['pi_temporary_entries', 'conversation_id'],
          ['pi_temporary_conversations', 'id'],
        ]) {
          if (tableExists(table)) {
            this.db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(durableId);
          }
        }
        if (tableExists('pi_temporary_record_ids')) {
          const recordIds = [durableId, ...entryIds, ...submissionIds, ...taskIds, ...documentIds];
          this.db.prepare(`
            DELETE FROM pi_temporary_record_ids
            WHERE id IN (SELECT value FROM json_each(?))
          `).run(JSON.stringify(recordIds));
        }
      }
      return existing;
    });
  }

  removeTemporaryChatIndex(id, durableId) {
    this.db.prepare('DELETE FROM temporary_chats WHERE id = ? AND durable_id = ?').run(id, durableId);
  }

  touchTemporaryChat(id, modelRef, thinkingLevel, hasImages) {
    this.db.prepare(`
      UPDATE temporary_chats SET updated_at = ?, model_ref = ?, thinking_level = ?,
        has_images = MAX(has_images, ?) WHERE id = ?
    `).run(Date.now(), modelRef, thinkingLevel, Number(hasImages), id);
  }

  listConversations({ includeArchived = true } = {}) {
    const sql = includeArchived
      ? 'SELECT * FROM conversations ORDER BY pinned DESC, updated_at DESC'
      : 'SELECT * FROM conversations WHERE archived = 0 ORDER BY pinned DESC, updated_at DESC';
    return this.db.prepare(sql).all().map(normalizeConversationRow);
  }

  listWorkspaceRooms() {
    return this.db.prepare('SELECT workspace, id, name FROM team_rooms ORDER BY rowid').all();
  }

  sessionWorkspace(sessionId) {
    if (typeof sessionId !== 'string') return null;
    if (sessionId.startsWith('room:')) {
      return this.db.prepare('SELECT workspace FROM team_rooms WHERE id = ?').get(sessionId.slice(5))?.workspace ?? null;
    }
    return this.getConversation(sessionId)?.workspace ?? null;
  }

  getConversation(id) {
    return normalizeConversationRow(this.db.prepare(
      'SELECT * FROM conversations WHERE id = ? OR public_id = ?',
    ).get(id, id));
  }

  /**
   * 查询指定会话（或其祖先会话）关联的活跃计划运行（queued / running）。
   * 仅检查活跃状态，计划结束后用户手动打开历史会话继续对话不受影响。
   */
  activePlanRunForConversation(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    const direct = this.getConversation(key);
    const rootPublicId = direct?.publicId || key;
    const directRow = this.db.prepare(
      "SELECT id, trigger, status, needs_review_lock FROM plan_runs WHERE (session_id = ? OR id = ? OR session_id = ? OR id = ?) AND status IN ('queued', 'running') LIMIT 1",
    ).get(rootPublicId, rootPublicId, key, key);
    if (directRow) {
      return {
        id: directRow.id,
        trigger: directRow.trigger,
        status: directRow.status,
        needsReviewLock: Boolean(directRow.needs_review_lock),
      };
    }
    const numericId = Number(direct?.id ?? key);
    if (!Number.isSafeInteger(numericId) || numericId <= 0 || !this.hasDurableConversations()) {
      return null;
    }
    const inheritedRow = this.db.prepare(`
      WITH RECURSIVE ancestors(id, owner_id) AS (
        SELECT id, owner_conversation_id FROM durable_conversations WHERE id = ?
        UNION ALL
        SELECT parent.id, parent.owner_conversation_id
        FROM durable_conversations AS parent
        JOIN ancestors AS child ON parent.id = child.owner_id
        WHERE child.owner_id IS NOT NULL
      )
      SELECT r.id, r.trigger, r.status, r.needs_review_lock
      FROM ancestors a
      LEFT JOIN conversations c ON c.id = CAST(a.id AS TEXT)
      JOIN plan_runs r ON (
        r.session_id = c.public_id
        OR r.id = c.public_id
        OR r.session_id = CAST(a.id AS TEXT)
        OR r.id = CAST(a.id AS TEXT)
      ) AND r.status IN ('queued', 'running')
      LIMIT 1
    `).get(numericId);
    return inheritedRow ? {
      id: inheritedRow.id,
      trigger: inheritedRow.trigger,
      status: inheritedRow.status,
      needsReviewLock: Boolean(inheritedRow.needs_review_lock),
    } : null;
  }

  isActivePlanRunConversation(id) {
    return Boolean(this.activePlanRunForConversation(id));
  }

  getPlanRunExecutionContext(runId) {
    const id = String(runId || '').trim();
    if (!id) return null;
    const row = this.db.prepare(`
      SELECT id, plan_id, project_cwd, workdir, output_dir, run_dir,
             trigger, status, needs_review_lock, config_snapshot
      FROM plan_runs
      WHERE id = ?
      LIMIT 1
    `).get(id);
    if (!row) return null;
    return {
      id: row.id,
      planId: row.plan_id ?? null,
      projectCwd: row.project_cwd ?? null,
      workdir: row.workdir || '',
      outputDir: row.output_dir || '',
      runDir: row.run_dir || '',
      trigger: row.trigger,
      status: row.status,
      needsReviewLock: Boolean(row.needs_review_lock),
      configSnapshot: json(row.config_snapshot, null),
    };
  }
  attachmentSessionIds() {
    const ids = this.db.prepare('SELECT id, public_id FROM conversations').all().flatMap(row => [row.id, row.public_id]);
    if (this.hasDurableConversations()) {
      for (const row of this.db.prepare('SELECT id FROM durable_conversations').iterate()) ids.push(String(row.id));
    }
    return ids;
  }

  hasDurableConversations() {
    return Boolean(this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'durable_conversations' AND type = 'table'").get());
  }

  hasDurableConversation(id) {
    return this.hasDurableConversations()
      && Boolean(this.db.prepare('SELECT 1 FROM durable_conversations WHERE id = ?').get(id));
  }

  // Older subagent reporters submitted ordinary pi.user input to the parent.
  // The reserved submission ID identifies the sender even when a user quotes the same text.
  isLegacySubagentInput(conversationId, entryId) {
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'durable_submissions'").get()) return false;
    return Boolean(this.db.prepare(`
      SELECT 1 FROM durable_submissions WHERE conversation_id = ?
        AND (request_id GLOB '"subagent-report:[0-9]*"' OR request_id GLOB '"subagent-supervisor-request:supervisor:[0-9]*"')
        AND json_extract(record, '$.entry') = ? LIMIT 1
    `).get(conversationId, entryId));
  }

  insertConversation(input) {
    const at = input.createdAt || Date.now();
    const publicId = input.publicId || randomUUID();
    const { isManagedPlanPath } = require('../domains/plans/plan-storage.cjs');
    if (input.registerWorkspace !== false && !isManagedPlanPath(input.workspace)) {
      this.upsertWorkspace({ cwd: input.workspace });
    }
    this.db.prepare(`
      INSERT INTO conversations(
        id, public_id, workspace, kind, title, title_source, goal, pinned, archived,
        created_at, updated_at, last_duration_ms, last_request_id, last_error
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      publicId,
      input.workspace,
      input.kind,
      input.title || '新会话',
      input.titleSource || 'auto',
      input.goal || '',
      input.pinned ? 1 : 0,
      input.archived ? 1 : 0,
      at,
      input.updatedAt || at,
      Number.isFinite(input.lastDurationMs) ? Math.max(0, Math.round(input.lastDurationMs)) : null,
      input.lastRequestId || '',
      input.lastError || '',
    );
    return this.getConversation(input.id);
  }

  updateConversation(id, patch) {
    const current = this.getConversation(id);
    if (!current) return undefined;
    const next = {
      title: patch.title ?? current.title,
      titleSource: patch.titleSource ?? current.titleSource,
      goal: patch.goal ?? current.goal,
      pinned: patch.pinned ?? current.pinned,
      archived: patch.archived ?? current.archived,
      updatedAt: patch.updatedAt ?? Date.now(),
      lastDurationMs: patch.lastDurationMs ?? current.lastDurationMs,
      lastRequestId: patch.lastRequestId ?? current.lastRequestId,
      lastError: patch.lastError ?? current.lastError,
      kind: patch.kind ?? current.kind,
      workspace: patch.workspace ?? current.workspace,
    };
    this.upsertWorkspace({ cwd: next.workspace });
    this.db.prepare(`
      UPDATE conversations SET
        workspace = ?, kind = ?, title = ?, title_source = ?, goal = ?,
        pinned = ?, archived = ?, updated_at = ?, last_duration_ms = ?,
        last_request_id = ?, last_error = ?
      WHERE id = ?
    `).run(
      next.workspace,
      next.kind,
      next.title,
      next.titleSource,
      next.goal,
      next.pinned ? 1 : 0,
      next.archived ? 1 : 0,
      next.updatedAt,
      Number.isFinite(next.lastDurationMs) ? Math.max(0, Math.round(next.lastDurationMs)) : null,
      next.lastRequestId,
      next.lastError,
      current.id,
    );
    return this.getConversation(current.id);
  }

  deleteConversation(id) {
    const current = this.getConversation(id);
    if (!current) return;
    this.transaction(() => {
      this.deleteConversationProjections([current.id, current.publicId]);
      this.db.prepare('DELETE FROM conversations WHERE id = ?').run(current.id);
    });
  }

  deleteConversationProjections(ids) {
    const encodedIds = JSON.stringify(ids);
    for (const table of ['turn_diffs', 'conversation_metric_requests', 'conversation_metric_ledger', 'conversation_request_traces']) {
      this.db.prepare(`DELETE FROM ${table} WHERE conversation_id IN (SELECT value FROM json_each(?))`).run(encodedIds);
    }
    for (const [key, property] of [
      ['studio.permissions.policy', 'sessions'],
      ['studio.sensitive-input-exemptions', ''],
    ]) {
      const setting = this.getSetting(key);
      const sessions = property ? setting?.[property] : setting;
      if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) continue;
      let changed = false;
      for (const id of ids) {
        if (!Object.hasOwn(sessions, id)) continue;
        delete sessions[id];
        changed = true;
      }
      if (changed) this.setSetting(key, setting);
    }
    this.pruneConversationLayouts(ids);
  }

  pruneConversationLayouts(ids = []) {
    const removed = new Set(ids.map(String).filter(Boolean));
    if (!removed.size) return;
    const hasTable = this.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_layouts'",
    ).get();
    if (!hasTable) return;
    const rows = this.db.prepare(`
      SELECT owner, surface, layout FROM session_layouts
      WHERE (surface = 'center' AND owner GLOB 'worktree:*')
         OR (owner = 'studio' AND surface = 'navigation')
    `).all();
    const update = this.db.prepare('UPDATE session_layouts SET layout = ? WHERE owner = ? AND surface = ?');
    const isRemovedTab = (tab) => (
      typeof tab?.sessionId === 'string'
      && removed.has(tab.sessionId)
      && !(tab.kind === 'file' && tab.source === 'workspace')
    );
    const pruneTabGroup = (tabs, active, fallbackActive) => {
      if (!Array.isArray(tabs)) return null;
      const removedIds = new Set();
      const nextTabs = [];
      for (const tab of tabs) {
        if (isRemovedTab(tab)) {
          if (typeof tab.id === 'string') removedIds.add(tab.id);
        } else {
          nextTabs.push(tab);
        }
      }
      if (!removedIds.size) return null;
      let nextActive = active;
      if (typeof active === 'string' && removedIds.has(active)) {
        const oldIndex = tabs.findIndex((tab) => tab?.id === active);
        const after = tabs.find((tab, index) => index > oldIndex && typeof tab?.id === 'string' && !removedIds.has(tab.id));
        nextActive = after?.id ?? nextTabs.at(-1)?.id ?? fallbackActive;
      }
      return { tabs: nextTabs, active: nextActive };
    };
    for (const row of rows) {
      let parsed;
      try {
        parsed = JSON.parse(row.layout);
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      let changed = false;
      if (row.owner === 'studio' && row.surface === 'navigation') {
        if (typeof parsed.sessionId === 'string' && removed.has(parsed.sessionId)) {
          delete parsed.sessionId;
          changed = true;
        }
      } else if (row.surface === 'center') {
        const left = pruneTabGroup(parsed.tabs, parsed.active, 'chat');
        if (left) {
          parsed.tabs = left.tabs;
          parsed.active = left.active;
          changed = true;
        }
        if (parsed.right && typeof parsed.right === 'object' && Array.isArray(parsed.right.tabs)) {
          const right = pruneTabGroup(parsed.right.tabs, parsed.right.active, undefined);
          if (right) {
            if (right.tabs.length) {
              parsed.right = { ...parsed.right, tabs: right.tabs, active: right.active };
            } else {
              delete parsed.right;
            }
            changed = true;
          }
        }
        if (typeof parsed.lastConversationId === 'string' && removed.has(parsed.lastConversationId)) {
          const fallback = Array.isArray(parsed.tabs)
            ? parsed.tabs.find((tab) => tab?.kind === 'conversation' && typeof tab.sessionId === 'string')?.sessionId
            : undefined;
          if (fallback) parsed.lastConversationId = fallback;
          else delete parsed.lastConversationId;
          changed = true;
        }
      }
      if (changed) update.run(JSON.stringify(parsed), row.owner, row.surface);
    }
  }

  ownedConversationIds(rootIds) {
    const roots = [...new Set(rootIds
      .map((value) => Number(value))
      .filter((value) => Number.isSafeInteger(value) && value > 0))];
    if (!roots.length || !this.hasDurableConversations()) return [];
    return this.db.prepare(`
      WITH RECURSIVE tree(id) AS (
        SELECT value FROM json_each(?)
        UNION
        SELECT child.id
        FROM durable_conversations AS child
        JOIN tree AS parent ON child.owner_conversation_id = parent.id
      )
      SELECT id FROM tree ORDER BY id
    `).all(JSON.stringify(roots)).map((row) => Number(row.id));
  }

  /** Snapshot the records belonging to these roots before physical cleanup. */
  durableConversationTree(rootIds = [], options = {}) {
    const conversationIds = this.ownedConversationIds(rootIds);
    if (!conversationIds.length) {
      return { conversationIds, entryIds: [], submissionIds: [], taskIds: [], documentIds: [], publicIds: [], workspaces: [] };
    }
    const encodedConversations = JSON.stringify(conversationIds);
    const encodedTreeConversations = JSON.stringify(conversationIds);
    const ownerTaskIds = conversationIds.length === 0
      ? []
      : this.db.prepare(`
          SELECT DISTINCT owner_task_id AS id
          FROM durable_conversations
          WHERE id IN (SELECT value FROM json_each(?))
            AND owner_task_id IS NOT NULL
        `).all(encodedTreeConversations).map((row) => Number(row.id));
    const reporterTaskIds = conversationIds.length === 0
      ? []
      : this.db.prepare(`
          SELECT DISTINCT id
          FROM durable_tasks
          WHERE CAST(json_extract(record, '$.input.conversationId') AS INTEGER)
            IN (SELECT value FROM json_each(?))
        `).all(encodedTreeConversations).map((row) => Number(row.id));
    const requestedTaskIds = Array.isArray(options.extraTaskIds)
      ? options.extraTaskIds
      : [];
    const taskIds = [...new Set([
      ...this.db.prepare(`
        SELECT id FROM durable_tasks
        WHERE conversation_id IN (SELECT value FROM json_each(?))
        ORDER BY id
      `).all(encodedConversations).map((row) => Number(row.id)),
      ...ownerTaskIds,
      ...reporterTaskIds,
      ...requestedTaskIds,
    ].map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].sort((left, right) => left - right);
    const entryIds = this.db.prepare(`
      SELECT id FROM durable_entries
      WHERE conversation_id IN (SELECT value FROM json_each(?))
      ORDER BY id
    `).all(encodedConversations).map((row) => Number(row.id));
    const submissionIds = this.db.prepare(`
      SELECT id FROM durable_submissions
      WHERE conversation_id IN (SELECT value FROM json_each(?))
      ORDER BY id
    `).all(encodedConversations).map((row) => Number(row.id));
    const documentIds = this.db.prepare(`
      SELECT id FROM durable_documents
      WHERE (
        scope_kind = 'conversation'
        AND owner_id IN (SELECT value FROM json_each(?))
      ) OR (
        scope_kind = 'task'
        AND owner_id IN (SELECT value FROM json_each(?))
      )
      ORDER BY id
    `).all(encodedConversations, JSON.stringify(taskIds)).map((row) => Number(row.id));
    const studioRows = this.db.prepare(`
      SELECT * FROM conversations
      WHERE CAST(id AS TEXT) IN (
        SELECT CAST(value AS TEXT) FROM json_each(?)
      )
      ORDER BY id
    `).all(encodedConversations).map(normalizeConversationRow);
    return {
      conversationIds,
      entryIds,
      submissionIds,
      taskIds,
      documentIds,
      publicIds: studioRows.map((row) => row.publicId).filter(Boolean),
      workspaces: [...new Set(studioRows.map((row) => row.workspace).filter(Boolean))],
    };
  }

  assertNoRetainedConversationForks(ids) {
    if (!ids.length || !this.hasDurableConversations()) return;
    const selected = JSON.stringify(ids);
    const retainedFork = this.db.prepare(`
      WITH removed(id) AS (SELECT value FROM json_each(?))
      SELECT 1 FROM durable_conversations
      WHERE id NOT IN (SELECT id FROM removed)
        AND json_extract(record, '$.parent.conversationId') IN (SELECT id FROM removed)
      LIMIT 1
    `).get(selected);
    if (retainedFork) {
      throw new Error('仍有分叉会话引用这些消息。请先删除相关分叉，或将它们与原会话一起删除。');
    }
  }

  /**
   * Permanently remove Durable conversation trees and the Studio projection.
   * All dependent records are deleted in one SQLite transaction, while global
   * usage analytics are intentionally retained.
   */
  deleteConversationTrees(rootIds = [], options = {}) {
    return this.transaction(() => {
      const tree = this.durableConversationTree(rootIds, options);
      const ids = [...new Set([...rootIds.map(Number), ...tree.conversationIds])]
        .filter(id => Number.isSafeInteger(id) && id > 0);
      if (!ids.length) return tree;
      const encodedIds = JSON.stringify(ids.map(String));
      const rows = this.db.prepare(`
        SELECT * FROM conversations WHERE id IN (SELECT value FROM json_each(?))
      `).all(encodedIds).map(normalizeConversationRow);
      this.assertNoRetainedConversationForks(tree.conversationIds);
      const encodedConversations = JSON.stringify(tree.conversationIds);
      const encodedTasks = JSON.stringify(tree.taskIds);
      if (tree.taskIds.length && this.db.prepare(`
        SELECT 1 FROM durable_tasks WHERE id IN (SELECT value FROM json_each(?))
          AND status <> 'terminal' LIMIT 1
      `).get(encodedTasks)) throw new Error('仍有任务没有停止，暂时无法安全删除会话');
      options.queueFileCleanup?.(ids, rows, tree);

      const publicIds = rows.map(row => row.publicId).filter(Boolean);
      this.deleteConversationProjections([...new Set([...ids.map(String), ...publicIds])]);
      if (tree.conversationIds.length) {
        this.deleteDurableConversationRecords(tree, encodedConversations, encodedTasks);
      }
      this.db.prepare('DELETE FROM conversations WHERE id IN (SELECT value FROM json_each(?))').run(encodedIds);
      return {
        ...tree,
        publicIds,
        workspaces: [...new Set(rows.map(row => row.workspace).filter(Boolean))],
      };
    });
  }

  deleteDurableConversationRecords(tree, encodedConversations, encodedTasks) {
      const encodedDocuments = JSON.stringify(tree.documentIds);
      const encodedRecordIds = JSON.stringify([
        ...tree.conversationIds,
        ...tree.entryIds,
        ...tree.submissionIds,
        ...tree.taskIds,
        ...tree.documentIds,
      ]);
      this.db.prepare('DELETE FROM studio_asset_pending WHERE entry_id IN (SELECT value FROM json_each(?))').run(JSON.stringify(tree.entryIds));
      this.db.prepare(`
        DELETE FROM durable_document_revisions
        WHERE document_id IN (SELECT value FROM json_each(?))
      `).run(encodedDocuments);
      this.db.prepare(`
        DELETE FROM durable_documents
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedDocuments);
      this.db.prepare(`
        DELETE FROM durable_submissions
        WHERE conversation_id IN (SELECT value FROM json_each(?))
      `).run(encodedConversations);
      this.db.prepare(`
        DELETE FROM durable_tasks
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedTasks);
      this.db.prepare(`
        DELETE FROM durable_entries
        WHERE conversation_id IN (SELECT value FROM json_each(?))
      `).run(encodedConversations);
      this.db.prepare(`
        DELETE FROM durable_conversations
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedConversations);
      this.db.prepare(`
        DELETE FROM durable_record_ids
        WHERE id IN (SELECT value FROM json_each(?))
      `).run(encodedRecordIds);
  }

  listProviders() {
    return this.db.prepare('SELECT * FROM model_providers ORDER BY builtin DESC, name COLLATE NOCASE, id').all().map(normalizeProviderRow);
  }

  getProvider(id) {
    return normalizeProviderRow(this.db.prepare('SELECT * FROM model_providers WHERE id = ?').get(id));
  }

  upsertProvider(input) {
    const at = Date.now();
    const current = this.getProvider(input.id);
    const billing = normalizeProviderBillingConfig({
      billingMode: input.billingMode ?? current?.billingMode,
      pricingMultiplier: input.pricingMultiplier ?? current?.pricingMultiplier,
      pricingCurrency: input.pricingCurrency ?? current?.pricingCurrency,
      allowInferredPricing: input.allowInferredPricing ?? current?.allowInferredPricing,
    });
    const next = {
      id: input.id,
      name: input.name || current?.name || input.id,
      baseUrl: input.baseUrl ?? current?.baseUrl ?? '',
      api: input.api || current?.api || 'openai-completions',
      icon: input.icon ?? current?.icon ?? '',
      modelsUrl: input.modelsUrl ?? current?.modelsUrl ?? '',
      quota: input.quota === undefined ? current?.quota : input.quota,
      mediaModels: input.mediaModels ?? current?.mediaModels,
      billingMode: billing.billingMode,
      pricingMultiplier: billing.pricingMultiplier,
      pricingCurrency: billing.pricingCurrency,
      allowInferredPricing: billing.allowInferredPricing,
      builtin: input.builtin ?? current?.builtin ?? false,
      enabled: input.enabled ?? current?.enabled ?? true,
    };
    this.db.prepare(`
      INSERT INTO model_providers(
        id, name, base_url, api, icon, models_url, quota_config, media_models,
        billing_mode, pricing_multiplier, pricing_currency, allow_inferred_pricing,
        builtin, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        base_url = excluded.base_url,
        api = excluded.api,
        icon = excluded.icon,
        models_url = excluded.models_url,
        quota_config = excluded.quota_config,
        media_models = excluded.media_models,
        billing_mode = excluded.billing_mode,
        pricing_multiplier = excluded.pricing_multiplier,
        pricing_currency = excluded.pricing_currency,
        allow_inferred_pricing = excluded.allow_inferred_pricing,
        builtin = excluded.builtin,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).run(
      next.id,
      next.name,
      next.baseUrl,
      next.api,
      next.icon,
      next.modelsUrl,
      next.quota ? encode(next.quota) : null,
      next.mediaModels?.speech.length || next.mediaModels?.image.length ? encode(next.mediaModels) : null,
      next.billingMode,
      next.pricingMultiplier,
      next.pricingCurrency,
      next.allowInferredPricing ? 1 : 0,
      next.builtin ? 1 : 0,
      next.enabled ? 1 : 0,
      current?.createdAt || at,
      at,
    );
    return this.getProvider(input.id);
  }

  deleteProvider(id) {
    this.transaction(() => {
      // Keep source deletion atomic even when an older database was opened
      // before SQLite foreign-key enforcement was enabled.
      this.db.prepare('DELETE FROM model_catalog WHERE provider_id = ?').run(id);
      this.db.prepare('DELETE FROM credentials WHERE provider_id = ?').run(id);
      this.db.prepare('DELETE FROM model_providers WHERE id = ?').run(id);

      const defaultRef = this.getSetting('studio.models.defaultModelRef', '');
      if (typeof defaultRef === 'string' && defaultRef.startsWith(`${id}/`)) {
        this.deleteSetting('studio.models.defaultModelRef');
      }
      const thinkingByModel = this.getSetting('studio.models.thinkingByModel', {});
      if (thinkingByModel && typeof thinkingByModel === 'object' && !Array.isArray(thinkingByModel)) {
        const next = Object.fromEntries(
          Object.entries(thinkingByModel).filter(([modelRef]) => !modelRef.startsWith(`${id}/`)),
        );
        if (Object.keys(next).length !== Object.keys(thinkingByModel).length) {
          this.setSetting('studio.models.thinkingByModel', next);
        }
      }
    });
  }

  listModels(providerId) {
    const rows = providerId
      ? this.db.prepare('SELECT * FROM model_catalog WHERE provider_id = ? ORDER BY name COLLATE NOCASE, model_id').all(providerId)
      : this.db.prepare('SELECT * FROM model_catalog ORDER BY provider_id, name COLLATE NOCASE, model_id').all();
    return rows.map(normalizeModelRow);
  }

  getModel(providerId, modelId) {
    return normalizeModelRow(this.db.prepare(`
      SELECT * FROM model_catalog WHERE provider_id = ? AND model_id = ?
    `).get(providerId, modelId));
  }

  upsertModel(input) {
    const at = Date.now();
    const current = this.getModel(input.providerId, input.modelId);
    const reasoning = input.reasoning ?? current?.reasoning ?? false;
    const thinkingLevels = input.thinkingLevels === undefined
      ? current?.thinkingLevels
      : normalizeThinkingLevels(input.thinkingLevels, reasoning);
    const pricing = input.pricing === undefined
      ? current?.pricing ?? null
      : normalizeModelPricingConfig(input.pricing);
    const next = {
      providerId: input.providerId,
      modelId: input.modelId,
      name: input.name || current?.name || input.modelId,
      api: input.api || current?.api || this.getProvider(input.providerId)?.api || 'openai-completions',
      contextWindow: input.contextWindow ?? current?.contextWindow,
      maxTokens: input.maxTokens ?? current?.maxTokens,
      supportsImages: input.supportsImages ?? current?.supportsImages ?? false,
      reasoning,
      thinkingLevels,
      metadataSource: input.metadataSource || current?.metadataSource || 'manual',
      pricing,
      enabled: input.enabled ?? current?.enabled ?? true,
      source: input.source || current?.source || 'custom',
    };
    this.db.prepare(`
      INSERT INTO model_catalog(
        provider_id, model_id, name, api, context_window, max_tokens,
        supports_images, reasoning, thinking_levels, metadata_source, pricing_json, enabled, source,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, model_id) DO UPDATE SET
        name = excluded.name,
        api = excluded.api,
        context_window = excluded.context_window,
        max_tokens = excluded.max_tokens,
        supports_images = excluded.supports_images,
        reasoning = excluded.reasoning,
        thinking_levels = excluded.thinking_levels,
        metadata_source = excluded.metadata_source,
        pricing_json = excluded.pricing_json,
        enabled = excluded.enabled,
        source = excluded.source,
        updated_at = excluded.updated_at
    `).run(
      next.providerId,
      next.modelId,
      next.name,
      next.api,
      next.contextWindow ?? null,
      next.maxTokens ?? null,
      next.supportsImages ? 1 : 0,
      next.reasoning ? 1 : 0,
      next.thinkingLevels === undefined ? null : encode(next.thinkingLevels),
      next.metadataSource,
      next.pricing ? encode(next.pricing) : '',
      next.enabled ? 1 : 0,
      next.source,
      current?.createdAt || at,
      at,
    );
    return this.getModel(input.providerId, input.modelId);
  }

  deleteModel(providerId, modelId) {
    this.db.prepare('DELETE FROM model_catalog WHERE provider_id = ? AND model_id = ?').run(providerId, modelId);
  }

  setEnabledModels(modelRefs) {
    const enabled = new Set(Array.isArray(modelRefs) ? modelRefs.filter((value) => typeof value === 'string') : []);
    return this.transaction(() => {
      const rows = this.db.prepare('SELECT provider_id, model_id FROM model_catalog').all();
      const update = this.db.prepare(`
        UPDATE model_catalog SET enabled = ?, updated_at = ?
        WHERE provider_id = ? AND model_id = ?
      `);
      const at = Date.now();
      for (const row of rows) {
        update.run(enabled.has(`${row.provider_id}/${row.model_id}`) ? 1 : 0, at, row.provider_id, row.model_id);
      }
      return this.listEnabledModels();
    });
  }

  setProviderEnabled(providerId, enabled) {
    this.db.prepare(`
      UPDATE model_providers SET enabled = ?, updated_at = ? WHERE id = ?
    `).run(enabled ? 1 : 0, Date.now(), providerId);
    return this.getProvider(providerId);
  }

  listEnabledModels() {
    return this.listModels().filter((model) => model.enabled && this.getProvider(model.providerId)?.enabled);
  }

  readCredential(providerId) {
    const row = this.db.prepare('SELECT value FROM credentials WHERE provider_id = ?').get(providerId);
    if (!row) return undefined;
    return decryptValueForRead(json(row.value, undefined));
  }

  async readCredentialAsync(providerId) {
    const row = this.db.prepare('SELECT value FROM credentials WHERE provider_id = ?').get(providerId);
    if (!row) return undefined;
    return decryptValueForReadAsync(json(row.value, undefined));
  }

  listCredentials() {
    return this.db.prepare('SELECT provider_id, value FROM credentials ORDER BY provider_id').all()
      .map((row) => {
        return {
          providerId: row.provider_id,
          credential: decryptValueForRead(json(row.value, undefined)),
        };
      })
      .filter((row) => row.credential !== undefined);
  }

  async listCredentialsAsync() {
    const rows = this.db.prepare('SELECT provider_id, value FROM credentials ORDER BY provider_id').all();
    const values = await Promise.all(rows.map(async (row) => ({
      providerId: row.provider_id,
      credential: await decryptValueForReadAsync(json(row.value, undefined)),
    })));
    return values.filter((row) => row.credential !== undefined);
  }

  writeCredential(providerId, credential) {
    const at = Date.now();
    const encrypted = encryptValue(credential);
    this.db.prepare(`
      INSERT INTO credentials(provider_id, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(providerId, encode(encrypted), at);
    return credential;
  }

  async writeCredentialAsync(providerId, credential) {
    const at = Date.now();
    const encrypted = await encryptValueAsync(credential);
    return this.writeCredentialEnvelope(providerId, encrypted, at, credential);
  }

  writeCredentialEnvelope(providerId, encrypted, at = Date.now(), credential) {
    this.db.prepare(`
      INSERT INTO credentials(provider_id, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(providerId, encode(encrypted), at);
    return credential;
  }

  deleteCredential(providerId) {
    this.db.prepare('DELETE FROM credentials WHERE provider_id = ?').run(providerId);
  }

  readTurnDiffs(conversationId) {
    const rows = this.db.prepare(`
      SELECT payload FROM turn_diffs WHERE conversation_id = ? ORDER BY at ASC
    `).all(conversationId);
    return rows.map((row) => json(row.payload, null)).filter(Boolean);
  }

  /**
   * Remove Studio projections that belong to a branch replaced by an edited
   * user message. Durable remains the transcript source of truth; metrics stay
   * untouched because they describe provider usage that already happened.
   */
  deleteConversationProjectionsFrom(conversationId, since) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId).trim()
      : '';
    const cutoff = Number(since);
    if (!key || !Number.isFinite(cutoff) || cutoff <= 0) return false;
    this.transaction(() => {
      this.db.prepare(`
        DELETE FROM turn_diffs
        WHERE conversation_id = ? AND at >= ?
      `).run(key, cutoff);
      this.db.prepare(`
        DELETE FROM conversation_request_traces
        WHERE conversation_id = ? AND created_at >= ?
      `).run(key, cutoff);
    });
    return true;
  }

  pruneRequestTraces({ maxTotal = 200 } = {}) {
    const limit = Number.isInteger(maxTotal) && maxTotal >= 0 ? maxTotal : 200;
    const result = this.db.prepare(`
      DELETE FROM conversation_request_traces
      WHERE rowid IN (
        SELECT rowid
        FROM conversation_request_traces
        ORDER BY created_at DESC, request_id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(limit);
    return Number(result?.changes) || 0;
  }

  databaseStorageStats() {
    const pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size) || 4096;
    const pageCount = Number(this.db.prepare('PRAGMA page_count').get()?.page_count) || 0;
    const freelistPages = Number(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count) || 0;
    const autoVacuum = Number(this.db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum) || 0;
    const totalBytes = pageSize * pageCount;
    const reclaimableBytes = pageSize * freelistPages;
    return { pageSize, pageCount, freelistPages, autoVacuum, totalBytes, reclaimableBytes };
  }

  /**
   * Compress legacy plain-text request trace rows into gzip blobs so older
   * histories shrink by ~85-90% without losing any trace data.
   */
  compressLegacyRequestTraces() {
    const rows = this.db.prepare(`
      SELECT rowid, payload
      FROM conversation_request_traces
      WHERE typeof(payload) = 'text'
    `).all();
    if (!rows.length) return 0;
    const update = this.db.prepare(`
      UPDATE conversation_request_traces
      SET payload = ?
      WHERE rowid = ?
    `);
    this.transaction(() => {
      for (const row of rows) {
        const parsed = decodeRequestTracePayload(row.payload);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        update.run(encodeRequestTracePayload(parsed), row.rowid);
      }
    });
    return rows.length;
  }

  /**
   * Automatically keep SQLite compact without requiring manual user clicks:
   * - In INCREMENTAL mode, incrementally return freelist pages once >= 2 MB.
   * - On legacy NONE databases with large dead space (>= 32 MB and >= 25%),
   *   upgrade once to INCREMENTAL and VACUUM so future deletions self-reclaim.
   */
  reclaimIdleDatabaseSpace() {
    const stats = this.databaseStorageStats();
    if (stats.autoVacuum === 2) {
      if (stats.freelistPages >= 512) {
        this.db.exec('PRAGMA incremental_vacuum(4096)');
      }
      return;
    }
    const largeDeadSpace = stats.reclaimableBytes >= 32 * 1024 * 1024
      && stats.totalBytes > 0
      && stats.reclaimableBytes / stats.totalBytes >= 0.25;
    if (largeDeadSpace) {
      this.compressLegacyRequestTraces();
      this.db.exec('PRAGMA auto_vacuum = INCREMENTAL');
      this.db.exec('VACUUM');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    }
  }

  compactDatabase({ maxTotalRequestTraces = 200 } = {}) {
    const before = this.databaseStorageStats();
    const prunedTraces = this.pruneRequestTraces({ maxTotal: maxTotalRequestTraces });
    this.compressLegacyRequestTraces();
    if (before.autoVacuum !== 2) {
      this.db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    }
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('VACUUM');
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.exec('PRAGMA optimize');
    const after = this.databaseStorageStats();
    return {
      beforeBytes: before.totalBytes,
      afterBytes: after.totalBytes,
      freedBytes: Math.max(0, before.totalBytes - after.totalBytes),
      prunedTraces,
    };
  }

  /**
   * Persist a redacted, bounded UI projection of one actual model request.
   * A retry reuses taskId:attempt only when it is the same durable attempt, so
   * an upsert keeps recovery idempotent without collapsing distinct requests.
   */
  saveRequestTrace(conversationId, trace) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId).trim()
      : '';
    const requestId = typeof trace?.requestId === 'string' ? trace.requestId.trim() : '';
    if (!key || !requestId) return false;
    const createdAt = Number.isFinite(trace.createdAt) && trace.createdAt > 0
      ? trace.createdAt
      : Date.now();
    this.transaction(() => {
      this.db.prepare(`
        INSERT INTO conversation_request_traces(conversation_id, request_id, created_at, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(conversation_id, request_id) DO UPDATE SET
          created_at = excluded.created_at,
          payload = excluded.payload
      `).run(key, requestId.slice(0, 320), createdAt, encodeRequestTracePayload(trace));
      this.db.prepare(`
        DELETE FROM conversation_request_traces
        WHERE conversation_id = ? AND request_id IN (
          SELECT request_id
          FROM conversation_request_traces
          WHERE conversation_id = ?
          ORDER BY created_at DESC, request_id DESC
          LIMIT -1 OFFSET ?
        )
      `).run(key, key, REQUEST_TRACE_HISTORY_LIMIT);
    });
    return true;
  }

  /**
   * Summaries are what a conversation page ships: the trace body (messages and
   * tool schemas) is up to 512k characters each, and sixteen of them were 8.6 MB
   * of a 20 MB page. The detail read below serves the one the user opens.
   */
  /**
   * 会话内容搜索用的一次粗筛。
   *
   * 直接在 Durable 的 entry JSON 上做 LIKE：库里有几千条记录，SQLite 扫一遍只要
   * 几十毫秒，比把整段历史搬到渲染层再搜便宜得多。命中后由调用方解析 JSON
   * 提取可读片段，这里只交出原始记录。
   */
  searchDurableEntries(conversationId, query, { limit = 200 } = {}) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId)
      : '';
    const needle = typeof query === 'string' ? query.trim() : '';
    if (!key || needle.length < 1) return [];
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 500)) : 200;
    // LIKE 的通配符要转义，否则用户输入 % 会命中全部记录。
    const pattern = `%${needle.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    return this.db.prepare(`
      SELECT id, record
      FROM durable_entries
      WHERE conversation_id = ?
        AND record LIKE ? ESCAPE '\\'
      ORDER BY id DESC
      LIMIT ?
    `).all(key, pattern, safeLimit);
  }

  listRequestTraces(conversationId, { limit = REQUEST_TRACE_HISTORY_LIMIT, summary = true } = {}) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId)
      : '';
    if (!key) return [];
    const safeLimit = Number.isSafeInteger(limit)
      ? Math.max(1, Math.min(limit, REQUEST_TRACE_HISTORY_LIMIT))
      : REQUEST_TRACE_HISTORY_LIMIT;
    return this.db.prepare(`
      SELECT payload
      FROM conversation_request_traces
      WHERE conversation_id = ?
      ORDER BY created_at DESC, request_id DESC
      LIMIT ?
    `).all(key, safeLimit)
      .map((row) => decodeRequestTracePayload(row.payload))
      .filter((trace) => trace && typeof trace === 'object' && !Array.isArray(trace))
      .map((trace) => (summary ? requestTraceSummary(trace) : trace))
      .reverse();
  }

  /** Full snapshot for one request; undefined when it was never captured. */
  getRequestTrace(conversationId, requestId) {
    const key = typeof conversationId === 'string' || typeof conversationId === 'number'
      ? String(conversationId)
      : '';
    const id = typeof requestId === 'string' ? requestId.trim() : '';
    if (!key || !id) return undefined;
    const row = this.db.prepare(`
      SELECT payload
      FROM conversation_request_traces
      WHERE conversation_id = ? AND request_id = ?
    `).get(key, id.slice(0, 320));
    const trace = row ? decodeRequestTracePayload(row.payload) : undefined;
    return trace && typeof trace === 'object' && !Array.isArray(trace) ? trace : undefined;
  }

  saveTurnDiff(conversationId, diff) {
    this.db.prepare(`
      INSERT INTO turn_diffs(conversation_id, at, payload) VALUES (?, ?, ?)
      ON CONFLICT(conversation_id, at) DO UPDATE SET payload = excluded.payload
    `).run(conversationId, diff.at, encode(diff));
    this.db.prepare(`
      DELETE FROM turn_diffs
      WHERE conversation_id = ? AND at NOT IN (
        SELECT at FROM turn_diffs WHERE conversation_id = ? ORDER BY at DESC LIMIT 30
      )
    `).run(conversationId, conversationId);
    return diff;
  }

  /**
   * Persist only numeric request telemetry needed to restore the metrics
   * extension after an app restart. Histories are bounded per conversation.
   */
  recordMetricRequest(input = {}) {
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    const conversation = typeof input.conversationId === 'string'
      ? input.conversationId.trim()
      : String(input.conversationId ?? '');
    if (!requestId || !/^\d+$/.test(conversation)) return false;
    const startedAt = Number.isFinite(input.at) ? Number(input.at) : Date.now();
    const durationMs = metricNumber(input.durationMs);
    const finishedAt = Number.isFinite(input.finishedAt)
      ? Number(input.finishedAt)
      : startedAt + durationMs;
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim().slice(0, 160)
      : 'unknown';
    const modelId = typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 240)
      : 'unknown';
    const ttftMs = Number.isFinite(input.ttftMs) && input.ttftMs >= 0
      ? Number(input.ttftMs)
      : null;
    return this.transaction(() => {
      const accounted = this.db.prepare(`
        INSERT OR IGNORE INTO conversation_metric_ledger(request_id, conversation_id, tokens, cost)
        VALUES (?, ?, ?, ?)
      `).run(
        requestId.slice(0, 320), conversation,
        tokenCount(input.input) + tokenCount(input.output)
          + tokenCount(input.cacheRead) + tokenCount(input.cacheWrite),
        usageCost(input.cost),
      );
      if (Number(accounted.changes) === 0) return false;
      const inserted = this.db.prepare(`
        INSERT OR IGNORE INTO conversation_metric_requests(
          request_id, conversation_id, started_at, finished_at, status,
          provider_id, model_id, tps, ttft_ms, duration_ms,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        requestId.slice(0, 320),
        conversation,
        startedAt,
        finishedAt,
        input.status === 'failed' ? 'failed' : 'done',
        providerId,
        modelId,
        metricNumber(input.tps),
        ttftMs,
        durationMs,
        tokenCount(input.input),
        tokenCount(input.output),
        tokenCount(input.cacheRead),
        tokenCount(input.cacheWrite),
        usageCost(input.cost),
      );
      if (Number(inserted.changes) === 0) return false;
      this.db.prepare(`
        DELETE FROM conversation_metric_requests
        WHERE conversation_id = ? AND request_id IN (
          SELECT request_id
          FROM conversation_metric_requests
          WHERE conversation_id = ?
          ORDER BY finished_at DESC, request_id DESC
          LIMIT -1 OFFSET ?
        )
      `).run(conversation, conversation, METRIC_REQUEST_HISTORY_LIMIT);
      return true;
    });
  }

  listMetricRequests({ conversationId, limit = 4_096 } = {}) {
    const safeLimit = Number.isSafeInteger(limit)
      ? Math.max(1, Math.min(8_192, limit))
      : 4_096;
    const rows = conversationId
      ? this.db.prepare(`
          SELECT * FROM conversation_metric_requests
          WHERE conversation_id = ?
          ORDER BY finished_at DESC, request_id DESC
          LIMIT ?
        `).all(String(conversationId), Math.min(safeLimit, METRIC_REQUEST_HISTORY_LIMIT))
      : this.db.prepare(`
          SELECT * FROM conversation_metric_requests
          ORDER BY finished_at DESC, request_id DESC
          LIMIT ?
        `).all(safeLimit);
    return rows.map(normalizeMetricRequestRow);
  }

  metricTotalsForConversation(conversationId) {
    const id = this.getConversation(String(conversationId || ''))?.id || String(conversationId || '');
    if (!/^\d+$/.test(id)) {
      return { requests: 0, tokens: 0, cost: 0 };
    }
    const row = this.db.prepare(`
      SELECT
        COUNT(*) AS requests,
        COALESCE(SUM(tokens), 0) AS tokens,
        COALESCE(SUM(cost), 0) AS cost
      FROM conversation_metric_ledger
      WHERE conversation_id = ?
    `).get(id);
    return {
      requests: Number(row?.requests) || 0,
      tokens: Number(row?.tokens) || 0,
      cost: usageCost(row?.cost),
    };
  }

  /**
   * Persist one durable, content-free request event for the global Request Events log.
   */
  recordRequestEvent(input = {}) {
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    if (!requestId) return false;
    const startedAt = Number.isFinite(input.startedAt ?? input.at)
      ? Number(input.startedAt ?? input.at)
      : Date.now();
    const durationMs = metricNumber(input.durationMs);
    const finishedAt = Number.isFinite(input.finishedAt)
      ? Number(input.finishedAt)
      : startedAt + durationMs;
    const day = usageDay(input.day, startedAt);
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim().slice(0, 160)
      : 'unknown';
    const modelId = typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 240)
      : 'unknown';
    const sourceKind = REQUEST_EVENT_SOURCE_KINDS.has(input.sourceKind) ? input.sourceKind : 'conversation';
    const status = input.status === 'failed' ? 'failed' : 'done';
    const pricingStatus = PRICING_STATUS_SET.has(input.pricingStatus) ? input.pricingStatus : 'unpriced';
    const costCurrency = normalizeCurrency(input.costCurrency, 'USD');
    const fxRateToUsd = costCurrency === 'CNY'
      ? normalizeFxRate(input.fxRateToUsd)
      : 1;
    const ttftMs = Number.isFinite(input.ttftMs) && input.ttftMs >= 0 ? Number(input.ttftMs) : null;
    const attempt = Number.isSafeInteger(Number(input.attempt)) && Number(input.attempt) > 0
      ? Number(input.attempt)
      : 1;
    const costBreakdownJson = input.costBreakdown && typeof input.costBreakdown === 'object'
      ? encode(input.costBreakdown)
      : (typeof input.costBreakdownJson === 'string' ? input.costBreakdownJson.slice(0, 4_000) : '');

    return this.transaction(() => {
      const inserted = this.db.prepare(`
        INSERT OR IGNORE INTO request_events(
          request_id, started_at, finished_at, day,
          conversation_id, conversation_public_id, conversation_title, workspace, source_kind,
          provider_id, model_id, api, reasoning, service_tier,
          status, stop_reason, error_message, provider_response_id,
          tps, ttft_ms, duration_ms,
          input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens,
          usage_incomplete,
          cost_usd, cost_native, cost_currency, fx_rate_to_usd, pricing_status, cost_breakdown_json,
          durable_task_id, attempt, trace_conversation_key, trace_request_id
        ) VALUES (
          ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?
        )
      `).run(
        requestId.slice(0, 320),
        startedAt,
        finishedAt,
        day,
        String(input.conversationId ?? '').trim().slice(0, 120),
        String(input.conversationPublicId ?? '').trim().slice(0, 160),
        String(input.conversationTitle ?? '').trim().slice(0, 240),
        String(input.workspace ?? '').trim().slice(0, 4_096),
        sourceKind,
        providerId,
        modelId,
        String(input.api ?? '').trim().slice(0, 80),
        String(input.reasoning ?? '').trim().slice(0, 40),
        String(input.serviceTier ?? '').trim().slice(0, 40),
        status,
        String(input.stopReason ?? '').trim().slice(0, 40),
        String(input.errorMessage ?? '').trim().slice(0, 500),
        String(input.providerResponseId ?? '').trim().slice(0, 200),
        metricNumber(input.tps),
        ttftMs,
        durationMs,
        tokenCount(input.inputTokens ?? input.input),
        tokenCount(input.outputTokens ?? input.output),
        tokenCount(input.cacheReadTokens ?? input.cacheRead),
        tokenCount(input.cacheWriteTokens ?? input.cacheWrite),
        tokenCount(input.cacheWrite1hTokens ?? input.cacheWrite1h),
        input.usageIncomplete ? 1 : 0,
        usageCost(input.costUsd ?? input.cost),
        usageCost(input.costNative ?? input.costUsd ?? input.cost),
        costCurrency,
        fxRateToUsd,
        pricingStatus,
        costBreakdownJson,
        String(input.durableTaskId ?? input.taskId ?? '').trim().slice(0, 120),
        attempt,
        String(input.traceConversationKey ?? '').trim().slice(0, 160),
        String(input.traceRequestId ?? '').trim().slice(0, 200),
      );
      if (Number(inserted.changes) === 0) return false;
      this.requestEventWrites += 1;
      if (this.requestEventWrites >= REQUEST_EVENTS_PRUNE_BATCH) {
        this.pruneRequestEvents();
        this.requestEventWrites = 0;
      }
      return true;
    });
  }

  pruneRequestEvents({ maxTotal = REQUEST_EVENTS_LIMIT } = {}) {
    const limit = Number.isInteger(maxTotal) && maxTotal >= 0 ? maxTotal : REQUEST_EVENTS_LIMIT;
    const result = this.db.prepare(`
      DELETE FROM request_events
      WHERE request_id IN (
        SELECT request_id
        FROM request_events
        ORDER BY finished_at DESC, request_id DESC
        LIMIT -1 OFFSET ?
      )
    `).run(limit);
    return Number(result?.changes) || 0;
  }

  buildRequestEventsWhere(filter = {}) {
    const clauses = [];
    const params = [];
    if (typeof filter.providerId === 'string' && filter.providerId.trim()) {
      clauses.push('e.provider_id = ?');
      params.push(filter.providerId.trim());
    }
    if (typeof filter.modelId === 'string' && filter.modelId.trim()) {
      clauses.push('e.model_id = ?');
      params.push(filter.modelId.trim());
    }
    if (typeof filter.conversationId === 'string' && filter.conversationId.trim()) {
      const cid = filter.conversationId.trim();
      clauses.push('(e.conversation_public_id = ? OR e.conversation_id = ?)');
      params.push(cid, cid);
    }
    if (typeof filter.workspace === 'string' && filter.workspace !== '__all__') {
      clauses.push('e.workspace = ?');
      params.push(filter.workspace);
    }
    if (typeof filter.sourceKind === 'string' && REQUEST_EVENT_SOURCE_KINDS.has(filter.sourceKind)) {
      clauses.push('e.source_kind = ?');
      params.push(filter.sourceKind);
    }
    if (typeof filter.sinceDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(filter.sinceDay)) {
      clauses.push('e.day >= ?');
      params.push(filter.sinceDay);
    }
    if (typeof filter.untilDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(filter.untilDay)) {
      clauses.push('e.day <= ?');
      params.push(filter.untilDay);
    }
    if (filter.outcome === 'failed') {
      clauses.push("(e.status = 'failed' OR e.stop_reason = 'error')");
    } else if (filter.outcome === 'aborted') {
      clauses.push("(e.status = 'done' AND e.stop_reason = 'aborted')");
    } else if (filter.outcome === 'length') {
      clauses.push("(e.status = 'done' AND e.stop_reason = 'length')");
    } else if (filter.outcome === 'done') {
      clauses.push("(e.status = 'done' AND e.stop_reason NOT IN ('aborted', 'length', 'error'))");
    }
    if (filter.pricingGroup === 'billed') {
      clauses.push("e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred')");
    } else if (filter.pricingGroup === 'plan') {
      clauses.push("e.pricing_status = 'plan'");
    } else if (filter.pricingGroup === 'free') {
      clauses.push("e.pricing_status = 'free'");
    } else if (filter.pricingGroup === 'unpriced') {
      clauses.push("e.pricing_status = 'unpriced'");
    }
    if (filter.lowCacheOnly) {
      clauses.push('(e.cache_read_tokens + e.cache_write_tokens > 0 AND CAST(e.cache_read_tokens AS REAL) / MAX(1, e.input_tokens + e.cache_read_tokens + e.cache_write_tokens) < 0.5)');
    }
    if (filter.retriesOnly) {
      clauses.push('e.attempt > 1');
    }
    if (filter.hasTraceOnly) {
      clauses.push(`EXISTS (
        SELECT 1 FROM conversation_request_traces t
        WHERE t.conversation_id = e.trace_conversation_key
          AND t.request_id = e.trace_request_id
      )`);
    }
    if (typeof filter.query === 'string' && filter.query.trim()) {
      const needle = `%${filter.query.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      clauses.push(`(
        e.model_id LIKE ? ESCAPE '\\'
        OR e.provider_id LIKE ? ESCAPE '\\'
        OR e.conversation_title LIKE ? ESCAPE '\\'
        OR COALESCE(c.title, '') LIKE ? ESCAPE '\\'
        OR e.workspace LIKE ? ESCAPE '\\'
        OR e.error_message LIKE ? ESCAPE '\\'
        OR e.request_id LIKE ? ESCAPE '\\'
        OR e.provider_response_id LIKE ? ESCAPE '\\'
        OR COALESCE(mc.name, '') LIKE ? ESCAPE '\\'
        OR COALESCE(mp.name, '') LIKE ? ESCAPE '\\'
      )`);
      for (let i = 0; i < 10; i += 1) params.push(needle);
    }
    return { clauses, params };
  }

  queryRequestEvents(filter = {}) {
    const limit = Number.isSafeInteger(filter.limit)
      ? Math.max(1, Math.min(200, filter.limit))
      : 50;
    const { clauses, params } = this.buildRequestEventsWhere(filter);
    const baseWhere = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const joins = `
      LEFT JOIN conversations c ON c.public_id = e.conversation_public_id
      LEFT JOIN model_catalog mc ON mc.provider_id = e.provider_id AND mc.model_id = e.model_id
      LEFT JOIN model_providers mp ON mp.id = e.provider_id
    `;

    const summaryRow = this.db.prepare(`
      SELECT
        COUNT(*) AS total_count,
        SUM(CASE WHEN e.status = 'done' AND e.stop_reason NOT IN ('aborted', 'error') THEN 1 ELSE 0 END) AS success_count,
        SUM(CASE WHEN e.status = 'failed' OR e.stop_reason = 'error' THEN 1 ELSE 0 END) AS failed_count,
        SUM(CASE WHEN e.pricing_status = 'plan' THEN 1 ELSE 0 END) AS plan_count,
        SUM(CASE WHEN e.pricing_status = 'unpriced' THEN 1 ELSE 0 END) AS unpriced_count,
        SUM(CASE WHEN e.pricing_status = 'catalog_inferred' THEN 1 ELSE 0 END) AS inferred_count,
        COALESCE(SUM(e.input_tokens), 0) AS total_input,
        COALESCE(SUM(e.cache_read_tokens), 0) AS total_cache_read,
        COALESCE(SUM(e.cache_write_tokens), 0) AS total_cache_write,
        COALESCE(SUM(e.output_tokens), 0) AS total_output,
        COALESCE(SUM(CASE WHEN e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred') THEN e.cost_usd ELSE 0 END), 0) AS total_cost_usd,
        COALESCE(SUM(CASE WHEN e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred') AND e.cost_currency = 'CNY' THEN e.cost_native ELSE 0 END), 0) AS total_native_cny,
        COALESCE(SUM(CASE WHEN e.pricing_status IN ('provider_reported', 'user_override', 'catalog_exact', 'catalog_inferred') AND e.cost_currency = 'USD' THEN e.cost_usd ELSE 0 END), 0) AS total_native_usd,
        COALESCE(SUM(CASE WHEN (e.cache_read_tokens + e.cache_write_tokens) > 0 THEN e.cache_read_tokens ELSE 0 END), 0) AS cache_eligible_read,
        COALESCE(SUM(CASE WHEN (e.cache_read_tokens + e.cache_write_tokens) > 0 THEN (e.input_tokens + e.cache_read_tokens + e.cache_write_tokens) ELSE 0 END), 0) AS cache_eligible_total
      FROM request_events e
      ${joins}
      ${baseWhere}
    `).get(...params);

    const totalCount = Number(summaryRow?.total_count) || 0;
    let medianDurationMs = null;
    if (totalCount > 0) {
      const midOffset = Math.floor(totalCount / 2);
      const midRow = this.db.prepare(`
        SELECT e.duration_ms
        FROM request_events e
        ${joins}
        ${baseWhere}
        ORDER BY e.duration_ms ASC
        LIMIT 1 OFFSET ?
      `).get(...params, midOffset);
      if (midRow && Number.isFinite(Number(midRow.duration_ms))) {
        medianDurationMs = Number(midRow.duration_ms);
      }
    }

    const pageClauses = [...clauses];
    const pageParams = [...params];
    if (
      filter.cursor
      && Number.isFinite(Number(filter.cursor.finishedAt))
      && typeof filter.cursor.requestId === 'string'
      && filter.cursor.requestId
    ) {
      pageClauses.push('(e.finished_at < ? OR (e.finished_at = ? AND e.request_id < ?))');
      pageParams.push(Number(filter.cursor.finishedAt), Number(filter.cursor.finishedAt), filter.cursor.requestId);
    }
    const pageWhere = pageClauses.length ? `WHERE ${pageClauses.join(' AND ')}` : '';
    const offset = !filter.cursor && Number.isSafeInteger(filter.offset)
      ? Math.max(0, filter.offset)
      : 0;
    const rows = this.db.prepare(`
      SELECT
        e.*,
        c.title AS live_conversation_title,
        (c.public_id IS NOT NULL) AS conversation_exists,
        EXISTS (
          SELECT 1 FROM conversation_request_traces t
          WHERE t.conversation_id = e.trace_conversation_key
            AND t.request_id = e.trace_request_id
        ) AS has_trace
      FROM request_events e
      ${joins}
      ${pageWhere}
      ORDER BY e.finished_at DESC, e.request_id DESC
      LIMIT ? OFFSET ?
    `).all(...pageParams, limit + 1, offset);

    const hasMore = rows.length > limit;
    const sliced = hasMore ? rows.slice(0, limit) : rows;
    const items = sliced.map(normalizeRequestEventRow);
    const last = items.at(-1);
    const cacheEligibleTotal = Number(summaryRow?.cache_eligible_total) || 0;

    return {
      items,
      nextCursor: hasMore && last ? { finishedAt: last.finishedAt, requestId: last.requestId } : null,
      totalCount,
      summary: {
        totalRequests: totalCount,
        successCount: Number(summaryRow?.success_count) || 0,
        failedCount: Number(summaryRow?.failed_count) || 0,
        planCount: Number(summaryRow?.plan_count) || 0,
        unpricedCount: Number(summaryRow?.unpriced_count) || 0,
        inferredCount: Number(summaryRow?.inferred_count) || 0,
        avgCacheHitRatio: cacheEligibleTotal > 0
          ? Math.min(1, Math.max(0, (Number(summaryRow?.cache_eligible_read) || 0) / cacheEligibleTotal))
          : null,
        medianDurationMs,
        totalInputTokens: tokenCount(summaryRow?.total_input),
        totalCacheReadTokens: tokenCount(summaryRow?.total_cache_read),
        totalCacheWriteTokens: tokenCount(summaryRow?.total_cache_write),
        totalOutputTokens: tokenCount(summaryRow?.total_output),
        totalCostUsd: usageCost(summaryRow?.total_cost_usd),
        totalNativeCny: usageCost(summaryRow?.total_native_cny),
        totalNativeUsd: usageCost(summaryRow?.total_native_usd),
      },
    };
  }

  getRequestEvent(requestId) {
    const id = typeof requestId === 'string' ? requestId.trim() : '';
    if (!id) return undefined;
    const row = this.db.prepare(`
      SELECT
        e.*,
        c.title AS live_conversation_title,
        (c.public_id IS NOT NULL) AS conversation_exists,
        EXISTS (
          SELECT 1 FROM conversation_request_traces t
          WHERE t.conversation_id = e.trace_conversation_key
            AND t.request_id = e.trace_request_id
        ) AS has_trace
      FROM request_events e
      LEFT JOIN conversations c ON c.public_id = e.conversation_public_id
      WHERE e.request_id = ?
    `).get(id);
    return normalizeRequestEventRow(row);
  }

  listTurnRequestEvents({ conversationId, taskIds = [], fromAt, toAt, limit = 32 } = {}) {
    const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
    if (!cid) return [];
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 32;
    const cleanTaskIds = Array.isArray(taskIds)
      ? [...new Set(taskIds.map((v) => String(v ?? '').trim()).filter(Boolean))]
      : [];
    if (cleanTaskIds.length > 0) {
      const placeholders = cleanTaskIds.map(() => '?').join(', ');
      const byTask = this.db.prepare(`
        SELECT
          e.*,
          c.title AS live_conversation_title,
          (c.public_id IS NOT NULL) AS conversation_exists,
          EXISTS (
            SELECT 1 FROM conversation_request_traces t
            WHERE t.conversation_id = e.trace_conversation_key
              AND t.request_id = e.trace_request_id
          ) AS has_trace
        FROM request_events e
        LEFT JOIN conversations c ON c.public_id = e.conversation_public_id
        WHERE (e.conversation_public_id = ? OR e.conversation_id = ?)
          AND e.durable_task_id IN (${placeholders})
        ORDER BY e.started_at ASC, e.request_id ASC
        LIMIT ?
      `).all(cid, cid, ...cleanTaskIds, safeLimit);
      if (byTask.length > 0) return byTask.map(normalizeRequestEventRow);
    }
    if (Number.isFinite(Number(fromAt)) && Number.isFinite(Number(toAt))) {
      const byWindow = this.db.prepare(`
        SELECT
          e.*,
          c.title AS live_conversation_title,
          (c.public_id IS NOT NULL) AS conversation_exists,
          EXISTS (
            SELECT 1 FROM conversation_request_traces t
            WHERE t.conversation_id = e.trace_conversation_key
              AND t.request_id = e.trace_request_id
          ) AS has_trace
        FROM request_events e
        LEFT JOIN conversations c ON c.public_id = e.conversation_public_id
        WHERE (e.conversation_public_id = ? OR e.conversation_id = ?)
          AND e.started_at >= ?
          AND e.started_at <= ?
        ORDER BY e.started_at ASC, e.request_id ASC
        LIMIT ?
      `).all(cid, cid, Number(fromAt) - 2_000, Number(toAt) + 5_000, safeLimit);
      return byWindow.map(normalizeRequestEventRow);
    }
    return [];
  }

  listRequestEventConversations({ query = '', workspace, limit = 80 } = {}) {
    const safeLimit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(200, limit)) : 80;
    const clauses = ["e.conversation_public_id <> ''"];
    const params = [];
    if (typeof workspace === 'string' && workspace !== '__all__') {
      clauses.push('e.workspace = ?');
      params.push(workspace);
    }
    if (typeof query === 'string' && query.trim()) {
      const needle = `%${query.trim().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      clauses.push("(COALESCE(c.title, e.conversation_title) LIKE ? ESCAPE '\\' OR e.workspace LIKE ? ESCAPE '\\')");
      params.push(needle, needle);
    }
    return this.db.prepare(`
      SELECT
        e.conversation_public_id AS id,
        COALESCE(c.title, MAX(e.conversation_title)) AS title,
        MAX(e.workspace) AS workspace,
        (c.public_id IS NOT NULL) AS conversation_exists,
        COALESCE(c.archived, 0) AS archived,
        COUNT(*) AS requests,
        MAX(e.finished_at) AS last_at
      FROM request_events e
      LEFT JOIN conversations c ON c.public_id = e.conversation_public_id
      WHERE ${clauses.join(' AND ')}
      GROUP BY e.conversation_public_id
      ORDER BY last_at DESC
      LIMIT ?
    `).all(...params, safeLimit).map((row) => ({
      id: row.id,
      title: row.title || '未命名会话',
      workspace: row.workspace || '',
      exists: Boolean(row.conversation_exists),
      archived: Boolean(row.archived),
      requests: Number(row.requests) || 0,
      lastAt: Number(row.last_at) || 0,
    }));
  }

  listRequestEventModels({ workspace } = {}) {
    const clauses = [];
    const params = [];
    if (typeof workspace === 'string' && workspace !== '__all__') {
      clauses.push('workspace = ?');
      params.push(workspace);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    return this.db.prepare(`
      SELECT provider_id, model_id, COUNT(*) AS requests
      FROM request_events
      ${where}
      GROUP BY provider_id, model_id
      ORDER BY requests DESC
    `).all(...params).map((row) => ({
      providerId: row.provider_id,
      modelId: row.model_id,
      requests: Number(row.requests) || 0,
    }));
  }

  recalculateModelRequestEventCosts({ providerId, modelId, onlyUnpriced = true, calculate }) {
    if (!providerId || !modelId || typeof calculate !== 'function') return 0;
    const where = onlyUnpriced
      ? "WHERE provider_id = ? AND model_id = ? AND pricing_status IN ('unpriced', 'catalog_inferred')"
      : "WHERE provider_id = ? AND model_id = ? AND pricing_status <> 'provider_reported'";
    const rows = this.db.prepare(`
      SELECT * FROM request_events ${where}
    `).all(providerId, modelId);
    if (!rows.length) return 0;
    const update = this.db.prepare(`
      UPDATE request_events
      SET cost_usd = ?, cost_native = ?, cost_currency = ?, fx_rate_to_usd = ?,
          pricing_status = ?, cost_breakdown_json = ?
      WHERE request_id = ?
    `);
    let updated = 0;
    this.transaction(() => {
      for (const raw of rows) {
        const event = normalizeRequestEventRow(raw);
        const settled = calculate(event);
        if (!settled) continue;
        update.run(
          usageCost(settled.costUsd),
          usageCost(settled.costNative),
          normalizeCurrency(settled.costCurrency, 'USD'),
          settled.costCurrency === 'CNY' ? normalizeFxRate(settled.fxRateToUsd) : 1,
          PRICING_STATUS_SET.has(settled.pricingStatus) ? settled.pricingStatus : 'unpriced',
          settled.costBreakdown ? encode(settled.costBreakdown) : '',
          event.requestId,
        );
        updated += 1;
      }
    });
    return updated;
  }

  findMatchingRequestTraceByTime(conversationKey, startedAt) {
    if (!conversationKey || !Number.isFinite(startedAt)) return undefined;
    const rows = this.db.prepare(`
      SELECT request_id, created_at, payload
      FROM conversation_request_traces
      WHERE conversation_id = ?
        AND ABS(created_at - ?) <= 5000
      ORDER BY ABS(created_at - ?) ASC
      LIMIT 1
    `).all(String(conversationKey), startedAt, startedAt);
    const row = rows[0];
    if (!row) return undefined;
    const trace = decodeRequestTracePayload(row.payload);
    return trace && typeof trace === 'object' && !Array.isArray(trace) ? trace : undefined;
  }

  /**
   * Keep durable totals by workspace, local day and model. Only a bounded request-id
   * ledger is retained to make replayed Durable completions idempotent.
   */
  recordUsageRequest(input = {}) {
    const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
    if (!requestId) return false;
    const at = Number.isFinite(input.at) ? Number(input.at) : Date.now();
    const day = usageDay(input.day, at);
    const providerId = typeof input.providerId === 'string' && input.providerId.trim()
      ? input.providerId.trim().slice(0, 160)
      : 'unknown';
    const modelId = typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 240)
      : 'unknown';
    const values = {
      input: tokenCount(input.input),
      output: tokenCount(input.output),
      cacheRead: tokenCount(input.cacheRead),
      cacheWrite: tokenCount(input.cacheWrite),
      cost: usageCost(input.cost),
    };
    return this.transaction(() => {
      const inserted = this.db.prepare(`
        INSERT OR IGNORE INTO usage_request_ledger(request_id, recorded_at)
        VALUES (?, ?)
      `).run(requestId.slice(0, 320), at);
      if (Number(inserted.changes) === 0) return false;
      this.db.prepare(addDailyUsage).run(
        usageWorkspace(this.db, input.conversationId),
        day,
        providerId,
        modelId,
        values.input,
        values.output,
        values.cacheRead,
        values.cacheWrite,
        values.cost,
        at,
      );
      this.usageLedgerWrites += 1;
      if (this.usageLedgerWrites >= USAGE_REQUEST_PRUNE_BATCH) {
        this.pruneUsageRequestLedger();
        this.usageLedgerWrites = 0;
      }
      return true;
    });
  }

  usageProjects() {
    return listUsageProjects(this.db);
  }

  usageDayFilter({ sinceDay, untilDay, workspace, includeRemoved } = {}) {
    const clauses = [];
    const params = [];
    if (typeof workspace === 'string') { clauses.push('workspace = ?'); params.push(workspace); }
    if (includeRemoved === false) clauses.push(`(workspace = '' OR workspace IN (${activeProjectIds}))`);
    if (sinceDay) { clauses.push('day >= ?'); params.push(sinceDay); }
    if (untilDay) { clauses.push('day <= ?'); params.push(untilDay); }
    return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
  }

  usageTotals(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const row = this.db.prepare(`
      SELECT
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
        COALESCE(SUM(cost), 0) AS cost,
        COALESCE(SUM(requests), 0) AS requests,
        COUNT(DISTINCT day) AS active_days
      FROM usage_daily
      ${where}
    `).get(...params);
    return {
      ...normalizeUsageRow(row),
      activeDays: tokenCount(row?.active_days),
    };
  }

  usageDaily(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const rows = this.db.prepare(`
      SELECT
        day,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(cost) AS cost,
        SUM(requests) AS requests
      FROM usage_daily
      ${where}
      GROUP BY day
      ORDER BY day ASC
    `).all(...params);
    return rows.map((row) => ({ day: row.day, ...normalizeUsageRow(row) }));
  }

  usageModels(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const rows = this.db.prepare(`
      SELECT
        provider_id,
        model_id,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(cost) AS cost,
        SUM(requests) AS requests
      FROM usage_daily
      ${where}
      GROUP BY provider_id, model_id
      ORDER BY input_tokens + output_tokens + cache_read_tokens + cache_write_tokens DESC
    `).all(...params);
    return rows.map((row) => ({
      providerId: row.provider_id,
      modelId: row.model_id,
      ...normalizeUsageRow(row),
    }));
  }

  usageDailyModels(filter = {}) {
    const { where, params } = this.usageDayFilter(filter);
    const rows = this.db.prepare(`
      SELECT
        day,
        provider_id,
        model_id,
        SUM(input_tokens) AS input_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(cost) AS cost,
        SUM(requests) AS requests
      FROM usage_daily
      ${where}
      GROUP BY day, provider_id, model_id
      ORDER BY day ASC, provider_id ASC, model_id ASC
    `).all(...params);
    return rows.map((row) => ({
      day: row.day,
      providerId: row.provider_id,
      modelId: row.model_id,
      ...normalizeUsageRow(row),
    }));
  }

  listExtensions() {
    return this.db.prepare(`
      SELECT * FROM studio_extensions
      ORDER BY enabled DESC, scope ASC, name COLLATE NOCASE ASC, id
    `).all().map((row) => ({
      id: row.id,
      name: row.name,
      version: row.version,
      scope: row.scope,
      source: row.source,
      manifest: json(row.manifest, {}),
      enabled: Boolean(row.enabled),
      trusted: Boolean(row.trusted),
      contentHash: row.content_hash || '',
      ...projectOwnership(row.scope === 'builtin' && (!row.origin || row.origin === 'user')
        ? { ...row, origin: 'builtin' }
        : row),
      installedAt: row.installed_at,
      updatedAt: row.updated_at,
    }));
  }

  getExtension(id) {
    return this.listExtensions().find((item) => item.id === id);
  }

  upsertExtension(input) {
    const at = Date.now();
    const current = this.getExtension(input.id);
    const defaultOrigin = input.scope === 'builtin' ? 'builtin' : 'user';
    const ownership = resolveOwnership(
      {
        origin: input.origin ?? current?.origin ?? defaultOrigin,
        ownerPluginId: input.ownerPluginId,
        managed: input.managed,
        userOverride: input.userOverride,
      },
      current || { origin: defaultOrigin, ownerPluginId: '', managed: false, userOverride: false },
    );
    if (input.scope === 'builtin' && ownership.origin === 'user') {
      ownership.origin = 'builtin';
      ownership.ownerPluginId = '';
      ownership.managed = false;
    }
    this.db.prepare(`
      INSERT INTO studio_extensions(
        id, name, version, scope, source, manifest, enabled, trusted, content_hash,
        owner_plugin_id, origin, managed, user_override,
        installed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        version = excluded.version,
        scope = excluded.scope,
        source = excluded.source,
        manifest = excluded.manifest,
        enabled = excluded.enabled,
        trusted = excluded.trusted,
        content_hash = excluded.content_hash,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.name,
      input.version,
      input.scope,
      input.source,
      encode(input.manifest || {}),
      input.enabled === false ? 0 : 1,
      input.trusted ? 1 : 0,
      typeof input.contentHash === 'string' ? input.contentHash : '',
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      current?.installedAt || at,
      at,
    );
    return this.getExtension(input.id);
  }

  setExtensionOwnership(id, ownershipInput = {}) {
    const current = this.getExtension(id);
    if (!current) throw new Error('扩展不存在');
    const ownership = resolveOwnership({ ...current, ...ownershipInput }, current);
    if (current.scope === 'builtin' && ownership.origin === 'user') {
      ownership.origin = 'builtin';
      ownership.ownerPluginId = '';
      ownership.managed = false;
    }
    this.db.prepare(`
      UPDATE studio_extensions
      SET owner_plugin_id = ?, origin = ?, managed = ?, user_override = ?, updated_at = ?
      WHERE id = ?
    `).run(
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      Date.now(),
      id,
    );
    return this.getExtension(id);
  }

  setExtensionEnabled(id, enabled) {
    return this.transaction(() => {
      this.db.prepare('UPDATE studio_extensions SET enabled = ?, updated_at = ? WHERE id = ?')
        .run(enabled ? 1 : 0, Date.now(), id);
      return this.getExtension(id);
    });
  }

  setExtensionTrusted(id, trusted, contentHash, grantSource, cwd) {
    return this.transaction(() => {
      const current = this.getExtension(id);
      if (trusted) this.recordExtensionTrust(id, current.source, contentHash, grantSource, cwd);
      if (!trusted && current) this.forgetExtensionTrust(id, current.source, cwd);
      this.db.prepare(`
        UPDATE studio_extensions
        SET trusted = ?, content_hash = ?, updated_at = ?
        WHERE id = ?
      `).run(
        trusted ? 1 : 0,
        typeof contentHash === 'string' ? contentHash : '',
        Date.now(),
        id,
      );
      return this.getExtension(id);
    });
  }

  extensionTrust(id, source, cwd) {
    if (id.startsWith('project:') && !cwd) return undefined;
    const file = extensionTrustPath(source);
    return this.db.prepare(`SELECT content_hash AS contentHash, grant_source AS source, granted_at AS grantedAt
      FROM studio_extension_trust WHERE extension_id = ? AND workspace = ? AND manifest_path = ?`)
      .get(id, id.startsWith('project:') ? extensionTrustPath(cwd) : '', file);
  }

  recordExtensionTrust(id, source, contentHash, grantSource, cwd) {
    if (!['install', 'settings'].includes(grantSource) || !/^[0-9a-f]{64}$/.test(contentHash)) {
      throw new Error('扩展信任记录无效');
    }
    this.db.prepare(`INSERT OR REPLACE INTO studio_extension_trust
      (extension_id, workspace, manifest_path, content_hash, grant_source, granted_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, id.startsWith('project:') ? fs.realpathSync(cwd) : '', fs.realpathSync(source), contentHash, grantSource, Date.now());
  }

  forgetExtensionTrust(id, source, cwd) {
    const file = extensionTrustPath(source);
    if (id.startsWith('project:') && cwd) {
      this.db.prepare('DELETE FROM studio_extension_trust WHERE extension_id = ? AND manifest_path = ? AND workspace = ?')
        .run(id, file, extensionTrustPath(cwd));
      return;
    }
    this.db.prepare('DELETE FROM studio_extension_trust WHERE extension_id = ? AND manifest_path = ?').run(id, file);
  }

  removeExtension(id, cwd) {
    const row = this.getExtension(id);
    if (row) this.forgetExtensionTrust(id, row.source, cwd);
    this.db.prepare('DELETE FROM studio_extensions WHERE id = ?').run(id);
  }


  projectPlugin(row) {
    return {
      id: row.id,
      name: row.name,
      version: row.version,
      publisher: row.publisher || '',
      description: row.description || '',
      icon: row.icon || '',
      category: row.category || '',
      homepage: row.homepage || '',
      sourcePath: row.source_path || '',
      installPath: row.install_path || '',
      provides: json(row.provides, {}),
      enabled: Boolean(row.enabled),
      contentHash: row.content_hash || '',
      installedAt: row.installed_at,
      updatedAt: row.updated_at,
    };
  }

  listPlugins() {
    return this.db.prepare(`
      SELECT * FROM studio_plugins
      ORDER BY enabled DESC, name COLLATE NOCASE ASC, id
    `).all().map((row) => this.projectPlugin(row));
  }

  getPlugin(id) {
    const row = this.db.prepare('SELECT * FROM studio_plugins WHERE id = ?').get(id);
    return row ? this.projectPlugin(row) : undefined;
  }

  upsertPlugin(input) {
    const at = Date.now();
    const current = this.getPlugin(input.id);
    this.db.prepare(`
      INSERT INTO studio_plugins(
        id, name, version, publisher, description, icon, category, homepage,
        source_path, install_path, provides, enabled, content_hash,
        installed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        version = excluded.version,
        publisher = excluded.publisher,
        description = excluded.description,
        icon = excluded.icon,
        category = excluded.category,
        homepage = excluded.homepage,
        source_path = excluded.source_path,
        install_path = excluded.install_path,
        provides = excluded.provides,
        enabled = excluded.enabled,
        content_hash = excluded.content_hash,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.name,
      input.version,
      input.publisher || '',
      input.description || '',
      input.icon || '',
      input.category || '',
      input.homepage || '',
      input.sourcePath || '',
      input.installPath || '',
      encode(input.provides || {}),
      input.enabled === false ? 0 : 1,
      typeof input.contentHash === 'string' ? input.contentHash : '',
      current?.installedAt || at,
      at,
    );
    return this.getPlugin(input.id);
  }

  setPluginEnabled(id, enabled) {
    const current = this.getPlugin(id);
    if (!current) return undefined;
    this.db.prepare('UPDATE studio_plugins SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, Date.now(), id);
    return this.getPlugin(id);
  }

  removePlugin(id) {
    this.db.prepare('DELETE FROM studio_plugins WHERE id = ?').run(id);
  }

  listEnabledMcpServerNames() {
    return this.db.prepare('SELECT name FROM mcp_servers WHERE enabled = 1 ORDER BY name COLLATE NOCASE')
      .all().map(row => row.name);
  }

  listMcpServers({ includeSecrets = false } = {}) {
    return this.db.prepare('SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE').all().map((row) => {
      const env = decodeSecretMap(row.env);
      const headers = decodeSecretMap(row.headers);
      return {
        name: row.name,
        transport: row.transport,
        command: row.command,
        args: json(row.args, []),
        cwd: row.cwd || '',
        url: row.url,
        description: row.description,
        ...(includeSecrets
          ? { env, headers }
          : {
              envKeys: Object.keys(env).sort(),
              headerKeys: Object.keys(headers).sort(),
            }),
        exposure: ['direct', 'deferred', 'hidden'].includes(row.exposure)
          ? row.exposure
          : 'deferred',
        toolExposure: json(row.tool_exposure, {}),
        methodAccess: json(row.method_access, {}),
        timeoutSeconds: Math.max(1, Number(row.timeout_seconds) || 60),
        enabled: Boolean(row.enabled),
        ...projectOwnership(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  async listMcpServersAsync({ includeSecrets = false } = {}) {
    const rows = this.db.prepare('SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE').all();
    return Promise.all(rows.map(async (row) => {
      const env = await decodeSecretMapAsync(row.env);
      const headers = await decodeSecretMapAsync(row.headers);
      return {
        name: row.name,
        transport: row.transport,
        command: row.command,
        args: json(row.args, []),
        cwd: row.cwd || '',
        url: row.url,
        description: row.description,
        ...(includeSecrets
          ? { env, headers }
          : {
              envKeys: Object.keys(env).sort(),
              headerKeys: Object.keys(headers).sort(),
            }),
        exposure: ['direct', 'deferred', 'hidden'].includes(row.exposure)
          ? row.exposure
          : 'deferred',
        toolExposure: json(row.tool_exposure, {}),
        methodAccess: json(row.method_access, {}),
        timeoutSeconds: Math.max(1, Number(row.timeout_seconds) || 60),
        enabled: Boolean(row.enabled),
        ...projectOwnership(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    }));
  }

  getMcpServer(name, options) {
    return this.listMcpServers(options).find((item) => item.name === name);
  }

  async getMcpServerAsync(name, options) {
    return (await this.listMcpServersAsync(options)).find((item) => item.name === name);
  }

  upsertMcpServer(input) {
    const at = Date.now();
    const current = this.db.prepare('SELECT * FROM mcp_servers WHERE name = ?').get(input.name);
    const ownership = resolveOwnership(input, current && projectOwnership(current));
    // Plugin manifests only supply connection metadata. Keep existing envelopes
    // byte-for-byte and use the schema's empty maps on first registration.
    const storedMap = key => input[key] && typeof input[key] === 'object'
      ? encodeSecretMap(input[key])
      : current?.[key] ?? '{}';
    this.db.prepare(`
      INSERT INTO mcp_servers(
        name, transport, command, args, cwd, url, description, env, headers,
        exposure, tool_exposure, timeout_seconds, enabled,
        owner_plugin_id, origin, managed, user_override,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        transport = excluded.transport,
        command = excluded.command,
        args = excluded.args,
        cwd = excluded.cwd,
        url = excluded.url,
        description = excluded.description,
        env = excluded.env,
        headers = excluded.headers,
        exposure = excluded.exposure,
        tool_exposure = excluded.tool_exposure,
        timeout_seconds = excluded.timeout_seconds,
        enabled = excluded.enabled,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        updated_at = excluded.updated_at
    `).run(
      input.name,
      input.transport,
      input.command || '',
      encode(Array.isArray(input.args) ? input.args : []),
      input.cwd || '',
      input.url || '',
      input.description || '',
      storedMap('env'),
      storedMap('headers'),
      ['direct', 'deferred', 'hidden'].includes(input.exposure) ? input.exposure : 'deferred',
      encode(input.toolExposure && typeof input.toolExposure === 'object' ? input.toolExposure : {}),
      Math.max(1, Math.min(3_600, Number(input.timeoutSeconds) || 60)),
      input.enabled === false ? 0 : 1,
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      current?.created_at || at,
      at,
    );
    return this.getMcpServer(input.name);
  }

  async upsertMcpServerAsync(input, originalName = input.name) {
    const at = Date.now();
    const current = await this.getMcpServerAsync(originalName, { includeSecrets: true });
    const ownership = resolveOwnership(input, current);
    const env = await encodeSecretMapAsync(
      input.env && typeof input.env === 'object' ? input.env : current?.env,
    );
    const headers = await encodeSecretMapAsync(
      input.headers && typeof input.headers === 'object' ? input.headers : current?.headers,
    );
    const statement = this.db.prepare(`
      INSERT INTO mcp_servers(
        name, transport, command, args, cwd, url, description, env, headers,
        exposure, tool_exposure, timeout_seconds, enabled,
        owner_plugin_id, origin, managed, user_override,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        transport = excluded.transport,
        command = excluded.command,
        args = excluded.args,
        cwd = excluded.cwd,
        url = excluded.url,
        description = excluded.description,
        env = excluded.env,
        headers = excluded.headers,
        exposure = excluded.exposure,
        tool_exposure = excluded.tool_exposure,
        timeout_seconds = excluded.timeout_seconds,
        enabled = excluded.enabled,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        updated_at = excluded.updated_at
    `);
    const save = () => statement.run(
      input.name,
      input.transport,
      input.command || '',
      encode(Array.isArray(input.args) ? input.args : []),
      input.cwd || '',
      input.url || '',
      input.description || '',
      env,
      headers,
      ['direct', 'deferred', 'hidden'].includes(input.exposure) ? input.exposure : 'deferred',
      encode(input.toolExposure && typeof input.toolExposure === 'object' ? input.toolExposure : {}),
      Math.max(1, Math.min(3_600, Number(input.timeoutSeconds) || 60)),
      input.enabled === false ? 0 : 1,
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      current?.createdAt || at,
      at,
    );
    if (originalName === input.name) save();
    else this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM mcp_servers WHERE name = ?').get(input.name)) {
        throw new Error('目标 MCP 名称已被使用，请换一个名称。');
      }
      if (!this.db.prepare('SELECT 1 FROM mcp_servers WHERE name = ?').get(originalName)) throw new Error('MCP 不存在');
      save();
      this.removeMcpServer(originalName, input.name);
    });
    return this.getMcpServerAsync(input.name);
  }

  setMcpOwnership(name, ownershipInput = {}) {
    const current = this.getMcpServer(name, { includeSecrets: true });
    if (!current) throw new Error('MCP 不存在');
    const ownership = resolveOwnership({ ...current, ...ownershipInput }, current);
    this.db.prepare(`
      UPDATE mcp_servers
      SET owner_plugin_id = ?, origin = ?, managed = ?, user_override = ?, updated_at = ?
      WHERE name = ?
    `).run(
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      Date.now(),
      name,
    );
    return this.getMcpServer(name);
  }

  setMcpEnabled(name, enabled) {
    this.db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE name = ?')
      .run(enabled ? 1 : 0, Date.now(), name);
    return this.getMcpServer(name);
  }

  async setMcpEnabledAsync(name, enabled) {
    this.db.prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE name = ?')
      .run(enabled ? 1 : 0, Date.now(), name);
    return this.getMcpServerAsync(name);
  }

  setMcpMethodEnabled(name, method, enabled) {
    const row = this.db.prepare('SELECT method_access FROM mcp_servers WHERE name = ?').get(name);
    if (!row || typeof method !== 'string' || !method || typeof enabled !== 'boolean') throw new Error('无效的 MCP 方法');
    const access = { ...json(row.method_access, {}), [method]: enabled };
    this.db.prepare('UPDATE mcp_servers SET method_access = ?, updated_at = ? WHERE name = ?')
      .run(encode(access), Date.now(), name);
  }

  removeMcpServer(name, renamedTo) {
    if (renamedTo) {
      this.db.prepare('UPDATE mcp_servers SET method_access = (SELECT method_access FROM mcp_servers WHERE name = ?) WHERE name = ?').run(name, renamedTo);
    }
    this.db.prepare('DELETE FROM mcp_servers WHERE name = ?').run(name);
  }

  getProjectResourceTrust(workspace, kind, resourcePath) {
    const row = this.db.prepare(`
      SELECT * FROM project_resource_trust
      WHERE workspace = ? AND kind = ? AND resource_path = ?
    `).get(workspace, kind, resourcePath);
    return row ? {
      workspace: row.workspace,
      kind: row.kind,
      resourcePath: row.resource_path,
      contentHash: row.content_hash,
      trusted: Boolean(row.trusted),
      updatedAt: row.updated_at,
    } : undefined;
  }

  setProjectResourceTrust({ workspace, kind, resourcePath, contentHash, trusted }) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO project_resource_trust(
        workspace, kind, resource_path, content_hash, trusted, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace, kind, resource_path) DO UPDATE SET
        content_hash = excluded.content_hash,
        trusted = excluded.trusted,
        updated_at = excluded.updated_at
    `).run(workspace, kind, resourcePath, contentHash, trusted ? 1 : 0, at);
    return this.getProjectResourceTrust(workspace, kind, resourcePath);
  }

  removeProjectResourceTrust(workspace, kind, resourcePath) {
    this.db.prepare(`
      DELETE FROM project_resource_trust
      WHERE workspace = ? AND kind = ? AND resource_path = ?
    `).run(workspace, kind, resourcePath);
  }
}

let instance;

function databasePath() {
  if (process.env.PI_STUDIO_DB) return path.resolve(process.env.PI_STUDIO_DB);
  const { app } = require('electron');
  return path.join(studioDataDirectory(), DATABASE_NAME);
}

function getStudioDatabase() {
  if (instance && !instance.isOpen()) instance = undefined;
  if (!instance) instance = new StudioDatabase(databasePath());
  return instance;
}

function createStudioDatabase(filename) {
  return new StudioDatabase(filename);
}

function closeStudioDatabase() {
  const current = instance;
  instance = undefined;
  if (!current?.isOpen()) return;
  current.close();
}

module.exports = {
  DATABASE_NAME,
  METRIC_REQUEST_HISTORY_LIMIT,
  SCHEMA_VERSION,
  StudioDatabase,
  USAGE_REQUEST_LEDGER_LIMIT,
  closeStudioDatabase,
  createStudioDatabase,
  databasePath,
  getStudioDatabase,
};
