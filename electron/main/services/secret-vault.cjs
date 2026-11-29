const { getStudioDatabase } = require('../core/studio-db.cjs');
const {
  expandSecretReferences,
  isValidSecretName,
  redactSecretValues,
  secretReferences,
} = require('../core/secret-vault.cjs');

const cachedSecrets = new Map();
let cacheWarmed = false;
let cacheFailed = false;

function isSecretRedactionCacheReady() {
  return cacheWarmed;
}

function isSecretRedactionCacheFailed() {
  return cacheFailed;
}

function getCachedSecretValues() {
  return [...cachedSecrets.values()];
}

async function refreshSecretRedactionCache() {
  try {
    const secrets = await getStudioDatabase().readSecretValuesAsync();
    cachedSecrets.clear();
    for (const [name, value] of Object.entries(secrets || {})) {
      if (typeof value === 'string' && value.length > 0) {
        cachedSecrets.set(name, value);
      }
    }
    cacheWarmed = true;
    cacheFailed = false;
  } catch {
    // Keep cacheWarmed=false (fail-closed) and record explicit failure state
    // so the logger transitions to fail-closed skeleton mode instead of hanging forever.
    cacheWarmed = false;
    cacheFailed = true;
  }
  return getCachedSecretValues().length;
}

function clearSecretRedactionCache() {
  cachedSecrets.clear();
  cacheWarmed = false;
  cacheFailed = false;
}

function listSecrets() {
  return getStudioDatabase().listSecretNames();
}

async function writeSecret({ name, value } = {}) {
  const normalizedName = typeof name === 'string' ? name.trim() : '';
  const normalizedValue = typeof value === 'string' ? value : '';
  if (!isValidSecretName(normalizedName)) {
    throw new Error('凭据名称必须以大写字母开头，只能包含大写字母、数字和下划线');
  }
  if (!normalizedValue || Buffer.byteLength(normalizedValue, 'utf8') > 64 * 1024) {
    throw new Error('凭据值不能为空，且不能超过 64KB');
  }
  // Synchronously populate cache before the async write completes so concurrent
  // logs emitted during or right after writeSecret never leak the new value.
  const hadPrevious = cachedSecrets.has(normalizedName);
  const previous = cachedSecrets.get(normalizedName);
  cachedSecrets.set(normalizedName, normalizedValue);
  try {
    return await getStudioDatabase().writeSecretValueAsync(normalizedName, normalizedValue);
  } catch (error) {
    if (hadPrevious) cachedSecrets.set(normalizedName, previous);
    else cachedSecrets.delete(normalizedName);
    throw error;
  }
}

function removeSecret(name) {
  if (!isValidSecretName(name)) throw new Error('凭据名称无效');
  getStudioDatabase().deleteSecretValue(name);
  cachedSecrets.delete(name);
}

async function resolveToolSecrets(argumentsValue) {
  const referenced = secretReferences(argumentsValue);
  if (referenced.length === 0) {
    return {
      arguments: argumentsValue,
      referenced,
      expanded: false,
      redact: (value) => value,
    };
  }
  const secrets = await getStudioDatabase().readSecretValuesAsync();
  const resolved = expandSecretReferences(argumentsValue, secrets);
  return {
    arguments: resolved.value,
    referenced,
    expanded: true,
    redact: (value) => redactSecretValues(value, secrets),
  };
}

async function redactToolSecrets(value) {
  return redactSecretValues(value, await getStudioDatabase().readSecretValuesAsync());
}

module.exports = {
  clearSecretRedactionCache,
  getCachedSecretValues,
  isSecretRedactionCacheFailed,
  isSecretRedactionCacheReady,
  listSecrets,
  redactToolSecrets,
  refreshSecretRedactionCache,
  removeSecret,
  resolveToolSecrets,
  writeSecret,
};
