const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Server: SshServer, utils: sshUtils } = require('ssh2');
const { STATUS_CODE: SFTP_STATUS, OPEN_MODE: SFTP_OPEN_MODE } = sshUtils.sftp;

const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createRemoteHostStore } = require('../../electron/main/domains/remote-hosts/host-store.cjs');
const { createRemoteHostsService } = require('../../electron/main/domains/remote-hosts/index.cjs');
const {
  buildConnectConfig,
  resolveAgentSocketPath,
  evaluateKeyboardInteractiveRound,
  redactErrorText,
  formatSha256Fingerprint,
} = require('../../electron/main/domains/remote-hosts/ssh-client.cjs');
const {
  buildSystemProbeCommand,
  buildCliProbeInnerScript,
  buildBatchCliProbeInnerScript,
  parseBatchCliProbeOutput,
  parseSystemProbeOutput,
  classifyCliProbeResult,
  probeRemoteHost,
} = require('../../electron/main/domains/remote-hosts/host-probe.cjs');
const { previewSshConfigImport } = require('../../electron/main/domains/remote-hosts/ssh-config-import.cjs');

function makeTempDir(prefix = 'pi-remote-hosts-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestStore(dir) {
  const studioDb = createStudioDatabase(path.join(dir, 'studio.db'));
  // Deterministic mock safeStorage envelope (proves secrets are encrypted in SQLite, never plaintext)
  const encryptAsync = async (plaintext) => ({
    mode: 'mock-safe-storage',
    ciphertext: Buffer.from(`enc:${plaintext}`, 'utf8').toString('base64'),
  });
  const decryptAsync = async (envelope) => {
    if (!envelope?.ciphertext) return undefined;
    const raw = Buffer.from(envelope.ciphertext, 'base64').toString('utf8');
    return raw.startsWith('enc:') ? raw.slice(4) : undefined;
  };
  const store = createRemoteHostStore({
    database: studioDb,
    encryptAsync,
    decryptAsync,
  });
  return { studioDb, store };
}

function generateHostKey(type = 'ed25519') {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const pair = sshUtils.generateKeyPairSync(type, type === 'rsa' ? { bits: 2048 } : undefined);
    const parsed = sshUtils.parseKey(pair.public);
    const parsedPrivate = sshUtils.parseKey(pair.private);
    if (
      parsed &&
      !(parsed instanceof Error) &&
      typeof parsed.getPublicSSH === 'function' &&
      parsedPrivate &&
      !(parsedPrivate instanceof Error)
    ) {
      const pubBuf = parsed.getPublicSSH();
      return {
        privatePem: pair.private,
        publicSsh: pubBuf,
        algorithm: parsed.type,
        fingerprint: formatSha256Fingerprint(pubBuf),
      };
    }
  }
  throw new Error(`Failed to generate valid ${type} SSH host key`);
}

function attachMockSftp(sftp) {
  let nextHandle = 1;
  const openFiles = new Map();
  const openDirs = new Map();
  const makeHandle = () => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(nextHandle++, 0);
    return buf;
  };
  const toAttrs = (st) => ({
    mode: st.mode,
    uid: st.uid || 0,
    gid: st.gid || 0,
    size: st.size,
    atime: Math.floor(st.atimeMs / 1000),
    mtime: Math.floor(st.mtimeMs / 1000),
  });

  sftp.on('REALPATH', (reqid, reqPath) => {
    try {
      const resolved = fs.realpathSync(reqPath);
      const st = fs.statSync(resolved);
      sftp.name(reqid, [{ filename: resolved, longname: resolved, attrs: toAttrs(st) }]);
    } catch {
      sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
    }
  });
  sftp.on('STAT', (reqid, reqPath) => {
    try { sftp.attrs(reqid, toAttrs(fs.statSync(reqPath))); }
    catch { sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE); }
  });
  sftp.on('LSTAT', (reqid, reqPath) => {
    try { sftp.attrs(reqid, toAttrs(fs.lstatSync(reqPath))); }
    catch { sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE); }
  });
  sftp.on('OPENDIR', (reqid, dirPath) => {
    try {
      const names = fs.readdirSync(dirPath);
      const handle = makeHandle();
      openDirs.set(handle.toString('hex'), { dirPath, names, done: false });
      sftp.handle(reqid, handle);
    } catch {
      sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
    }
  });
  sftp.on('READDIR', (reqid, handle) => {
    const entry = openDirs.get(handle.toString('hex'));
    if (!entry || entry.done) {
      sftp.status(reqid, SFTP_STATUS.EOF);
      return;
    }
    entry.done = true;
    const list = entry.names.map((name) => {
      const st = fs.lstatSync(path.join(entry.dirPath, name));
      return { filename: name, longname: name, attrs: toAttrs(st) };
    });
    sftp.name(reqid, list);
  });
  sftp.on('OPEN', (reqid, filename, flags, attrs) => {
    try {
      let nodeFlags = 0;
      const read = Boolean(flags & SFTP_OPEN_MODE.READ);
      const write = Boolean(flags & SFTP_OPEN_MODE.WRITE);
      if (read && write) nodeFlags |= fs.constants.O_RDWR;
      else if (write) nodeFlags |= fs.constants.O_WRONLY;
      else nodeFlags |= fs.constants.O_RDONLY;
      if (flags & SFTP_OPEN_MODE.CREAT) nodeFlags |= fs.constants.O_CREAT;
      if (flags & SFTP_OPEN_MODE.TRUNC) nodeFlags |= fs.constants.O_TRUNC;
      const fd = fs.openSync(filename, nodeFlags, attrs?.mode || 0o600);
      const handle = makeHandle();
      openFiles.set(handle.toString('hex'), fd);
      sftp.handle(reqid, handle);
    } catch {
      sftp.status(reqid, SFTP_STATUS.FAILURE);
    }
  });
  sftp.on('READ', (reqid, handle, offset, length) => {
    const fd = openFiles.get(handle.toString('hex'));
    if (fd === undefined) { sftp.status(reqid, SFTP_STATUS.FAILURE); return; }
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, offset);
    if (bytesRead === 0) sftp.status(reqid, SFTP_STATUS.EOF);
    else sftp.data(reqid, buf.subarray(0, bytesRead));
  });
  sftp.on('WRITE', (reqid, handle, offset, data) => {
    const fd = openFiles.get(handle.toString('hex'));
    if (fd === undefined) { sftp.status(reqid, SFTP_STATUS.FAILURE); return; }
    try {
      fs.writeSync(fd, data, 0, data.length, offset);
      sftp.status(reqid, SFTP_STATUS.OK);
    } catch {
      sftp.status(reqid, SFTP_STATUS.FAILURE);
    }
  });
  sftp.on('CLOSE', (reqid, handle) => {
    const key = handle.toString('hex');
    if (openFiles.has(key)) {
      try { fs.closeSync(openFiles.get(key)); } catch { /* noop */ }
      openFiles.delete(key);
    }
    openDirs.delete(key);
    sftp.status(reqid, SFTP_STATUS.OK);
  });
  sftp.on('REMOVE', (reqid, target) => {
    try { fs.unlinkSync(target); sftp.status(reqid, SFTP_STATUS.OK); }
    catch { sftp.status(reqid, SFTP_STATUS.FAILURE); }
  });
  sftp.on('RENAME', (reqid, oldPath, newPath) => {
    try { fs.renameSync(oldPath, newPath); sftp.status(reqid, SFTP_STATUS.OK); }
    catch { sftp.status(reqid, SFTP_STATUS.FAILURE); }
  });
  sftp.on('EXTENDED', (reqid, extName, extData) => {
    if (extName === 'posix-rename@openssh.com') {
      try {
        const len1 = extData.readUInt32BE(0);
        const oldPath = extData.subarray(4, 4 + len1).toString('utf8');
        const len2 = extData.readUInt32BE(4 + len1);
        const newPath = extData.subarray(8 + len1, 8 + len1 + len2).toString('utf8');
        fs.renameSync(oldPath, newPath);
        sftp.status(reqid, SFTP_STATUS.OK);
      } catch {
        sftp.status(reqid, SFTP_STATUS.FAILURE);
      }
      return;
    }
    sftp.status(reqid, SFTP_STATUS.OP_UNSUPPORTED);
  });
}

