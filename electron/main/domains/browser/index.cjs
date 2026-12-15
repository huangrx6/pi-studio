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
    'getBrowserTabStates',
    'isBrowserControlPaused',
    'subscribeBrowserControl',
    'endBrowserSession',
  ]],
  [() => require('./service/settings.cjs'), [
    'getBrowserPreferences',
    'isBrowserAgentControlEnabled',
  ]],
  [() => require('./local-html.cjs'), [
    'isAllowedLocalHtmlUrl',
  ]],
  [() => require('./service/open-target.cjs'), [
    'resolveBrowserOpenUrl',
  ]],
  [() => require('./service/tabs.cjs'), [
    'adoptBrowserTabs',
    'unregisterBrowserTab',
  ]],
]);
