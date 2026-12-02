const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { clearWorkspaceTreeCache, describeWorkspaceTrees } = require('../../electron/main/domains/workspace/workspace-tree-directory.cjs');

test('only registered checkout roots are grouped; a removed checkout keeps its own identity after restart', async t => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sidebar-projects-')));
  const dbPath = path.join(directory, 'studio.sqlite');
  let db = createStudioDatabase(dbPath);
  t.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const main = path.join(directory, 'project');
  const linked = path.join(directory, 'issue');
  const child = path.join(main, 'inside');
  const plain = path.join(directory, 'notes');
  for (const cwd of [main, child, plain]) fs.mkdirSync(cwd);
  function git(...args) { execFileSync('git', ['-C', main, ...args], { stdio: 'ignore' }); }
  git('init', '-b', 'trunk');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'initial');
  git('worktree', 'add', '-b', 'fix/issue', linked);
  const workspaces = [main, linked, child, plain].map(cwd => db.upsertWorkspace({ cwd }));
  const rows = await describeWorkspaceTrees(workspaces, db);
  assert.deepEqual(rows[0].worktree, { projectRoot: main, main: true, branch: 'trunk', detached: false });
  assert.deepEqual(rows[1].worktree, { projectRoot: main, main: false, branch: 'fix/issue', detached: false });
  assert.equal(rows[2].worktree, undefined);
  assert.equal(rows[3].worktree, undefined);
  git('worktree', 'remove', linked);
  db.close();
  db = createStudioDatabase(dbPath);
  const removed = (await describeWorkspaceTrees(workspaces, db))[1];
  assert.deepEqual(removed.worktree, rows[1].worktree);
  assert.equal(removed.cwd, linked);
  assert.equal(removed.missing, true);
  assert.equal(db.listWorkspaces().length, workspaces.length);
});

test('transient empty or timed-out git worktree output preserves stored branch identity and branch switches invalidate cache', async t => {
  clearWorkspaceTreeCache();
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tree-resilience-')));
  const dbPath = path.join(directory, 'studio.sqlite');
  const db = createStudioDatabase(dbPath);
  t.after(() => { clearWorkspaceTreeCache(); db.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const repo = path.join(directory, 'wenxi');
  fs.mkdirSync(repo);
  function git(...args) { execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' }); }
  git('init', '-b', 'dev');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'init');

  const workspaces = [db.upsertWorkspace({ cwd: repo })];
  const initial = await describeWorkspaceTrees(workspaces, db);
  assert.deepEqual(initial[0].worktree, { projectRoot: repo, main: true, branch: 'dev', detached: false });

  // Simulate empty or partial stdout (e.g. interrupted git process under load):
  // stored branch record must remain intact rather than being overwritten with null.
  const emptyResult = await describeWorkspaceTrees(workspaces, db, {
    runGit: async () => ({ stdout: '', error: null }),
  });
  assert.deepEqual(emptyResult[0].worktree, initial[0].worktree);
  assert.deepEqual(db.workspaceTreeRecords().get(repo), initial[0].worktree);

  const mismatchedResult = await describeWorkspaceTrees(workspaces, db, {
    runGit: async () => ({ stdout: 'worktree /some/other/path\0HEAD 12345678\0branch refs/heads/other\0\0', error: null }),
  });
  assert.deepEqual(mismatchedResult[0].worktree, initial[0].worktree);
  assert.deepEqual(db.workspaceTreeRecords().get(repo), initial[0].worktree);

  // Switching branches updates .git/HEAD, invalidating the short TTL cache immediately.
  git('checkout', '-b', 'feature/fast-switch');
  const afterBranchSwitch = await describeWorkspaceTrees(workspaces, db);
  assert.equal(afterBranchSwitch[0].worktree.branch, 'feature/fast-switch');
});
