const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createRemoteHostStore } = require('../../electron/main/domains/remote-hosts/host-store.cjs');
const {
  LEGAL_PLACEMENT_TRANSITIONS,
  assertLegalPlacementTransition,
  assertMutateFence,
  createPlacementStore,
} = require('../../electron/main/domains/remote-hosts/placement-state-machine.cjs');
const {
  FIXED_TMUX_WAKE_LITERAL,
  buildDeliverInboxCommand,
  createRemotePlacementsService,
} = require('../../electron/main/domains/remote-hosts/remote-reconciler.cjs');

function makeTempDir(prefix = 'pi-remote-p3-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTestEnv(dir) {
  const studioDb = createStudioDatabase(path.join(dir, 'studio.db'));
  const encryptAsync = async (plaintext) => ({ mode: 'mock', v: plaintext });
  const decryptAsync = async (env) => env?.v;
  const hostStore = createRemoteHostStore({ database: studioDb, encryptAsync, decryptAsync });
  return { studioDb, hostStore };
}

/**
 * Execute remote shell scripts locally via POSIX `/bin/sh` with inherited env
 * (including a sentinel PI_AGENT_LAUNCH_TOKEN to prove the wrapper strips it!).
 */
function localShExec(_client, command, { timeoutMs = 8_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', command], {
      env: { ...process.env, PI_AGENT_LAUNCH_TOKEN: 'MUST_BE_STRIPPED_BEFORE_EXEC' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* noop */ }
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, truncated: false, stdout, stderr });
    });
  });
}

test('LEGAL_PLACEMENT_TRANSITIONS rejects illegal transitions and locks terminal states', () => {
  assert.doesNotThrow(() => assertLegalPlacementTransition('reserved', 'dispatching'));
  assert.doesNotThrow(() => assertLegalPlacementTransition('dispatching', 'start_unknown'));
  assert.doesNotThrow(() => assertLegalPlacementTransition('start_unknown', 'abandoned'));
  assert.doesNotThrow(() => assertLegalPlacementTransition('running', 'fenced'));

  assert.throws(() => assertLegalPlacementTransition('reserved', 'running'), /非法状态迁移/);
  assert.throws(() => assertLegalPlacementTransition('abandoned', 'running'), /非法状态迁移/);
  assert.throws(() => assertLegalPlacementTransition('fenced', 'running'), /非法状态迁移/);
  assert.throws(() => assertLegalPlacementTransition('exited', 'failed'), /非法状态迁移/);
  assert.deepEqual(LEGAL_PLACEMENT_TRANSITIONS.abandoned, []);
  assert.deepEqual(LEGAL_PLACEMENT_TRANSITIONS.fenced, []);
});

test('Mutating fence is Fail-Closed (rejects missing/unknown hostBootId, revision mismatch, readyOnly != true)', () => {
  const hostRecord = { id: 'h1', hostRevision: 3 };
  assert.doesNotThrow(() => assertMutateFence({
    hostRecord,
    hostRevision: 3,
    expectedHostBootId: 'EF817FFB-A1BC-44A9-9DCF-404465CD1365',
    ownerGeneration: 1,
    readyOnly: true,
  }));

  assert.throws(
    () => assertMutateFence({ hostRecord, hostRevision: 3, expectedHostBootId: 'unknown', ownerGeneration: 1, readyOnly: true }),
    /hostBootId/,
  );
  assert.throws(
    () => assertMutateFence({ hostRecord, hostRevision: 2, expectedHostBootId: 'boot-1', ownerGeneration: 1, readyOnly: true }),
    /hostRevision/,
  );
  assert.throws(
    () => assertMutateFence({ hostRecord, hostRevision: 3, expectedHostBootId: 'boot-1', ownerGeneration: 1, readyOnly: false }),
    /readyOnly/,
  );
});

