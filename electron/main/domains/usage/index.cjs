const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const manifests = require('./manifest.cjs');

function create({ durable }) {
  return new Map([
    ['builtin:studio-metrics', durable.defineExtension({ name: 'studio-metrics' })],
  ]);
}

module.exports = defineLazyFacade({
  ...require('./runtime.cjs'),
  create,
  manifests,
}, [
  [() => require('./pricing-engine.cjs'), [
    'DEFAULT_USD_TO_CNY_RATE',
    'PRICING_STATUSES',
    'extractCatalogCost',
    'normalizeCurrency',
    'normalizeFxRate',
    'normalizeModelPricingConfig',
    'normalizeProviderBillingConfig',
    'resolveModelPricing',
  ]],
  [() => require('./request-events.cjs'), [
    'handleCompletedModelRequest',
    'recordBoardDiagramRequest',
    'readUsageCurrencySettings',
    'recalculateModelCosts',
  ]],
  [() => require('./usage-totals.cjs'), [
    'modelUsageTotals',
  ]],
]);
