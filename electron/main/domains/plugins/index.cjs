/**
 * Public domain boundary for Plugins (`electron/main/domains/plugins`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./plugin-distribution.cjs'), [
    'pluginPathEnvPrefixes',
    'listInstalledPlugins',
  ]],
  [() => require('./plugin-icon.cjs'), [
    'readPluginIcon',
  ]],
]);
