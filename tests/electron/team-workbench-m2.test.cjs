const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  consumeDraftAnnotations,
  createTeamTask,
  deleteReviewAnnotation,
  dispatchTeamTask,
  getTeamTask,
  listReviewAnnotations,
  readWorktreeSetupStatus,
  resolveReviewAnnotation,
  runTaskVerification,
  runWorktreeCommand,
  saveReviewAnnotation,
  saveTeamBot,
  setTeamTaskExecutorForTest,
  steerTeamTask,
  trustWorktreeSetupConfig,
  waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-m2-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'project-m2');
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
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n', 'utf8');
    gitSync(repo, ['add', 'app.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'project-m2' });

  t.after(async () => {
    setTeamTaskExecutorForTest(null);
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

test('review annotations support dual scopes, structured prompt packaging, and auto-resolve after refinement', async (t) => {
  const { repo } = createFixture(t);
  const bot = saveTeamBot({ name: '前端专家', defaultIsolation: 'worktree' });
  const task = createTeamTask(repo, { title: '优化提交按钮', assigneeBotId: bot.id });

  // Single-conversation annotations work independently of team_task annotations.
  const convAnnot = saveReviewAnnotation({
    scopeKind: 'conversation',
    scopeId: 'conv-123',
    filePath: 'src/index.ts',
    side: 'right',
    startLine: 10,
    endLine: 12,
    codeSnippet: '10: const x = 1;',
    severity: 'suggestion',
    body: '建议拆成独立 helper',
  });
  assert.equal(listReviewAnnotations('conversation', 'conv-123').length, 1);
  assert.equal(listReviewAnnotations('team_task', task.id).length, 0);
  resolveReviewAnnotation(convAnnot.id, 'resolved');
  assert.equal(listReviewAnnotations('conversation', 'conv-123', { includeResolved: false }).length, 0);
  deleteReviewAnnotation(convAnnot.id);
  assert.equal(listReviewAnnotations('conversation', 'conv-123').length, 0);

  // Run #1 produces initial edit.
  const receivedPrompts = [];
  setTeamTaskExecutorForTest(async ({ worktreeInfo, prompt }) => {
    receivedPrompts.push(prompt);
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const value = 2;\n', 'utf8');
    return { status: 'completed', summary: 'Updated value' };
  });
  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getTeamTask(task.id).status, 'in_review');

  // Add 2 draft annotations on the team task.
  saveReviewAnnotation({
    scopeKind: 'team_task',
    scopeId: task.id,
    filePath: 'app.js',
    side: 'right',
    startLine: 1,
    endLine: 1,
    codeSnippet: '1: export const value = 2;',
    severity: 'must_fix',
    body: '请改为导出函数 getValue()',
  });
  saveReviewAnnotation({
    scopeKind: 'team_task',
    scopeId: task.id,
    filePath: 'app.js',
    side: 'right',
    startLine: 1,
    severity: 'question',
    body: '需要兼容旧的 value 导出吗？',
  });

  const batch = consumeDraftAnnotations('team_task', task.id, { summaryNote: '优先保证向后兼容' });
  assert.equal(batch.count, 2);
  assert.match(batch.prompt, /\[必改\] app\.js:L1/);
  assert.match(batch.prompt, /优先保证向后兼容/);
  assert.equal(listReviewAnnotations('team_task', task.id).every((a) => a.status === 'submitted'), true);

  // Dispatch review_feedback run -> Bot receives annotation prompt, and on completion annotations become resolved!
  dispatchTeamTask(task.id, { extraNote: batch.prompt, trigger: 'review_feedback' });
  await waitForTeamExecutionsForTest();

  assert.equal(receivedPrompts.length, 2);
  assert.match(receivedPrompts[1], /请改为导出函数 getValue/);
  assert.equal(listReviewAnnotations('team_task', task.id).every((a) => a.status === 'resolved'), true);
});

test('worktree-setup.json enforces trust digest, copies .env, injects PI_WORKTREE_PORT, and runs auto-verify & console', async (t) => {
  const { repo } = createFixture(t);
  fs.mkdirSync(path.join(repo, '.pi-studio'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.env.local'), 'SECRET_FLAG=dev-only\n', 'utf8');
  const setupPath = path.join(repo, '.pi-studio', 'worktree-setup.json');
  fs.writeFileSync(setupPath, JSON.stringify({
    copyFiles: ['.env.local', '../escape-attempt'],
    setupCommand: 'echo "PORT=$PI_WORKTREE_PORT" > .setup-ran',
    verifyCommand: 'test -f .env.local && test -n "$PI_WORKTREE_PORT"',
  }, null, 2), 'utf8');

  const untrusted = readWorktreeSetupStatus(repo);
  assert.equal(untrusted.exists, true);
  assert.equal(untrusted.trusted, false);
  assert.deepEqual(untrusted.config.copyFiles, ['.env.local']);

  const bot = saveTeamBot({ name: '后端专家', defaultIsolation: 'worktree' });
  const task1 = createTeamTask(repo, { title: 'Untrusted setup test', assigneeBotId: bot.id });

  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    // copyFiles runs safely even before setupCommand is trusted; setupCommand itself is skipped!
    assert.equal(fs.existsSync(path.join(worktreeInfo.cwd, '.env.local')), true);
    assert.equal(fs.existsSync(path.join(worktreeInfo.cwd, '.setup-ran')), false);
    assert.equal(worktreeInfo.setupSkippedUntrusted, true);
    return { status: 'completed', summary: 'Checked untrusted setup' };
  });
  dispatchTeamTask(task1.id);
  await waitForTeamExecutionsForTest();
  await assert.rejects(() => runTaskVerification(task1.id), /请先信任/);

  // Trust config -> hash matches -> setupCommand + verifyCommand execute automatically!
  const trusted = trustWorktreeSetupConfig(repo, true);
  assert.equal(trusted.trusted, true);

  const task2 = createTeamTask(repo, { title: 'Trusted setup & verify test', assigneeBotId: bot.id });
  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    assert.equal(worktreeInfo.setupRan, true);
    const marker = fs.readFileSync(path.join(worktreeInfo.cwd, '.setup-ran'), 'utf8');
    assert.match(marker, /^PORT=\d+/);
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'verified.txt'), 'ok\n', 'utf8');
    return { status: 'completed', summary: 'Done with setup' };
  });
  dispatchTeamTask(task2.id);
  await waitForTeamExecutionsForTest();

  const after2 = getTeamTask(task2.id);
  assert.equal(after2.status, 'in_review');
  assert.equal(after2.verifyStatus, 'passed');
  assert.equal(after2.verifySummary.exitCode, 0);

  // Interactive worktree console runs inside the isolated worktree with PI_WORKTREE_PORT injected.
  const cmdRes = await runWorktreeCommand(task2.id, 'cat .setup-ran');
  assert.equal(cmdRes.ok, true);
  assert.equal(cmdRes.isolated, true);
  assert.match(cmdRes.stdout, /^PORT=\d+/);
  assert.ok(cmdRes.port > 0);

  // Mutating worktree-setup.json invalidates previous trust automatically (SHA-256 hash mismatch).
  fs.writeFileSync(setupPath, JSON.stringify({ verifyCommand: 'echo tampered' }), 'utf8');
  assert.equal(readWorktreeSetupStatus(repo).trusted, false);
});

test('steerTeamTask dispatches manual refinement when task is idle', async (t) => {
  const { repo } = createFixture(t);
  const bot = saveTeamBot({ name: '架构师', defaultIsolation: 'workspace' });
  const task = createTeamTask(repo, { title: '接口优化', assigneeBotId: bot.id });

  const prompts = [];
  setTeamTaskExecutorForTest(async ({ prompt }) => {
    prompts.push(prompt);
    return { status: 'completed', summary: 'Steered run finished' };
  });

  const res = await steerTeamTask(task.id, '请顺手加上空值边界单测');
  assert.equal(res.mode, 'dispatched');
  await waitForTeamExecutionsForTest();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /请顺手加上空值边界单测/);
  assert.equal(getTeamTask(task.id).status, 'in_review');
});
