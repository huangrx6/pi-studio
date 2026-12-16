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
  inspectThreadRuntimeLocation,
  listBlackboardEntries,
  listThreads,
  listThreadEvents,
  pauseInterruptedTeamRuns,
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
  sendThreadMessage,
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
  createThreadTerminalManager,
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

test('SQLite schema drops legacy v1 tables, adds board columns and images, and preserves team_bots across upgrade', (t) => {
  const { studio, repo } = createFixture(t, { withGit: false });
  assert.equal(studio.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.ok(studio.db.prepare('PRAGMA table_info(weave_team_bots)').all().some(column =>
    column.name === 'binding_configured' && column.notnull === 1));

  const threadCols = new Set(
    studio.db.prepare('PRAGMA table_info(weave_team_threads)').all().map((r) => r.name),
  );
  assert.equal(threadCols.has('board_nodes_json'), true, 'missing board_nodes_json column');
  assert.equal(threadCols.has('board_thumbnail_svg'), true, 'missing board_thumbnail_svg column');

  const boardThread = createThread(repo, { kind: 'standalone', title: '画板持久化测试' });
  const updatedBoard = updateThread(boardThread.id, {
    boardNodes: [{ id: 'intent', kind: 'intent', label: '重构架构' }],
    boardThumbnailSvg: '<svg viewBox="0 0 120 80"></svg>',
  });
  assert.deepEqual(updatedBoard.boardNodes, [{ id: 'intent', kind: 'intent', label: '重构架构' }]);
  assert.equal(updatedBoard.boardThumbnailSvg, '<svg viewBox="0 0 120 80"></svg>');

  const tables = studio.db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND (name GLOB 'weave_team_*' OR name GLOB 'team_*') ORDER BY name`)
    .all()
    .map((r) => r.name);
  const tableSet = new Set(tables);
  for (const required of [
    'team_board_images',
    'team_bot_templates',
    'team_bots',
    'team_thread_blackboard',
    'team_thread_dependencies',
    'team_thread_events',
    'team_threads',
  ]) {
    assert.equal(tableSet.has('weave_' + required), true, `missing v2 table ${required}`);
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
    assert.equal(tableSet.has(dropped) || tableSet.has('weave_' + dropped), false, `legacy v1 table ${dropped} should be dropped`);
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
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND (name GLOB 'weave_team_*' OR name GLOB 'team_*') ORDER BY name`)
    .all()
    .map((r) => r.name);
  assert.equal(afterTables.includes('team_rooms'), false);
  assert.equal(afterTables.includes('team_board_tasks'), false);
  assert.equal(afterTables.includes('weave_team_threads'), true);
  assert.equal(afterTables.includes('weave_team_thread_blackboard'), true);

  const preserved = upgraded.db.prepare('SELECT id, name FROM weave_team_bots WHERE id = ?').get(bot.id);
  assert.equal(preserved?.id, bot.id);
  assert.equal(preserved.name, '', 'role data only belongs to the profile library');
  assert.equal(require('../../electron/main/domains/team/index.cjs').getTeamBot(bot.id).name, '保留预设');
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

test('stopping during a throttled burst retains partial prose, checklist and attempt identity on resume', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const { stopThread } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  const { readBoardDrawings } = require('../../electron/main/domains/team/board-drawing.cjs');
  saveTeamSettings({ boardAutoDraw: false, defaultIsolation: 'workspace' });
  const pending = Promise.withResolvers();
  let n = 0;
  setThreadExecutorForTest(async ({ onTranscriptUpdate, signal, prompt }) => {
    assert.doesNotMatch(prompt, /:::board|:::card/);
    if (++n === 2) return { status: 'completed', summary:'核对完成，只有 3 个文件。' };
    onTranscriptUpdate([{role:'assistant', content:'第一段'}]);
    onTranscriptUpdate([
      {role:'assistant', content:'第一段，尚未通过测试。'},
      {role:'toolResult',toolName:'todo',details:{tasks:[{title:'核对',status:'in_progress'}]}},
    ]);
    pending.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
    throw new Error('cancelled');
  });
  const {id} = await createAndStartThread(repo, {
    title:'中断测试',prompt:'检查工作树',isolation:'workspace',engineId:'pi-studio',
  });
  await pending.promise;
  await stopThread(id);
  const before = listThreadEvents(id).find(e=>e.kind==='agent_turn');
  assert.equal(before.content,'第一段，尚未通过测试。');
  assert.equal(before.payload.stopped,true);
  assert.equal(before.payload.todos[0].title,'核对');
  dispatchThread(id,{ userEventId:before.payload.userEventId, trigger:'resume' });
  await waitForTeamExecutionsForTest();
  const turns = readBoardDrawings(listThreadEvents(id)).filter(e=>e.kind==='agent_turn');
  assert.equal(turns.length,2);
  assert.equal(turns[0].payload.readingSnapshots.at(-1).available,true);
  assert.equal(turns[1].payload.userEventId,before.payload.userEventId);
  assert.equal(turns[1].content,'核对完成，只有 3 个文件。');
  assert.equal(turns[1].payload.readingLog,undefined);
});

test('leader and relay preserve literal card syntax as public text without interpreting it', async t => {
  const { repo, studio } = createFixture(t, { withGit: false });
  const { onTeamStateChanged } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  const { readBoardDrawings } = require('../../electron/main/domains/team/board-drawing.cjs');
  saveTeamSettings({ boardAutoDraw: true, boardDefaultMode: 'html', defaultIsolation: 'workspace' });
  const live = [];
  t.after(onTeamStateChanged(event => {
    if (event.streamEvent) live.push(event.streamEvent);
  }));
  let count = 0;
  setThreadExecutorForTest(async ({ thread, onTranscriptUpdate }) => {
    if (thread.kind === 'worker') return { status: 'completed', summary: '通过' };
    const title = ++count === 1 ? '计划' : '验收';
    const text = title + '\n:::card title="进度"\n<h2>' + title + '</h2>\n:::endcard';
    const transcript = [{role:'assistant', content:[{type:'text', text}]}];
    onTranscriptUpdate(transcript);
    return { status:'completed', transcript };
  });
  const parent = await createAndStartThread(repo, {
    title:'回执', prompt:'检查', launchMode:'plan', isolation:'workspace', engineId:'pi-studio',
  });
  await waitForTeamExecutionsForTest();
  const plan = proposeThreadPlan(parent.id, { nodes:[{key:'spec', title:'分析', isolation:'workspace'}] });
  approveThreadPlan(parent.id, plan.id, {autoAdvance:true});
  await waitForTeamExecutionsForTest();
  const replies = readBoardDrawings(listThreadEvents(parent.id)).filter(e => e.kind === 'agent_turn');
  const expected = ['计划', '验收'].map(title => title + '\n:::card title="进度"\n<h2>' + title + '</h2>\n:::endcard');
  assert.deepEqual(replies.map(e => e.content), expected);
  assert.ok(replies.every(e => e.payload.readingVersion === 1 && !e.payload.boardDrawing));
  assert.ok(live.some(patch => patch.content === expected[1] && patch.payload.boardSeq > 0));
  assert.equal(studio.db.prepare("SELECT count(*) AS n FROM weave_team_thread_events WHERE payload_json LIKE '%shellHtml%'").get().n, 0);
});

test('worker result preserves JS boundary cases and quoted code for the declared downstream key', async t => {
  const { repo } = createFixture(t, { withGit: false });
  saveTeamSettings({ defaultIsolation: 'workspace' });
  const parent = createThread(repo, { kind: 'orchestrator', title: '分页验证', isolation: 'workspace' });
  const plan = proposeThreadPlan(parent.id, { nodes: [
    { key: 'spec', title: '分析' },
    { key: 'tests', title: '实现', dependsOnKeys: ['spec'], inputKeys: ['spec'] },
  ] });
  const code = 'const cases = ["NaN", undefined, Infinity, -Infinity]';
  let received;
  setThreadExecutorForTest(async ({ thread }) => {
    if (thread.title === '分析') return {
      status: 'completed',
      summary: '```pi-result\n{"key":"spec","data":{"values":[0,NaN,Infinity,-Infinity,undefined],"code":'
        + JSON.stringify(code) + '}}\n```',
    };
    if (thread.title === '实现') received = projectBlackboardForThread(thread).entries[0]?.data;
    return { status: 'completed', summary: '完成' };
  });
  approveThreadPlan(parent.id, plan.id, { autoAdvance: true });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(received, { values: [0, 'NaN', 'Infinity', '-Infinity', 'undefined'], code });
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

  assert.throws(() => approveThreadPlan(parent.id, planEvent.id, { nodesOverride: [] }), /1 至 24/);
  assert.throws(() => approveThreadPlan(parent.id, planEvent.id, {
    nodesOverride: [planEvent.payload.nodes[1]],
  }), /不存在的前置键/);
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
  assert.equal(snap.readyForReview.length, 0);
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  updateThread(th.id, { internalSubstate: 'in_review', changedFiles: 0, addedLines: 5 });
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  assert.equal(getThreadAttentionSnapshot(repo).readyForReview.length, 0);
  updateThread(th.id, { internalSubstate: 'in_review', changedFiles: 1, addedLines: 0 });
  snap = getThreadAttentionSnapshot(repo);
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
  assert.throws(() => resolveThreadPermission(th.id, permEv.id), /明确选择/);
  const permRes = resolveThreadPermission(th.id, permEv.id, 'allow_always');
  assert.throws(() => resolveThreadPermission(th.id, permEv.id, 'deny'), /未找到/);
  assert.equal(permRes.event.resolved, true);
  assert.equal(permRes.event.payload.hiddenAfterAllow, true);
  assert.equal(getThread(th.id).permissionMode, 'full_auto');
});

test('a structured choice pauses the thread and keeps the confirmed decision in history', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const choice = { question: '如何更新？', options: ['分批更新', '一次更新'] };
  setThreadExecutorForTest(async () => ({ status: 'completed',
    summary: ['```pi-decision', JSON.stringify(choice), '```'].join('\n') }));
  const th = await createAndStartThread(repo, { prompt: '选择更新策略', isolation: 'workspace', engineId: 'pi-studio' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(th.id).internalSubstate, 'awaiting_answer');
  const pending = listThreadEvents(th.id).find(e => e.kind === 'escalation');
  assert.deepEqual(pending.payload.options, choice.options);
  assert.equal(pending.resolved, false);
  setThreadExecutorForTest(async ({ prompt }) => ({ status: 'completed', summary: prompt.includes('先更新一组') ? '已确认' : '缺少选择' }));
  replyThreadEscalation(th.id, pending.id, { reply: '先更新一组', resume: true });
  await waitForTeamExecutionsForTest();
  const events = listThreadEvents(th.id);
  assert.equal(events.find(e => e.id === pending.id).payload.reply, '先更新一组');
  assert.equal(events.filter(e => e.kind === 'agent_turn').at(-1).content, '已确认');
  assert.equal(getThread(th.id).internalSubstate, 'answered');
});

test('empty worktrees are released and a follow-up keeps prior turns and the selected model', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const calls = [];
  const thought = '开始' + '思考摘要'.repeat(2100) + '结束';
  setThreadExecutorForTest(async ({ task, bot, worktreeInfo, prompt }) => {
    calls.push({ cwd: worktreeInfo.cwd, session: task.engineSessionId, model: bot.engineModel, prompt });
    if (calls.length === 2) throw new Error('第二轮失败');
    return { status: 'completed', engineSessionId: 'old-session', transcript: [{ role: 'assistant', content: [
      { type: 'thinking', thinking: thought },
      { type: 'toolCall', name: 'read', id: 'r', status: 'running' },
      { type: 'toolCall', name: 'read', id: 'r', status: 'completed' },
      { type: 'text', text: '第一轮回答' },
    ] }] };
  });
  const th = await createAndStartThread(repo, { prompt: '只读调研', engineId: 'codex', model: 'test-one', isolation: 'worktree' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(th.id).internalSubstate, 'answered');
  assert.equal(getThread(th.id).worktreeId, '');
  assert.equal(fs.existsSync(calls[0].cwd), false);
  assert.equal(getThreadAttentionSnapshot(repo).readyForReview.length, 0);
  const { sendThreadMessage } = require('../../electron/main/domains/team/team-thread-orchestrator.cjs');
  updateThread(th.id, { model: 'test-two' });
  sendThreadMessage(th.id, { content: '请继续' });
  await waitForTeamExecutionsForTest();
  assert.equal(calls[0].model, 'test-one');
  assert.equal(calls[1].model, 'test-two');
  assert.equal(calls[1].session, '');
  assert.match(calls[1].prompt, /第一轮回答/);
  const turns = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn');
  assert.deepEqual(turns.map(e => e.content), ['第一轮回答', '第二轮失败']);
  assert.equal(turns[0].payload.steps[0].text, thought);
  assert.equal(turns[0].payload.steps[1].status, 'completed');
  assert.equal(turns[0].payload.steps.length, 3);
});

test('explicit event limits select the most recent records, full history includes older decisions', t => {
  const { repo } = createFixture(t);
  const th = createThread(repo, { title: '长对话' });
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  for (let i = 0; i < 205; i++) appendThreadEvent(th.id, { kind: 'user_message', content: String(i) });
  assert.equal(listThreadEvents(th.id).length, 205);
  assert.deepEqual(listThreadEvents(th.id, { limit: 2 }).map(e => e.content), ['203', '204']);
});

test('startup pauses only the pending Durable requests for interrupted team turns before retry', async t => {
  const { repo, studio: { db } } = createFixture(t, { withGit: false });
  const { appendThreadEvent } = require('../../electron/main/domains/team/team-thread-store.cjs');
  const thread = createThread(repo, { title: '中断恢复' });
  updateThread(thread.id, { displayState: 'running', internalSubstate: 'working' });
  const event = appendThreadEvent(thread.id, { kind: 'agent_turn', payload: { streaming: true } });
  db.exec('CREATE TEMP TABLE weave_durable_submissions (conversation_id INTEGER, request_id TEXT, status TEXT)');
  const add = (id, publicId, requestId, status) => {
    db.prepare(`INSERT INTO weave_conversations(id, public_id, workspace, kind, title, created_at, updated_at)
                VALUES (?, ?, ?, 'durable', 'test', 1, 1)`).run(String(id), publicId, repo);
    db.prepare('INSERT INTO weave_durable_submissions VALUES (?, ?, ?)').run(id, JSON.stringify(requestId), status);
  };
  const name = `team-task-${thread.id}`;
  add(1, name, event.id, 'placed');
  add(2, name + '-fork', event.id, 'queued');
  add(3, name + '-other', 'another-turn', 'placed');
  add(4, 'unrelated', event.id, 'placed');
  add(5, name + '-done', event.id, 'done');
  const paused = [];
  const context = {};
  const harness = { conversation: async id => ({
    abort: async (ctx, options) => {
      assert.equal(ctx, context);
      assert.equal(options.background, true);
      paused.push(id);
    },
  }) };
  await pauseInterruptedTeamRuns({ harness, context });
  recoverTeamThreadsOnStartup();
  await pauseInterruptedTeamRuns({ harness, context });
  assert.deepEqual(paused.sort(), [1, 2]);
  assert.equal(getThread(thread.id).internalSubstate, 'interrupted');
});

test('conflict rollback and resolved delivery preserve the main index and unstaged edits', async t => {
  const { repo } = createFixture(t);
  const git = (...args) => gitSync(repo, args);
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = 2;\n');
    return { status: 'completed', summary: '新版本' };
  });
  const th = await createAndStartThread(repo, { prompt: '改版本号', isolation: 'worktree' });
  await waitForTeamExecutionsForTest();
  fs.writeFileSync(path.join(repo, 'app.js'), 'export const version = 3;\n');
  const local = path.join(repo, 'local.txt');
  fs.writeFileSync(local, 'base\n');
  git('add', '.');
  git('commit', '-m', 'parallel edit');
  fs.writeFileSync(local, 'staged\n');
  git('add', 'local.txt');
  fs.appendFileSync(local, 'unstaged\n');
  const before = git('write-tree');
  const report = await inspectThreadMergeConflicts(th.id);
  assert.deepEqual(report.conflicts.map(c => c.filePath), ['app.js']);
  await assert.rejects(deliverThreadWorktree(th.id), /合并存在冲突/);
  assert.equal(git('write-tree'), before);
  assert.ok(getThread(th.id).worktreeId);
  const resolvedFiles = { 'app.js': 'export const version = 4;\n' };
  const result = await deliverThreadWorktree(th.id, { resolvedFiles });
  assert.equal(result.stashPopConflict, false);
  assert.equal(git('show', 'HEAD:app.js'), resolvedFiles['app.js'].trim());
  assert.equal(git('show', 'HEAD:local.txt'), 'base');
  assert.equal(git('show', ':local.txt'), 'staged');
  assert.equal(fs.readFileSync(local, 'utf8'), 'staged\nunstaged\n');
  assert.equal(git('stash', 'list'), '');
});

