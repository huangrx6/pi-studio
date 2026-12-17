const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
const {
  expandSecretReferences,
  redactSecretValues,
  secretReferences,
  createSecretRedactor,
} = require('../../electron/main/domains/secrets/vault-store.cjs');
const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-secret-vault-'));
installElectronSafeStorage(test);

test.after(() => {
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('redaction handles short values, keys, overlapping values and split output chunks', () => {
  const secrets = { SHORT: 'ab', LONG: 'abc.def[ghi]', TOKEN: 'TOKEN' };
  const redactor = createSecretRedactor(secrets);
  const result = redactor.push('prefix abc.') + redactor.push('def[ghi] and ab') + redactor.push('', true);
  assert.equal(result, 'prefix {{secret:LONG}} and {{secret:SHORT}}');
  assert.deepEqual(redactor.redact({ ab: 'TOKEN {{secret:TOKEN}}' }), {
    '{{secret:SHORT}}': '{{secret:TOKEN}} {{secret:TOKEN}}',
  });
  assert.deepEqual(secretReferences(undefined), []);
});

test('secret placeholders expand only in tool arguments and redact exact values', () => {
  const input = {
    command: 'curl -H "Authorization: Bearer {{secret:TEST_TOKEN}}"',
    nested: ['prefix {{secret:TEST_TOKEN}} suffix'],
  };
  assert.deepEqual(secretReferences(input), ['TEST_TOKEN']);
  const expanded = expandSecretReferences(input, { TEST_TOKEN: 'secret-value-123' });
  assert.equal(expanded.names[0], 'TEST_TOKEN');
  assert.match(expanded.value.command, /secret-value-123/);
  assert.doesNotMatch(expanded.value.command, /\{\{secret:/);
  assert.deepEqual(redactSecretValues(expanded.value, {
    TEST_TOKEN: 'secret-value-123',
  }), input);
});

test('missing placeholders fail closed without exposing sibling secrets', () => {
  assert.throws(
    () => expandSecretReferences({ command: '{{secret:MISSING}}' }, {}),
    /未找到密钥：MISSING/,
  );
});

test('Studio database encrypts secret values and OAuth state at rest', () => {
  const database = createStudioDatabase(path.join(temporary, 'studio.sqlite'));
  try {
    database.writeSecretValue('TEST_TOKEN', 'secret-value-123');
    database.writeMcpOAuthState('https://mcp.example.test', {
      serverUrl: 'https://mcp.example.test',
      tokens: { access_token: 'oauth-access', token_type: 'Bearer' },
    });
    assert.deepEqual(database.readSecretValues(), {
      TEST_TOKEN: 'secret-value-123',
    });
    assert.equal(
      database.readMcpOAuthState('https://mcp.example.test').tokens.access_token,
      'oauth-access',
    );
    const secretRow = database.db.prepare(
      'SELECT value FROM weave_secret_values WHERE name = ?',
    ).get('TEST_TOKEN');
    const oauthRow = database.db.prepare(
      'SELECT value FROM weave_mcp_oauth_states WHERE server_url = ?',
    ).get('https://mcp.example.test');
    assert.doesNotMatch(secretRow.value, /secret-value-123/);
    assert.doesNotMatch(oauthRow.value, /oauth-access/);
  } finally {
    database.close();
  }
});

test('vault IPC checks stored usage again before deletion and keeps failed reconnects separate from writes', async t => {
  const { loadSettingsIpc } = require('./helpers/settings-ipc.cjs');
  const db = createStudioDatabase(path.join(temporary, 'vault-usage.sqlite'));
  t.after(() => db.close());
  const handlers = new Map();
  const value = 'private-fixture-value';
  const call = (name, arg) => handlers.get(name)({}, arg);
  let writes = 0;
  loadSettingsIpc('secrets', id => {
    if (id === 'electron') return { ipcMain: { handle: (name, fn) => handlers.set(name, fn) } };
    if (id === 'core/studio-db.cjs') return { getStudioDatabase: () => db };
    if (id === 'domains/secrets/config-references.cjs') return require('../../electron/main/domains/secrets/config-references.cjs');
    if (id === 'domains/secrets/secret-vault.cjs') return {
      listSecrets: () => db.listSecretNames(),
      removeSecret: name => db.deleteSecretValue(name),
      writeSecret: input => { writes++; return db.writeSecretValueAsync(input.name, input.value); },
    };
    if (id === 'domains/mcp/index.cjs') return { refreshMcpForSecret: async () => { throw new Error(value); } };
    throw new Error(id);
  }).registerSecretsIpc();
  const saved = await call('pi:secret-set', { name: 'KEY', value });
  assert.equal(writes, 1);
  assert.equal(saved.refreshFailed, true);
  assert.equal(JSON.stringify(saved).includes(value), false);
  db.writeCredential('gateway', { type: 'api_key', secretName: 'KEY' });
  assert.equal((await call('pi:secrets-list'))[0].uses, undefined);
  const linked = await call('pi:secrets-list', { includeUsage: true });
  assert.equal(linked[0].uses[0].id, 'gateway');
  assert.equal(JSON.stringify(linked).includes(value), false);
  await assert.rejects(call('pi:secret-remove', 'KEY'), /仍关联/);
  assert.equal(await db.readSecretValueAsync('KEY'), value);
  db.deleteCredential('gateway');
  await call('pi:secret-remove', 'KEY');
  assert.equal(await db.readSecretValueAsync('KEY'), undefined);
});

test('temporary registry reusing protected tools expands a credential exactly once', async () => {
  const { createSecretAwareRegistry } = require('../../electron/main/domains/secrets/secret-tool-runtime.cjs');
  const read = async () => ({ ONE: '{{secret:TWO}}', TWO: 'second-value' });
  let extension, received;
  const registry = () => createSecretAwareRegistry({ install(next) { extension = next; } }, read);
  registry().install({ name: 'test', tools: [{ async execute(input) { received = input; } }] });
  registry().install(extension);
  await extension.tools[0].execute({ token: '{{secret:ONE}}' }, {});
  assert.equal(received.token, '{{secret:TWO}}');
});
