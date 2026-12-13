const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { SCHEMA_VERSION } = require('../../electron/main/core/db/migrations.cjs');
const {
  approveThreadPlan,
  archiveThread,
  continueOrchestratorRelay,
  createAndStartThread,
  createRaceGroup,
  createThread,
  deleteThreadCascade,
  deliverThreadWorktree,
  dispatchThread,
  getBlackboardEntry,
  getThread,
  getThreadAttentionSnapshot,
  inspectRaceGroup,
  inspectThreadDiff,
  inspectThreadMergeConflicts,
  listBlackboardEntries,
  listThreads,
  listThreadEvents,
  postThreadEscalation,
  prepareThreadWorktree,
  projectBlackboardForThread,
  proposeThreadPlan,
  readThreadArtifact,
  recoverTeamThreadsOnStartup,
  replyThreadEscalation,
  rerunWorkerFromBlackboard,
  resolveThreadPermission,
  saveTeamBot,
  saveTeamSettings,
  selectRaceWinner,
  setThreadDependencies,
  setThreadExecutorForTest,
  shutdownTeamMcpBridge,
  shutdownTeamOrchestrator,
  updateThread,
  upsertBlackboardEntry,
  waitForTeamExecutionsForTest,
  writeThreadArtifact,
} = require('../../electron/main/domains/team/index.cjs');
const {
  attachThreadTerminal,
  detachThreadTerminal,
  hibernateThreadTerminal,
  shutdownThreadTerminals,
  startThreadTerminal,
  writeThreadTerminal,
} = require('../../electron/main/domains/team/team-thread-terminal.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-v2-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const prevDb = process.env.PI_STUDIO_DB;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_DB = path.join(userData, 'pi-studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = userData;

  if (withGit) {
    gitSync(repo, ['init', '-b', 'main']);
    gitSync(repo, ['config', 'user.name', 'Test User']);
    gitSync(repo, ['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const version = 1;\n', 'utf8');
    gitSync(repo, ['add', 'app.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'repo' });

  t.after(async () => {
    setThreadExecutorForTest(null);
    await waitForTeamExecutionsForTest();
    shutdownThreadTerminals();
    await shutdownTeamOrchestrator();
    await shutdownTeamMcpBridge();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, userData, repo, studio };
}

test('SQLite v51 schema drops legacy v1 tables and preserves team_bots across v50 -> v51 upgrade', (t) => {
  const { studio } = createFixture(t, { withGit: false });
  assert.equal(SCHEMA_VERSION, 51);

  const tables = studio.db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'team_%' ORDER BY name`)
    .all()
    .map((r) => r.name);
  const tableSet = new Set(tables);
  for (const required of [
    'team_bot_templates',
    'team_bots',
    'team_thread_blackboard',
    'team_thread_dependencies',
    'team_thread_events',
    'team_threads',
  ]) {
    assert.equal(tableSet.has(required), true, `missing v2 table ${required}`);
  }
  for (const dropped of [
    'team_rooms',
    'team_room_bots',
    'team_room_messages',
    'team_board_tasks',
    'team_board_task_dependencies',
    'team_board_task_runs',
    'team_squads',
  ]) {
    assert.equal(tableSet.has(dropped), false, `legacy v1 table ${dropped} should be dropped`);
  }

  // Simulate upgrading from v50 with legacy v1 tables and an existing bot preset.
  const bot = saveTeamBot({ name: '保留预设', engineId: 'codex', roleKind: 'worker' });
  studio.db.exec(`
    CREATE TABLE team_rooms (id TEXT PRIMARY KEY, workspace TEXT, name TEXT);
    CREATE TABLE team_board_tasks (id TEXT PRIMARY KEY, workspace TEXT, title TEXT);
    PRAGMA user_version = 50;
  `);
  closeStudioDatabase();

  const upgraded = getStudioDatabase();
  const afterTables = upgraded.db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'team_%' ORDER BY name`)
    .all()
    .map((r) => r.name);
  assert.equal(afterTables.includes('team_rooms'), false);
  assert.equal(afterTables.includes('team_board_tasks'), false);
  assert.equal(afterTables.includes('team_threads'), true);
  assert.equal(afterTables.includes('team_thread_blackboard'), true);

  const preserved = upgraded.db.prepare('SELECT id, name FROM team_bots WHERE id = ?').get(bot.id);
  assert.equal(preserved?.name, '保留预设');
});

test('2-level thread tree guard rejects 3rd level nesting and DFS cycle guard rejects circular dependencies', (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const root = createThread(repo, { kind: 'orchestrator', title: '主控线程' });
  const workerA = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '子线程 A' });
  const workerB = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '子线程 B' });

  // 3rd level nesting must throw!
  assert.throws(
    () => createThread(repo, { kind: 'worker', parentThreadId: workerA.id, title: '非法孙线程' }),
    /两层|子线程/,
  );

  // Valid DAG edge A -> B
  setThreadDependencies(workerB.id, [workerA.id]);
  assert.deepEqual(getThread(workerB.id).dependsOnIds, [workerA.id]);

  // Circular edge B -> A must throw!
  assert.throws(
    () => setThreadDependencies(workerA.id, [workerB.id]),
    /循环依赖|环/,
  );
  // Self-dependency must throw!
  assert.throws(
    () => setThreadDependencies(workerA.id, [workerA.id]),
    /自身|循环/,
  );
});