test('parallel delivery creates one isolated squash commit per thread in the shared main tree', async t => {
  const { repo } = createFixture(t);
  setThreadExecutorForTest(async ({ worktreeInfo, thread }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, thread.title), thread.title);
    return { status: 'completed', summary: thread.title };
  });
  const tasks = [];
  for (const title of ['first.txt', 'second.txt']) {
    tasks.push(await createAndStartThread(repo, { title, prompt: title, isolation: 'worktree' }));
  }
  await waitForTeamExecutionsForTest();
  const deliveries = await Promise.allSettled(tasks.map(th => deliverThreadWorktree(th.id, { commitMessage: th.title })));
  for (const result of deliveries) if (result.status === 'rejected') throw result.reason;
  for (const rev of ['HEAD', 'HEAD~1']) {
    const message = gitSync(repo, ['show', '-s', '--format=%s', rev]);
    assert.equal(gitSync(repo, ['show', '--name-only', '--format=', rev]), message);
  }
  assert.equal(gitSync(repo, ['status', '--porcelain']), '');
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

test('Per-thread terminal auto-hibernates oldest detached background PTY when exceeding active cap', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const t1 = createThread(repo, { title: 'T1', isolation: 'workspace' });
  const t2 = createThread(repo, { title: 'T2', isolation: 'workspace' });
  const t3 = createThread(repo, { title: 'T3', isolation: 'workspace' });
  let clock = 1000;
  let pidSeq = 9000;
  const killedPids = [];
  const mgr = createThreadTerminalManager({
    now: () => (clock += 100),
    maxActiveSessions: 2,
    enableIdleSweeper: false,
    batchOutput: false,
    spawnPty: () => {
      const pid = ++pidSeq;
      return {
        pid,
        onData: () => {},
        onExit: () => {},
        write: () => {},
        resize: () => {},
        kill: () => { killedPids.push(pid); },
      };
    },
    killGroup: () => {},
  });
  t.after(() => mgr.shutdownThreadTerminals());

  // Start t1 (detached) and t2 (actively attached), then start t3 -> t1 must auto-hibernate
  await mgr.startThreadTerminal(t1.id, { cols: 80, rows: 24 });
  mgr.attachThreadTerminal('viewer-a', t2.id);
  await mgr.startThreadTerminal(t2.id, { cols: 80, rows: 24 });
  assert.equal(mgr.listRunningThreadTerminals().length, 2);

  await mgr.startThreadTerminal(t3.id, { cols: 80, rows: 24 });
  const runningIds = mgr.listRunningThreadTerminals().map((s) => s.threadId).sort();
  assert.deepEqual(runningIds, [t2.id, t3.id].sort());
  assert.equal(mgr.attachThreadTerminal('viewer-b', t1.id).status, 'hibernated');
  assert.ok(killedPids.length >= 1);
});

