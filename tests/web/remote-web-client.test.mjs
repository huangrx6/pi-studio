import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { buildPairingQrUrl, generatePairingSecret } from '@pi-studio/remote-protocol';
import { extractAndScrubPairingFragment } from '../../remote/web/src/pairing-url.ts';
import {
  createMemoryRemoteStorage,
  generateNonExtractableWrappingKey,
  unwrapSecretWithKey,
  wrapSecretWithKey,
} from '../../remote/web/src/storage.ts';
import { pairWithHost, RemoteHostClient } from '../../remote/web/src/noise-client.ts';
import { buildQrSvgPath, encodeQrMatrix } from '../../web/src/features/mobile/qr-svg.ts';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { StudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createRemoteControlStore } = require('../../electron/main/domains/remote-control/store.cjs');
const { createRemoteControlService } = require('../../electron/main/domains/remote-control/index.cjs');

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

test('PWA pairing-url extracts relayOrigin & 27-char manual code and immediately scrubs fragment', () => {
  const secret = generatePairingSecret();
  const qrUrl = buildPairingQrUrl('https://app.example.cn/', 'https://relay.example.cn', secret);
  let scrubbedTo = '';
  const extracted = extractAndScrubPairingFragment(qrUrl, (clean) => {
    scrubbedTo = clean;
  });
  assert.ok(extracted);
  assert.equal(extracted.relayOrigin, 'https://relay.example.cn');
  assert.equal(extracted.manualCode.replace(/-/g, '').length, 27);
  assert.equal(scrubbedTo, 'https://app.example.cn/pair');
  assert.equal(scrubbedTo.includes('#'), false);

  assert.equal(extractAndScrubPairingFragment('https://app.example.cn/'), null);
  assert.equal(extractAndScrubPairingFragment('https://app.example.cn/#invalid=1'), null);
});

test('Local QR SVG encoder produces valid ISO finder patterns for realistic pairing URLs', () => {
  const secret = generatePairingSecret();
  const qrUrl = buildPairingQrUrl('https://app.example.cn', 'https://relay.example.cn', secret);
  const { size, modules } = encodeQrMatrix(qrUrl);
  assert.ok(size >= 29 && size <= 57);
  assert.equal(modules.length, size * size);
  // Top-left 7x7 finder corners must be dark, inner ring light, center dark
  assert.equal(modules[0], 1);
  assert.equal(modules[6], 1);
  assert.equal(modules[1 * size + 1], 0);
  assert.equal(modules[3 * size + 3], 1);

  const svg = buildQrSvgPath(qrUrl);
  assert.equal(svg.quietSize, size + 8);
  assert.ok(svg.path.startsWith('M4,4h1v1h-1z'));
});

test('WebCrypto non-extractable AES-GCM wrapping protects secrets and rejects tampering', async () => {
  const key = await generateNonExtractableWrappingKey();
  assert.ok(key);
  assert.equal(key.extractable, false);

  const secret = new Uint8Array(32);
  crypto.getRandomValues(secret);
  const wrapped = await wrapSecretWithKey(key, secret);
  assert.equal(wrapped.alg, 'A256GCM');

  const unwrapped = await unwrapSecretWithKey(key, wrapped);
  assert.deepEqual(unwrapped, secret);

  // Tampered ciphertext must fail AES-GCM authentication
  const tampered = { ...wrapped, ctB64: `${wrapped.ctB64.slice(0, -2)}AA` };
  await assert.rejects(() => unwrapSecretWithKey(key, tampered));
});

