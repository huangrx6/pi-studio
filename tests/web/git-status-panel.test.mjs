import assert from 'node:assert/strict';
import test from 'node:test';

const { resolveGitStatusSummary } = await import('../../web/src/features/git/git-status-panel-model.ts');

function makeStatus(overrides = {}) {
  return {
    available: true,
    branch: 'main',
    commit: 'abc1234',
    dirty: { staged: 0, unstaged: 0, untracked: 0, total: 0 },
    worktree: { path: '/workspace/repo', mainPath: '/workspace/repo', isWorktree: false },
    worktrees: [],
    ...overrides,
  };
}

test('single root repository hides repository tab and shows branch + worktree tabs', () => {
  const repo = { id: '.', name: 'pi-studio' };
  const summary = resolveGitStatusSummary({
    repositories: [repo],
    selected: repo,
    status: makeStatus({ dirty: { staged: 1, unstaged: 2, untracked: 0, total: 3 } }),
  });

  assert.equal(summary.showRepo, false);
  assert.equal(summary.repoLabel, 'pi-studio');
  assert.equal(summary.branchLabel, 'main');
  assert.equal(summary.dirtyCount, 3);
  assert.deepEqual(summary.tabs, ['branches', 'worktrees']);
  assert.equal(summary.defaultTab, 'branches');
});

test('multi-repo or nested repository combines repository, branch, and worktree into one panel', () => {
  const repos = [
    { id: 'deepseek-harness', name: 'deepseek-harness' },
    { id: 'dsh-workbench', name: 'dsh-workbench' },
  ];
  const summary = resolveGitStatusSummary({
    repositories: repos,
    selected: repos[0],
    status: makeStatus({
      branch: '',
      commit: '9f8e7d6',
      worktree: { path: '/workspace/wt-feat', mainPath: '/workspace/deepseek-harness', isWorktree: true },
    }),
  });

  assert.equal(summary.showRepo, true);
  assert.equal(summary.repoLabel, 'deepseek-harness');
  assert.equal(summary.branchLabel, '游离 9f8e7d6');
  assert.equal(summary.isDetached, true);
  assert.equal(summary.isLinkedWorktree, true);
  assert.deepEqual(summary.tabs, ['branches', 'worktrees', 'repositories']);
  assert.equal(summary.defaultTab, 'branches');
});

test('unavailable git status still allows switching repositories when nested or multiple repos exist', () => {
  const repos = [{ id: 'sub-repo', name: 'sub-repo' }];
  const summary = resolveGitStatusSummary({
    repositories: repos,
    selected: repos[0],
    status: { available: false },
  });

  assert.equal(summary.showRepo, true);
  assert.equal(summary.branchLabel, '');
  assert.deepEqual(summary.tabs, ['repositories']);
  assert.equal(summary.defaultTab, 'repositories');
});
