'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { installSystemFetch, resetSystemFetch } = require('../../electron/main/core/http-fetch.cjs');
const { createRemoteControlService } = require('../../electron/main/domains/remote-control/index.cjs');
const { createRelayControlClient, formatRelayFetchError } = require('../../electron/main/domains/remote-control/relay-client.cjs');

test('remote-control service picks up systemFetch installed after service construction', async () => {
  resetSystemFetch();
  const seenUrls = [];
  const fakeStore = {
    getSettings: () => ({
      enabled: true,
      relayOrigin: 'https://relay.example.test',
      appOrigin: 'https://app.example.test',
      directEndpoint: '',
      hostName: 'Test Mac',
      autoKeepAwake: false,
      defaultScopes: ['read', 'write'],
      updatedAt: 1,
    }),
    listDevices: () => [],
    listRoutes: () => [],
    listActiveRoutes: () => [],
    appendAudit: () => {},
  };

  // Construct service BEFORE installSystemFetch (matching registerIpc -> initializeNetwork order).
  const service = createRemoteControlService({
    store: fakeStore,
    powerSaveBlocker: null,
  });

  installSystemFetch(async (url, init) => {
    seenUrls.push({ url: String(url), method: init?.method || 'GET', hasSignal: Boolean(init?.signal) });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  try {
    const res = await service.testRelay('https://relay.example.test');
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(seenUrls.length, 1);
    assert.equal(seenUrls[0].url, 'https://relay.example.test/v1/health');
    assert.equal(seenUrls[0].hasSignal, true);
  } finally {
    service.shutdown();
    resetSystemFetch();
  }
});

test('relay control client formats fetch failures with origin, reason, and cause', async () => {
  const timeoutCause = Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
  const fetchErr = new TypeError('fetch failed', { cause: timeoutCause });

  const formattedTimeout = formatRelayFetchError('https://relay.example.test', fetchErr);
  assert.match(formattedTimeout.message, /无法连接中继服务器 https:\/\/relay\.example\.test/);
  assert.match(formattedTimeout.message, /连接超时/);
  assert.equal(formattedTimeout.cause, fetchErr);

  const refusedErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8787'), { code: 'ECONNREFUSED' }),
  });
  const formattedRefused = formatRelayFetchError('http://127.0.0.1:8787', refusedErr);
  assert.match(formattedRefused.message, /连接被拒绝/);

  const dnsErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND relay.invalid'), { code: 'ENOTFOUND' }),
  });
  const formattedDns = formatRelayFetchError('https://relay.invalid', dnsErr);
  assert.match(formattedDns.message, /域名解析失败/);

  const client = createRelayControlClient({
    relayOrigin: 'https://relay.example.test',
    identity: {
      hostSig: { privateKey: null, publicKey: null },
      sigPubB64: '',
    },
    fetchFn: async () => {
      throw fetchErr;
    },
  });

  await assert.rejects(
    () => client.health(),
    (err) => err instanceof Error && err.message.includes('连接超时') && err.cause === fetchErr,
  );
});
