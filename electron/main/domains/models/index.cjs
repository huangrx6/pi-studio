/**
 * Public domain boundary for Models (`electron/main/domains/models`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./models.cjs'), [
    'concreteThinkingLevel',
    'sessionModelInfo',
    'validateThinkingLevel',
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
    'closeStudioModelsRuntime',
    'getStudioModelsRuntime',
    'getStudioModelsRuntimeSync',
    'rebuildStudioModels',
  ]],
  [() => require('./model-metadata.cjs'), [
    'loadCachedModelsDevCatalog',
    'loadModelsDevCatalog',
    'getModelsDevCacheInfo',
    'modelSources',
  ]],
  [() => require('./thinking-levels.cjs'), [
    'normalizeThinkingLevels',
    'THINKING_LEVELS',
  ]],
]);
