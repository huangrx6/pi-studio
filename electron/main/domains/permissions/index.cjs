/**
 * Public domain boundary for Permissions (`electron/main/domains/permissions`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const manifests = require('./manifest.cjs');

function create({ durable }) {
  const { createPermissionsExtension } = require('./extension.cjs');
  return new Map([
    ['builtin:studio-permissions', createPermissionsExtension(durable)],
  ]);
}

module.exports = defineLazyFacade({
  ...require('./mode.cjs'),
  ...require('./permission-policy.cjs'),
  create,
  manifests,
}, [
  [() => require('./extension.cjs'), [
    'createPermissionsExtension',
  ]],
  [() => require('./confirmations.cjs'), [
    'listPendingConfirmations',
    'requestPolicyConfirmation',
    'resolveConfirmation',
    'subscribeConfirmations',
  ]],
]);
