/**
 * Public domain boundary for Remote Hosts (`electron/main/domains/remote-hosts`).
 *
 * Other domains (such as `terminal/ipc.cjs` and `electron/main/index.cjs`) depend
 * ONLY on this file, never on internal implementation modules.
 */

const { createRemoteHostStore } = require('./host-store.cjs');
const { previewSshConfigImport } = require('./ssh-config-import.cjs');
const { connectSshWithJump, redactErrorText } = require('./ssh-client.cjs');
const { probeRemoteHost } = require('./host-probe.cjs');
const { createRemoteTerminalSessionManager } = require('./remote-terminal-sessions.cjs');
const { createRemoteTunnelsManager } = require('./remote-tunnels.cjs');
const { createRemoteWorkspacesManager } = require('./remote-workspaces.cjs');
const { createRemotePlacementsService } = require('./remote-reconciler.cjs');
const {
  HOST_COVER_EXTENSIONS,
  HOST_COVER_HOST,
  discardHostCoverMedia,
  hostCoverMimeTypeForPath,
  importHostCoverMedia,
  isHostCoverUrl,
  resolveHostCoverMediaPath,
} = require('./host-cover-media.cjs');

let defaultService;

function createRemoteHostsService(options = {}) {
  const store = options.store || createRemoteHostStore(options.storeOptions);
  const connectFn = options.connectFn || connectSshWithJump;
  const probeFn = options.probeFn || probeRemoteHost;
  const terminals = options.terminals || createRemoteTerminalSessionManager({
    connectFn,
    openShellFn: options.openShellFn,
    batchOutput: options.batchOutput ?? true,
  });

  async function resolveJumpInfo(hostRecord) {
    if (!hostRecord?.jumpHostId) return null;
    const jumpHost = store.getHost(hostRecord.jumpHostId);
    if (!jumpHost) {
      const err = new Error('所选跳板机不存在或已被删除');
      err.code = 'HOST_NOT_FOUND';
      throw err;
    }
    const jumpSecrets = await store.readHostSecrets(jumpHost.id);
    return { hostRecord: jumpHost, secrets: jumpSecrets };
  }

  async function connectHostById(hostId, connectOptions = {}) {
    const hostRecord = store.getHost(hostId);
    if (!hostRecord) {
      const err = new Error('远程主机不存在');
      err.code = 'HOST_NOT_FOUND';
      throw err;
    }
    const secrets = await store.readHostSecrets(hostId);
    const jumpInfo = await resolveJumpInfo(hostRecord);
    try {
      return await connectFn(hostRecord, secrets, jumpInfo, connectOptions);
    } catch (err) {
      const allSecrets = {
        ...secrets,
        ...(jumpInfo?.secrets
          ? {
            password: jumpInfo.secrets.password || secrets.password,
            privateKey: jumpInfo.secrets.privateKey || secrets.privateKey,
            passphrase: jumpInfo.secrets.passphrase || secrets.passphrase,
          }
          : {}),
      };
      err.message = redactErrorText(err?.message || String(err), secrets);
      if (jumpInfo?.secrets) {
        err.message = redactErrorText(err.message, jumpInfo.secrets);
      }
      err._secrets = allSecrets;
      throw err;
    }
  }

  const tunnels = options.tunnels || createRemoteTunnelsManager({
    database: options.database || options.storeOptions?.database,
    connectHost: connectHostById,
    onFingerprintMismatch: (affectedHostId) => {
      store.recordProbeResult(affectedHostId, { status: 'fingerprint_mismatch', latencyMs: null });
    },
  });

  const workspaces = options.workspaces || createRemoteWorkspacesManager({
    database: options.database || options.storeOptions?.database,
    connectHost: connectHostById,
    onFingerprintMismatch: (affectedHostId) => {
      store.recordProbeResult(affectedHostId, { status: 'fingerprint_mismatch', latencyMs: null });
    },
  });

  const placements = options.placements || createRemotePlacementsService({
    database: options.database || options.storeOptions?.database,
    hostStore: store,
    connectHost: connectHostById,
    execFn: options.execFn,
    homeInstanceId: options.homeInstanceId,
    runsBaseDir: options.runsBaseDir,
    onFingerprintMismatch: (affectedHostId) => {
      store.recordProbeResult(affectedHostId, { status: 'fingerprint_mismatch', latencyMs: null });
    },
  });

  function listHosts() {
    const counts = terminals.activeCountByHost();
    return store.listHosts().map((host) => ({
      ...host,
      activeTerminalCount: counts[host.id] || 0,
    }));
  }

  function getHost(id) {
    const host = store.getHost(id);
    if (!host) return null;
    const counts = terminals.activeCountByHost();
    return {
      ...host,
      activeTerminalCount: counts[host.id] || 0,
    };
  }

  async function saveHost(input) {
    const host = await store.saveHost(input);
    return getHost(host.id);
  }

  function deleteHost(id) {
    // Check dependent jump-host references before tearing down sessions.
    const dependents = store.listHosts().filter((h) => h.jumpHostId === id);
    if (dependents.length > 0) {
      const names = dependents.map((h) => h.name).slice(0, 3).join('、');
      throw new Error(`该主机正被「${names}」用作跳板机，请先解除跳板机绑定后再删除`);
    }
    terminals.closeByHost(id);
    tunnels.stopTunnelsByHost(id);
    return store.deleteHost(id);
  }

  function trustFingerprint(id, { algorithm, fingerprint, reset = false }) {
    const host = store.trustFingerprint(id, { algorithm, fingerprint, reset });
    return getHost(host.id);
  }

  async function probeHost(id, connectOptions = {}) {
    const host = store.getHost(id);
    if (!host) {
      return { ok: false, code: 'HOST_NOT_FOUND', message: '远程主机不存在' };
    }
    const secrets = await store.readHostSecrets(id);
    let jumpInfo = null;
    try {
      jumpInfo = await resolveJumpInfo(host);
    } catch (err) {
      return {
        ok: false,
        host: getHost(id),
        code: err?.code || 'HOST_NOT_FOUND',
        message: err instanceof Error ? err.message : String(err),
      };
    }

    let dispose = null;
    try {
      const connected = await connectFn(host, secrets, jumpInfo, connectOptions);
      dispose = connected.dispose || (() => {
        try { connected.client.end(); } catch { /* noop */ }
        try { connected.client.destroy(); } catch { /* noop */ }
      });
      const capabilities = await probeFn(connected.client, host);
      const updated = store.recordProbeResult(id, {
        status: 'reachable',
        latencyMs: connected.latencyMs,
        capabilities: {
          ...capabilities,
          lastError: '',
        },
      });
      return {
        ok: true,
        host: getHost(updated.id),
        latencyMs: connected.latencyMs,
        capabilities,
      };
    } catch (err) {
      const code = err?.code || 'CONNECTION_FAILED';
      let safeMessage = redactErrorText(err?.message || String(err), secrets);
      if (jumpInfo?.secrets) {
        safeMessage = redactErrorText(safeMessage, jumpInfo.secrets);
      }

      if (code === 'FINGERPRINT_UNTRUSTED') {
        return {
          ok: false,
          host: getHost(id),
          code,
          message: safeMessage,
          challenge: err.challenge,
        };
      }

      if (code === 'FINGERPRINT_MISMATCH') {
        const affectedHostId = err?.challenge?.hostId || id;
        const affectedHost = store.getHost(affectedHostId);
        store.recordProbeResult(affectedHostId, {
          status: 'fingerprint_mismatch',
          latencyMs: null,
          capabilities: {
            ...(affectedHost?.capabilities || {}),
            lastError: safeMessage,
          },
        });
        return {
          ok: false,
          host: getHost(id),
          code,
          message: safeMessage,
          challenge: err.challenge,
        };
      }

      const updated = store.recordProbeResult(id, {
        status: 'unreachable',
        latencyMs: null,
        capabilities: {
          ...(host.capabilities || {}),
          lastError: safeMessage,
        },
      });
      return {
        ok: false,
        host: getHost(updated.id),
        code,
        message: safeMessage,
      };
    } finally {
      if (dispose) {
        try { dispose(); } catch { /* noop */ }
      }
    }
  }

  function previewSshConfig(configPath) {
    return previewSshConfigImport({
      configPath,
      existingHosts: store.listHosts(),
    });
  }

  async function importSshConfig(entries = []) {
    if (!Array.isArray(entries)) throw new Error('导入条目必须是数组');
    const existing = store.listHosts();
    const existingKeys = new Set(existing.map((h) => `${h.username}@${h.host}:${h.port}`));
    const imported = [];
    let skipped = 0;

    for (const entry of entries) {
      const hostAddr = String(entry?.host || '').trim();
      const username = String(entry?.username || '').trim();
      const port = Number(entry?.port) || 22;
      if (!hostAddr || !username) {
        skipped += 1;
        continue;
      }
      const dedupeKey = `${username}@${hostAddr}:${port}`;
      if (existingKeys.has(dedupeKey)) {
        skipped += 1;
        continue;
      }
      const saved = await store.saveHost({
        name: String(entry.name || entry.alias || hostAddr).trim(),
        groupName: String(entry.groupName || '').trim(),
        tags: Array.isArray(entry.tags) ? entry.tags : [],
        riskTier: entry.riskTier || 'dev',
        host: hostAddr,
        port,
        username,
        authMethod: entry.privateKeyPath ? 'key-file' : 'agent',
        privateKeyPath: entry.privateKeyPath || '',
        defaultWorkdir: entry.defaultWorkdir || '',
      });
      existingKeys.add(dedupeKey);
      imported.push(getHost(saved.id));
    }

    return { imported, skipped };
  }

  async function createRemoteTerminalSession({ ownerId, id, remoteHostId, cols, rows, send, connectOptions }) {
    const hostRecord = store.getHost(remoteHostId);
    if (!hostRecord) throw new Error('远程主机不存在或已被删除');
    const secrets = await store.readHostSecrets(remoteHostId);
    const jumpInfo = await resolveJumpInfo(hostRecord);
    try {
      return await terminals.create({
        ownerId,
        id,
        hostRecord,
        secrets,
        jumpInfo,
        cols,
        rows,
        send,
        connectOptions,
      });
    } catch (err) {
      const code = err?.code || 'CONNECTION_FAILED';
      let safeMessage = redactErrorText(err?.message || String(err), secrets);
      if (jumpInfo?.secrets) {
        safeMessage = redactErrorText(safeMessage, jumpInfo.secrets);
      }
      if (code === 'FINGERPRINT_UNTRUSTED' || code === 'FINGERPRINT_MISMATCH') {
        if (code === 'FINGERPRINT_MISMATCH') {
          const affectedHostId = err?.challenge?.hostId || remoteHostId;
          store.recordProbeResult(affectedHostId, { status: 'fingerprint_mismatch', latencyMs: null });
        }
        return {
          id,
          title: hostRecord.name,
          shell: `ssh://${hostRecord.username}@${hostRecord.host}`,
          cwd: hostRecord.defaultWorkdir || '~',
          status: 'exited',
          createdAt: Date.now(),
          sequence: 0,
          createdNow: false,
          remoteHostId,
          fingerprintChallenge: err.challenge,
          errorCode: code,
          errorMessage: safeMessage,
        };
      }
      throw new Error(safeMessage);
    }
  }

  function shutdownRemoteHosts() {
    terminals.shutdown();
    tunnels.shutdown();
  }

  return {
    listHosts,
    getHost,
    saveHost,
    deleteHost,
    trustFingerprint,
    probeHost,
    previewSshConfig,
    importSshConfig,
    createRemoteTerminalSession,
    isRemoteTerminalSession: (id) => terminals.has(id),
    writeRemoteTerminal: (args) => terminals.write(args),
    resizeRemoteTerminal: (args) => terminals.resize(args),
    closeRemoteTerminal: (args) => terminals.close(args),
    closeOwnerRemoteTerminals: (ownerId) => terminals.closeOwner(ownerId),
    listTunnels: (hostId) => tunnels.listTunnels(hostId),
    getTunnel: (id) => tunnels.getTunnel(id),
    saveTunnel: (input) => tunnels.saveTunnel(input),
    deleteTunnel: (id) => tunnels.deleteTunnel(id),
    startTunnel: (id, opts) => tunnels.startTunnel(id, opts),
    stopTunnel: (id) => tunnels.stopTunnel(id),
    activeTunnelCount: () => tunnels.activeTunnelCount(),
    listWorkspaces: (hostId) => workspaces.listWorkspaces(hostId),
    getWorkspace: (id) => workspaces.getWorkspace(id),
    saveWorkspace: (input) => workspaces.saveWorkspace(input),
    deleteWorkspace: (id) => workspaces.deleteWorkspace(id),
    listWorkspaceDir: (args, opts) => workspaces.listDir(args, opts),
    readWorkspaceFile: (args, opts) => workspaces.readFile(args, opts),
    writeWorkspaceFile: (args, opts) => workspaces.writeFile(args, opts),
    listPlacements: (hostId) => placements.listPlacements(hostId),
    getPlacement: (requestKey) => placements.getPlacement(requestKey),
    launchPlacement: (input, opts) => placements.launchPlacement(input, opts),
    reconcilePlacement: (requestKey, opts) => placements.reconcilePlacement(requestKey, opts),
    stopPlacement: (requestKey, opts) => placements.stopPlacement(requestKey, opts),
    adjudicatePlacement: (payload) => placements.adjudicatePlacement(payload),
    sendPlacementInbox: (payload, opts) => placements.sendInboxMessage(payload, opts),
    readPlacementOutput: placements.readPlacementOutput,
    readPlacementLogs: (requestKey, opts) => placements.readPlacementLogs(requestKey, opts),
    cleanupPlacementRemoteDir: (requestKey, opts) => placements.cleanupPlacementRemoteDir(requestKey, opts),
    recoverPlacementsOnStartup: () => placements.recoverOnStartup(),
    hasUnsettledPlacements: (hostId) => placements.hasUnsettledPlacements(hostId),
    shutdownRemoteHosts,
    activeRemoteTerminalCount: () => terminals.activeCount(),
    listRunningRemoteTerminals: () => terminals.runningSessions(),
  };
}