test('PWA pairWithHost + RemoteHostClient connects to real pi-relay and Pi Studio host end-to-end', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-pwa-e2e-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const binPath = path.join(tmpDir, 'pi-relay');
  execFileSync('go', ['build', '-o', binPath, '.'], {
    cwd: path.resolve(__dirname, '../../remote/relay'),
    stdio: 'pipe',
  });

  const port = await getFreePort();
  const proc = spawn(binPath, ['-listen', `127.0.0.1:${port}`, '-db', path.join(tmpDir, 'relay.sqlite')], {
    stdio: 'ignore',
  });
  t.after(
    () =>
      new Promise((resolve) => {
        if (proc.exitCode !== null) return resolve();
        proc.once('exit', () => resolve());
        proc.kill('SIGTERM');
      })
  );
  const relayOrigin = `http://127.0.0.1:${port}`;
  await waitForHealth(relayOrigin);

  const studioDb = new StudioDatabase(path.join(tmpDir, 'studio.sqlite'));
  const store = createRemoteControlStore({
    database: studioDb,
    encryptAsync: async (v) => ({ format: 'test', data: JSON.stringify(v) }),
    decryptAsync: async (e) => JSON.parse(e.data),
  });
  const service = createRemoteControlService({
    store,
    conversations: {
      async listWorkspaces() {
        return [
          {
            cwd: '/proj/app',
            name: 'app',
            sessions: [{ id: 'c_pwa', title: 'PWA 测试会话', running: false, updatedAt: 2000, pinned: true }],
          },
        ];
      },
      async conversationPage(id) {
        return { id, title: 'PWA 测试会话', running: false, messages: [], page: {} };
      },
      async conversationSnapshot(id) {
        return { id, title: 'PWA 测试会话', running: false };
      },
      async submitConversation(input) {
        return { conversationId: input.id, requestId: input.requestId, submissionId: 'sub_pwa', admitted: true };
      },
      async subscribeConversation() {
        return {};
      },
      async unsubscribeConversation() {},
    },
  });
  t.after(() => {
    service.shutdown();
    studioDb.close();
  });

  await service.setConfig({
    enabled: true,
    relayOrigin,
    appOrigin: 'https://app.example.cn',
    hostName: 'MacBook Pro',
  });

  const started = await service.startPairing({ scopes: ['read', 'write'] });
  const extracted = extractAndScrubPairingFragment(started.qrUrl);
  assert.ok(extracted);

  const confirmPromise = new Promise((resolve) => {
    const off = service.onEvent((evt) => {
      if (evt.type === 'pairing.confirmation_required') {
        off();
        resolve(evt);
      }
    });
  });

  const pwaStorage = createMemoryRemoteStorage();
  const progressPhases = [];
  const pairPromise = pairWithHost({
    relayOrigin: extracted.relayOrigin,
    manualCode: extracted.manualCode,
    deviceName: 'iPhone 16',
    storage: pwaStorage,
    onProgress: (p) => progressPhases.push(p.phase),
  });

  const confirmEvt = await confirmPromise;
  assert.equal(confirmEvt.deviceName, 'iPhone 16');
  await service.decidePairing(started.pairingId, 'allow');

  const pairedHost = await pairPromise;
  assert.equal(pairedHost.hostName, 'MacBook Pro');
  assert.ok(progressPhases.includes('awaiting_confirm'));
  assert.ok(progressPhases.includes('accepted'));
  assert.equal((await pwaStorage.listHosts()).length, 1);

  await new Promise((r) => setTimeout(r, 100));

  let latestStatus = null;
  let revokedFired = false;
  const client = new RemoteHostClient({
    host: pairedHost,
    storage: pwaStorage,
    onStatus: (st) => {
      latestStatus = st;
    },
    onRevoked: () => {
      revokedFired = true;
    },
  });
  t.after(() => client.stop());

  await client.start();
  await client.waitOnline(8_000);
  assert.equal(latestStatus?.hostName, 'MacBook Pro');

  const list = await client.rpc('conversation.list', { limit: 20 });
  assert.equal(list.items[0].id, 'c_pwa');
  assert.equal(list.items[0].title, 'PWA 测试会话');

  const submitRes = await client.rpc('conversation.submit', {
    convId: 'c_pwa',
    clientRequestId: crypto.randomUUID(),
    text: '从手机发来的消息',
  });
  assert.equal(submitRes.submissionId, 'sub_pwa');

  // Self-revoke removes host from PWA storage and revokes device on desktop
  await client.rpc('device.revokeSelf', {});
  const revokeDeadline = Date.now() + 2_000;
  while (!revokedFired && Date.now() < revokeDeadline) {
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(revokedFired, true);
  assert.equal((await pwaStorage.listHosts()).length, 0);
  assert.equal(service.listDevices().length, 0);

  // Re-pairing the same physical device (same static pubkey) must succeed with a fresh route
  const started2 = await service.startPairing({ scopes: ['read', 'write'] });
  const extracted2 = extractAndScrubPairingFragment(started2.qrUrl);
  assert.ok(extracted2);

  const confirmPromise2 = new Promise((resolve) => {
    const off = service.onEvent((evt) => {
      if (evt.type === 'pairing.confirmation_required') {
        off();
        resolve(evt);
      }
    });
  });

  const pairPromise2 = pairWithHost({
    relayOrigin: extracted2.relayOrigin,
    manualCode: extracted2.manualCode,
    deviceName: 'iPhone 16',
    storage: pwaStorage,
  });

  await confirmPromise2;
  await service.decidePairing(started2.pairingId, 'allow');

  const repairedHost = await pairPromise2;
  assert.notEqual(repairedHost.routeId, pairedHost.routeId);
  assert.equal(service.listDevices().length, 1);

  const client2 = new RemoteHostClient({ host: repairedHost, storage: pwaStorage });
  t.after(() => client2.stop());
  await client2.start();
  await client2.waitOnline(8_000);
});

test('sanitizeRemoteSnapshotMessages omits oversized base64 images and caps total payload size', () => {
  const { sanitizeRemoteSnapshotMessages } = require('../../electron/main/domains/remote-control/rpc-router.cjs');
  const hugeImageB64 = 'A'.repeat(1_200_000);
  const hugeToolText = 'x'.repeat(20_000);
  const raw = [
    {
      id: 'm1',
      role: 'user',
      content: [
        { type: 'text', text: '看看这张截图' },
        { type: 'image', mimeType: 'image/png', data: hugeImageB64 },
      ],
      timestamp: 1000,
    },
    {
      id: 'm2',
      role: 'assistant',
      model: 'claude-sonnet',
      content: [
        { type: 'thinking', thinking: '分析中', thinkingSignature: 'S'.repeat(50_000) },
        { type: 'text', text: '好的，我看一下。' },
      ],
      timestamp: 2000,
    },
    {
      id: 'm3',
      role: 'toolResult',
      toolName: 'bash',
      content: [{ type: 'text', text: hugeToolText }],
      isError: false,
      timestamp: 3000,
    },
  ];

  const { messages, trimmedOlder } = sanitizeRemoteSnapshotMessages(raw, 200_000);
  assert.equal(trimmedOlder, false);
  assert.equal(messages.length, 3);
  assert.equal(messages[0].content[1].type, 'image');
  assert.equal(messages[0].content[1].omitted, true);
  assert.equal(messages[0].content[1].data, undefined);
  assert.equal(messages[1].content[0].thinkingSignature, undefined);
  assert.ok(messages[2].content[0].text.length < 5_000);
  assert.ok(Buffer.byteLength(JSON.stringify(messages), 'utf8') < 10_000);
});
