'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  base64UrlDecode,
  base64UrlEncode,
  decodeManualPairingCode,
  derivePairingKeys,
  generateX25519Keypair,
  RELAY_CLOSE_CODES,
} = require('@pi-studio/remote-protocol');
const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createRemoteControlStore } = require('../../electron/main/domains/remote-control/store.cjs');
const { createRemoteControlService } = require('../../electron/main/domains/remote-control/index.cjs');
const { NoiseTransportSession } = require('../../electron/main/domains/remote-control/noise-session.cjs');
const { RelayRouteConnection } = require('../../electron/main/domains/remote-control/relay-client.cjs');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on('error', reject);
  });
}

async function waitForHealth(origin, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${origin}/v1/health`);
      if (res.ok) return await res.json();
    } catch { /* retrying */ }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`pi-relay at ${origin} did not become healthy`);
}

function startRelayBinary(binPath, port, dbPath) {
  const proc = spawn(binPath, ['-listen', `127.0.0.1:${port}`, '-db', dbPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (chunk) => { logs += chunk.toString('utf8'); });
  proc.stderr.on('data', (chunk) => { logs += chunk.toString('utf8'); });
  return {
    proc,
    origin: `http://127.0.0.1:${port}`,
    getLogs: () => logs,
    stop: () => new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once('exit', () => resolve());
      proc.kill('SIGTERM');
    }),
  };
}

function createFakePhoneClient({ relayOrigin, routeId, devTok, phoneStatic, hostStaticPub, autoSendFirstFrame = true }) {
  const pendingRpc = new Map();
  const events = [];
  let closedInfo = null;
  let revoked = false;
  let noise = null;
  let readyResolve;
  const readyPromise = new Promise((r) => { readyResolve = r; });

  const conn = new RelayRouteConnection({
    relayOrigin,
    role: 'device',
    routeId,
    tokenBytes: devTok,
    autoReconnect: false,
    onPeerOnline: () => {
      noise = new NoiseTransportSession({
        mode: 'IK',
        transportKind: 'relay',
        initiator: true,
        localStatic: phoneStatic,
        remoteStaticPublicKey: hostStaticPub,
        sendRaw: (bytes) => conn.sendBinary(bytes),
        onReady: () => {
          readyResolve();
        },
        onMessage: (msg) => {
          if (msg.t === 'res' && pendingRpc.has(msg.id)) {
            const { resolve } = pendingRpc.get(msg.id);
            pendingRpc.delete(msg.id);
            resolve(msg);
          } else if (msg.t === 'evt') {
            events.push(msg);
          }
        },
        onFatal: (reason) => {
          closedInfo = { reason };
        },
      });
      noise.start(['p1']);
    },
    onBinary: (bytes) => {
      if (noise) void noise.handleBinary(bytes);
    },
    onRevoked: () => {
      revoked = true;
    },
    onStateChange: (st) => {
      if (st === 'disconnected' || st === 'revoked') {
        closedInfo ||= { reason: st };
      }
    },
  });

  // Track raw WS close code for 4001 assertion
  let closeCode = null;
  const origConnect = conn._connect.bind(conn);
  conn._connect = () => {
    origConnect();
    conn._ws?.addEventListener('close', (ev) => { closeCode = ev.code; });
  };

  conn.start();

  return {
    waitReady: () => readyPromise,
    rpc: (method, params = {}) => new Promise((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`RPC timeout: ${method}`));
      }, 5_000);
      pendingRpc.set(id, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
      });
      noise.sendJson({ t: 'req', id, method, params });
    }),
    events,
    getCloseCode: () => closeCode,
    isRevoked: () => revoked,
    getClosedInfo: () => closedInfo,
    stop: () => {
      noise?.destroy();
      conn.stop();
    },
  };
}

