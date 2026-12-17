const { SECRET_REFERENCE, isValidSecretName, secretReferences } = require('./vault-store.cjs');

// Only a whole placeholder is an API key reference. Never reinterpret an
// existing literal key, or store its resolved replacement on credential refresh.
function providerCredential(value, db) {
  const name = /^\{\{secret:([A-Z][A-Z0-9_]{0,63})\}\}$/.exec(value)?.[1];
  if (!name) {
    if (/\{\{\s*secret\s*:/i.test(value)) throw new Error('API Key 只接受一个完整的密钥引用，例如 {{secret:API_KEY}}。');
    return { type: 'api_key', key: value };
  }
  requireNames([name], db);
  return { type: 'api_key', secretName: name };
}

function requireNames(names, db) {
  if (!names.length) return;
  const known = new Set(db.listSecretNames().map(item => item.name));
  const missing = names.filter(name => !known.has(name));
  if (missing.length) throw new Error(`密钥不存在，请先在「密钥管理」中添加：${missing.join('、')}`);
}

async function readNamedSecrets(names, db) {
  const values = await Promise.all(names.map(async name => {
    if (!isValidSecretName(name)) throw new Error('密钥名称无效');
    const value = await db.readSecretValueAsync(name);
    if (typeof value !== 'string' || !value) throw new Error(`无法读取密钥 ${name}，请检查「密钥管理」和系统安全存储。`);
    return [name, value];
  }));
  return Object.fromEntries(values);
}

async function resolveProviderCredential(credential, db) {
  if (credential?.type !== 'api_key' || !credential.secretName) return credential;
  const { secretName: name, ...rest } = credential;
  const values = await readNamedSecrets([name], db);
  const key = values[name].trim();
  if (!key || /[\r\n\0]/.test(key)) throw new Error('引用的密钥无法用作 API Key。');
  return { ...rest, key };
}

function connectionSecretNames(server) {
  const fields = [...Object.values(server.env || {}), ...Object.values(server.headers || {})];
  if (fields.some(field => /\{\{\s*secret\s*:/i.test(field.replace(SECRET_REFERENCE, '')))) {
    throw new Error('MCP 密钥引用格式无效，请使用 {{secret:NAME}}。');
  }
  return secretReferences(fields);
}

function validateConnectionSecrets(server, db) {
  requireNames(connectionSecretNames(server), db);
}

// Project only field identifiers. Literal keys, endpoints, arguments, headers
// and any text surrounding a placeholder must never enter the vault view.
async function configuredSecretUses(db) {
  const [credentials, servers] = await Promise.all([
    db.listCredentialsAsync({ strict: true }),
    db.listMcpServersAsync({ includeSecrets: true, strict: true }),
  ]);
  const uses = new Map();
  function add(name, usage) {
    if (!uses.has(name)) uses.set(name, []);
    uses.get(name).push(usage);
  }
  for (const { providerId, credential } of credentials) {
    if (credential?.type === 'api_key' && isValidSecretName(credential.secretName)) {
      add(credential.secretName, { kind: 'provider', id: providerId, field: 'API Key' });
    }
  }
  for (const server of servers) {
    for (const kind of ['env', 'headers']) {
      for (const [field, value] of Object.entries(server[kind] || {})) {
        for (const name of secretReferences(value)) add(name, { kind, id: server.name, field });
      }
    }
  }
  return uses;
}

module.exports = {
  providerCredential, resolveProviderCredential, readNamedSecrets, connectionSecretNames,
  validateConnectionSecrets, configuredSecretUses,
};
