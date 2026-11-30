const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { manageWorktree } = require('../../electron/main/domains/git/git-worktrees.cjs');

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'studio-trees-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  await fs.mkdir(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-b', 'main'); git('config', 'user.name', 'QA'); git('config', 'user.email', 'qa@studio.invalid');
  await fs.writeFile(path.join(repo, '.gitignore'), '*.ignored\n');
  git('add', '.'); git('commit', '-m', 'base'); git('branch', 'available');
  const head = git('rev-parse', 'HEAD');
  const act = (kind, args, services) => manageWorktree(repo, { kind, ...args }, services);
  return { dir, repo, git, head, act };
}

test('create and open worktrees using new or available local branches without changing the source checkout', async t => {
  const { dir, repo, git, head, act } = await fixture(t);
  const options = await act('options');
  assert.deepEqual(options.branches, [{ name: 'available', head, occupied: false }, { name: 'main', head, occupied: true }]);
  const tree = await act('create', { mode: 'existing', name: 'available', folder: '已有 分支', head });
  assert.equal(await act('open', { path: tree }), tree);
  assert.equal(await act('open', { path: tree, expectedBranch: 'available' }), tree);
  await assert.rejects(act('open', { path: tree, expectedBranch: 'main' }), /分支已变化/);
  assert.equal(git('-C', tree, 'branch', '--show-current'), 'available');
  await assert.rejects(act('create', { mode: 'existing', name: 'available', folder: 'again' }), /使用/);
  const args = { mode: 'new', name: 'feature/新功能', folder: '新功能', head };
  await assert.rejects(act('create', { ...args, name: '-bad' }), /无效/);
  await assert.rejects(act('create', { ...args, folder: '../outside' }), /文件夹/);
  await assert.rejects(act('create', { ...args, folder: path.basename(repo) }), /已存在/);
  await assert.rejects(act('create', { ...args, head: 'outdated' }), /起点/);
  const added = await act('create', args);
  assert.equal(added, path.join(dir, args.folder));
  assert.equal(git('-C', added, 'branch', '--show-current'), args.name);
  assert.equal(git('branch', '--show-current'), 'main');
});

test('create from the selected local branch tip, including an occupied branch, and reject moved or missing bases', async t => {
  const { dir, repo, git, head, act } = await fixture(t);
  const occupied = path.join(dir, 'other-checkout');
  git('worktree', 'add', occupied, 'available');
  git('-C', occupied, 'commit', '--allow-empty', '-m', 'branch tip');
  const base = (await act('options')).branches.find(branch => branch.name === 'available');
  assert.ok(base.occupied);
  assert.notEqual(base.head, head);
  const input = { mode: 'new', name: 'review', folder: 'review', baseBranch: base.name, head: base.head };
  const added = await act('create', input);
  assert.equal(git('-C', added, 'rev-parse', 'HEAD'), base.head);
  assert.equal(git('-C', repo, 'rev-parse', 'HEAD'), head);
  git('-C', occupied, 'commit', '--allow-empty', '-m', 'later');
  const stale = { ...input, name: 'stale', folder: 'stale' };
  await assert.rejects(act('create', stale), /起点/);
  await assert.rejects(act('create', { ...stale, baseBranch: 'absent' }), /起点/);
  assert.equal(git('branch', '--list', 'stale'), '');
  await assert.rejects(fs.stat(path.join(dir, 'stale')), { code: 'ENOENT' });
});