test('board permission decisions reach the live ACP callback without granting a wider scope', async t => {
  const { repo } = createFixture(t, { withGit: false });
  const results = [];
  const options = [
    { kind: 'allow_always', name: 'Always', optionId: 'persistent' },
    { kind: 'allow_once', name: 'Once', optionId: 'single' },
    { kind: 'reject_once', name: 'Deny', optionId: 'reject' },
  ];
  setThreadExecutorForTest(async ({ onPermissionRequest, thread }) => {
    for (const decision of ['allow_once', 'deny', 'allow_turn']) {
      let auto = false;
      const pending = onPermissionRequest({
        toolCall: { title: '测试请求' }, options, onAllowAllTurn: () => { auto = true; },
      });
      const event = listThreadEvents(thread.id).find(e => e.kind === 'permission_request' && !e.resolved);
      resolveThreadPermission(thread.id, event.id, decision);
      results.push([(await pending).outcome.optionId, auto]);
    }
    return { status: 'completed', summary: 'ok' };
  });
  await createAndStartThread(repo, { title: '测试授权', prompt: '测试', isolation: 'workspace' });
  await waitForTeamExecutionsForTest();
  assert.deepEqual(results, [['single', false], ['reject', false], ['single', true]]);
});

test('reviewers see a directly requested worktree patch without importing unrelated changes', async t => {
  const { repo } = createFixture(t);
  const reviewer = saveTeamBot({ name: '审查', roleKind: 'reviewer', engineId: 'pi-studio' });
  const parent = createThread(repo, { kind: 'orchestrator', title: '验证', isolation: 'workspace' });
  const plan = proposeThreadPlan(parent.id, { nodes: [
    { key: 'tests', title: '实现', isolation: 'worktree' },
    { key: 'audit', title: '审核', botPresetId: reviewer.id, isolation: 'workspace', dependsOnKeys: ['tests'], inputKeys: ['tests'] },
    { key: 'limited', title: '局部审核', botPresetId: reviewer.id, isolation: 'workspace', dependsOnKeys: ['tests'], inputKeys: ['tests.count'] },
  ] });
  const prompts = new Map();
  setThreadExecutorForTest(async ({ thread, worktreeInfo, prompt }) => {
    prompts.set(thread.title, prompt);
    if (thread.title === '实现') {
      fs.writeFileSync(path.join(worktreeInfo.cwd, 'query.test.mjs'), 'const pageSize = 48;\n');
      upsertBlackboardEntry(parent.id, { key: 'tests', producerThreadId: thread.id, data: { count: 1 }, summary: '就绪' });
    }
    return { status: 'completed', summary: '完成' };
  });
  approveThreadPlan(parent.id, plan.id, { autoAdvance: true });
  await waitForTeamExecutionsForTest();
  assert.equal(fs.existsSync(path.join(repo, 'query.test.mjs')), false);
  assert.match(prompts.get('审核'), /独立工作树[\s\S]*query\.test\.mjs[\s\S]*const pageSize = 48/);
  assert.doesNotMatch(prompts.get('局部审核'), /query\.test\.mjs|const pageSize/);
  assert.match(prompts.get('验证'), /独立工作树 pi-team\//);
});

test('独立审查按指定角色运行并隔离会话，失效的审查角色不会回退到其他执行者', async t => {
  const { triggerThreadAutoReview } = require('../../electron/main/domains/team/index.cjs');
  const { repo } = createFixture(t);
  const reviewer = saveTeamBot({ name: '独立审查员', instructions: '检查边界条件', model: 'test/review' });
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const version = 5;\n');
    return { status: 'completed', summary: '已完成' };
  });
  const thread = await createAndStartThread(repo, { title: 'review', prompt: '修改版本', isolation: 'worktree' });
  await waitForTeamExecutionsForTest();
  let calls = 0;
  setThreadExecutorForTest(async ({ task, bot, prompt, signal }) => {
    calls++;
    assert.equal(bot.roleId, reviewer.id);
    assert.equal(bot.engineModel, reviewer.model);
    assert.equal(task.resetSession, true);
    assert.equal(signal.aborted, false);
    assert.match(prompt, /检查边界条件/);
    assert.match(prompt, /version = 5/);
    return { status: 'completed', summary: '{"verdict":"approved","summary":"审核完成"}' };
  });
  await assert.rejects(triggerThreadAutoReview(thread.id, { reviewerBotId: 'missing' }), /已不存在/);
  const result = await triggerThreadAutoReview(thread.id, { reviewerBotId: reviewer.id });
  assert.equal(result.verdict, 'approved');
  assert.equal(calls, 1);
});

