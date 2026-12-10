/**
 * Public domain boundary for Models (`electron/main/domains/models`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./models.cjs'), [
    'availableModels',
    'defaultModelRef',
    'enabledRuntimeModel',
    'modelInfo',
    'modelInfoFor',
    'providerBaseUrl',
    'resolveProviderApiKey',
    'runtimeModelFor',
    'splitModelRef',
  ]],
  [() => require('./studio-models.cjs'), [
    'getStudioModelsRuntime',
    'getStudioModelsRuntimeSync',
    'rebuildStudioModels',
  ]],
  [() => require('./model-metadata.cjs'), [
    'loadCachedModelsDevCatalog',
    'modelSources',
  ]],
  [() => require('./thinking-levels.cjs'), [
    'normalizeThinkingLevels',
  ]],
]);
