/**
 * Public domain boundary for Git (`electron/main/domains/git`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./git-file-preview.cjs'), [
    'previewGitVersion',
  ]],
  [() => require('./git-tools.cjs'), [
    'runGitCommand',
  ]],
  [() => require('./git-workspace.cjs'), [
    'parseWorktrees',
    'runGit',
  ]],
  [() => require('./worktree-space.cjs'), [
    'checkWorktreeSpace',
  ]],
  [() => require('./worktree-layout-migration.cjs'), [
    'migrateWorktreeLayouts',
  ]],
]);
