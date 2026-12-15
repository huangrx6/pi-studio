/**
 * Main-process ownership for interactive terminal sessions.
 *
 * A renderer receives only JSON-safe session metadata and output strings. PTY
 * handles, child environment objects and process objects never cross the
 * context bridge. Sessions deliberately outlive individual React mounts so a
 * user can switch panel tabs without interrupting a running development
 * server; explicit tab closure or window destruction owns final cleanup.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTerminalReplay } = require('./terminal-replay.cjs');
const { SUPPORTED_SHELLS, shellIntegrationSetup } = require('./shell-integration.cjs');

const MAX_SESSIONS_PER_RENDERER = 16;
const MAX_OUTPUT_CHARS = 1_000_000;
const MAX_WRITE_CHARS = 64 * 1024;
const MAX_CUSTOM_ENV_ENTRIES = 64;
const MAX_CUSTOM_ENV_VALUE_CHARS = 4_096;
const MAX_CUSTOM_SHELL_ARGS = 16;
const RESERVED_TERMINAL_ENV = new Set(['PI_STUDIO_TERMINAL', 'ZDOTDIR', 'PI_STUDIO_SHELL_INTEGRATION', 'PI_STUDIO_USER_ZDOTDIR']);
const OUTPUT_BATCH_DELAY_MS = 16;
const OUTPUT_BATCH_CHARS = 64 * 1024;
const LOGIN_SHELLS = new Set([
  'bash',
  'csh',
  'dash',
  'fish',
  'ksh',
  'mksh',
  'nu',
  'sh',
  'tcsh',
  'zsh',
]);

function clampDimension(value, fallback, minimum, maximum) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(numeric)));
}

function normalizeCwd(candidate) {
  const requested = typeof candidate === 'string' && candidate.trim()
    ? path.resolve(candidate)
    : os.homedir();
  if (!fs.statSync(requested).isDirectory()) throw new Error('终端工作目录不可用');
  return requested;
}

function shellForPlatform(platform = process.platform, environment = process.env) {
  if (platform === 'win32') {
    const command = environment.ComSpec || environment.COMSPEC;
    return command || 'cmd.exe';
  }
  const candidate = environment.SHELL;
  if (candidate && path.isAbsolute(candidate)) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Fall through to the platform default.
    }
  }
  try {
    fs.accessSync('/bin/zsh', fs.constants.X_OK);
    return '/bin/zsh';
  } catch {
    return '/bin/sh';
  }
}

function shellArgsForPlatform(shell, platform = process.platform) {
  if (platform === 'win32') return [];
  const executable = path.basename(shell).replace(/\.exe$/i, '').toLowerCase();
  return LOGIN_SHELLS.has(executable) ? ['-l'] : [];
}

function isExecutableFile(candidate, platform = process.platform) {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function shellLabel(shellPath) {
  const base = path.basename(shellPath).replace(/\.exe$/i, '').toLowerCase();
  const labels = {
    zsh: 'Zsh',
    bash: 'Bash',
    fish: 'Fish',
    pwsh: 'PowerShell',
    powershell: 'Windows PowerShell',
    cmd: '命令提示符 (cmd)',
    nu: 'Nushell',
    sh: 'POSIX sh',
  };
  return labels[base] || path.basename(shellPath);
}

function detectAvailableShells(platform = process.platform, environment = process.env) {
  const defaultShell = shellForPlatform(platform, environment);
  const candidates = platform === 'win32'
    ? [
        defaultShell,
        'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Windows\\System32\\cmd.exe',
      ]
    : [
        defaultShell,
        '/bin/zsh',
        '/opt/homebrew/bin/zsh',
        '/usr/local/bin/zsh',
        '/bin/bash',
        '/opt/homebrew/bin/bash',
        '/usr/local/bin/bash',
        '/opt/homebrew/bin/fish',
        '/usr/local/bin/fish',
        '/usr/bin/fish',
        '/opt/homebrew/bin/nu',
        '/opt/homebrew/bin/pwsh',
        '/usr/local/bin/pwsh',
        '/bin/sh',
      ];
  const seen = new Set();
  const shells = [];
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string') continue;
    const candidate = raw.trim();
    if (!candidate || seen.has(candidate)) continue;
    if (!isExecutableFile(candidate, platform)) continue;
    seen.add(candidate);
    const base = path.basename(candidate).replace(/\.exe$/i, '').toLowerCase();
    shells.push({
      path: candidate,
      name: base,
      label: shellLabel(candidate),
      isDefault: candidate === defaultShell,
      integrationSupported: platform !== 'win32' && SUPPORTED_SHELLS.has(base),
    });
  }
  return { defaultShell, shells };
}

function resolveRequestedShell(requested, platform = process.platform, environment = process.env) {
  const trimmed = typeof requested === 'string' ? requested.trim() : '';
  if (!trimmed) return shellForPlatform(platform, environment);
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`自定义 Shell 路径必须为绝对路径：${trimmed}`);
  }
  if (!isExecutableFile(trimmed, platform)) {
    throw new Error(`指定的 Shell 不存在或不可执行：${trimmed}`);
  }
  return trimmed;
}

function normalizeCustomShellArgs(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw.map((item) => String(item).trim()).filter(Boolean)
    : typeof raw === 'string'
      ? raw.trim().split(/\s+/).filter(Boolean)
      : [];
  return list.slice(0, MAX_CUSTOM_SHELL_ARGS);
}

function normalizeCustomEnv(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    if (count >= MAX_CUSTOM_ENV_ENTRIES) break;
    const key = String(rawKey).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) continue;
    if (RESERVED_TERMINAL_ENV.has(key)) continue;
    if (typeof rawValue !== 'string') continue;
    result[key] = rawValue.slice(0, MAX_CUSTOM_ENV_VALUE_CHARS);
    count += 1;
  }
  return result;
}

function sessionDto(session, includeOutput = false) {
  return {
    id: session.id,
    title: session.title,
    shell: session.shell,
    cwd: session.cwd,
    status: session.status,
    createdAt: session.createdAt,
    exitedAt: session.exitedAt,
    exitCode: session.exitCode,
    sequence: session.sequence,
    ...(includeOutput ? { replay: session.replay.snapshot() } : {}),
  };
}

function loadNodePty() {
  if (process.platform !== 'win32') {
    try {
      const packageRoot = path.resolve(path.dirname(require.resolve('node-pty')), '..');
      const helper = path.join(
        packageRoot,
        'prebuilds',
        `${process.platform}-${process.arch}`,
        'spawn-helper',
      );
      fs.accessSync(helper, fs.constants.X_OK);
    } catch {
      try {
        const packageRoot = path.resolve(path.dirname(require.resolve('node-pty')), '..');
        const helper = path.join(
          packageRoot,
          'prebuilds',
          `${process.platform}-${process.arch}`,
          'spawn-helper',
        );
        fs.chmodSync(helper, 0o755);
      } catch {
        // Packaging validates the helper permission explicitly; require()
        // below will surface a precise native-module error if it is missing.
      }
    }
  }
  return require('node-pty');
}

/**
 * @param {{
 *   spawnPty?: (shell: string, args: string[], options: Record<string, unknown>) => any,
 *   send?: (ownerId: number, channel: string, payload: unknown) => void,
 *   maxSessions?: number,
 *   maxOutputChars?: number,
 *   batchOutput?: boolean,
 *   now?: () => number,
 *   platform?: NodeJS.Platform,
 *   environment?: NodeJS.ProcessEnv,
 * }} options
 */