function getDefaultService() {
  if (!defaultService) defaultService = createRemoteHostsService();
  return defaultService;
}

module.exports = {
  createRemoteHostsService,
  listHosts: () => getDefaultService().listHosts(),
  getHost: (id) => getDefaultService().getHost(id),
  saveHost: (input) => getDefaultService().saveHost(input),
  deleteHost: (id) => getDefaultService().deleteHost(id),
  trustFingerprint: (id, payload) => getDefaultService().trustFingerprint(id, payload),
  probeHost: (id, opts) => getDefaultService().probeHost(id, opts),
  previewSshConfig: (configPath) => getDefaultService().previewSshConfig(configPath),
  importSshConfig: (entries) => getDefaultService().importSshConfig(entries),
  createRemoteTerminalSession: (args) => getDefaultService().createRemoteTerminalSession(args),
  isRemoteTerminalSession: (id) => getDefaultService().isRemoteTerminalSession(id),
  writeRemoteTerminal: (args) => getDefaultService().writeRemoteTerminal(args),
  resizeRemoteTerminal: (args) => getDefaultService().resizeRemoteTerminal(args),
  closeRemoteTerminal: (args) => getDefaultService().closeRemoteTerminal(args),
  closeOwnerRemoteTerminals: (ownerId) => getDefaultService().closeOwnerRemoteTerminals(ownerId),
  listTunnels: (hostId) => getDefaultService().listTunnels(hostId),
  getTunnel: (id) => getDefaultService().getTunnel(id),
  saveTunnel: (input) => getDefaultService().saveTunnel(input),
  deleteTunnel: (id) => getDefaultService().deleteTunnel(id),
  startTunnel: (id, opts) => getDefaultService().startTunnel(id, opts),
  stopTunnel: (id) => getDefaultService().stopTunnel(id),
  listWorkspaces: (hostId) => getDefaultService().listWorkspaces(hostId),
  getWorkspace: (id) => getDefaultService().getWorkspace(id),
  saveWorkspace: (input) => getDefaultService().saveWorkspace(input),
  deleteWorkspace: (id) => getDefaultService().deleteWorkspace(id),
  listWorkspaceDir: (args, opts) => getDefaultService().listWorkspaceDir(args, opts),
  readWorkspaceFile: (args, opts) => getDefaultService().readWorkspaceFile(args, opts),
  writeWorkspaceFile: (args, opts) => getDefaultService().writeWorkspaceFile(args, opts),
  listPlacements: (hostId) => getDefaultService().listPlacements(hostId),
  getPlacement: (requestKey) => getDefaultService().getPlacement(requestKey),
  launchPlacement: (input, opts) => getDefaultService().launchPlacement(input, opts),
  reconcilePlacement: (requestKey, opts) => getDefaultService().reconcilePlacement(requestKey, opts),
  stopPlacement: (requestKey, opts) => getDefaultService().stopPlacement(requestKey, opts),
  adjudicatePlacement: (payload) => getDefaultService().adjudicatePlacement(payload),
  sendPlacementInbox: (payload, opts) => getDefaultService().sendPlacementInbox(payload, opts),
  readPlacementOutput: key => getDefaultService().readPlacementOutput(key),
  readPlacementLogs: (requestKey, opts) => getDefaultService().readPlacementLogs(requestKey, opts),
  cleanupPlacementRemoteDir: (requestKey, opts) => getDefaultService().cleanupPlacementRemoteDir(requestKey, opts),
  recoverPlacementsOnStartup: () => getDefaultService().recoverPlacementsOnStartup(),
  shutdownRemoteHosts: () => getDefaultService().shutdownRemoteHosts(),
  listRunningRemoteTerminals: () => (defaultService ? defaultService.listRunningRemoteTerminals() : []),
  activeRemoteTunnelCount: () => (defaultService ? defaultService.activeTunnelCount() : 0),
  HOST_COVER_EXTENSIONS,
  HOST_COVER_HOST,
  discardHostCoverMedia,
  hostCoverMimeTypeForPath,
  importHostCoverMedia,
  isHostCoverUrl,
  resolveHostCoverMediaPath,
};
