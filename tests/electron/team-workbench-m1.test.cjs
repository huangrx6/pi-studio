const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase, SCHEMA_VERSION } = require('../../electron/main/core/studio-db.cjs');
const { findSubagentProfile, listSubagentProfiles, saveSubagentProfile } = require('../../electron/main/domains/subagents/index.cjs');
const {
  applySquadToProject,
  createTeamTask,
  deleteTeamBotTemplate,
  deliverTaskWorktree,
  discardTaskWorktree,
  dispatchTeamTask,
  getTeamBot,
  getTeamSettings,
  getTeamTask,
  importTeamBotFromSubagent,
  inspectTaskDiff,
  listTaskRuns,
  listTeamBotTemplates,
  listTeamSquads,
  recoverTeamTasksOnStartup,
  saveTeamBot,
  saveTeamBotTemplate,
  saveTeamSettings,
  setSubagentActiveCounterForTest,
  setTeamTaskDependencies,
  setTeamTaskExecutorForTest,
  teamOverview,
  updateTeamTask,
  waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-m1-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'project-a');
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
    fs.writeFileSync(path.join(repo, 'README.md'), '# Demo Project\n', 'utf8');
    gitSync(repo, ['add', 'README.md']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'project-a' });

  t.after(async () => {
    setTeamTaskExecutorForTest(null);
    setSubagentActiveCounterForTest(null);
    await waitForTeamExecutionsForTest();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, userData, repo, studio };
}