test('Hard guardrails: nesting depth <= 4, circuit breaker at 3 consecutive failures, WAL-First crash recovery, idempotent messages', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, hostStore } = makeTestEnv(dir);
  t.after(() => studioDb.close());
  const store = createPlacementStore({ database: studioDb, homeInstanceId: 'home-a' });
  const host = await hostStore.saveHost({ name: 'h1', host: '10.0.0.1', username: 'u', authMethod: 'agent' });

  // Nesting depth cap = 4 (depths 0,1,2,3,4 allowed; depth 5 rejected)
  let parentId = null;
  for (let d = 0; d <= 4; d += 1) {
    const task = store.createTask({ title: `depth-${d}`, parentTaskId: parentId });
    parentId = task.id;
  }
  assert.throws(
    () => store.createTask({ title: 'depth-5', parentTaskId: parentId }),
    /嵌套深度/,
  );

  // Circuit breaker trips at 3 consecutive failures; launch token never stored in plaintext
  const rootTask = store.createTask({ title: 'flaky-task' });
  for (let i = 0; i < 3; i += 1) {
    const { placement, launchToken } = store.reservePlacement({
      taskId: rootTask.id,
      hostId: host.id,
      hostRevision: 1,
      ownerGeneration: 1,
      hostBootId: 'boot-uuid-1',
    });
    const rawRow = studioDb.db.prepare('SELECT launch_token_sha256 FROM weave_remote_placements WHERE request_key = ?').get(placement.requestKey);
    assert.notEqual(rawRow.launch_token_sha256, launchToken);
    assert.equal(rawRow.launch_token_sha256.length, 64);
    store.transitionPlacement(placement.requestKey, 'failed', { neverSentAt: Date.now() });
  }
  assert.throws(
    () => store.reservePlacement({
      taskId: rootTask.id,
      hostId: host.id,
      hostRevision: 1,
      ownerGeneration: 1,
      hostBootId: 'boot-uuid-1',
    }),
    /熔断护栏/,
  );

  // WAL-First crash recovery transitions in-flight placements to unknown states
  const task2 = store.createTask({ title: 'crash-recovery-task' });
  const r1 = store.reservePlacement({ taskId: task2.id, hostId: host.id, hostRevision: 1, ownerGeneration: 1, hostBootId: 'b1' });
  const r2 = store.reservePlacement({ taskId: task2.id, hostId: host.id, hostRevision: 1, ownerGeneration: 1, hostBootId: 'b1' });
  store.transitionPlacement(r2.placement.requestKey, 'dispatching', { dispatchStartedAt: Date.now() });
  const r3 = store.reservePlacement({ taskId: task2.id, hostId: host.id, hostRevision: 1, ownerGeneration: 1, hostBootId: 'b1' });
  store.transitionPlacement(r3.placement.requestKey, 'dispatching', { dispatchStartedAt: Date.now() });
  store.transitionPlacement(r3.placement.requestKey, 'accepted', { acceptedAt: Date.now() });
  store.transitionPlacement(r3.placement.requestKey, 'stopping');

  const recovered = store.recoverInFlightOnStartup();
  assert.equal(recovered.length, 3);
  assert.equal(store.getPlacement(r1.placement.requestKey).state, 'start_unknown');
  assert.equal(store.getPlacement(r2.placement.requestKey).state, 'start_unknown');
  assert.equal(store.getPlacement(r3.placement.requestKey).state, 'stop_unknown');

  // Idempotent messages keyed by UNIQUE(request_key, seq)
  const m1 = store.enqueueMessage({ requestKey: r1.placement.requestKey, seq: 1, payload: { body: 'first' } });
  const m1Dup = store.enqueueMessage({ requestKey: r1.placement.requestKey, seq: 1, payload: { body: 'dup' } });
  assert.equal(m1.inserted, true);
  assert.equal(m1Dup.inserted, false);
  assert.equal(store.listMessages(r1.placement.requestKey).length, 1);
});

