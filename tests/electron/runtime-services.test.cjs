const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {
  classifyOwnership,
  createRuntimeServiceScanner,
  descendantsOf,
  parseElapsedSeconds,
  parseLsofListeners,
  parseProcessTable,
  pathWithin,
  processIsAlive,
  redactCommand,
  selectRegisteredWorkspaceScope,
  terminateProcess,
} = require('../../electron/main/domains/runtime-services/service.cjs');

test('lsof listener parsing handles localhost, wildcard and IPv6 listeners', () => {
  const listeners = parseLsofListeners([
    'p100',
    'cnode',
    'f18',
    'PTCP',
    'n127.0.0.1:3000',
    'f19',
    'PTCP',
    'n[::1]:3001',
    'f20',
    'PTCP',
    'n127.0.0.1:4000',
    'f21',
    'PTCP',
    'n*:4000',
    'f22',
    'PTCP',
    'n*:4000',
  ].join('\n'));
  assert.deepEqual(
    listeners.map(({ port, host, scope }) => ({ port, host, scope })),
    [
      { port: 3000, host: '127.0.0.1', scope: 'local' },
      { port: 3001, host: '::1', scope: 'local' },
      { port: 4000, host: '0.0.0.0', scope: 'all' },
    ],
  );
});

test('process table parsing retains lineage, elapsed time and redacts credentials', () => {
  const parsed = parseProcessTable([
    '100 1 501 01:02:03 /Applications/Pi Studio --token=secret-value',
    '200 100 501 2-01:00:04 node server.js --api-key abc123',
    'not a process row',
  ].join('\n'), 10_000_000);
  assert.equal(parseElapsedSeconds('2-01:00:04'), 176_404);
  assert.equal(parsed.get(100).ppid, 1);
  assert.equal(parsed.get(100).uid, 501);
  assert.equal(parsed.get(100).elapsedSeconds, 3_723);
  assert.doesNotMatch(parsed.get(100).command, /secret-value/);
  assert.doesNotMatch(parsed.get(200).command, /abc123/);
  assert.match(parsed.get(200).command, /\[redacted]/);
  assert.ok(parsed.get(200).startedAt < 10_000_000);
});

test('descendant and path ownership avoid prefix false positives', () => {
  const processes = new Map([
    [100, { pid: 100, ppid: 1 }],
    [200, { pid: 200, ppid: 100 }],
    [201, { pid: 201, ppid: 200 }],
  ]);
  const descendants = descendantsOf(100, processes);
  assert.deepEqual([...descendants].sort((a, b) => a - b), [200, 201]);
  assert.equal(pathWithin('/workspace/project/server', '/workspace/project'), true);
  assert.equal(pathWithin('/workspace/project-other', '/workspace/project'), false);
  assert.deepEqual(classifyOwnership({
    pid: 201,
    processInfo: processes.get(201),
    processCwd: '/workspace/project/server',
    descendantPids: descendants,
    roots: ['/workspace/project'],
    studioPid: 100,
  }), {
    kind: 'agent',
    evidence: ['Studio 子进程', '当前工作区'],
  });
});

test('service ownership roots must match a Studio-registered workspace', () => {
  assert.deepEqual(selectRegisteredWorkspaceScope(
    ['/workspace/project', '/workspace/project/child', '/workspace/unregistered'],
    ['/workspace/project', '/workspace/other'],
  ), { roots: ['/workspace/project'], registeredWorkspaceCount: 2 });
});

