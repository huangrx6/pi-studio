/**
 * Single built-in `ssh2` client engine for Remote Hosts (Phase 1).
 *
 * Security & correctness guarantees (v5.4):
 * 1. Explicit first-connect verification: never silently trusts an unknown host key;
 *    aborts handshake immediately and returns `FINGERPRINT_UNTRUSTED` so the user
 *    confirms and reconnects cleanly with the pinned algorithm + SHA256 fingerprint.
 * 2. Strict host key algorithm pinning: sets `algorithms.serverHostKey: [hostKeyAlgorithm]`
 *    (not merely a preference). Both same-algorithm fingerprint drift and removed-algorithm
 *    negotiation failures return `FINGERPRINT_MISMATCH` with explicit `reason`.
 * 3. Strict PAM `keyboard-interactive` password responder: responds at most ONCE on
 *    round 1 when `prompts.length === 1 && !echo && /password|密码/i`. Distinguishes
 *    `AUTH_KEYBOARD_INTERACTIVE_UNRECOGNIZED_PROMPT` vs
 *    `AUTH_KEYBOARD_INTERACTIVE_MULTISTEP_UNSUPPORTED` without burning `MaxAuthTries`.
 * 4. Strictly disables SSH agent forwarding (`agentForward: false`) on every connection
 *    and channel while keeping client-side `agent` authentication supported on macOS/Linux.
 * 5. Resolves macOS Dock/Finder GUI `SSH_AUTH_SOCK` via `agentSocketPath` →
 *    `process.env.SSH_AUTH_SOCK` → `launchctl getenv SSH_AUTH_SOCK` (1s timeout).
 * 6. Redacts all credential values from any error messages before rejecting.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { Client } = require('ssh2');
const { expandHome } = require('./ssh-config-import.cjs');

const PASSWORD_PROMPT_RE = /password|密码/i;
const DEFAULT_CONNECT_TIMEOUT_MS = 12_000;

function formatSha256Fingerprint(keyBuffer) {
  const buf = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer);
  const digest = crypto.createHash('sha256').update(buf).digest('base64').replace(/=+$/, '');
  return `SHA256:${digest}`;
}

function extractHostKeyAlgorithm(keyBuffer) {
  const buf = Buffer.isBuffer(keyBuffer) ? keyBuffer : Buffer.from(keyBuffer);
  if (buf.length < 4) return 'unknown';
  const len = buf.readUInt32BE(0);
  if (len <= 0 || 4 + len > buf.length) return 'unknown';
  return buf.subarray(4, 4 + len).toString('ascii');
}

function redactErrorText(text, secrets = {}) {
  let message = String(text || '');
  for (const value of [secrets.password, secrets.privateKey, secrets.passphrase]) {
    if (typeof value === 'string' && value.length > 0) {
      message = message.split(value).join('[REDACTED]');
    }
  }
  return message;
}

function makeSshError(code, message, extras = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extras);
  return error;
}

function resolveAgentSocketPath(hostRecord, {
  platform = process.platform,
  env = process.env,
  runExecFileSync = execFileSync,
} = {}) {
  if (hostRecord?.agentSocketPath && String(hostRecord.agentSocketPath).trim()) {
    return expandHome(String(hostRecord.agentSocketPath).trim());
  }
  if (platform === 'win32') {
    // Phase 1 keeps Windows SSH Agent disabled until verified on Windows CI.
    return null;
  }
  const fromEnv = typeof env?.SSH_AUTH_SOCK === 'string' ? env.SSH_AUTH_SOCK.trim() : '';
  if (fromEnv) return fromEnv;
  if (platform === 'darwin') {
    try {
      const out = runExecFileSync('launchctl', ['getenv', 'SSH_AUTH_SOCK'], {
        timeout: 1_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const trimmed = String(out || '').trim();
      if (trimmed) return trimmed;
    } catch {
      // Ignore launchctl absence or timeout.
    }
  }
  return null;
}

/**
 * Pure factory for the PAM keyboard-interactive decision logic (unit-testable).
 */