test('P1 E2E: real Go pi-relay + XXpsk0 pairing + IK zero-side-effect + RPC idempotency + 4001 replacement + DB wipe recovery + revocation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-remote-e2e-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const binPath = path.join(tmpDir, 'pi-relay');
  execFileSync('go', ['build', '-o', binPath, '.'], {
    cwd: path.resolve(__dirname, '../../remote/relay'),
    stdio: 'pipe',
  });

  const port = await getFreePort();
  let relay = startRelayBinary(binPath, port, path.join(tmpDir, 'relay1.sqlite'));
  t.after(async () => { await relay.stop(); });
  await waitForHealth(relay.origin);

  // Isolated Studio SQLite with v44 migration & mock safeStorage
  const studioDb = new StudioDatabase(path.join(tmpDir, 'studio.sqlite'));
  t.after(() => studioDb.close());
  const store = createRemoteControlStore({
    database: studioDb,
    encryptAsync: async (v) => ({ format: 'test', data: JSON.stringify(v) }),
    decryptAsync: async (e) => JSON.parse(e.data),
  });

  let submitCalls = 0;
  const fakeConversations = {
    async listWorkspaces() {
      return [{
        cwd: '/demo/workspace',
        name: 'demo',
        sessions: [{ id: 'conv_1', title: '测试会话', running: false, updatedAt: 1000, pinned: false }],
      }];
    },
    async conversationPage(id) {
      return {
        id,
        title: '测试会话',
        running: false,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 1000 }],
        page: { hasOlder: false, hasNewer: false },
      };
    },
    async conversationSnapshot(id) {
      return { id, title: '测试会话', running: false, canContinue: false };
    },
    async submitConversation(input) {
      submitCalls += 1;
      return { conversationId: input.id, requestId: input.requestId, submissionId: `sub_${submitCalls}`, admitted: true, status: 'queued' };
    },
    async subscribeConversation() { return {}; },
    async unsubscribeConversation() {},
  };

  const service = createRemoteControlService({
    store,
    conversations: fakeConversations,
  });
  t.after(() => service.shutdown());

  await service.setConfig({
    enabled: true,
    relayOrigin: relay.origin,
    appOrigin: 'https://app.example.cn',
    hostName: 'Test Mac',
  });

  // --- 1. Full XXpsk0 Pairing via 27-char manual code ---
  let confirmEvent = null;
  let confirmResolve;
  const confirmPromise = new Promise((r) => { confirmResolve = r; });
  service.onEvent((evt) => {
    if (evt.type === 'pairing.confirmation_required') {
      confirmEvent = evt;
      confirmResolve(evt);
    }
  });

  const started = await service.startPairing({ scopes: ['read', 'write'] });
  assert.equal(started.manualCode.replace(/-/g, '').length, 27);

  // Phone decodes manual code and connects as pair-device
  const secretBytes = decodeManualPairingCode(started.manualCode);
  const { proofKey, pskKey } = derivePairingKeys(secretBytes);
  const phoneStatic = generateX25519Keypair();

  let acceptedPayload = null;
  let hostStaticPub = null;
  const pairDone = new Promise((resolve, reject) => {
    let pairNoise = null;
    const pairConn = new RelayRouteConnection({
      relayOrigin: relay.origin,
      role: 'pair-device',
      tokenBytes: proofKey,
      autoReconnect: false,
      onPeerOnline: () => {
        pairNoise = new NoiseTransportSession({
          mode: 'XXpsk0',
          transportKind: 'relay',
          initiator: true,
          localStatic: phoneStatic,
          psk: pskKey,
          sendRaw: (bytes) => pairConn.sendBinary(bytes),
          onReady: ({ remoteStaticPub }) => {
            hostStaticPub = remoteStaticPub;
            pairNoise.sendJson({
              t: 'req',
              id: 'p1',
              method: 'pair.request',
              params: { name: 'iPhone\u202e16\x00Pro', platform: 'ios', protocol: 1 },
            });
          },
          onMessage: (msg) => {
            if (msg.t === 'res' && msg.id === 'p1') {
              acceptedPayload = msg.result;
              pairNoise.destroy();
              pairConn.stop();
              resolve();
            }
          },
          onFatal: (reason) => reject(new Error(`pair fatal: ${reason}`)),
        });
        pairNoise.start();
      },
      onBinary: (bytes) => { if (pairNoise) void pairNoise.handleBinary(bytes); },
    });
    pairConn.start();
  });

  await confirmPromise;
  // Security Invariant 7: device name sanitized
  assert.equal(confirmEvent.deviceName, 'iPhone16Pro');
  assert.equal(confirmEvent.hostFingerprint, started.hostFingerprint);

  const decision = await service.decidePairing(started.pairingId, 'allow');
  assert.equal(decision.accepted, true);
  assert.equal(decision.activated, true);
  assert.equal(decision.device.status, 'pending_first_connect');
  await pairDone;
  assert.ok(acceptedPayload?.routeId);
  assert.ok(acceptedPayload?.devTok);

  // Give host route runner a brief tick to connect to relay
  await new Promise((r) => setTimeout(r, 100));

  // --- 2. IK Reconnect + Security Invariant 6 (zero side effects before first transport frame) ---
  const devTokBytes = base64UrlDecode(acceptedPayload.devTok);
  const phone1 = createFakePhoneClient({
    relayOrigin: relay.origin,
    routeId: acceptedPayload.routeId,
    devTok: devTokBytes,
    phoneStatic,
    hostStaticPub,
  });
  await phone1.waitReady();

  // BEFORE sending first encrypted transport frame: device MUST still be pending_first_connect & offline!
  await new Promise((r) => setTimeout(r, 60));
  const beforeFirstFrame = service.listDevices()[0];
  assert.equal(beforeFirstFrame.status, 'pending_first_connect');
  assert.equal(beforeFirstFrame.lastSeenAt, null);
  assert.equal(beforeFirstFrame.online, false);

  // Send first encrypted transport frame (`status.get`) -> promotes to active & online!
  const statusRes = await phone1.rpc('status.get');
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.result.hostName, 'Test Mac');
  assert.deepEqual(statusRes.result.scopes, ['read', 'write']);

  const afterFirstFrame = service.listDevices()[0];
  assert.equal(afterFirstFrame.status, 'active');
  assert.equal(afterFirstFrame.online, true);
  assert.ok(afterFirstFrame.lastSeenAt > 0);

  // --- 3. P1 RPCs, Idempotency, Event Coalescing, Forbidden & Unknown Methods ---
  const listRes = await phone1.rpc('conversation.list');
  assert.equal(listRes.ok, true);
  assert.equal(listRes.result.items[0].id, 'conv_1');

  const sub1 = await phone1.rpc('conversation.subscribe', { convId: 'conv_1' });
  assert.equal(sub1.ok, true);
  assert.equal(sub1.result.mode, 'snapshot_required');
  const epochId = sub1.result.epochId;

  // Inject rapid assistant.updated events -> coalesced into assistant.delta with continuous rev
  service._eventBridge._emitForTest('conv_1', {
    type: 'assistant.updated',
    payload: { message: { content: [{ type: 'text', text: 'hel' }] } },
  });
  service._eventBridge._emitForTest('conv_1', {
    type: 'assistant.updated',
    payload: { message: { content: [{ type: 'text', text: 'hello world' }] } },
  });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(phone1.events.length, 1);
  assert.equal(phone1.events[0].type, 'assistant.delta');
  assert.equal(phone1.events[0].data.text, 'hello world');
  assert.equal(phone1.events[0].epochId, epochId);
  assert.equal(phone1.events[0].rev, 1);

  // Replay subscribe with matching epochId & fromRev = 0
  const subReplay = await phone1.rpc('conversation.subscribe', { convId: 'conv_1', epochId, fromRev: 0 });
  assert.equal(subReplay.ok, true);
  assert.equal(subReplay.result.mode, 'replay');
  assert.equal(subReplay.result.latestRev, 1);

  // Submit idempotency
  const reqUuid = randomUUID();
  const s1 = await phone1.rpc('conversation.submit', { convId: 'conv_1', clientRequestId: reqUuid, text: '你好' });
  const s2 = await phone1.rpc('conversation.submit', { convId: 'conv_1', clientRequestId: reqUuid, text: '你好' });
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  assert.equal(s2.result.deduplicated, true);
  assert.equal(submitCalls, 1);

  // Forbidden & unknown methods
  const forb = await phone1.rpc('secrets.export');
  assert.equal(forb.ok, false);
  assert.equal(forb.error.code, 'scope_denied');

  const unk = await phone1.rpc('future.method');
  assert.equal(unk.ok, false);
  assert.equal(unk.error.code, 'unsupported_method');

  // Downgrade scopes to read-only -> write immediately denied
  service.updateDevice(afterFirstFrame.id, { scopes: ['read'] });
  const deniedWrite = await phone1.rpc('conversation.submit', { convId: 'conv_1', clientRequestId: randomUUID(), text: 'blocked' });
  assert.equal(deniedWrite.ok, false);
  assert.equal(deniedWrite.error.code, 'scope_denied');

  // --- 4. Wi-Fi -> 5G 4001 Replacement without false decrypt errors ---
  const phone2 = createFakePhoneClient({
    relayOrigin: relay.origin,
    routeId: acceptedPayload.routeId,
    devTok: devTokBytes,
    phoneStatic,
    hostStaticPub,
  });
  await phone2.waitReady();
  const sAfterReplace = await phone2.rpc('status.get');
  assert.equal(sAfterReplace.ok, true);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(phone1.getCloseCode(), RELAY_CLOSE_CODES.REPLACED);
  phone1.stop();

  // --- 5. Relay DB Wipe + Host PUT Recovery ---
  phone2.stop();
  await relay.stop();
  relay = startRelayBinary(binPath, port, path.join(tmpDir, 'relay2_fresh.sqlite'));
  await waitForHealth(relay.origin);

  const synced = await service.syncRoutesAndConnect();
  assert.equal(synced.synced, 1);
  await new Promise((r) => setTimeout(r, 100));

  const phone3 = createFakePhoneClient({
    relayOrigin: relay.origin,
    routeId: acceptedPayload.routeId,
    devTok: devTokBytes,
    phoneStatic,
    hostStaticPub,
  });
  await phone3.waitReady();
  const sRecovered = await phone3.rpc('status.get');
  assert.equal(sRecovered.ok, true);

  // --- 6. Dual-layer Revocation ---
  await service.revokeDevice(afterFirstFrame.id);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(phone3.isRevoked(), true);
  phone3.stop();

  // Verify audit contains zero plaintext or tokens
  const audits = service.listAudit({ limit: 50 });
  const auditJson = JSON.stringify(audits);
  assert.equal(auditJson.includes('你好'), false);
  assert.equal(auditJson.includes(acceptedPayload.devTok), false);
  assert.equal(relay.getLogs().includes(acceptedPayload.devTok), false);
});