test('scanner distinguishes task-owned listeners and marks newly observed ports', async () => {
  const workspace = path.resolve('/workspace/project');
  let listenerOutput = [
    'p200',
    'cnode',
    'n127.0.0.1:3000',
    'p100',
    'cElectron',
    'n127.0.0.1:2999',
    'p300',
    'cOtherApp',
    'n*:9000',
  ].join('\n');
  const execute = async (file, args) => {
    if (file === 'lsof' && args.includes('-FpcPn')) return listenerOutput;
    if (file === 'ps') {
      return [
        '100 1 501 10:00 /Applications/Pi Studio',
        '200 100 501 00:30 node server.js',
        '300 1 501 01:00 OtherApp',
      ].join('\n');
    }
    if (file === 'lsof' && args.includes('-d')) {
      return `p200\nfcwd\nn${workspace}/server\np300\nfcwd\nn/Applications/OtherApp`;
    }
    throw new Error(`unexpected command: ${file} ${args.join(' ')}`);
  };
  let now = 1_000_000;
  const terminated = [];
  const scanner = createRuntimeServiceScanner({
    execute,
    platform: 'darwin',
    processId: 100,
    userId: 501,
    now: () => now,
    stopProcess: async (pid) => {
      terminated.push(pid);
      return { forced: false };
    },
  });

  const first = await scanner.scan({ cwd: workspace });
  assert.equal(first.summary.total, 3);
  assert.equal(first.summary.related, 1);
  assert.equal(first.summary.agent, 1);
  assert.equal(first.summary.other, 1);
  assert.equal(first.services[0].ownership, 'agent');
  assert.equal(first.services[0].isNew, false);
  assert.equal(first.services[0].url, 'http://127.0.0.1:3000');
  assert.deepEqual(
    await scanner.stop({ pid: 200, port: 3000, startedAt: first.services[0].startedAt }),
    { ok: true, pid: 200, port: 3000, affectedPorts: [3000], forced: false },
  );
  assert.deepEqual(terminated, [200]);
  await assert.rejects(
    scanner.stop({ cwd: workspace, pid: 100, port: 2999 }),
    /不能终止 Studio 主进程/,
  );

  now += 2_500;
  listenerOutput = [
    'p200',
    'cnode',
    'n127.0.0.1:3000',
    'p201',
    'cnode',
    'n127.0.0.1:3001',
    'p100',
    'cElectron',
    'n127.0.0.1:2999',
    'p300',
    'cOtherApp',
    'n*:9000',
  ].join('\n');
  const second = await scanner.scan({ cwd: workspace });
  const newService = second.services.find((service) => service.port === 3001);
  assert.equal(newService.isNew, true);
  assert.equal(second.summary.total, 4);
});

test('redactCommand removes common shell and API credentials', () => {
  const command = redactCommand(
    'node app.js --token=plain-token --password hunter2 ghp_abcdefghijk sk-livevalue123',
  );
  assert.doesNotMatch(command, /plain-token|hunter2|ghp_abcdefghijk|sk-livevalue123/);
  assert.match(command, /\[redacted]/);
});

test('scan includes late listeners, PIDs and registered workspaces', async () => {
  const pids = Array.from({ length: 136 }, (_, i) => 1000 + i);
  const roots = Array.from({ length: 19 }, (_, i) => '/work/project-' + i);
  const lastRoot = roots.at(-1);
  const batches = [];
  const scanner = createRuntimeServiceScanner({
    platform: 'darwin', processId: 10, userId: 501,
    execute: async (command, args) => {
      if (command === 'ps') return pids.map(pid => pid + ' 1 501 00:30 server').join('\n');
      if (!args.includes('-d')) return pids.map(pid => `p${pid}\nn*:${pid}`).join('\n');
      const batch = args[args.indexOf('-p') + 1].split(',').map(Number);
      batches.push(batch);
      const stdout = batch.map(pid => `p${pid}\nn${pid === pids.at(-1) ? lastRoot : '/tmp'}`).join('\n');
      throw Object.assign(new Error('partial lsof result'), { code: 1, stdout });
    },
  });
  const snapshot = await scanner.scan(selectRegisteredWorkspaceScope(roots, roots));
  assert.equal(snapshot.summary.total, pids.length);
  assert.equal(snapshot.summary.workspace, 1);
  assert.equal(snapshot.services[0].pid, pids.at(-1));
  assert.deepEqual(snapshot.coverage, {
    totalWorkspaces: 19, scannedWorkspaces: 19, totalPids: 136, unreadablePidCwds: 0,
  });
  assert.deepEqual(batches.flat(), pids);
  assert.ok(batches.every(batch => batch.length <= 80));
});

