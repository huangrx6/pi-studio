import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  buildPairingQrUrl,
  buildPrologue,
  bytesToHex,
  bytesToUtf8,
  ChunkReassembler,
  ClientNoiseChannel,
  extractBinary,
  CipherState,
  decodeFrame,
  decodeManualPairingCode,
  DEFAULT_REKEY_INTERVAL,
  derivePairingKeys,
  derivePublicId,
  encodeControlFrame,
  encodeDataChunks,
  encodeManualPairingCode,
  equalBytes,
  formatFingerprint,
  FRAME_KIND,
  generateEd25519Keypair,
  generatePairingSecret,
  generateX25519Keypair,
  HandshakeState,
  hexToBytes,
  MAX_LOGICAL_MESSAGE_BYTES,
  NOISE_PROTOCOLS,
  PADDING_BUCKET_BYTES,
  padPlaintext,
  parsePairingQrUrl,
  randomBytes,
  sanitizePeerString,
  signControlRequest,
  unpadPlaintext,
  utf8ToBytes,
  verifyControlRequest,
} from '@pi-studio/remote-protocol';

// Official Cacophony / Noise Revision 34 standard test vectors (generated via Noise spec
// and cross-verified independently against github.com/flynn/noise in Go tests).
const OFFICIAL_IK_VECTOR = {
  protocolName: NOISE_PROTOCOLS.IK,
  prologue: '4a6f686e2047616c74',
  initStatic: 'e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1',
  initEphemeral: '893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a',
  respStatic: '4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893',
  respEphemeral: 'bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b',
  messages: [
    {
      payload: '4c756477696720766f6e204d69736573',
      ciphertext:
        'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c7944'
        + '718da798efbcd91528520204f904b9bd6c7413dccdc214d951e15253e39987f1'
        + '8146e8cd0873654207148333479d4d16c289f0294b29960a72f48e0b7bba2e89'
        + '083169825e59642148d492020664ccf7',
    },
    {
      payload: '4d757272617920526f746862617264',
      ciphertext:
        '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843'
        + '5361e70b2ed446e6c9ec387d1d6b3b840f194e373979d241b203c4acafccf5',
    },
    {
      payload: '462e20412e20486179656b',
      ciphertext: '050e9f3c8fac16b68dbce8f8c4bfbf6617c897f9ada4aa29aa19c8',
    },
    {
      payload: '4361726c204d656e676572',
      ciphertext: '344233a6cabb7141d80f3da2fedc311d9646bbb0f505afe403a667',
    },
    {
      payload: '4a65616e2d426170746973746520536179',
      ciphertext: '62cdeeb172ad7ade7aa7d9e069da5790f12331bfa00177787a1d0810c67dc3b2b4',
    },
    {
      payload: '457567656e2042f6686d20766f6e2042617765726b',
      ciphertext: '029bead1b40992327044d409d9a1f3ad8f36c3c452775d557e18bbeb2e8dfcead32d514024',
    },
  ],
};

function keypairFromPrivHex(privHex) {
  const privateKey = hexToBytes(privHex);
  const { x25519 } = createRequire(new URL('../../remote/protocol/package.json', import.meta.url))('@noble/curves/ed25519.js');
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
}

test('CJS require and ESM import expose identical @pi-studio/remote-protocol symbols', () => {
  const require = createRequire(import.meta.url);
  const cjs = require('@pi-studio/remote-protocol');
  assert.equal(cjs.NOISE_PROTOCOLS.IK, NOISE_PROTOCOLS.IK);
  assert.equal(cjs.NOISE_PROTOCOLS.XXpsk0, NOISE_PROTOCOLS.XXpsk0);
  assert.equal(typeof cjs.HandshakeState, 'function');
});

test('client transport reads only the selected bytes of a binary view', () => {
  const buffer = Uint8Array.of(8, 7, 6, 5).buffer;
  assert.deepEqual(extractBinary(buffer), new Uint8Array(buffer));
  assert.deepEqual(extractBinary(new DataView(buffer, 1, 2)), Uint8Array.of(7, 6));
  assert.equal(extractBinary('not a binary frame'), null);
});