test('Shared Blackboard (Section 4.6): Scoped Push projection, artifact path-traversal protection, human edit & rerun, and cascade cleanup', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const root = createThread(repo, { kind: 'orchestrator', title: '需求主控' });
  const workerA = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '接口设计师' });
  const workerB = createThread(repo, {
    kind: 'worker',
    parentThreadId: root.id,
    title: '前端接入',
    dependsOnIds: [workerA.id],
    inputKeys: ['api_schema.endpoints'],
  });
  const workerUnrelated = createThread(repo, { kind: 'worker', parentThreadId: root.id, title: '无关旁路' });

  // Write structured artifact & reject path traversal
  const art = writeThreadArtifact(repo, root.id, 'openapi.yaml', 'openapi: 3.1.0\npaths: {}\n');
  assert.match(art.ref, /openapi\.yaml$/);
  const readBack = readThreadArtifact(repo, root.id, art.ref);
  assert.match(readBack.content, /openapi: 3\.1\.0/);
  assert.throws(() => readThreadArtifact(repo, root.id, '../../etc/passwd'), /非法|越界|路径/);

  // Publish entries from workerA and workerUnrelated
  upsertBlackboardEntry(root.id, {
    key: 'api_schema',
    producerThreadId: workerA.id,
    summary: '完成用户与订单接口定义',
    data: {
      endpoints: ['/v1/orders', '/v1/users'],
      internalNotes: '不应该污染只订阅 endpoints 的下游',
    },
    artifacts: [{ ref: art.ref, kind: 'yaml', desc: 'OpenAPI 规范' }],
    codeRef: { branch: 'feat/api', contractFiles: ['src/api.ts'] },
  });
  upsertBlackboardEntry(root.id, {
    key: 'unrelated_secret',
    producerThreadId: workerUnrelated.id,
    summary: '旁路调试信息',
    data: { noise: 'NEVER_LEAK_THIS' },
  });

  // Scoped Push for workerB: ONLY projects `api_schema.endpoints`, NEVER leaks `unrelated_secret` or `internalNotes`!
  const projection = projectBlackboardForThread(getThread(workerB.id));
  assert.equal(projection.entries.length, 1);
  assert.equal(projection.entries[0].key, 'api_schema');
  assert.deepEqual(projection.entries[0].data.endpoints, ['/v1/orders', '/v1/users']);
  assert.equal(JSON.stringify(projection).includes('NEVER_LEAK_THIS'), false);
  assert.equal(JSON.stringify(projection).includes('internalNotes'), false);

  // Mark workerA settled/ready so workerB's dependency is satisfied before human blackboard edit & rerun.
  updateThread(workerA.id, { displayState: 'ready', internalSubstate: 'ready_for_review' });

  // Human edits blackboard entry and reruns downstream workerB -> workerB receives updated value!
  upsertBlackboardEntry(root.id, {
    key: 'api_schema',
    producerThreadId: workerA.id,
    summary: '人工修订：追加分页接口',
    data: { endpoints: ['/v1/orders', '/v1/users', '/v1/orders/paged'] },
  });
  assert.equal(getBlackboardEntry(root.id, 'api_schema').data.endpoints.length, 3);

  let observedPrompt = '';
  setThreadExecutorForTest(async ({ prompt }) => {
    observedPrompt = prompt;
    return { status: 'completed', summary: '已按最新黑板接入分页接口' };
  });
  await rerunWorkerFromBlackboard(workerB.id);
  await waitForTeamExecutionsForTest();
  assert.match(observedPrompt, /\/v1\/orders\/paged/);

  // Cascade delete cleans up blackboard entries AND .pi-studio/threads/<rootId>/artifacts/
  const artifactDir = path.join(repo, '.pi-studio', 'threads', root.id, 'artifacts');
  assert.equal(fs.existsSync(artifactDir), true);
  await deleteThreadCascade(root.id);
  assert.equal(fs.existsSync(artifactDir), false);
  assert.equal(listBlackboardEntries(root.id).length, 0);
  assert.equal(listThreads(repo, { includeSettled: true }).length, 0);
});