test('stop checks the entire subtree, reports child ports and forces surviving helpers only', async () => {
  const processes = ['100 1 501 02:00 studio', '200 100 501 01:00 server',
    '201 200 501 00:50 worker', '202 201 501 00:40 helper', '203 201 501 00:35 helper'];
  const signals = [];
  const alive = new Set([200, 201, 202, 203]);
  const scanner = createRuntimeServiceScanner({
    platform: 'darwin', processId: 100, userId: 501, now: () => 100_000,
    execute: async (command, args) => {
      if (command === 'lsof') return 'p200\nn*:6000\np201\nn*:6001\np300\nn*:7000';
      if (args.includes('pid=,uid=,etime=,stat=')) {
        return '202 501 00:40 S\n203 501 00:01 S'; // PID 203 was reused.
      }
      return processes.join('\n');
    },
    stopProcess: (pid, options) => terminateProcess(pid, {
      ...options, wait: async () => {}, isAlive: target => alive.has(target),
      killProcess: (target, signal) => {
        signals.push([target, signal]);
        if (target <= 201 || signal === 'SIGKILL') alive.delete(target);
      },
    }),
  });
  const target = { pid: 200, port: 6000, startedAt: 40_000 };
  processes.push('204 202 0 00:01 other-user-child');
  await assert.rejects(scanner.stop(target), /子进程 PID 204/);
  assert.deepEqual(signals, []);
  processes.pop();
  const result = await scanner.stop(target);
  assert.deepEqual(result.affectedPorts, [6000, 6001]);
  assert.equal(result.forced, true);
  assert.deepEqual(signals, [[203, 'SIGTERM'], [202, 'SIGTERM'], [201, 'SIGTERM'],
    [200, 'SIGTERM'], [202, 'SIGKILL']]);
});

test('Windows termination passes the selected PID and tree flag to taskkill', async () => {
  const calls = [];
  await terminateProcess(321, { platform: 'win32', execute: async (...args) => calls.push(args) });
  assert.deepEqual(calls, [['taskkill', ['/PID', '321', '/T', '/F']]]);
});

test('a slow listener scan does not change the process identity used for stop', async () => {
  let now = 100_000;
  const scanner = createRuntimeServiceScanner({
    platform: 'darwin', processId: 100, userId: 501, now: () => now,
    async execute(command, args) {
      if (command === 'ps') return '200 1 501 00:30 server';
      if (args.includes('-d')) return '';
      await new Promise(resolve => setImmediate(resolve));
      now += 3_000;
      return 'p200\nn127.0.0.1:6000';
    },
  });
  const { services } = await scanner.scan();
  assert.equal(services[0].startedAt, 70_000);
});

test('stop waits for a signalled child that takes more than one poll to exit', async () => {
  let childAlive = true;
  let forced = false;
  let pollsAfterKill = 0;
  const result = await terminateProcess(200, {
    platform: 'linux', descendantPids: [201],
    killProcess(pid, signal) {
      if (pid === 201 && signal === 'SIGKILL') forced = true;
    },
    isAlive: pid => pid === 201 && childAlive,
    async wait() {
      if (forced && ++pollsAfterKill === 3) childAlive = false;
    },
  });
  assert.equal(result.forced, true);
  assert.equal(childAlive, false);
});