test('SQLite v46 migration upgrades v45 tables without losing legacy team_bots or rooms', (t) => {
  const { repo, studio } = createFixture(t);
  assert.equal(Number(studio.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 46);

  // Simulate a v45 database by recreating minimal legacy team tables and dropping new v46 tables.
  studio.db.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE review_annotations;
    DROP TABLE team_room_messages;
    DROP TABLE team_board_task_runs;
    DROP TABLE team_board_task_dependencies;
    DROP TABLE team_board_tasks;
    DROP TABLE team_squads;
    DROP TABLE team_room_bots;
    DROP TABLE team_rooms;
    DROP TABLE team_bots;
    CREATE TABLE team_bots (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE team_rooms (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, name TEXT NOT NULL);
    CREATE TABLE team_room_bots (room_id TEXT NOT NULL, bot_id TEXT NOT NULL, position INTEGER NOT NULL, PRIMARY KEY (room_id, bot_id));
    INSERT INTO team_bots(id, name) VALUES ('legacy-bot', '老成员');
    INSERT INTO team_rooms(id, workspace, name) VALUES ('legacy-room', '${repo.replace(/'/g, "''")}', '老群聊');
    INSERT INTO team_room_bots(room_id, bot_id, position) VALUES ('legacy-room', 'legacy-bot', 0);
    PRAGMA user_version = 45;
    PRAGMA foreign_keys = ON;
  `);

  closeStudioDatabase();
  const upgraded = getStudioDatabase();
  assert.equal(Number(upgraded.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);

  const overview = teamOverview(repo);
  assert.equal(overview.bots.length, 1);
  assert.equal(overview.bots[0].id, 'legacy-bot');
  assert.equal(overview.bots[0].name, '老成员');
  assert.equal(overview.bots[0].roleKind, 'worker');
  assert.equal(overview.rooms.length, 1);
  assert.deepEqual(overview.rooms[0].botIds, ['legacy-bot']);
  assert.equal(overview.squads.length, 3);
});

test('team bots stay independent from subagent profiles and support deep-copy import & squad apply', (t) => {
  const { repo } = createFixture(t);
  const starter = listSubagentProfiles()[0];
  assert.ok(starter);

  const imported = importTeamBotFromSubagent(starter.id, { roleKind: 'reviewer' });
  assert.equal(imported.name, starter.name);
  assert.equal(imported.roleKind, 'reviewer');
  assert.equal(imported.description, starter.description);

  // Editing the Team Bot must NOT mutate the source SubagentProfile.
  const edited = saveTeamBot({
    id: imported.id,
    name: imported.name,
    description: '团队专属审阅职责',
    instructions: '仅对团队任务分支做安全审查',
  });
  assert.equal(edited.description, '团队专属审阅职责');
  const sourceAfter = findSubagentProfile(starter.id);
  assert.notEqual(sourceAfter.description, '团队专属审阅职责');

  // Editing the SubagentProfile must NOT mutate the Team Bot.
  saveSubagentProfile({
    ...sourceAfter,
    description: '单聊专用新说明',
  });
  assert.equal(getTeamBot(imported.id).description, '团队专属审阅职责');

  // Built-in squads can be applied to a project to provision bots + room in one step.
  const squads = listTeamSquads();
  assert.equal(squads.length, 3);
  const applied = applySquadToProject(repo, squads[0].id, { roomName: '支付重构战情室' });
  assert.equal(applied.room.name, '支付重构战情室');
  assert.equal(applied.room.botIds.length, squads[0].members.length);
  assert.ok(applied.createdBotIds.length >= 3);
});

test('task DAG rejects cycles and orchestrator respects independent + global concurrency caps', async (t) => {
  const { repo } = createFixture(t);
  const botA = saveTeamBot({ name: '前端 A', defaultIsolation: 'workspace', runtimeOverrides: { maxConcurrent: 2 } });
  const botB = saveTeamBot({ name: '后端 B', defaultIsolation: 'workspace', runtimeOverrides: { maxConcurrent: 2 } });

  const t1 = createTeamTask(repo, { title: '前置接口', assigneeBotId: botA.id });
  const t2 = createTeamTask(repo, { title: '前端联调', assigneeBotId: botB.id, dependsOnIds: [t1.id] });
  const t3 = createTeamTask(repo, { title: '独立重构', assigneeBotId: botB.id });

  assert.equal(t1.seqNo, 1);
  assert.equal(t2.seqNo, 2);
  assert.deepEqual(t2.blockedByOpenIds, [t1.id]);

  // Cycle A -> B -> A must be rejected.
  assert.throws(() => setTeamTaskDependencies(t1.id, [t2.id]), /循环引用/);

  // Configure team cap = 2, global cap = 3, and simulate 2 active single-chat subagents.
  // Only 1 team task can run until active subagents drop.
  saveTeamSettings({ maxConcurrentTasks: 2, globalConcurrencyCap: 3 });
  let simulatedSubagents = 2;
  setSubagentActiveCounterForTest(() => simulatedSubagents);

  const started = [];
  const gates = new Map();
  setTeamTaskExecutorForTest(async ({ task }) => {
    started.push(task.id);
    await new Promise((resolve) => gates.set(task.id, resolve));
    return { status: 'completed', summary: `done ${task.seqNo}`, tokens: 100, costUsd: 0.01 };
  });

  dispatchTeamTask(t1.id);
  dispatchTeamTask(t2.id); // blocked by t1
  dispatchTeamTask(t3.id); // ready, but global cap (3 - 2 = 1) holds it queued!

  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(started, [t1.id]);
  assert.equal(getTeamTask(t1.id).status, 'in_progress');
  assert.equal(getTeamTask(t2.id).status, 'queued');
  assert.equal(getTeamTask(t3.id).status, 'queued');

  // Drop active subagents to 0 -> global cap opens, t3 starts while t2 stays blocked by t1.
  simulatedSubagents = 0;
  gates.get(t1.id)();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(getTeamTask(t1.id).status, 'in_review');
  assert.ok(started.includes(t3.id));
  assert.equal(getTeamTask(t2.id).status, 'queued');

  // Marking t1 done unlocks t2 automatically!
  updateTeamTask(t1.id, { status: 'done' });
  const { pumpTeamQueue } = require('../../electron/main/domains/team/index.cjs');
  await pumpTeamQueue();
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(started.includes(t2.id));

  gates.get(t3.id)?.();
  gates.get(t2.id)?.();
  await waitForTeamExecutionsForTest();
  assert.equal(getTeamTask(t2.id).status, 'in_review');
  assert.equal(getTeamTask(t3.id).status, 'in_review');
  assert.equal(listTaskRuns(t1.id).length, 1);
});

test('named-branch worktree lifecycle supports diff inspection, merge delivery, apply delivery, and discard', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const coder = saveTeamBot({ name: '全栈开发', defaultIsolation: 'worktree', runtimeOverrides: { maxConcurrent: 2 } });

  // Task 1: modify in isolated worktree -> inspect diff -> deliver via merge
  const task1 = createTeamTask(repo, { title: 'Add hello file', assigneeBotId: coder.id });
  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    assert.equal(worktreeInfo.isolated, true);
    assert.match(worktreeInfo.branchName, /^pi-team\/t1-/);
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'hello.txt'), 'hello from team worktree\n', 'utf8');
    return { status: 'completed', summary: 'Created hello.txt', tokens: 250, costUsd: 0.02 };
  });

  dispatchTeamTask(task1.id);
  await waitForTeamExecutionsForTest();

  const reviewed1 = getTeamTask(task1.id);
  assert.equal(reviewed1.status, 'in_review');
  assert.match(reviewed1.branchName, /^pi-team\/t1-/);
  assert.equal(fs.existsSync(path.join(repo, 'hello.txt')), false);

  const diff1 = await inspectTaskDiff(task1.id);
  assert.equal(diff1.changed, true);
  assert.equal(diff1.changedFiles, 1);
  assert.match(diff1.patch, /hello from team worktree/);

  const merged = await deliverTaskWorktree(task1.id, { mode: 'merge' });
  assert.equal(merged.ok, true);
  assert.equal(merged.mode, 'merge');
  assert.equal(fs.readFileSync(path.join(repo, 'hello.txt'), 'utf8'), 'hello from team worktree\n');
  assert.equal(getTeamTask(task1.id).status, 'done');
  assert.equal(getTeamSettings().defaultDeliveryByWorkspace[path.resolve(repo)], 'merge');

  // Task 2: modify in isolated worktree -> deliver via apply (leaves uncommitted change in main)
  const task2 = createTeamTask(repo, { title: 'Add apply file', assigneeBotId: coder.id });
  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'applied.txt'), 'applied patch\n', 'utf8');
    return { status: 'completed', summary: 'Created applied.txt' };
  });
  dispatchTeamTask(task2.id);
  await waitForTeamExecutionsForTest();

  const applied = await deliverTaskWorktree(task2.id, { mode: 'apply' });
  assert.equal(applied.ok, true);
  assert.equal(fs.readFileSync(path.join(repo, 'applied.txt'), 'utf8'), 'applied patch\n');
  assert.equal(getTeamSettings().defaultDeliveryByWorkspace[path.resolve(repo)], 'apply');

  // Task 3: discard worktree cleanly
  const task3 = createTeamTask(repo, { title: 'Discardable draft', assigneeBotId: coder.id });
  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'draft.txt'), 'temporary\n', 'utf8');
    return { status: 'completed', summary: 'Draft' };
  });
  dispatchTeamTask(task3.id);
  await waitForTeamExecutionsForTest();
  const discarded = await discardTaskWorktree(task3.id, { markCancelled: true });
  assert.equal(discarded.ok, true);
  assert.equal(discarded.task.worktreeId, '');
  assert.equal(discarded.task.status, 'cancelled');
  assert.equal(fs.existsSync(path.join(repo, 'draft.txt')), false);
});

test('startup recovery converts interrupted in_progress tasks into blocked with clear message', (t) => {
  const { repo } = createFixture(t);
  const bot = saveTeamBot({ name: '后端' });
  const task = createTeamTask(repo, { title: '中断恢复测试', assigneeBotId: bot.id, status: 'in_progress' });
  const result = recoverTeamTasksOnStartup();
  assert.equal(result.recovered, 1);
  const after = getTeamTask(task.id);
  assert.equal(after.status, 'blocked');
  assert.match(after.lastError, /中断/);
});

test('custom team bot templates persist in SQLite and support create, update, list, and delete', (t) => {
  createFixture(t, { withGit: false });

  assert.equal(listTeamBotTemplates().length, 0);

  const created = saveTeamBotTemplate({
    name: 'OpenCode 全栈模板',
    title: '端到端开发',
    category: 'engineering',
    avatarId: 'bot-mint-cube',
    roleKind: 'worker',
    engineId: 'opencode',
    engineModel: 'opencode-go/deepseek-v4.1-flash',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['Worktree 隔离', '闭环验证'],
    description: '基于 OpenCode 的主力研发模板',
    instructions: '先写最小测试再落地代码',
  });
  assert.ok(created.id);
  assert.equal(created.builtin, false);
  assert.equal(created.engineId, 'opencode');
  assert.equal(created.engineModel, 'opencode-go/deepseek-v4.1-flash');
  assert.deepEqual(created.tags, ['Worktree 隔离', '闭环验证']);

  const updated = saveTeamBotTemplate({
    id: created.id,
    name: 'OpenCode 全栈模板 v2',
    category: 'custom',
    tags: ['自定义', '全栈'],
  });
  assert.equal(updated.id, created.id);
  assert.equal(updated.name, 'OpenCode 全栈模板 v2');
  assert.equal(updated.category, 'custom');
  assert.equal(updated.engineId, 'opencode');

  const listed = listTeamBotTemplates();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'OpenCode 全栈模板 v2');

  const del = deleteTeamBotTemplate(created.id);
  assert.equal(del.ok, true);
  assert.equal(listTeamBotTemplates().length, 0);
});
