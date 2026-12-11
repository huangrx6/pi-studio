/**
 * Public domain boundary for Network (`electron/main/domains/network`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./network.cjs'), [
    'initializeNetwork',
    'networkService',
  ]],
]);