async function startMockSshServer({
  hostKeys,
  onAuth,
  onExec,
  onShell,
  allowTcpip = false,
  allowSftp = false,
} = {}) {
  const clients = new Set();
  const upstreams = new Set();
  const server = new SshServer({ hostKeys }, (client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('authentication', (ctx) => {
      if (onAuth) {
        onAuth(ctx);
        return;
      }
      ctx.accept();
    });
    client.on('ready', () => {
      if (allowTcpip) {
        client.on('tcpip', (accept, reject, info) => {
          const dstPort = info.destPort ?? info.dstPort;
          const dstIP = info.destIP ?? info.dstIP;
          const upstream = net.connect(dstPort, dstIP);
          upstreams.add(upstream);
          upstream.on('close', () => upstreams.delete(upstream));
          upstream.once('connect', () => {
            const channel = accept();
            channel.pipe(upstream);
            upstream.pipe(channel);
            const cleanup = () => {
              try { upstream.destroy(); } catch { /* noop */ }
              try { channel.destroy(); } catch { /* noop */ }
            };
            upstream.on('error', cleanup);
            upstream.on('close', cleanup);
            channel.on('error', cleanup);
            channel.on('close', cleanup);
          });
          upstream.once('error', () => {
            upstreams.delete(upstream);
            try { reject(); } catch { /* noop */ }
          });
        });
      }
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => {
          acceptPty?.();
        });
        if (allowSftp) {
          session.on('sftp', (acceptSftp) => {
            attachMockSftp(acceptSftp());
          });
        }
        session.on('exec', (acceptExec, _reject, info) => {
          const stream = acceptExec();
          if (onExec) {
            onExec(info.command, stream);
          } else {
            stream.write('');
            stream.exit(0);
            stream.end();
          }
        });
        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          if (onShell) {
            onShell(stream);
          } else {
            stream.write('welcome-remote\r\n');
            stream.on('data', (chunk) => {
              const txt = chunk.toString('utf8');
              if (txt.includes('exit')) {
                stream.exit(0);
                stream.end();
              } else {
                stream.write(`echo:${txt}`);
              }
            });
          }
        });
      });
    });
    client.on('error', () => { /* ignore disconnect resets during negative tests */ });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    close: () => {
      for (const up of upstreams) {
        try { up.destroy(); } catch { /* noop */ }
      }
      upstreams.clear();
      for (const client of clients) {
        try { client.end(); } catch { /* noop */ }
        try { client._sock?.destroy?.(); } catch { /* noop */ }
      }
      clients.clear();
      try { server._srv?.closeAllConnections?.(); } catch { /* noop */ }
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

test('Host CRUD, monotonic host_revision, secret isolation & cascade delete', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());

  const saved = await store.saveHost({
    name: 'gpu-01',
    groupName: '研发集群',
    tags: ['gpu', 'a100'],
    riskTier: 'dev',
    host: '10.0.0.10',
    port: 22,
    username: 'ubuntu',
    authMethod: 'password',
    password: 'super-secret-password-999',
    customProbeCommands: ['aider', 'uv'],
  });

  assert.equal(saved.hostRevision, 1);
  assert.equal(saved.hasPasswordSecret, true);
  assert.equal(JSON.stringify(saved).includes('super-secret-password-999'), false);
  assert.equal(JSON.stringify(store.listHosts()).includes('super-secret-password-999'), false);

  // Verify SQLite table stores encrypted envelope, never plaintext
  const rawSecretRow = studioDb.db.prepare('SELECT value FROM weave_remote_host_secrets WHERE host_id = ?').get(saved.id);
  assert.ok(rawSecretRow);
  assert.equal(rawSecretRow.value.includes('super-secret-password-999'), false);
  assert.equal((await store.readHostSecrets(saved.id)).password, 'super-secret-password-999');

  // Non-security edit preserves host_revision
  const renamed = await store.saveHost({
    id: saved.id,
    name: 'gpu-01-renamed',
    groupName: '研发集群',
    tags: ['gpu'],
    riskTier: 'dev',
    host: '10.0.0.10',
    port: 22,
    username: 'ubuntu',
    authMethod: 'password',
  });
  assert.equal(renamed.hostRevision, 1);

  // Trust fingerprint bumps revision
  const trusted = store.trustFingerprint(saved.id, {
    algorithm: 'ssh-ed25519',
    fingerprint: 'SHA256:abc123',
  });
  assert.equal(trusted.hostRevision, 2);
  assert.equal(trusted.hostKeyAlgorithm, 'ssh-ed25519');
  assert.equal(trusted.hostKeyFingerprint, 'SHA256:abc123');

  // Endpoint change clears pinned fingerprint & bumps revision
  const moved = await store.saveHost({
    id: saved.id,
    name: 'gpu-01-renamed',
    riskTier: 'dev',
    host: '10.0.0.11',
    port: 2222,
    username: 'ubuntu',
    authMethod: 'password',
  });
  assert.equal(moved.hostRevision, 3);
  assert.equal(moved.hostKeyAlgorithm, '');
  assert.equal(moved.hostKeyFingerprint, '');

  // Delete host cascades secrets
  store.deleteHost(saved.id);
  const remainingSecrets = studioDb.db.prepare('SELECT COUNT(*) AS c FROM weave_remote_host_secrets WHERE host_id = ?').get(saved.id);
  assert.equal(remainingSecrets.c, 0);
});

