'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  MAX_REPLAY_CHARS,
  createTeamTerminalWallManager,
  hasStandaloneBel,
} = require('../../electron/main/domains/team/team-terminal-wall.cjs');
const { buildInteractiveCliInvocation } = require('../../electron/main/domains/team/engines/catalog.cjs');

function createFakePty(pid = 1001) {
  const dataHandlers = [];
  const exitHandlers = [];
  const written = [];
  const resizes = [];
  let killed = false;
  return {
    pid,
    written,
    resizes,
    get killed() {
      return killed;
    },
    onData(fn) {
      dataHandlers.push(fn);
      return { dispose() {} };
    },
    onExit(fn) {
      exitHandlers.push(fn);
      return { dispose() {} };
    },
    write(data) {
      written.push(data);
    },
    resize(cols, rows) {
      resizes.push({ cols, rows });
    },
    kill() {
      killed = true;
    },
    emitData(chunk) {
      for (const fn of dataHandlers) fn(chunk);
    },
    emitExit(exitCode = 0, signal = null) {
      for (const fn of exitHandlers) fn({ exitCode, signal });
    },
  };
}

function createHarness(overrides = {}) {
  let clock = 1_700_000_000_000;
  let nextPid = 4000;
  const spawned = [];
  const killedGroups = [];
  const steered = [];
  const durableBroadcasts = [];
  const events = [];

  const bots = overrides.bots || [
    { id: 'bot-claude', name: 'Claude 架构师', engineId: 'claude-code', engineModel: 'sonnet', enginePermissionMode: 'workspace_auto' },
    { id: 'bot-codex', name: 'Codex 工程师', engineId: 'codex', engineModel: 'gpt-5.3-codex', enginePermissionMode: 'workspace_auto' },
    { id: 'bot-pi', name: 'Pi 内置助手', engineId: 'pi-studio' },
  ];
  const rooms = overrides.rooms || [
    { id: 'room-1', workspace: '/tmp/ws-m7', name: '核心研发', botIds: bots.map((b) => b.id) },
    { id: 'room-2', workspace: '/tmp/ws-m7', name: '评测频道', botIds: ['bot-claude', 'bot-codex'] },
  ];
  let activeTasks = overrides.activeTasks || {};
  let settings = {
    maxActiveBotTerminals: 8,
    idleTerminalHibernateMinutes: 15,
    cliWallIsolationMode: 'shared',
    ...(overrides.settings || {}),
  };

  const manager = createTeamTerminalWallManager({
    now: () => clock,
    loadRoom: (id) => rooms.find((r) => r.id === id) || null,
    getBot: (id) => bots.find((b) => b.id === id) || null,
    listBots: () => bots,
    getSettings: () => settings,
    getBinaryOverrides: () => ({}),
    getActiveTaskForBot: (botId) => activeTasks[botId] || null,
    steerTask: async (taskId, text) => {
      steered.push({ taskId, text });
      return { mode: 'steered' };
    },
    sendDurableBroadcast: async (roomId, bot, text) => {
      durableBroadcasts.push({ roomId, botId: bot.id, text });
      return { ok: true };
    },
    resolveBinary: overrides.useDefaultBinaryResolver ? undefined : async (spec) => ({
      binaryPath: `/usr/local/bin/${spec.binaries?.[0] || spec.id}`,
      env: { PATH: '/usr/local/bin:/usr/bin' },
    }),
    prepareOverlay: overrides.prepareOverlay || (async () => ({
      extraArgs: [],
      extraEnv: { TEST_OVERLAY: '1' },
      cleanup: () => {},
    })),
    isGitRepository: async () => false,
    spawnPty: (file, args, opts) => {
      const pty = createFakePty(nextPid++);
      spawned.push({ file, args, opts, pty });
      return pty;
    },
    killGroup: (pid) => {
      killedGroups.push(pid);
    },
    batchOutput: false,
    awaitingDebounceMs: 20,
    lazyStartReadyMs: 80,
    enableIdleSweeper: false,
  });

  manager.subscribe((event, ownerIds) => {
    events.push({ event, ownerIds });
  });

  return {
    manager,
    spawned,
    killedGroups,
    steered,
    durableBroadcasts,
    events,
    advanceClock(ms) {
      clock += ms;
    },
    setActiveTask(botId, task) {
      if (task) activeTasks[botId] = task;
      else delete activeTasks[botId];
    },
    setSettings(patch) {
      settings = { ...settings, ...patch };
    },
  };
}

