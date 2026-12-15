/**
 * Public domain boundary for Workspace (`electron/main/domains/workspace`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./workspace-settings.cjs'), [
    'deleteWorkspaceScopedSettings',
  ]],
  [() => require('./workspace.cjs'), [
    'fileReferenceContext',
    'SEARCH_IGNORED_DIRS',
    'readAbsoluteFile',
    'workspaceFile',
  ]],
  [() => require('./file-change-events.cjs'), [
    'publishFileChanges',
  ]],
  [() => require('./file-preview.cjs'), [
    'previewFromBytes',
    'previewReadSize',
    'readFilePreview',
    'readFilePreviewAt',
  ]],
  [() => require('./file-target.cjs'), [
    'assertNotProtected',
    'expandUserPath',
    'resolveUserTarget',
  ]],
  [() => require('./mac-apps.cjs'), [
    'applicationIcon',
    'installedAppMappings',
  ]],
  [() => require('./workbench-refresh.cjs'), [
    'WORKBENCH_REFRESH_SCOPES',
    'refreshWorkbenchViews',
  ]],
  [() => require('./workspace-tree-directory.cjs'), [
    'describeWorkspaceTrees',
  ]],
]);
