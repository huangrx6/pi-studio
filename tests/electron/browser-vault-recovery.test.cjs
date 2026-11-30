/**
 * A stored password list that cannot be decrypted must survive.
 *
 * safeStorage can stop decrypting older blobs while it still encrypts new ones
 * (keychain item recreated after re-signing, database copied to another machine
 * or OS user). Reading that as "no passwords" and writing the list back would
 * destroy every saved site password, so the vault has to refuse the write.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-vault-recovery-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

// Unit tests run outside Electron, so replace the Electron-backed envelope with a
// reversible stub whose "keychain" can be switched off in the middle of the test.
const secureValue = require('../../electron/main/domains/secrets/secure-value.cjs');
let keychainOpen = true;
secureValue.encryptValue = (value) => ({
  format: 'safeStorage-v1',
  data: Buffer.from(JSON.stringify(value), 'utf8').toString('base64'),
});
secureValue.decryptValue = (stored) => {
  if (!keychainOpen) throw new Error('keychain unavailable');
  return JSON.parse(Buffer.from(stored.data, 'base64').toString('utf8'));
};
secureValue.secureStorageAvailable = () => true;
secureValue.secureStorageAsyncAvailable = () => false;

const { closeStudioDatabase, getStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  listBrowserPasswords,
  removeBrowserPassword,
  revealBrowserPassword,
  upsertBrowserPassword,
} = require('../../electron/main/domains/browser/service/vault.cjs');

const PASSWORD_KEY = 'studio.browser.passwords';

function storedRows() {
  const stored = getStudioDatabase().getSetting(PASSWORD_KEY);
  return stored ? JSON.parse(Buffer.from(stored.data, 'base64').toString('utf8')) : [];
}

test.after(() => {
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('an unreadable password store is not overwritten by the next save', async () => {
  await upsertBrowserPassword({ origin: 'https://a.example', username: 'alice', password: 'pw-a' });
  await upsertBrowserPassword({ origin: 'https://b.example', username: 'bob', password: 'pw-b' });
  assert.equal(storedRows().length, 2);

  keychainOpen = false;
  try {
    const listed = await listBrowserPasswords();
    assert.equal(listed.locked, true);
    assert.equal(listed.available, true);
    assert.deepEqual(listed.passwords, []);
    assert.equal(storedRows().length, 2, 'ciphertext must stay untouched while locked');

    await assert.rejects(
      () => upsertBrowserPassword({ origin: 'https://c.example', username: 'carol', password: 'pw-c' }),
      /无法解锁/,
    );
    await assert.rejects(() => removeBrowserPassword(storedRows()[0].id), /无法解锁/);
    await assert.rejects(() => revealBrowserPassword(storedRows()[0].id), /无法解锁/);
    assert.equal(storedRows().length, 2, 'a rejected write must not touch the stored list');
  } finally {
    keychainOpen = true;
  }

  const recovered = await listBrowserPasswords();
  assert.equal(recovered.locked, false);
  assert.deepEqual(
    recovered.passwords.map((row) => row.username).sort(),
    ['alice', 'bob'],
  );
});

test('a corrupt store is reported as locked instead of being replaced', async () => {
  getStudioDatabase().setSetting(PASSWORD_KEY, { format: 'safeStorage-v1', data: 'bm90LWpzb24=' });
  const listed = await listBrowserPasswords();
  assert.equal(listed.locked, true);
  await assert.rejects(
    () => upsertBrowserPassword({ origin: 'https://d.example', username: 'dave', password: 'pw-d' }),
    /无法解锁/,
  );
  assert.deepEqual(getStudioDatabase().getSetting(PASSWORD_KEY), { format: 'safeStorage-v1', data: 'bm90LWpzb24=' });
});
