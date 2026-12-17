const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  expandSecretReferences,
  isValidSecretName,
  redactSecretValues,
  secretReferences,
} = require('./vault-store.cjs');

const cachedSecrets = new Map();
let cacheWarmed = false;
let cacheFailed = false;
let lastWarmupDurationMs = 0;

function isSecretRedactionCacheReady() {
  return cacheWarmed;
}

function isSecretRedactionCacheFailed() {
  return cacheFailed;
}

function getLastSecretWarmupDurationMs() {
  return lastWarmupDurationMs;
}

function getCachedSecretValues() {
  return [...cachedSecrets.values()];
}

async function refreshSecretRedactionCache() {
  const startedNs = process.hrtime.bigint();
  try {
    const db = getStudioDatabase();
    const expectedNames = typeof db.listSecretNames === 'function' ? db.listSecretNames() : [];
    const secrets = await db.readSecretValuesAsync();
    const entries = Object.entries(secrets || {}).filter(([, value]) => typeof value === 'string' && value.length > 0);
    // If encrypted secrets exist in SQLite but safeStorage silently degraded to
    // empty projections (SECURE_STORAGE_UNAVAILABLE), stay fail-closed instead
    // of falsely marking the redaction cache as ready.
    if (expectedNames.length > 0 && entries.length < expectedNames.length) {
      cachedSecrets.clear();
      cacheWarmed = false;
      cacheFailed = true;
    } else {
      cachedSecrets.clear();
      for (const [name, value] of entries) {
        cachedSecrets.set(name, value);
      }
      cacheWarmed = true;
      cacheFailed = false;
    }
  } catch {
    // Keep cacheWarmed=false (fail-closed) and record explicit failure state
    // so the logger transitions to fail-closed skeleton mode instead of hanging forever.
    cacheWarmed = false;
    cacheFailed = true;
  } finally {
    lastWarmupDurationMs = Number((process.hrtime.bigint() - startedNs) / 1_000_000n);
  }
  return getCachedSecretValues().length;
}

function cacheMigratedSecrets(entries) {
  for (const [name, value] of entries) cachedSecrets.set(name, value);
}

function clearSecretRedactionCache() {
  cachedSecrets.clear();
  cacheWarmed = false;
  cacheFailed = false;
  lastWarmupDurationMs = 0;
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
  if (!normalizedValue.trim() || Buffer.byteLength(normalizedValue, 'utf8') > 64 * 1024) {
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
    throw new Error(error?.code === 'SECURE_STORAGE_UNAVAILABLE'
      ? '系统安全存储不可用，请解锁后重试。'
      : '密钥保存失败，请检查本机安全存储后重试。');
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
  cacheMigratedSecrets,
  clearSecretRedactionCache,
  getCachedSecretValues,
  getLastSecretWarmupDurationMs,
  isSecretRedactionCacheFailed,
  isSecretRedactionCacheReady,
  listSecrets,
  redactToolSecrets,
  refreshSecretRedactionCache,
  removeSecret,
  resolveToolSecrets,
  writeSecret,
};