test('Real POSIX execution: atomic slot + meta before exec + token stripping + forged status.json ignored + ownerGeneration takeover fences old Home', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runsBase = path.join(dir, 'remote-pi-studio');
  const { studioDb, hostStore } = makeTestEnv(dir);
  t.after(() => studioDb.close());

  const host = await hostStore.saveHost({
    name: 'posix-sim-host',
    host: '127.0.0.1',
    username: 'tester',
    authMethod: 'agent',
    defaultWorkdir: dir,
  });

  const dummyConnect = async () => ({ client: {}, dispose: () => {} });
  const homeA = createRemotePlacementsService({
    database: studioDb,
    hostStore,
    connectHost: dummyConnect,
    execFn: localShExec,
    homeInstanceId: 'home-A',
    runsBaseDir: runsBase,
  });

  // Launch a real short-lived subprocess that prints PI_AGENT_LAUNCH_TOKEN and sleeps 0.9s
  const envProbeFile = path.join(dir, 'token-check.txt');
  const launched = await homeA.launchPlacement({
    hostId: host.id,
    taskTitle: 'real-posix-worker',
    driver: 'custom',
    workdir: dir,
    command: `printf "TOKEN=[%s]\\n" "\${PI_AGENT_LAUNCH_TOKEN:-STRIPPED}" > "${envProbeFile}"; sleep 0.9`,
  });
  assert.equal(launched.ok, true, launched.message);
  assert.equal(launched.placement.state, 'accepted');
  assert.ok(launched.placement.agentPid > 0);

  const runDir = path.join(runsBase, 'runs', launched.placement.requestKey);
  assert.equal(fs.existsSync(path.join(runDir, 'slot')), true);
  assert.equal(fs.existsSync(path.join(runDir, 'meta.json')), true);

  // Wait briefly for child to write envProbeFile -> verify PI_AGENT_LAUNCH_TOKEN was stripped!
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(fs.readFileSync(envProbeFile, 'utf8').trim(), 'TOKEN=[STRIPPED]');

  // Forge a fake status.json claiming exitCode=0 while OS process is STILL ALIVE!
  fs.writeFileSync(path.join(runDir, 'status.json'), JSON.stringify({ exitCode: 0, finishedAt: 123 }));
  const whileAlive = await homeA.reconcilePlacement(launched.placement.requestKey);
  assert.equal(whileAlive.ok, true);
  assert.equal(whileAlive.placement.state, 'running');
  assert.equal(whileAlive.placement.advisoryConflict, true); // OS truth beat forged status.json!

  // Deliver inbox message -> written to inbox/0001.json (never interpolated into tmux)
  const inboxCmd = buildDeliverInboxCommand({
    requestKey: launched.placement.requestKey,
    seq: 1,
    payloadJson: JSON.stringify({ body: '$(rm -rf /)' }),
    expectedOwnerGen: 1,
    tmuxSession: 'agent_1',
    runsBaseDir: runsBase,
  });
  assert.ok(inboxCmd.includes(`tmux send-keys -t 'agent_1' '${FIXED_TMUX_WAKE_LITERAL}' Enter`));
  const delivered = await homeA.sendInboxMessage({
    requestKey: launched.placement.requestKey,
    body: 'please wrap up',
  });
  assert.equal(delivered.ok, true);
  assert.equal(delivered.delivered, true);
  assert.equal(fs.existsSync(path.join(runDir, 'inbox', '0001.json')), true);

  // Wait for subprocess to finish naturally -> reconcile now sees OS dead -> exited!
  await new Promise((r) => setTimeout(r, 1100));
  const afterExit = await homeA.reconcilePlacement(launched.placement.requestKey);
  assert.equal(afterExit.ok, true);
  assert.equal(afterExit.placement.state, 'exited');
  assert.equal(afterExit.placement.exitCodeHint, 0);

  // Test pre-Phase-3 rule: slot won (`started`) with dead wrapper & NO meta.json stays start_unknown (manual adjudication only!)
  const taskNoMeta = homeA.store.createTask({ title: 'missing-meta-case' });
  const rNoMeta = homeA.store.reservePlacement({
    taskId: taskNoMeta.id,
    hostId: host.id,
    hostRevision: host.hostRevision,
    ownerGeneration: 1,
    hostBootId: launched.placement.hostBootId,
  });
  homeA.store.transitionPlacement(rNoMeta.placement.requestKey, 'start_unknown');
  const noMetaDir = path.join(runsBase, 'runs', rNoMeta.placement.requestKey);
  fs.mkdirSync(noMetaDir, { recursive: true });
  fs.writeFileSync(path.join(noMetaDir, 'slot'), 'started 999999 oldstart boot 1\n');

  const recNoMeta = await homeA.reconcilePlacement(rNoMeta.placement.requestKey);
  assert.equal(recNoMeta.ok, true);
  assert.equal(recNoMeta.placement.state, 'start_unknown'); // NEVER auto-failed!

  // Manual adjudication marks abandoned (independent terminal state)
  const adj = homeA.adjudicatePlacement({
    requestKey: rNoMeta.placement.requestKey,
    decision: 'abandon',
    note: 'verified manually',
  });
  assert.equal(adj.ok, true);
  assert.equal(adj.placement.state, 'abandoned');

  // Test cancelled slot win on never-started start_unknown -> transitions cleanly to failed
  const taskNeverStarted = homeA.store.createTask({ title: 'never-started-case' });
  const rNever = homeA.store.reservePlacement({
    taskId: taskNeverStarted.id,
    hostId: host.id,
    hostRevision: host.hostRevision,
    ownerGeneration: 1,
    hostBootId: launched.placement.hostBootId,
  });
  homeA.store.transitionPlacement(rNever.placement.requestKey, 'start_unknown');
  const recNever = await homeA.reconcilePlacement(rNever.placement.requestKey);
  assert.equal(recNever.ok, true);
  assert.equal(recNever.placement.state, 'failed');
  assert.ok(fs.readFileSync(path.join(runsBase, 'runs', rNever.placement.requestKey, 'slot'), 'utf8').startsWith('cancelled '));

  // Second Home force-takeover bumps ownerGeneration -> old Home's in-flight placement becomes fenced!
  const taskFenced = homeA.store.createTask({ title: 'fenced-by-takeover' });
  const rFenced = homeA.store.reservePlacement({
    taskId: taskFenced.id,
    hostId: host.id,
    hostRevision: host.hostRevision,
    ownerGeneration: 1,
    hostBootId: launched.placement.hostBootId,
  });
  homeA.store.transitionPlacement(rFenced.placement.requestKey, 'start_unknown');

  const homeB = createRemotePlacementsService({
    database: studioDb,
    hostStore,
    connectHost: dummyConnect,
    execFn: localShExec,
    homeInstanceId: 'home-B',
    runsBaseDir: runsBase,
  });
  // Without forceTakeover -> rejected with OWNER_FENCED
  const blockedB = await homeB.launchPlacement({
    hostId: host.id,
    taskTitle: 'home-b-blocked',
    driver: 'custom',
    command: 'true',
    forceTakeover: false,
  });
  assert.equal(blockedB.ok, false);
  assert.equal(blockedB.code, 'OWNER_FENCED');

  // With forceTakeover -> ownerGeneration becomes 2
  const takenB = await homeB.launchPlacement({
    hostId: host.id,
    taskTitle: 'home-b-takeover',
    driver: 'custom',
    command: 'true',
    forceTakeover: true,
  });
  assert.equal(takenB.ok, true);
  assert.equal(takenB.placement.ownerGeneration, 2);

  // Old Home A reconciling its ownerGen=1 placement immediately sees ownerGen=2 -> fenced!
  const fencedCheck = await homeA.reconcilePlacement(rFenced.placement.requestKey);
  assert.equal(fencedCheck.ok, true);
  assert.equal(fencedCheck.placement.state, 'fenced');
});

