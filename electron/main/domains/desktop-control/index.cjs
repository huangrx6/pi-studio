/**
 * Public domain boundary for Desktop Control (`electron/main/domains/desktop-control`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const manifests = require('./manifest.cjs');

function create({ durable, observeDesktopRun }) {
  const { createDesktopControlTools } = require('./extension.cjs');
  return new Map([
    ['builtin:studio-desktop-control', createDesktopControlTools(durable, observeDesktopRun)],
  ]);
}

module.exports = defineLazyFacade({
  create,
  manifests,
}, [
  [() => require('./extension.cjs'), [
    'createDesktopControlTools',
  ]],
  [() => require('./service/policy.cjs'), [
    'clearSessionAllowApps',
    'getDesktopControlPreferences',
  ]],
]);
