const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { moveLegacyDirectory, migrateDatabaseFilename } = require('../../electron/main/core/user-data.cjs');
const { createStudioDatabase, DATABASE_NAME, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');
const {
  projectDataDirectory,
  projectDataDirectoryName,
  remoteRunsBaseDir,
} = require('../../electron/main/core/studio-paths.cjs');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-storage-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function verifyDictionary(db) {
  const comments = db.prepare('SELECT comment FROM weave_schema_comments WHERE table_name=? AND column_name=?');
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all()) {
    assert.match(name, /^weave_/);
    const fields = db.prepare('SELECT name FROM pragma_table_info(?)').all(name);
    for (const column of ['', ...fields.map(row => row.name)]) {
      assert.match(comments.get(name, column)?.comment || '', /[\u4e00-\u9fff]/, name + '.' + column);
    }
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
}

test('v58 directory, database, both Durable stores and trigger migrate together and reopen idempotently', async t => {
  const home = fixture(t);
  const previous = path.join(home, '.pi-studio-dev');
  const target = path.join(home, '.weave-dev');
  fs.mkdirSync(previous);
  const oldFile = path.join(previous, 'pi-studio.sqlite');
  for (const prefix of ['durable_', 'pi_temporary_']) {
    const storage = await openDurableStorage(oldFile, { prefix });
    await storage.close();
  }
  const db = new DatabaseSync(oldFile);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO settings VALUES ('sample', '"settings FROM plans"', 123);
    CREATE TABLE studio_asset_pending(entry_id INTEGER PRIMARY KEY, historical INTEGER NOT NULL, retry_after INTEGER NOT NULL DEFAULT 0);
    CREATE TRIGGER studio_enqueue_asset_entry_v1 AFTER INSERT ON durable_entries BEGIN
      INSERT OR IGNORE INTO studio_asset_pending(entry_id, historical) VALUES (NEW.id, 0);
    END;
    INSERT INTO durable_conversations(id,record) VALUES(42,'{}');
    INSERT INTO pi_temporary_conversations(id,record) VALUES(77,'{}');
    PRAGMA user_version = 58;
  `);
  db.exec('CREATE TABLE skill_sources(id TEXT PRIMARY KEY, name TEXT, type TEXT, location TEXT, enabled INTEGER, last_synced_at INTEGER, item_count INTEGER, last_error TEXT, created_at INTEGER, updated_at INTEGER)');
  const add = db.prepare('INSERT INTO skill_sources(id,location) VALUES (?,?)');
  add.run('managed', path.join(previous, 'skills'));
  add.run('external', path.join(previous + '-external', 'skills'));
  db.close();
  moveLegacyDirectory(previous, target);
  migrateDatabaseFilename(target);
  assert.equal(DATABASE_NAME, 'weave.sqlite');
  const file = path.join(target, DATABASE_NAME);
  assert.ok(!fs.existsSync(previous) && fs.existsSync(file));
  for (const prefix of ['weave_durable_', 'weave_temporary_']) {
    const studio = createStudioDatabase(file);
    try {
      assert.equal(studio.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      const source = studio.db.prepare('SELECT location FROM weave_skill_sources WHERE id=?');
      assert.equal(source.get('managed').location, path.join(target, 'skills'));
      assert.equal(source.get('external').location, path.join(previous + '-external', 'skills'));
      assert.equal(studio.db.prepare('SELECT value FROM weave_settings').get().value, '"settings FROM plans"');
      assert.equal(studio.db.prepare('SELECT id FROM weave_durable_conversations').get().id, 42);
      assert.equal(studio.db.prepare('SELECT id FROM weave_temporary_conversations').get().id, 77);
      assert.match(studio.db.prepare("SELECT sql FROM sqlite_schema WHERE name='studio_enqueue_asset_entry_v1'").get().sql, /weave_asset_pending/);
      const storage = await openDurableStorage(file, { prefix });
      await storage.close();
      verifyDictionary(studio.db);
    } finally { studio.close(); }
    migrateDatabaseFilename(target);
  }
});

test('fresh database includes Chinese table and field descriptions including lazy Durable schema', async t => {
  const file = path.join(fixture(t), DATABASE_NAME);
  const studio = createStudioDatabase(file);
  try {
    for (const prefix of ['weave_durable_', 'weave_temporary_']) {
      const storage = await openDurableStorage(file, { prefix });
      await storage.close();
    }
    verifyDictionary(studio.db);
  } finally { studio.close(); }
});

test('a table name collision rolls back the rename without replacing either dataset', t => {
  const file = path.join(fixture(t), DATABASE_NAME);
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE conversations(id); CREATE TABLE settings(key); CREATE TABLE weave_settings(key); PRAGMA user_version=58');
  db.close();
  assert.throws(() => createStudioDatabase(file), /weave_settings/);
  const reopened = new DatabaseSync(file);
  try {
    assert.equal(reopened.prepare('PRAGMA user_version').get().user_version, 58);
    assert.equal(reopened.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('conversations','settings','weave_settings')").get().n, 3);
  } finally { reopened.close(); }
});

test('project and remote data directories isolate dev (.weave-dev) from prod (.weave)', () => {
  const prevDev = process.env.PI_STUDIO_DEV;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  try {
    delete process.env.PI_STUDIO_USER_DATA;
    delete process.env.PI_STUDIO_DEV;
    assert.equal(projectDataDirectoryName(), '.weave');
    assert.equal(projectDataDirectory('/tmp/demo', 'skills'), path.join(path.resolve('/tmp/demo'), '.weave', 'skills'));
    assert.equal(remoteRunsBaseDir(), '$HOME/.weave');

    process.env.PI_STUDIO_DEV = '1';
    assert.equal(projectDataDirectoryName(), '.weave-dev');
    assert.equal(projectDataDirectory('/tmp/demo', 'skills'), path.join(path.resolve('/tmp/demo'), '.weave-dev', 'skills'));
    assert.equal(remoteRunsBaseDir(), '$HOME/.weave-dev');
  } finally {
    if (prevDev === undefined) delete process.env.PI_STUDIO_DEV;
    else process.env.PI_STUDIO_DEV = prevDev;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
  }
});
