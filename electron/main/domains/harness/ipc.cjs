const { ipcMain } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const {
  deleteHarnessProfile,
  getHarnessSettings,
  resetHarnessProfile,
  saveHarnessProfile,
  saveRuntimePolicy,
  selectHarnessProfile,
} = require('../../core/app-settings.cjs');

function runtimeRefresh(reason) {
  return {
    status: 'ready',
    revision: Date.now(),
    reason,
    appliedSessions: 0,
    pendingSessions: 0,
    failedSessions: 0,
    background: false,
    message: '配置已热更新',
    errors: [],
    at: Date.now(),
  };
}

function registerHarnessIpc() {
  ipcMain.handle('pi:harness-settings', async (_event, cwd) => (
    getHarnessSettings(typeof cwd === 'string' ? cwd : DEFAULT_CWD)
  ));

  ipcMain.handle('pi:save-harness-profile', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const harness = saveHarnessProfile({ ...payload, cwd });
    return { ...harness, runtimeRefresh: runtimeRefresh('编码 Harness') };
  });

  ipcMain.handle('pi:select-harness-profile', async (_event, payload = {}) => {
    if (!['global', 'workspace', 'inherit', 'temporary'].includes(payload.scope)) {
      throw new Error('Harness 应用范围无效');
    }
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
    const harness = selectHarnessProfile({ ...payload, cwd });
    return { ...harness, runtimeRefresh: runtimeRefresh('编码 Harness') };
  });

  ipcMain.handle('pi:reset-harness-profile', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const harness = resetHarnessProfile({ ...payload, cwd });
    return { ...harness, runtimeRefresh: runtimeRefresh('编码 Harness') };
  });

  ipcMain.handle('pi:delete-harness-profile', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const harness = deleteHarnessProfile({ ...payload, cwd });
    return { ...harness, runtimeRefresh: runtimeRefresh('编码 Harness') };
  });

  ipcMain.handle('pi:save-runtime-policy', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    saveRuntimePolicy(payload.policy);
    return {
      ...getHarnessSettings(cwd),
      runtimeRefresh: runtimeRefresh('Durable 运行策略'),
    };
  });
}

module.exports = { registerHarnessIpc };
