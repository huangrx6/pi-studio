/**
 * 全局设置、密钥加密存储与 MCP OAuth 状态仓库（从 studio-db.cjs 拆分）。
 */

const { createHmac, randomBytes } = require('node:crypto');
const migrationKey = randomBytes(32);
const {
  encryptValue,
  encryptValueAsync,
  secureStorageAsyncAvailable,
} = require('../secure-value.cjs');
const {
  decryptValueForRead,
  decryptValueForReadAsync,
  encode,
  json,
} = require('./db-helpers.cjs');

class SettingsRepo {
  supportsAsyncSecureStorage() {
    return secureStorageAsyncAvailable();
  }

  getSetting(key, fallback) {
    const row = this.db.prepare('SELECT value FROM weave_settings WHERE key = ?').get(key);
    return row ? json(row.value, fallback) : fallback;
  }

  getSettingWithRecovery(key, fallback, normalize) {
    const row = this.db.prepare('SELECT value FROM weave_settings WHERE key = ?').get(key);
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
        UPDATE weave_settings SET value = ?, updated_at = ?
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
      INSERT INTO weave_settings(key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, encode(value), at);
    return value;
  }

  deleteSetting(key) {
    this.db.prepare('DELETE FROM weave_settings WHERE key = ?').run(key);
  }

  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM weave_settings ORDER BY key').all();
    return Object.fromEntries(rows.map((row) => [row.key, json(row.value, null)]));
  }

  // A preview is valid only for this exact set of encrypted inputs. Include
  // connection changes even when the stored authentication fields did not change.
  credentialMigrationSource() {
    const providers = this.db.prepare(`
      SELECT c.provider_id AS id, c.value, c.updated_at, p.base_url, p.models_url, p.updated_at AS provider_updated_at
      FROM weave_credentials c JOIN weave_model_providers p ON c.provider_id = p.id ORDER BY c.provider_id
    `).all();
    const servers = this.db.prepare('SELECT name, transport, command, args, url, env, headers, updated_at FROM weave_mcp_servers ORDER BY name').all();
    const secrets = this.db.prepare('SELECT name, value FROM weave_secret_values ORDER BY name').all();
    const revision = createHmac('sha256', migrationKey)
      .update(JSON.stringify(['credential-migration-v1', providers, servers, secrets])).digest('hex');
    return { revision, providers, servers, secrets };
  }

  // All encryption finishes before the SQLite write lock is taken.
  commitCredentialMigration({ revision, secrets, providers, servers }) {
    return this.transaction(() => {
      if (this.credentialMigrationSource().revision !== revision) return false;
      const at = Date.now();
      const insert = this.db.prepare('INSERT INTO weave_secret_values(name, value, updated_at) VALUES (?, ?, ?)');
      for (const [name, envelope] of secrets) insert.run(name, encode(envelope), at);
      for (const [id, envelope] of providers) this.writeCredentialEnvelope(id, envelope, at);
      const update = this.db.prepare(`
        UPDATE weave_mcp_servers SET env = COALESCE(?, env), headers = COALESCE(?, headers), updated_at = ?
        WHERE name = ?
      `);
      for (const [name, fields] of servers) {
        update.run(fields.env ? encode(fields.env) : null, fields.headers ? encode(fields.headers) : null, at, name);
      }
      return true;
    });
  }

  listSecretNames() {
    return this.db.prepare('SELECT name, updated_at FROM weave_secret_values ORDER BY name')
      .all()
      .map((row) => ({ name: row.name, updatedAt: row.updated_at }));
  }

  readSecretValues() {
    const rows = this.db.prepare('SELECT name, value FROM weave_secret_values ORDER BY name').all();
    return Object.fromEntries(rows.flatMap((row) => {
      const value = decryptValueForRead(json(row.value, undefined));
      return typeof value === 'string' ? [[row.name, value]] : [];
    }));
  }

  async readSecretValueAsync(name) {
    const row = this.db.prepare('SELECT value FROM weave_secret_values WHERE name = ?').get(name);
    return row ? decryptValueForReadAsync(json(row.value, undefined)) : undefined;
  }

  async readSecretValuesAsync() {
    const rows = this.db.prepare('SELECT name, value FROM weave_secret_values ORDER BY name').all();
    const values = await Promise.all(rows.map(async (row) => {
      const value = await decryptValueForReadAsync(json(row.value, undefined));
      return typeof value === 'string' ? [row.name, value] : undefined;
    }));
    return Object.fromEntries(values.filter(Boolean));
  }

  writeSecretValue(name, value) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO weave_secret_values(name, value, updated_at) VALUES (?, ?, ?)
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
      INSERT INTO weave_secret_values(name, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(name, encode(encrypted), at);
    return { name, updatedAt: at };
  }

  deleteSecretValue(name) {
    this.db.prepare('DELETE FROM weave_secret_values WHERE name = ?').run(name);
  }

  readMcpOAuthState(serverUrl) {
    const row = this.db.prepare('SELECT value FROM weave_mcp_oauth_states WHERE server_url = ?')
      .get(serverUrl);
    return row ? decryptValueForRead(json(row.value, undefined)) : undefined;
  }

  async readMcpOAuthStateAsync(serverUrl) {
    const row = this.db.prepare('SELECT value FROM weave_mcp_oauth_states WHERE server_url = ?')
      .get(serverUrl);
    return row ? decryptValueForReadAsync(json(row.value, undefined)) : undefined;
  }

  writeMcpOAuthState(serverUrl, value) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO weave_mcp_oauth_states(server_url, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(server_url) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(serverUrl, encode(encryptValue(value)), at);
  }

  async writeMcpOAuthStateAsync(serverUrl, value) {
    const at = Date.now();
    const encrypted = await encryptValueAsync(value);
    this.db.prepare(`
      INSERT INTO weave_mcp_oauth_states(server_url, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(server_url) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(serverUrl, encode(encrypted), at);
  }

  deleteMcpOAuthState(serverUrl) {
    this.db.prepare('DELETE FROM weave_mcp_oauth_states WHERE server_url = ?').run(serverUrl);
  }

}

module.exports = { settingsRepoPrototype: SettingsRepo.prototype };
