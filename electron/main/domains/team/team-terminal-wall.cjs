'use strict';

/**
 * Main-process orchestrator for Multi-Bot CLI Terminal Wall (M7).
 *
 * Design guarantees:
 * 1. Main-process PTY ownership: renderer only sees JSON-safe slot DTOs and
 *    string output chunks; PTY handles, child processes, and credentials never
 *    cross the preload bridge.
 * 2. Three-state slot routing per (roomId, botId):
 *    - `pty`: external official CLI interactive TUI via `node-pty`
 *    - `task_mirror`: bot is currently busy on a board task (no duplicate PTY!)
 *    - `durable_pane`: Pi Studio built-in Durable engine rendered as synthetic stream
 * 3. Bounded memory & adaptive IPC:
 *    - 256 KB ring replay journal per PTY slot (`createTerminalReplay`)
 *    - Focused pane 16ms/64KB (60fps), unfocused visible pane 33ms/64KB (30fps)
 *    - Hidden room tab / chat-mode detach = 0 IPC bytes pushed; delta catch-up on re-attach
 * 4. Idle hibernate + session resume + global concurrency cap (`maxActiveBotTerminals`)
 *    with LRU idle eviction and cross-platform process-group cleanup (`killProcessTree`).
 */

const fs = require('node:fs');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { createTerminalReplay } = require('../terminal/terminal-replay.cjs');
const {
  acquireManagedWorktree,
  discardManagedWorktree,
  isGitRepository,
} = require('../subagents/index.cjs');
const {
  getEngineBinaryOverrides,
  getTeamBot,
  getTeamSettings,
  listTeamBots,
} = require('./team-store.cjs');
const {
  buildInteractiveCliInvocation,
  getEngineSpec,
} = require('./engines/catalog.cjs');
const {
  prependBinaryDirToEnv,
  resolveEngineBinary,
} = require('./engines/discovery.cjs');
const { prepareCapabilityOverlay } = require('./engines/capability-overlay.cjs');
const { killProcessTree } = require('./engines/adapters/process-utils.cjs');

const MAX_REPLAY_CHARS = 256 * 1024;
const MAX_HIBERNATE_SNAPSHOT_CHARS = 32 * 1024;
const MAX_WRITE_CHARS = 64 * 1024;
const MAX_BATCH_CHARS = 64 * 1024;
const FOCUSED_BATCH_MS = 16;
const UNFOCUSED_BATCH_MS = 33;
const AWAITING_INPUT_DEBOUNCE_MS = 450;
const IDLE_SWEEP_INTERVAL_MS = 60_000;
const LAZY_START_READY_TIMEOUT_MS = 2_500;
const BRACKETED_PASTE_START = '\x1b[200~';
const BRACKETED_PASTE_END = '\x1b[201~';

const AWAITING_INPUT_REGEX = /(?:\[(?:y\/n|yes\/no)\]|\(y\/n\)|press\s+enter|approve\b|allow\s+(?:once|always|this)|do\s+you\s+want\s+to|proceed\?|confirm\s*\?|password\s*:|enter\s+api\s+key|sign\s+in|login\s+required|等待确认|是否允许|按\s*Enter)/i;

// Strip OSC sequences (\x1b]...\x07 or \x1b]...\x1b\\) first so OSC terminators do not trigger false BEL alerts.
const OSC_REGEX = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI_REGEX = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

function loadNodePtySafe() {
  if (process.platform !== 'win32') {
    try {
      const packageRoot = path.resolve(path.dirname(require.resolve('node-pty')), '..');
      const helper = path.join(
        packageRoot,
        'prebuilds',
        `${process.platform}-${process.arch}`,
        'spawn-helper',
      );
      try {
        fs.accessSync(helper, fs.constants.X_OK);
      } catch {
        fs.chmodSync(helper, 0o755);
      }
    } catch {
      // Let require('node-pty') surface a precise native module error if missing.
    }
  }
  return require('node-pty');
}

function clampDim(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function slugSegment(value, fallback = 'bot') {
  const clean = String(value || '')
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 24);
  return clean || fallback;
}

function sessionKey(roomId, botId) {
  return `${roomId}:${botId}`;
}

function hasStandaloneBel(chunk) {
  if (!chunk || !chunk.includes('\x07')) return false;
  const withoutOsc = chunk.replace(OSC_REGEX, '');
  return withoutOsc.includes('\x07');
}

function stripAnsiForPromptCheck(text) {
  return String(text || '')
    .replace(OSC_REGEX, '')
    .replace(ANSI_CSI_REGEX, '')
    .replace(/\r/g, '');
}

function extractSessionIdHint(plainText) {
  const text = String(plainText || '');
  const match = text.match(/(?:session[_\s-]?id|resume\s+(?:with|:)?)\s*[:=]?\s*([a-zA-Z0-9_-]{8,80})/i);
  return match ? match[1] : '';
}

function defaultLoadRoom(roomId) {
  const studio = getStudioDatabase();
  const room = studio.db.prepare(
    'SELECT id, workspace, name, kind, lead_bot_id, squad_id FROM team_rooms WHERE id = ?',
  ).get(roomId);
  if (!room) return null;
  const botIds = studio.db.prepare(
    'SELECT bot_id FROM team_room_bots WHERE room_id = ? ORDER BY position',
  ).all(roomId).map((row) => row.bot_id);
  return {
    id: room.id,
    workspace: room.workspace,
    name: room.name,
    botIds,
  };
}

function defaultGetActiveTaskForBot(botId, workspace) {
  try {
    const { getActiveTaskForBot } = require('./team-orchestrator.cjs');
    if (typeof getActiveTaskForBot === 'function') {
      return getActiveTaskForBot(botId, workspace);
    }
  } catch {
    // Ignore circular init errors.
  }
  return null;
}

