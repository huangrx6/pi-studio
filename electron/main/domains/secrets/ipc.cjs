const { ipcMain } = require('electron');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { configuredSecretUses } = require('./config-references.cjs');
const { listSecrets, removeSecret, writeSecret } = require('./secret-vault.cjs');

function registerSecretsIpc() {
  ipcMain.handle('pi:secrets-migration-preview', () =>
    require('./credential-migration.cjs').previewCredentialMigration(getStudioDatabase()));
  ipcMain.handle('pi:secrets-migrate', (_event, input) =>
    require('./credential-migration.cjs').commitCredentialMigration(getStudioDatabase(), input));
  ipcMain.handle('pi:secrets-list', async (_event, options) => {
    const items = listSecrets();
    if (!options?.includeUsage || !items.length) return items;
    const uses = await configuredSecretUses(getStudioDatabase());
    return items.map(item => ({ ...item, uses: uses.get(item.name) || [] }));
  });
  ipcMain.handle('pi:secret-set', async (_event, payload = {}) => {
    const saved = await writeSecret(payload);
    try {
      await require('../mcp/index.cjs').refreshMcpForSecret(saved.name);
      return saved;
    } catch {
      // The encrypted write already committed. Never retry the write as part
      // of connection recovery, or expose the transport's error via IPC.
      return { ...saved, refreshFailed: true };
    }
  });
  ipcMain.handle('pi:secret-remove', async (_event, name) => {
    const uses = await configuredSecretUses(getStudioDatabase());
    if (uses.has(name)) throw new Error('该密钥仍关联模型或 MCP，请先在相应配置中移除引用。');
    removeSecret(name);
    return { ok: true };
  });
}

module.exports = { registerSecretsIpc };