function createTerminalSessionManager(options = {}) {
  const spawnPty = options.spawnPty || ((shell, args, spawnOptions) => {
    const nodePty = loadNodePty();
    return nodePty.spawn(shell, args, spawnOptions);
  });
  const send = options.send || (() => {});
  let maxSessions = options.maxSessions || MAX_SESSIONS_PER_RENDERER;
  const maxOutputChars = options.maxOutputChars || MAX_OUTPUT_CHARS;
  const batchOutput = options.batchOutput === true;
  const now = options.now || Date.now;
  const platform = options.platform || process.platform;
  const environment = options.environment || process.env;
  const dataDirectory = options.dataDirectory || require('../../core/studio-paths.cjs').studioDataDirectory();
  const sessions = new Map();

  function sessionsForOwner(ownerId) {
    return [...sessions.values()].filter((session) => session.ownerId === ownerId);
  }

  function assertOwner(session, ownerId) {
    if (!session || session.ownerId !== ownerId) {
      throw new Error('终端会话不存在或不属于当前窗口');
    }
  }

  function emit(session, payload) {
    try {
      send(session.ownerId, 'pi:terminal-event', payload);
    } catch {
      // The owning renderer may have been destroyed while the PTY exited.
    }
  }

  /**
   * PTY 往往会把一帧输出拆成很多小块。保留 replay 的逐块记录与单调序号，
   * 但跨进程通知按一个短时间片合并，避免高频日志把 renderer 的 IPC 队列打满。
   */
  function flushOutput(session) {
    const batch = session.outputBatch;
    if (!batch) return;
    if (batch.timer) clearTimeout(batch.timer);
    session.outputBatch = undefined;
    if (sessions.get(session.id) !== session || batch.chunks.length === 0) return;
    // Join once on flush so high-frequency PTY chunks avoid quadratic string growth.
    const data = batch.chunks.length === 1
      ? batch.chunks[0].data
      : batch.chunks.map((chunk) => chunk.data).join('');
    emit(session, {
      id: session.id,
      type: 'data',
      data,
      sequence: batch.sequence,
      ...(batch.chunks.length > 1 ? { chunks: batch.chunks } : {}),
      ...(batch.sequenceStart === batch.sequence ? {} : { sequenceStart: batch.sequenceStart }),
    });
  }

  function queueOutput(session, data) {
    const sequence = session.sequence;
    if (!batchOutput) {
      emit(session, { id: session.id, type: 'data', data, sequence });
      return;
    }
    const previous = session.outputBatch;
    if (previous) {
      previous.chunks.push({ sequence, data });
      previous.sequence = sequence;
      previous.charCount += data.length;
      if (previous.charCount >= OUTPUT_BATCH_CHARS) flushOutput(session);
      return;
    }
    const batch = {
      chunks: [{ sequence, data }],
      sequenceStart: sequence,
      sequence,
      charCount: data.length,
      timer: undefined,
    };
    batch.timer = setTimeout(() => flushOutput(session), OUTPUT_BATCH_DELAY_MS);
    session.outputBatch = batch;
    if (data.length >= OUTPUT_BATCH_CHARS) flushOutput(session);
  }

  function create({ ownerId, id, cwd, cols, rows, shellIntegration, shell: requestedShell, shellArgs: requestedShellArgs, env: requestedEnv } = {}) {
    if (!Number.isInteger(ownerId)) throw new Error('终端缺少有效的窗口标识');
    if (typeof id !== 'string' || !id || id.length > 100) throw new Error('终端标识无效');
    const existing = sessions.get(id);
    if (existing) {
      assertOwner(existing, ownerId);
      resize({ ownerId, id, cols, rows });
      return { ...sessionDto(existing, true), createdNow: false };
    }
    if (sessionsForOwner(ownerId).length >= maxSessions) {
      throw new Error(`最多同时打开 ${maxSessions} 个终端`);
    }

    const shell = resolveRequestedShell(requestedShell, platform, environment);
    const extraArgs = normalizeCustomShellArgs(requestedShellArgs);
    const baseShellArgs = [...shellArgsForPlatform(shell, platform), ...extraArgs];
    const customEnv = normalizeCustomEnv(requestedEnv);
    const workingDirectory = normalizeCwd(cwd);
    // Zsh fills missing editing keys independently of optional OSC command tracking.
    const integration = platform !== 'win32'
      ? shellIntegrationSetup({ dataDirectory, shell, shellArgs: baseShellArgs, environment, commandTracking: Boolean(shellIntegration) })
      : { env: {}, args: baseShellArgs };
    const shellArgs = integration.args;
    const title = path.basename(shell).replace(/\.exe$/i, '') || 'shell';
    const initialCols = clampDimension(cols, 90, 20, 500);
    const initialRows = clampDimension(rows, 24, 5, 300);
    // A GUI-launched app inherits a minimal launchd environment. Starting the
    // user's login shell lets ~/.zprofile run `brew shellenv` before ~/.zshrc
    // resolves Homebrew tools, matching Terminal.app instead of only /usr/bin.
    const ptyProcess = spawnPty(shell, shellArgs, {
      name: 'xterm-256color',
      cols: initialCols,
      rows: initialRows,
      cwd: workingDirectory,
      env: {
        ...environment,
        ...customEnv,
        TERM: 'xterm-256color',
        TERM_PROGRAM: 'Weave',
        PI_STUDIO_TERMINAL: '1',
        ...integration.env,
      },
    });
    const session = {
      id,
      ownerId,
      title,
      shell,
      cwd: workingDirectory,
      status: 'running',
      createdAt: now(),
      exitedAt: undefined,
      exitCode: undefined,
      replay: createTerminalReplay({ cols: initialCols, rows: initialRows, maxChars: maxOutputChars }),
      sequence: 0,
      outputBatch: undefined,
      ptyProcess,
    };
    sessions.set(id, session);

    ptyProcess.onData((data) => {
      if (sessions.get(id) !== session) return;
      session.replay.append(String(data));
      session.sequence += 1;
      queueOutput(session, String(data));
    });
    ptyProcess.onExit(({ exitCode, signal } = {}) => {
      if (sessions.get(id) !== session) return;
      flushOutput(session);
      session.status = 'exited';
      session.exitCode = exitCode;
      session.exitedAt = now();
      emit(session, { id, type: 'exit', exitCode, signal, status: 'exited' });
    });

    // Even the first attach needs its PTY's initial geometry: the renderer may
    // have been resized while this IPC response was in flight.
    return { ...sessionDto(session, true), createdNow: true };
  }

  function write({ ownerId, id, data } = {}) {
    const session = sessions.get(id);
    assertOwner(session, ownerId);
    if (session.status !== 'running') return { ok: false, status: session.status };
    if (typeof data !== 'string' || data.length > MAX_WRITE_CHARS) throw new Error('终端输入无效');
    session.ptyProcess.write(data);
    return { ok: true };
  }

  function resize({ ownerId, id, cols, rows } = {}) {
    const session = sessions.get(id);
    assertOwner(session, ownerId);
    if (session.status !== 'running') return { ok: false, status: session.status };
    const nextCols = clampDimension(cols, 90, 20, 500);
    const nextRows = clampDimension(rows, 24, 5, 300);
    session.ptyProcess.resize(nextCols, nextRows);
    session.replay.resize(nextCols, nextRows);
    return { ok: true };
  }

  function close({ ownerId, id } = {}) {
    const session = sessions.get(id);
    if (!session) return { ok: true };
    assertOwner(session, ownerId);
    flushOutput(session);
    sessions.delete(id);
    try {
      session.ptyProcess.kill();
    } catch {
      // Process may already have exited.
    }
    return { ok: true };
  }

  function closeOwner(ownerId) {
    for (const session of sessionsForOwner(ownerId)) {
      flushOutput(session);
      sessions.delete(session.id);
      try {
        session.ptyProcess.kill();
      } catch {
        // Process may already have exited.
      }
    }
  }

  function shutdown() {
    for (const ownerId of new Set([...sessions.values()].map((session) => session.ownerId))) {
      closeOwner(ownerId);
    }
  }

  function snapshot() {
    return [...sessions.values()].map((session) => sessionDto(session, false));
  }

  function runningSessions() {
    const running = [];
    for (const session of sessions.values()) {
      if (session.status !== 'running') continue;
      running.push({
        id: session.id,
        title: session.title,
        shell: session.shell,
        cwd: session.cwd,
        pid: Number.isInteger(session.ptyProcess?.pid) ? session.ptyProcess.pid : undefined,
      });
    }
    return running;
  }

  function listSessions() {
    return [...sessions.values()].map((session) => ({
      ...sessionDto(session, false),
      pid: Number.isInteger(session.ptyProcess?.pid) ? session.ptyProcess.pid : undefined,
      remote: false,
    }));
  }

  function killById(id) {
    const session = sessions.get(id);
    if (!session) return { ok: false };
    flushOutput(session);
    sessions.delete(id);
    try {
      session.ptyProcess.kill();
    } catch {
      // Process may already have exited.
    }
    emit(session, { id, type: 'exit', exitCode: -1, signal: 'SIGTERM', status: 'exited' });
    return { ok: true };
  }

  function killAll() {
    const ids = [...sessions.keys()];
    let killed = 0;
    for (const id of ids) {
      if (killById(id).ok) killed += 1;
    }
    return { ok: true, killed };
  }

  function setMaxSessions(next) {
    const numeric = Number(next);
    if (Number.isFinite(numeric)) {
      maxSessions = Math.min(64, Math.max(4, Math.round(numeric)));
    }
    return maxSessions;
  }

  function getMaxSessions() {
    return maxSessions;
  }

  return {
    create,
    write,
    resize,
    close,
    closeOwner,
    shutdown,
    snapshot,
    runningSessions,
    listSessions,
    killById,
    killAll,
    setMaxSessions,
    getMaxSessions,
  };
}

module.exports = {
  MAX_OUTPUT_CHARS,
  MAX_SESSIONS_PER_RENDERER,
  createTerminalSessionManager,
  detectAvailableShells,
  normalizeCwd,
  normalizeCustomEnv,
  normalizeCustomShellArgs,
  resolveRequestedShell,
  shellArgsForPlatform,
  shellForPlatform,
};