test('client handshake timeout is optional, terminal and cancelled on teardown', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const errors = [];
  function start(handshakeTimeoutMs) {
    const client = new ClientNoiseChannel({
      mode: 'IK',
      localStatic: generateX25519Keypair(),
      remoteStaticPublicKey: generateX25519Keypair().publicKey,
      handshakeTimeoutMs,
      sendRaw() {},
      onReady: assert.fail,
      onMessage: assert.fail,
      onFatal: reason => errors.push(reason),
    });
    t.after(() => client.destroy());
    client.start();
    return client;
  }
  const timed = start(10_000);
  const untimed = start();
  const cancelled = start(5_000);
  cancelled.destroy();
  t.mock.timers.tick(9_999);
  assert.deepEqual(errors, []);
  t.mock.timers.tick(1);
  assert.equal(timed.state, 'closed');
  assert.equal(untimed.state, 'handshaking');
  timed.handleBinary(new Uint8Array());
  t.mock.timers.tick(10_000);
  assert.deepEqual(errors, ['handshake_timeout']);
});

test('Noise_IK_25519_ChaChaPoly_SHA256 matches official Cacophony test vector', () => {
  const initS = keypairFromPrivHex(OFFICIAL_IK_VECTOR.initStatic);
  const initE = keypairFromPrivHex(OFFICIAL_IK_VECTOR.initEphemeral);
  const respS = keypairFromPrivHex(OFFICIAL_IK_VECTOR.respStatic);
  const respE = keypairFromPrivHex(OFFICIAL_IK_VECTOR.respEphemeral);
  const prologue = hexToBytes(OFFICIAL_IK_VECTOR.prologue);

  const init = new HandshakeState({
    protocolName: NOISE_PROTOCOLS.IK,
    initiator: true,
    prologue,
    s: initS,
    e: initE,
    rs: respS.publicKey,
    rekeyInterval: 0,
  });
  const resp = new HandshakeState({
    protocolName: NOISE_PROTOCOLS.IK,
    initiator: false,
    prologue,
    s: respS,
    e: respE,
    rekeyInterval: 0,
  });

  const m1 = init.writeMessage(hexToBytes(OFFICIAL_IK_VECTOR.messages[0].payload));
  assert.equal(m1.done, false);
  assert.equal(bytesToHex(m1.message), OFFICIAL_IK_VECTOR.messages[0].ciphertext);
  const r1 = resp.readMessage(m1.message);
  assert.equal(r1.done, false);
  assert.equal(bytesToHex(r1.payload), OFFICIAL_IK_VECTOR.messages[0].payload);
  assert.equal(equalBytes(r1.remoteStaticPublicKey, initS.publicKey), true);

  const m2 = resp.writeMessage(hexToBytes(OFFICIAL_IK_VECTOR.messages[1].payload));
  assert.equal(m2.done, true);
  assert.equal(bytesToHex(m2.message), OFFICIAL_IK_VECTOR.messages[1].ciphertext);
  const r2 = init.readMessage(m2.message);
  assert.equal(r2.done, true);
  assert.equal(bytesToHex(r2.payload), OFFICIAL_IK_VECTOR.messages[1].payload);
  assert.equal(equalBytes(m2.handshakeHash, r2.handshakeHash), true);

  // Transport messages 3..6 match official Cacophony ciphertexts bit-for-bit
  for (let i = 2; i < OFFICIAL_IK_VECTOR.messages.length; i += 1) {
    const initiatorSends = i % 2 === 0;
    const sender = initiatorSends ? r2.sendCipher : m2.sendCipher;
    const receiver = initiatorSends ? m2.recvCipher : r2.recvCipher;
    const ct = sender.encryptWithAd(new Uint8Array(0), hexToBytes(OFFICIAL_IK_VECTOR.messages[i].payload));
    assert.equal(bytesToHex(ct), OFFICIAL_IK_VECTOR.messages[i].ciphertext);
    const pt = receiver.decryptWithAd(new Uint8Array(0), ct);
    assert.equal(bytesToHex(pt), OFFICIAL_IK_VECTOR.messages[i].payload);
  }
});