function evaluateKeyboardInteractiveRound({ round, answered, prompts }) {
  if (round > 1 || answered || !Array.isArray(prompts) || prompts.length !== 1) {
    return {
      action: 'reject',
      code: 'AUTH_KEYBOARD_INTERACTIVE_MULTISTEP_UNSUPPORTED',
      message: '服务器要求多步验证或动态验证码（2FA/OTP），当前暂不支持此类登录，请改用密钥登录或联系管理员。',
    };
  }
  const first = prompts[0];
  const promptText = typeof first?.prompt === 'string' ? first.prompt : '';
  if (first?.echo !== false || !PASSWORD_PROMPT_RE.test(promptText)) {
    return {
      action: 'reject',
      code: 'AUTH_KEYBOARD_INTERACTIVE_UNRECOGNIZED_PROMPT',
      message: '服务器返回了无法识别的登录验证提示（可能是特殊语言提示或动态验证码），为避免账号被锁定已自动中止连接。',
    };
  }
  return { action: 'answer' };
}

function formatFriendlyConnectionError(rawMsg, hostRecord) {
  const endpoint = hostRecord ? `${hostRecord.host}:${Number(hostRecord.port) || 22}` : '';
  if (/ECONNREFUSED/i.test(rawMsg)) {
    return `无法连接到 ${endpoint}：目标服务器拒绝了连接（请检查 IP、端口号是否正确，确认服务器 SSH 服务已启动，或检查是否需要通过 VPN / 中转服务器访问）。`;
  }
  if (/ETIMEDOUT|Timed out while waiting for handshake|timed out/i.test(rawMsg)) {
    return `连接 ${endpoint} 超时：服务器没有回应（请检查网络是否畅通、防火墙是否放行端口，或是否需要配置中转服务器）。`;
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(rawMsg)) {
    return `找不到服务器地址「${hostRecord?.host || ''}」：请检查域名或 IP 是否填写正确，以及本机网络是否正常。`;
  }
  if (/EHOSTUNREACH|ENETUNREACH/i.test(rawMsg)) {
    return `当前网络无法到达 ${endpoint}：请检查是否已连接公司内网或对应 VPN。`;
  }
  if (/ECONNRESET|EPIPE/i.test(rawMsg)) {
    return `连接 ${endpoint} 时被服务器主动断开（请检查端口是否为 SSH 服务端口，或服务器是否限制了访问 IP）。`;
  }
  return `连接服务器失败：${rawMsg}`;
}

function buildConnectConfig(hostRecord, secrets = {}, options = {}) {
  const platform = options.platform || process.platform;
  const config = {
    ...(options.sock
      ? { sock: options.sock }
      : { host: hostRecord.host, port: Number(hostRecord.port) || 22 }),
    username: hostRecord.username,
    readyTimeout: options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 3,
    // Strictly disable SSH agent forwarding on every connection.
    agentForward: false,
  };

  if (hostRecord.authMethod === 'agent') {
    const socketPath = resolveAgentSocketPath(hostRecord, {
      platform,
      env: options.env || process.env,
      runExecFileSync: options.runExecFileSync || execFileSync,
    });
    if (!socketPath) {
      throw makeSshError(
        'AGENT_UNAVAILABLE',
        platform === 'win32'
          ? 'Windows 下暂不支持自动复用本机密钥服务，请改用「选择本地密钥文件」、「粘贴密钥内容」或「账号密码登录」。'
          : '未检测到本机已登录的密钥服务（SSH Agent），请先在本机启用密钥管理，或在编辑主机时改用密钥文件或账号密码登录。',
      );
    }
    // Client-side agent authentication is allowed; agentForward stays strictly false.
    config.agent = socketPath;
  } else if (hostRecord.authMethod === 'key-file') {
    const keyPath = expandHome(hostRecord.privateKeyPath || '');
    if (!keyPath) {
      throw makeSshError('AUTH_FAILED', '未配置私钥文件路径。');
    }
    try {
      config.privateKey = fs.readFileSync(keyPath);
    } catch (cause) {
      throw makeSshError('AUTH_FAILED', `无法读取私钥文件：${cause.message}`);
    }
    if (secrets.passphrase) config.passphrase = secrets.passphrase;
  } else if (hostRecord.authMethod === 'key-vault') {
    if (!secrets.privateKey) {
      throw makeSshError('AUTH_FAILED', '保险箱中未保存该主机的私钥内容，请在编辑主机中重新填入。');
    }
    config.privateKey = secrets.privateKey;
    if (secrets.passphrase) config.passphrase = secrets.passphrase;
  } else if (hostRecord.authMethod === 'password') {
    if (!secrets.password) {
      throw makeSshError('AUTH_FAILED', '未保存该主机的登录密码，请在编辑主机中重新填入。');
    }
    config.password = secrets.password;
    config.tryKeyboard = true;
  }

  // Strict host key algorithm pinning (not a preference!).
  if (hostRecord.hostKeyAlgorithm && hostRecord.hostKeyFingerprint) {
    config.algorithms = {
      serverHostKey: [hostRecord.hostKeyAlgorithm],
    };
  }

  return config;
}

