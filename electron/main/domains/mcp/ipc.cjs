const path = require('node:path');
const os = require('node:os');
const { ipcMain, shell } = require('electron');
const { DEFAULT_CWD } = require('../../core/state.cjs');
const { normalizeExternalHttpUrl, normalizeSecureHttpUrl } = require('../../core/external-url.cjs');
const { validateConnectionSecrets } = require('../secrets/index.cjs');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const {
  authorizeMcpServer,
  clearMcpOAuth,
  invalidateMcpConnection,
  mcpSnapshot,
  testMcpConnection,
} = require('./index.cjs');
const { settingsWithRuntime } = require('../../services/settings-refresh.cjs');

// Credential changes must retire the old authenticated connection before a
// read-only recovery can publish fresh state. Keep failed invalidations pending.
const pendingMcpOAuthInvalidations = new Map();

async function readMcpSettingsWithRuntime(cwd) {
  try {
    for (const [name, revision] of pendingMcpOAuthInvalidations) {
      await invalidateMcpConnection(name);
      if (pendingMcpOAuthInvalidations.get(name) === revision) pendingMcpOAuthInvalidations.delete(name);
    }
    const snapshot = await settingsWithRuntime(cwd, 'MCP 配置');
    if (snapshot.runtimeRefresh?.status === 'error' || snapshot.runtimeRefresh?.failedSessions > 0) {
      throw new Error('MCP runtime projection requires refresh');
    }
    return snapshot;
  } catch {
    throw new Error('MCP 刷新未完成，请稍后重试。');
  }
}

async function committedMcpProjection(cwd) {
  try {
    return { committed: true, projection: { status: 'ready', value: await readMcpSettingsWithRuntime(cwd) } };
  } catch {
    return { committed: true, projection: { status: 'error', message: 'MCP 配置已保存，但运行时与列表刷新未完成。请重试刷新。' } };
  }
}

function stringMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => typeof entry === 'string')
      .map(([key, entry]) => [key.trim(), entry]),
  );
}

function parseSecretLines(value, current, keyPattern) {
  const next = {};
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [rawKey, rawValue] of Object.entries(value)) {
      const key = String(rawKey).trim();
      const entry = String(rawValue ?? '').trim();
      if (!keyPattern.test(key)) continue;
      if (entry) next[key] = entry;
      else if (typeof current[key] === 'string') next[key] = current[key];
    }
    return next;
  }
  for (const line of String(value || '').split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const entry = line.slice(index + 1).trim();
    if (!keyPattern.test(key)) continue;
    if (entry) next[key] = entry;
    else if (typeof current[key] === 'string') next[key] = current[key];
  }
  return next;
}

function normalizeToolExposure(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result = {};
  for (const [rawPattern, rawExposure] of Object.entries(value).slice(0, 256)) {
    const pattern = String(rawPattern).trim().slice(0, 160);
    if (!pattern || !['direct', 'deferred', 'hidden'].includes(rawExposure)) continue;
    result[pattern] = rawExposure;
  }
  return result;
}

function normalizeMcpInput(input = {}, current = {}) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name)) {
    throw new Error('MCP 名称需要 1–64 个字母、数字、横线或下划线');
  }
  const transport = input.transport === 'http' ? 'http' : 'stdio';
  const args = Array.isArray(input.args)
    ? input.args.map((item) => String(item)).filter(Boolean)
    : String(input.args || '').split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  const currentEnv = stringMap(current.env);
  const currentHeaders = stringMap(current.headers);
  const env = input.clearEnv
    ? {}
    : parseSecretLines(input.env, currentEnv, /^[A-Za-z_][A-Za-z0-9_]*$/);
  const headers = input.clearHeaders
    ? {}
    : parseSecretLines(input.headers, currentHeaders, /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/);
  const command = transport === 'stdio' ? String(input.command || '').trim() : '';
  const rawCwd = transport === 'stdio' ? String(input.mcpCwd || '').trim() : '';
  const expandedCwd = rawCwd === '~'
    ? os.homedir()
    : rawCwd.startsWith(`~${path.sep}`)
      ? path.join(os.homedir(), rawCwd.slice(2))
      : rawCwd;
  if (expandedCwd && !path.isAbsolute(expandedCwd)) {
    throw new Error('MCP 工作目录必须使用绝对路径或以 ~/ 开头；Studio 的 MCP 连接是应用级共享连接。');
  }
  const url = transport === 'http'
    ? normalizeSecureHttpUrl(input.url, { label: 'MCP 地址' })
    : '';
  if (transport === 'stdio' && !command) throw new Error('stdio MCP 需要启动命令');
  const exposure = ['direct', 'deferred', 'hidden'].includes(input.exposure)
    ? input.exposure
    : current.exposure || 'deferred';
  const timeoutSeconds = Math.max(
    1,
    Math.min(3_600, Number(input.timeoutSeconds) || current.timeoutSeconds || 60),
  );
  return {
    name,
    transport,
    command,
    args,
    cwd: expandedCwd,
    url,
    description: String(input.description || '').trim().slice(0, 1_200),
    env,
    headers,
    exposure,
    toolExposure: normalizeToolExposure(input.toolExposure),
    timeoutSeconds,
    enabled: input.enabled !== false,
  };
}

