/**
 * 扩展、插件、MCP 服务器与项目资源信任仓库（从 studio-db.cjs 拆分）。
 */
const fs = require('node:fs');
const {
  decodeSecretMap,
  decodeSecretMapAsync,
  encode,
  encodeSecretMap,
  encodeSecretMapAsync,
  extensionTrustPath,
  json,
  projectOwnership,
  resolveOwnership,
} = require("./db-helpers.cjs");

class ResourcesRepo {
  listExtensions() {
    return this.db.prepare(`
      SELECT * FROM weave_extensions
      ORDER BY enabled DESC, scope ASC, name COLLATE NOCASE ASC, id
    `).all().map((row) => ({
      id: row.id,
      name: row.name,
      version: row.version,
      scope: row.scope,
      source: row.source,
      manifest: json(row.manifest, {}),
      enabled: Boolean(row.enabled),
      trusted: Boolean(row.trusted),
      contentHash: row.content_hash || '',
      ...projectOwnership(row.scope === 'builtin' && (!row.origin || row.origin === 'user')
        ? { ...row, origin: 'builtin' }
        : row),
      installedAt: row.installed_at,
      updatedAt: row.updated_at,
    }));
  }

  getExtension(id) {
    return this.listExtensions().find((item) => item.id === id);
  }