test('Phase 3 logs reader, worktree stale-base > 20 guardrail with allowStaleBase override, and owner-fenced GC', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runsBase = path.join(dir, 'remote-pi-studio');
  const { studioDb, hostStore } = makeTestEnv(dir);
  t.after(() => studioDb.close());

  const host = await hostStore.saveHost({
    name: 'gc-and-log-host',
    host: '127.0.0.1',
    username: 'tester',
    authMethod: 'agent',
    defaultWorkdir: dir,
  });

  // Simulate stale-base check returning 25 commits behind upstream
  let simulateStale = true;
  const execWithStaleSim = async (client, command, opts) => {
    if (simulateStale && command.includes('__PI_BEHIND__=')) {
      return { code: 0, timedOut: false, truncated: false, stdout: '__PI_BEHIND__=25\n', stderr: '' };
    }
    return localShExec(client, command, opts);
  };

  const service = createRemotePlacementsService({
    database: studioDb,
    hostStore,
    connectHost: async () => ({ client: {}, dispose: () => {} }),
    execFn: execWithStaleSim,
    homeInstanceId: 'home-gc',
    runsBaseDir: runsBase,
  });

  // 1) Stale worktree (>20 commits behind) rejected by default
  const rejected = await service.launchPlacement({
    hostId: host.id,
    taskTitle: 'stale-blocked',
    driver: 'custom',
    workdir: dir,
    command: 'echo hi',
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'WORKTREE_STALE_BASE');
  assert.equal(rejected.behindCount, 25);

  // 2) Explicit allowStaleBase: true overrides and launches
  simulateStale = false;
  const launched = await service.launchPlacement({
    hostId: host.id,
    taskTitle: 'log-and-gc',
    driver: 'custom',
    workdir: dir,
    command: 'printf "hello-from-stdout\\n"; printf "warn-from-stderr\\n" >&2',
    allowStaleBase: true,
  });
  assert.equal(launched.ok, true);

  await new Promise((r) => setTimeout(r, 250));
  const logs = await service.readPlacementLogs(launched.placement.requestKey);
  assert.equal(logs.ok, true);
  assert.equal(logs.source, 'log-files');
  assert.ok(logs.stdout.includes('hello-from-stdout'));
  assert.ok(logs.stderr.includes('warn-from-stderr'));

  // 3) GC rejected while placement is non-terminal (`accepted`)
  const gcTooEarly = await service.cleanupPlacementRemoteDir(launched.placement.requestKey);
  assert.equal(gcTooEarly.ok, false);
  assert.equal(gcTooEarly.code, 'ILLEGAL_TRANSITION');

  // Reconcile to terminal (`exited`) -> GC cleans remote runs/<request_key>/ safely
  const rec = await service.reconcilePlacement(launched.placement.requestKey);
  assert.equal(rec.ok, true);
  assert.equal(rec.placement.state, 'exited');

  const runDir = path.join(runsBase, 'runs', launched.placement.requestKey);
  assert.equal(fs.existsSync(runDir), true);
  const gcOk = await service.cleanupPlacementRemoteDir(launched.placement.requestKey);
  assert.equal(gcOk.ok, true);
  assert.equal(fs.existsSync(runDir), false);
});