for (const scenario of ['success', 'review rejected', 'late blocker', 'target changed', 'test failed']) {
  test(`autonomous local integration from one request with conflicting workers: ${scenario}`, async t => {
    const { repo } = createFixture(t);
    const git = (...args) => gitSync(repo, args);
    const head = git('rev-parse', 'HEAD');
    // Node suppresses nested test runners, even in a separate fixture repository.
    const testContext = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    t.after(() => { if (testContext !== undefined) process.env.NODE_TEST_CONTEXT = testContext; });
    const bot = (name, roleKind) => saveTeamBot({ name, roleKind, engineId: 'pi-studio', enginePermissionMode: 'full_auto' });
    const leader = bot('Leader', 'lead');
    bot('Research', 'researcher');
    bot('Implement', 'worker');
    const reviewer = bot('Review', 'reviewer');
    const nodes = [
      { key: 'spec', title: 'spec', assigneeName: 'Research' },
      ...['a', 'b'].map(key => ({ key, title: key, assigneeName: 'Implement', dependsOnKeys: ['spec'] })),
    ];
    const result = (key, data = {}) => ({ status: 'completed', summary: '```pi-result\n' + JSON.stringify({ key, data }) + '\n```' });
    let reviews = 0;
    setThreadExecutorForTest(async ({ thread, task, worktreeInfo, bot, prompt }) => {
      const file = name => path.join(worktreeInfo.cwd, name);
      if (bot.id === reviewer.id) {
        reviews++;
        assert.equal(task.fileAccess, 'read-only');
        assert.match(prompt, /version = 23/);
        if (scenario === 'late blocker') {
          const notes = [...Array(24).fill({ severity: 'suggestion' }), { severity: 'must_fix' }];
          return { status: 'completed', summary: JSON.stringify({ verdict: 'approved', notes }) };
        }
        if (scenario === 'target changed') fs.writeFileSync(path.join(repo, 'local.txt'), 'pending');
        return { status: 'completed', summary: JSON.stringify({ verdict: scenario === 'review rejected' ? 'changes_requested' : 'approved', notes: [] }) };
      }
      if (thread.kind === 'orchestrator') {
        assert.equal(task.fileAccess, 'read-only');
        assert.match(prompt, /Implement/);
        return { status: 'completed', summary: '```pi-dag\n' + JSON.stringify({ nodes }) + '\n```' };
      }
      assert.notEqual(worktreeInfo.cwd, repo);
      if (thread.title === 'spec') return result('spec');
      if (bot.id === leader.id) {
        assert.equal(task.fileAccess, 'read-write');
        assert.match(fs.readFileSync(file('app.js'), 'utf8'), /<<<<<<</);
        fs.writeFileSync(file('app.js'), 'export const version = 23;\n');
        return result('weave-integration', { ready: true });
      }
      fs.writeFileSync(file('app.js'), `export const version = ${thread.title === 'a' ? 2 : 3};\n`);
      fs.writeFileSync(file(thread.title + '.test.mjs'), scenario === 'test failed' ? 'throw Error("bad");' : 'import "node:test";');
      return result(thread.title);
    });
    const th = await createAndStartThread(repo, { title: 'one request', launchMode: 'autonomous', botPresetId: leader.id, prompt: 'integrate' });
    await waitForTeamExecutionsForTest();
    const root = getThread(th.id);
    const events = listThreadEvents(th.id);
    assert.equal(events.filter(e => e.kind === 'user_message').length, 1);
    assert.equal(reviews, scenario === 'test failed' ? 0 : 1, root.lastError);
    if (scenario !== 'success') {
      assert.equal(root.displayState, 'needs_you');
      assert.equal(git('rev-parse', 'HEAD'), head);
      if (scenario === 'target changed') assert.equal(fs.readFileSync(path.join(repo, 'local.txt'), 'utf8'), 'pending');
      return;
    }
    assert.equal(root.internalSubstate, 'merged', root.lastError);
    assert.equal(root.verifyStatus, 'passed');
    assert.equal(root.reviewVerdict, 'approved');
    assert.equal(root.changedFiles, 3);
    assert.equal(git('show', 'HEAD:app.js'), 'export const version = 23;');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('worktree', 'list').split('\n').length, 1);
    assert.equal(git('rev-list', '--count', head + '..HEAD'), '1');
    assert.equal(git('branch', '--list', 'pi-team/*'), '');
  });
}

