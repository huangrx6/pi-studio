const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const {
  createTerminalSessionManager,
  shellArgsForPlatform,
} = require('../../electron/main/domains/terminal/terminal-sessions.cjs');

class FakePty {
  constructor() {
    this.dataListeners = [];
    this.exitListeners = [];
    this.writes = [];
    this.resizes = [];
    this.killed = false;
  }

  onData(listener) {
    this.dataListeners.push(listener);
  }

  onExit(listener) {
    this.exitListeners.push(listener);
  }

  write(data) {
    this.writes.push(data);
  }

  resize(cols, rows) {
    this.resizes.push([cols, rows]);
  }

  kill() {
    this.killed = true;
  }

  emitData(data) {
    for (const listener of this.dataListeners) listener(data);
  }

  emitExit(exitCode = 0, signal) {
    for (const listener of this.exitListeners) listener({ exitCode, signal });
  }
}

function fixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-terminal-'));
  const processes = [];
  const spawns = [];
  const events = [];
  const manager = createTerminalSessionManager({
    cwd,
    spawnPty: (shell, args, options) => {
      const pty = new FakePty();
      processes.push(pty);
      spawns.push({ shell, args, options });
      return pty;
    },
    send: (_ownerId, channel, payload) => events.push({ channel, payload }),
    maxOutputChars: 8,
    now: () => 1_000,
    platform: 'darwin',
    environment: { SHELL: '/bin/zsh' },
  });
  return { cwd, manager, processes, spawns, events };
}

test('terminal sessions keep a bounded replay buffer and sequenced events', () => {
  const { cwd, manager, processes, spawns, events } = fixture();
  const created = manager.create({ ownerId: 7, id: 'terminal:one', cwd, cols: 80, rows: 20 });
  assert.equal(created.createdNow, true);
  assert.equal(created.cwd, cwd);
  assert.deepEqual(created.replay, { cols: 80, rows: 20, steps: [], truncated: false });
  assert.equal(processes.length, 1);
  assert.deepEqual(spawns[0].args, ['-l']);

  processes[0].emitData('abcdef');
  processes[0].emitData('ghijkl');
  const snapshot = manager.create({ ownerId: 7, id: 'terminal:one', cwd, cols: 80, rows: 20 });
  assert.equal(snapshot.replay.steps.filter(step => step.type === 'data').map(step => step.data).join(''), 'efghijkl');
  assert.equal(snapshot.replay.truncated, true);
  assert.equal(snapshot.sequence, 2);
  assert.deepEqual(events.map((event) => event.payload.sequence), [1, 2]);
  assert.equal(events[0].channel, 'pi:terminal-event');
});

test('terminal sessions write, resize, replay and close without exposing handles', () => {
  const { cwd, manager, processes } = fixture();
  manager.create({ ownerId: 7, id: 'terminal:one', cwd, cols: 80, rows: 20 });
  assert.deepEqual(manager.write({ ownerId: 7, id: 'terminal:one', data: 'pwd\r' }), { ok: true });
  assert.deepEqual(manager.resize({ ownerId: 7, id: 'terminal:one', cols: 120, rows: 40 }), { ok: true });
  assert.deepEqual(processes[0].writes, ['pwd\r']);
  assert.deepEqual(processes[0].resizes.at(-1), [120, 40]);

  const reattached = manager.create({ ownerId: 7, id: 'terminal:one', cwd, cols: 90, rows: 30 });
  assert.equal(reattached.createdNow, false);
  assert.deepEqual(processes[0].resizes.at(-1), [90, 30]);
  assert.equal('ptyProcess' in reattached, false);

  manager.close({ ownerId: 7, id: 'terminal:one' });
  assert.equal(processes[0].killed, true);
  assert.deepEqual(manager.snapshot(), []);
});

test('terminal sessions reject cross-window access and enforce the session cap', () => {
  const { cwd, manager } = fixture();
  manager.create({ ownerId: 7, id: 'terminal:one', cwd, cols: 80, rows: 20 });
  assert.throws(
    () => manager.create({ ownerId: 8, id: 'terminal:one', cwd }),
    /不属于当前窗口/,
  );

  const capped = createTerminalSessionManager({
    spawnPty: () => new FakePty(),
    maxSessions: 1,
    cwd,
    platform: 'darwin',
    environment: { SHELL: '/bin/zsh' },
  });
  capped.create({ ownerId: 1, id: 'one', cwd });
  assert.throws(() => capped.create({ ownerId: 1, id: 'two', cwd }), /最多同时打开 1 个终端/);
});

