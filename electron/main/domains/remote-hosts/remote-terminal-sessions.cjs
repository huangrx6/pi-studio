/**
 * Main-process ownership for interactive SSH PTY sessions (`ssh2` client + shell stream).
 *
 * Emits the exact same `pi:terminal-event` protocol as local `terminal-sessions.cjs`
 * so `TerminalPanel.tsx` renders local and remote SSH terminals with zero xterm duplication.
 *
 * Cleanup invariant:
 * - Closing a tab, disconnecting, destroying the owning renderer, deleting the host,
 *   or shutting down Pi Studio deterministically destroys both the SSH `ClientChannel`
 *   and the underlying `ssh2.Client` socket.
 */

const { connectSshWithJump, openInteractiveShell } = require('./ssh-client.cjs');

const MAX_REMOTE_SESSIONS_PER_RENDERER = 8;
const MAX_OUTPUT_CHARS = 500_000;
const MAX_WRITE_CHARS = 64 * 1024;
const OUTPUT_BATCH_DELAY_MS = 16;
const OUTPUT_BATCH_CHARS = 64 * 1024;

function clampDimension(value, fallback, minimum, maximum) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(numeric)));
}

function createBoundedReplay(cols, rows, maxChars = MAX_OUTPUT_CHARS) {
  let initialCols = cols;
  let initialRows = rows;
  let currentCols = cols;
  let currentRows = rows;
  let charCount = 0;
  let truncated = false;
  const steps = [];

  function trim() {
    while (steps.length > 2048 || charCount > maxChars) {
      const first = steps.shift();
      if (!first) break;
      if (first.type === 'data') {
        charCount -= first.data.length;
      } else {
        initialCols = first.cols;
        initialRows = first.rows;
      }
      truncated = true;
    }
  }

  return {
    append(data) {
      if (!data) return;
      const prev = steps.at(-1);
      if (prev && prev.type === 'data' && prev.data.length + data.length <= 4096) {
        prev.data += data;
      } else {
        steps.push({ type: 'data', data });
      }
      charCount += data.length;
      trim();
    },
    resize(nextCols, nextRows) {
      if (nextCols === currentCols && nextRows === currentRows) return;
      currentCols = nextCols;
      currentRows = nextRows;
      steps.push({ type: 'resize', cols: nextCols, rows: nextRows });
      trim();
    },
    snapshot() {
      return {
        cols: initialCols,
        rows: initialRows,
        steps: steps.map((step) => ({ ...step })),
        truncated,
      };
    },
  };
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
    remoteHostId: session.hostId,
    ...(includeOutput ? { replay: session.replay.snapshot() } : {}),
  };
}

