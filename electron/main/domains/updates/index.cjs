const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./updater.cjs'), [
    'openAndCheckForUpdates',
  ]],
]);