test('Custom probe command allowlist rejects injection payloads', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());

  for (const bad of ['-v', '--help', 'a; rm -rf ~', '$(id)', 'foo bar', '../sh']) {
    await assert.rejects(
      () => store.saveHost({
        name: 'bad-cmd-host',
        host: '127.0.0.1',
        username: 'tester',
        authMethod: 'agent',
        customProbeCommands: [bad],
      }),
      /非法探测命令名/,
    );
  }
});

test('Real SSH handshake: first-connect untrusted -> trust -> same-algo drift -> cross-algo strict pinning', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());
  const service = createRemoteHostsService({ store, batchOutput: false });

  const edKey1 = generateHostKey('ed25519');
  const edKey2 = generateHostKey('ed25519');
  const rsaKey = generateHostKey('rsa');

  const execProbeStub = (command, stream) => {
    if (command.includes('SYS_OS=')) {
      stream.write([
        'SYS_OS=Linux',
        'SYS_ARCH=x86_64',
        'SYS_KERNEL=6.8.0',
        'SYS_PRETTY=Ubuntu 24.04 LTS',
        'SYS_BOOT=11111111-2222-3333-4444-555555555555',
        'SYS_CPU=8',
        'SYS_MEM_KB=16777216',
        'SYS_SHELL=/bin/bash',
      ].join('\n') + '\n');
      stream.exit(0);
      stream.end();
      return;
    }
    if (command.includes('command -v git')) {
      stream.write('__PI_PATH__=/usr/bin/git\n__PI_RC__=0\n__PI_VER__=git version 2.43.0\n');
    } else if (command.includes('command -v claude')) {
      stream.write('__PI_PATH__=/usr/local/bin/claude\n__PI_RC__=1\n__PI_VER__=broken\n');
    } else {
      stream.write('__PI_MISS__\n');
    }
    stream.exit(0);
    stream.end();
  };

  // 1) First connect with edKey1 -> FINGERPRINT_UNTRUSTED
  let server = await startMockSshServer({
    hostKeys: [edKey1.privatePem],
    onAuth: (ctx) => {
      if (ctx.method === 'password' && ctx.password === 'pw-123') ctx.accept();
      else ctx.reject(['password']);
    },
    onExec: execProbeStub,
  });

  try {
    const host = await service.saveHost({
      name: 'real-ssh-test',
      riskTier: 'prod',
      host: '127.0.0.1',
      port: server.port,
      username: 'tester',
      authMethod: 'password',
      password: 'pw-123',
    });

    const first = await service.probeHost(host.id);
    assert.equal(first.ok, false);
    assert.equal(first.code, 'FINGERPRINT_UNTRUSTED');
    assert.equal(first.challenge.reason, 'first_connect');
    assert.equal(first.challenge.algorithm, edKey1.algorithm);
    assert.equal(first.challenge.fingerprint, edKey1.fingerprint);

    // 2) User explicitly trusts -> reconnect & probe succeeds with 3-state CLIs
    service.trustFingerprint(host.id, {
      algorithm: first.challenge.algorithm,
      fingerprint: first.challenge.fingerprint,
    });
    const second = await service.probeHost(host.id);
    assert.equal(second.ok, true);
    assert.equal(second.host.lastStatus, 'reachable');
    assert.equal(second.capabilities.hostBootId, '11111111-2222-3333-4444-555555555555');
    const gitCli = second.capabilities.detectedClis.find((c) => c.name === 'git');
    const claudeCli = second.capabilities.detectedClis.find((c) => c.name === 'claude');
    const codexCli = second.capabilities.detectedClis.find((c) => c.name === 'codex');
    assert.equal(gitCli.status, 'installed');
    assert.equal(claudeCli.status, 'unknown'); // non-zero --version must be unknown, NOT installed!
    assert.equal(codexCli.status, 'missing');

    // 3) Same-algorithm fingerprint drift (server rotates edKey1 -> edKey2)
    await server.close();
    server = await startMockSshServer({
      hostKeys: [edKey2.privatePem],
      onAuth: (ctx) => ctx.accept(),
      onExec: execProbeStub,
    });
    // Point host to the new ephemeral port WITHOUT clearing fingerprint (simulate MITM on same host:port)
    studioDb.db.prepare('UPDATE weave_remote_hosts SET port = ? WHERE id = ?').run(server.port, host.id);

    const drift = await service.probeHost(host.id);
    assert.equal(drift.ok, false);
    assert.equal(drift.code, 'FINGERPRINT_MISMATCH');
    assert.equal(drift.challenge.reason, 'fingerprint_changed');
    assert.equal(drift.challenge.expectedFingerprint, edKey1.fingerprint);
    assert.equal(drift.challenge.fingerprint, edKey2.fingerprint);
    assert.equal(drift.host.lastStatus, 'fingerprint_mismatch');

    // 4) Cross-algorithm change (server switches ed25519 -> RSA only) -> strict pinning blocks!
    await server.close();
    server = await startMockSshServer({
      hostKeys: [rsaKey.privatePem],
      onAuth: (ctx) => ctx.accept(),
      onExec: execProbeStub,
    });
    studioDb.db.prepare('UPDATE weave_remote_hosts SET port = ? WHERE id = ?').run(server.port, host.id);

    const algoDrift = await service.probeHost(host.id);
    assert.equal(algoDrift.ok, false);
    assert.equal(algoDrift.code, 'FINGERPRINT_MISMATCH');
    assert.equal(algoDrift.challenge.reason, 'algorithm_changed');
    assert.equal(algoDrift.challenge.expectedAlgorithm, 'ssh-ed25519');

    // 5) Reset old binding -> gets FINGERPRINT_UNTRUSTED for RSA -> trust -> succeeds
    service.trustFingerprint(host.id, { reset: true });
    const freshChallenge = await service.probeHost(host.id);
    assert.equal(freshChallenge.ok, false);
    assert.equal(freshChallenge.code, 'FINGERPRINT_UNTRUSTED');
    assert.ok(freshChallenge.challenge.algorithm.includes('rsa'));
    service.trustFingerprint(host.id, {
      algorithm: freshChallenge.challenge.algorithm,
      fingerprint: freshChallenge.challenge.fingerprint,
    });
    const rebound = await service.probeHost(host.id);
    assert.equal(rebound.ok, true);
  } finally {
    await server.close();
  }
});