function connectSshClient(hostRecord, secrets = {}, options = {}) {
  return new Promise((resolve, reject) => {
    let config;
    try {
      config = buildConnectConfig(hostRecord, secrets, options);
    } catch (err) {
      reject(err);
      return;
    }

    const client = new (options.ClientCtor || Client)();
    let settled = false;
    let pendingError = null;
    let kbdRounds = 0;
    let kbdAnswered = false;
    const startedAt = Date.now();

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      try { client.end(); } catch { /* noop */ }
      try { client.destroy(); } catch { /* noop */ }
      reject(err);
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      resolve({
        client,
        latencyMs: Math.max(1, Date.now() - startedAt),
      });
    };

    const isJumpHost = Boolean(options.isJumpHost);
    const hopPrefix = isJumpHost ? `跳板机「${hostRecord.name}」` : '';

    config.hostVerifier = (keyBuffer) => {
      const algorithm = extractHostKeyAlgorithm(keyBuffer);
      const fingerprint = formatSha256Fingerprint(keyBuffer);
      const hasPinned = Boolean(hostRecord.hostKeyAlgorithm && hostRecord.hostKeyFingerprint);

      if (!hasPinned) {
        // First connect: NEVER silently trust and NEVER hold the handshake open.
        pendingError = makeSshError(
          'FINGERPRINT_UNTRUSTED',
          `首次连接${hopPrefix} ${hostRecord.host}:${hostRecord.port}，请核对主机指纹（${algorithm} · ${fingerprint}）后再确认连接。`,
          {
            challenge: {
              code: 'FINGERPRINT_UNTRUSTED',
              reason: 'first_connect',
              hostId: hostRecord.id,
              hostName: hostRecord.name,
              isJumpHost,
              host: hostRecord.host,
              port: Number(hostRecord.port) || 22,
              riskTier: hostRecord.riskTier || 'dev',
              algorithm,
              fingerprint,
              message: `首次连接${hopPrefix} ${hostRecord.host}:${hostRecord.port}，请确认主机密钥指纹。`,
            },
          },
        );
        return false;
      }

      if (algorithm !== hostRecord.hostKeyAlgorithm) {
        pendingError = makeSshError(
          'FINGERPRINT_MISMATCH',
          `${hopPrefix}主机密钥算法已从 ${hostRecord.hostKeyAlgorithm} 变更为 ${algorithm}，已阻断连接。`,
          {
            challenge: {
              code: 'FINGERPRINT_MISMATCH',
              reason: 'algorithm_changed',
              hostId: hostRecord.id,
              hostName: hostRecord.name,
              isJumpHost,
              host: hostRecord.host,
              port: Number(hostRecord.port) || 22,
              riskTier: hostRecord.riskTier || 'dev',
              algorithm,
              fingerprint,
              expectedAlgorithm: hostRecord.hostKeyAlgorithm,
              expectedFingerprint: hostRecord.hostKeyFingerprint,
              message: `${hopPrefix}主机密钥算法已变更（期望 ${hostRecord.hostKeyAlgorithm}，远端返回 ${algorithm}），请核实是否存在中间人攻击后再决定是否重新绑定。`,
            },
          },
        );
        return false;
      }

      if (fingerprint !== hostRecord.hostKeyFingerprint) {
        pendingError = makeSshError(
          'FINGERPRINT_MISMATCH',
          `${hopPrefix}主机指纹与已记录指纹不匹配，已阻断连接。`,
          {
            challenge: {
              code: 'FINGERPRINT_MISMATCH',
              reason: 'fingerprint_changed',
              hostId: hostRecord.id,
              hostName: hostRecord.name,
              isJumpHost,
              host: hostRecord.host,
              port: Number(hostRecord.port) || 22,
              riskTier: hostRecord.riskTier || 'dev',
              algorithm,
              fingerprint,
              expectedAlgorithm: hostRecord.hostKeyAlgorithm,
              expectedFingerprint: hostRecord.hostKeyFingerprint,
              message: `${hopPrefix}主机密钥指纹已变化（算法 ${algorithm}），请核实服务器是否重装或存在中间人风险后再决定是否替换指纹。`,
            },
          },
        );
        return false;
      }

      return true;
    };

    if (hostRecord.authMethod === 'password') {
      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        kbdRounds += 1;
        const decision = evaluateKeyboardInteractiveRound({
          round: kbdRounds,
          answered: kbdAnswered,
          prompts,
        });
        if (decision.action === 'answer') {
          kbdAnswered = true;
          finish([secrets.password]);
          return;
        }
        pendingError = makeSshError(decision.code, decision.message);
        try { finish([]); } catch { /* noop */ }
        finishReject(pendingError);
      });
    }

    client.on('ready', () => {
      finishResolve();
    });

    client.on('error', (err) => {
      if (pendingError) {
        finishReject(pendingError);
        return;
      }
      const rawMsg = redactErrorText(err?.message || String(err), secrets);
      const level = err?.level || '';

      // Detect strict algorithm pinning negotiation failure (server removed the pinned host key algorithm)
      if (
        hostRecord.hostKeyAlgorithm
        && hostRecord.hostKeyFingerprint
        && /no matching server host key|no matching host key/i.test(rawMsg)
      ) {
        finishReject(makeSshError(
          'FINGERPRINT_MISMATCH',
          `远端主机不再提供已绑定的密钥算法 ${hostRecord.hostKeyAlgorithm}，已阻断连接。请核实后重新确认主机指纹。`,
          {
            challenge: {
              code: 'FINGERPRINT_MISMATCH',
              reason: 'algorithm_changed',
              hostId: hostRecord.id,
              hostName: hostRecord.name,
              isJumpHost,
              host: hostRecord.host,
              port: Number(hostRecord.port) || 22,
              riskTier: hostRecord.riskTier || 'dev',
              algorithm: 'unknown',
              fingerprint: '',
              expectedAlgorithm: hostRecord.hostKeyAlgorithm,
              expectedFingerprint: hostRecord.hostKeyFingerprint,
              message: `${hopPrefix}远端主机不再提供已绑定的密钥算法 ${hostRecord.hostKeyAlgorithm}（可能已轮换主机密钥算法），请核实后重新确认指纹。`,
            },
          },
        ));
        return;
      }

      if (level === 'client-authentication' || /all configured authentication methods failed/i.test(rawMsg)) {
        finishReject(makeSshError('AUTH_FAILED', '登录验证未通过：请检查用户名、密码或所选密钥是否正确。'));
        return;
      }
      if (level === 'client-timeout' || /timed out/i.test(rawMsg)) {
        finishReject(makeSshError('CONNECTION_TIMEOUT', formatFriendlyConnectionError(rawMsg, hostRecord)));
        return;
      }
      finishReject(makeSshError('CONNECTION_FAILED', formatFriendlyConnectionError(rawMsg, hostRecord)));
    });

    client.on('close', () => {
      if (!settled) {
        finishReject(pendingError || makeSshError('CONNECTION_FAILED', 'SSH 连接在握手完成前已关闭。'));
      }
    });

    client.connect(config);
  });
}

