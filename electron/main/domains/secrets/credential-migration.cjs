const { decryptValueAsync, encryptValueAsync } = require('../../core/secure-value.cjs');
const { isValidSecretName, secretReferences } = require('./vault-store.cjs');
const { cacheMigratedSecrets } = require('./secret-vault.cjs');

const credentialField = /^(?:key|(?:.*[-_])?(?:(?:api|access|private|secret|auth|service)[-_]?key|token|secret|password|passwd|pwd|auth|authorization|credential|credentials|cookie))$/i;
const stale = '配置已发生变化，请重新扫描后再迁移。';

function literal(value) {
  return typeof value === 'string' && value.trim() && !/[\r\n\0]|\{\{|\$\{/.test(value)
    && Buffer.byteLength(value, 'utf8') <= 64 * 1024;
}

function candidateLabel(kind, id, field) {
  if (kind === 'provider') return id + '_API_KEY';
  const service = id.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  const key = field.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
  return 'MCP_' + (key.startsWith(service + '_') ? key : service + '_' + key);
}

function allocateName(label, reserved) {
  const base = label.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const stem = /^[A-Z]/.test(base) ? base : 'KEY_' + base;
  let name = stem.slice(0, 64);
  for (let i = 2; reserved.has(name); i++) {
    const suffix = '_' + i;
    name = stem.slice(0, 64 - suffix.length) + suffix;
  }
  reserved.add(name);
  return name;
}

async function decode(encoded) {
  const value = await decryptValueAsync(JSON.parse(encoded));
  if (value == null) throw new Error('无法解密');
  return value;
}

// The private plan lives only for the duration of one IPC request. A subsequent
// commit re-derives every value and destination from the database, never the UI.
async function planMigration(db) {
  const source = db.credentialMigrationSource();
  const existing = new Map();
  const reserved = new Set();
  const candidates = [];
  let skipped = 0;
  for (const row of source.secrets) {
    const value = await decode(row.value);
    if (typeof value !== 'string' || !isValidSecretName(row.name)) throw new Error('密钥损坏');
    reserved.add(row.name);
    if (!existing.has(value)) existing.set(value, row.name);
  }
  for (const row of source.providers) {
    const credential = await decode(row.value);
    if (credential.secretName) reserved.add(credential.secretName);
    if (credential.type !== 'api_key' || credential.secretName || !literal(credential.key)
      || credential.key !== credential.key.trim()) {
      skipped++;
      continue;
    }
    candidates.push({ kind: 'provider', id: row.id, field: 'API Key', value: credential.key, credential, recommended: true });
  }
  for (const server of source.servers) {
    for (const kind of ['env', 'headers']) {
      const map = await decode(server[kind]);
      if (typeof map !== 'object' || Array.isArray(map)) throw new Error('MCP 设置损坏');
      for (const [field, raw] of Object.entries(map)) {
        for (const name of secretReferences(raw)) reserved.add(name);
        if (!literal(raw)) { skipped++; continue; }
        // Keep the HTTP scheme outside the secret so the same token can also
        // be used as a provider key or environment variable.
        const prefix = kind === 'headers' ? raw.match(/^(?:Bearer|Basic|Token)[ \t]+/i)?.[0] || '' : '';
        const value = raw.slice(prefix.length);
        if (!value.trim()) { skipped++; continue; }
        const recommended = (credentialField.test(field) || Boolean(prefix)) && value.length >= 4;
        candidates.push({ kind, id: server.name, field, value, map, prefix, recommended });
      }
    }
  }
  // Give recognized credentials first choice of the shared name.
  candidates.sort((a, b) => Number(b.recommended) - Number(a.recommended));
  const byValue = new Map(existing);
  const items = candidates.map(({ kind, id, field, value, recommended }, index) => {
    if (!byValue.has(value)) {
      byValue.set(value, allocateName(candidateLabel(kind, id, field), reserved));
    }
    return { index, kind, id, field, recommended, name: byValue.get(value), reuse: existing.has(value) };
  });
  return { candidates, preview: { revision: source.revision, items, skipped } };
}

async function previewCredentialMigration(db) {
  try {
    return (await planMigration(db)).preview;
  } catch {
    throw new Error('无法读取凭据，请检查本机安全存储后重试。');
  }
}

async function commitCredentialMigration(db, input) {
  const { revision, indices } = input ?? {};
  if (!Array.isArray(indices) || !indices.length) throw new Error('请选择要迁移的配置。');
  const plan = await planMigration(db).catch(() => null);
  if (!plan) throw new Error('无法读取凭据，未迁移任何配置。');
  const { preview, candidates } = plan;
  if (revision !== preview.revision || indices.some(i => !Number.isSafeInteger(i) || !candidates[i])) throw new Error(stale);

  const selected = new Set(indices);
  const additions = new Map();
  const reused = new Set();
  const providers = new Map();
  const servers = new Map();
  for (const index of selected) {
    const { name, reuse } = preview.items[index];
    const { kind, id, field, value, map, prefix, credential } = candidates[index];
    if (reuse) reused.add(name);
    else additions.set(name, value);
    if (kind === 'provider') {
      const { key, ...rest } = credential;
      providers.set(id, { ...rest, secretName: name });
    } else {
      map[field] = prefix + '{{secret:' + name + '}}';
      if (!servers.has(id)) servers.set(id, {});
      servers.get(id)[kind] = map;
    }
  }
  let committed;
  try {
    const seal = entries => Promise.all([...entries].map(async ([id, value]) => [id, await encryptValueAsync(value)]));
    const sealedServers = [];
    for (const [id, maps] of servers) {
      sealedServers.push([id, Object.fromEntries(await seal(Object.entries(maps)))]);
    }
    committed = db.commitCredentialMigration({
      revision, secrets: await seal(additions), providers: await seal(providers), servers: sealedServers,
    });
  } catch {
    throw new Error('加密或保存失败，未迁移任何配置。请检查系统安全存储后重试。');
  }
  if (!committed) throw new Error(stale);
  cacheMigratedSecrets(additions);
  const result = { migrated: selected.size, created: additions.size, reused: reused.size };
  if (servers.size) {
    try {
      await require('../mcp/index.cjs').refreshMigratedMcp([...servers.keys()]);
    } catch {
      result.refreshFailed = true;
    }
  }
  return result;
}

module.exports = { previewCredentialMigration, commitCredentialMigration };