test('PAM keyboard-interactive strict responder: single password OK, OTP & multistep rejected with 0 answers', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());
  const service = createRemoteHostsService({ store, batchOutput: false });

  // Unit tests for pure evaluator
  assert.equal(
    evaluateKeyboardInteractiveRound({ round: 1, answered: false, prompts: [{ prompt: 'Password: ', echo: false }] }).action,
    'answer',
  );
  assert.equal(
    evaluateKeyboardInteractiveRound({ round: 1, answered: false, prompts: [{ prompt: 'Verification code: ', echo: false }] }).code,
    'AUTH_KEYBOARD_INTERACTIVE_UNRECOGNIZED_PROMPT',
  );
  assert.equal(
    evaluateKeyboardInteractiveRound({ round: 1, answered: false, prompts: [{ prompt: 'Password: ', echo: true }] }).code,
    'AUTH_KEYBOARD_INTERACTIVE_UNRECOGNIZED_PROMPT',
  );
  assert.equal(
    evaluateKeyboardInteractiveRound({
      round: 1,
      answered: false,
      prompts: [{ prompt: 'Password: ', echo: false }, { prompt: 'OTP: ', echo: false }],
    }).code,
    'AUTH_KEYBOARD_INTERACTIVE_MULTISTEP_UNSUPPORTED',
  );
  assert.equal(
    evaluateKeyboardInteractiveRound({ round: 2, answered: true, prompts: [{ prompt: 'Password: ', echo: false }] }).code,
    'AUTH_KEYBOARD_INTERACTIVE_MULTISTEP_UNSUPPORTED',
  );

  // Real SSH server test: PAM single-step password succeeds
  const hostKey = generateHostKey('ed25519');
  let otpResponsesReceived = null;
  let mode = 'pam-password';

  const server = await startMockSshServer({
    hostKeys: [hostKey.privatePem],
    onAuth: (ctx) => {
      if (ctx.method === 'password') {
        ctx.reject(['keyboard-interactive']);
        return;
      }
      if (ctx.method === 'keyboard-interactive') {
        if (mode === 'pam-password') {
          ctx.prompt([{ prompt: 'Password: ', echo: false }], (responses) => {
            if (responses?.[0] === 'pam-secret-42') ctx.accept();
            else ctx.reject();
          });
          return;
        }
        if (mode === 'otp-single') {
          ctx.prompt([{ prompt: 'Verification code: ', echo: false }], (responses) => {
            otpResponsesReceived = responses;
            ctx.reject();
          });
          return;
        }
        if (mode === 'multistep') {
          ctx.prompt([{ prompt: 'Password: ', echo: false }], () => {
            ctx.prompt([{ prompt: 'One-time code: ', echo: false }], () => {
              ctx.reject();
            });
          });
          return;
        }
      }
      ctx.reject(['keyboard-interactive']);
    },
    onExec: (_cmd, stream) => {
      stream.write('SYS_OS=Linux\n');
      stream.exit(0);
      stream.end();
    },
  });

  try {
    const host = await service.saveHost({
      name: 'pam-host',
      host: '127.0.0.1',
      port: server.port,
      username: 'pamuser',
      authMethod: 'password',
      password: 'pam-secret-42',
    });
    service.trustFingerprint(host.id, {
      algorithm: hostKey.algorithm,
      fingerprint: hostKey.fingerprint,
    });

    // 1) PAM single password succeeds
    const okRes = await service.probeHost(host.id);
    assert.equal(okRes.ok, true);

    // 2) Single-prompt non-echo OTP rejected WITHOUT sending password
    mode = 'otp-single';
    otpResponsesReceived = null;
    const otpRes = await service.probeHost(host.id);
    assert.equal(otpRes.ok, false);
    assert.equal(otpRes.code, 'AUTH_KEYBOARD_INTERACTIVE_UNRECOGNIZED_PROMPT');
    assert.equal(JSON.stringify(otpResponsesReceived || []).includes('pam-secret-42'), false);
    assert.equal(otpRes.message.includes('pam-secret-42'), false);

    // 3) Multi-step 2FA rejected on round 2
    mode = 'multistep';
    const multiRes = await service.probeHost(host.id);
    assert.equal(multiRes.ok, false);
    assert.equal(multiRes.code, 'AUTH_KEYBOARD_INTERACTIVE_MULTISTEP_UNSUPPORTED');
  } finally {
    await server.close();
  }
});