test('only explicit automatic delivery authorizes local integration, using named eligible roles', async t => {
  const { repo } = createFixture(t);
  const bot = (name, roleKind) => saveTeamBot({ name, roleKind, engineId: 'pi-studio', enginePermissionMode: 'full_auto' });
  const lead = bot('Lead', 'lead');
  const worker = bot('Builder', 'worker');
  const input = { title: 'request', launchMode: 'autonomous', botPresetId: lead.id, prompt: 'create tests' };
  await assert.rejects(createAndStartThread(repo, input), /独立审查/);
  bot('Review', 'reviewer');
  await assert.rejects(createAndStartThread(repo, { ...input, botPresetId: worker.id }), /主控/);
  await assert.rejects(createAndStartThread(repo, { ...input, permissionMode: 'workspace_auto' }), /主控/);
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'retain');
  await assert.rejects(createAndStartThread(repo, input), /干净/);
  fs.unlinkSync(path.join(repo, 'untracked.txt'));
  const nodes = [{ key: 'a', title: 'first', assigneeName: worker.name },
    { key: 'b', title: 'second', assigneeName: 'invented' }];
  setThreadExecutorForTest(async ({ task }) => {
    assert.equal(task.fileAccess, 'read-only');
    return { status: 'completed', summary: '```pi-dag\n' + JSON.stringify({ nodes }) + '\n```' };
  });
  const manual = await createAndStartThread(repo, { ...input, launchMode: 'plan' });
  await waitForTeamExecutionsForTest();
  assert.equal(getThread(manual.id).internalSubstate, 'awaiting_plan');
  const automatic = await createAndStartThread(repo, input);
  await waitForTeamExecutionsForTest();
  assert.match(getThread(automatic.id).lastError, /自动分配失败/);
  assert.equal(listThreads(repo).filter(item => item.parentThreadId).length, 0);
});