  upsertExtension(input) {
    const at = Date.now();
    const current = this.getExtension(input.id);
    const defaultOrigin = input.scope === 'builtin' ? 'builtin' : 'user';
    const ownership = resolveOwnership(
      {
        origin: input.origin ?? current?.origin ?? defaultOrigin,
        ownerPluginId: input.ownerPluginId,
        managed: input.managed,
        userOverride: input.userOverride,
      },
      current || { origin: defaultOrigin, ownerPluginId: '', managed: false, userOverride: false },
    );
    if (input.scope === 'builtin' && ownership.origin === 'user') {
      ownership.origin = 'builtin';
      ownership.ownerPluginId = '';
      ownership.managed = false;
    }
    this.db.prepare(`
      INSERT INTO weave_extensions(
        id, name, version, scope, source, manifest, enabled, trusted, content_hash,
        owner_plugin_id, origin, managed, user_override,
        installed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        version = excluded.version,
        scope = excluded.scope,
        source = excluded.source,
        manifest = excluded.manifest,
        enabled = excluded.enabled,
        trusted = excluded.trusted,
        content_hash = excluded.content_hash,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.name,
      input.version,
      input.scope,
      input.source,
      encode(input.manifest || {}),
      input.enabled === false ? 0 : 1,
      input.trusted ? 1 : 0,
      typeof input.contentHash === 'string' ? input.contentHash : '',
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      current?.installedAt || at,
      at,
    );
    return this.getExtension(input.id);
  }

  setExtensionOwnership(id, ownershipInput = {}) {
    const current = this.getExtension(id);
    if (!current) throw new Error('扩展不存在');
    const ownership = resolveOwnership({ ...current, ...ownershipInput }, current);
    if (current.scope === 'builtin' && ownership.origin === 'user') {
      ownership.origin = 'builtin';
      ownership.ownerPluginId = '';
      ownership.managed = false;
    }
    this.db.prepare(`
      UPDATE weave_extensions
      SET owner_plugin_id = ?, origin = ?, managed = ?, user_override = ?, updated_at = ?
      WHERE id = ?
    `).run(
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      Date.now(),
      id,
    );
    return this.getExtension(id);
  }

  setExtensionEnabled(id, enabled) {
    return this.transaction(() => {
      this.db.prepare('UPDATE weave_extensions SET enabled = ?, updated_at = ? WHERE id = ?')
        .run(enabled ? 1 : 0, Date.now(), id);
      return this.getExtension(id);
    });
  }

  setExtensionTrusted(id, trusted, contentHash, grantSource, cwd) {
    return this.transaction(() => {
      const current = this.getExtension(id);
      if (trusted) this.recordExtensionTrust(id, current.source, contentHash, grantSource, cwd);
      if (!trusted && current) this.forgetExtensionTrust(id, current.source, cwd);
      this.db.prepare(`
        UPDATE weave_extensions
        SET trusted = ?, content_hash = ?, updated_at = ?
        WHERE id = ?
      `).run(
        trusted ? 1 : 0,
        typeof contentHash === 'string' ? contentHash : '',
        Date.now(),
        id,
      );
      return this.getExtension(id);
    });
  }

  extensionTrust(id, source, cwd) {
    if (id.startsWith('project:') && !cwd) return undefined;
    const file = extensionTrustPath(source);
    return this.db.prepare(`SELECT content_hash AS contentHash, grant_source AS source, granted_at AS grantedAt
      FROM weave_extension_trust WHERE extension_id = ? AND workspace = ? AND manifest_path = ?`)
      .get(id, id.startsWith('project:') ? extensionTrustPath(cwd) : '', file);
  }

  recordExtensionTrust(id, source, contentHash, grantSource, cwd) {
    if (!['install', 'settings'].includes(grantSource) || !/^[0-9a-f]{64}$/.test(contentHash)) {
      throw new Error('扩展信任记录无效');
    }
    this.db.prepare(`INSERT OR REPLACE INTO weave_extension_trust
      (extension_id, workspace, manifest_path, content_hash, grant_source, granted_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, id.startsWith('project:') ? fs.realpathSync(cwd) : '', fs.realpathSync(source), contentHash, grantSource, Date.now());
  }

  forgetExtensionTrust(id, source, cwd) {
    const file = extensionTrustPath(source);
    if (id.startsWith('project:') && cwd) {
      this.db.prepare('DELETE FROM weave_extension_trust WHERE extension_id = ? AND manifest_path = ? AND workspace = ?')
        .run(id, file, extensionTrustPath(cwd));
      return;
    }
    this.db.prepare('DELETE FROM weave_extension_trust WHERE extension_id = ? AND manifest_path = ?').run(id, file);
  }

  removeExtension(id, cwd) {
    const row = this.getExtension(id);
    if (row) this.forgetExtensionTrust(id, row.source, cwd);
    this.db.prepare('DELETE FROM weave_extensions WHERE id = ?').run(id);
  }


  projectPlugin(row) {
    return {
      id: row.id,
      name: row.name,
      version: row.version,
      publisher: row.publisher || '',
      description: row.description || '',
      icon: row.icon || '',
      category: row.category || '',
      homepage: row.homepage || '',
      sourcePath: row.source_path || '',
      installPath: row.install_path || '',
      provides: json(row.provides, {}),
      enabled: Boolean(row.enabled),
      contentHash: row.content_hash || '',
      installedAt: row.installed_at,
      updatedAt: row.updated_at,
    };
  }

  listPlugins() {
    return this.db.prepare(`
      SELECT * FROM weave_plugins
      ORDER BY enabled DESC, name COLLATE NOCASE ASC, id
    `).all().map((row) => this.projectPlugin(row));
  }

  getPlugin(id) {
    const row = this.db.prepare('SELECT * FROM weave_plugins WHERE id = ?').get(id);
    return row ? this.projectPlugin(row) : undefined;
  }

  upsertPlugin(input) {
    const at = Date.now();
    const current = this.getPlugin(input.id);
    this.db.prepare(`
      INSERT INTO weave_plugins(
        id, name, version, publisher, description, icon, category, homepage,
        source_path, install_path, provides, enabled, content_hash,
        installed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        version = excluded.version,
        publisher = excluded.publisher,
        description = excluded.description,
        icon = excluded.icon,
        category = excluded.category,
        homepage = excluded.homepage,
        source_path = excluded.source_path,
        install_path = excluded.install_path,
        provides = excluded.provides,
        enabled = excluded.enabled,
        content_hash = excluded.content_hash,
        updated_at = excluded.updated_at
    `).run(
      input.id,
      input.name,
      input.version,
      input.publisher || '',
      input.description || '',
      input.icon || '',
      input.category || '',
      input.homepage || '',
      input.sourcePath || '',
      input.installPath || '',
      encode(input.provides || {}),
      input.enabled === false ? 0 : 1,
      typeof input.contentHash === 'string' ? input.contentHash : '',
      current?.installedAt || at,
      at,
    );
    return this.getPlugin(input.id);
  }

  setPluginEnabled(id, enabled) {
    const current = this.getPlugin(id);
    if (!current) return undefined;
    this.db.prepare('UPDATE weave_plugins SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, Date.now(), id);
    return this.getPlugin(id);
  }

  removePlugin(id) {
    this.db.prepare('DELETE FROM weave_plugins WHERE id = ?').run(id);
  }

  listEnabledMcpServerNames() {
    return this.db.prepare('SELECT name FROM weave_mcp_servers WHERE enabled = 1 ORDER BY name COLLATE NOCASE')
      .all().map(row => row.name);
  }

  listMcpServers({ includeSecrets = false } = {}) {
    return this.db.prepare('SELECT * FROM weave_mcp_servers ORDER BY name COLLATE NOCASE').all().map((row) => {
      const env = decodeSecretMap(row.env);
      const headers = decodeSecretMap(row.headers);
      return {
        name: row.name,
        transport: row.transport,
        command: row.command,
        args: json(row.args, []),
        cwd: row.cwd || '',
        url: row.url,
        description: row.description,
        ...(includeSecrets
          ? { env, headers }
          : {
              envKeys: Object.keys(env).sort(),
              headerKeys: Object.keys(headers).sort(),
            }),
        exposure: ['direct', 'deferred', 'hidden'].includes(row.exposure)
          ? row.exposure
          : 'deferred',
        toolExposure: json(row.tool_exposure, {}),
        methodAccess: json(row.method_access, {}),
        timeoutSeconds: Math.max(1, Number(row.timeout_seconds) || 60),
        enabled: Boolean(row.enabled),
        ...projectOwnership(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  async listMcpServersAsync({ includeSecrets = false, strict = false } = {}) {
    const rows = this.db.prepare('SELECT * FROM weave_mcp_servers ORDER BY name COLLATE NOCASE').all();
    return Promise.all(rows.map(async (row) => {
      const env = await decodeSecretMapAsync(row.env, strict);
      const headers = await decodeSecretMapAsync(row.headers, strict);
      return {
        name: row.name,
        transport: row.transport,
        command: row.command,
        args: json(row.args, []),
        cwd: row.cwd || '',
        url: row.url,
        description: row.description,
        ...(includeSecrets
          ? { env, headers }
          : {
              envKeys: Object.keys(env).sort(),
              headerKeys: Object.keys(headers).sort(),
            }),
        exposure: ['direct', 'deferred', 'hidden'].includes(row.exposure)
          ? row.exposure
          : 'deferred',
        toolExposure: json(row.tool_exposure, {}),
        methodAccess: json(row.method_access, {}),
        timeoutSeconds: Math.max(1, Number(row.timeout_seconds) || 60),
        enabled: Boolean(row.enabled),
        ...projectOwnership(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    }));
  }

  getMcpServer(name, options) {
    return this.listMcpServers(options).find((item) => item.name === name);
  }

  async getMcpServerAsync(name, options) {
    return (await this.listMcpServersAsync(options)).find((item) => item.name === name);
  }

  upsertMcpServer(input) {
    const at = Date.now();
    const current = this.db.prepare('SELECT * FROM weave_mcp_servers WHERE name = ?').get(input.name);
    const ownership = resolveOwnership(input, current && projectOwnership(current));
    // Plugin manifests only supply connection metadata. Keep existing envelopes
    // byte-for-byte and use the schema's empty maps on first registration.
    const storedMap = key => input[key] && typeof input[key] === 'object'
      ? encodeSecretMap(input[key])
      : current?.[key] ?? '{}';
    this.db.prepare(`
      INSERT INTO weave_mcp_servers(
        name, transport, command, args, cwd, url, description, env, headers,
        exposure, tool_exposure, timeout_seconds, enabled,
        owner_plugin_id, origin, managed, user_override,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        transport = excluded.transport,
        command = excluded.command,
        args = excluded.args,
        cwd = excluded.cwd,
        url = excluded.url,
        description = excluded.description,
        env = excluded.env,
        headers = excluded.headers,
        exposure = excluded.exposure,
        tool_exposure = excluded.tool_exposure,
        timeout_seconds = excluded.timeout_seconds,
        enabled = excluded.enabled,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        updated_at = excluded.updated_at
    `).run(
      input.name,
      input.transport,
      input.command || '',
      encode(Array.isArray(input.args) ? input.args : []),
      input.cwd || '',
      input.url || '',
      input.description || '',
      storedMap('env'),
      storedMap('headers'),
      ['direct', 'deferred', 'hidden'].includes(input.exposure) ? input.exposure : 'deferred',
      encode(input.toolExposure && typeof input.toolExposure === 'object' ? input.toolExposure : {}),
      Math.max(1, Math.min(3_600, Number(input.timeoutSeconds) || 60)),
      input.enabled === false ? 0 : 1,
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      current?.created_at || at,
      at,
    );
    return this.getMcpServer(input.name);
  }

  async upsertMcpServerAsync(input, originalName = input.name) {
    const at = Date.now();
    const current = await this.getMcpServerAsync(originalName, { includeSecrets: true });
    const ownership = resolveOwnership(input, current);
    const env = await encodeSecretMapAsync(
      input.env && typeof input.env === 'object' ? input.env : current?.env,
    );
    const headers = await encodeSecretMapAsync(
      input.headers && typeof input.headers === 'object' ? input.headers : current?.headers,
    );
    const statement = this.db.prepare(`
      INSERT INTO weave_mcp_servers(
        name, transport, command, args, cwd, url, description, env, headers,
        exposure, tool_exposure, timeout_seconds, enabled,
        owner_plugin_id, origin, managed, user_override,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        transport = excluded.transport,
        command = excluded.command,
        args = excluded.args,
        cwd = excluded.cwd,
        url = excluded.url,
        description = excluded.description,
        env = excluded.env,
        headers = excluded.headers,
        exposure = excluded.exposure,
        tool_exposure = excluded.tool_exposure,
        timeout_seconds = excluded.timeout_seconds,
        enabled = excluded.enabled,
        owner_plugin_id = excluded.owner_plugin_id,
        origin = excluded.origin,
        managed = excluded.managed,
        user_override = excluded.user_override,
        updated_at = excluded.updated_at
    `);
    const save = () => statement.run(
      input.name,
      input.transport,
      input.command || '',
      encode(Array.isArray(input.args) ? input.args : []),
      input.cwd || '',
      input.url || '',
      input.description || '',
      env,
      headers,
      ['direct', 'deferred', 'hidden'].includes(input.exposure) ? input.exposure : 'deferred',
      encode(input.toolExposure && typeof input.toolExposure === 'object' ? input.toolExposure : {}),
      Math.max(1, Math.min(3_600, Number(input.timeoutSeconds) || 60)),
      input.enabled === false ? 0 : 1,
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      current?.createdAt || at,
      at,
    );
    if (originalName === input.name) save();
    else this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM weave_mcp_servers WHERE name = ?').get(input.name)) {
        throw new Error('目标 MCP 名称已被使用，请换一个名称。');
      }
      if (!this.db.prepare('SELECT 1 FROM weave_mcp_servers WHERE name = ?').get(originalName)) throw new Error('MCP 不存在');
      save();
      this.removeMcpServer(originalName, input.name);
    });
    return this.getMcpServerAsync(input.name);
  }

  setMcpOwnership(name, ownershipInput = {}) {
    const current = this.getMcpServer(name, { includeSecrets: true });
    if (!current) throw new Error('MCP 不存在');
    const ownership = resolveOwnership({ ...current, ...ownershipInput }, current);
    this.db.prepare(`
      UPDATE weave_mcp_servers
      SET owner_plugin_id = ?, origin = ?, managed = ?, user_override = ?, updated_at = ?
      WHERE name = ?
    `).run(
      ownership.ownerPluginId,
      ownership.origin,
      ownership.managed ? 1 : 0,
      ownership.userOverride ? 1 : 0,
      Date.now(),
      name,
    );
    return this.getMcpServer(name);
  }

  setMcpEnabled(name, enabled) {
    this.db.prepare('UPDATE weave_mcp_servers SET enabled = ?, updated_at = ? WHERE name = ?')
      .run(enabled ? 1 : 0, Date.now(), name);
    return this.getMcpServer(name);
  }

  async setMcpEnabledAsync(name, enabled) {
    this.db.prepare('UPDATE weave_mcp_servers SET enabled = ?, updated_at = ? WHERE name = ?')
      .run(enabled ? 1 : 0, Date.now(), name);
    return this.getMcpServerAsync(name);
  }

  setMcpMethodEnabled(name, method, enabled) {
    const row = this.db.prepare('SELECT method_access FROM weave_mcp_servers WHERE name = ?').get(name);
    if (!row || typeof method !== 'string' || !method || typeof enabled !== 'boolean') throw new Error('无效的 MCP 方法');
    const access = { ...json(row.method_access, {}), [method]: enabled };
    this.db.prepare('UPDATE weave_mcp_servers SET method_access = ?, updated_at = ? WHERE name = ?')
      .run(encode(access), Date.now(), name);
  }

  removeMcpServer(name, renamedTo) {
    if (renamedTo) {
      this.db.prepare('UPDATE weave_mcp_servers SET method_access = (SELECT method_access FROM weave_mcp_servers WHERE name = ?) WHERE name = ?').run(name, renamedTo);
    }
    this.db.prepare('DELETE FROM weave_mcp_servers WHERE name = ?').run(name);
  }

  getProjectResourceTrust(workspace, kind, resourcePath) {
    const row = this.db.prepare(`
      SELECT * FROM weave_project_resource_trust
      WHERE workspace = ? AND kind = ? AND resource_path = ?
    `).get(workspace, kind, resourcePath);
    return row ? {
      workspace: row.workspace,
      kind: row.kind,
      resourcePath: row.resource_path,
      contentHash: row.content_hash,
      trusted: Boolean(row.trusted),
      updatedAt: row.updated_at,
    } : undefined;
  }

  setProjectResourceTrust({ workspace, kind, resourcePath, contentHash, trusted }) {
    const at = Date.now();
    this.db.prepare(`
      INSERT INTO weave_project_resource_trust(
        workspace, kind, resource_path, content_hash, trusted, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(workspace, kind, resource_path) DO UPDATE SET
        content_hash = excluded.content_hash,
        trusted = excluded.trusted,
        updated_at = excluded.updated_at
    `).run(workspace, kind, resourcePath, contentHash, trusted ? 1 : 0, at);
    return this.getProjectResourceTrust(workspace, kind, resourcePath);
  }

  removeProjectResourceTrust(workspace, kind, resourcePath) {
    this.db.prepare(`
      DELETE FROM weave_project_resource_trust
      WHERE workspace = ? AND kind = ? AND resource_path = ?
    `).run(workspace, kind, resourcePath);
  }
}

module.exports = { resourcesRepoPrototype: ResourcesRepo.prototype };
