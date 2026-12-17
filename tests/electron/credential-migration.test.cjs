const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { previewCredentialMigration, commitCredentialMigration } = require('../../electron/main/domains/secrets/credential-migration.cjs');
const { configuredSecretUses, resolveProviderCredential } = require('../../electron/main/domains/secrets/config-references.cjs');
const { getCachedSecretValues, clearSecretRedactionCache } = require('../../electron/main/domains/secrets/secret-vault.cjs');

const storage = installElectronSafeStorage(test);
const token = 'synthetic-private-value';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-vault-migrate-'));
  const db = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => { db.close(); clearSecretRedactionCache(); fs.rmSync(dir, { recursive: true, force: true }); });
  const provider = (id, credential) => {
    db.upsertProvider({ id, name: id, api: 'openai-completions', baseUrl: 'https://fixture.invalid', enabled: true });
    db.writeCredential(id, credential);
  };
  provider('model-a', { type: 'api_key', key: token });
  provider('login', { type: 'oauth', access: 'oauth-private' });
  provider('linked', { type: 'api_key', secretName: 'OLD' });
  db.writeSecretValue('OLD', 'already-private');
  db.writeSecretValue('MODEL_A_API_KEY', 'occupied-private');
  db.upsertMcpServer({ name: 'demo', command: 'fixture', transport: 'stdio', enabled: false,
    args: ['--flag'], description: 'preserved', env: {
      TOKEN: token, CLIENT_SECRET: 'already-private', OTHER: 'custom-private', PORT: '3000',
      SKIP: '${REPO_TOKEN}', LINKED: '{{secret:OLD}}', MIXED: 'a-{{secret:OLD}}', EMPTY: '',
    }, headers: { Authorization: 'Bearer ' + token, 'X-API-Key': 'second-private', 'User-Agent': 'Keep' } });
  return db;
}
const selection = plan => ({ revision: plan.revision, indices: plan.items.filter(item => item.recommended).map(item => item.index) });

test('migration projects metadata only, deduplicates, preserves MCP syntax and is repeatable', async t => {
  const db = fixture(t);
  const before = db.credentialMigrationSource();
  const plan = await previewCredentialMigration(db);
  assert.doesNotMatch(JSON.stringify(plan), /private|3000|REPO_TOKEN|Bearer/);
  assert.deepEqual(db.credentialMigrationSource(), before);
  assert.equal(plan.items.find(item => item.field === 'API Key').name, 'MODEL_A_API_KEY_2');
  assert.equal(plan.items.find(item => item.field === 'CLIENT_SECRET').reuse, true);
  assert.deepEqual(plan.items.filter(item => !item.recommended).map(item => item.field), ['OTHER', 'PORT', 'User-Agent']);
  const result = await commitCredentialMigration(db, selection(plan));
  assert.deepEqual(result, { migrated: 5, created: 2, reused: 1 });
  assert.ok(getCachedSecretValues().includes(token));
  const cred = db.readCredential('model-a');
  assert.deepEqual(cred, { type: 'api_key', secretName: 'MODEL_A_API_KEY_2' });
  assert.equal((await resolveProviderCredential(cred, db)).key, token);
  assert.deepEqual(db.readCredential('login'), { type: 'oauth', access: 'oauth-private' });
  assert.deepEqual(db.readCredential('linked'), { type: 'api_key', secretName: 'OLD' });
  assert.equal(db.readSecretValues().MODEL_A_API_KEY, 'occupied-private');
  const server = db.getMcpServer('demo', { includeSecrets: true });
  assert.equal(server.enabled, false);
  assert.deepEqual(server.args, ['--flag']);
  assert.equal(server.description, 'preserved');
  assert.deepEqual(server.env, { TOKEN: '{{secret:MODEL_A_API_KEY_2}}', CLIENT_SECRET: '{{secret:OLD}}',
    OTHER: 'custom-private', PORT: '3000', SKIP: '${REPO_TOKEN}', LINKED: '{{secret:OLD}}', MIXED: 'a-{{secret:OLD}}', EMPTY: '' });
  assert.deepEqual(server.headers, { Authorization: 'Bearer {{secret:MODEL_A_API_KEY_2}}', 'X-API-Key': '{{secret:MCP_DEMO_X_API_KEY}}', 'User-Agent': 'Keep' });
  assert.equal((await configuredSecretUses(db)).get('MODEL_A_API_KEY_2').length, 3);
  assert.doesNotMatch(JSON.stringify(db.credentialMigrationSource()), /private/);
  assert.deepEqual(selection(await previewCredentialMigration(db)).indices, []);
  await assert.rejects(commitCredentialMigration(db, selection(plan)), /重新扫描/);
});

test('only selected fields migrate, and a custom field can be explicitly selected', async t => {
  const db = fixture(t);
  const { revision, items } = await previewCredentialMigration(db);
  const index = items.find(item => item.field === 'OTHER').index;
  const result = await commitCredentialMigration(db, { revision, indices: [index, index], name: 'OLD', value: 'not-accepted' });
  assert.equal(result.migrated, 1);
  assert.equal(db.readCredential('model-a').key, token);
  const env = db.getMcpServer('demo', { includeSecrets: true }).env;
  assert.equal(env.TOKEN, token);
  assert.equal(env.OTHER, '{{secret:MCP_DEMO_OTHER}}');
  assert.equal(db.readSecretValues().MCP_DEMO_OTHER, 'custom-private');
});

test('stale previews, invalid indices and concurrent changes during encryption never overwrite newer credentials', async t => {
  const db = fixture(t);
  const plan = await previewCredentialMigration(db);
  await assert.rejects(commitCredentialMigration(db, { revision: plan.revision, indices: [999] }), /重新扫描/);
  db.writeCredential('model-a', { type: 'api_key', key: 'newer-private' });
  await assert.rejects(commitCredentialMigration(db, selection(plan)), /重新扫描/);
  const latest = await previewCredentialMigration(db);
  const encrypt = storage.encryptString;
  let once = true;
  t.mock.method(storage, 'encryptString', value => {
    if (once) { once = false; db.writeSecretValue('EXTERNAL', 'other-change'); }
    return encrypt(value);
  });
  await assert.rejects(commitCredentialMigration(db, selection(latest)), /重新扫描/);
  assert.equal(db.readCredential('model-a').key, 'newer-private');
  assert.equal(db.readSecretValues().EXTERNAL, 'other-change');
  assert.equal(db.readSecretValues().MODEL_A_API_KEY_2, undefined);
});

test('a late SQLite error rolls back all vault rows and provider references', async t => {
  const db = fixture(t);
  const initial = db.credentialMigrationSource();
  db.db.exec("CREATE TRIGGER refuse_mcp BEFORE UPDATE ON weave_mcp_servers BEGIN SELECT RAISE(ABORT, 'private'); END");
  await assert.rejects(commitCredentialMigration(db, selection(await previewCredentialMigration(db))), /未迁移任何配置/);
  assert.deepEqual(db.credentialMigrationSource(), initial);
  assert.deepEqual(getCachedSecretValues(), []);
});

test('unavailable secure storage and encryption errors never return private error messages', async t => {
  const db = fixture(t);
  const initial = db.credentialMigrationSource();
  const plan = await previewCredentialMigration(db);
  t.mock.method(storage, 'encryptString', () => { throw new Error(token); });
  await assert.rejects(commitCredentialMigration(db, selection(plan)), e => !e.message.includes(token));
  t.mock.method(storage, 'isEncryptionAvailable', () => false);
  await assert.rejects(previewCredentialMigration(db), /安全存储/);
  assert.deepEqual(db.credentialMigrationSource(), initial);
});
