const { ipcMain } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const {
  refreshExtensionRuntime,
  reconcileRuntimeForWorkspace,
} = require('../../runtime/durable-runtime.cjs');
const { settingsSnapshot } = require('../../services/settings.cjs');
const {
  agentToolCatalog,
  deleteToolProfile,
  getToolProfilesSnapshot,
  resetToolProfile,
  saveInstalledToolSelection,
  saveToolProfile,
  selectToolProfile,
  temporaryCapabilitiesSnapshot,
} = require('./tool-selection.cjs');

function runtimeRefresh(reason, status = 'ready', message = '配置已热更新') {
  return {
    status,
    revision: Date.now(),
    reason,
    appliedSessions: 0,
    pendingSessions: 0,
    failedSessions: 0,
    background: false,
    message,
    errors: [],
    at: Date.now(),
  };
}

async function settingsWithRuntime(cwd, reason) {
  try {
    await refreshExtensionRuntime(cwd);
    return {
      ...await settingsSnapshot(cwd),
      runtimeRefresh: runtimeRefresh(reason),
    };
  } catch (error) {
    return {
      ...await settingsSnapshot(cwd),
      runtimeRefresh: {
        ...runtimeRefresh(reason, 'error', '运行时刷新失败'),
        errors: [error instanceof Error ? error.message : String(error)],
      },
    };
  }
}

function registerToolsIpc() {
  ipcMain.handle('pi:agent-tool-catalog', async (_event, { cwd, refresh } = {}) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    await reconcileRuntimeForWorkspace(workspace);
    return agentToolCatalog(Boolean(refresh));
  });

  ipcMain.handle('pi:set-agent-tools', async (_event, { tools, cwd } = {}) => {
    saveInstalledToolSelection(tools);
    return settingsWithRuntime(
      typeof cwd === 'string' ? cwd : DEFAULT_CWD,
      '智能体工具权限',
    );
  });

  ipcMain.handle('pi:tool-profiles-get', (_event, cwd) => (
    getToolProfilesSnapshot(typeof cwd === 'string' ? cwd : DEFAULT_CWD)
  ));

  ipcMain.handle('pi:save-tool-profile', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const toolProfiles = saveToolProfile({ ...payload, cwd });
    const temporaryCapabilities = await temporaryCapabilitiesSnapshot();
    return { toolProfiles, temporaryCapabilities, runtimeRefresh: runtimeRefresh('智能体工具') };
  });

  ipcMain.handle('pi:select-tool-profile', async (_event, payload = {}) => {
    if (!['global', 'workspace', 'inherit', 'temporary'].includes(payload.scope)) {
      throw new Error('工具方案应用范围无效');
    }
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
    const toolProfiles = selectToolProfile({ ...payload, cwd });
    const temporaryCapabilities = await temporaryCapabilitiesSnapshot();
    return { toolProfiles, temporaryCapabilities, runtimeRefresh: runtimeRefresh('智能体工具') };
  });

  ipcMain.handle('pi:reset-tool-profile', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const toolProfiles = resetToolProfile({ ...payload, cwd });
    const temporaryCapabilities = await temporaryCapabilitiesSnapshot();
    return { toolProfiles, temporaryCapabilities, runtimeRefresh: runtimeRefresh('智能体工具') };
  });

  ipcMain.handle('pi:delete-tool-profile', async (_event, payload = {}) => {
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const toolProfiles = deleteToolProfile({ ...payload, cwd });
    const temporaryCapabilities = await temporaryCapabilitiesSnapshot();
    return { toolProfiles, temporaryCapabilities, runtimeRefresh: runtimeRefresh('智能体工具') };
  });

  ipcMain.handle('pi:temporary-capabilities', async () => temporaryCapabilitiesSnapshot());
}

module.exports = { registerToolsIpc };