function createRemoteTerminalSessionManager(options = {}) {
  const connectFn = options.connectFn || connectSshWithJump;
  const openShellFn = options.openShellFn || openInteractiveShell;
  const sendDefault = options.send || (() => {});
  const maxSessions = options.maxSessions || MAX_REMOTE_SESSIONS_PER_RENDERER;
  const batchOutput = options.batchOutput === true;
  const now = options.now || Date.now;
  const sessions = new Map();

  function sessionsForOwner(ownerId) {
    return [...sessions.values()].filter((s) => s.ownerId === ownerId);
  }

  function assertOwner(session, ownerId) {
    if (!session || session.ownerId !== ownerId) {
      throw new Error('远程终端会话不存在或不属于当前窗口');
    }
  }

  function emit(session, payload) {
    try {
      session.send(session.ownerId, 'pi:terminal-event', payload);
    } catch {
      // Renderer may already be destroyed.
    }
  }

  function flushOutput(session) {
    const batch = session.outputBatch;
    if (!batch) return;
    if (batch.timer) clearTimeout(batch.timer);
    session.outputBatch = undefined;
    if (sessions.get(session.id) !== session || batch.chunks.length === 0) return;
    const data = batch.chunks.length === 1
      ? batch.chunks[0].data
      : batch.chunks.map((c) => c.data).join('');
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

  function teardownTransport(session) {
    if (session.transportClosed) return;
    session.transportClosed = true;
    try { session.stream?.end?.(); } catch { /* noop */ }
    try { session.stream?.close?.(); } catch { /* noop */ }
    try { session.stream?.destroy?.(); } catch { /* noop */ }
    try { session.dispose?.(); } catch { /* noop */ }
    try { session.client?.end?.(); } catch { /* noop */ }
    try { session.client?.destroy?.(); } catch { /* noop */ }
  }

  function markExited(session, { exitCode, signal } = {}) {
    if (session.status === 'exited') return;
    flushOutput(session);
    session.status = 'exited';
    session.exitCode = typeof exitCode === 'number' ? exitCode : 0;
    session.exitedAt = now();
    teardownTransport(session);
    if (sessions.get(session.id) === session) {
      emit(session, {
        id: session.id,
        type: 'exit',
        exitCode: session.exitCode,
        signal,
        status: 'exited',
      });
    }
  }

  async function create({
    ownerId,
    id,
    hostRecord,
    secrets = {},
    jumpInfo = null,
    cols,
    rows,
    send = sendDefault,
    connectOptions = {},
  } = {}) {
    if (!Number.isInteger(ownerId)) throw new Error('远程终端缺少有效的窗口标识');
    if (typeof id !== 'string' || !id || id.length > 100) throw new Error('远程终端标识无效');
    if (!hostRecord) throw new Error('远程主机不存在');

    const existing = sessions.get(id);
    if (existing) {
      assertOwner(existing, ownerId);
      resize({ ownerId, id, cols, rows });
      return { ...sessionDto(existing, true), createdNow: false };
    }
    if (sessionsForOwner(ownerId).length >= maxSessions) {
      throw new Error(`最多同时打开 ${maxSessions} 个远程 SSH 终端`);
    }

    const initialCols = clampDimension(cols, 90, 20, 400);
    const initialRows = clampDimension(rows, 24, 8, 200);
    const connected = await connectFn(hostRecord, secrets, jumpInfo, connectOptions);
    const { client, dispose } = connected;

    let stream;
    try {
      stream = await openShellFn(client, { cols: initialCols, rows: initialRows });
    } catch (err) {
      try { dispose?.(); } catch { /* noop */ }
      try { client.end(); } catch { /* noop */ }
      try { client.destroy(); } catch { /* noop */ }
      throw err;
    }

    const endpoint = `${hostRecord.username}@${hostRecord.host}${Number(hostRecord.port) === 22 ? '' : `:${hostRecord.port}`}`;
    const session = {
      id,
      ownerId,
      hostId: hostRecord.id,
      title: hostRecord.name || endpoint,
      shell: `ssh://${endpoint}`,
      cwd: hostRecord.defaultWorkdir || '~',
      status: 'running',
      createdAt: now(),
      exitedAt: undefined,
      exitCode: undefined,
      replay: createBoundedReplay(initialCols, initialRows),
      sequence: 0,
      outputBatch: undefined,
      transportClosed: false,
      client,
      dispose,
      stream,
      send,
    };
    sessions.set(id, session);

    const onChunk = (chunk) => {
      if (sessions.get(id) !== session) return;
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (!text) return;
      session.replay.append(text);
      session.sequence += 1;
      queueOutput(session, text);
    };

    stream.on('data', onChunk);
    if (stream.stderr && typeof stream.stderr.on === 'function') {
      stream.stderr.on('data', onChunk);
    }
    stream.on('close', (code, signal) => {
      markExited(session, { exitCode: code, signal });
    });
    stream.on('error', () => {
      markExited(session, { exitCode: 1 });
    });
    client.on('close', () => {
      markExited(session, { exitCode: session.exitCode ?? 0 });
    });
    client.on('error', () => {
      markExited(session, { exitCode: 1 });
    });

    return { ...sessionDto(session, true), createdNow: true };
  }

  function has(id) {
    return sessions.has(id);
  }

  function write({ ownerId, id, data } = {}) {
    const session = sessions.get(id);
    assertOwner(session, ownerId);
    if (session.status !== 'running') return { ok: false, status: session.status };
    if (typeof data !== 'string' || data.length > MAX_WRITE_CHARS) throw new Error('终端输入无效');
    session.stream.write(data);
    return { ok: true };
  }

  function resize({ ownerId, id, cols, rows } = {}) {
    const session = sessions.get(id);
    assertOwner(session, ownerId);
    if (session.status !== 'running') return { ok: false, status: session.status };
    const nextCols = clampDimension(cols, 90, 20, 400);
    const nextRows = clampDimension(rows, 24, 8, 200);
    try {
      session.stream.setWindow(nextRows, nextCols, 0, 0);
    } catch {
      // Best-effort while disconnecting.
    }
    session.replay.resize(nextCols, nextRows);
    return { ok: true };
  }

  function close({ ownerId, id } = {}) {
    const session = sessions.get(id);
    if (!session) return { ok: true };
    assertOwner(session, ownerId);
    flushOutput(session);
    sessions.delete(id);
    teardownTransport(session);
    return { ok: true };
  }

  function closeOwner(ownerId) {
    for (const session of sessionsForOwner(ownerId)) {
      flushOutput(session);
      sessions.delete(session.id);
      teardownTransport(session);
    }
  }

  function closeByHost(hostId) {
    for (const session of [...sessions.values()]) {
      if (session.hostId !== hostId) continue;
      flushOutput(session);
      sessions.delete(session.id);
      teardownTransport(session);
    }
  }

  function shutdown() {
    for (const session of [...sessions.values()]) {
      flushOutput(session);
      sessions.delete(session.id);
      teardownTransport(session);
    }
  }

  function activeCount() {
    let count = 0;
    for (const session of sessions.values()) {
      if (session.status === 'running' && !session.transportClosed) count += 1;
    }
    return count;
  }

  function activeCountByHost() {
    const counts = {};
    for (const session of sessions.values()) {
      if (session.status === 'running' && !session.transportClosed) {
        counts[session.hostId] = (counts[session.hostId] || 0) + 1;
      }
    }
    return counts;
  }

  function runningSessions() {
    const running = [];
    for (const session of sessions.values()) {
      if (session.status !== 'running' || session.transportClosed) continue;
      running.push({
        id: session.id,
        title: session.title,
        hostId: session.hostId,
        shell: session.shell,
        remote: true,
      });
    }
    return running;
  }

  return {
    create,
    has,
    write,
    resize,
    close,
    closeOwner,
    closeByHost,
    shutdown,
    activeCount,
    activeCountByHost,
    runningSessions,
  };
}

module.exports = {
  MAX_REMOTE_SESSIONS_PER_RENDERER,
  createRemoteTerminalSessionManager,
};