// Only reproduce known public template forms. Other values (including
// arbitrary prefixes/suffixes) keep the existing KEY= keep-value contract.
function editableLines(map = {}) {
  return Object.keys(map).sort().map(key => {
    const value = map[key];
    const reference = value.replace(/^(?:Bearer|Basic|Token)[ \t]+/i, '');
    const visible = /^\{\{secret:[A-Z][A-Z0-9_]{0,63}\}\}$/.test(reference);
    return `${key}=${visible ? value : ''}`;
  }).join('\n');
}

function registerMcpIpc() {
  ipcMain.handle('pi:mcp-config', async (_event, name) => {
    const server = await getStudioDatabase().getMcpServerAsync(name, { includeSecrets: true });
    if (!server) throw new Error('MCP 不存在');
    return {
      name: server.name,
      transport: server.transport,
      command: server.command,
      args: server.args,
      cwd: server.cwd,
      url: server.url,
      description: server.description,
      env: editableLines(server.env),
      headers: editableLines(server.headers),
      envKeys: Object.keys(server.env || {}).sort(),
      headerKeys: Object.keys(server.headers || {}).sort(),
      exposure: server.exposure,
      toolExposure: server.toolExposure,
      timeoutSeconds: server.timeoutSeconds,
      enabled: server.enabled,
    };
  });

  ipcMain.handle('pi:test-mcp', async (_event, input = {}) => {
    const db = getStudioDatabase();
    const current = await db.getMcpServerAsync(input?.originalName || input?.name, { includeSecrets: true }) || {};
    return testMcpConnection(normalizeMcpInput(input, current));
  });

  ipcMain.handle('pi:test-saved-mcp', async (_event, name) => {
    const server = await getStudioDatabase().getMcpServerAsync(name, { includeSecrets: true });
    if (!server) throw new Error('MCP 不存在');
    return testMcpConnection(server);
  });

  ipcMain.handle('pi:mcp-oauth-start', async (_event, { name, cwd } = {}) => {
    const db = getStudioDatabase();
    const stored = await db.getMcpServerAsync(name, { includeSecrets: true });
    if (!stored) throw new Error('MCP 不存在');
    if (stored.transport !== 'http') throw new Error('只有 HTTP MCP 可以使用 OAuth');
    const server = {
      ...stored,
      url: normalizeSecureHttpUrl(stored.url, {
        label: `MCP「${stored.name}」地址`,
      }),
    };
    try {
      await authorizeMcpServer(server, async (url) => {
        await shell.openExternal(normalizeExternalHttpUrl(url));
      });
    } catch {
      throw new Error('OAuth 授权未完成，请检查连接后重试。');
    }
    pendingMcpOAuthInvalidations.set(stored.name, Symbol());
    return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:mcp-oauth-logout', async (_event, { name, cwd } = {}) => {
    const server = await getStudioDatabase().getMcpServerAsync(name, { includeSecrets: true });
    if (!server) throw new Error('MCP 不存在');
    if (server.transport !== 'http') throw new Error('只有 HTTP MCP 可以使用 OAuth');
    const url = normalizeSecureHttpUrl(server.url, { label: `MCP「${server.name}」地址` });
    try { clearMcpOAuth(url); } catch {
      throw new Error('OAuth 凭据未能清除，请重试。');
    }
    pendingMcpOAuthInvalidations.set(server.name, Symbol());
    return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:add-mcp', async (_event, input) => {
    const db = getStudioDatabase();
    if (Object.hasOwn(db, 'upsertMcpServer')) {
      db.transaction(() => {
        const current = db.getMcpServer(input?.originalName || input?.name, { includeSecrets: true }) || {};
        const next = normalizeMcpInput(input, current);
        validateConnectionSecrets(next, db);
        if (input?.originalName && input.originalName !== next.name && db.getMcpServer(next.name)) {
          throw new Error('目标 MCP 名称已被使用，请换一个名称。');
        }
        const normalizedName = next.name.replace(/[^A-Za-z0-9_]/g, '_');
        const collision = db.listMcpServers().find((server) => (
          server.name !== input?.originalName
          && server.name !== next.name
          && server.name.replace(/[^A-Za-z0-9_]/g, '_') === normalizedName
        ));
        if (collision) {
          throw new Error(`MCP 名称「${next.name}」与「${collision.name}」会映射到同一工具命名空间，请换一个名称`);
        }
        db.upsertMcpServer(next);
        if (input?.originalName && input.originalName !== next.name) db.removeMcpServer(input.originalName, next.name);
      });
      return committedMcpProjection(typeof input?.cwd === 'string' ? input.cwd : DEFAULT_CWD);
    }
    const current = await db.getMcpServerAsync(input?.originalName || input?.name, { includeSecrets: true }) || {};
    const next = normalizeMcpInput(input, current);
    validateConnectionSecrets(next, db);
    if (input?.originalName && input.originalName !== next.name && await db.getMcpServerAsync(next.name)) {
      throw new Error('目标 MCP 名称已被使用，请换一个名称。');
    }
    const normalizedName = next.name.replace(/[^A-Za-z0-9_]/g, '_');
    const collision = (await db.listMcpServersAsync()).find((server) => (
      server.name !== input?.originalName
      && server.name !== next.name
      && server.name.replace(/[^A-Za-z0-9_]/g, '_') === normalizedName
    ));
    if (collision) {
      throw new Error(`MCP 名称「${next.name}」与「${collision.name}」会映射到同一工具命名空间，请换一个名称`);
    }
    await db.upsertMcpServerAsync(next, input?.originalName || next.name);
    return committedMcpProjection(typeof input?.cwd === 'string' ? input.cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:remove-mcp', async (_event, name, cwd) => {
    const db = getStudioDatabase();
    if (Object.hasOwn(db, 'removeMcpServer')) {
      db.transaction(() => {
        if (!db.getMcpServer(name)) throw new Error('MCP 不存在');
        db.removeMcpServer(name);
      });
      return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
    }
    if (!await db.getMcpServerAsync(name)) throw new Error('MCP 不存在');
    db.removeMcpServer(name);
    return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:set-mcp-method-enabled', async (_event, { server, method, enabled, cwd } = {}) => {
    const known = mcpSnapshot().tools.some(tool => tool.server === server && tool.originalName === method);
    if (!known || typeof enabled !== 'boolean') throw new Error('方法目录已变化，请刷新 MCP 服务器后重试。');
    const db = getStudioDatabase();
    db.transaction(() => db.setMcpMethodEnabled(server, method, enabled));
    return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:set-mcp-enabled', async (_event, { name, enabled, cwd } = {}) => {
    const db = getStudioDatabase();
    if (Object.hasOwn(db, 'setMcpEnabled')) {
      db.transaction(() => {
        if (!db.getMcpServer(name) || typeof enabled !== 'boolean') throw new Error('参数无效');
        db.setMcpEnabled(name, enabled);
      });
      return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
    }
    if (!await db.getMcpServerAsync(name) || typeof enabled !== 'boolean') throw new Error('参数无效');
    await db.setMcpEnabledAsync(name, enabled);
    return committedMcpProjection(typeof cwd === 'string' ? cwd : DEFAULT_CWD);
  });

  ipcMain.handle('pi:mcp-refresh', (_event, cwd) => (
    readMcpSettingsWithRuntime(typeof cwd === 'string' ? cwd : DEFAULT_CWD)
  ));
}

module.exports = { registerMcpIpc };