test('local services can be stopped without granting control over system, other-user or Studio helper processes', async () => {
  let output = [
    '50 1 501 20:00 terminal',
    '100 50 501 10:00 /Applications/Pi Studio',
    '200 100 501 01:00 Electron --type=renderer',
    '300 1 501 01:00 node local-server.js',
    '400 1 502 01:00 node other-user.js',
    '500 1 0 01:00 system-service',
  ].join('\n');
  const stopped = [];
  const scanner = createRuntimeServiceScanner({
    processId: 100,
    userId: 501,
    platform: 'darwin',
    now: () => 1_000_000,
    execute: async (file, args) => {
      if (file === 'ps') return output;
      if (args.includes('-d')) return '';
      return [50, 100, 200, 300, 400, 500, 600].map((pid) => `p${pid}\ncnode\nn127.0.0.1:${pid + 3000}`).join('\n');
    },
    stopProcess: async (pid) => { stopped.push(pid); },
  });
  const snapshot = await scanner.scan();
  for (const service of snapshot.services) {
    assert.equal(service.canStop, service.pid === 300);
    if (service.pid !== 300) {
      assert.ok(service.stopBlockedReason);
      await assert.rejects(scanner.stop({ pid: service.pid, port: service.port, startedAt: service.startedAt ?? 0 }));
    }
  }
  const local = snapshot.services.find((service) => service.pid === 300);
  assert.equal(local.ownership, 'other');
  await scanner.stop(local);
  assert.deepEqual(stopped, [300]);
  await assert.rejects(scanner.stop({ pid: 300, port: 3300 }), /身份已过期/);
  output = output.replace('300 1 501 01:00', '300 1 501 00:01');
  await assert.rejects(scanner.stop(local), /监听进程已经变化/);
  assert.deepEqual(stopped, [300], 'a recycled PID must not be stopped');
});

test('terminateProcess uses a bounded graceful stop before forcing the process', async () => {
  let alive = true;
  const signals = [];
  const graceful = await terminateProcess(42, {
    platform: 'linux',
    killProcess: (_pid, signal) => {
      signals.push(signal);
      if (signal === 'SIGTERM') alive = false;
    },
    isAlive: () => alive,
    wait: async () => {},
  });
  assert.deepEqual(graceful, { forced: false });
  assert.deepEqual(signals, ['SIGTERM']);

  alive = true;
  signals.length = 0;
  const forced = await terminateProcess(43, {
    platform: 'linux',
    killProcess: (_pid, signal) => {
      signals.push(signal);
      if (signal === 'SIGKILL') alive = false;
    },
    isAlive: () => alive,
    wait: async () => {},
  });
  assert.deepEqual(forced, { forced: true });
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

test('processIsAlive distinguishes gone processes from inaccessible processes', () => {
  assert.equal(processIsAlive(42, () => {}), true);
  assert.equal(processIsAlive(42, () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); }), true);
  assert.equal(processIsAlive(42, () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); }), false);
});

test('darwin lsof avoids blocking kernel mount stats, coalesces concurrent scans, and degrades cleanly on timeout', async () => {
  const lsofCalls = [];
  let shouldTimeout = false;
  let now = 200_000;
  const scanner = createRuntimeServiceScanner({
    platform: 'darwin',
    processId: 100,
    userId: 501,
    now: () => now,
    async execute(command, args) {
      if (command === 'lsof') {
        lsofCalls.push(args);
        if (args.includes('-d')) return 'p200\nfcwd\nn/workspace/app\n';
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (shouldTimeout) {
          throw Object.assign(new Error('Command failed: lsof'), { killed: true, signal: 'SIGTERM' });
        }
        return 'p200\ncnode\nn127.0.0.1:5180\n';
      }
      if (command === 'ps') return '100 1 501 05:00 studio\n200 100 501 00:30 node vite\n';
      throw new Error(`unexpected ${command}`);
    },
  });

  const [a, b] = await Promise.all([
    scanner.scan({ cwd: '/workspace/app' }),
    scanner.scan({ cwd: '/workspace/app' }),
  ]);
  const listenerCalls = lsofCalls.filter((args) => args.includes('-FpcPn'));
  const cwdCalls = lsofCalls.filter((args) => args.includes('-d'));
  assert.equal(listenerCalls.length, 1, 'concurrent scans share one lsof discovery subprocess');
  assert.equal(cwdCalls.length, 1, 'concurrent scans share the directory lookup too');
  assert.ok(listenerCalls[0].includes('-b') && listenerCalls[0].includes('-w'));
  assert.ok(cwdCalls[0].includes('-b') && cwdCalls[0].includes('-w'));
  assert.equal(a.services.length, 1);
  assert.equal(b.services.length, 1);

  shouldTimeout = true;
  now += 5_000;
  const degraded = await scanner.scan({ cwd: '/workspace/app' });
  assert.equal(degraded.supported, true);
  assert.equal(degraded.services.length, 1, 'timeout retains last observed listeners instead of failing IPC');
  assert.match(degraded.warning, /超时/);
  await assert.rejects(
    scanner.stop({ pid: 200, port: 5180, startedAt: a.services[0].startedAt }),
    /本地端口扫描超时/,
  );
});