test('buildInteractiveCliInvocation builds interactive TUI flags and resume args cleanly', () => {
  const claude = buildInteractiveCliInvocation('claude-code', {
    bot: { engineModel: 'claude-sonnet-4', enginePermissionMode: 'workspace_auto' },
    sessionId: 'sess-abc-123',
  });
  assert.deepEqual(claude.args, ['--model', 'claude-sonnet-4', '--resume', 'sess-abc-123', '--permission-mode', 'acceptEdits']);

  const codex = buildInteractiveCliInvocation('codex', {
    bot: { engineModel: 'gpt-5.3-codex', engineReasoning: 'high', enginePermissionMode: 'workspace_auto' },
    sessionId: 'thr-999',
  });
  assert.equal(codex.args[0], 'resume');
  assert.equal(codex.args[1], 'thr-999');
  assert.ok(codex.args.includes('--sandbox'));

  const opencode = buildInteractiveCliInvocation('opencode', {
    bot: { engineModel: 'anthropic/claude-sonnet-4' },
    sessionId: 'oc-77',
  });
  assert.deepEqual(opencode.args, ['--model', 'anthropic/claude-sonnet-4', '--session', 'oc-77']);
});

test('3-state slot routing separates pty, task_mirror, and durable_pane without spawning duplicate PTY', async () => {
  const h = createHarness();
  h.setActiveTask('bot-codex', { id: 'task-42', seqNo: 42, title: '修复登录鉴权', branchName: 'pi-team/task-42' });

  const snap = h.manager.getRoomTerminalWallSnapshot('room-1');
  const byId = Object.fromEntries(snap.slots.map((s) => [s.botId, s]));
  assert.equal(byId['bot-claude'].kind, 'pty');
  assert.equal(byId['bot-codex'].kind, 'task_mirror');
  assert.equal(byId['bot-codex'].activeTaskId, 'task-42');
  assert.equal(byId['bot-pi'].kind, 'durable_pane');

  // Calling startBotTerminal on task_mirror or durable_pane must NOT spawn a PTY.
  await h.manager.startBotTerminal('room-1', 'bot-codex');
  await h.manager.startBotTerminal('room-1', 'bot-pi');
  assert.equal(h.spawned.length, 0);

  // External idle CLI bot starts a PTY cleanly.
  await h.manager.startBotTerminal('room-1', 'bot-claude');
  assert.equal(h.spawned.length, 1);
  h.manager.shutdownTeamTerminalWall();
});

test('hidden tab detach pushes 0 data IPC and re-attach delivers exact delta catch-up', async () => {
  const h = createHarness();
  await h.manager.startBotTerminal('room-1', 'bot-claude');
  const pty = h.spawned[0].pty;

  // Attach viewer 10 to room-1.
  h.manager.attachRoomTerminalWall(10, 'room-1', { visibleBotIds: ['bot-claude'], focusedBotId: 'bot-claude' });
  h.events.length = 0;

  pty.emitData('line-1\r\n');
  const liveDataEvents = h.events.filter((e) => e.event.type === 'data');
  assert.equal(liveDataEvents.length, 1);
  assert.equal(liveDataEvents[0].event.data, 'line-1\r\n');
  const seqAfter1 = liveDataEvents[0].event.sequence;

  // Detach (e.g. user switched to Chat Mode or another Room Tab).
  h.manager.detachRoomTerminalWall(10, 'room-1');
  h.events.length = 0;

  pty.emitData('line-2-while-hidden\r\n');
  pty.emitData('line-3-while-hidden\r\n');
  assert.equal(h.events.filter((e) => e.event.type === 'data').length, 0, 'Detached viewer must receive 0 data IPC events');

  // Re-attach with lastSequences -> exact delta catch-up!
  const reattached = h.manager.attachRoomTerminalWall(10, 'room-1', {
    visibleBotIds: ['bot-claude'],
    focusedBotId: 'bot-claude',
    lastSequences: { 'bot-claude': seqAfter1 },
  });
  const claudeSlot = reattached.slots.find((s) => s.botId === 'bot-claude');
  assert.equal(claudeSlot.replayMode, 'delta');
  assert.equal(claudeSlot.delta, 'line-2-while-hidden\r\nline-3-while-hidden\r\n');
  h.manager.shutdownTeamTerminalWall();
});