test('agentForward is always false, macOS SSH_AUTH_SOCK fallback works, Windows disables agent, secrets redacted', () => {
  const sock = resolveAgentSocketPath(
    { agentSocketPath: '' },
    {
      platform: 'darwin',
      env: {},
      runExecFileSync: () => '/private/tmp/com.apple.launchd.abc/Listeners\n',
    },
  );
  assert.equal(sock, '/private/tmp/com.apple.launchd.abc/Listeners');

  const customSock = resolveAgentSocketPath(
    { agentSocketPath: '/custom/1password/agent.sock' },
    { platform: 'darwin', env: { SSH_AUTH_SOCK: '/ignored' } },
  );
  assert.equal(customSock, '/custom/1password/agent.sock');

  const cfg = buildConnectConfig(
    { host: 'example.com', port: 22, username: 'dev', authMethod: 'agent', agentSocketPath: '/tmp/agent.sock' },
    {},
    { platform: 'darwin' },
  );
  assert.equal(cfg.agent, '/tmp/agent.sock');
  assert.equal(cfg.agentForward, false);

  assert.throws(
    () => buildConnectConfig(
      { host: 'example.com', port: 22, username: 'dev', authMethod: 'agent' },
      {},
      { platform: 'win32', env: { SSH_AUTH_SOCK: '/should/ignore' } },
    ),
    (err) => err.code === 'AGENT_UNAVAILABLE',
  );

  assert.equal(
    redactErrorText('auth failed with my-secret-pw and key-body', { password: 'my-secret-pw', privateKey: 'key-body' }),
    'auth failed with [REDACTED] and [REDACTED]',
  );
});

test('Read-only probe guarantees: zero remote writes, macOS missing boot_id -> null, 3-state & portability across sh/bash/zsh', async () => {
  const sysCmd = buildSystemProbeCommand('/data/work');
  const cliCmd = buildCliProbeInnerScript('claude');
  const tmuxCmd = buildCliProbeInnerScript('tmux');
  const batchCmd = buildBatchCliProbeInnerScript([
    { name: 'git', category: 'runtime' },
    { name: 'tmux', category: 'runtime' },
    { name: 'definitely_nonexistent_tool_xyz', category: 'custom' },
  ]);

  assert.ok(tmuxCmd.includes('tmux -V'), 'tmux must probe version with -V instead of --version');
  assert.ok(batchCmd.includes("'tmux:-V'"), 'batch probe must pass -V for tmux');

  // Assert zero file-writing ops or ~/.weave / ~/.pi-studio references in Weave's own probe commands
  for (const script of [sysCmd, cliCmd, tmuxCmd, batchCmd]) {
    assert.equal(script.includes('.pi-studio'), false);
    assert.equal(script.includes('.weave'), false);
    assert.equal(/\b(mkdir|touch|tee|rm|mv|cp)\b/.test(script), false);
    assert.equal(script.includes('kern.boottime'), false);
  }

  // macOS without kern.bootsessionuuid => hostBootId MUST be null (never fallback to boottime)
  const macParsed = parseSystemProbeOutput('SYS_OS=Darwin\nSYS_PRETTY=macOS 15.0\nSYS_BOOT=\nSYS_CPU=12\nSYS_MEM_BYTES=34359738368\n');
  assert.equal(macParsed.platform, 'darwin');
  assert.equal(macParsed.hostBootId, null);
  assert.equal(macParsed.memoryGb, 32);

  // Timeout -> unknown
  const timedOut = classifyCliProbeResult('claude', 'agent', { timedOut: true, stdout: '', stderr: '' });
  assert.equal(timedOut.status, 'unknown');

  // Overall budget exhaustion marks remaining CLIs unknown
  const caps = await probeRemoteHost({}, { customProbeCommands: ['aider'] }, {
    totalBudgetMs: 150,
    perCmdTimeoutMs: 100,
    execFn: async (_client, command) => {
      if (command.includes('SYS_OS=')) {
        return { code: 0, timedOut: false, truncated: false, stdout: 'SYS_OS=Linux\nSYS_SHELL=/bin/sh\n', stderr: '' };
      }
      await new Promise((r) => setTimeout(r, 80));
      return { code: 0, timedOut: false, truncated: false, stdout: '__PI_MISS__\n', stderr: '' };
    },
  });
  assert.ok(caps.detectedClis.some((item) => item.status === 'unknown'));

  // Real local shell portability check (POSIX sh, bash, zsh) for single & batch scripts
  const inner = buildCliProbeInnerScript('sh');
  const batchList = [
    { name: 'git', category: 'runtime' },
    { name: 'definitely_nonexistent_tool_xyz', category: 'custom' },
  ];
  const batchScript = buildBatchCliProbeInnerScript(batchList);
  for (const shellBin of ['/bin/sh', '/bin/bash', '/bin/zsh']) {
    if (!fs.existsSync(shellBin)) continue;
    const out = execFileSync(shellBin, ['-c', inner], { encoding: 'utf8', timeout: 3000 });
    assert.ok(out.includes('__PI_PATH__='), `${shellBin} failed to resolve sh path`);

    const batchOut = execFileSync(shellBin, ['-c', batchScript], { encoding: 'utf8', timeout: 5000 });
    const parsed = parseBatchCliProbeOutput(batchOut, batchList);
    assert.ok(Array.isArray(parsed), `${shellBin} batch probe failed to parse`);
    assert.equal(parsed.find((item) => item.name === 'git')?.status, 'installed');
    assert.equal(parsed.find((item) => item.name === 'definitely_nonexistent_tool_xyz')?.status, 'missing');
  }
});

