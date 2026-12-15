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
  ...require('./permission-policy.cjs'),
  create,
  manifests,
}, [
  [() => require('./mode.cjs'), [
    'DEFAULT_MODE',
    'MODE_CATALOG',
    'MODES',
    'deletePermissionProfile',
    'evaluateTemporaryToolCall',
    'evaluateToolCall',
    'getPermissionProfilesSnapshot',
    'modeAvailable',
    'policyState',
    'previewProfileToolCall',
    'previewToolCall',
    'readMode',
    'rememberApproval',
    'resetPermissionProfile',
    'resetPolicy',
    'resolveContext',
    'savePermissionProfile',
    'selectPermissionProfile',
    'writeMode',
    'writePolicy',
  ]],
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