test('BEL vs OSC title and trailing prompt detection transition awaiting_input accurately', async () => {
  assert.equal(hasStandaloneBel('\x1b]0;Window Title\x07'), false, 'OSC terminator must not trigger BEL');
  assert.equal(hasStandaloneBel('Ready\x07'), true, 'Standalone BEL must trigger alert');

  const h = createHarness();
  await h.manager.startBotTerminal('room-1', 'bot-claude');
  const pty = h.spawned[0].pty;

  // OSC title alone keeps status running.
  pty.emitData('\x1b]0;Claude Code\x07working...');
  let snap = h.manager.getRoomTerminalWallSnapshot('room-1');
  assert.equal(snap.slots[0].status, 'running');
  assert.equal(snap.slots[0].awaitingInput, false);

  // Standalone BEL immediately sets awaiting_input.
  pty.emitData('\x07');
  snap = h.manager.getRoomTerminalWallSnapshot('room-1');
  assert.equal(snap.slots[0].status, 'awaiting_input');
  assert.equal(snap.slots[0].awaitingInput, true);

  // User writes confirmation -> clears awaiting_input back to running.
  h.manager.writeBotTerminal('room-1', 'bot-claude', 'y\r');
  snap = h.manager.getRoomTerminalWallSnapshot('room-1');
  assert.equal(snap.slots[0].status, 'running');
  assert.equal(snap.slots[0].awaitingInput, false);

  // Trailing [y/N] prompt triggers awaiting_input after debounce.
  pty.emitData('Allow running npm test? [y/N] ');
  await new Promise((r) => setTimeout(r, 40));
  snap = h.manager.getRoomTerminalWallSnapshot('room-1');
  assert.equal(snap.slots[0].status, 'awaiting_input');
  h.manager.shutdownTeamTerminalWall();
});

test('terminal startup uses the discovered executable path with the production resolver', async (t) => {
  if (process.platform === 'win32') return t.skip('Uses a local POSIX executable');
  const h = createHarness({
    useDefaultBinaryResolver: true,
    bots: [{ id: 'bot-shell', name: '配置的终端', engineId: 'custom-cli', customEngine: { binaryPath: '/bin/sh' } }],
  });
  try {
    const slot = await h.manager.startBotTerminal('room-1', 'bot-shell');
    assert.equal(slot.status, 'running');
    assert.equal(h.spawned[0].file, '/bin/sh');
  } finally {
    h.manager.shutdownTeamTerminalWall();
  }
});

test('concurrent terminal starts reserve capacity, deduplicate, and cancel before spawning', async () => {
  const cleanups = [];
  const prepared = [];
  const h = createHarness({
    settings: { maxActiveBotTerminals: 2 },
    prepareOverlay: ({ task }) => new Promise((resolve) => {
      prepared.push(() => resolve({ cleanup: () => cleanups.push(task.id) }));
    }),
  });
  try {
    const first = h.manager.startBotTerminal('room-1', 'bot-claude');
    const duplicate = h.manager.startBotTerminal('room-1', 'bot-claude');
    const second = h.manager.startBotTerminal('room-1', 'bot-codex');
    await assert.rejects(h.manager.startBotTerminal('room-2', 'bot-claude'), /全局活跃/);
    await assert.rejects(h.manager.startBotTerminal('room-2', 'bot-pi'), /不在此群聊/);

    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(prepared.length, 2);
    const cancelled = assert.rejects(second, /启动已取消/);
    h.manager.stopBotTerminal('room-1', 'bot-codex');
    for (const release of prepared) release();
    await cancelled;
    assert.deepEqual(await first, await duplicate);
    assert.equal(h.spawned.length, 1);
    assert.equal(h.manager.countActivePtySessions(), 1);
    assert.deepEqual(cleanups, ['wall:room-1:bot-codex']);
  } finally {
    h.manager.shutdownTeamTerminalWall();
  }
});

test('reattaching a different visible member supplies its replay without serializing hidden panes', async () => {
  const h = createHarness();
  try {
    await h.manager.startBotTerminal('room-1', 'bot-claude');
    await h.manager.startBotTerminal('room-1', 'bot-codex');
    h.spawned[0].pty.emitData('claude output');
    h.spawned[1].pty.emitData('codex output');

    for (const botId of ['bot-claude', 'bot-codex', 'bot-claude']) {
      const snap = h.manager.attachRoomTerminalWall(10, 'room-1', { visibleBotIds: [botId] });
      assert.equal(snap.slots.find((slot) => slot.botId === botId).replayMode, 'snapshot');
      assert.ok(snap.slots.filter((slot) => slot.botId !== botId).every((slot) => !slot.replay));
    }
  } finally {
    h.manager.shutdownTeamTerminalWall();
  }
});

