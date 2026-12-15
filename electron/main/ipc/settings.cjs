const { ipcMain } = require('electron');
const { DEFAULT_CWD } = require('../core/state.cjs');
const { reconcileRuntimeForWorkspace } = require('../runtime/durable-runtime.cjs');
const { settingsSnapshot } = require('../services/settings.cjs');

function registerSettingsIpc() {
  ipcMain.handle('pi:settings', async (_event, cwd) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    await reconcileRuntimeForWorkspace(workspace);
    return settingsSnapshot(workspace);
  });
}

module.exports = { registerSettingsIpc };
