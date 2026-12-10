/**
 * Public domain boundary for Browser (`electron/main/domains/browser`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const manifests = require('./manifest.cjs');

function create({ durable }) {
  const { createBrowserTools } = require('./extension.cjs');
  return new Map([
    ['builtin:studio-browser-tools', createBrowserTools(durable)],
  ]);
}

module.exports = defineLazyFacade({
  create,
  manifests,
}, [
  [() => require('./extension.cjs'), [
    'createBrowserTools',
  ]],
  [() => require('./service/queue.cjs'), [
    'endBrowserSession',
  ]],
  [() => require('./service/settings.cjs'), [
    'isBrowserAgentControlEnabled',
  ]],
]);
