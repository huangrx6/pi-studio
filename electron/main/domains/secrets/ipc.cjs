const { ipcMain } = require('electron');
const {
  listSecrets,
  removeSecret,
  writeSecret,
} = require('./secret-vault.cjs');

function registerSecretsIpc() {
  ipcMain.handle('pi:secrets-list', () => listSecrets());
  ipcMain.handle('pi:secret-set', (_event, payload = {}) => writeSecret(payload));
  ipcMain.handle('pi:secret-remove', (_event, name) => {
    removeSecret(name);
    return { ok: true };
  });
}

module.exports = { registerSecretsIpc };