function defaultSteerTask(taskId, text) {
  const { steerTeamTask } = require('./team-orchestrator.cjs');
  return steerTeamTask(taskId, text);
}

function defaultSendDurableBroadcast(roomId, bot, text) {
  const { sendHumanRoomMessage } = require('./team-mailbox.cjs');
  const { dispatchTeamTask, triggerRoomChatReplies } = require('./team-orchestrator.cjs');
  return sendHumanRoomMessage(
    roomId,
    { content: `@${bot.name} ${text}`, targetBotIds: [bot.id] },
    { dispatchTask: dispatchTeamTask, triggerChatReplies: triggerRoomChatReplies },
  );
}

function createTeamTerminalWallManager(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const loadRoom = typeof deps.loadRoom === 'function' ? deps.loadRoom : defaultLoadRoom;
  const getBot = typeof deps.getBot === 'function' ? deps.getBot : getTeamBot;
  const listBots = typeof deps.listBots === 'function' ? deps.listBots : listTeamBots;
  const getSettings = typeof deps.getSettings === 'function' ? deps.getSettings : getTeamSettings;
  const getBinaryOverrides = typeof deps.getBinaryOverrides === 'function'
    ? deps.getBinaryOverrides
    : getEngineBinaryOverrides;
  const getActiveTaskForBot = typeof deps.getActiveTaskForBot === 'function'
    ? deps.getActiveTaskForBot
    : defaultGetActiveTaskForBot;
  const steerTask = typeof deps.steerTask === 'function' ? deps.steerTask : defaultSteerTask;
  const sendDurableBroadcast = typeof deps.sendDurableBroadcast === 'function'
    ? deps.sendDurableBroadcast
    : defaultSendDurableBroadcast;
  const resolveBinary = typeof deps.resolveBinary === 'function'
    ? deps.resolveBinary
    : async (spec, bot, overrides) => {
        const binaryPath = bot?.customEngine?.binaryPath || overrides?.[spec.id] || '';
        const { probe, env } = await resolveEngineBinary(spec.id, { binaryPath });
        return { binaryPath: probe.available ? probe.binaryPath : '', env };
      };
  const prepareOverlay = typeof deps.prepareOverlay === 'function'
    ? deps.prepareOverlay
    : prepareCapabilityOverlay;
  const spawnPty = typeof deps.spawnPty === 'function'
    ? deps.spawnPty
    : (file, args, options) => loadNodePtySafe().spawn(file, args, options);
  const killGroup = typeof deps.killGroup === 'function'
    ? deps.killGroup
    : (pid) => killProcessTree({ pid });
  const checkGitRepo = typeof deps.isGitRepository === 'function' ? deps.isGitRepository : isGitRepository;
  const acquireWorktree = typeof deps.acquireManagedWorktree === 'function'
    ? deps.acquireManagedWorktree
    : acquireManagedWorktree;
  const discardWorktree = typeof deps.discardManagedWorktree === 'function'
    ? deps.discardManagedWorktree
    : discardManagedWorktree;
  const batchOutput = deps.batchOutput !== false;
  const awaitingDebounceMs = Number.isFinite(deps.awaitingDebounceMs)
    ? Math.max(0, deps.awaitingDebounceMs)
    : AWAITING_INPUT_DEBOUNCE_MS;
  const lazyStartReadyMs = Number.isFinite(deps.lazyStartReadyMs)
    ? Math.max(50, deps.lazyStartReadyMs)
    : LAZY_START_READY_TIMEOUT_MS;
  const enableIdleSweeper = deps.enableIdleSweeper !== false;

  // Map<`${roomId}:${botId}`, SessionRecord>
  const sessions = new Map();
  const starting = new Map();
  // Map<ownerId, { roomId: string, visibleBotIds: Set<string>, focusedBotId: string }>
  const viewers = new Map();
  // Set<(event, targetOwnerIds | null) => void>
  const subscribers = new Set();
  let idleSweepTimer = null;

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  function emitEvent(event, targetOwnerIds = null) {
    for (const listener of subscribers) {
      try {
        listener(event, targetOwnerIds);
      } catch {
        // Listener error must never break PTY management.
      }
    }
  }

  function getViewersForSlot(roomId, botId) {
    const matched = [];
    let isFocused = false;
    for (const [ownerId, viewer] of viewers.entries()) {
      if (viewer.roomId !== roomId) continue;
      if (viewer.visibleBotIds.size === 0 || viewer.visibleBotIds.has(botId)) {
        matched.push(ownerId);
        if (viewer.focusedBotId === botId) isFocused = true;
      }
    }
    return { ownerIds: matched, isFocused };
  }

  function isSlotVisibleOrFocused(roomId, botId) {
    const { ownerIds, isFocused } = getViewersForSlot(roomId, botId);
    return { visible: ownerIds.length > 0, focused: isFocused };
  }

  function resolveSlotKind(bot, workspace) {
    const spec = getEngineSpec(bot?.engineId || 'pi-studio');
    const activeTask = getActiveTaskForBot(bot.id, workspace);
    if (activeTask && activeTask.id) {
      return { kind: 'task_mirror', spec, activeTask };
    }
    if (!spec || spec.id === 'pi-studio' || !spec.supportsTerminal) {
      return { kind: 'durable_pane', spec, activeTask: null };
    }
    return { kind: 'pty', spec, activeTask: null };
  }

  function toSlotDto(room, bot, session, { includeReplay = false, sinceSequence = null } = {}) {
    const { kind, spec, activeTask } = resolveSlotKind(bot, room.workspace);
    const base = {
      roomId: room.id,
      botId: bot.id,
      botName: bot.name,
      botTitle: bot.title || '',
      avatarId: bot.avatarId || '',
      engineId: spec?.id || 'pi-studio',
      engineName: spec?.name || 'Pi Studio 内置',
      supportsResume: Boolean(spec?.supportsResume),
      kind,
      status: 'idle',
      awaitingInput: false,
      cwd: room.workspace,
      branchName: '',
      isolated: false,
      exitCode: null,
      error: '',
      sequence: 0,
      engineSessionId: '',
      bracketedPaste: false,
      hibernatedSnapshot: '',
      lastActivityAt: 0,
      startedAt: 0,
      activeTaskId: activeTask?.id || '',
      activeTaskSeqNo: activeTask?.seqNo || 0,
      activeTaskTitle: activeTask?.title || '',
      activeTaskBranch: activeTask?.branchName || '',
    };

    if (kind === 'task_mirror') {
      base.status = 'running';
      base.branchName = activeTask?.branchName || '';
      base.isolated = Boolean(activeTask?.branchName);
      base.lastActivityAt = Number(activeTask?.updatedAt || now());
      return base;
    }

    if (kind === 'durable_pane') {
      base.status = 'idle';
      return base;
    }

    if (!session) {
      return base;
    }

    const dto = {
      ...base,
      status: session.status,
      awaitingInput: Boolean(session.awaitingInput),
      cwd: session.cwd || room.workspace,
      branchName: session.branchName || '',
      isolated: Boolean(session.isolated),
      exitCode: session.exitCode,
      error: session.error || '',
      sequence: session.sequence,
      engineSessionId: session.engineSessionId || '',
      bracketedPaste: Boolean(session.bracketedPaste),
      hibernatedSnapshot: session.status === 'hibernated' ? (session.hibernatedSnapshot || '') : '',
      lastActivityAt: session.lastActivityAt || 0,
      startedAt: session.startedAt || 0,
    };

    if (includeReplay && session.replay) {
      if (Number.isInteger(sinceSequence) && sinceSequence >= 0) {
        if (sinceSequence === session.sequence) {
          dto.delta = '';
          dto.replayMode = 'noop';
        } else {
          const delta = readDeltaSince(session, sinceSequence);
          if (delta !== null) {
            dto.delta = delta;
            dto.replayMode = 'delta';
          } else {
            dto.replay = session.replay.snapshot();
            dto.replayMode = 'snapshot';
          }
        }
      } else {
        dto.replay = session.replay.snapshot();
        dto.replayMode = 'snapshot';
      }
    }
    return dto;
  }

  function appendDeltaChunk(session, seq, chunk) {
    session.deltaRing.push({ seq, chunk });
    session.deltaChars += chunk.length;
    while (session.deltaRing.length > 0 && session.deltaChars > MAX_REPLAY_CHARS) {
      const removed = session.deltaRing.shift();
      session.deltaChars -= removed.chunk.length;
    }
  }

  function readDeltaSince(session, sinceSequence) {
    if (!session.deltaRing.length) return null;
    const firstSeq = session.deltaRing[0].seq;
    if (sinceSequence < firstSeq - 1) return null;
    let out = '';
    for (const item of session.deltaRing) {
      if (item.seq > sinceSequence) out += item.chunk;
    }
    return out;
  }

  function emitSlotUpdate(room, bot, session) {
    const slot = toSlotDto(room, bot, session, { includeReplay: false });
    emitEvent({
      type: 'slot',
      roomId: room.id,
      botId: bot.id,
      slot,
    }, null);
  }

  function clearPendingTimers(session) {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    if (session.promptTimer) {
      clearTimeout(session.promptTimer);
      session.promptTimer = null;
    }
  }

  function flushSessionOutput(session) {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    const chunk = session.pendingOutput;
    if (!chunk) return;
    session.pendingOutput = '';

    const { ownerIds } = getViewersForSlot(session.roomId, session.botId);
    if (ownerIds.length === 0) {
      // Hidden tab / chat-mode detach => strictly 0 IPC bytes pushed.
      return;
    }
    emitEvent({
      type: 'data',
      roomId: session.roomId,
      botId: session.botId,
      data: chunk,
      sequence: session.sequence,
    }, ownerIds);
  }

  function enqueueSessionOutput(session, data) {
    const { ownerIds, isFocused } = getViewersForSlot(session.roomId, session.botId);
    if (ownerIds.length === 0) {
      // Detached or hidden: drop pending flush completely (still preserved in 256KB replay + deltaRing).
      session.pendingOutput = '';
      if (session.flushTimer) {
        clearTimeout(session.flushTimer);
        session.flushTimer = null;
      }
      return;
    }

    session.pendingOutput += data;
    if (!batchOutput || session.pendingOutput.length >= MAX_BATCH_CHARS) {
      flushSessionOutput(session);
      return;
    }
    if (!session.flushTimer) {
      const delay = isFocused ? FOCUSED_BATCH_MS : UNFOCUSED_BATCH_MS;
      session.flushTimer = setTimeout(() => flushSessionOutput(session), delay);
    }
  }

  function checkPromptAwaiting(session, room, bot) {
    if (session.status !== 'running' || session.awaitingInput) return;
    const plain = stripAnsiForPromptCheck(session.tailPlain);
    const lastLines = plain.split('\n').slice(-4).join('\n').trim();
    if (!lastLines) return;
    if (AWAITING_INPUT_REGEX.test(lastLines)) {
      session.awaitingInput = true;
      session.status = 'awaiting_input';
      emitSlotUpdate(room, bot, session);
    }
  }

  function schedulePromptCheck(session, room, bot) {
    if (session.promptTimer) {
      clearTimeout(session.promptTimer);
      session.promptTimer = null;
    }
    if (session.status !== 'running') return;
    session.promptTimer = setTimeout(() => {
      session.promptTimer = null;
      checkPromptAwaiting(session, room, bot);
    }, awaitingDebounceMs);
    if (typeof session.promptTimer.unref === 'function') session.promptTimer.unref();
  }

  function cleanupProcessResources(session, { removeWorktree = false } = {}) {
    clearPendingTimers(session);
    session.pendingOutput = '';

    const ptyProc = session.ptyProcess;
    session.ptyProcess = null;
    if (ptyProc) {
      const pid = Number(ptyProc.pid || 0);
      try {
        if (pid > 0) killGroup(pid);
      } catch {
        // Fallback to direct PTY kill below.
      }
      try {
        ptyProc.kill();
      } catch {
        // Process may already have exited.
      }
    }
    for (const done of session.firstDataResolvers?.splice(0) || []) done();

    if (session.overlayCleanup) {
      try {
        session.overlayCleanup();
      } catch {
        // Best-effort cleanup.
      }
      session.overlayCleanup = null;
    }

    if (removeWorktree && session.worktreeHandle) {
      const handle = session.worktreeHandle;
      session.worktreeHandle = null;
      Promise.resolve(discardWorktree(handle, { force: true })).catch(() => {});
    }
  }

  function countActivePtySessions() {
    let count = 0;
    for (const s of sessions.values()) {
      if (s.ptyProcess && (s.status === 'starting' || s.status === 'running' || s.status === 'awaiting_input')) {
        count += 1;
      }
    }
    return count;
  }

  function enforceGlobalCap(excludeKey = '') {
    const settings = getSettings();
    const cap = Math.max(2, Math.min(16, Number(settings?.maxActiveBotTerminals || 8)));
    const reserved = [...starting.keys()].filter((key) => !sessions.get(key)?.ptyProcess).length;
    while (countActivePtySessions() + reserved >= cap) {
      // Pick LRU candidate that is not focused (prefer not visible).
      let candidate = null;
      for (const s of sessions.values()) {
        if (s.key === excludeKey) continue;
        if (!s.ptyProcess) continue;
        if (s.status !== 'running' && s.status !== 'awaiting_input') continue;
        const vis = isSlotVisibleOrFocused(s.roomId, s.botId);
        if (vis.focused) continue;
        const score = (vis.visible ? 1e15 : 0) + (s.lastActivityAt || s.startedAt || 0);
        if (!candidate || score < candidate.score) {
          candidate = { session: s, score };
        }
      }
      if (!candidate) {
        throw new Error(`已达到全局活跃 Bot 终端上限（${cap} 个），请先休眠或关闭部分终端后再启动`);
      }
      hibernateBotTerminal(candidate.session.roomId, candidate.session.botId, {
        reason: 'lru_cap_eviction',
      });
    }
  }

  function startIdleSweeper() {
    if (!enableIdleSweeper || idleSweepTimer) return;
    idleSweepTimer = setInterval(() => {
      sweepIdleTerminals();
    }, IDLE_SWEEP_INTERVAL_MS);
    if (typeof idleSweepTimer.unref === 'function') idleSweepTimer.unref();
  }

  function sweepIdleTerminals() {
    const settings = getSettings();
    const minutes = Number(settings?.idleTerminalHibernateMinutes ?? 15);
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    const thresholdMs = minutes * 60_000;
    const currentNow = now();
    let hibernated = 0;
    for (const s of sessions.values()) {
      if (!s.ptyProcess) continue;
      if (s.status !== 'running' && s.status !== 'awaiting_input') continue;
      const vis = isSlotVisibleOrFocused(s.roomId, s.botId);
      if (vis.focused) continue;
      const idleFor = currentNow - (s.lastActivityAt || s.startedAt || 0);
      if (idleFor >= thresholdMs) {
        hibernateBotTerminal(s.roomId, s.botId, { reason: 'idle_timeout' });
        hibernated += 1;
      }
    }
    return hibernated;
  }

  function getRoomTerminalWallSnapshot(roomId, { includeReplay = false, lastSequences = null, replayBotIds = null } = {}) {
    const room = loadRoom(roomId);
    if (!room) throw new Error('群聊不存在');
    const allBots = new Map(listBots().map((b) => [b.id, b]));
    const slots = [];
    for (const botId of room.botIds) {
      const bot = allBots.get(botId) || getBot(botId);
      if (!bot) continue;
      const existing = sessions.get(sessionKey(roomId, botId)) || null;
      const sinceSeq = lastSequences && Object.prototype.hasOwnProperty.call(lastSequences, botId)
        ? Number(lastSequences[botId])
        : null;
      slots.push(toSlotDto(room, bot, existing, {
        includeReplay: includeReplay && (!replayBotIds || replayBotIds.has(botId)),
        sinceSequence: sinceSeq,
      }));
    }
    const settings = getSettings();
    return {
      roomId: room.id,
      workspace: room.workspace,
      activePtyCount: countActivePtySessions(),
      maxActiveBotTerminals: Number(settings?.maxActiveBotTerminals || 8),
      cliWallIsolationMode: settings?.cliWallIsolationMode === 'shared' ? 'shared' : 'worktree',
      slots,
    };
  }

  function getWorkspaceTerminalWallBadges(workspace = '') {
    const byRoom = {};
    for (const s of sessions.values()) {
      if (workspace && s.workspace !== workspace) continue;
      if (!byRoom[s.roomId]) {
        byRoom[s.roomId] = { runningCount: 0, awaitingCount: 0, hibernatedCount: 0 };
      }
      if (s.status === 'awaiting_input' || s.awaitingInput) {
        byRoom[s.roomId].awaitingCount += 1;
        byRoom[s.roomId].runningCount += 1;
      } else if (s.status === 'running' || s.status === 'starting') {
        byRoom[s.roomId].runningCount += 1;
      } else if (s.status === 'hibernated') {
        byRoom[s.roomId].hibernatedCount += 1;
      }
    }
    return byRoom;
  }

  function attachRoomTerminalWall(ownerId, roomId, { visibleBotIds = [], focusedBotId = '', lastSequences = null } = {}) {
    const visibleSet = new Set(Array.isArray(visibleBotIds) ? visibleBotIds.filter(Boolean) : []);
    // Flush under the old audience before the snapshot. A timed batch must not
    // straddle the snapshot sequence and repeat bytes already in its replay.
    for (const botId of visibleSet) {
      const session = sessions.get(sessionKey(roomId, botId));
      if (session) flushSessionOutput(session);
    }
    viewers.set(ownerId, {
      roomId,
      visibleBotIds: visibleSet,
      focusedBotId: typeof focusedBotId === 'string' ? focusedBotId : '',
    });
    startIdleSweeper();
    return getRoomTerminalWallSnapshot(roomId, { includeReplay: true, lastSequences, replayBotIds: visibleSet });
  }

  function detachRoomTerminalWall(ownerId, roomId = '') {
    const current = viewers.get(ownerId);
    if (!current) return { ok: true };
    if (!roomId || current.roomId === roomId) {
      viewers.delete(ownerId);
    }
    return { ok: true };
  }

  async function startBotTerminal(roomId, botId, options = {}) {
    const key = sessionKey(roomId, botId);
    const pending = starting.get(key);
    if (pending) {
      if (!pending.cancelled) return pending.promise;
      // Wait for a stopped launch to release its overlay/worktree before reusing the slot.
      await pending.promise.catch(() => {});
      return startBotTerminal(roomId, botId, options);
    }

    const room = loadRoom(roomId);
    if (!room) throw new Error('群聊不存在');
    if (!room.botIds.includes(botId)) throw new Error('该 AI 成员不在此群聊');
    const bot = getBot(botId);
    if (!bot) throw new Error('AI 成员不存在');

    const { kind, spec } = resolveSlotKind(bot, room.workspace);
    if (kind === 'task_mirror') {
      return toSlotDto(room, bot, null);
    }
    if (kind === 'durable_pane') {
      return toSlotDto(room, bot, null);
    }

    const existing = sessions.get(key);
    if (existing && existing.ptyProcess && !options.forceRestart && (existing.status === 'running' || existing.status === 'awaiting_input' || existing.status === 'starting')) {
      return toSlotDto(room, bot, existing, { includeReplay: false });
    }

    if (existing && existing.ptyProcess) {
      cleanupProcessResources(existing, { removeWorktree: false });
    }

    enforceGlobalCap(key);

    const launch = { roomId, botId, cancelled: false, worktree: null, overlayCleanup: null };
    launch.promise = Promise.resolve()
      .then(() => launchBotTerminal(room, bot, spec, existing, options, launch))
      .finally(async () => {
        try {
          if (launch.overlayCleanup) {
            try { launch.overlayCleanup(); } catch { /* best-effort cleanup */ }
          }
          if (launch.worktree) {
            try { await discardWorktree(launch.worktree, { force: true }); } catch { /* best-effort cleanup */ }
          }
        } finally {
          starting.delete(key);
        }
      });
    starting.set(key, launch);
    return launch.promise;
  }

  async function launchBotTerminal(room, bot, spec, existing, options, launch) {
    const { roomId, botId } = launch;
    const key = sessionKey(roomId, botId);
    const ensureLaunchActive = () => {
      if (launch.cancelled) throw new Error('终端启动已取消');
    };
    ensureLaunchActive();
    const cols = clampDim(options.cols, 100, 20, 400);
    const rows = clampDim(options.rows, 28, 6, 160);
    const settings = getSettings();
    const requestedIso = options.isolationMode === 'shared' || options.isolationMode === 'worktree'
      ? options.isolationMode
      : (settings?.cliWallIsolationMode === 'shared' ? 'shared' : 'worktree');

    const overrides = getBinaryOverrides();
    const { binaryPath, env: enrichedEnv } = await resolveBinary(spec, bot, overrides);
    ensureLaunchActive();
    if (!binaryPath) {
      const errorMsg = `本机未检测到 ${spec.name}（${spec.binaries.join(' / ') || '自定义 CLI'}），请先安装或配置路径`;
      const failedSession = existing || {
        key,
        roomId,
        botId,
        workspace: room.workspace,
        replay: createTerminalReplay({ cols, rows, maxChars: MAX_REPLAY_CHARS }),
        deltaRing: [],
        deltaChars: 0,
        sequence: 0,
      };
      failedSession.status = 'error';
      failedSession.error = errorMsg;
      failedSession.lastActivityAt = now();
      sessions.set(key, failedSession);
      emitSlotUpdate(room, bot, failedSession);
      return toSlotDto(room, bot, failedSession);
    }

    // Prepare workspace / isolated worktree (reuse existing worktree if already created for this room+bot).
    let executionCwd = room.workspace;
    let branchName = '';
    let isolated = false;
    let worktreeHandle = existing?.worktreeHandle || null;

    if (requestedIso === 'worktree') {
      if (worktreeHandle && worktreeHandle.path && fs.existsSync(worktreeHandle.path)) {
        executionCwd = worktreeHandle.path;
        branchName = worktreeHandle.branch || '';
        isolated = true;
      } else {
        const isRepo = await Promise.resolve(checkGitRepo(room.workspace)).catch(() => false);
        ensureLaunchActive();
        if (isRepo) {
          try {
            const roomShort = slugSegment(roomId.slice(0, 8), 'room');
            const botSlug = slugSegment(bot.name || botId.slice(0, 8), 'bot');
            worktreeHandle = await acquireWorktree({
              workspace: room.workspace,
              branchName: `pi-team/wall-${roomShort}-${botSlug}`,
              label: `wall-${roomShort}-${botSlug}`,
            });
            launch.worktree = worktreeHandle;
            if (worktreeHandle?.path) {
              executionCwd = worktreeHandle.path;
              branchName = worktreeHandle.branch || `pi-team/wall-${roomShort}-${botSlug}`;
              isolated = true;
            }
          } catch {
            // Fall back to shared workspace if worktree acquisition fails (e.g. empty repo with no commits).
            executionCwd = room.workspace;
            branchName = '';
            isolated = false;
            worktreeHandle = null;
          }
        }
      }
    }
    ensureLaunchActive();

    // Prepare capability overlay (Skills + Loopback Team MCP) if configured.
    let overlay = null;
    try {
      overlay = await prepareOverlay({
        bot,
        workspace: room.workspace,
        executionCwd,
        isolated,
        task: { id: `wall:${roomId}:${botId}`, roomId, workspace: room.workspace },
      });
    } catch {
      overlay = null;
    }
    launch.overlayCleanup = overlay?.cleanup || null;
    ensureLaunchActive();

    // A board run may have claimed this member while the CLI was preparing.
    const current = loadRoom(roomId);
    const currentBot = getBot(botId);
    if (!current?.botIds.includes(botId) || !currentBot) throw new Error('该 AI 成员不在此群聊');
    const currentSlot = resolveSlotKind(currentBot, room.workspace);
    if (currentSlot.kind !== 'pty') return toSlotDto(current, currentBot, null);
    if (currentSlot.spec?.id !== spec.id) throw new Error('成员的执行引擎已变化，请重新启动终端');

    const resumeSessionId = options.resume !== false && spec.supportsResume
      ? (existing?.engineSessionId || '')
      : '';

    const invocation = buildInteractiveCliInvocation(spec, {
      bot,
      sessionId: resumeSessionId,
      overlay,
      isolated,
    });

    const spawnEnv = prependBinaryDirToEnv(
      {
        ...enrichedEnv,
        ...(overlay?.extraEnv || {}),
        ...(bot?.customEngine?.env || {}),
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        PI_STUDIO_TEAM_WALL: '1',
        PI_STUDIO_ROOM_ID: roomId,
        PI_STUDIO_BOT_ID: botId,
      },
      binaryPath,
    );

    const replay = createTerminalReplay({ cols, rows, maxChars: MAX_REPLAY_CHARS });
    const session = {
      key,
      roomId,
      botId,
      workspace: room.workspace,
      cwd: executionCwd,
      branchName,
      isolated,
      worktreeHandle,
      overlayCleanup: overlay?.cleanup || null,
      ptyProcess: null,
      replay,
      deltaRing: [],
      deltaChars: 0,
      sequence: existing ? existing.sequence : 0,
      status: 'starting',
      awaitingInput: false,
      exitCode: null,
      error: '',
      engineSessionId: resumeSessionId || existing?.engineSessionId || '',
      bracketedPaste: false,
      hibernatedSnapshot: '',
      pendingOutput: '',
      flushTimer: null,
      promptTimer: null,
      tailPlain: '',
      startedAt: now(),
      lastActivityAt: now(),
      firstDataResolvers: [],
      hasReceivedData: false,
    };

    sessions.set(key, session);
    launch.worktree = null;
    launch.overlayCleanup = null;
    startIdleSweeper();

    let ptyProc;
    try {
      ptyProc = spawnPty(binaryPath, invocation.args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: executionCwd,
        env: spawnEnv,
      });
    } catch (error) {
      cleanupProcessResources(session, { removeWorktree: false });
      session.status = 'error';
      session.error = error instanceof Error ? error.message : String(error);
      emitSlotUpdate(room, bot, session);
      return toSlotDto(room, bot, session);
    }

    session.ptyProcess = ptyProc;
    session.status = 'running';
    emitSlotUpdate(room, bot, session);

    ptyProc.onData((chunk) => {
      if (session.ptyProcess !== ptyProc) return;
      const text = typeof chunk === 'string' ? chunk : String(chunk || '');
      if (!text) return;

      session.lastActivityAt = now();
      session.sequence += 1;
      session.replay.append(text);
      appendDeltaChunk(session, session.sequence, text);

      if (text.includes('\x1b[?2004h')) session.bracketedPaste = true;
      if (text.includes('\x1b[?2004l')) session.bracketedPaste = false;

      const plainChunk = stripAnsiForPromptCheck(text);
      session.tailPlain = (session.tailPlain + plainChunk).slice(-600);
      if (!session.engineSessionId) {
        const hint = extractSessionIdHint(plainChunk);
        if (hint) session.engineSessionId = hint;
      }

      if (!session.hasReceivedData) {
        session.hasReceivedData = true;
        const resolvers = session.firstDataResolvers.splice(0);
        for (const fn of resolvers) fn();
      }

      enqueueSessionOutput(session, text);

      if (hasStandaloneBel(text)) {
        if (!session.awaitingInput) {
          session.awaitingInput = true;
          session.status = 'awaiting_input';
          emitSlotUpdate(room, bot, session);
        }
      } else {
        schedulePromptCheck(session, room, bot);
      }
    });

    ptyProc.onExit(({ exitCode, signal } = {}) => {
      if (session.ptyProcess !== ptyProc) return;
      flushSessionOutput(session);
      clearPendingTimers(session);
      session.ptyProcess = null;
      if (session.overlayCleanup) {
        try {
          session.overlayCleanup();
        } catch {
          // ignore
        }
        session.overlayCleanup = null;
      }
      session.exitCode = Number.isInteger(exitCode) ? exitCode : 0;
      session.awaitingInput = false;
      if (session.status !== 'hibernated') {
        session.status = 'exited';
      }
      session.lastActivityAt = now();
      const resolvers = session.firstDataResolvers.splice(0);
      for (const fn of resolvers) fn();

      const slot = toSlotDto(room, bot, session, { includeReplay: false });
      emitEvent({
        type: 'exit',
        roomId,
        botId,
        exitCode: session.exitCode,
        signal: signal ?? null,
        slot,
      }, null);
    });

    return toSlotDto(room, bot, session, { includeReplay: false });
  }

  function waitForSessionReady(session, timeoutMs = lazyStartReadyMs) {
    if (!session || session.hasReceivedData || !session.ptyProcess) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      session.firstDataResolvers.push(finish);
    });
  }

  function writeBotTerminal(roomId, botId, data) {
    const key = sessionKey(roomId, botId);
    const session = sessions.get(key);
    if (!session || !session.ptyProcess) return { ok: false, reason: 'not_running' };
    const text = typeof data === 'string' ? data.slice(0, MAX_WRITE_CHARS) : '';
    if (!text) return { ok: true };
    session.lastActivityAt = now();
    session.ptyProcess.write(text);
    if (session.awaitingInput || session.status === 'awaiting_input') {
      session.awaitingInput = false;
      session.status = 'running';
      session.tailPlain = '';
      const room = loadRoom(roomId);
      const bot = getBot(botId);
      if (room && bot) emitSlotUpdate(room, bot, session);
    }
    return { ok: true };
  }

  function resizeBotTerminal(roomId, botId, cols, rows) {
    const key = sessionKey(roomId, botId);
    const session = sessions.get(key);
    if (!session) return { ok: false };
    const nextCols = clampDim(cols, 100, 20, 400);
    const nextRows = clampDim(rows, 28, 6, 160);
    session.replay?.resize(nextCols, nextRows);
    if (session.ptyProcess) {
      try {
        session.ptyProcess.resize(nextCols, nextRows);
      } catch {
        // Ignore resize race during process teardown.
      }
    }
    return { ok: true, cols: nextCols, rows: nextRows };
  }

  function signalBotTerminal(roomId, botId, signal = 'SIGINT') {
    const key = sessionKey(roomId, botId);
    const session = sessions.get(key);
    if (!session || !session.ptyProcess) return { ok: false };
    if (signal === 'SIGINT') {
      session.ptyProcess.write('\x03');
      return { ok: true };
    }
    if (signal === 'EOF') {
      session.ptyProcess.write('\x04');
      return { ok: true };
    }
    try {
      session.ptyProcess.kill(signal);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  function hibernateBotTerminal(roomId, botId, { screenSnapshot = '', reason = 'manual' } = {}) {
    const key = sessionKey(roomId, botId);
    const pending = starting.get(key);
    if (pending) pending.cancelled = true;
    const session = sessions.get(key);
    if (!session) return { ok: Boolean(pending) };

    const snapshotText = typeof screenSnapshot === 'string' && screenSnapshot.trim()
      ? screenSnapshot.slice(-MAX_HIBERNATE_SNAPSHOT_CHARS)
      : (session.tailPlain || '').slice(-MAX_HIBERNATE_SNAPSHOT_CHARS);

    session.status = 'hibernated';
    session.awaitingInput = false;
    session.hibernatedSnapshot = snapshotText;
    session.lastActivityAt = now();
    session.hibernateReason = reason;
    cleanupProcessResources(session, { removeWorktree: false });

    const room = loadRoom(roomId);
    const bot = getBot(botId);
    if (room && bot) emitSlotUpdate(room, bot, session);
    return { ok: true, status: 'hibernated', engineSessionId: session.engineSessionId || '' };
  }

  async function restartBotTerminal(roomId, botId, options = {}) {
    return startBotTerminal(roomId, botId, {
      ...options,
      forceRestart: true,
    });
  }

  function stopBotTerminal(roomId, botId) {
    const key = sessionKey(roomId, botId);
    const pending = starting.get(key);
    if (pending) pending.cancelled = true;
    const session = sessions.get(key);
    if (!session) return { ok: true };
    session.status = 'exited';
    session.awaitingInput = false;
    cleanupProcessResources(session, { removeWorktree: false });
    const room = loadRoom(roomId);
    const bot = getBot(botId);
    if (room && bot) emitSlotUpdate(room, bot, session);
    return { ok: true };
  }

  async function broadcastRoomTerminal(roomId, { text = '', targetBotIds = [], all = false, submit = true } = {}) {
    const cleanText = typeof text === 'string' ? text.trim() : '';
    if (!cleanText) throw new Error('请输入要广播的指令内容');

    const room = loadRoom(roomId);
    if (!room) throw new Error('群聊不存在');
    const allBots = new Map(listBots().map((b) => [b.id, b]));
    const candidateIds = all
      ? [...room.botIds]
      : (Array.isArray(targetBotIds) ? targetBotIds : []);
    const validIds = [...new Set(candidateIds)].filter((id) => room.botIds.includes(id) && allBots.has(id));
    if (validIds.length === 0) throw new Error('当前群聊暂无可广播的目标成员');

    const results = [];
    for (const botId of validIds) {
      const bot = allBots.get(botId);
      const { kind, activeTask } = resolveSlotKind(bot, room.workspace);
      try {
        if (kind === 'task_mirror' && activeTask) {
          await Promise.resolve(steerTask(activeTask.id, cleanText));
          results.push({ botId, botName: bot.name, mode: 'task_mirror', ok: true });
          continue;
        }
        if (kind === 'durable_pane') {
          await Promise.resolve(sendDurableBroadcast(roomId, bot, cleanText));
          results.push({ botId, botName: bot.name, mode: 'durable_pane', ok: true });
          continue;
        }

        // External CLI PTY slot: lazy-start if idle/hibernated/exited.
        let session = sessions.get(sessionKey(roomId, botId));
        if (!session || !session.ptyProcess || (session.status !== 'running' && session.status !== 'awaiting_input')) {
          await startBotTerminal(roomId, botId, { resume: true });
          session = sessions.get(sessionKey(roomId, botId));
          if (!session || !session.ptyProcess) {
            results.push({
              botId,
              botName: bot.name,
              mode: 'pty',
              ok: false,
              error: session?.error || '终端启动失败',
            });
            continue;
          }
        }
        if (!session.hasReceivedData) await waitForSessionReady(session);

        const needsBracketed = cleanText.includes('\n') || cleanText.length > 120;
        const payload = (needsBracketed && session.bracketedPaste)
          ? `${BRACKETED_PASTE_START}${cleanText}${BRACKETED_PASTE_END}`
          : cleanText;
        if (sessions.get(sessionKey(roomId, botId)) !== session
          || !writeBotTerminal(roomId, botId, submit ? `${payload}\r` : payload).ok) {
          throw new Error('终端已停止，指令未发送');
        }
        results.push({
          botId,
          botName: bot.name,
          mode: 'pty',
          ok: true,
          usedBracketedPaste: Boolean(needsBracketed && session.bracketedPaste),
        });
      } catch (error) {
        results.push({
          botId,
          botName: bot.name,
          mode: kind,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { ok: results.some((r) => r.ok), roomId, results };
  }

  function disposeRoomBotTerminal(roomId, botId, { removeWorktree = true } = {}) {
    const key = sessionKey(roomId, botId);
    const pending = starting.get(key);
    if (pending) pending.cancelled = true;
    const session = sessions.get(key);
    if (!session) return { ok: true };
    sessions.delete(key);
    cleanupProcessResources(session, { removeWorktree });
    return { ok: true };
  }

  function disposeRoomTerminalWall(roomId, { removeWorktree = true } = {}) {
    for (const launch of starting.values()) {
      if (launch.roomId === roomId) launch.cancelled = true;
    }
    for (const [key, session] of [...sessions.entries()]) {
      if (session.roomId !== roomId) continue;
      sessions.delete(key);
      cleanupProcessResources(session, { removeWorktree });
    }
    for (const [ownerId, viewer] of [...viewers.entries()]) {
      if (viewer.roomId === roomId) viewers.delete(ownerId);
    }
    return { ok: true };
  }

  function disposeBotTerminalsAcrossRooms(botId, { removeWorktree = true } = {}) {
    for (const launch of starting.values()) {
      if (launch.botId === botId) launch.cancelled = true;
    }
    for (const [key, session] of [...sessions.entries()]) {
      if (session.botId !== botId) continue;
      sessions.delete(key);
      cleanupProcessResources(session, { removeWorktree });
    }
    return { ok: true };
  }

  function shutdownTeamTerminalWall() {
    for (const launch of starting.values()) launch.cancelled = true;
    if (idleSweepTimer) {
      clearInterval(idleSweepTimer);
      idleSweepTimer = null;
    }
    for (const [key, session] of [...sessions.entries()]) {
      sessions.delete(key);
      cleanupProcessResources(session, { removeWorktree: false });
    }
    viewers.clear();
    return { ok: true };
  }

  return {
    attachRoomTerminalWall,
    broadcastRoomTerminal,
    countActivePtySessions,
    detachRoomTerminalWall,
    disposeBotTerminalsAcrossRooms,
    disposeRoomBotTerminal,
    disposeRoomTerminalWall,
    getRoomTerminalWallSnapshot,
    getWorkspaceTerminalWallBadges,
    hibernateBotTerminal,
    resizeBotTerminal,
    restartBotTerminal,
    shutdownTeamTerminalWall,
    signalBotTerminal,
    startBotTerminal,
    stopBotTerminal,
    subscribe,
    sweepIdleTerminals,
    writeBotTerminal,
  };
}

const defaultManager = createTeamTerminalWallManager();

module.exports = {
  MAX_REPLAY_CHARS,
  AWAITING_INPUT_REGEX,
  BRACKETED_PASTE_START,
  BRACKETED_PASTE_END,
  createTeamTerminalWallManager,
  hasStandaloneBel,
  stripAnsiForPromptCheck,
  attachRoomTerminalWall: defaultManager.attachRoomTerminalWall,
  broadcastRoomTerminal: defaultManager.broadcastRoomTerminal,
  countActivePtySessions: defaultManager.countActivePtySessions,
  detachRoomTerminalWall: defaultManager.detachRoomTerminalWall,
  disposeBotTerminalsAcrossRooms: defaultManager.disposeBotTerminalsAcrossRooms,
  disposeRoomBotTerminal: defaultManager.disposeRoomBotTerminal,
  disposeRoomTerminalWall: defaultManager.disposeRoomTerminalWall,
  getRoomTerminalWallSnapshot: defaultManager.getRoomTerminalWallSnapshot,
  getWorkspaceTerminalWallBadges: defaultManager.getWorkspaceTerminalWallBadges,
  hibernateBotTerminal: defaultManager.hibernateBotTerminal,
  resizeBotTerminal: defaultManager.resizeBotTerminal,
  restartBotTerminal: defaultManager.restartBotTerminal,
  shutdownTeamTerminalWall: defaultManager.shutdownTeamTerminalWall,
  signalBotTerminal: defaultManager.signalBotTerminal,
  startBotTerminal: defaultManager.startBotTerminal,
  stopBotTerminal: defaultManager.stopBotTerminal,
  subscribeTeamWallEvents: defaultManager.subscribe,
  sweepIdleTerminals: defaultManager.sweepIdleTerminals,
  writeBotTerminal: defaultManager.writeBotTerminal,
};
