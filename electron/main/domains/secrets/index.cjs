/**
 * Public domain boundary for Secrets (`electron/main/domains/secrets`).
 */
const { defineLazyFacade } = require('../../core/domain-facade.cjs');

module.exports = defineLazyFacade({}, [
  [() => require('./secret-vault.cjs'), [
    'getCachedSecretValues',
    'getLastSecretWarmupDurationMs',
    'isSecretRedactionCacheFailed',
    'isSecretRedactionCacheReady',
    'redactToolSecrets',
    'resolveToolSecrets',
  ]],
  [() => require('../../core/secure-value.cjs'), [
    'SECURE_STORAGE_UNAVAILABLE',
    'decryptValue',
    'decryptValueAsync',
    'encryptValue',
    'encryptValueAsync',
    'isEncryptedEnvelope',
    'secureStorageAsyncAvailable',
    'secureStorageAvailable',
  ]],
  [() => require('./sensitive-input-guard.cjs'), [
    'guardSensitiveInput',
  ]],
  [() => require('./secret-tool-runtime.cjs'), [
    'createSecretAwareRegistry',
  ]],
]);