test('switching thread model while running does not disrupt active turn and applies on next turn', async t => {
  const { repo } = createFixture(t);
  const { handleTeamThreadUpdate } = require('../../electron/main/domains/team/ipc.cjs');
  assert.equal(typeof handleTeamThreadUpdate, 'function');

  // 1. Built-in pi-studio thread: mid-run switch keeps current turn on model-a, next turn uses model-b.
  let releaseFirst;
  const firstStarted = new Promise(resolve => {
    setThreadExecutorForTest(async ({ bot }) => {
      if (bot.engineModel === 'demo/model-a') {
        resolve();
        await new Promise(done => { releaseFirst = done; });
        return { status: 'completed', summary: 'first turn done', modelRef: 'demo/model-a', sessionId: 'conv-1' };
      }
      return { status: 'completed', summary: `second:${bot.engineModel}:${bot.engineReasoning}`, modelRef: bot.engineModel, sessionId: 'conv-1' };
    });
  });

  const th = await createAndStartThread(repo, {
    title: 'mid-run switch',
    engineId: 'pi-studio',
    model: 'demo/model-a',
    reasoning: 'low',
    prompt: 'first turn',
  });
  await firstStarted;
  assert.equal(getThread(th.id).displayState, 'running');

  const updated = handleTeamThreadUpdate(th.id, { model: 'demo/model-b', reasoning: 'high' });
  assert.equal(updated.model, 'demo/model-b');
  assert.equal(updated.reasoning, 'high');
  assert.equal(getThread(th.id).displayState, 'running');

  releaseFirst();
  await waitForTeamExecutionsForTest();

  const afterFirst = getThread(th.id);
  assert.equal(afterFirst.model, 'demo/model-b');
  assert.equal(afterFirst.reasoning, 'high');
  const turnsAfterFirst = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn');
  assert.equal(turnsAfterFirst.at(-1)?.payload?.model, 'demo/model-a');

  sendThreadMessage(th.id, { content: 'second turn' });
  await waitForTeamExecutionsForTest();
  const turnsAfterSecond = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn');
  assert.equal(turnsAfterSecond.at(-1)?.content, 'second:demo/model-b:high');
  assert.equal(turnsAfterSecond.at(-1)?.payload?.model, 'demo/model-b');

  // 2. External CLI engine: mid-run switch clears engineSessionId when the active turn settles.
  let releaseCli;
  const cliStarted = new Promise(resolve => {
    setThreadExecutorForTest(async () => {
      resolve();
      await new Promise(done => { releaseCli = done; });
      return { status: 'completed', summary: 'cli turn done', sessionId: 'cli-sess-old' };
    });
  });
  const cliThread = await createAndStartThread(repo, {
    title: 'cli mid-run switch',
    engineId: 'codex',
    model: 'o3-mini',
    reasoning: 'medium',
    prompt: 'cli turn 1',
  });
  await cliStarted;
  handleTeamThreadUpdate(cliThread.id, { model: 'o4-mini', reasoning: 'high' });
  releaseCli();
  await waitForTeamExecutionsForTest();
  const settledCli = getThread(cliThread.id);
  assert.equal(settledCli.model, 'o4-mini');
  assert.equal(settledCli.reasoning, 'high');
  assert.equal(settledCli.engineSessionId, '');
});