test('Interactive SSH terminal session streams output and deterministically cleans up ssh2.Client on close', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());
  const service = createRemoteHostsService({ store, batchOutput: false });

  const hostKey = generateHostKey('ed25519');
  const server = await startMockSshServer({
    hostKeys: [hostKey.privatePem],
    onAuth: (ctx) => ctx.accept(),
  });

  try {
    const host = await service.saveHost({
      name: 'tty-host',
      host: '127.0.0.1',
      port: server.port,
      username: 'dev',
      authMethod: 'password',
      password: 'x',
    });
    service.trustFingerprint(host.id, {
      algorithm: hostKey.algorithm,
      fingerprint: hostKey.fingerprint,
    });

    const events = [];
    const snap = await service.createRemoteTerminalSession({
      ownerId: 101,
      id: 'tab-ssh-1',
      remoteHostId: host.id,
      cols: 80,
      rows: 24,
      send: (_owner, _ch, payload) => events.push(payload),
    });

    assert.equal(snap.status, 'running');
    assert.equal(service.isRemoteTerminalSession('tab-ssh-1'), true);
    assert.equal(service.activeRemoteTerminalCount(), 1);

    service.writeRemoteTerminal({ ownerId: 101, id: 'tab-ssh-1', data: 'ping\n' });
    service.resizeRemoteTerminal({ ownerId: 101, id: 'tab-ssh-1', cols: 100, rows: 30 });

    await new Promise((r) => setTimeout(r, 120));
    assert.ok(events.some((ev) => ev.type === 'data' && ev.data.includes('echo:ping')));

    // Close cleans up active session and underlying transport
    service.closeRemoteTerminal({ ownerId: 101, id: 'tab-ssh-1' });
    assert.equal(service.isRemoteTerminalSession('tab-ssh-1'), false);
    assert.equal(service.activeRemoteTerminalCount(), 0);
  } finally {
    await server.close();
  }
});

test('Read-only ~/.ssh/config import parses warnings, duplicates, and never modifies original file', (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cfgPath = path.join(dir, 'config');
  const content = [
    'Include config.d/*',
    'Match host *.internal',
    '  User ignored',
    '',
    'Host gpu-box',
    '  HostName 10.1.2.3',
    '  User mlops',
    '  Port 2222',
    '  IdentityFile ~/.ssh/id_gpu',
    '',
    'Host bastion-target',
    '  HostName 10.9.9.9',
    '  User ops',
    '  ProxyJump jump.internal',
    '',
    'Host *',
    '  ServerAliveInterval 60',
  ].join('\n');
  fs.writeFileSync(cfgPath, content, 'utf8');
  const beforeStat = fs.statSync(cfgPath);

  const preview = previewSshConfigImport({
    configPath: cfgPath,
    homeDir: dir,
    existingHosts: [{ id: 'h-1', name: 'Existing GPU', username: 'mlops', host: '10.1.2.3', port: 2222 }],
  });

  assert.equal(preview.exists, true);
  assert.equal(preview.candidates.length, 2);
  assert.ok(preview.warnings.some((w) => w.includes('Include')));
  assert.ok(preview.warnings.some((w) => w.includes('Match')));

  const gpu = preview.candidates.find((c) => c.alias === 'gpu-box');
  assert.equal(gpu.duplicateOfId, 'h-1');
  assert.equal(gpu.privateKeyPath, path.join(dir, '.ssh', 'id_gpu'));

  const bastion = preview.candidates.find((c) => c.alias === 'bastion-target');
  assert.ok(bastion.warnings.some((w) => w.includes('ProxyJump')));

  // Verify original file completely untouched
  const afterStat = fs.statSync(cfgPath);
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);
  assert.equal(fs.readFileSync(cfgPath, 'utf8'), content);
});