test('preview and confirm removal of the exact checkout; retain files in trash and keep the branch', async t => {
  const { dir, repo, git, act } = await fixture(t);
  const tree = await act('create', { mode: 'existing', name: 'available', folder: 'preview' });
  await assert.rejects(act('inspect', { path: repo }), /主工作树/);
  await assert.rejects(act('inspect', { path: dir }), /不属于/);
  await assert.rejects(act('inspect', { path: tree, activeCwd: tree }), /先切换/);
  git('worktree', 'lock', tree);
  await assert.rejects(act('inspect', { path: tree }), /锁定/);
  git('worktree', 'unlock', tree);
  const clean = await act('inspect', { path: tree });
  const trash = path.join(dir, 'recycle');
  const recycle = { trashItem: item => fs.rename(item, trash) };
  await fs.writeFile(path.join(tree, 'local'), 'keep me');
  await fs.writeFile(path.join(tree, 'local.ignored'), 'ignored');
  await fs.writeFile(path.join(tree, '.gitignore'), '*.ignored\nother\n');
  git('-C', tree, 'add', '.gitignore');
  const review = await act('inspect', { path: tree });
  assert.equal(review.dirty.staged, 1);
  assert.equal(review.dirty.untracked, 1);
  assert.equal(review.ignored, true);
  await assert.rejects(act('remove', { path: tree, version: clean.version }, recycle), /已变化/);
  await assert.rejects(act('remove', { path: tree, version: review.version }, { trashItem: async () => { throw Error(); } }), /回收站/);
  assert.equal(await fs.readFile(path.join(tree, 'local'), 'utf8'), 'keep me');
  await act('remove', { path: tree, version: review.version }, recycle);
  assert.equal(await fs.readFile(path.join(trash, 'local'), 'utf8'), 'keep me');
  assert.equal(await fs.readFile(path.join(trash, 'local.ignored'), 'utf8'), 'ignored');
  assert.equal(git('rev-parse', 'available'), git('rev-parse', 'HEAD'));
  assert.doesNotMatch(git('worktree', 'list'), /preview/);
});

test('recheck ownership before removal and recover only the selected missing registration', async t => {
  const { dir, git, act } = await fixture(t);
  const tree = await act('create', { mode: 'existing', name: 'available', folder: 'old' });
  const other = await act('create', { mode: 'new', name: 'other', folder: 'other', head: git('rev-parse', 'HEAD') });
  await assert.rejects(act('inspect', { path: tree }, { assertUnused: () => { throw Error('still running'); } }), /still running/);
  const admin = git('-C', tree, 'rev-parse', '--absolute-git-dir');
  await fs.rename(tree, path.join(dir, 'recovered'));
  let rows = await act('list');
  assert.equal(rows.find(row => row.path === tree).unavailable, 'prunable');
  assert.equal(rows.find(row => row.path === other).unavailable, undefined);
  assert.equal((await act('options')).branches.find(row => row.name === 'available').occupied, true);
  await assert.rejects(act('open', { path: tree }), /目录已不存在/);
  await fs.mkdir(tree);
  git('-C', tree, 'init', '-q');
  await assert.rejects(act('inspect', { path: tree }), /另一个仓库/);
  await fs.rename(tree, path.join(dir, 'replacement'));
  await fs.mkdir(path.join(admin, 'modules'));
  await assert.rejects(act('inspect', { path: tree }), /子模块/);
  await fs.rmdir(path.join(admin, 'modules'));
  const review = await act('inspect', { path: tree });
  assert.equal(review.missing, true);
  await act('remove', { path: tree, version: review.version });
  rows = await act('list');
  assert.equal(rows.some(row => row.path === tree), false);
  assert.equal((await act('options')).branches.find(row => row.name === 'available').occupied, false);
  assert.equal(await act('open', { path: other }), other);
  assert.ok(git('rev-parse', 'available'));
});

test('a locked worktree on an unavailable volume stays registered without offering to open it', async t => {
  const { dir, git, act } = await fixture(t);
  const tree = await act('create', { mode: 'existing', name: 'available', folder: 'external' });
  git('worktree', 'lock', tree);
  assert.equal((await act('list')).find(row => row.path === tree).unavailable, undefined);
  await fs.rename(tree, path.join(dir, 'offline'));
  const record = (await act('list')).find(row => row.path === tree);
  assert.equal(record.locked, true);
  assert.equal(record.unavailable, 'inaccessible');
  await assert.rejects(act('inspect', { path: tree }), /锁定/);
});

test('selecting a worktree destination checks the target disk before any Git mutation', async t => {
  const { dir, repo, git, head, act } = await fixture(t);
  const parent = path.join(dir, 'another-disk');
  await fs.mkdir(parent);
  const args = { mode: 'new', name: 'external', folder: 'external', head };
  await assert.rejects(act('create', { ...args, parent: repo }), /以外/);
  const lowSpace = t.mock.method(fs, 'statfs', async (target) => {
    assert.equal(target, parent);
    return { bsize: 4096n, blocks: 20n, bavail: 0n };
  });
  await assert.rejects(act('create', { ...args, parent }), /空间不足/);
  assert.equal(git('branch', '--list', 'external'), '');
  lowSpace.mock.restore();
  assert.equal(await act('create', { ...args, parent }), path.join(parent, 'external'));
});