test('P1 E2E edge cases: pairing deny, mid-confirm phone disconnect, PUT failure compensation, and IK msg 1 replay', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-remote-edge-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const binPath = path.join(tmpDir, 'pi-relay');
  execFileSync('go', ['build', '-o', binPath, '.'], {
    cwd: path.resolve(__dirname, '../../remote/relay'),
    stdio: 'pipe',
  });

  const port = await getFreePort();
  const relay = startRelayBinary(binPath, port, path.join(tmpDir, 'relay.sqlite'));
  t.after(async () => { await relay.stop(); });
  await waitForHealth(relay.origin);

  const studioDb = new StudioDatabase(path.join(tmpDir, 'studio.sqlite'));
  t.after(() => studioDb.close());
  const store = createRemoteControlStore({
    database: studioDb,
    encryptAsync: async (v) => ({ format: 'test', data: JSON.stringify(v) }),
    decryptAsync: async (e) => JSON.parse(e.data),
  });

  // Intercept PUT /v1/routes once to simulate transient relay failure during decidePairing('allow')
  let failNextRoutePut = false;
  const controlledFetch = async (url, init) => {
    if (failNextRoutePut && init?.method === 'PUT' && String(url).includes('/v1/routes/')) {
      failNextRoutePut = false;
      return new Response(JSON.stringify({ error: 'temporary_failure' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return globalThis.fetch(url, init);
  };

  const events = [];
  const service = createRemoteControlService({
    store,
    fetchFn: controlledFetch,
    conversations: {
      async listWorkspaces() { return []; },
      async conversationPage() { return { id: 'c', messages: [], page: {} }; },
      async conversationSnapshot() { return { id: 'c' }; },
      async submitConversation() { return {}; },
      async subscribeConversation() { return {}; },
      async unsubscribeConversation() {},
    },
  });
  t.after(() => service.shutdown());
  service.onEvent((e) => events.push(e));

  await service.setConfig({
    enabled: true,
    relayOrigin: relay.origin,
    hostName: 'Edge Mac',
  });

  const connectPairPhone = (manualCode, phoneStatic, { onMessage, onPeerOnlineExtra } = {}) => {
    const { proofKey, pskKey } = derivePairingKeys(decodeManualPairingCode(manualCode));
    let pairNoise = null;
    let hostPub = null;
    const conn = new RelayRouteConnection({
      relayOrigin: relay.origin,
      role: 'pair-device',
      tokenBytes: proofKey,
      autoReconnect: false,
      onPeerOnline: () => {
        pairNoise = new NoiseTransportSession({
          mode: 'XXpsk0',
          transportKind: 'relay',
          initiator: true,
          localStatic: phoneStatic,
          psk: pskKey,
          sendRaw: (bytes) => conn.sendBinary(bytes),
          onReady: ({ remoteStaticPub }) => {
            hostPub = remoteStaticPub;
            pairNoise.sendJson({
              t: 'req',
              id: 'p1',
              method: 'pair.request',
              params: { name: 'Edge Phone', platform: 'ios', protocol: 1 },
            });
            onPeerOnlineExtra?.({ conn, pairNoise });
          },
          onMessage: (msg) => onMessage?.(msg, { conn, pairNoise, hostPub }),
          onFatal: () => {},
        });
        pairNoise.start();
      },
      onBinary: (bytes) => { if (pairNoise) void pairNoise.handleBinary(bytes); },
    });
    conn.start();
    return { stop: () => { pairNoise?.destroy(); conn.stop(); }, getHostPub: () => hostPub };
  };

  const waitEvent = (predicate, timeoutMs = 4_000) => new Promise((resolve, reject) => {
    const existing = events.find(predicate);
    if (existing) return resolve(existing);
    const timer = setTimeout(() => { off(); reject(new Error('waitEvent timeout')); }, timeoutMs);
    const off = service.onEvent((e) => {
      if (predicate(e)) {
        clearTimeout(timer);
        off();
        resolve(e);
      }
    });
  });

  // Case 1: Desktop rejects pairing -> phone receives unauthorized, zero devices persisted
  const pDeny = await service.startPairing({ scopes: ['read'] });
  let denyReply = null;
  const phoneDeny = connectPairPhone(pDeny.manualCode, generateX25519Keypair(), {
    onMessage: (msg, { conn, pairNoise }) => {
      denyReply = msg;
      pairNoise.destroy();
      conn.stop();
    },
  });
  await waitEvent((e) => e.type === 'pairing.confirmation_required' && e.pairingId === pDeny.pairingId);
  const denyRes = await service.decidePairing(pDeny.pairingId, 'deny');
  assert.equal(denyRes.accepted, false);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(denyReply?.ok, false);
  assert.equal(denyReply?.error?.code, 'unauthorized');
  assert.equal(service.listDevices().length, 0);
  phoneDeny.stop();

  // Case 2: Phone disconnects mid-confirmation -> pairing cancels immediately
  const pDrop = await service.startPairing({ scopes: ['read'] });
  const phoneDrop = connectPairPhone(pDrop.manualCode, generateX25519Keypair());
  await waitEvent((e) => e.type === 'pairing.confirmation_required' && e.pairingId === pDrop.pairingId);
  phoneDrop.stop();
  const endedEvt = await waitEvent((e) => e.type === 'pairing.ended' && e.pairingId === pDrop.pairingId);
  assert.equal(endedEvt.reason, 'peer_disconnected');
  assert.equal(service.listDevices().length, 0);

  // Case 3: PUT /v1/routes fails during decidePairing -> route saved as accepted_pending_activation,
  // then syncRoutesAndConnect() activates it cleanly!
  failNextRoutePut = true;
  const pComp = await service.startPairing({ scopes: ['read'] });
  const compPhoneStatic = generateX25519Keypair();
  let compAccepted = null;
  let compHostPub = null;
  const compDone = new Promise((resolve) => {
    connectPairPhone(pComp.manualCode, compPhoneStatic, {
      onMessage: (msg, { conn, pairNoise, hostPub }) => {
        compAccepted = msg.result;
        compHostPub = hostPub;
        pairNoise.destroy();
        conn.stop();
        resolve();
      },
    });
  });
  await waitEvent((e) => e.type === 'pairing.confirmation_required' && e.pairingId === pComp.pairingId);
  const compDecision = await service.decidePairing(pComp.pairingId, 'allow');
  assert.equal(compDecision.accepted, true);
  assert.equal(compDecision.activated, false);
  await compDone;
  assert.equal(store.listSyncableRoutes()[0].state, 'accepted_pending_activation');

  // Replay via syncRoutesAndConnect() -> activates route & starts runner
  const syncRes = await service.syncRoutesAndConnect();
  assert.equal(syncRes.synced, 1);
  assert.equal(store.listSyncableRoutes()[0].state, 'active');
  await new Promise((r) => setTimeout(r, 100));

  // Case 4: IK msg 1 replay / unconfirmed handshake produces zero side effects
  const compDevTok = base64UrlDecode(compAccepted.devTok);
  const replayPhone = createFakePhoneClient({
    relayOrigin: relay.origin,
    routeId: compAccepted.routeId,
    devTok: compDevTok,
    phoneStatic: compPhoneStatic,
    hostStaticPub: compHostPub,
  });
  await replayPhone.waitReady();
  // Disconnect without ever sending an encrypted transport frame
  await new Promise((r) => setTimeout(r, 80));
  const afterUnconfirmed = service.listDevices()[0];
  assert.equal(afterUnconfirmed.status, 'pending_first_connect');
  assert.equal(afterUnconfirmed.lastSeenAt, null);
  assert.equal(afterUnconfirmed.online, false);
  replayPhone.stop();
});

test('P2-P4 E2E: full RPC suite, auto keepAwake, risk-classified atomic remote approval (first-decision-wins)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-remote-p4-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const binPath = path.join(tmpDir, 'pi-relay');
  execFileSync('go', ['build', '-o', binPath, '.'], {
    cwd: path.resolve(__dirname, '../../remote/relay'),
    stdio: 'pipe',
  });

  const port = await getFreePort();
  const relay = startRelayBinary(binPath, port, path.join(tmpDir, 'relay.sqlite'));
  t.after(async () => { await relay.stop(); });
  await waitForHealth(relay.origin);

  const studioDb = new StudioDatabase(path.join(tmpDir, 'studio.sqlite'));
  const store = createRemoteControlStore({
    database: studioDb,
    encryptAsync: async (v) => ({ format: 'test', data: JSON.stringify(v) }),
    decryptAsync: async (e) => JSON.parse(e.data),
  });

  // Mock powerSaveBlocker to verify autoKeepAwake lifecycle
  let blockerActive = false;
  let blockerStarts = 0;
  let blockerStops = 0;
  const fakeBlocker = {
    start: () => { blockerActive = true; blockerStarts += 1; return 42; },
    stop: () => { blockerActive = false; blockerStops += 1; },
    isStarted: (id) => blockerActive && id === 42,
  };

  // Mock atomic confirmations registry matching confirmations.cjs contract
  const pendingConf = new Map();
  const confListeners = new Set();
  const fakeConfirmations = {
    listPendingConfirmations: () => [...pendingConf.values()],
    subscribeConfirmations: (cb) => { confListeners.add(cb); return () => confListeners.delete(cb); },
    resolveConfirmation: (id, { accepted, source }) => {
      const req = pendingConf.get(id);
      if (!req) return { resolved: false };
      pendingConf.delete(id);
      for (const cb of confListeners) {
        cb({ type: 'resolved', id, sessionId: req.sessionId, accepted, source });
      }
      return { resolved: true };
    },
    pushForTest: (req) => {
      pendingConf.set(req.id, req);
      for (const cb of confListeners) cb({ type: 'requested', confirmation: req });
    },
  };

  let interruptedIds = [];
  let configuredCalls = [];
  const service = createRemoteControlService({
    store,
    powerSaveBlocker: fakeBlocker,
    confirmations: fakeConfirmations,
    listModels: async () => [
      { ref: 'openai/gpt-4.1', name: 'GPT-4.1', provider: 'openai', apiKey: 'sk-SUPER-SECRET', reasoning: true },
    ],
    conversations: {
      async listWorkspaces() { return [{ cwd: '/work', name: 'work', sessions: [] }]; },
      async conversationPage(id) { return { id, messages: [], page: {} }; },
      async conversationSnapshot(id) { return { id, turnDiffs: [{ path: 'a.ts', added: 2 }] }; },
      async createConversation({ cwd, title }) { return { id: 'conv_new', cwd, title }; },
      async abortConversation(id) { interruptedIds.push(id); },
      async continueConversation({ id }) { return { ok: true, id }; },
      async configureConversation(input) { configuredCalls.push(input); return { ok: true }; },
      async conversationTodo() { return [{ id: 't1', title: 'Check tests', status: 'in_progress' }]; },
      async submitConversation() { return {}; },
      async subscribeConversation() { return {}; },
      async unsubscribeConversation() {},
    },
  });
  t.after(() => {
    service.shutdown();
    studioDb.close();
  });

  await service.setConfig({ enabled: true, relayOrigin: relay.origin, hostName: 'P4 Mac', autoKeepAwake: true });

  // Pair device with read + write + control + approve
  const started = await service.startPairing({ scopes: ['read', 'write', 'control', 'approve'] });
  const { proofKey, pskKey } = derivePairingKeys(decodeManualPairingCode(started.manualCode));
  const phoneStatic = generateX25519Keypair();
  let acceptedPayload = null;
  let hostStaticPub = null;

  const confirmPromise = new Promise((resolve) => {
    const off = service.onEvent((e) => {
      if (e.type === 'pairing.confirmation_required') { off(); resolve(e); }
    });
  });

  const pairDone = new Promise((resolve, reject) => {
    let pairNoise = null;
    const pairConn = new RelayRouteConnection({
      relayOrigin: relay.origin,
      role: 'pair-device',
      tokenBytes: proofKey,
      autoReconnect: false,
      onPeerOnline: () => {
        pairNoise = new NoiseTransportSession({
          mode: 'XXpsk0',
          transportKind: 'relay',
          initiator: true,
          localStatic: phoneStatic,
          psk: pskKey,
          sendRaw: (bytes) => pairConn.sendBinary(bytes),
          onReady: ({ remoteStaticPub }) => {
            hostStaticPub = remoteStaticPub;
            pairNoise.sendJson({ t: 'req', id: 'p1', method: 'pair.request', params: { name: 'P4 Phone', platform: 'ios', protocol: 1 } });
          },
          onMessage: (msg) => {
            if (msg.t === 'res' && msg.id === 'p1') {
              acceptedPayload = msg.result;
              pairNoise.destroy();
              pairConn.stop();
              resolve();
            }
          },
          onFatal: (r) => reject(new Error(r)),
        });
        pairNoise.start();
      },
      onBinary: (bytes) => { if (pairNoise) void pairNoise.handleBinary(bytes); },
    });
    pairConn.start();
  });

  await confirmPromise;
  const dec = await service.decidePairing(started.pairingId, 'allow');
  await pairDone;
  await new Promise((r) => setTimeout(r, 80));

  const phone = createFakePhoneClient({
    relayOrigin: relay.origin,
    routeId: acceptedPayload.routeId,
    devTok: base64UrlDecode(acceptedPayload.devTok),
    phoneStatic,
    hostStaticPub,
  });
  await phone.waitReady();

  // First frame promotes device -> autoKeepAwake activates powerSaveBlocker!
  assert.equal(blockerActive, false);
  const st = await phone.rpc('status.get');
  assert.equal(st.ok, true);
  assert.equal(blockerActive, true);
  assert.equal(blockerStarts, 1);

  // models.list strips apiKey, setModel validates allowlist
  const modelsRes = await phone.rpc('models.list');
  assert.equal(modelsRes.ok, true);
  assert.equal(modelsRes.result.models[0].ref, 'openai/gpt-4.1');
  assert.equal(JSON.stringify(modelsRes.result).includes('sk-SUPER-SECRET'), false);

  const badModel = await phone.rpc('conversation.setModel', { convId: 'conv_new', modelRef: 'evil/model' });
  assert.equal(badModel.ok, false);
  assert.equal(badModel.error.code, 'invalid_params');

  const okModel = await phone.rpc('conversation.setModel', { convId: 'conv_new', modelRef: 'openai/gpt-4.1' });
  assert.equal(okModel.ok, true);
  const okThink = await phone.rpc('conversation.setThinking', { convId: 'conv_new', thinkingLevel: 'high' });
  assert.equal(okThink.ok, true);
  assert.equal(configuredCalls.length, 2);

  // create / interrupt / continue / todos / changes / keepAwake
  const created = await phone.rpc('conversation.create', { cwd: '/work', title: '远程新建' });
  assert.equal(created.ok, true);
  assert.equal(created.result.id, 'conv_new');
  const intr = await phone.rpc('conversation.interrupt', { convId: 'conv_new' });
  assert.equal(intr.ok, true);
  assert.deepEqual(interruptedIds, ['conv_new']);
  const todos = await phone.rpc('todos.get', { convId: 'conv_new' });
  assert.equal(todos.result.items[0].title, 'Check tests');
  const changes = await phone.rpc('changes.summary', { convId: 'conv_new' });
  assert.equal(changes.result.turnDiffs[0].path, 'a.ts');

  const kaOff = await phone.rpc('keepAwake.set', { enabled: false });
  assert.equal(kaOff.ok, true);
  assert.equal(blockerActive, false);
  assert.equal(blockerStops, 1);

  // Approval risk classification & atomic first-decision-wins:
  // 1) High-risk shell command -> pushed to phone as remoteApprovable=false, respond rejected with scope_denied
  fakeConfirmations.pushForTest({
    id: 'req_shell',
    sessionId: 'conv_new',
    cwd: '/work',
    tool: { name: 'bash', arguments: { command: 'rm -rf /tmp/demo' } },
    risk: { level: 'high', title: '执行本机命令', detail: 'rm -rf /tmp/demo' },
  });
  await new Promise((r) => setTimeout(r, 60));
  const shellEvt = phone.events.find((e) => e.type === 'permission.requested' && e.data?.requestId === 'req_shell');
  assert.ok(shellEvt);
  assert.equal(shellEvt.data.category, 'shell');
  assert.equal(shellEvt.data.remoteApprovable, false);
  assert.equal(shellEvt.data.detail, 'rm -rf /tmp/demo');
  const shellDenied = await phone.rpc('permission.respond', { requestId: 'req_shell', decision: 'allow_once' });
  assert.equal(shellDenied.ok, false);
  assert.equal(shellDenied.error.code, 'scope_denied');

  // 2) workspace_edit -> denied by default until desktop enables allowWorkspaceEditApprove
  fakeConfirmations.pushForTest({
    id: 'req_edit',
    sessionId: 'conv_new',
    cwd: '/work',
    tool: { name: 'edit', arguments: { path: '/work/src/index.ts' } },
    risk: { level: 'medium', title: '修改工作区文件', detail: '/work/src/index.ts' },
  });
  const editDeniedBefore = await phone.rpc('permission.respond', { requestId: 'req_edit', decision: 'allow_once' });
  assert.equal(editDeniedBefore.ok, false);
  assert.equal(editDeniedBefore.error.code, 'scope_denied');

  // Enable allowWorkspaceEditApprove on desktop -> remote allow_once succeeds, second call gets conflict!
  service.updateDevice(dec.device.id, { allowWorkspaceEditApprove: true });
  const editAllow = await phone.rpc('permission.respond', { requestId: 'req_edit', decision: 'allow_once' });
  assert.equal(editAllow.ok, true);
  assert.equal(editAllow.result.decision, 'allow_once');
  const secondDecision = await phone.rpc('permission.respond', { requestId: 'req_edit', decision: 'deny' });
  assert.equal(secondDecision.ok, false);
  assert.equal(secondDecision.error.code, 'conflict');

  // 3) Credential path even via read tool -> permanently forbidden
  fakeConfirmations.pushForTest({
    id: 'req_cred',
    sessionId: 'conv_new',
    cwd: '/work',
    tool: { name: 'read', arguments: { path: '/work/.env.local' } },
    risk: { level: 'low', title: '读取工具', detail: '/work/.env.local' },
  });
  const credDenied = await phone.rpc('permission.respond', { requestId: 'req_cred', decision: 'allow_once' });
  assert.equal(credDenied.ok, false);
  assert.equal(credDenied.error.code, 'scope_denied');

  phone.stop();
});
