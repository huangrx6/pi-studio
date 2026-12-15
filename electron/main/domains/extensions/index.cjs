/**
 * Public domain boundary for Extensions (`electron/main/domains/extensions`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./studio-extensions.cjs'), [
    'autoUpdateOfficialExtensions',
    'ensureStudioExtensionIntegrity',
    'installBuiltinExtension',
    'reconcileStudioExtensionsForWorkspace',
    'reloadStudioExtensions',
    'uninstallStudioExtensions',
    'extensionComposerCommands',
    'purgeProjectWorkspaceState',
    'officialExtensionsSnapshot',
    'projectExtensionsDirectory',
    'userExtensionsDirectory',
    'availableExtensionRow',
    'contributionId',
    'executeStudioExtensionCommand',
    'extensionDataSource',
    'extensionHostSnapshot',
    'extensionUiSnapshot',
    'runtimeExtensionName',
    'temporarySafeExtensions',
    'waitForStudioExtensionsIdle',
  ]],
  [() => require('./extension-data-view.cjs'), [
    'closeConversationDataViewServices',
    'ExtensionDataViewError',
    'closeAllExtensionDataViewServices',
    'closeExtensionDataViewServices',
    'createExtensionDataViewService',
    'refreshExtensionDataViews',
    'registerExtensionDataViewService',
  ]],
  [() => require('./studio-extension-ui.cjs'), [
    'normalizeContentList',
  ]],
  [() => require('./extension-archive.cjs'), [
    'DEFAULT_ARCHIVE_LIMITS',
    'extractZipArchive',
    'inspectZipEntries',
    'sha256',
  ]],
  [() => require('./extension-consent.cjs'), [
    'requireExtensionConsent',
    'requireExtensionConsentAsync',
    'withExtensionConsent',
  ]],
  [() => require('./extension-package.cjs'), [
    'MANIFEST_NAME',
    'validateExtensionDirectory',
  ]],
  [() => require('./extension-semver.cjs'), [
    'compareSemver',
  ]],
  [() => require('./extension-view.cjs'), [
    'allowExtensionSubframeNavigation',
    'parseExtensionViewUrl',
  ]],
]);
