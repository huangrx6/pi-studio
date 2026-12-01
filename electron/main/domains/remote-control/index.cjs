/**
 * Public domain boundary for Remote Control (`electron/main/domains/remote-control`).
 *
 * Other domains and `electron/main/index.cjs` depend ONLY on this file.
 */

const { base64UrlDecode, base64UrlEncode } = require('@pi-studio/remote-protocol');
const { systemFetch } = require('../../core/http-fetch.cjs');
const { createRemoteControlStore } = require('./store.cjs');
const { createIdentityManager } = require('./identity.cjs');
const { NoiseTransportSession } = require('./noise-session.cjs');
const {
  createRelayControlClient,
  formatRelayFetchError,
  RelayRouteConnection,
  CONTROL_FETCH_TIMEOUT_MS,
} = require('./relay-client.cjs');
const { createPairingManager } = require('./pairing.cjs');
const { createRemoteEventBridge } = require('./events.cjs');
const { createApprovalBridge } = require('./approval.cjs');
const { createRpcRouter } = require('./rpc-router.cjs');

let defaultService = null;

function createDefaultConversationsAdapter() {
  const conv = require('../../runtime/conversations.cjs');
  return {
    listWorkspaces: () => conv.listWorkspaces(),
    conversationPage: (id, opts) => conv.conversationPage(id, opts),
    conversationSnapshot: (id) => conv.conversationSnapshot(id),
    submitConversation: (input) => conv.submitConversation(input),
    createConversation: (input) => conv.createConversation(input),
    abortConversation: (id) => conv.abortConversation(id),
    continueConversation: (input) => conv.continueConversation(input),
    configureConversation: (input) => conv.configureConversation(input),
    conversationTodo: (id) => conv.conversationTodo(id),
    subscribeConversation: (id, owner, emit) => conv.subscribeConversation(id, owner, emit),
    unsubscribeConversation: (id, owner) => conv.stopConversationWatch(id, owner),
  };
}

function createDefaultModelsLister() {
  return async (cwd = '') => {
    try {
      const studioModels = require('../models/studio-models.cjs');
      if (typeof studioModels.listStudioModelOptions === 'function') {
        return await studioModels.listStudioModelOptions(cwd);
      }
      const modelsMod = require('../models/models.cjs');
      if (typeof modelsMod.listEnabledModels === 'function') {
        return await modelsMod.listEnabledModels(cwd);
      }
    } catch {
      // Fallback empty list when models runtime isn't initialized (e.g. unit tests)
    }
    return [];
  };
}

function resolveDefaultPowerSaveBlocker() {
  try {
    const electron = require('electron');
    if (electron?.powerSaveBlocker && typeof electron.powerSaveBlocker.start === 'function') {
      return electron.powerSaveBlocker;
    }
  } catch {
    // Non-Electron Node test runner
  }
  return null;
}