test('broadcastRoomTerminal lazy-starts PTY with Bracketed Paste, steers task_mirror, and triggers durable_pane', async () => {
  const h = createHarness();
  h.setActiveTask('bot-codex', { id: 'task-88', seqNo: 88, title: '重构路由' });
  await assert.rejects(h.manager.broadcastRoomTerminal('room-1', {
    text: '不要发送',
    targetBotIds: [],
  }), /暂无可广播/);

  // The fake PTY stays silent through startup, so the readiness timeout must deliver the broadcast.
  const res = await h.manager.broadcastRoomTerminal('room-1', {
    text: '第一行需求\n第二行补充说明',
    all: true,
    submit: true,
  });

  assert.equal(res.ok, true);
  assert.equal(h.spawned.length, 1, 'Only external idle PTY bot should be lazy-started');
  assert.deepEqual(h.spawned[0].pty.written, ['第一行需求\n第二行补充说明\r']);
  assert.equal(h.steered.length, 1);
  assert.equal(h.steered[0].taskId, 'task-88');
  assert.equal(h.durableBroadcasts.length, 1);
  assert.equal(h.durableBroadcasts[0].botId, 'bot-pi');

  // Enable bracketed paste on running PTY and broadcast multiline text again.
  const pty = h.spawned[0].pty;
  pty.emitData('\x1b[?2004h> ');
  pty.written.length = 0;

  const res2 = await h.manager.broadcastRoomTerminal('room-1', {
    text: 'line A\nline B',
    targetBotIds: ['bot-claude'],
    submit: true,
  });
  assert.equal(res2.results[0].usedBracketedPaste, true);
  assert.equal(pty.written[0], `${BRACKETED_PASTE_START}line A\nline B${BRACKETED_PASTE_END}\r`);
  h.manager.shutdownTeamTerminalWall();
});

test('idle hibernate, --resume wake, global cap LRU eviction, and process-group cleanup', async () => {
  const h = createHarness({
    settings: { maxActiveBotTerminals: 2, idleTerminalHibernateMinutes: 10 },
  });

  // Start 2 PTYs across room-1 and room-2 (hitting cap = 2).
  await h.manager.startBotTerminal('room-1', 'bot-claude');
  const claudePty = h.spawned[0].pty;
  claudePty.emitData('Session ID: sess_resume_777\r\nready>\r\n');
  h.advanceClock(1_000);

  await h.manager.startBotTerminal('room-1', 'bot-codex');
  h.advanceClock(1_000);

  // Focus bot-codex in viewer 99 so bot-claude is the LRU eviction candidate.
  h.manager.attachRoomTerminalWall(99, 'room-1', {
    visibleBotIds: ['bot-claude', 'bot-codex'],
    focusedBotId: 'bot-codex',
  });

  // Starting a 3rd PTY in room-2 should LRU-hibernate room-1:bot-claude cleanly!
  await h.manager.startBotTerminal('room-2', 'bot-claude');
  assert.equal(h.manager.countActivePtySessions(), 2);
  assert.ok(h.killedGroups.includes(claudePty.pid), 'Evicted PTY must kill its entire process group');

  const r1Snap = h.manager.getRoomTerminalWallSnapshot('room-1');
  const r1Claude = r1Snap.slots.find((s) => s.botId === 'bot-claude');
  assert.equal(r1Claude.status, 'hibernated');
  assert.equal(r1Claude.engineSessionId, 'sess_resume_777');

  // Wake room-1:bot-claude -> passes --resume sess_resume_777!
  await h.manager.startBotTerminal('room-1', 'bot-claude', { resume: true });
  const wokenSpawn = h.spawned.at(-1);
  assert.ok(wokenSpawn.args.includes('--resume'));
  assert.ok(wokenSpawn.args.includes('sess_resume_777'));

  // Advance clock past idle threshold (10 min) and sweep -> unfocused PTY hibernates.
  h.advanceClock(11 * 60_000);
  const swept = h.manager.sweepIdleTerminals();
  assert.ok(swept >= 1);

  // Verify replay bound constant is 256 KB.
  assert.equal(MAX_REPLAY_CHARS, 256 * 1024);

  // Dispose room and shutdown cleanly kills all remaining process groups.
  const beforeKills = h.killedGroups.length;
  h.manager.shutdownTeamTerminalWall();
  assert.ok(h.killedGroups.length >= beforeKills);
  assert.equal(h.manager.countActivePtySessions(), 0);
});
