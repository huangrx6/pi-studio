import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGitFileTree,
  collectTreeFolderIds,
  flattenVisibleTree,
} from '../../web/src/features/git/git-tree-model.ts';

function file(path) {
  return { path, index: ' ', worktree: 'M', conflict: false };
}

test('buildGitFileTree compacts single-child directories like IntelliJ IDEA and collects descendant files', () => {
  const files = [
    file('README.md'),
    file('web/src/features/git/GitChanges.tsx'),
    file('web/src/features/git/GitHistory.tsx'),
    file('web/src/features/terminal/TerminalPanel.tsx'),
  ];
  const tree = buildGitFileTree(files, true);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].kind, 'folder');
  assert.equal(tree[0].name, 'web/src/features');
  assert.equal(tree[0].id, 'web/src/features');
  assert.equal(tree[0].files.length, 3);
  assert.equal(tree[1].kind, 'file');
  assert.equal(tree[1].name, 'README.md');

  const childFolders = tree[0].children;
  assert.deepEqual(childFolders.map((node) => node.name), ['git', 'terminal']);
  assert.equal(childFolders[0].kind === 'folder' && childFolders[0].files.length, 2);
});

test('flattenVisibleTree respects collapsed folder state and depth indentation', () => {
  const files = [
    file('a/b/one.ts'),
    file('a/b/two.ts'),
    file('root.txt'),
  ];
  const tree = buildGitFileTree(files, true);
  const allFolders = collectTreeFolderIds(tree);
  assert.deepEqual(allFolders, ['a/b']);

  const expanded = flattenVisibleTree(tree, new Set());
  assert.deepEqual(
    expanded.map((row) => [row.kind, row.depth, row.node.name]),
    [
      ['folder', 0, 'a/b'],
      ['file', 1, 'one.ts'],
      ['file', 1, 'two.ts'],
      ['file', 0, 'root.txt'],
    ],
  );

  const collapsed = flattenVisibleTree(tree, new Set(['a/b']));
  assert.deepEqual(
    collapsed.map((row) => [row.kind, row.depth, row.node.name]),
    [
      ['folder', 0, 'a/b'],
      ['file', 0, 'root.txt'],
    ],
  );
});