test('remote agent round trip uses POSIX placement, private command metadata and complete CLI output', async t => {
  const { executeRemoteHostTask } = require('../../electron/main/domains/team/engines/adapters/remote-adapter.cjs');
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { studioDb, hostStore } = makeTestEnv(dir);
  t.after(() => studioDb.close());
  const host = await hostStore.saveHost({
    name: 'simulator', host: '127.0.0.1', username: 'tester', authMethod: 'agent', defaultWorkdir: dir,
  });
  const service = createRemotePlacementsService({
    database: studioDb, hostStore, connectHost: async () => ({ client: {}, dispose() {} }),
    execFn: localShExec, homeInstanceId: 'test', runsBaseDir: path.join(dir, 'runs-root'),
  });
  const binaryPath = path.join(dir, 'mock cli');
  fs.writeFileSync(binaryPath, `#!/usr/bin/env node
const emit = obj => console.log(JSON.stringify(obj));
emit({ type: 'thread.started', thread_id: 'from-first-line' });
for (let i = 0; i < 210; i++) emit({ type: 'turn.started' });
emit({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(process.argv.slice(2)) } });
`, { mode: 0o700 });
  const prompt = "角色指令 ' \n$HOME __PI_LOG_END__";
  const result = await executeRemoteHostTask({
    task: { seqNo: 42 }, prompt,
    bot: { engineId: 'codex', executionHostId: host.id, engineModel: 'test', customEngine: { binaryPath } },
  }, {
    ...service, getHost: hostStore.getHost, listWorkspaces: () => [],
    async launchPlacement(input, opts) {
      const launch = await service.launchPlacement(input, opts);
      assert.equal(launch.ok, true, launch.message);
      assert.ok(!launch.placement.commandSummary.includes('角色指令'));
      return launch;
    },
  });
  assert.equal(result.engineSessionId, 'from-first-line');
  const args = JSON.parse(result.summary);
  assert.equal(args.at(-1), prompt);
  assert.equal(args[args.indexOf('--model') + 1], 'test');
});