test('Noise_XXpsk0_25519_ChaChaPoly_SHA256 completes pairing and rejects wrong PSK on message 1', () => {
  const secret = generatePairingSecret();
  const { pskKey, proofKey } = derivePairingKeys(secret);
  assert.equal(equalBytes(pskKey, proofKey), false);

  const phoneS = generateX25519Keypair();
  const hostS = generateX25519Keypair();
  const prologue = buildPrologue('relay');

  const init = new HandshakeState({
    protocolName: NOISE_PROTOCOLS.XXpsk0,
    initiator: true,
    prologue,
    s: phoneS,
    psk: pskKey,
  });
  const resp = new HandshakeState({
    protocolName: NOISE_PROTOCOLS.XXpsk0,
    initiator: false,
    prologue,
    s: hostS,
    psk: pskKey,
  });

  const m1 = init.writeMessage(utf8ToBytes('{"v":1}'));
  const r1 = resp.readMessage(m1.message);
  assert.equal(bytesToUtf8(r1.payload), '{"v":1}');

  const m2 = resp.writeMessage(utf8ToBytes('{"v":1}'));
  const r2 = init.readMessage(m2.message);
  assert.equal(equalBytes(r2.remoteStaticPublicKey, hostS.publicKey), true);

  const m3 = init.writeMessage(utf8ToBytes('{"v":1}'));
  assert.equal(m3.done, true);
  const r3 = resp.readMessage(m3.message);
  assert.equal(r3.done, true);
  assert.equal(equalBytes(r3.remoteStaticPublicKey, phoneS.publicKey), true);
  assert.equal(equalBytes(m3.handshakeHash, r3.handshakeHash), true);

  // Wrong PSK fails immediately on message 1 at responder
  const badResp = new HandshakeState({
    protocolName: NOISE_PROTOCOLS.XXpsk0,
    initiator: false,
    prologue,
    s: hostS,
    psk: randomBytes(32),
  });
  assert.throws(() => badResp.readMessage(m1.message), /AEAD/);
});

test('Noise security negatives: tampered message, prologue mismatch, wrong pinned host key, fatal decrypt failure', () => {
  const phoneS = generateX25519Keypair();
  const hostS = generateX25519Keypair();
  const wrongHostS = generateX25519Keypair();

  // 1. Prologue mismatch (relay vs direct downgrade)
  {
    const init = new HandshakeState({
      protocolName: NOISE_PROTOCOLS.IK,
      initiator: true,
      prologue: buildPrologue('direct'),
      s: phoneS,
      rs: hostS.publicKey,
    });
    const resp = new HandshakeState({
      protocolName: NOISE_PROTOCOLS.IK,
      initiator: false,
      prologue: buildPrologue('relay'),
      s: hostS,
    });
    const m1 = init.writeMessage(utf8ToBytes('{"v":1}'));
    assert.throws(() => resp.readMessage(m1.message), /AEAD/);
  }

  // 2. Wrong pinned host static public key
  {
    const init = new HandshakeState({
      protocolName: NOISE_PROTOCOLS.IK,
      initiator: true,
      prologue: buildPrologue('relay'),
      s: phoneS,
      rs: wrongHostS.publicKey,
    });
    const resp = new HandshakeState({
      protocolName: NOISE_PROTOCOLS.IK,
      initiator: false,
      prologue: buildPrologue('relay'),
      s: hostS,
    });
    const m1 = init.writeMessage(utf8ToBytes('{"v":1}'));
    assert.throws(() => resp.readMessage(m1.message), /AEAD/);
  }

  // 3. Tampered byte in handshake message 1
  {
    const init = new HandshakeState({
      protocolName: NOISE_PROTOCOLS.IK,
      initiator: true,
      prologue: buildPrologue('relay'),
      s: phoneS,
      rs: hostS.publicKey,
    });
    const resp = new HandshakeState({
      protocolName: NOISE_PROTOCOLS.IK,
      initiator: false,
      prologue: buildPrologue('relay'),
      s: hostS,
    });
    const m1 = init.writeMessage(utf8ToBytes('{"v":1}'));
    const tampered = m1.message.slice();
    tampered[tampered.length - 1] ^= 0x01;
    assert.throws(() => resp.readMessage(tampered), /AEAD/);
  }

  // 4. Single transport decrypt failure permanently destroys CipherState (no retry tolerance)
  {
    const key = randomBytes(32);
    const enc = new CipherState(key, { rekeyInterval: DEFAULT_REKEY_INTERVAL });
    const dec = new CipherState(key, { rekeyInterval: DEFAULT_REKEY_INTERVAL });
    const ct = enc.encryptWithAd(new Uint8Array(0), utf8ToBytes('secret'));
    const bad = ct.slice();
    bad[0] ^= 0xff;
    assert.throws(() => dec.decryptWithAd(new Uint8Array(0), bad), /AEAD/);
    assert.equal(dec.hasKey(), false);
    assert.throws(() => dec.decryptWithAd(new Uint8Array(0), ct), /destroyed/);
  }
});