test('Jump host (bastion) enforces independent dual-hop TOFU, topology guardrails, and cleans up both clients', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());
  const service = createRemoteHostsService({ store, database: studioDb, batchOutput: false });

  const jumpKey = generateHostKey('ed25519');
  const targetKey = generateHostKey('ed25519');

  const bastion = await startMockSshServer({
    hostKeys: [jumpKey.privatePem],
    allowTcpip: true,
    onAuth: (ctx) => {
      if (ctx.method === 'password' && ctx.password === 'bastion-pw') ctx.accept();
      else ctx.reject(['password']);
    },
  });
  const target = await startMockSshServer({
    hostKeys: [targetKey.privatePem],
    allowTcpip: true,
    onAuth: (ctx) => {
      if (ctx.method === 'password' && ctx.password === 'target-pw') ctx.accept();
      else ctx.reject(['password']);
    },
    onExec: (_cmd, stream) => {
      stream.write('SYS_OS=Linux\nSYS_PRETTY=Alpine 3.20\nSYS_BOOT=aaaa-bbbb\nSYS_SHELL=/bin/sh\n');
      stream.exit(0);
      stream.end();
    },
  });

  try {
    const jumpHost = await service.saveHost({
      name: 'bastion-01',
      riskTier: 'staging',
      host: '127.0.0.1',
      port: bastion.port,
      username: 'jumpuser',
      authMethod: 'password',
      password: 'bastion-pw',
    });

    const targetHost = await service.saveHost({
      name: 'internal-gpu',
      riskTier: 'prod',
      host: '127.0.0.1',
      port: target.port,
      username: 'gpuuser',
      authMethod: 'password',
      password: 'target-pw',
      jumpHostId: jumpHost.id,
    });
    assert.equal(targetHost.jumpHostId, jumpHost.id);

    // Guardrails: reject self-jump, multi-hop chain, and deleting referenced jump host
    await assert.rejects(
      () => service.saveHost({
        id: jumpHost.id,
        name: jumpHost.name,
        host: jumpHost.host,
        port: jumpHost.port,
        username: jumpHost.username,
        authMethod: 'password',
        jumpHostId: jumpHost.id,
      }),
      /不能将自身设为跳板机/,
    );
    await assert.rejects(
      () => service.saveHost({
        name: 'third-hop',
        host: '10.0.0.99',
        username: 'ops',
        authMethod: 'agent',
        jumpHostId: targetHost.id,
      }),
      /仅支持单层跳板机/,
    );
    assert.throws(() => service.deleteHost(jumpHost.id), /用作跳板机/);

    // Hop 1 TOFU: jump host untrusted first
    const hop1 = await service.probeHost(targetHost.id);
    assert.equal(hop1.ok, false);
    assert.equal(hop1.code, 'FINGERPRINT_UNTRUSTED');
    assert.equal(hop1.challenge.hostId, jumpHost.id);
    assert.equal(hop1.challenge.isJumpHost, true);
    assert.equal(hop1.challenge.fingerprint, jumpKey.fingerprint);

    service.trustFingerprint(jumpHost.id, {
      algorithm: hop1.challenge.algorithm,
      fingerprint: hop1.challenge.fingerprint,
    });

    // Hop 2 TOFU: target host untrusted second (independent fingerprint)
    const hop2 = await service.probeHost(targetHost.id);
    assert.equal(hop2.ok, false);
    assert.equal(hop2.code, 'FINGERPRINT_UNTRUSTED');
    assert.equal(hop2.challenge.hostId, targetHost.id);
    assert.equal(hop2.challenge.isJumpHost, false);
    assert.equal(hop2.challenge.fingerprint, targetKey.fingerprint);

    service.trustFingerprint(targetHost.id, {
      algorithm: hop2.challenge.algorithm,
      fingerprint: hop2.challenge.fingerprint,
    });

    // Both hops trusted -> probe succeeds over bastion forwardOut
    const okProbe = await service.probeHost(targetHost.id);
    assert.equal(okProbe.ok, true);
    assert.equal(okProbe.capabilities.osPretty, 'Alpine 3.20');

    // Interactive terminal through jump host streams data & cleans up cleanly
    const events = [];
    const snap = await service.createRemoteTerminalSession({
      ownerId: 202,
      id: 'jumped-tty-1',
      remoteHostId: targetHost.id,
      cols: 80,
      rows: 24,
      send: (_owner, _ch, payload) => events.push(payload),
    });
    assert.equal(snap.status, 'running');
    service.writeRemoteTerminal({ ownerId: 202, id: 'jumped-tty-1', data: 'jump-hi\n' });
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(events.some((ev) => ev.type === 'data' && ev.data.includes('echo:jump-hi')));
    service.closeRemoteTerminal({ ownerId: 202, id: 'jumped-tty-1' });
    assert.equal(service.activeRemoteTerminalCount(), 0);
  } finally {
    service.shutdownRemoteHosts();
    await Promise.all([bastion.close(), target.close()]);
  }
});

test('Local port forwarding (-L) restricts loopback bind, forwards TCP over jumped SSH, and releases port on stop', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());
  const service = createRemoteHostsService({ store, database: studioDb, batchOutput: false });

  // Local TCP echo service pretending to run inside the remote VPC
  const echoServer = net.createServer((socket) => {
    socket.on('data', (chunk) => socket.write(`echo:${chunk.toString('utf8')}`));
  });
  await new Promise((resolve) => echoServer.listen(0, '127.0.0.1', resolve));
  const echoPort = echoServer.address().port;

  const sshKey = generateHostKey('ed25519');
  const sshServer = await startMockSshServer({
    hostKeys: [sshKey.privatePem],
    allowTcpip: true,
    onAuth: (ctx) => ctx.accept(),
  });

  try {
    const host = await service.saveHost({
      name: 'tunnel-host',
      host: '127.0.0.1',
      port: sshServer.port,
      username: 'dev',
      authMethod: 'password',
      password: 'x',
    });

    // Reject non-loopback bind address
    assert.throws(
      () => service.saveTunnel({
        hostId: host.id,
        name: 'unsafe-lan',
        localHost: '0.0.0.0',
        localPort: 0,
        remoteHost: '127.0.0.1',
        remotePort: echoPort,
      }),
      /环回地址/,
    );

    const tunnel = service.saveTunnel({
      hostId: host.id,
      name: 'echo-svc',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: '127.0.0.1',
      remotePort: echoPort,
    });
    assert.equal(tunnel.status, 'stopped');

    // Starting tunnel on untrusted host returns FINGERPRINT_UNTRUSTED
    const untrustedStart = await service.startTunnel(tunnel.id);
    assert.equal(untrustedStart.ok, false);
    assert.equal(untrustedStart.code, 'FINGERPRINT_UNTRUSTED');

    service.trustFingerprint(host.id, {
      algorithm: untrustedStart.challenge.algorithm,
      fingerprint: untrustedStart.challenge.fingerprint,
    });

    // Start tunnel and verify end-to-end TCP forwarding
    const started = await service.startTunnel(tunnel.id);
    assert.equal(started.ok, true);
    assert.equal(started.tunnel.status, 'running');
    assert.ok(started.tunnel.boundPort > 0);
    assert.equal(service.activeTunnelCount(), 1);

    const reply = await new Promise((resolve, reject) => {
      const client = net.connect(started.tunnel.boundPort, '127.0.0.1', () => {
        client.write('hello-tunnel-phase2');
      });
      client.once('data', (buf) => {
        client.destroy();
        resolve(buf.toString('utf8'));
      });
      client.once('error', reject);
    });
    assert.equal(reply, 'echo:hello-tunnel-phase2');

    // Stop tunnel releases local listening socket deterministically
    const stopped = service.stopTunnel(tunnel.id);
    assert.equal(stopped.status, 'stopped');
    assert.equal(service.activeTunnelCount(), 0);

    await assert.rejects(
      () => new Promise((resolve, reject) => {
        const probe = net.connect(started.tunnel.boundPort, '127.0.0.1');
        probe.once('connect', () => { probe.destroy(); resolve(); });
        probe.once('error', reject);
      }),
    );

    // Deleting host cascades tunnel rows
    service.deleteHost(host.id);
    assert.equal(service.listTunnels().length, 0);
  } finally {
    service.shutdownRemoteHosts();
    await sshServer.close();
    await new Promise((resolve) => echoServer.close(() => resolve()));
  }
});

