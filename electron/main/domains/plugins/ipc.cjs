const fs = require('node:fs');
const { dialog, ipcMain } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const { refreshExtensionRuntime } = require('../../runtime/durable-runtime.cjs');
const { settingsSnapshot } = require('../../services/settings.cjs');
const {
  addPluginSource,
  listPluginSources,
  pluginMarketSnapshot,
  removePluginSource,
  resolveMarketInstallSource,
  setPluginSourceEnabled,
} = require('./plugin-catalog.cjs');
const { assertPluginInstallSender, confirmPluginInstall } = require('./plugin-install-review.cjs');
const {
  disposePreparedPlugin,
  getPreparedPluginExecutionReview,
  installPreparedPlugin,
  listInstalledPlugins,
  preparePluginInstall,
  setPluginEnabled,
  uninstallPlugin,
} = require('./plugin-distribution.cjs');
const { notifyExtensionsChanged } = require('../../services/settings-refresh.cjs');

function registerPluginsIpc() {
  ipcMain.handle('pi:pick-plugin-source', async (_event, { kind } = {}) => {
    const directory = kind !== 'package';
    const result = await dialog.showOpenDialog({
      properties: directory ? ['openDirectory'] : ['openFile'],
      filters: directory
        ? undefined
        : [{ name: 'Pi Studio Plugin', extensions: ['zip', 'pi-plugin'] }],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });

  ipcMain.handle('pi:plugin-prepare', async (_event, payload = {}) => {
    const source = typeof payload.source === 'string' ? payload.source.trim() : '';
    if (!source) throw new Error('请选择插件目录或插件包');
    return preparePluginInstall(source, payload);
  });

  ipcMain.handle('pi:plugin-install', async (event, payload = {}) => {
    assertPluginInstallSender(event);
    const token = typeof payload.token === 'string' ? payload.token : '';
    if (!token) throw new Error('缺少安装预览');
    const review = getPreparedPluginExecutionReview(token);
    if (review && !await confirmPluginInstall(event, review)) return { cancelled: true };
    assertPluginInstallSender(event);
    const result = installPreparedPlugin(token, {
      enabled: payload.enabled,
      confirmExecution: details => Boolean(review && details.id === review.execution.id &&
        details.contentHash === review.execution.contentHash),
    });
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    try {
      await refreshExtensionRuntime(cwd);
    } catch {
      // Projection refresh is best-effort; install already committed.
    }
    notifyExtensionsChanged();
    return {
      ...result,
      settings: await settingsSnapshot(cwd),
    };
  });

  ipcMain.handle('pi:plugin-dispose', async (_event, { token } = {}) => (
    disposePreparedPlugin(token)
  ));

  ipcMain.handle('pi:plugin-uninstall', async (_event, payload = {}) => {
    const id = typeof payload.id === 'string' ? payload.id.trim() : '';
    if (!id) throw new Error('插件 ID 无效');
    const result = uninstallPlugin(id, payload);
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    try {
      await refreshExtensionRuntime(cwd);
    } catch { /* ignore */ }
    notifyExtensionsChanged();
    return {
      ...result,
      settings: await settingsSnapshot(cwd),
    };
  });

  ipcMain.handle('pi:plugin-set-enabled', async (_event, payload = {}) => {
    const id = typeof payload.id === 'string' ? payload.id.trim() : '';
    if (!id || typeof payload.enabled !== 'boolean') throw new Error('参数无效');
    const plugin = setPluginEnabled(id, payload.enabled);
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    try {
      await refreshExtensionRuntime(cwd);
    } catch { /* ignore */ }
    notifyExtensionsChanged();
    return {
      plugin,
      settings: await settingsSnapshot(cwd),
    };
  });

  ipcMain.handle('pi:plugins-list', async () => listInstalledPlugins());

  ipcMain.handle('pi:plugin-market', async (_event, payload = {}) => pluginMarketSnapshot(payload || {}));
  ipcMain.handle('pi:plugin-sources', async () => listPluginSources());
  ipcMain.handle('pi:plugin-source-add', async (_event, payload = {}) => addPluginSource(payload || {}));
  ipcMain.handle('pi:plugin-source-set-enabled', async (_event, payload = {}) => {
    const id = typeof payload.id === 'string' ? payload.id.trim() : '';
    if (!id || typeof payload.enabled !== 'boolean') throw new Error('参数无效');
    return setPluginSourceEnabled(id, payload.enabled);
  });
  ipcMain.handle('pi:plugin-source-remove', async (_event, id) => {
    const sourceId = typeof id === 'string' ? id.trim() : '';
    if (!sourceId) throw new Error('源 ID 无效');
    return removePluginSource(sourceId);
  });
  ipcMain.handle('pi:plugin-market-prepare', async (_event, payload = {}) => {
    const pluginId = typeof payload.id === 'string' ? payload.id.trim() : '';
    if (!pluginId) throw new Error('插件 ID 无效');
    const resolved = await resolveMarketInstallSource(pluginId, payload);
    try {
      return await preparePluginInstall(resolved.source, {
        expectedSha256: resolved.expectedSha256 || undefined,
      });
    } finally {
      if (resolved.cleanup) {
        try { fs.rmSync(resolved.cleanup, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
  });
  ipcMain.handle('pi:pick-plugin-registry-file', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Plugin registry', extensions: ['json'] }],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle('pi:pick-plugin-source-directory', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    return result.canceled ? undefined : result.filePaths[0];
  });
}

module.exports = { registerPluginsIpc };
