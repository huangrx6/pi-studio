/**
 * Public domain boundary for Terminal (`electron/main/domains/terminal`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./terminal-replay.cjs'), [
    'createTerminalReplay',
  ]],
]);