test('Deterministic Parent Relay: plan approval -> worker A completes -> wakes parent with child_receipt & unlocks worker B -> respects maxAutoRelays cap', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  saveTeamSettings({ maxAutoRelays: 1, defaultIsolation: 'workspace' });

  const parent = createThread(repo, {
    kind: 'orchestrator',
    title: '全栈需求主控',
    isolation: 'workspace',
  });

  const planEvent = proposeThreadPlan(parent.id, {
    summary: '拆分为后端与前端两个串行子线程',
    nodes: [
      { key: 'backend', title: '后端 API', isolation: 'workspace' },
      { key: 'frontend', title: '前端页面', isolation: 'workspace', dependsOnKeys: ['backend'], inputKeys: ['backend_out'] },
    ],
  });
  assert.equal(getThread(parent.id).displayState, 'needs_you');
  assert.equal(getThread(parent.id).internalSubstate, 'awaiting_plan');

  const execOrder = [];
  setThreadExecutorForTest(async ({ thread }) => {
    execOrder.push(thread.title);
    if (thread.title === '后端 API') {
      upsertBlackboardEntry(parent.id, {
        key: 'backend_out',
        producerThreadId: thread.id,
        summary: 'API 完成',
        data: { route: '/api/v2' },
      });
      return { status: 'completed', summary: '后端 API 就绪' };
    }
    if (thread.title === '前端页面') {
      return { status: 'completed', summary: '前端页面已联调' };
    }
    return { status: 'completed', summary: '主控已收到回执并记录汇总' };
  });

  const approved = approveThreadPlan(parent.id, planEvent.id, { autoAdvance: true });
  assert.equal(approved.threads.length, 2);
  await waitForTeamExecutionsForTest();

  // Backend ran before Frontend; Parent received structured child_receipt(s)
  assert.ok(execOrder.indexOf('后端 API') >= 0);
  assert.ok(execOrder.indexOf('前端页面') > execOrder.indexOf('后端 API'));

  const parentEvents = listThreadEvents(parent.id);
  const receipts = parentEvents.filter((e) => e.kind === 'child_receipt');
  assert.equal(receipts.length, 2);

  // Because maxAutoRelays=1 and 2 workers settled, parent hit relay_cap on the 2nd receipt!
  const parentAfter = getThread(parent.id);
  assert.equal(parentAfter.displayState, 'needs_you');
  assert.equal(parentAfter.internalSubstate, 'relay_cap');

  // continueOrchestratorRelay resets cap and wakes parent cleanly
  continueOrchestratorRelay(parent.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(parent.id).displayState, 'ready');
});

test('Pure 2-bucket Attention Inbox, escalation reply, and permission resolution with hiddenAfterAllow', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const th = createThread(repo, { title: '数据库迁移', isolation: 'workspace' });

  const esc = postThreadEscalation(th.id, {
    question: '是否同步清理旧字段？',
    options: ['保留兼容', '直接删除'],
  });
  let snap = getThreadAttentionSnapshot(repo);
  assert.equal(snap.needsYou.length, 1);
  assert.equal(snap.needsYou[0].kind, 'escalation');
  assert.equal(snap.counts.needsYou, 1);

  setThreadExecutorForTest(async () => ({ status: 'completed', summary: '已完成保留兼容迁移' }));
  replyThreadEscalation(th.id, esc.id, { reply: '保留兼容', resume: true });
  await waitForTeamExecutionsForTest();

  snap = getThreadAttentionSnapshot(repo);
  assert.equal(snap.needsYou.length, 0);
  assert.equal(snap.readyForReview.length, 1);
  assert.equal(snap.readyForReview[0].threadId, th.id);

  // Permission request resolved with allow_always marks hiddenAfterAllow: true
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const permEv = appendThreadEvent(th.id, {
    kind: 'permission_request',
    content: '运行 pnpm test',
    payload: { toolName: 'bash', command: 'pnpm test' },
    resolved: false,
  });
  const permRes = resolveThreadPermission(th.id, permEv.id, 'allow_always');
  assert.equal(permRes.event.resolved, true);
  assert.equal(permRes.event.payload.hiddenAfterAllow, true);
  assert.equal(getThread(th.id).permissionMode, 'full_auto');
});