function createRemoteControlService(options = {}) {
  const store = options.store || createRemoteControlStore(options.storeOptions);
  const identityManager = createIdentityManager(store);
  const conversations = options.conversations || createDefaultConversationsAdapter();
  const listModels = options.listModels || createDefaultModelsLister();
  const powerSaveBlocker = options.powerSaveBlocker !== undefined
    ? options.powerSaveBlocker
    : resolveDefaultPowerSaveBlocker();
  const fetchFn = options.fetchFn || systemFetch;
  const WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
  const appVersion = options.appVersion || '0.0.21';

  const listeners = new Set();
  const activeRoutes = new Map(); // routeId -> { conn, noise, deviceId, ready }
  let relayStatus = 'disabled'; // disabled | connecting | online | degraded | error
  let lastRttMs = null;
  let disposed = false;
  let keepAwakeBlockerId = null;
  let permissionEventRev = 0;
  const permissionEpochId = `perm_${Date.now().toString(36)}`;

  function countOnlineDevices() {
    let online = 0;
    for (const entry of activeRoutes.values()) {
      if (entry.ready) online += 1;
    }
    return online;
  }

  function reconcileRemoteKeepAwake() {
    if (!powerSaveBlocker) return;
    let wanted = false;
    if (!disposed) {
      try {
        const settings = store.getSettings();
        wanted = Boolean(settings.enabled && settings.autoKeepAwake && countOnlineDevices() > 0);
      } catch {
        wanted = false;
      }
    }
    try {
      const started = keepAwakeBlockerId !== null && powerSaveBlocker.isStarted(keepAwakeBlockerId);
      if (!started) keepAwakeBlockerId = null;
      if (wanted && !started) {
        keepAwakeBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      } else if (!wanted && started) {
        powerSaveBlocker.stop(keepAwakeBlockerId);
        keepAwakeBlockerId = null;
      }
    } catch {
      // Ignore blocker platform failures
    }
  }

  const approvalBridge = createApprovalBridge({ confirmations: options.confirmations });
  const unsubApproval = approvalBridge.subscribe((evt) => {
    if (disposed) return;
    permissionEventRev += 1;
    for (const entry of activeRoutes.values()) {
      if (!entry.ready || !entry.noise || entry.noise.state !== 'ready') continue;
      const dev = store.getDevice(entry.deviceId);
      if (!dev || dev.status === 'revoked') continue;
      if (evt.type === 'permission.requested') {
        entry.noise.sendJson({
          t: 'evt',
          stream: 'permissions',
          convId: evt.confirmation?.sessionId || '',
          epochId: permissionEpochId,
          rev: permissionEventRev,
          type: 'permission.requested',
          data: approvalBridge.toRemoteApprovalDto(evt.confirmation, dev),
        });
      } else if (evt.type === 'permission.resolved') {
        entry.noise.sendJson({
          t: 'evt',
          stream: 'permissions',
          convId: evt.convId || '',
          epochId: permissionEpochId,
          rev: permissionEventRev,
          type: 'permission.resolved',
          data: {
            requestId: evt.requestId,
            accepted: evt.accepted,
            source: evt.source,
          },
        });
      }
    }
  });

  function emitEvent(event) {
    if (disposed) return;
    for (const cb of listeners) {
      try { cb(event); } catch { /* isolate listener */ }
    }
  }

  function updateRelayStatus() {
    if (disposed) {
      relayStatus = 'disabled';
      return;
    }
    let settings;
    try {
      settings = store.getSettings();
    } catch {
      relayStatus = 'disabled';
      return;
    }
    if (!settings.enabled || !settings.relayOrigin) {
      relayStatus = 'disabled';
      return;
    }
    if (activeRoutes.size === 0) {
      relayStatus = 'online';
      return;
    }
    let connected = 0;
    for (const entry of activeRoutes.values()) {
      if (entry.connState === 'connected') connected += 1;
    }
    relayStatus = connected === activeRoutes.size
      ? 'online'
      : connected > 0 ? 'degraded' : 'connecting';
  }

  async function getControlClient() {
    const settings = store.getSettings();
    if (!settings.relayOrigin) throw new Error('未配置中继服务器地址');
    const identity = await identityManager.loadOrCreate();
    return createRelayControlClient({
      relayOrigin: settings.relayOrigin,
      identity,
      fetchFn,
    });
  }

  const eventBridge = createRemoteEventBridge({
    subscribeConversationFn: conversations.subscribeConversation,
    unsubscribeConversationFn: conversations.unsubscribeConversation,
  });

  const rpcRouter = createRpcRouter({
    store,
    eventBridge,
    conversations,
    approvalBridge,
    listModels,
    keepAwake: {
      get: async () => {
        const settings = store.getSettings();
        const active = Boolean(
          powerSaveBlocker && keepAwakeBlockerId !== null && powerSaveBlocker.isStarted(keepAwakeBlockerId)
        );
        return { enabled: Boolean(settings.autoKeepAwake), active };
      },
      set: async (enabled) => {
        const next = store.updateSettings({ autoKeepAwake: Boolean(enabled) });
        reconcileRemoteKeepAwake();
        const active = Boolean(
          powerSaveBlocker && keepAwakeBlockerId !== null && powerSaveBlocker.isStarted(keepAwakeBlockerId)
        );
        return { enabled: Boolean(next.autoKeepAwake), active };
      },
    },
    getHostStatus: async () => {
      const settings = store.getSettings();
      return {
        hostName: settings.hostName,
        version: appVersion,
        onlineDeviceCount: countOnlineDevices(),
        autoKeepAwake: settings.autoKeepAwake,
      };
    },
    onDeviceRevokeSelf: async (deviceId) => {
      await revokeDevice(deviceId);
    },
    onRemoteSubmit: (info) => {
      emitEvent({ type: 'conversation.remote_submit', ...info });
    },
    onRemoteApproval: (info) => {
      emitEvent({ type: 'permission.remote_resolved', ...info });
    },
  });

  const pairing = createPairingManager({
    store,
    identityManager,
    getControlClient,
    WebSocketImpl,
    pairingTtlMs: options.pairingTtlMs,
    confirmTimeoutMs: options.confirmTimeoutMs,
    onEvent: emitEvent,
    onRouteActivated: ({ device, routeId, hostTok, activated }) => {
      if (activated) {
        void startRouteRunner({ routeId, deviceId: device.id, hostTok });
      }
      emitEvent({ type: 'device.paired', device });
    },
  });

  async function startRouteRunner({ routeId, deviceId, hostTok }) {
    stopRouteRunner(routeId);
    const settings = store.getSettings();
    if (!settings.enabled || !settings.relayOrigin) return;
    const identity = await identityManager.loadOrCreate();
    const subscriberId = `route:${routeId}`;

    const entry = {
      routeId,
      deviceId,
      conn: null,
      noise: null,
      ready: false,
      connState: 'connecting',
    };
    activeRoutes.set(routeId, entry);

    const resetNoise = () => {
      if (entry.noise) {
        entry.noise.destroy();
        entry.noise = null;
      }
      if (entry.ready) {
        entry.ready = false;
        eventBridge.unsubscribeAll(subscriberId);
        reconcileRemoteKeepAwake();
        emitEvent({ type: 'device.offline', deviceId, routeId });
      }
    };

    const createNoiseForPeer = () => {
      resetNoise();
      entry.noise = new NoiseTransportSession({
        mode: 'IK',
        transportKind: 'relay',
        initiator: false,
        localStatic: identity.hostStatic,
        sendRaw: (bytes) => entry.conn?.sendBinary(bytes),
        authorizeRemoteStatic: (remotePub) => {
          const dev = store.getDeviceByStaticPub(base64UrlEncode(remotePub));
          if (!dev || dev.status === 'revoked' || dev.routeId !== routeId) {
            const paused = entry.conn?.recordHandshakeFailure();
            store.appendAudit('handshake.rejected', dev?.id || '', {
              routeId: routeId.slice(0, 8),
              paused: Boolean(paused),
            });
            return false;
          }
          entry.deviceId = dev.id;
          return true;
        },
        onReady: () => {
          // Security Invariant 6: only called AFTER first valid encrypted transport frame!
          entry.ready = true;
          store.markDeviceConnected(entry.deviceId, 'relay');
          store.appendAudit('device.connected', entry.deviceId, { transport: 'relay' });
          reconcileRemoteKeepAwake();
          emitEvent({ type: 'device.online', deviceId: entry.deviceId, routeId, transport: 'relay' });
        },
        onMessage: async (msg) => {
          if (!entry.noise || entry.noise.state !== 'ready') return;
          const res = await rpcRouter.handleRequest({
            deviceId: entry.deviceId,
            subscriberId,
            sendEvent: (evt) => {
              if (entry.noise && entry.noise.state === 'ready') {
                entry.noise.sendJson(evt);
              }
            },
            req: msg,
          });
          if (entry.noise && entry.noise.state === 'ready') {
            entry.noise.sendJson(res);
          }
        },
        onFatal: (reason) => {
          const paused = entry.conn?.recordHandshakeFailure();
          store.appendAudit('session.fatal', entry.deviceId || '', {
            routeId: routeId.slice(0, 8),
            reason,
            paused: Boolean(paused),
          });
          resetNoise();
          // Re-arm fresh IK responder for next valid peer connection if socket stays up
          if (entry.connState === 'connected' && !paused) {
            createNoiseForPeer();
          }
        },
      });
    };

    const conn = new RelayRouteConnection({
      relayOrigin: settings.relayOrigin,
      role: 'host',
      routeId,
      tokenBytes: hostTok,
      WebSocketImpl,
      onAuthenticated: () => {
        entry.connState = 'connected';
        updateRelayStatus();
        emitEvent({ type: 'state.changed', status: relayStatus });
      },
      onPeerOnline: () => {
        createNoiseForPeer();
      },
      onPeerOffline: () => {
        resetNoise();
      },
      onBinary: (bytes) => {
        if (!entry.noise) createNoiseForPeer();
        void entry.noise.handleBinary(bytes);
      },
      onRevoked: () => {
        resetNoise();
        store.revokeDevice(entry.deviceId);
        activeRoutes.delete(routeId);
        updateRelayStatus();
        emitEvent({ type: 'device.revoked', deviceId: entry.deviceId, routeId });
      },
      onStateChange: (st) => {
        entry.connState = st;
        updateRelayStatus();
      },
    });
    entry.conn = conn;
    conn.start();
  }

  function stopRouteRunner(routeId) {
    const entry = activeRoutes.get(routeId);
    if (!entry) return;
    activeRoutes.delete(routeId);
    if (entry.noise) entry.noise.destroy();
    if (entry.conn) entry.conn.stop();
    eventBridge.unsubscribeAll(`route:${routeId}`);
    reconcileRemoteKeepAwake();
  }

  async function syncRoutesAndConnect() {
    const settings = store.getSettings();
    if (!settings.enabled || !settings.relayOrigin) {
      shutdownAllRoutes();
      updateRelayStatus();
      return { synced: 0 };
    }
    relayStatus = 'connecting';
    const control = await getControlClient();
    const reg = await control.registerHost();
    if (!reg.ok) {
      relayStatus = 'error';
      throw new Error(`注册主机到中继失败（HTTP ${reg.status}）`);
    }

    const routes = store.listSyncableRoutes();
    let synced = 0;
    for (const route of routes) {
      const put = await control.upsertRoute(route.routeId, {
        hostTokHash: route.hostTokHash,
        devTokHash: route.devTokHash,
      });
      if (put.status === 409) {
        // Revoked on relay -> terminal; sync local revoked state
        store.revokeDevice(route.deviceId);
        continue;
      }
      if (!put.ok) continue;
      if (route.state !== 'active') {
        store.setRouteState(route.routeId, 'active');
      }
      const hostTokB64 = await store.readSecret(route.hostTokRef);
      if (hostTokB64) {
        await startRouteRunner({
          routeId: route.routeId,
          deviceId: route.deviceId,
          hostTok: base64UrlDecode(hostTokB64),
        });
        synced += 1;
      }
    }
    updateRelayStatus();
    emitEvent({ type: 'state.changed', status: relayStatus });
    return { synced };
  }

  function shutdownAllRoutes() {
    for (const routeId of [...activeRoutes.keys()]) {
      stopRouteRunner(routeId);
    }
    eventBridge.disposeAll();
  }

  async function getState() {
    const settings = store.getSettings();
    let hostId = '';
    let hostFingerprint = '';
    if (settings.enabled || store.listDevices({ includeRevoked: true }).length > 0) {
      try {
        const id = await identityManager.loadOrCreate();
        hostId = id.hostId;
        hostFingerprint = id.fingerprint;
      } catch { /* safeStorage may not be ready in early check */ }
    }
    let onlineDeviceCount = 0;
    for (const entry of activeRoutes.values()) {
      if (entry.ready) onlineDeviceCount += 1;
    }
    updateRelayStatus();
    return {
      status: relayStatus,
      relayOrigin: settings.relayOrigin,
      relayRttMs: lastRttMs,
      hostId,
      hostFingerprint,
      hostName: settings.hostName,
      onlineDeviceCount,
      pendingPairing: pairing.currentPairing(),
      config: settings,
    };
  }

  async function setConfig(patch) {
    const next = store.updateSettings(patch);
    if (!next.enabled || !next.relayOrigin) {
      await pairing.cancelPairing();
      shutdownAllRoutes();
      updateRelayStatus();
    } else {
      await syncRoutesAndConnect().catch(() => {
        relayStatus = 'error';
      });
    }
    reconcileRemoteKeepAwake();
    return getState();
  }

  async function testRelay(origin) {
    const url = new URL(origin).origin;
    const start = Date.now();
    const signal = typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(CONTROL_FETCH_TIMEOUT_MS)
      : undefined;
    let res;
    try {
      res = await fetchFn(`${url}/v1/health`, signal ? { method: 'GET', signal } : { method: 'GET' });
    } catch (err) {
      throw formatRelayFetchError(url, err);
    }
    const data = await res.json().catch(() => null);
    const rttMs = Date.now() - start;
    if (res.ok) lastRttMs = rttMs;
    return { ok: res.ok, status: res.status, rttMs, data };
  }

  async function revokeDevice(deviceId) {
    const device = store.getDevice(deviceId);
    if (!device) return null;
    stopRouteRunner(device.routeId);
    const updated = store.revokeDevice(deviceId);
    store.appendAudit('device.revoked', deviceId, { routeId: device.routeId.slice(0, 8) });
    try {
      const control = await getControlClient();
      await control.deleteRoute(device.routeId);
    } catch { /* host-side IK rejection already blocks device */ }
    updateRelayStatus();
    emitEvent({ type: 'device.revoked', deviceId, routeId: device.routeId });
    return updated;
  }

  async function revokeAllDevices() {
    const devices = store.listDevices();
    for (const d of devices) {
      await revokeDevice(d.id);
    }
    return { revokedCount: devices.length };
  }

  async function resetHostIdentity() {
    await pairing.cancelPairing();
    shutdownAllRoutes();
    const oldRoutes = store.clearAllDevicesAndRoutes();
    try {
      const control = await getControlClient();
      for (const routeId of oldRoutes) {
        await control.deleteRoute(routeId).catch(() => {});
      }
    } catch { /* best effort */ }
    const nextIdentity = await identityManager.rotate();
    store.appendAudit('host.identity_reset', '', { revokedRoutes: oldRoutes.length });
    const settings = store.getSettings();
    if (settings.enabled && settings.relayOrigin) {
      await syncRoutesAndConnect().catch(() => {});
    }
    emitEvent({ type: 'host.identity_reset', hostId: nextIdentity.hostId, hostFingerprint: nextIdentity.fingerprint });
    return { hostId: nextIdentity.hostId, hostFingerprint: nextIdentity.fingerprint };
  }

  function listDevices() {
    return store.listDevices().map((d) => {
      const active = activeRoutes.get(d.routeId);
      return {
        ...d,
        online: Boolean(active?.ready),
      };
    });
  }

  function updateDevice(deviceId, patch) {
    const updated = store.updateDevice(deviceId, patch);
    if (updated) {
      store.appendAudit('device.updated', deviceId, { scopes: updated.scopes.join(',') });
      emitEvent({ type: 'device.updated', device: updated });
    }
    return updated;
  }

  function onEvent(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  async function startOnAppReady() {
    const settings = store.getSettings();
    if (!settings.enabled || !settings.relayOrigin) return;
    await syncRoutesAndConnect().catch(() => {
      relayStatus = 'error';
    });
  }

  function shutdown() {
    disposed = true;
    unsubApproval?.();
    pairing.dispose();
    shutdownAllRoutes();
    reconcileRemoteKeepAwake();
    identityManager.clearCache();
    relayStatus = 'disabled';
  }

  return {
    getState,
    setConfig,
    testRelay,
    startPairing: pairing.startPairing,
    cancelPairing: pairing.cancelPairing,
    decidePairing: pairing.decidePairing,
    listDevices,
    updateDevice,
    revokeDevice,
    revokeAllDevices,
    resetHostIdentity,
    listAudit: (opts) => store.listAudit(opts),
    syncRoutesAndConnect,
    startOnAppReady,
    shutdown,
    onEvent,
    _eventBridge: eventBridge,
  };
}

function getRemoteControlService() {
  if (!defaultService) {
    defaultService = createRemoteControlService();
  }
  return defaultService;
}

async function startRemoteControlOnStartup() {
  return getRemoteControlService().startOnAppReady();
}

function shutdownRemoteControl() {
  if (defaultService) {
    defaultService.shutdown();
    defaultService = null;
  }
}

module.exports = {
  createRemoteControlService,
  getRemoteControlService,
  startRemoteControlOnStartup,
  shutdownRemoteControl,
};