test('Remote workspaces SFTP CAS enforces path/symlink boundary, SHA256 conflict detection, atomic rename, and cascade cleanup', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, store } = makeTestStore(dir);
  t.after(() => studioDb.close());
  const service = createRemoteHostsService({ store, database: studioDb, batchOutput: false });

  const wsDir = path.join(dir, 'remote-project');
  const outsideDir = path.join(dir, 'outside-secret');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'README.md'), 'hello v1\n', 'utf8');
  fs.writeFileSync(path.join(wsDir, 'src', 'app.ts'), 'export const x = 1;\n', 'utf8');
  fs.writeFileSync(path.join(wsDir, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0xff]));
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');
  fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(wsDir, 'escape-link'));

  const sshKey = generateHostKey('ed25519');
  const sshServer = await startMockSshServer({
    hostKeys: [sshKey.privatePem],
    allowSftp: true,
    onAuth: (ctx) => ctx.accept(),
  });

  try {
    const host = await service.saveHost({
      name: 'sftp-host',
      host: '127.0.0.1',
      port: sshServer.port,
      username: 'dev',
      authMethod: 'password',
      password: 'x',
    });

    const ws = service.saveWorkspace({
      hostId: host.id,
      name: 'demo-repo',
      remotePath: wsDir,
      description: 'test workspace',
    });

    // Reject duplicate (host_id, remote_path)
    assert.throws(
      () => service.saveWorkspace({ hostId: host.id, name: 'dup', remotePath: wsDir }),
      /已存在相同目录/,
    );

    // Untrusted host returns FINGERPRINT_UNTRUSTED
    const untrusted = await service.listWorkspaceDir({ workspaceId: ws.id });
    assert.equal(untrusted.ok, false);
    assert.equal(untrusted.code, 'FINGERPRINT_UNTRUSTED');

    service.trustFingerprint(host.id, {
      algorithm: untrusted.challenge.algorithm,
      fingerprint: untrusted.challenge.fingerprint,
    });

    // 1) Directory listing (folders sorted first)
    const listed = await service.listWorkspaceDir({ workspaceId: ws.id });
    assert.equal(listed.ok, true);
    assert.equal(listed.entries[0].name, 'src');
    assert.equal(listed.entries[0].kind, 'directory');

    // 2) Path traversal & symlink escape rejected
    const trav = await service.readWorkspaceFile({ workspaceId: ws.id, path: '../outside-secret/secret.txt' });
    assert.equal(trav.ok, false);
    assert.equal(trav.code, 'PATH_OUT_OF_BOUNDS');

    const sym = await service.readWorkspaceFile({ workspaceId: ws.id, path: 'escape-link' });
    assert.equal(sym.ok, false);
    assert.equal(sym.code, 'PATH_OUT_OF_BOUNDS');

    // 3) Read text file & binary file detection
    const readRes = await service.readWorkspaceFile({ workspaceId: ws.id, path: 'README.md' });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.content, 'hello v1\n');
    assert.equal(readRes.isBinary, false);
    assert.ok(readRes.sha256.length === 64);

    const binRes = await service.readWorkspaceFile({ workspaceId: ws.id, path: 'bin.dat' });
    assert.equal(binRes.ok, true);
    assert.equal(binRes.isBinary, true);
    assert.equal(binRes.content, '');

    // 4) Matching CAS write succeeds cleanly with zero leftover tmp files
    const writeOk = await service.writeWorkspaceFile({
      workspaceId: ws.id,
      path: 'README.md',
      content: 'hello v2\n',
      expectedSha256: readRes.sha256,
    });
    assert.equal(writeOk.ok, true);
    assert.equal(fs.readFileSync(path.join(wsDir, 'README.md'), 'utf8'), 'hello v2\n');
    assert.equal(fs.readdirSync(wsDir).some((n) => n.startsWith('.weave-tmp-')), false);

    // 5) External edit causes CAS_CONFLICT and does NOT overwrite external edit
    fs.writeFileSync(path.join(wsDir, 'README.md'), 'external edit v3\n', 'utf8');
    const conflict = await service.writeWorkspaceFile({
      workspaceId: ws.id,
      path: 'README.md',
      content: 'stale overwrite attempt\n',
      expectedSha256: writeOk.sha256,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'CAS_CONFLICT');
    assert.equal(fs.readFileSync(path.join(wsDir, 'README.md'), 'utf8'), 'external edit v3\n');

    // 6) Creating a brand-new file requires createIfMissing: true
    const missingErr = await service.writeWorkspaceFile({
      workspaceId: ws.id,
      path: 'new-file.txt',
      content: 'created\n',
      createIfMissing: false,
    });
    assert.equal(missingErr.ok, false);
    assert.equal(missingErr.code, 'FILE_NOT_FOUND');

    const created = await service.writeWorkspaceFile({
      workspaceId: ws.id,
      path: 'new-file.txt',
      content: 'created\n',
      createIfMissing: true,
    });
    assert.equal(created.ok, true);
    assert.equal(fs.readFileSync(path.join(wsDir, 'new-file.txt'), 'utf8'), 'created\n');

    // 7) Deleting host cascades remote_workspaces rows
    service.deleteHost(host.id);
    assert.equal(service.listWorkspaces().length, 0);
  } finally {
    service.shutdownRemoteHosts();
    await sshServer.close();
  }
});