test('persisted agent_turn steps preserve edit patches and compact tool arguments', async t => {
  const { repo } = createFixture(t);
  const samplePatch = [
    'diff --git a/app.py b/app.py',
    '--- a/app.py',
    '+++ b/app.py',
    '@@ -1,2 +1,2 @@',
    '-x = 1',
    '+x = 2',
  ].join('\n');
  setThreadExecutorForTest(async () => ({
    status: 'completed',
    summary: '已更新 app.py',
    transcript: [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'edit-1',
            name: 'edit',
            arguments: { path: path.join(repo, 'app.py'), edits: [{ oldText: 'x = 1', newText: 'x = 2' }] },
            patch: samplePatch,
            output: `Successfully replaced 1 block(s) in ${path.join(repo, 'app.py')}.`,
            status: 'completed',
          },
          { type: 'text', text: '已更新 app.py' },
        ],
      },
    ],
  }));
  const th = await createAndStartThread(repo, { title: 'edit diff trace', engineId: 'pi-studio', prompt: 'edit app.py' });
  await waitForTeamExecutionsForTest();
  const turn = listThreadEvents(th.id).filter(e => e.kind === 'agent_turn').at(-1);
  assert.ok(turn);
  const step = turn.payload.steps.find(s => s.kind === 'tool' && s.id === 'edit-1');
  assert.ok(step);
  assert.equal(step.patch, samplePatch);
  assert.equal(step.arguments?.path, path.join(repo, 'app.py'));
  const call = turn.payload.toolCalls.find(c => c.id === 'edit-1');
  assert.equal(call?.patch, samplePatch);
});