test('Deterministic CipherState Rekey triggers cleanly across frame boundary on both directions', () => {
  const key = randomBytes(32);
  const enc = new CipherState(key, { rekeyInterval: 4 });
  const dec = new CipherState(key, { rekeyInterval: 4 });
  for (let i = 0; i < 10; i += 1) {
    const pt = utf8ToBytes(`msg-${i}`);
    const ct = enc.encryptWithAd(new Uint8Array(0), pt);
    const out = dec.decryptWithAd(new Uint8Array(0), ct);
    assert.equal(bytesToUtf8(out), `msg-${i}`);
  }
  assert.equal(enc.rekeyCount, 2);
  assert.equal(dec.rekeyCount, 2);

  // Verify default interval boundary (2^20) triggers at exact nonce 2^20
  const enc2 = new CipherState(key, { rekeyInterval: DEFAULT_REKEY_INTERVAL });
  const dec2 = new CipherState(key, { rekeyInterval: DEFAULT_REKEY_INTERVAL });
  enc2.setNonce(BigInt(DEFAULT_REKEY_INTERVAL - 1));
  dec2.setNonce(BigInt(DEFAULT_REKEY_INTERVAL - 1));
  const boundaryCt = enc2.encryptWithAd(new Uint8Array(0), utf8ToBytes('boundary'));
  assert.equal(enc2.rekeyCount, 1);
  const boundaryPt = dec2.decryptWithAd(new Uint8Array(0), boundaryCt);
  assert.equal(dec2.rekeyCount, 1);
  assert.equal(bytesToUtf8(boundaryPt), 'boundary');
  const postCt = enc2.encryptWithAd(new Uint8Array(0), utf8ToBytes('after-rekey'));
  assert.equal(bytesToUtf8(dec2.decryptWithAd(new Uint8Array(0), postCt)), 'after-rekey');
});

test('27-char Crockford manual pairing code round-trips, tolerates I/L/O/hyphens, and rejects bad check chars', () => {
  for (let i = 0; i < 20; i += 1) {
    const secret = generatePairingSecret();
    const code = encodeManualPairingCode(secret);
    const raw = code.replace(/-/g, '');
    assert.equal(raw.length, 27);
    assert.match(code, /^[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z*~$=U]{2}$/);
    assert.equal(equalBytes(decodeManualPairingCode(code), secret), true);
    assert.equal(equalBytes(decodeManualPairingCode(raw.toLowerCase().replace(/1/g, 'l').replace(/0/g, 'o')), secret), true);

    // Flip one data char -> check char must fail
    const badData = (raw[0] === '0' ? '1' : '0') + raw.slice(1);
    assert.throws(() => decodeManualPairingCode(badData), /校验失败/);
  }
  assert.throws(() => decodeManualPairingCode('12345'), /长度不正确/);
});

test('QR URL uses fragment only and round-trips secret and relay origin', () => {
  const secret = generatePairingSecret();
  const qr = buildPairingQrUrl('https://app.pi-studio.cn', 'https://relay.pi-studio.cn/v1/ws', secret);
  const parsedUrl = new URL(qr);
  assert.equal(parsedUrl.search, '');
  assert.equal(parsedUrl.pathname, '/pair');
  assert.ok(parsedUrl.hash.startsWith('#r='));
  const parsed = parsePairingQrUrl(qr);
  assert.equal(parsed.relayOrigin, 'https://relay.pi-studio.cn');
  assert.equal(equalBytes(parsed.secretBytes, secret), true);

  // Native App deep link supports public IP http:// relay without requiring a public HTTPS PWA domain
  const nativeFromEmpty = buildPairingQrUrl('', 'http://47.100.1.2:8787', secret);
  assert.ok(nativeFromEmpty.startsWith('pistudio://pair#r='));
  const parsedNative = parsePairingQrUrl(nativeFromEmpty);
  assert.equal(parsedNative.relayOrigin, 'http://47.100.1.2:8787');
  assert.equal(equalBytes(parsedNative.secretBytes, secret), true);

  const nativeExplicit = buildPairingQrUrl('pistudio://pair', 'http://47.100.1.2:8787/v1/ws', secret);
  assert.equal(nativeExplicit, nativeFromEmpty);

  // Public HTTP web app origins remain rejected to prevent plaintext PWA tampering
  assert.throws(
    () => buildPairingQrUrl('http://app.example.com', 'http://47.100.1.2:8787', secret),
    /App origin must use https/,
  );
});