test('reattaching journals intervening geometry without rewriting already returned snapshots', () => {
  const { cwd, manager, processes } = fixture();
  manager.create({ ownerId: 7, id: 'one', cwd, cols: 36, rows: 39 });
  processes[0].emitData('A');
  manager.resize({ ownerId: 7, id: 'one', cols: 55, rows: 33 });
  processes[0].emitData('B');
  const attached = manager.create({ ownerId: 7, id: 'one', cwd: '/ignored-new-cwd', cols: 60, rows: 30 });
  assert.deepEqual(attached.replay, {
    cols: 36, rows: 39, truncated: false,
    steps: [{ type: 'data', data: 'A' }, { type: 'resize', cols: 55, rows: 33 }, { type: 'data', data: 'B' }, { type: 'resize', cols: 60, rows: 30 }],
  });
  assert.equal(attached.cwd, cwd); assert.equal(attached.sequence, 2);
  processes[0].emitData('C');
  assert.equal(attached.replay.steps.length, 4);
  assert.equal('output' in attached, false);
  assert.equal(processes.length, 1);
  manager.closeOwner(7); fs.rmSync(cwd, { recursive: true, force: true });
});

test('closing an owner kills every PTY it owns', () => {
  const { cwd, manager, processes } = fixture();
  manager.create({ ownerId: 7, id: 'terminal:one', cwd });
  manager.create({ ownerId: 7, id: 'terminal:two', cwd });
  manager.closeOwner(7);
  assert.ok(processes.every((processInfo) => processInfo.killed));
  assert.deepEqual(manager.snapshot(), []);
});

test('POSIX terminals use a login shell while Windows and unknown shells do not', () => {
  assert.deepEqual(shellArgsForPlatform('/bin/zsh', 'darwin'), ['-l']);
  assert.deepEqual(shellArgsForPlatform('/opt/homebrew/bin/fish', 'darwin'), ['-l']);
  assert.deepEqual(shellArgsForPlatform('/bin/bash', 'linux'), ['-l']);
  assert.deepEqual(shellArgsForPlatform('/custom/terminal-shell', 'linux'), []);
  assert.deepEqual(shellArgsForPlatform('C:\\Windows\\System32\\cmd.exe', 'win32'), []);
});

test('batched terminal output merges PTY chunks without losing sequence metadata', async () => {
  const events = [];
  const processes = [];
  const manager = createTerminalSessionManager({
    spawnPty: () => {
      const pty = new FakePty();
      processes.push(pty);
      return pty;
    },
    send: (_ownerId, channel, payload) => events.push({ channel, payload }),
    batchOutput: true,
    platform: 'darwin',
    environment: { SHELL: '/bin/zsh' },
  });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-terminal-batch-'));
  manager.create({ ownerId: 3, id: 'batched', cwd, cols: 80, rows: 24 });
  processes[0].emitData('hello ');
  processes[0].emitData('world');
  assert.equal(events.length, 0, 'small chunks stay buffered for one frame');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(events.length, 1);
  assert.equal(events[0].payload.data, 'hello world');
  assert.equal(events[0].payload.sequence, 2);
  assert.equal(events[0].payload.sequenceStart, 1);
  assert.deepEqual(events[0].payload.chunks, [
    { sequence: 1, data: 'hello ' },
    { sequence: 2, data: 'world' },
  ]);
  manager.closeOwner(3);
  fs.rmSync(cwd, { recursive: true, force: true });
});