test('recent inventory is shared across workspaces, and manual refresh bypasses it', async () => {
  let now = 200_000;
  const commands = [];
  let failListenerScan = false;
  const scanner = createRuntimeServiceScanner({
    platform: 'darwin', processId: 100, userId: 501, now: () => now,
    async execute(file, args) {
      commands.push([file, args]);
      if (file === 'ps') return '100 1 501 05:00 studio\n200 1 501 00:30 node vite\n';
      if (args.includes('-d')) return 'p200\nn/workspace/A\n';
      if (failListenerScan) throw Object.assign(new Error('lsof timeout'), { code: 'ETIMEDOUT' });
      return 'p200\ncnode\nn127.0.0.1:5180\n';
    },
  });
  const scopeA = { cwd: '/workspace/A', mode: 'summary' };
  const scopeB = { cwd: '/workspace/B', mode: 'summary' };
  const a = await scanner.scan(scopeA);
  assert.equal(a.summary.related, 1);
  const initialCommands = commands.length;
  now += 4_000;
  const b = await scanner.scan(scopeB);
  assert.equal(b.summary.related, 0);
  assert.equal(b.scannedAt, a.scannedAt);
  assert.equal(commands.length, initialCommands);

  failListenerScan = true;
  const degraded = await scanner.scan({ ...scopeB, mode: 'refresh' });
  assert.ok(commands.length > initialCommands);
  assert.match(degraded.warning, /超时/);
  assert.equal(degraded.summary.related, 0, 'timeout still projects the requested workspace');
  assert.equal(degraded.scannedAt, a.scannedAt);

  failListenerScan = false;
  now += 15_000;
  const newer = await scanner.scan(scopeA);
  assert.equal(newer.scannedAt, now);
  assert.equal(newer.summary.related, 1);
});

test('stopping a service invalidates the cached inventory and any scan that started earlier', async () => {
  const listener = 'p200\ncnode\nn127.0.0.1:5180\n';
  let running = true;
  let pendingListenerRead;
  const scanner = createRuntimeServiceScanner({
    platform: 'darwin', processId: 100, userId: 501, now: () => 200_000,
    async execute(file, args) {
      if (file === 'ps') return '100 1 501 05:00 studio\n200 1 501 00:30 node vite\n';
      if (args.includes('-d')) return 'p200\nn/workspace/A\n';
      if (pendingListenerRead) {
        const pending = pendingListenerRead;
        pendingListenerRead = null;
        return pending;
      }
      return running ? listener : '';
    },
    async stopProcess() { running = false; },
  });
  const { services: [service] } = await scanner.scan();
  let finishOldRead;
  pendingListenerRead = new Promise(resolve => { finishOldRead = resolve; });
  const oldScan = scanner.scan({ mode: 'refresh' });
  await scanner.stop(service);
  const afterStop = await scanner.scan({ mode: 'summary' });
  assert.equal(afterStop.summary.total, 0);
  finishOldRead(listener);
  await oldScan;
  assert.equal((await scanner.scan({ mode: 'summary' })).summary.total, 0);
});