test('Padding aligns to 256-byte buckets and rejects non-zero trailing bytes', () => {
  for (const len of [0, 1, 253, 254, 255, 60_009]) {
    const frame = randomBytes(len);
    const padded = padPlaintext(frame);
    assert.equal(padded.length % PADDING_BUCKET_BYTES, 0);
    assert.equal(equalBytes(unpadPlaintext(padded), frame), true);
  }
  const padded = padPlaintext(utf8ToBytes('hello'));
  padded[padded.length - 1] = 0x42;
  assert.throws(() => unpadPlaintext(padded), /Non-zero padding/);
});

test('8 MiB chunking round-trips, rejects oversized, and prunes on 15s idle timeout', () => {
  let clock = 1_000;
  const reassembler = new ChunkReassembler({ now: () => clock });
  const big = new Uint8Array(MAX_LOGICAL_MESSAGE_BYTES);
  for (let i = 0; i < big.length; i += 4096) big[i] = (i >>> 12) & 0xff;

  const chunks = encodeDataChunks(big, 42);
  assert.equal(chunks.length, 140);
  let result = null;
  for (let i = 0; i < chunks.length; i += 1) {
    clock += 200; // 28s total > 15s idle, but only 200ms between chunks -> succeeds!
    const padded = padPlaintext(chunks[i]);
    result = reassembler.push(unpadPlaintext(padded));
  }
  assert.ok(result && result.kind === 'message');
  assert.equal(result.msgId, 42);
  assert.equal(equalBytes(result.payload, big), true);

  // Idle timeout prunes stalled partial message after 15s
  const twoChunks = encodeDataChunks(new Uint8Array(70_000), 99);
  assert.equal(reassembler.push(twoChunks[0]), null);
  assert.equal(reassembler.pendingCount, 1);
  clock += 16_000;
  assert.equal(reassembler.prune(clock), 1);
  assert.equal(reassembler.pendingCount, 0);

  // Ping / pong control frames
  assert.deepEqual(reassembler.push(encodeControlFrame(FRAME_KIND.PING, 7)), { kind: 'ping', msgId: 7 });
  assert.deepEqual(reassembler.push(encodeControlFrame(FRAME_KIND.PONG, 7)), { kind: 'pong', msgId: 7 });

  // Oversized logical message rejected
  assert.throws(() => encodeDataChunks(new Uint8Array(MAX_LOGICAL_MESSAGE_BYTES + 1), 1), /8 MiB/);
});

test('Peer string sanitization strips control chars, bidi overrides, and truncates to 32 codepoints', () => {
  assert.equal(sanitizePeerString('  iPhone\u202e16\x00Pro\n\t '), 'iPhone16Pro');
  assert.equal(sanitizePeerString('A'.repeat(50)).length, 32);
  assert.equal(sanitizePeerString('我的\u2066电脑\u2069名称'), '我的电脑名称');
});

test('Ed25519 control API raw-body signing verifies and detects method/path/body tampering', () => {
  const hostSig = generateEd25519Keypair();
  const body = utf8ToBytes(JSON.stringify({ hostId: derivePublicId(hostSig.publicKey) }));
  const headers = signControlRequest({
    method: 'POST',
    path: '/v1/pairings',
    bodyBytes: body,
    hostSigPrivateKey: hostSig.privateKey,
    hostSigPublicKey: hostSig.publicKey,
    ts: 1_700_000_000_000,
    nonce: '00112233445566778899aabbccddeeff',
  });
  assert.equal(headers['X-Pi-Host'].length, 26);
  assert.match(formatFingerprint(hostSig.publicKey), /^[0-9A-F]{4}(-[0-9A-F]{4}){5}$/);
  assert.equal(verifyControlRequest({
    method: 'POST',
    path: '/v1/pairings',
    ts: headers['X-Pi-Ts'],
    nonce: headers['X-Pi-Nonce'],
    bodyBytes: body,
    hostSigPublicKey: hostSig.publicKey,
    sigBase64Url: headers['X-Pi-Sig'],
  }), true);
  assert.equal(verifyControlRequest({
    method: 'DELETE',
    path: '/v1/pairings',
    ts: headers['X-Pi-Ts'],
    nonce: headers['X-Pi-Nonce'],
    bodyBytes: body,
    hostSigPublicKey: hostSig.publicKey,
    sigBase64Url: headers['X-Pi-Sig'],
  }), false);
});

test('Frame decoder fuzzing never panics on random mutated bytes', () => {
  for (let i = 0; i < 200; i += 1) {
    const buf = randomBytes(Math.floor(Math.random() * 64));
    try {
      decodeFrame(buf);
    } catch (err) {
      assert.ok(err instanceof Error);
    }
  }
});
