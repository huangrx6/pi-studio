const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-temp-chat-mgmt-'));
process.env.PI_STUDIO_DB = path.join(tmpDir, 'studio.sqlite');

const { DatabaseSync } = require('node:sqlite');
const { StudioDatabase, closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  renameTemporaryChat,
  setTemporaryChatArchived,
  deleteTemporaryChat,
  temporaryHistory,
} = require('../../electron/main/domains/temporary-chat/temporary-chat.cjs');

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('temporary chats support manual rename, archive/unarchive, and full delete with durable cleanup', async () => {
  const db = getStudioDatabase();
  db.createTemporaryChat({
    id: 'temp-1',
    durableId: 101,
    title: '初始提问标题',
    titleSource: 'auto-pending',
    modelRef: 'openai/gpt-4o',
    thinkingLevel: 'medium',
    hasImages: false,
  });
  db.createTemporaryChat({
    id: 'temp-2',
    durableId: 102,
    title: '第二段临时对话',
    titleSource: 'auto',
    modelRef: 'openai/gpt-4o',
    thinkingLevel: 'off',
    hasImages: false,
  });

  // Simulate pi_temporary_* durable tables to verify cleanup on delete.
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS weave_temporary_conversations (id INTEGER PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS weave_temporary_entries (id INTEGER PRIMARY KEY, conversation_id INTEGER);
    INSERT INTO weave_temporary_conversations (id) VALUES (101), (102);
    INSERT INTO weave_temporary_entries (id, conversation_id) VALUES (1, 101), (2, 102);
  `);

  // Rename marks titleSource as manual and rejects empty titles.
  assert.throws(() => renameTemporaryChat('temp-1', '   '), /会话标题不能为空/);
  const renamed = renameTemporaryChat('temp-1', '  API 限流方案讨论  ');
  assert.equal(renamed.title, 'API 限流方案讨论');
  assert.equal(renamed.titleSource, 'manual');

  // Archive hides from default list but keeps in includeArchived list.
  const archived = setTemporaryChatArchived('temp-1', true);
  assert.equal(archived.archived, true);
  assert.deepEqual(temporaryHistory().map((row) => row.id), ['temp-2']);
  const all = temporaryHistory({ includeArchived: true });
  assert.equal(all.length, 2);
  assert.equal(all.find((row) => row.id === 'temp-1')?.archived, true);

  // Unarchive restores to active list.
  const restored = setTemporaryChatArchived('temp-1', false);
  assert.equal(restored.archived, false);
  assert.equal(temporaryHistory().length, 2);

  // Delete removes from temporary_chats and cleans up pi_temporary_* rows for that durableId only.
  const result = await deleteTemporaryChat(1, 'temp-1');
  assert.deepEqual(result, { ok: true, deleted: true });
  assert.equal(db.getTemporaryChat('temp-1'), undefined);
  assert.deepEqual(temporaryHistory({ includeArchived: true }).map((row) => row.id), ['temp-2']);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM weave_temporary_conversations WHERE id = 101').get().c, 0);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM weave_temporary_entries WHERE conversation_id = 101').get().c, 0);
  assert.equal(db.db.prepare('SELECT COUNT(*) AS c FROM weave_temporary_conversations WHERE id = 102').get().c, 1);
});

test('migrating an existing v44 database adds temporary_chats columns before indexing archived', () => {
  const legacyPath = path.join(tmpDir, 'legacy-v44.sqlite');
  const raw = new DatabaseSync(legacyPath);
  raw.exec(`
    CREATE TABLE weave_temporary_chats (
      id TEXT PRIMARY KEY,
      durable_id INTEGER NOT NULL UNIQUE,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      model_ref TEXT NOT NULL,
      thinking_level TEXT NOT NULL,
      has_images INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO weave_temporary_chats (id, durable_id, title, created_at, updated_at, model_ref, thinking_level, has_images)
    VALUES ('legacy-1', 7, '旧版临时对话', 1000, 2000, 'openai/gpt-4o', 'off', 0);
    PRAGMA user_version = 44;
  `);
  raw.close();

  const migrated = new StudioDatabase(legacyPath);
  try {
    const row = migrated.getTemporaryChat('legacy-1');
    assert.ok(row);
    assert.equal(row.title, '旧版临时对话');
    assert.equal(row.titleSource, 'auto');
    assert.equal(row.archived, false);
    assert.deepEqual(row.mountedPlugins, []);
    const updated = migrated.updateTemporaryChat('legacy-1', { mountedPlugins: ['studio.ppt-studio', 'studio.ppt-studio'] });
    assert.deepEqual(updated.mountedPlugins, ['studio.ppt-studio']);
    assert.deepEqual(migrated.getTemporaryChat('legacy-1').mountedPlugins, ['studio.ppt-studio']);
    const idx = migrated.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'temporary_chats_archived_updated_idx'",
    ).get();
    assert.equal(idx?.name, 'temporary_chats_archived_updated_idx');
  } finally {
    migrated.close();
  }
});