test('inspectThreadRuntimeLocation reports live HEAD without rebinding, and finalize cleans externally merged pi-team worktrees', async t => {
  const { repo } = createFixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const mainBranch = git('rev-parse', '--abbrev-ref', 'HEAD');

  // 1. Workspace-shared isolation thread reads live main workspace HEAD.
  const shared = createThread(repo, { title: 'shared loc', isolation: 'workspace' });
  const sharedLoc = await inspectThreadRuntimeLocation(shared);
  assert.equal(sharedLoc?.kind, 'shared');
  assert.equal(sharedLoc?.branch, mainBranch);

  // 2. Worktree-isolated thread with no active worktree yet reports worktree_pending based on live main branch.
  const pending = createThread(repo, { title: 'pending loc', isolation: 'worktree' });
  const pendingLoc = await inspectThreadRuntimeLocation(pending);
  assert.equal(pendingLoc?.kind, 'worktree_pending');
  assert.equal(pendingLoc?.baseBranch, mainBranch);
  assert.equal(getThread(pending.id).branchName, '');

  // 3. Active worktree reports live worktree HEAD, and auto-cleans if merged externally via bash.
  let worktreePath = '';
  setThreadExecutorForTest(async ({ worktreeInfo }) => {
    worktreePath = worktreeInfo.cwd;
    fs.writeFileSync(path.join(worktreePath, 'merged.txt'), 'done\n');
    execFileSync('git', ['add', 'merged.txt'], { cwd: worktreePath, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'worktree commit'], { cwd: worktreePath, stdio: 'pipe' });
    // Simulate AI running `git merge --ff-only` in the main repo via bash.
    execFileSync('git', ['merge', '--ff-only', worktreeInfo.branchName], { cwd: repo, stdio: 'pipe' });
    return { status: 'completed', summary: 'merged via bash' };
  });
  const th = await createAndStartThread(repo, { title: 'bash merge', isolation: 'worktree', prompt: 'commit and merge' });
  await waitForTeamExecutionsForTest();

  const settled = getThread(th.id);
  assert.equal(settled.worktreeId, '');
  assert.equal(settled.branchName, '');
  assert.equal(fs.existsSync(worktreePath), false);
  assert.equal(git('branch', '--list', 'pi-team/*'), '');
  const afterLoc = await inspectThreadRuntimeLocation(settled);
  assert.equal(afterLoc?.kind, 'worktree_pending');
  assert.equal(afterLoc?.baseBranch, mainBranch);
});
