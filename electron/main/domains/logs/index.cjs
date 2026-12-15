/**
 * Public domain boundary for Logs (`electron/main/domains/logs`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./log-redaction.cjs'), ['redactString']],
  [() => require('./app-logger.cjs'), [
    'getAppLogger',
  ]],
]);