test('Worktree Diff, merge-tree conflict inspection, Squash Merge delivery, Race Group winner & startup recovery', async (t) => {
  const { repo } = createFixture(t, { withGit: true });

  // 1. Standalone thread in isolated Worktree -> modify app.js -> diff -> Squash Merge delivery
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = 2;\nexport const ready = true;\n', 'utf8');
    return { status: 'completed', summary: '升级到 v2' };
  });
  const th = await createAndStartThread(repo, {
    title: '升级版本到 v2',
    prompt: '把 version 改为 2',
    isolation: 'worktree',
  });
  await waitForTeamExecutionsForTest();

  const diff = await inspectThreadDiff(th.id);
  assert.equal(diff.changed, true);
  assert.equal(diff.changedFiles, 1);
  assert.equal(diff.files[0].path, 'app.js');

  const noConflicts = await inspectThreadMergeConflicts(th.id);
  assert.equal(noConflicts.conflicts.length, 0);

  const delivered = await deliverThreadWorktree(th.id, { mode: 'merge' });
  assert.equal(delivered.ok, true);
  assert.equal(getThread(th.id).displayState, 'settled');
  assert.equal(getThread(th.id).internalSubstate, 'merged');
  assert.match(fs.readFileSync(path.join(repo, 'app.js'), 'utf8'), /version = 2/);

  // 2. Race Group Best-of-N -> 2 variants compete -> select winner cleans up loser
  setThreadExecutorForTest(async ({ thread, worktreeInfo }) => {
    const file = thread.title.includes('方案 A') ? 'race-a.txt' : 'race-b.txt';
    fs.writeFileSync(path.join(worktreeInfo.cwd, file), `winner=${file}\n`, 'utf8');
    return { status: 'completed', summary: `产出 ${file}` };
  });
  const race = await createRaceGroup(repo, {
    title: '性能优化竞速',
    prompt: '实现更快的缓存层',
    variants: [
      { label: '方案 A', engineId: 'pi-studio' },
      { label: '方案 B', engineId: 'pi-studio' },
    ],
  });
  await waitForTeamExecutionsForTest();
  assert.equal(race.variants.length, 2);

  const comparison = await inspectRaceGroup(race.thread.id);
  assert.equal(comparison.variants.length, 2);

  const winResult = await selectRaceWinner(race.thread.id, race.variants[0].id, { deliverMode: 'merge' });
  assert.equal(winResult.ok, true);
  assert.equal(winResult.discardedIds.length, 1);
  assert.equal(fs.existsSync(path.join(repo, 'race-a.txt')), true);
  assert.equal(getThread(race.variants[1].id).internalSubstate, 'discarded');

  // 3. Startup recovery turns stale running threads into needs_you (interrupted)
  const stuck = createThread(repo, { title: '重启中断测试', isolation: 'workspace' });
  updateThread(stuck.id, { displayState: 'running', internalSubstate: 'running' });
  const rec = recoverTeamThreadsOnStartup();
  assert.ok(rec.recoveredThreads >= 1);
  assert.equal(getThread(stuck.id).displayState, 'needs_you');
  assert.equal(getThread(stuck.id).internalSubstate, 'interrupted');

  // 4. Archive sets settled
  archiveThread(stuck.id);
  assert.equal(getThread(stuck.id).displayState, 'settled');
  assert.equal(getThread(stuck.id).internalSubstate, 'archived');
});

test('Per-thread Worktree terminal supports attach/replay, hidden detach 0-IPC, delta re-attach, and hibernate', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const th = createThread(repo, { title: '终端测试线程', isolation: 'workspace' });

  const started = await startThreadTerminal(th.id, { cols: 80, rows: 24 });
  assert.equal(started.status, 'running');
  assert.equal(started.cwd, repo);

  await writeThreadTerminal(th.id, 'echo HI_TEAM_V2_TERM\r');
  let snap = null;
  let replayText = '';
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    snap = attachThreadTerminal('viewer-1', th.id, { lastSequence: null });
    replayText = snap.delta
      || (snap.replay?.steps || [])
        .filter((s) => s.type === 'data')
        .map((s) => s.data)
        .join('');
    if (/HI_TEAM_V2_TERM/.test(replayText)) break;
  }
  assert.equal(snap.replayMode, 'snapshot');
  assert.match(replayText, /HI_TEAM_V2_TERM/);

  // Detach (0-IPC while hidden), write more, then delta re-attach
  const seqBefore = snap.sequence;
  detachThreadTerminal('viewer-1', th.id);
  await writeThreadTerminal(th.id, 'echo DELTA_OK_99\r');
  let deltaSnap = null;
  let combinedDelta = '';
  for (let i = 0; i < 30; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    deltaSnap = attachThreadTerminal('viewer-1', th.id, { lastSequence: seqBefore });
    combinedDelta = deltaSnap.delta
      || (deltaSnap.replay?.steps || []).map((s) => s.data || '').join('');
    if (/DELTA_OK_99/.test(combinedDelta)) break;
  }
  assert.ok(deltaSnap.replayMode === 'delta' || deltaSnap.replayMode === 'snapshot');
  assert.match(combinedDelta, /DELTA_OK_99/);

  // Hibernate cleanly stops PTY while preserving snapshot
  const hib = hibernateThreadTerminal(th.id);
  assert.equal(hib.ok, true);
});
