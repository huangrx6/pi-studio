/**
 * Weave 的应用数据库。
 *
 * Durable 自己使用 weave_durable_* 表保存会话、任务和文档；这里保存 Studio 的
 * 配置与展示投影。两者位于同一个 SQLite 文件，但使用独立连接：
 * Durable 的异步存储需要自己的连接，Electron 的设置和窗口 API 则需要同步读取。
 * Durable 在独立线程提交事务，主线程等待写锁时它仍可提交并释放锁。
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { organizeDatabaseBackups, pruneDatabaseBackups } = require('./database-backups.cjs');
const { DATABASE_NAME, assertIsolatedTestPath, studioDataDirectory } = require('./studio-paths.cjs');
const {
  METRIC_REQUEST_HISTORY_LIMIT,
  USAGE_REQUEST_LEDGER_LIMIT,
} = require('./db/db-helpers.cjs');
const { SCHEMA_VERSION, migrationsRepoPrototype } = require('./db/migrations.cjs');
const { settingsRepoPrototype } = require('./db/settings-repo.cjs');
const { modelsRepoPrototype } = require('./db/models-repo.cjs');
const { usageRepoPrototype } = require('./db/usage-repo.cjs');
const { resourcesRepoPrototype } = require('./db/resources-repo.cjs');
const { workspacesRepoPrototype } = require('./db/workspaces-repo.cjs');
const { conversationsRepoPrototype } = require('./db/conversations-repo.cjs');


class StudioDatabase {
  constructor(filename) {
    assertIsolatedTestPath(filename);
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
      DELETE FROM weave_usage_request_ledger
      WHERE request_id IN (
        SELECT request_id
        FROM weave_usage_request_ledger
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

}

for (const proto of [
  migrationsRepoPrototype,
  settingsRepoPrototype,
  modelsRepoPrototype,
  usageRepoPrototype,
  resourcesRepoPrototype,
  workspacesRepoPrototype,
  conversationsRepoPrototype,
]) {
  const descriptors = Object.getOwnPropertyDescriptors(proto);
  delete descriptors.constructor;
  Object.defineProperties(StudioDatabase.prototype, descriptors);
}

let instance;

function databasePath() {
  const filename = process.env.PI_STUDIO_DB
    ? path.resolve(process.env.PI_STUDIO_DB)
    : path.join(studioDataDirectory(), DATABASE_NAME);
  assertIsolatedTestPath(filename);
  return filename;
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