test('shell integration supports zsh, bash, and fish without modifying user dotfiles', () => {
  const { shellIntegrationSetup } = require('../../electron/main/domains/terminal/shell-integration.cjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-shell-int-'));
  try {
    const zsh = shellIntegrationSetup({ dataDirectory: dataDir, shell: '/bin/zsh', shellArgs: ['-l'], environment: {} });
    assert.ok(zsh.env.ZDOTDIR.startsWith(dataDir));
    assert.ok(fs.existsSync(path.join(zsh.env.ZDOTDIR, 'integration.zsh')));
    assert.deepEqual(zsh.args, ['-l']);

    const bash = shellIntegrationSetup({ dataDirectory: dataDir, shell: '/bin/bash', shellArgs: ['-l', '-i'], environment: {} });
    assert.equal(bash.args[0], '--init-file');
    assert.ok(fs.existsSync(bash.args[1]));
    assert.ok(!bash.args.includes('-l'), 'bash --init-file must strip -l so init script actually runs');
    assert.ok(bash.args.includes('-i'));

    const fish = shellIntegrationSetup({ dataDirectory: dataDir, shell: '/opt/homebrew/bin/fish', shellArgs: ['-l'], environment: {} });
    assert.ok(fish.args.includes('--init-command'));
    assert.ok(fs.existsSync(fish.env.PI_STUDIO_SHELL_INTEGRATION));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('managed zsh fills missing Home and End bindings without replacing user bindings or enabling command markers', {
  skip: !fs.existsSync('/bin/zsh'),
}, () => {
  const { shellIntegrationSetup } = require('../../electron/main/domains/terminal/shell-integration.cjs');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-zsh-keys-'));
  try {
    const userDirectory = path.join(fixture, 'user');
    fs.mkdirSync(userDirectory);
    fs.writeFileSync(path.join(userDirectory, '.zshrc'), "bindkey -e\nbindkey $'\\e[H' end-of-line\n");
    fs.writeFileSync(path.join(userDirectory, '.zlogin'), 'print -r -- "user login $ZDOTDIR"\n');
    const setup = shellIntegrationSetup({
      dataDirectory: fixture, shell: '/bin/zsh', commandTracking: false, environment: { ZDOTDIR: userDirectory },
    });
    const output = execFileSync('/bin/zsh', ['-lic', [
      "bindkey $'\\e[H'", "bindkey $'\\e[F'", "bindkey $'\\eOH'", "bindkey $'\\eOF'",
    ].join('; ')], {
      encoding: 'utf8', timeout: 5000,
      env: { HOME: fixture, PATH: '/usr/bin:/bin', TERM: 'xterm-256color', ...setup.env },
    });
    assert.deepEqual(output.trim().split('\n'), [
      `user login ${userDirectory}`,
      '"^[[H" end-of-line', '"^[[F" end-of-line', '"^[OH" beginning-of-line', '"^[OF" end-of-line',
    ]);
    assert.equal(setup.env.PI_STUDIO_SHELL_INTEGRATION, '');
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('custom terminal env sanitizes keys, blocks reserved vars, and detects available shells', () => {
  const {
    detectAvailableShells,
    normalizeCustomEnv,
    normalizeCustomShellArgs,
  } = require('../../electron/main/domains/terminal/terminal-sessions.cjs');
  const env = normalizeCustomEnv({
    EDITOR: 'vim',
    'BAD-KEY': 'nope',
    PI_STUDIO_TERMINAL: '0',
    ZDOTDIR: '/tmp/hijack',
    LANG: 'zh_CN.UTF-8',
  });
  assert.deepEqual(env, { EDITOR: 'vim', LANG: 'zh_CN.UTF-8' });
  assert.deepEqual(normalizeCustomShellArgs(' -i   --norc '), ['-i', '--norc']);
  const detected = detectAvailableShells('darwin', { SHELL: '/bin/zsh' });
  assert.equal(typeof detected.defaultShell, 'string');
  assert.ok(Array.isArray(detected.shells));
});

test('readWorkspaceScripts parses package.json scripts with lockfile manager detection and Makefile targets', () => {
  const { readWorkspaceScripts } = require('../../electron/main/domains/terminal/workspace-scripts.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-ws-scripts-'));
  try {
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { dev: 'vite', test: 'node --test' },
    }));
    fs.writeFileSync(path.join(dir, 'Makefile'), '.PHONY: build\nbuild:\n\techo build\nlint:\n\techo lint\n');
    const result = readWorkspaceScripts(dir);
    assert.equal(result.packageManager, 'pnpm');
    assert.deepEqual(
      result.scripts.map((item) => ({ name: item.name, command: item.command, source: item.source })),
      [
        { name: 'dev', command: 'pnpm run dev', source: 'package.json' },
        { name: 'test', command: 'pnpm run test', source: 'package.json' },
        { name: 'build', command: 'make build', source: 'Makefile' },
        { name: 'lint', command: 'make lint', source: 'Makefile' },
      ],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('terminal session manager supports live listing, killById, killAll, and dynamic maxSessions', () => {
  const created = [];
  const events = [];
  const manager = createTerminalSessionManager({
    spawnPty: () => {
      const pty = new FakePty();
      pty.pid = 4000 + created.length;
      created.push(pty);
      return pty;
    },
    send: (_ownerId, _channel, payload) => events.push(payload),
    maxSessions: 4,
  });

  assert.equal(manager.getMaxSessions(), 4);
  assert.equal(manager.setMaxSessions(20), 20);
  assert.equal(manager.setMaxSessions(999), 64);
  assert.equal(manager.setMaxSessions(1), 4);

  manager.create({ ownerId: 1, id: 's1', cwd: os.tmpdir() });
  manager.create({ ownerId: 1, id: 's2', cwd: os.tmpdir() });
  const list = manager.listSessions();
  assert.equal(list.length, 2);
  assert.equal(list[0].remote, false);
  assert.equal(list[0].pid, 4000);

  assert.deepEqual(manager.killById('s1'), { ok: true });
  assert.equal(created[0].killed, true);
  assert.equal(manager.listSessions().length, 1);

  assert.deepEqual(manager.killAll(), { ok: true, killed: 1 });
  assert.equal(created[1].killed, true);
  assert.equal(manager.listSessions().length, 0);
});
