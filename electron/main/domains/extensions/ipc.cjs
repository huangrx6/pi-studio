const { dialog, ipcMain } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const {
  autoUpdateOfficialExtensions,
  extensionDistributionService,
  extensionHostSnapshot,
  importStudioExtension,
  officialExtensionService,
  officialExtensionsSnapshot,
  removeStudioExtension,
  setOfficialExtensionAutoUpdate,
  setStudioExtensionEnabled,
  setStudioExtensionTrusted,
  stableExtensionId,
} = require('./studio-extensions.cjs');
const { createExtensionInstallRecovery } = require('./extension-install-recovery.cjs');
const { createExtensionMutationRecovery } = require('./extension-mutation-recovery.cjs');
const { nativeExtensionConsent } = require('./extension-consent.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { getExtensionRegistryUrl, setExtensionRegistryUrl } = require('../../core/app-settings.cjs');
const { closeExtensionDataViews, closeReloadableExtensionDataViews } = require('../conversation/index.cjs');
const {
  reconcileRuntimeForWorkspace,
  refreshExtensionRuntime,
} = require('../../runtime/durable-runtime.cjs');
const {
  notifyExtensionsChanged,
  settingsWithRuntime,
} = require('../../services/settings-refresh.cjs');

function revokeInstalledProjectTrust({ scope, cwd, installed, trustBaseline }) {
  if (scope !== 'project' || !installed.contentChanged || !trustBaseline?.trusted) return false;
  const id = stableExtensionId(scope, installed.id);
  const db = getStudioDatabase();
  const current = db.getExtension(id);
  if (!current) return false;
  // A previous attempt may have committed the revoke before its follow-up read
  // failed. Do not write again, and never revoke a later explicit trust grant.
  if (!current.trusted) return true;
  if (current.contentHash !== trustBaseline.contentHash) return false;
  db.setExtensionTrusted(id, false, '', undefined, cwd);
  return true;
}

function registerExtensionsIpc() {
  let mutationRecovery;
  function extensionMutationRecovery() {
    mutationRecovery ??= createExtensionMutationRecovery({
      revokeTrust: revokeInstalledProjectTrust,
      closeViews: record => closeExtensionDataViews(record.id),
      readSettings: async record => {
        const snapshot = await settingsWithRuntime(record.cwd, '扩展更改', { notify: true });
        if (snapshot.runtimeRefresh?.status === 'error' || snapshot.runtimeRefresh?.failedSessions > 0) {
          throw new Error('Extension runtime projection requires recovery');
        }
        return snapshot;
      },
    });
    return mutationRecovery;
  }
  const mutationOwners = new WeakSet();
  function mutationOwner(sender) {
    if (sender.isDestroyed()) throw new Error('扩展更改窗口已关闭。');
    if (!mutationOwners.has(sender)) {
      mutationOwners.add(sender);
      sender.once('destroyed', () => mutationRecovery?.closeOwner(sender.id));
    }
    return sender.id;
  }
  const installRecovery = createExtensionInstallRecovery({
    revokeTrust: revokeInstalledProjectTrust,
    closeViews: record => closeExtensionDataViews(`${record.scope}:${record.installed.id}`),
    readSettings: async record => {
      const snapshot = await settingsWithRuntime(record.cwd, '扩展安装', { notify: true });
      if (snapshot.runtimeRefresh?.status === 'error' || snapshot.runtimeRefresh?.failedSessions > 0) {
        throw new Error('Extension runtime projection requires recovery');
      }
      return snapshot;
    },
  });
  const installOwners = new WeakSet();
  function installOwner(sender) {
    if (sender.isDestroyed()) throw new Error('扩展安装窗口已关闭。');
    if (!installOwners.has(sender)) {
      installOwners.add(sender);
      sender.once('destroyed', () => installRecovery.closeOwner(sender.id));
    }
    return sender.id;
  }

  ipcMain.handle('pi:add-extension', async (event, { scope, cwd } = {}) => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return undefined;
    await importStudioExtension(
      result.filePaths[0],
      scope === 'project' ? 'project' : 'user',
      typeof cwd === 'string' ? cwd : DEFAULT_CWD,
      nativeExtensionConsent(event, 'install'),
    );
    await closeReloadableExtensionDataViews();
    return settingsWithRuntime(
      typeof cwd === 'string' ? cwd : DEFAULT_CWD,
      '扩展',
      { notify: true },
    );
  });

  ipcMain.handle('pi:pick-extension-source', async (_event, { kind } = {}) => {
    const directory = kind === 'directory';
    const result = await dialog.showOpenDialog({
      properties: directory ? ['openDirectory'] : ['openFile'],
      filters: directory
        ? undefined
        : [{ name: 'Pi Studio Extension', extensions: ['zip', 'pi-extension'] }],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });

  ipcMain.handle('pi:extension-prepare', async (_event, payload = {}) => {
    const source = typeof payload.source === 'string' ? payload.source.trim() : '';
    if (!source) throw new Error('请输入扩展目录、扩展包或安装来源');
    const scope = payload.scope === 'project' ? 'project' : 'user';
    const workspace = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const registryUrl = payload.registryUrl === undefined
      ? getExtensionRegistryUrl()
      : setExtensionRegistryUrl(payload.registryUrl);
    return extensionDistributionService().prepare(source, {
      scope,
      cwd: workspace,
      registryUrl: registryUrl || undefined,
      expectedSha256: typeof payload.expectedSha256 === 'string'
        ? payload.expectedSha256
        : undefined,
      allowPrerelease: payload.allowPrerelease === true,
    });
  });

  ipcMain.handle('pi:extensions-check-updates', async (_event, payload = {}) => {
    const scope = payload.scope === 'project' ? 'project' : 'user';
    const workspace = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const registryUrl = payload.registryUrl === undefined
      ? getExtensionRegistryUrl()
      : setExtensionRegistryUrl(payload.registryUrl);
    return extensionDistributionService().checkUpdates({
      scope,
      cwd: workspace,
      registryUrl: registryUrl || undefined,
      allowPrerelease: payload.allowPrerelease === true,
    });
  });

  ipcMain.handle('pi:official-extensions', async (_event, { cwd } = {}) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    const update = await autoUpdateOfficialExtensions();
    if (update.updated.length > 0) {
      await closeReloadableExtensionDataViews();
      await refreshExtensionRuntime(workspace);
      notifyExtensionsChanged();
    }
    return {
      ...officialExtensionsSnapshot(),
      autoUpdate: update,
    };
  });

  ipcMain.handle('pi:official-extension-prepare', async (_event, { id } = {}) => {
    if (typeof id !== 'string' || !id) throw new Error('官方扩展 ID 无效');
    return officialExtensionService().prepare(id);
  });

  ipcMain.handle('pi:official-extension-auto-update', async (_event, { id, enabled } = {}) => {
    if (typeof id !== 'string' || !id) throw new Error('官方扩展 ID 无效');
    return setOfficialExtensionAutoUpdate(id, enabled === true);
  });

  ipcMain.handle('pi:extension-install', async (event, payload = {}) => {
    const workspace = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const scope = payload.scope === 'project' ? 'project' : 'user';
    const ownerId = installOwner(event.sender);
    // Capture old consent before committing. If this read fails, no installation
    // has occurred; later recovery can distinguish old trust from a new grant.
    const trustBaselines = scope === 'project' ? new Map(getStudioDatabase().listExtensions()
      .filter(row => row.scope === 'project')
      .map(row => [row.id, { trusted: row.trusted, contentHash: row.contentHash }])) : undefined;
    return installRecovery.install({ ownerId, scope, cwd: workspace, trustBaselines,
      install: () => extensionDistributionService().installPrepared(payload.token, {
        scope,
        cwd: workspace,
        acceptedPermissions: Array.isArray(payload.acceptedPermissions)
          ? payload.acceptedPermissions.filter((item) => typeof item === 'string')
          : [],
        acceptedProviderAccess: Array.isArray(payload.acceptedProviderAccess)
          ? payload.acceptedProviderAccess.filter((item) => typeof item === 'string')
          : [],
        acceptedRequirements: payload.acceptedRequirements === true,
        acceptedExecution: payload.acceptedExecution === true,
        confirmExecution: nativeExtensionConsent(event, 'install'),
        acceptedPublisherKey: payload.acceptedPublisherKey === true,
        trusted: scope === 'user',
      }),
    });
  });

  ipcMain.handle('pi:extension-install-refresh', (event, { token } = {}) => (
    installRecovery.refresh(event.sender.id, token)
  ));

  ipcMain.handle('pi:extension-install-recovery-dispose', (event, { token } = {}) => {
    installRecovery.dispose(event.sender.id, token);
  });

  ipcMain.handle('pi:extension-dispose', async (_event, { token } = {}) => {
    if (typeof token === 'string' && token) {
      extensionDistributionService().disposePrepared(token);
    }
  });

  ipcMain.handle('pi:extension-mutation-refresh', (event, { token } = {}) => (
    extensionMutationRecovery().refresh(event.sender.id, token)
  ));

  ipcMain.handle('pi:extension-mutation-recovery-dispose', (event, { token } = {}) => {
    extensionMutationRecovery().dispose(event.sender.id, token);
  });

  ipcMain.handle('pi:extension-rollback', async (event, payload = {}) => {
    const workspace = typeof payload.cwd === 'string' ? payload.cwd : DEFAULT_CWD;
    const scope = payload.scope === 'project' ? 'project' : 'user';
    const id = typeof payload.id === 'string'
      ? payload.id.replace(/^(?:user|project):/, '')
      : '';
    if (!id) throw new Error('扩展 ID 无效');
    const stableId = stableExtensionId(scope, id);
    const previous = scope === 'project' ? getStudioDatabase().getExtension(stableId) : undefined;
    const trustBaseline = previous ? { trusted: previous.trusted, contentHash: previous.contentHash } : undefined;
    return extensionMutationRecovery().mutate({
      ownerId: mutationOwner(event.sender), action: 'rollback', id: stableId, scope, cwd: workspace,
      trustBaseline, needsCloseViews: true,
      mutate: () => extensionDistributionService().rollback(id, { scope, cwd: workspace }),
    });
  });

  ipcMain.handle('pi:extension-registry-set', async (_event, { url } = {}) => ({
    extensionRegistryUrl: setExtensionRegistryUrl(url),
  }));

  ipcMain.handle('pi:extension-publisher-trust', async () => (
    extensionDistributionService().publisherTrustSnapshot()
  ));

  ipcMain.handle('pi:extension-publisher-revoke', async (_event, payload = {}) => (
    extensionDistributionService().revokePublisherKey({
      publisher: payload.publisher,
      keyId: payload.keyId,
    })
  ));

  ipcMain.handle('pi:extensions-snapshot', async (_event, cwd) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    await reconcileRuntimeForWorkspace(workspace);
    return extensionHostSnapshot();
  });

  ipcMain.handle('pi:extensions-reload', async (_event, cwd) => {
    await closeReloadableExtensionDataViews();
    return refreshExtensionRuntime(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:extensions-enable', async (event, { id, enabled, cwd } = {}) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    return extensionMutationRecovery().mutate({
      ownerId: mutationOwner(event.sender), action: 'enable', id, cwd: workspace, needsCloseViews: !enabled,
      mutate: () => setStudioExtensionEnabled(id, enabled, workspace),
    });
  });

  ipcMain.handle('pi:extensions-trust', async (event, { id, trusted, cwd } = {}) => {
    if (typeof trusted !== 'boolean') throw new Error('扩展信任状态无效。');
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    return extensionMutationRecovery().mutate({
      ownerId: mutationOwner(event.sender), action: 'trust', id, cwd: workspace, needsCloseViews: !trusted,
      mutate: () => setStudioExtensionTrusted(id, trusted, workspace, nativeExtensionConsent(event, 'settings')),
    });
  });

  ipcMain.handle('pi:remove-extension', async (event, { id, cwd, preserveData } = {}) => {
    const workspace = typeof cwd === 'string' ? cwd : DEFAULT_CWD;
    return extensionMutationRecovery().mutate({
      ownerId: mutationOwner(event.sender), action: 'remove', id, cwd: workspace, needsCloseViews: true,
      mutate: () => removeStudioExtension(id, workspace, { preserveData: preserveData !== false }),
    });
  });
}

module.exports = { registerExtensionsIpc };
