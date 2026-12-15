const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { installElectronSafeStorage } = require('./helpers/electron-safe-storage.cjs');
const {
  createStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const {
  applyManagedWorktree,
  cleanupManagedWorktrees,
  completeManagedWorktree,
  createManagedWorktree,
  discardManagedWorktree,
  discardManagedWorktreesForConversations,
  externalWorktreeStorageRoots,
  inspectManagedWorktree,
  listManagedWorktrees,
  reactivateManagedWorktree,
  acquireManagedWorktree,
  reconcileManagedWorktreesForChildren,
} = require('../../electron/main/domains/subagents/index.cjs');

installElectronSafeStorage(test);

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-managed-worktrees-'));

function runGit(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepository(name) {
  const repository = path.join(temporary, name);
  fs.mkdirSync(repository, { recursive: true });
  runGit(repository, ['init']);
  runGit(repository, ['config', 'user.name', 'Pi Studio Test']);
  runGit(repository, ['config', 'user.email', 'test@pi-studio.invalid']);
  fs.writeFileSync(path.join(repository, 'tracked.txt'), 'base\n');
  fs.writeFileSync(path.join(repository, 'untouched.txt'), 'untouched\n');
  runGit(repository, ['add', '.']);
  runGit(repository, ['commit', '-m', 'initial']);
  return repository;
}

test.after(() => {
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('concurrent creation respects capacity and repeated IDs reuse one tree', async () => {
  const repository = createRepository('concurrent');
  const userDataPath = path.join(temporary, 'user-data-concurrent');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const options = { database, userDataPath };
  const input = { id: 'concurrent-a', parentConversationId: '1', workspace: repository, limit: 1 };
  try {
    const [a, b] = await Promise.all([createManagedWorktree(input, options), createManagedWorktree(input, options)]);
    assert.equal(a.path, b.path);
    const results = await Promise.allSettled([
      createManagedWorktree({ ...input, id: 'concurrent-b' }, options),
      createManagedWorktree({ ...input, id: 'concurrent-c' }, options),
    ]);
    assert.ok(results.every((result) => result.status === 'rejected' && /待处理工作树/.test(result.reason.message)));
    assert.equal(database.listManagedWorktrees().length, 1);
  } finally { database.close(); }
});

test('a stale completed child snapshot cannot clean a new worktree allocated to its follow-up', async () => {
  const workspace = createRepository('stale-inspector');
  const userDataPath = path.join(temporary, 'user-data-stale-inspector');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const options = { database, userDataPath };
  const owner = { workspace, parentConversationId: '8', childConversationId: '9', limit: 1 };
  try {
    const first = await acquireManagedWorktree('', { ...owner, id: 'tree-one' }, options);
    const stale = [{ key: 'conversation:9', worktreeId: first.id, status: 'completed' }];
    await completeManagedWorktree(first.id, {}, options);
    const next = await acquireManagedWorktree(first.id, { ...owner, id: 'tree-two' }, options);
    await reconcileManagedWorktreesForChildren(stale, options);
    // A poll can also read the new child context alongside the old reporter's end time.
    await reconcileManagedWorktreesForChildren([{ ...stale[0], worktreeId: next.id, updatedAt: next.updatedAt - 1 }], options);
    assert.equal(database.getManagedWorktree(next.id).status, 'active');
    assert.ok(fs.existsSync(next.path));
  } finally { database.close(); }
});

test('public conversation ownership cleans up correctly and unusual filenames stay intact', async () => {
  const repository = createRepository('public-owner');
  const userDataPath = path.join(temporary, 'user-data-owner');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const options = { database, userDataPath };
  try {
    const owner = database.insertConversation({ id: '200', kind: 'conversation', workspace: repository });
    const record = await createManagedWorktree({ id: 'public-owned', parentConversationId: owner.publicId, workspace: repository }, options);
    const filename = '中文\twith\nnewline.txt';
    fs.writeFileSync(path.join(record.path, filename), 'content\n');
    const detail = await inspectManagedWorktree(record.id, options);
    assert.equal(detail.files[0].path, filename);
    assert.equal(detail.files[0].status, 'added');
    const cleaned = await discardManagedWorktreesForConversations([200], { force: true }, options);
    assert.equal(cleaned.removed, 1);
    assert.equal(fs.existsSync(record.path), false);
    assert.equal(database.getManagedWorktree(record.id), undefined);
  } finally { database.close(); }
});

test('worktree lifecycle uses a temporary index and applies without staging user files', async () => {
  const repository = createRepository('apply');
  const userDataPath = path.join(temporary, 'user-data-apply');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const serviceOptions = { database, userDataPath };
  try {
    const created = await createManagedWorktree({
      id: 'parent-1:task-1',
      parentConversationId: 'parent-1',
      childConversationId: 'child-1',
      name: 'fix parser',
      workspace: repository,
    }, serviceOptions);
    assert.equal(created.status, 'active');
    assert.equal(created.repositoryRoot, fs.realpathSync(repository));
    assert.ok(fs.existsSync(path.join(created.path, 'tracked.txt')));

    fs.writeFileSync(path.join(created.path, 'tracked.txt'), 'isolated\n');
    fs.writeFileSync(path.join(created.path, 'new-file.txt'), 'created by child\n');
    const finished = await completeManagedWorktree(created.id, {
      status: 'finished',
    }, serviceOptions);
    assert.equal(finished.status, 'finished');

    const detail = await inspectManagedWorktree(created.id, serviceOptions);
    assert.equal(detail.changed, true);
    assert.equal(detail.changedFiles, 2);
    assert.match(detail.patch, /new-file\.txt/);

    const applied = await applyManagedWorktree(created.id, serviceOptions);
    assert.equal(applied.changedFiles, 2);
    assert.equal(fs.readFileSync(path.join(repository, 'tracked.txt'), 'utf8'), 'isolated\n');
    assert.equal(fs.readFileSync(path.join(repository, 'new-file.txt'), 'utf8'), 'created by child\n');
    assert.equal(runGit(repository, ['diff', '--cached', '--name-only']), '');
    assert.equal(database.getManagedWorktree(created.id).status, 'applied');
    assert.equal(fs.existsSync(created.path), false);
    await assert.rejects(reactivateManagedWorktree(created.id, serviceOptions), /已被处理/);
  } finally {
    database.close();
  }
});

test('unchanged child worktrees are reclaimed automatically', async () => {
  const repository = createRepository('unchanged');
  const userDataPath = path.join(temporary, 'user-data-unchanged');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const serviceOptions = { database, userDataPath };
  try {
    const created = await createManagedWorktree({
      id: 'parent-2:task-1',
      parentConversationId: 'parent-2',
      name: 'inspect',
      workspace: repository,
    }, serviceOptions);
    const completed = await completeManagedWorktree(created.id, {
      status: 'finished',
    }, serviceOptions);
    assert.equal(completed.status, 'removed');
    assert.equal(fs.existsSync(created.path), false);
    assert.equal((await listManagedWorktrees({}, serviceOptions)).length, 0);
  } finally {
    database.close();
  }
});

test('apply conflicts preserve the finished worktree for retry or discard', async () => {
  const repository = createRepository('conflict');
  const userDataPath = path.join(temporary, 'user-data-conflict');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const serviceOptions = { database, userDataPath };
  try {
    const created = await createManagedWorktree({
      id: 'parent-3:task-1',
      parentConversationId: 'parent-3',
      name: 'conflict',
      workspace: repository,
    }, serviceOptions);
    fs.writeFileSync(path.join(created.path, 'tracked.txt'), 'child version\n');
    await completeManagedWorktree(created.id, { status: 'finished' }, serviceOptions);
    fs.writeFileSync(path.join(repository, 'tracked.txt'), 'user version\n');

    await assert.rejects(
      () => applyManagedWorktree(created.id, serviceOptions),
      /无法应用工作树改动/,
    );
    assert.equal(database.getManagedWorktree(created.id).status, 'finished');
    assert.equal(fs.existsSync(created.path), true);

    const discarded = await discardManagedWorktree(created.id, {}, serviceOptions);
    assert.equal(discarded.ok, true);
    assert.equal(database.getManagedWorktree(created.id).status, 'discarded');
    assert.equal(fs.existsSync(created.path), false);
  } finally {
    database.close();
  }
});

test('startup cleanup removes orphan directories below the managed root', async () => {
  const repository = createRepository('cleanup');
  const userDataPath = path.join(temporary, 'user-data-cleanup');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const serviceOptions = { database, userDataPath };
  try {
    const created = await createManagedWorktree({
      id: 'parent-4:task-1',
      parentConversationId: 'parent-4',
      name: 'cleanup',
      workspace: repository,
    }, serviceOptions);
    const orphan = path.join(path.dirname(created.path), 'orphan-directory');
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, 'orphan.txt'), 'orphan');
    fs.rmSync(created.path, { recursive: true, force: true });

    const result = await cleanupManagedWorktrees(serviceOptions);
    assert.ok(result.removed >= 1);
    assert.equal(fs.existsSync(orphan), false);
    assert.equal(runGit(repository, ['worktree', 'list', '--porcelain']).includes(created.path), false);
  } finally {
    database.close();
  }
});

test('external worktrees stay registered while disconnected and still apply after returning', async () => {
  const repository = createRepository('external');
  const data = fs.mkdtempSync(path.join(temporary, 'external-data-'));
  const disk = fs.realpathSync(fs.mkdtempSync(path.join(temporary, 'external-drive-')));
  const database = createStudioDatabase(path.join(data, 'studio.sqlite'));
  const options = { database, userDataPath: data };
  const input = { id: 'external-a', parentConversationId: '1', workspace: repository, worktreeParent: disk };
  try {
    await assert.rejects(createManagedWorktree({ ...input, worktreeParent: repository }, options), /仓库以外/);
    const tree = await createManagedWorktree(input, options);
    assert.equal(tree.storageRoot, path.join(disk, 'Pi-Studio-worktrees'));
    assert.deepEqual(externalWorktreeStorageRoots(database), [tree.storageRoot]);
    assert.equal(path.dirname(path.dirname(tree.path)), tree.storageRoot);
    assert.match(runGit(repository, ['worktree', 'list', '--porcelain']), /locked/);
    fs.writeFileSync(path.join(tree.path, 'child.txt'), 'external');
    await completeManagedWorktree(tree.id, { status: 'finished' }, options);
    fs.renameSync(disk, disk + '-offline');
    assert.deepEqual(externalWorktreeStorageRoots(database), [tree.storageRoot]);
    await cleanupManagedWorktrees(options);
    assert.equal(database.getManagedWorktree(tree.id).status, 'finished');
    await assert.rejects(createManagedWorktree(input, options), /重新连接/);
    await assert.rejects(discardManagedWorktree(tree.id, {}, options), /重新连接/);
    fs.renameSync(disk + '-offline', disk);
    await applyManagedWorktree(tree.id, options);
    assert.equal(fs.readFileSync(path.join(repository, 'child.txt'), 'utf8'), 'external');
    assert.deepEqual(externalWorktreeStorageRoots(database), []);
    assert.equal(fs.existsSync(tree.path), false);
  } finally { database.close(); }
});

test('worktree cleanup never follows a replaced root into another disk', async t => {
  const dir = fs.mkdtempSync(path.join(temporary, 'replaced-root-'));
  const external = fs.mkdtempSync(path.join(temporary, 'external-directory-'));
  const saved = path.join(external, 'a12345678901', 'valuable');
  fs.mkdirSync(saved, { recursive: true });
  const database = createStudioDatabase(path.join(dir, 'studio.sqlite'));
  t.after(() => database.close());
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.symlinkSync(external, path.join(dir, 'data', 'worktrees'), 'junction');
  await assert.rejects(cleanupManagedWorktrees({ database, userDataPath: dir }), /根目录已被替换/);
  assert.equal(fs.existsSync(saved), true);
});

test('a full machine retains dirty worktrees and releases capacity only when an owner settles one', async () => {
  const workspace = createRepository('retained-repo');
  const other = createRepository('second-repo');
  const userDataPath = path.join(temporary, 'user-data-retention');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const options = { database, userDataPath };
  try {
    const input = { parentConversationId: '12', name: 'retained', workspace };
    const dirty = await createManagedWorktree({ ...input, id: 'dirty' }, options);
    fs.writeFileSync(path.join(dirty.path, 'tracked.txt'), 'keep me\n');
    await completeManagedWorktree(dirty.id, {}, options);
    // Represent 31 other retained trees in the host's authoritative inventory.
    for (let i = 1; i < 32; i++) database.insertManagedWorktree({ ...dirty, id: 'older-' + i,
      path: path.join(userDataPath, 'older-' + i), status: 'finished' });
    const next = { ...input, id: 'new', workspace: other };
    await assert.rejects(createManagedWorktree(next, options), /32 个工作树/);
    assert.equal(fs.readFileSync(path.join(dirty.path, 'tracked.txt'), 'utf8'), 'keep me\n');
    await discardManagedWorktree(dirty.id, { force: true }, options);
    assert.equal((await createManagedWorktree(next, options)).status, 'active');
  } finally { database.close(); }
});

test('branch name sanitization handles CJK titles, ellipsis, consecutive dots, and .lock suffixes', async () => {
  const { prepareThreadWorktree } = require('../../electron/main/domains/team/index.cjs');
  const workspace = createRepository('branch-sanitize');
  const userDataPath = path.join(temporary, 'user-data-branch-sanitize');
  const database = createStudioDatabase(path.join(userDataPath, 'studio.sqlite'));
  const options = { database, userDataPath };
  try {
    const first = await createManagedWorktree({
      id: 'branch-ellipsis',
      parentConversationId: '30',
      workspace,
      name: 't1-帮我审查一下当前项目...',
      branchName: 'pi-team/t1----...',
    }, options);
    assert.equal(first.branchName, 'pi-team/t1');
    assert.equal(runGit(first.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'pi-team/t1');

    const second = await createManagedWorktree({
      id: 'branch-lock',
      parentConversationId: '30',
      workspace,
      name: 't2-foo..bar.lock',
      branchName: 'pi-team/t2-foo..bar.lock',
    }, options);
    assert.equal(second.branchName, 'pi-team/t2-foo-bar');
    assert.equal(runGit(second.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'pi-team/t2-foo-bar');

    const prepared = await prepareThreadWorktree({
      id: 'team-cjk-thread',
      seqNo: 3,
      workspace,
      kind: 'standalone',
      isolation: 'worktree',
      title: '帮我审查一下当前项目有哪些没有用的文件、代码片段、资产等等...',
      branchName: '',
      baseBranch: '',
      worktreeId: '',
      durableConversationId: '',
    }, options);
    assert.equal(prepared.isolated, true);
    assert.equal(prepared.branchName, 'pi-team/t3-thread');
    assert.equal(runGit(prepared.cwd, ['rev-parse', '--abbrev-ref', 'HEAD']), 'pi-team/t3-thread');
  } finally { database.close(); }
});
