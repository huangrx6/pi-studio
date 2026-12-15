'use strict';

/**
 * Multi-Agent Workbench v2.0 — Unified Per-Thread Interactive Terminal Manager.
 *
 * One terminal slot per `threadId`, always locked to that thread's isolated
 * Worktree (or workspace) with `PI_WORKTREE_PORT` injected:
 * - `shell` mode: interactive login shell for structured engines (Pi Durable / ACP / Stream-CLI).
 * - `pty` mode: managed interactive TUI CLI (Orca-style fallback for interactive CLIs).
 *
 * Guarantees:
 * - Bounded 256 KB replay buffer (`createTerminalReplay`).
 * - Hidden thread = 0 IPC bytes pushed; delta catch-up on re-attach.
 * - Cross-platform process-group cleanup (`killProcessTree`) on stop / delete / shutdown.
 * - Idle hibernate + `--resume` wake.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  createTerminalReplay,
  normalizeCustomEnv,
  normalizeCustomShellArgs,
  resolveRequestedShell,
  shellArgsForPlatform,
  shellForPlatform,
  shellIntegrationSetup,
} = require('../terminal/index.cjs');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const { getEngineBinaryOverrides, getTeamBot, getTeamSettings } = require('./team-store.cjs');
const { getThread } = require('./team-thread-store.cjs');
const { allocateWorktreePort, resolveThreadExecutionCwd } = require('./team-worktree.cjs');
const { buildInteractiveCliInvocation, getEngineSpec } = require('./engines/catalog.cjs');
const { buildEnrichedEnv, prependBinaryDirToEnv, resolveEngineBinary } = require('./engines/discovery.cjs');
const { killProcessTree } = require('./engines/adapters/process-utils.cjs');

const MAX_REPLAY_CHARS = 256 * 1024;
const MAX_WRITE_CHARS = 64 * 1024;
const MAX_BATCH_CHARS = 64 * 1024;
const BATCH_MS = 16;
const IDLE_SWEEP_MS = 30_000;
const MAX_ACTIVE_THREAD_TERMINALS = 4;

function loadNodePtySafe() {
  if (process.platform !== 'win32') {
    try {
      const packageRoot = path.resolve(path.dirname(require.resolve('node-pty')), '..');
      const helper = path.join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
      try {
        fs.accessSync(helper, fs.constants.X_OK);
      } catch {
        fs.chmodSync(helper, 0o755);
      }
    } catch {
      // Let require('node-pty') surface a clear native error if missing.
    }
  }
  return require('node-pty');
}

function clampDim(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function createThreadTerminalManager(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const loadThread = typeof deps.getThread === 'function' ? deps.getThread : getThread;
  const loadBot = typeof deps.getBot === 'function' ? deps.getBot : getTeamBot;
  const loadSettings = typeof deps.getSettings === 'function' ? deps.getSettings : getTeamSettings;
  const resolveCwd = typeof deps.resolveCwd === 'function' ? deps.resolveCwd : resolveThreadExecutionCwd;
  const spawnPty = typeof deps.spawnPty === 'function'
    ? deps.spawnPty
    : (file, args, options) => loadNodePtySafe().spawn(file, args, options);
  const killGroup = typeof deps.killGroup === 'function'
    ? deps.killGroup
    : (pid) => killProcessTree({ pid });
  const batchOutput = deps.batchOutput !== false;
  const enableIdleSweeper = deps.enableIdleSweeper !== false;
  const maxActiveSessions = Number.isInteger(deps.maxActiveSessions) && deps.maxActiveSessions > 0
    ? deps.maxActiveSessions
    : MAX_ACTIVE_THREAD_TERMINALS;

  // Map<threadId, TerminalSession>
  const sessions = new Map();
  // Map<ownerId, threadId>
  const attachedViewers = new Map();
  const subscribers = new Set();
  let sweepTimer = null;

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  function emit(event, ownerIds = null) {
    for (const listener of subscribers) {
      try {
        listener(event, ownerIds);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  function ownersForThread(threadId) {
    const out = [];
    for (const [ownerId, activeThreadId] of attachedViewers.entries()) {
      if (activeThreadId === threadId) out.push(ownerId);
    }
    return out;
  }

  function appendDelta(session, seq, chunk) {
    session.deltaRing.push({ seq, chunk });
    session.deltaChars += chunk.length;
    while (session.deltaRing.length > 0 && session.deltaChars > MAX_REPLAY_CHARS) {
      const removed = session.deltaRing.shift();
      session.deltaChars -= removed.chunk.length;
    }
  }

  function readDeltaSince(session, sinceSeq) {
    if (!session.deltaRing.length) return null;
    if (sinceSeq < session.deltaRing[0].seq - 1) return null;
    let out = '';
    for (const item of session.deltaRing) {
      if (item.seq > sinceSeq) out += item.chunk;
    }
    return out;
  }

  function toDto(threadId, session, { includeReplay = false, sinceSequence = null } = {}) {
    if (!session) {
      return {
        threadId,
        mode: 'shell',
        shell: '',
        status: 'idle',
        cwd: '',
        branchName: '',
        isolated: false,
        port: 0,
        exitCode: null,
        error: '',
        sequence: 0,
        createdAt: 0,
        lastActivityAt: 0,
      };
    }
    const dto = {
      threadId,
      mode: session.mode,
      shell: session.shell || '',
      status: session.status,
      cwd: session.cwd,
      branchName: session.branchName,
      isolated: session.isolated,
      port: session.port,
      exitCode: session.exitCode,
      error: session.error || '',
      sequence: session.sequence,
      createdAt: session.createdAt || 0,
      lastActivityAt: session.lastActivityAt,
    };
    if (includeReplay && session.replay) {
      if (Number.isInteger(sinceSequence) && sinceSequence >= 0) {
        if (sinceSequence === session.sequence) {
          dto.replayMode = 'noop';
          dto.delta = '';
        } else {
          const delta = readDeltaSince(session, sinceSequence);
          if (delta !== null) {
            dto.replayMode = 'delta';
            dto.delta = delta;
          } else {
            dto.replayMode = 'snapshot';
            dto.replay = session.replay.snapshot();
          }
        }
      } else {
        dto.replayMode = 'snapshot';
        dto.replay = session.replay.snapshot();
      }
    }
    return dto;
  }

  function flushOutput(session) {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    const chunk = session.pendingOutput;
    const chunks = session.pendingChunks;
    if (!chunk) return;
    session.pendingOutput = '';
    session.pendingChunks = [];
    const owners = ownersForThread(session.threadId);
    if (owners.length === 0) return; // Hidden thread => strictly 0 IPC!
    emit({
      type: 'data',
      threadId: session.threadId,
      data: chunk,
      sequence: session.sequence,
      ...(chunks.length > 1 ? { chunks } : {}),
    }, owners);
  }

  function enqueueOutput(session, seq, chunk) {
    const owners = ownersForThread(session.threadId);
    if (owners.length === 0) {
      session.pendingOutput = '';
      session.pendingChunks = [];
      if (session.flushTimer) {
        clearTimeout(session.flushTimer);
        session.flushTimer = null;
      }
      return;
    }
    session.pendingOutput += chunk;
    session.pendingChunks.push({ sequence: seq, data: chunk });
    if (!batchOutput || session.pendingOutput.length >= MAX_BATCH_CHARS) {
      flushOutput(session);
      return;
    }
    if (!session.flushTimer) {
      session.flushTimer = setTimeout(() => flushOutput(session), BATCH_MS);
    }
  }

  function cleanupProcess(session) {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    session.pendingOutput = '';
    session.pendingChunks = [];
    const proc = session.ptyProcess;
    session.ptyProcess = null;
    if (proc) {
      const pid = Number(proc.pid || 0);
      try {
        if (pid > 0) killGroup(pid);
      } catch {
        // Fallback below.
      }
      try {
        proc.kill();
      } catch {
        // Already exited.
      }
    }
  }

  function enforceActiveSessionCap(excludeThreadId = '') {
    const running = [];
    for (const s of sessions.values()) {
      if (s.threadId === excludeThreadId) continue;
      if (!s.ptyProcess || s.status !== 'running') continue;
      running.push(s);
    }
    if (running.length < maxActiveSessions) return;
    // Prefer hibernating detached (background) sessions ordered by oldest activity first.
    const candidates = running
      .filter((s) => ownersForThread(s.threadId).length === 0)
      .sort((a, b) => (a.lastActivityAt || 0) - (b.lastActivityAt || 0));
    let excess = running.length - maxActiveSessions + 1;
    for (const candidate of candidates) {
      if (excess <= 0) break;
      hibernateThreadTerminal(candidate.threadId);
      excess -= 1;
    }
  }

  function ensureSweeper() {
    if (!enableIdleSweeper || sweepTimer) return;
    sweepTimer = setInterval(() => {
      const minutes = Number(loadSettings()?.idleTerminalHibernateMinutes ?? 5);
      if (!Number.isFinite(minutes) || minutes <= 0) return;
      const threshold = minutes * 60_000;
      const currentNow = now();
      for (const s of sessions.values()) {
        if (!s.ptyProcess || s.status !== 'running') continue;
        if (ownersForThread(s.threadId).length > 0) continue;
        if (currentNow - (s.lastActivityAt || 0) >= threshold) {
          hibernateThreadTerminal(s.threadId);
        }
      }
    }, IDLE_SWEEP_MS);
    if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
  }

  function attachThreadTerminal(ownerId, threadId, { lastSequence = null } = {}) {
    attachedViewers.set(ownerId, threadId);
    ensureSweeper();
    const session = sessions.get(threadId) || null;
    return toDto(threadId, session, { includeReplay: true, sinceSequence: lastSequence });
  }

  function detachThreadTerminal(ownerId, threadId = '') {
    const cur = attachedViewers.get(ownerId);
    if (!cur) return { ok: true };
    if (!threadId || cur === threadId) attachedViewers.delete(ownerId);
    return { ok: true };
  }

  async function startThreadTerminal(threadId, options = {}) {
    const thread = loadThread(threadId);
    if (!thread) throw new Error('线程不存在');

    if (thread.executionHostId && thread.executionHostId !== 'local' && (options.mode === 'pty'
        || (!options.mode && getEngineSpec(thread.engineId).protocol === 'pty'))) {
      throw new Error('远程智能体无法在本地终端恢复，请使用远程主机终端');
    }
    const existing = sessions.get(threadId);
    if (existing && existing.ptyProcess && existing.status === 'running' && !options.forceRestart) {
      return toDto(threadId, existing, { includeReplay: true });
    }
    if (existing && existing.ptyProcess) cleanupProcess(existing);
    enforceActiveSessionCap(threadId);

    const cols = clampDim(options.cols, 100, 20, 400);
    const rows = clampDim(options.rows, 28, 6, 160);
    const target = resolveCwd(thread);
    const port = await allocateWorktreePort(thread.id).catch(() => 0);
    const spec = getEngineSpec(thread.engineId);
    const requestedMode = options.mode === 'pty' || options.mode === 'shell'
      ? options.mode
      : (spec.protocol === 'pty' ? 'pty' : 'shell');

    let command = '';
    let args = [];
    const customEnv = normalizeCustomEnv(options.env);
    let spawnEnv = {
      ...(buildEnrichedEnv() || process.env),
      ...customEnv,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'Weave',
      PI_STUDIO_TERMINAL: '1',
      PI_STUDIO_THREAD_ID: thread.id,
      ...(port ? { PI_WORKTREE_PORT: String(port) } : {}),
    };

    if (requestedMode === 'pty' && spec.supportsTerminal) {
      const preset = thread.botPresetId ? loadBot(thread.botPresetId) : null;
      const bot = preset?.engineId === spec.id ? preset : null;
      const overrides = getEngineBinaryOverrides();
      const resolved = await resolveEngineBinary(spec.id, bot?.customEngine || (overrides[spec.id] ? { binaryPath: overrides[spec.id] } : undefined));
      if (resolved?.probe?.available && resolved.probe.binaryPath) {
        command = resolved.probe.binaryPath;
        const inv = buildInteractiveCliInvocation(spec, {
          bot: {
            engineModel: thread.model,
            engineReasoning: thread.reasoning,
            enginePermissionMode: thread.permissionMode,
            customEngine: bot?.customEngine,
          },
          sessionId: options.resume !== false ? thread.engineSessionId : '',
          isolated: target.isolated,
        });
        args = inv.args;
        spawnEnv = prependBinaryDirToEnv(spawnEnv, command);
      }
    }

    if (!command) {
      try {
        command = resolveRequestedShell(options.shell, process.platform, spawnEnv);
      } catch {
        command = shellForPlatform(process.platform, spawnEnv);
      }
      const extraArgs = normalizeCustomShellArgs(options.shellArgs);
      const baseArgs = [...shellArgsForPlatform(command, process.platform), ...extraArgs];
      if (process.platform !== 'win32') {
        const integration = shellIntegrationSetup({
          dataDirectory: studioDataDirectory(),
          shell: command,
          shellArgs: baseArgs,
          environment: spawnEnv,
          commandTracking: Boolean(options.shellIntegration),
        });
        args = integration.args;
        spawnEnv = { ...spawnEnv, ...integration.env };
      } else {
        args = baseArgs;
      }
    }

    const replay = createTerminalReplay({ cols, rows, maxChars: MAX_REPLAY_CHARS });
    const startedAt = now();
    const session = {
      threadId,
      mode: requestedMode,
      shell: command,
      cols,
      rows,
      cwd: target.cwd,
      branchName: thread.branchName || '',
      isolated: target.isolated,
      port,
      ptyProcess: null,
      replay,
      deltaRing: [],
      deltaChars: 0,
      sequence: existing ? existing.sequence : 0,
      status: 'running',
      exitCode: null,
      error: '',
      pendingOutput: '',
      pendingChunks: [],
      flushTimer: null,
      createdAt: startedAt,
      lastActivityAt: startedAt,
    };
    sessions.set(threadId, session);
    ensureSweeper();

    try {
      const proc = spawnPty(command, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: target.cwd,
        env: spawnEnv,
      });
      session.ptyProcess = proc;

      proc.onData((chunk) => {
        if (session.ptyProcess !== proc) return;
        const text = typeof chunk === 'string' ? chunk : String(chunk || '');
        if (!text) return;
        session.lastActivityAt = now();
        session.sequence += 1;
        session.replay.append(text);
        appendDelta(session, session.sequence, text);
        enqueueOutput(session, session.sequence, text);
      });

      proc.onExit(({ exitCode } = {}) => {
        if (session.ptyProcess !== proc) return;
        flushOutput(session);
        session.ptyProcess = null;
        session.exitCode = Number.isInteger(exitCode) ? exitCode : 0;
        if (session.status !== 'hibernated') session.status = 'exited';
        session.lastActivityAt = now();
        emit({ type: 'status', threadId, terminal: toDto(threadId, session) }, null);
      });

      emit({ type: 'status', threadId, terminal: toDto(threadId, session) }, null);
      return { ...toDto(threadId, session, { includeReplay: true }), createdNow: true };
    } catch (error) {
      session.status = 'error';
      session.error = error instanceof Error ? error.message : String(error);
      emit({ type: 'status', threadId, terminal: toDto(threadId, session) }, null);
      return toDto(threadId, session, { includeReplay: false });
    }
  }

  function writeThreadTerminal(threadId, data) {
    const session = sessions.get(threadId);
    if (!session || !session.ptyProcess) return { ok: false };
    const text = typeof data === 'string' ? data.slice(0, MAX_WRITE_CHARS) : '';
    if (!text) return { ok: true };
    session.lastActivityAt = now();
    session.ptyProcess.write(text);
    return { ok: true };
  }

  function resizeThreadTerminal(threadId, cols, rows) {
    const session = sessions.get(threadId);
    if (!session) return { ok: false };
    const nextCols = clampDim(cols, 100, 20, 400);
    const nextRows = clampDim(rows, 28, 6, 160);
    if (session.cols === nextCols && session.rows === nextRows) {
      return { ok: true, cols: nextCols, rows: nextRows };
    }
    session.cols = nextCols;
    session.rows = nextRows;
    session.replay?.resize(nextCols, nextRows);
    if (session.ptyProcess) {
      try {
        session.ptyProcess.resize(nextCols, nextRows);
      } catch {
        // Ignore race.
      }
    }
    return { ok: true, cols: nextCols, rows: nextRows };
  }

  function hibernateThreadTerminal(threadId) {
    const session = sessions.get(threadId);
    if (!session) return { ok: true };
    session.status = 'hibernated';
    session.lastActivityAt = now();
    cleanupProcess(session);
    emit({ type: 'status', threadId, terminal: toDto(threadId, session) }, null);
    return { ok: true };
  }

  function disposeThreadTerminal(threadId) {
    const session = sessions.get(threadId);
    if (session) {
      sessions.delete(threadId);
      cleanupProcess(session);
    }
    for (const [ownerId, active] of [...attachedViewers.entries()]) {
      if (active === threadId) attachedViewers.delete(ownerId);
    }
    return { ok: true };
  }

  function shutdownThreadTerminals() {
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    for (const [threadId, session] of [...sessions.entries()]) {
      sessions.delete(threadId);
      cleanupProcess(session);
    }
    attachedViewers.clear();
    return { ok: true };
  }

  function listRunningThreadTerminals() {
    const out = [];
    for (const s of sessions.values()) {
      if (!s.ptyProcess || s.status !== 'running') continue;
      out.push({
        id: `thread:${s.threadId}`,
        threadId: s.threadId,
        title: s.branchName ? `线程终端 · ${s.branchName}` : '线程终端',
        shell: s.shell || 'shell',
        cwd: s.cwd || '',
        status: 'running',
        createdAt: s.createdAt || s.lastActivityAt || Date.now(),
        pid: Number(s.ptyProcess.pid || 0) || undefined,
      });
    }
    return out;
  }

  return {
    attachThreadTerminal,
    detachThreadTerminal,
    disposeThreadTerminal,
    hibernateThreadTerminal,
    listRunningThreadTerminals,
    resizeThreadTerminal,
    shutdownThreadTerminals,
    startThreadTerminal,
    subscribe,
    writeThreadTerminal,
  };
}

const defaultManager = createThreadTerminalManager();

module.exports = {
  MAX_ACTIVE_THREAD_TERMINALS,
  MAX_REPLAY_CHARS,
  createThreadTerminalManager,
  attachThreadTerminal: defaultManager.attachThreadTerminal,
  detachThreadTerminal: defaultManager.detachThreadTerminal,
  disposeThreadTerminal: defaultManager.disposeThreadTerminal,
  hibernateThreadTerminal: defaultManager.hibernateThreadTerminal,
  listRunningThreadTerminals: defaultManager.listRunningThreadTerminals,
  resizeThreadTerminal: defaultManager.resizeThreadTerminal,
  shutdownThreadTerminals: defaultManager.shutdownThreadTerminals,
  startThreadTerminal: defaultManager.startThreadTerminal,
  subscribeThreadTerminalEvents: defaultManager.subscribe,
  writeThreadTerminal: defaultManager.writeThreadTerminal,
};