/**
 * Bounded read-only exec helper over an established ssh2.Client.
 * Never sets agentForward and caps combined stdout/stderr bytes.
 */
function execBounded(client, command, {
  timeoutMs = 5_000,
  maxBytes = 64 * 1024,
} = {}) {
  return new Promise((resolve, reject) => {
    let finished = false;
    let timedOut = false;
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let truncated = false;
    let streamRef = null;

    const timer = setTimeout(() => {
      if (finished) return;
      timedOut = true;
      finished = true;
      try { streamRef?.close(); } catch { /* noop */ }
      resolve({
        code: null,
        timedOut: true,
        truncated,
        stdout: stdout.toString('utf8'),
        stderr: stderr.toString('utf8'),
      });
    }, timeoutMs);

    const append = (current, chunk) => {
      const remaining = maxBytes - current.length;
      if (remaining <= 0) {
        truncated = true;
        return current;
      }
      if (chunk.length > remaining) {
        truncated = true;
        return Buffer.concat([current, chunk.subarray(0, remaining)]);
      }
      return Buffer.concat([current, chunk]);
    };

    client.exec(command, { pty: false, agentForward: false }, (err, stream) => {
      if (err) {
        clearTimeout(timer);
        if (!finished) {
          finished = true;
          reject(err);
        }
        return;
      }
      streamRef = stream;
      stream.on('data', (chunk) => { stdout = append(stdout, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
      stream.stderr.on('data', (chunk) => { stderr = append(stderr, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
      stream.on('close', (code) => {
        clearTimeout(timer);
        if (finished) return;
        finished = true;
        resolve({
          code: typeof code === 'number' ? code : null,
          timedOut,
          truncated,
          stdout: stdout.toString('utf8'),
          stderr: stderr.toString('utf8'),
        });
      });
    });
  });
}

/**
 * Open an interactive PTY shell over an established ssh2.Client.
 * Explicitly enforces `agentForward: false`.
 */
function openInteractiveShell(client, { cols = 80, rows = 24, term = 'xterm-256color' } = {}) {
  return new Promise((resolve, reject) => {
    const ptyOptions = {
      term,
      cols: Math.max(20, Math.min(400, Math.round(Number(cols) || 80))),
      rows: Math.max(8, Math.min(200, Math.round(Number(rows) || 24))),
    };
    const shellOptions = {
      agentForward: false,
    };
    client.shell(ptyOptions, shellOptions, (err, stream) => {
      if (err) reject(err);
      else resolve(stream);
    });
  });
}

/**
 * Connect directly OR via a single bastion/jump host using `forwardOut`.
 * Both jump host and target host undergo independent strict TOFU + algorithm pinning
 * and `agentForward: false`. Closing `client` or calling `dispose()` deterministically
 * destroys both the target client, the forwarded stream, and the jump client.
 */
async function connectSshWithJump(hostRecord, secrets = {}, jumpInfo = null, options = {}) {
  if (!jumpInfo) {
    const direct = await connectSshClient(hostRecord, secrets, options);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try { direct.client.end(); } catch { /* noop */ }
      try { direct.client.destroy(); } catch { /* noop */ }
    };
    return { ...direct, jumpClient: null, dispose };
  }

  const startedAt = Date.now();
  const { client: jumpClient } = await connectSshClient(
    jumpInfo.hostRecord,
    jumpInfo.secrets || {},
    { ...options, isJumpHost: true },
  );

  let tunnelStream = null;
  const destroyJump = () => {
    try { tunnelStream?.end?.(); } catch { /* noop */ }
    try { tunnelStream?.destroy?.(); } catch { /* noop */ }
    try { jumpClient.end(); } catch { /* noop */ }
    try { jumpClient.destroy(); } catch { /* noop */ }
  };

  try {
    tunnelStream = await new Promise((resolve, reject) => {
      jumpClient.forwardOut(
        '127.0.0.1',
        0,
        hostRecord.host,
        Number(hostRecord.port) || 22,
        (err, stream) => {
          if (err) {
            reject(makeSshError(
              'CONNECTION_FAILED',
              `跳板机「${jumpInfo.hostRecord.name}」转发至 ${hostRecord.host}:${hostRecord.port} 失败：${err.message}`,
            ));
          } else {
            resolve(stream);
          }
        },
      );
    });

    const target = await connectSshClient(hostRecord, secrets, {
      ...options,
      sock: tunnelStream,
      isJumpHost: false,
    });

    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      try { target.client.end(); } catch { /* noop */ }
      try { target.client.destroy(); } catch { /* noop */ }
      destroyJump();
    };

    target.client.once('close', destroyJump);
    target.client.once('error', destroyJump);
    jumpClient.once('close', () => {
      try { target.client.end(); } catch { /* noop */ }
      try { target.client.destroy(); } catch { /* noop */ }
    });

    return {
      client: target.client,
      jumpClient,
      latencyMs: Math.max(1, Date.now() - startedAt),
      dispose,
    };
  } catch (err) {
    destroyJump();
    throw err;
  }
}

module.exports = {
  PASSWORD_PROMPT_RE,
  formatSha256Fingerprint,
  extractHostKeyAlgorithm,
  redactErrorText,
  resolveAgentSocketPath,
  evaluateKeyboardInteractiveRound,
  buildConnectConfig,
  connectSshClient,
  connectSshWithJump,
  execBounded,
  openInteractiveShell,
};
