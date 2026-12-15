const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./device-storage.cjs'), [
    'createDeviceStorageService',
    'updateCacheDirectory',
  ]],
]);
