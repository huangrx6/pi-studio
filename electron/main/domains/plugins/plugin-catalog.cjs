'use strict';

/**
 * Plugin marketplace catalog (D4).
 *
 * Sources:
 * - official: built-in HTTPS registry (https://huangrx6.github.io/pi-studio-plugins/registry.json),
 *   overridable via PI_STUDIO_OFFICIAL_PLUGINS for local development or offline tests
 * - registry: user-added HTTPS or local JSON (settings)
 * - directory: user-added local plugin directory (settings)
 *
 * Install resolution returns a filesystem path for preparePluginInstall.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { app } = require('electron');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { compareSemver } = require('../extensions/extension-semver.cjs');
const {
  managedDataSubdirectory, PLUGIN_CATALOG_CACHE_DIR, quarantineDirectory, STUDIO_CACHE_DIR, studioDataDirectory,
} = require('../../core/studio-paths.cjs');
const { normalizeSecureHttpUrl } = require('../../core/external-url.cjs');
const { systemFetch } = require('../../core/http-fetch.cjs');
const { pluginError } = require('./plugin-package.cjs');
const { readPluginIcon } = require('./plugin-icon.cjs');

const SOURCES_KEY = 'studio.pluginSources';
const CATALOG_TTL_MS = 5 * 60_000;
const CATALOG_RETRY_MS = 30_000;
const catalogCache = new Map();
const MAX_REGISTRY_BYTES = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_PLUGINS = 5_000;
const PLUGIN_ID = /^[a-z0-9][a-z0-9._-]{1,127}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const RESERVED = new Set(['__proto__', 'prototype', 'constructor']);

const DEFAULT_OFFICIAL_REGISTRY_URL = 'https://huangrx6.github.io/pi-studio-plugins/registry.json';

const OFFICIAL_SOURCE = Object.freeze({
  id: 'official',
  name: '官方精选',
  type: 'registry',
  location: DEFAULT_OFFICIAL_REGISTRY_URL,
  enabled: true,
  builtin: true,
});

function catalogError(code, message, details = {}) {
  return pluginError(code, message, details);
}

function isRemote(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

function officialPluginsRoot() {
  if (typeof process.env.PI_STUDIO_OFFICIAL_PLUGINS === 'string'
    && process.env.PI_STUDIO_OFFICIAL_PLUGINS.trim()) {
    const raw = process.env.PI_STUDIO_OFFICIAL_PLUGINS.trim();
    return isRemote(raw) ? raw : path.resolve(raw);
  }
  return DEFAULT_OFFICIAL_REGISTRY_URL;
}

function officialRegistryLocation() {
  const root = officialPluginsRoot();
  if (isRemote(root)) return root;
  if (root.toLowerCase().endsWith('.json')) return root;
  try {
    if (fs.existsSync(root) && fs.statSync(root).isFile()) return root;
  } catch { /* fall through to registry.json inside directory */ }
  return path.join(root, 'registry.json');
}

function resolveOfficialSource() {
  return {
    ...OFFICIAL_SOURCE,
    location: officialRegistryLocation(),
  };
}

function expandHome(value) {
  return path.resolve(String(value).replace(/^~(?=$|[/\\])/, os.homedir()));
}

function normalizeSources(raw) {
  const list = Array.isArray(raw?.sources) ? raw.sources : [];
  const sources = [];
  const seen = new Set(['official']);
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || RESERVED.has(id) || seen.has(id) || id === 'official') continue;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id)) continue;
    const type = item.type === 'directory' ? 'directory' : 'registry';
    const location = typeof item.location === 'string' ? item.location.trim() : '';
    if (!location) continue;
    const name = typeof item.name === 'string' && item.name.trim()
      ? item.name.trim().slice(0, 120)
      : id;
    sources.push({
      id,
      name,
      type,
      location,
      enabled: item.enabled !== false,
      builtin: false,
    });
    seen.add(id);
  }
  return { schemaVersion: 1, sources };
}

function readSourcesSetting() {
  try {
    return normalizeSources(getStudioDatabase().getSetting(SOURCES_KEY, { sources: [] }));
  } catch {
    return { schemaVersion: 1, sources: [] };
  }
}

function writeSourcesSetting(next) {
  const normalized = normalizeSources(next);
  getStudioDatabase().setSetting(SOURCES_KEY, normalized);
  return normalized;
}

function listPluginSources() {
  return [resolveOfficialSource(), ...readSourcesSetting().sources];
}

function addPluginSource(input = {}) {
  const type = input.type === 'directory' ? 'directory' : 'registry';
  let location = typeof input.location === 'string' ? input.location.trim() : '';
  if (!location) throw catalogError('INVALID_SOURCE', '请填写源地址');
  if (type === 'registry') {
    if (isRemote(location)) {
      location = normalizeSecureHttpUrl(location, { label: '插件 registry 地址' });
    } else {
      location = expandHome(location);
      if (!fs.existsSync(location) || !fs.statSync(location).isFile()) {
        throw catalogError('SOURCE_NOT_FOUND', 'registry JSON 文件不存在');
      }
    }
  } else {
    location = expandHome(location);
    if (!fs.existsSync(location) || !fs.statSync(location).isDirectory()) {
      throw catalogError('SOURCE_NOT_FOUND', '插件目录不存在');
    }
  }
  const name = typeof input.name === 'string' && input.name.trim()
    ? input.name.trim().slice(0, 120)
    : (type === 'directory' ? path.basename(location) : '插件源');
  const idBase = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'source';
  let id = idBase;
  const existing = new Set(listPluginSources().map((item) => item.id));
  let n = 1;
  while (existing.has(id)) {
    id = `${idBase}-${n}`;
    n += 1;
  }
  const store = readSourcesSetting();
  store.sources.push({
    id,
    name,
    type,
    location,
    enabled: true,
    builtin: false,
  });
  writeSourcesSetting(store);
  return listPluginSources().find((item) => item.id === id);
}

function setPluginSourceEnabled(id, enabled) {
  if (id === 'official') throw catalogError('BUILTIN_SOURCE', '官方源不可停用');
  const store = readSourcesSetting();
  const source = store.sources.find((item) => item.id === id);
  if (!source) throw catalogError('SOURCE_NOT_FOUND', `插件源不存在：${id}`);
  source.enabled = enabled === true;
  writeSourcesSetting(store);
  catalogCache.delete(id);
  return listPluginSources().find((item) => item.id === id);
}

function removePluginSource(id) {
  if (id === 'official') throw catalogError('BUILTIN_SOURCE', '官方源不可删除');
  const store = readSourcesSetting();
  const next = store.sources.filter((item) => item.id !== id);
  if (next.length === store.sources.length) {
    throw catalogError('SOURCE_NOT_FOUND', `插件源不存在：${id}`);
  }
  const source = store.sources.find(item => item.id === id);
  if (isRemote(source.location)) {
    const file = remoteSnapshotFile(source);
    if (file) fs.rmSync(file, { force: true });
  }
  writeSourcesSetting({ sources: next });
  catalogCache.delete(id);
  return { ok: true, id };
}

async function fetchHttps(url, label, timeoutMs = 20_000) {
  let current = normalizeSecureHttpUrl(url, { label });
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const response = await systemFetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: 'application/json, application/zip, application/octet-stream' },
    });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) throw catalogError('HTTP_REDIRECT', `${label}重定向缺少 Location`);
      current = normalizeSecureHttpUrl(new URL(next, current).toString(), { label });
      continue;
    }
    return { response, url: current };
  }
  throw catalogError('HTTP_REDIRECT', `${label}重定向次数过多`);
}

async function readLimitedResponse(response, label, maximum = MAX_REGISTRY_BYTES) {
  if (!response.ok) {
    throw catalogError('HTTP_ERROR', `${label}失败（HTTP ${response.status}）`);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body || []) {
    total += chunk.length;
    if (total > maximum) {
      await response.body?.cancel();
      throw catalogError('PAYLOAD_TOO_LARGE', `${label}超过 ${maximum} 字节`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function countProvides(value) {
  if (Array.isArray(value)) return value.length;
  if (Number.isFinite(value)) return Math.max(0, Number(value));
  return 0;
}

function normalizeProvides(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = {
    mcp: countProvides(source.mcp),
    skills: countProvides(source.skills),
    cli: countProvides(source.cli),
    extension: Boolean(source.extension),
    mcpNames: Array.isArray(source.mcp) ? source.mcp.map(String) : [],
    skillNames: Array.isArray(source.skills) ? source.skills.map(String) : [],
    cliNames: Array.isArray(source.cli) ? source.cli.map(String) : [],
  };
  if (Array.isArray(source.mcpDetails) && source.mcpDetails.length) {
    base.mcpDetails = source.mcpDetails
      .filter((item) => item && typeof item.name === 'string' && item.name.trim())
      .map((item) => ({ name: item.name.trim(), description: typeof item.description === 'string' ? item.description.trim() : '' }));
  }
  if (Array.isArray(source.skillDetails) && source.skillDetails.length) {
    base.skillDetails = source.skillDetails
      .filter((item) => item && (typeof item.name === 'string' || typeof item.path === 'string'))
      .map((item) => ({
        path: typeof item.path === 'string' ? item.path : '',
        name: typeof item.name === 'string' ? item.name : '',
        description: typeof item.description === 'string' ? item.description : '',
      }));
  }
  if (Array.isArray(source.cliDetails) && source.cliDetails.length) {
    base.cliDetails = source.cliDetails
      .filter((item) => item && (typeof item.id === 'string' || typeof item.name === 'string'))
      .map((item) => ({
        id: String(item.id || item.name),
        name: String(item.name || item.id),
        description: typeof item.description === 'string' ? item.description : '',
        ...(Array.isArray(item.commands) ? { commands: item.commands } : {}),
      }));
  }
  if (source.extensionDetails && typeof source.extensionDetails === 'object' && !Array.isArray(source.extensionDetails)) {
    const ext = source.extensionDetails;
    base.extensionDetails = {
      path: typeof ext.path === 'string' ? ext.path : 'extension',
      ...(typeof ext.id === 'string' ? { id: ext.id } : {}),
      ...(typeof ext.name === 'string' ? { name: ext.name } : {}),
      ...(typeof ext.description === 'string' ? { description: ext.description } : {}),
      ...(Array.isArray(ext.tools) ? { tools: ext.tools.map(String) } : {}),
      ...(Array.isArray(ext.toolDetails)
        ? {
          toolDetails: ext.toolDetails
            .filter((t) => t && typeof t.name === 'string')
            .map((t) => ({ name: t.name, description: typeof t.description === 'string' ? t.description : '' })),
        }
        : {}),
      ...(Array.isArray(ext.panels)
        ? {
          panels: ext.panels
            .filter((p) => p && typeof p.id === 'string')
            .map((p) => ({
              id: p.id,
              title: typeof p.title === 'string' ? p.title : p.id,
              description: typeof p.description === 'string' ? p.description : '',
              slot: typeof p.slot === 'string' ? p.slot : '',
              scope: typeof p.scope === 'string' ? p.scope : '',
            })),
        }
        : {}),
      ...(Array.isArray(ext.commands)
        ? {
          commands: ext.commands
            .filter((c) => c && typeof c.id === 'string')
            .map((c) => ({
              id: c.id,
              title: typeof c.title === 'string' ? c.title : c.id,
              description: typeof c.description === 'string' ? c.description : '',
              placement: typeof c.placement === 'string' ? c.placement : '',
            })),
        }
        : {}),
    };
  }
  return base;
}

const LOCAL_MEDIA_MIME = new Map([
  ['.webp', 'image/webp'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
]);
const MAX_LOCAL_MEDIA_BYTES = 512 * 1024;

function resolveMediaAsset(value, registryLocation, baseDir, label) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().slice(0, 2_000);
  if (!trimmed) return '';
  if (/^data:image\/(?:png|webp|jpeg);base64,/i.test(trimmed)) return trimmed;
  if (isRemote(registryLocation) || /^https:\/\//i.test(trimmed)) {
    try {
      return normalizeSecureHttpUrl(
        new URL(trimmed, isRemote(registryLocation) ? registryLocation : undefined).toString(),
        { label },
      );
    } catch {
      return '';
    }
  }
  if (!baseDir || path.isAbsolute(trimmed) || trimmed.split(/[/\\]/).includes('..')) return '';
  try {
    const ext = path.extname(trimmed).toLowerCase();
    const mime = LOCAL_MEDIA_MIME.get(ext);
    if (!mime) return '';
    const base = fs.realpathSync(baseDir);
    const file = fs.realpathSync(path.resolve(base, trimmed));
    if (!file.startsWith(`${base}${path.sep}`)) return '';
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_LOCAL_MEDIA_BYTES) return '';
    return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
  } catch {
    return '';
  }
}

function normalizeThemedMedia(raw, registryLocation, baseDir, label) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const url = resolveMediaAsset(raw, registryLocation, baseDir, label);
    return url ? { dark: url, light: url } : null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const dark = resolveMediaAsset(raw.dark, registryLocation, baseDir, label);
  const light = resolveMediaAsset(raw.light, registryLocation, baseDir, label);
  if (!dark && !light) return null;
  return { dark: dark || light, light: light || dark };
}

function normalizePluginMedia(raw, registryLocation, baseDir, pluginId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const art = normalizeThemedMedia(raw.cover ?? raw.art, registryLocation, baseDir, `插件 ${pluginId} 封面图`);
  const image = normalizeThemedMedia(raw.preview ?? raw.image, registryLocation, baseDir, `插件 ${pluginId} 预览图`);
  const alt = typeof raw.alt === 'string' ? raw.alt.trim().slice(0, 280) : '';
  const example = typeof raw.example === 'string' ? raw.example.trim().slice(0, 400) : '';
  if (!art && !image && !example) return undefined;
  return {
    ...(art ? { art } : {}),
    ...(image ? { image } : {}),
    alt,
    example,
  };
}

function enrichLocalPackageProvides(baseProvides, packageDir) {
  if (!packageDir || !fs.existsSync(packageDir)) return baseProvides;
  try {
    const manifestPath = path.join(packageDir, 'pi-studio.plugin.json');
    if (!fs.existsSync(manifestPath)) return baseProvides;
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const provides = raw?.provides && typeof raw.provides === 'object' ? raw.provides : {};
    const { readSkillMeta, readExtensionSummaryFromDisk } = require('./plugin-distribution.cjs');

    const skillDetails = Array.isArray(provides.skills)
      ? provides.skills
        .filter((item) => item && typeof item.path === 'string')
        .map((item) => {
          const meta = readSkillMeta(path.join(packageDir, item.path));
          return { path: item.path, name: meta.name, description: meta.description };
        })
      : [];

    const extensionPath = typeof provides.extension?.path === 'string'
      ? provides.extension.path
      : provides.extension ? 'extension' : '';
    const extensionDetails = extensionPath
      ? readExtensionSummaryFromDisk(packageDir, extensionPath)
      : null;

    const mcpDetails = Array.isArray(provides.mcp)
      ? provides.mcp
        .filter((item) => item?.name)
        .map((item) => ({
          name: String(item.name),
          description: typeof item.description === 'string' ? item.description.trim() : '',
        }))
      : [];

    const cliDetails = Array.isArray(provides.cli)
      ? provides.cli
        .filter((item) => item?.id || item?.name)
        .map((item) => ({
          id: String(item.id || item.name),
          name: String(item.name || item.id),
          description: typeof item.description === 'string' ? item.description.trim() : '',
          commands: Array.isArray(item.commands) ? item.commands : undefined,
        }))
      : [];

    return {
      ...baseProvides,
      ...(mcpDetails.length ? { mcpDetails } : {}),
      ...(skillDetails.length ? { skillDetails } : {}),
      ...(cliDetails.length ? { cliDetails } : {}),
      ...(extensionDetails ? { extensionDetails } : {}),
    };
  } catch {
    return baseProvides;
  }
}

function pickLatestVersion(versions) {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  // registry 追加 hotfix（1.9.1）时可能排在 2.0.0 之后；按语义版本取最大，
  // 否则已装 2.0.0 的用户会被引导“更新”到 1.9.0。
  let latest = versions[0];
  for (const entry of versions.slice(1)) {
    if (compareSemver(String(entry?.version || ''), String(latest?.version || '')) > 0) latest = entry;
  }
  return latest;
}

function parseRegistry(data, registryLocation, source) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw catalogError('INVALID_REGISTRY', '插件 registry 根节点必须是对象');
  }
  if (data.schemaVersion !== 1 && data.schemaVersion !== undefined) {
    throw catalogError('INVALID_REGISTRY', `不支持的 registry schemaVersion：${data.schemaVersion}`);
  }
  if (!Array.isArray(data.plugins)) {
    throw catalogError('INVALID_REGISTRY', 'registry.plugins 必须是数组');
  }
  if (data.plugins.length > MAX_PLUGINS) {
    throw catalogError('INVALID_REGISTRY', `registry 最多 ${MAX_PLUGINS} 个插件`);
  }
  const baseDir = isRemote(registryLocation)
    ? ''
    : path.dirname(path.resolve(registryLocation));
  const seen = new Set();
  const plugins = [];
  const diagnostics = [];
  data.plugins.forEach((entry, index) => {
    try {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('条目必须是对象');
      }
      const id = String(entry.id || '').trim();
      if (!PLUGIN_ID.test(id)) throw new Error('id 无效');
      if (seen.has(id)) throw new Error(`id 重复：${id}`);
      seen.add(id);
      const name = String(entry.name || '').trim();
      if (!name) throw new Error('缺少 name');
      const publisher = String(entry.publisher || '').trim();
      if (!publisher) throw new Error('缺少 publisher');
      if (!Array.isArray(entry.versions) || entry.versions.length === 0) {
        throw new Error('缺少 versions');
      }
      const versions = entry.versions.map((version, vIndex) => {
        if (!version || typeof version !== 'object') throw new Error(`versions[${vIndex}] 无效`);
        const ver = String(version.version || '').trim();
        if (!ver) throw new Error(`versions[${vIndex}] 缺少 version`);
        const packagePath = typeof version.packagePath === 'string'
          ? version.packagePath.replace(/\\/g, '/').replace(/^\.\//, '').trim()
          : '';
        const download = typeof version.download === 'string' ? version.download.trim() : '';
        if (!packagePath && !download) {
          throw new Error(`versions[${vIndex}] 需要 packagePath 或 download`);
        }
        if (packagePath && (packagePath.startsWith('/') || packagePath.includes('..'))) {
          throw new Error(`versions[${vIndex}].packagePath 非法`);
        }
        const sha256 = typeof version.sha256 === 'string' ? version.sha256.trim().toLowerCase() : '';
        if (download && sha256 && !SHA256.test(sha256)) {
          throw new Error(`versions[${vIndex}].sha256 无效`);
        }
        let resolvedDownload = '';
        if (download) {
          if (isRemote(registryLocation) || /^[a-z][a-z0-9+.-]*:/i.test(download)) {
            resolvedDownload = normalizeSecureHttpUrl(
              new URL(download, isRemote(registryLocation) ? registryLocation : undefined).toString(),
              { label: `插件 ${id} 下载地址` },
            );
          } else if (baseDir) {
            resolvedDownload = path.resolve(baseDir, download);
            if (resolvedDownload !== baseDir && !resolvedDownload.startsWith(baseDir + path.sep)) {
              throw new Error(`versions[${vIndex}].download 越界`);
            }
          } else {
            resolvedDownload = download;
          }
        }
        let resolvedPackage = '';
        if (packagePath && baseDir) {
          resolvedPackage = path.resolve(baseDir, packagePath);
          if (!resolvedPackage.startsWith(baseDir + path.sep) && resolvedPackage !== baseDir) {
            throw new Error(`versions[${vIndex}].packagePath 越界`);
          }
        }
        return {
          version: ver,
          packagePath: packagePath || '',
          resolvedPackagePath: resolvedPackage,
          download: resolvedDownload,
          sha256: sha256 || '',
          size: Number.isFinite(version.size) ? Number(version.size) : 0,
          publishedAt: typeof version.publishedAt === 'string' ? version.publishedAt : '',
        };
      });
      const latest = pickLatestVersion(versions);
      const icon = String(entry.icon || '').trim().slice(0, 2_000);
      let iconDataUrl = '';
      if (baseDir && latest?.resolvedPackagePath) {
        iconDataUrl = readPluginIcon(latest.resolvedPackagePath, icon, baseDir);
      } else if (icon) {
        if (/^data:image\/png;base64,/i.test(icon)) {
          iconDataUrl = icon;
        } else if (isRemote(registryLocation) || /^https:\/\//i.test(icon)) {
          try {
            iconDataUrl = normalizeSecureHttpUrl(
              new URL(icon, isRemote(registryLocation) ? registryLocation : undefined).toString(),
              { label: `插件 ${id} 图标地址` },
            );
          } catch {
            iconDataUrl = '';
          }
        }
      }
      const media = normalizePluginMedia(entry.media, registryLocation, baseDir, id);
      plugins.push({
        id,
        name,
        publisher,
        summary: String(entry.summary || entry.description || '').trim().slice(0, 280),
        description: String(entry.description || entry.summary || '').trim().slice(0, 4_000),
        category: String(entry.category || '').trim().slice(0, 64) || 'general',
        icon,
        iconDataUrl,
        ...(media ? { media } : {}),
        homepage: String(entry.homepage || '').trim().slice(0, 2_000),
        repository: String(entry.repository || '').trim().slice(0, 2_000),
        keywords: Array.isArray(entry.keywords)
          ? entry.keywords.map((item) => String(item).trim()).filter(Boolean).slice(0, 32)
          : [],
        provides: enrichLocalPackageProvides(normalizeProvides(entry.provides), baseDir && latest?.resolvedPackagePath ? latest.resolvedPackagePath : ''),
        versions,
        latestVersion: latest?.version || '',
        sourceId: source.id,
        sourceName: source.name,
        sourceType: source.type,
      });
    } catch (error) {
      diagnostics.push({
        path: `plugins[${index}]`,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
  return {
    name: typeof data.name === 'string' ? data.name : source.name,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : '',
    plugins,
    diagnostics,
  };
}

function readLocalRegistryFile(filePath) {
  const resolved = path.resolve(filePath);
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw catalogError('INVALID_REGISTRY', 'registry 源不是文件');
  if (stat.size > MAX_REGISTRY_BYTES) {
    throw catalogError('PAYLOAD_TOO_LARGE', `插件 registry 超过 ${MAX_REGISTRY_BYTES} 字节`);
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch {
    throw catalogError('INVALID_REGISTRY', '插件 registry 不是有效 JSON');
  }
  return { data, location: resolved };
}

async function loadRegistryForSource(source, saveRemote) {
  if (source.type === 'official') {
    const file = officialRegistryLocation();
    if (!isRemote(file)) {
      if (!fs.existsSync(file)) {
        return {
          name: source.name,
          updatedAt: '',
          plugins: [],
          diagnostics: [{ path: file, message: '官方插件目录不可用' }],
          location: file,
        };
      }
      const { data, location } = readLocalRegistryFile(file);
      return { ...parseRegistry(data, location, source), location };
    }
  }
  if (source.type === 'directory') {
    const root = expandHome(source.location);
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw catalogError('SOURCE_NOT_FOUND', `插件目录不存在：${root}`);
    }
    const plugins = [];
    const diagnostics = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const dir = path.join(root, entry.name);
      const manifestPath = path.join(dir, 'pi-studio.plugin.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const id = String(manifest.id || '').trim();
        if (!PLUGIN_ID.test(id)) throw new Error('manifest.id 无效');
        const provides = {
          mcp: Array.isArray(manifest.provides?.mcp) ? manifest.provides.mcp.map((item) => item.name || item).filter(Boolean) : [],
          skills: Array.isArray(manifest.provides?.skills) ? manifest.provides.skills.map((item) => item.path || item.name || item).filter(Boolean) : [],
          cli: Array.isArray(manifest.provides?.cli) ? manifest.provides.cli.map((item) => item.id || item.name || item).filter(Boolean) : [],
          extension: Boolean(manifest.provides?.extension),
        };
        plugins.push({
          id,
          name: String(manifest.name || id),
          publisher: String(manifest.publisher || ''),
          summary: String(manifest.description || '').slice(0, 280),
          description: String(manifest.description || ''),
          category: String(manifest.category || 'general'),
          icon: String(manifest.icon || ''),
          iconDataUrl: readPluginIcon(dir, String(manifest.icon || ''), root),
          homepage: String(manifest.homepage || ''),
          repository: '',
          keywords: [],
          provides: enrichLocalPackageProvides(normalizeProvides(provides), dir),
          versions: [{
            version: String(manifest.version || '0.0.0'),
            packagePath: entry.name,
            resolvedPackagePath: dir,
            download: '',
            sha256: '',
            size: 0,
            publishedAt: '',
          }],
          latestVersion: String(manifest.version || '0.0.0'),
          sourceId: source.id,
          sourceName: source.name,
          sourceType: source.type,
        });
      } catch (error) {
        diagnostics.push({
          path: dir,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      name: source.name,
      updatedAt: '',
      plugins,
      diagnostics,
      location: root,
    };
  }

  // registry type (including built-in official source)
  let location = source.location;
  let data;
  if (isRemote(location)) {
    const { response, url } = await fetchHttps(location, '插件 registry ');
    location = url;
    const bytes = await readLimitedResponse(response, '插件 registry ');
    try {
      data = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw catalogError('INVALID_REGISTRY', '插件 registry 不是有效 JSON');
    }
  } else {
    const resolvedPath = expandHome(location);
    if (source.builtin && !fs.existsSync(resolvedPath)) {
      return {
        name: source.name,
        updatedAt: '',
        plugins: [],
        diagnostics: [{ path: resolvedPath, message: '官方插件目录不可用' }],
        location: resolvedPath,
      };
    }
    ({ data, location } = readLocalRegistryFile(resolvedPath));
  }
  const loaded = { ...parseRegistry(data, location, source), location };
  if (isRemote(source.location)) saveRemote({ version: 1, source: source.location, location, fetchedAt: Date.now(), data });
  return loaded;
}

function remoteSnapshotFile(source, create = false) {
  const dir = managedDataSubdirectory(studioDataDirectory(), [STUDIO_CACHE_DIR, PLUGIN_CATALOG_CACHE_DIR], { create });
  return dir && path.join(dir, source.id + '.json');
}

function readRemoteSnapshot(source) {
  try {
    const file = remoteSnapshotFile(source);
    const stat = file && fs.lstatSync(file);
    if (!stat?.isFile() || stat.size > MAX_REGISTRY_BYTES + 64 * 1024) return;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.version !== 1 || saved.source !== source.location || !Number.isFinite(saved.fetchedAt)) return;
    const location = normalizeSecureHttpUrl(saved.location, { label: '插件 registry 地址' });
    return {
      loaded: { ...parseRegistry(saved.data, location, source), location },
      expires: Math.min(Date.now(), saved.fetchedAt) + CATALOG_TTL_MS,
    };
  } catch { /* A missing or unreadable cache can be rebuilt from the source. */ }
}

function writeRemoteSnapshot(source, snapshot) {
  let temp;
  try {
    const file = remoteSnapshotFile(source, true);
    temp = file + '.' + crypto.randomUUID();
    fs.writeFileSync(temp, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } catch {
    // The current process can still serve the verified registry if the disk is full.
    try { if (temp) fs.unlinkSync(temp); } catch { /* best effort */ }
  }
}

// Cache source metadata only. Install state, source selection and search are
// applied to the snapshot on each request. Concurrent readers share one load.
async function cachedRegistry(source, refresh, cachedOnly) {
  const location = source.location;
  const profile = studioDataDirectory();
  let entry = catalogCache.get(source.id);
  if (!entry || entry.profile !== profile || entry.location !== location || entry.name !== source.name || entry.type !== source.type) {
    entry = { profile, location, name: source.name, type: source.type, expires: 0, error: '',
      ...(isRemote(location) ? readRemoteSnapshot(source) : undefined) };
    catalogCache.set(source.id, entry);
  }
  if (cachedOnly && isRemote(location)) return entry;
  if (!entry.pending && (refresh || Date.now() >= entry.expires)) {
    entry.pending = loadRegistryForSource(source, snapshot => {
      if (catalogCache.get(source.id) === entry) writeRemoteSnapshot(source, snapshot);
    }).then(loaded => {
      entry.loaded = loaded;
      entry.error = '';
      entry.expires = Date.now() + CATALOG_TTL_MS;
    }, error => {
      const message = error instanceof Error ? error.message : String(error);
      entry.error = entry.loaded ? `刷新失败，正在显示上次读取的目录。${message}` : message;
      entry.expires = Date.now() + CATALOG_RETRY_MS;
    }).finally(() => { entry.pending = undefined; });
  }
  await entry.pending;
  return entry;
}

function installedMap() {
  try {
    const map = new Map();
    for (const plugin of getStudioDatabase().listPlugins()) {
      map.set(plugin.id, plugin);
    }
    return map;
  } catch {
    return new Map();
  }
}

function decorateWithInstallState(plugin, installed) {
  const current = installed.get(plugin.id);
  return {
    ...plugin,
    installed: Boolean(current),
    installedVersion: current?.version || null,
    installedEnabled: current ? current.enabled : null,
    updateAvailable: Boolean(
      current
      && plugin.latestVersion
      && current.version !== plugin.latestVersion,
    ),
  };
}

function matchesQuery(plugin, query) {
  if (!query) return true;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    plugin.id,
    plugin.name,
    plugin.publisher,
    plugin.summary,
    plugin.description,
    plugin.category,
    ...(plugin.keywords || []),
    ...(plugin.provides?.mcpNames || []),
    ...(plugin.provides?.skillNames || []),
    ...(plugin.provides?.cliNames || []),
  ].join('\n').toLowerCase();
  return hay.includes(q);
}

async function pluginMarketSnapshot(options = {}) {
  const query = typeof options.query === 'string' ? options.query : '';
  const category = typeof options.category === 'string' ? options.category.trim() : '';
  const sourceId = typeof options.sourceId === 'string' ? options.sourceId.trim() : '';
  const sources = listPluginSources();
  const installed = installedMap();
  const catalogs = [];
  const plugins = [];
  const errors = [];
  let expiresAt = Date.now() + CATALOG_TTL_MS;

  for (const source of sources) {
    if (!source.enabled && sourceId !== source.id) {
      catalogs.push({
        source,
        count: 0,
        error: source.enabled ? '' : '已停用',
        plugins: [],
      });
      continue;
    }
    if (sourceId && source.id !== sourceId) continue;
    if (!source.enabled) continue;
    if (options.localOnly === true && isRemote(source.location)) continue;
    try {
      const { loaded, error, expires } = await cachedRegistry(source, options.refresh === true, options.cachedOnly === true);
      expiresAt = Math.min(expiresAt, expires);
      if (!loaded && !error) continue;
      if (error) errors.push({ sourceId: source.id, message: error });
      const items = (loaded?.plugins ?? [])
        .map((plugin) => decorateWithInstallState(plugin, installed))
        .filter((plugin) => matchesQuery(plugin, query))
        .filter((plugin) => !category || plugin.category === category);
      catalogs.push({
        source,
        count: items.length,
        name: loaded?.name,
        updatedAt: loaded?.updatedAt,
        diagnostics: loaded?.diagnostics,
        error,
        plugins: items,
      });
      plugins.push(...items);
    } catch (error) {
      expiresAt = 0;
      const message = error instanceof Error ? error.message : String(error);
      catalogs.push({
        source,
        count: 0,
        error: message,
        plugins: [],
      });
      errors.push({ sourceId: source.id, message });
    }
  }

  // De-dupe by plugin id: higher semver wins; on equal version prefer user-configured source over builtin official.
  const byId = new Map();
  for (const plugin of plugins) {
    const existing = byId.get(plugin.id);
    if (!existing) {
      byId.set(plugin.id, plugin);
      continue;
    }
    const cmp = compareSemver(String(plugin.latestVersion || ''), String(existing.latestVersion || ''));
    if (cmp > 0 || (cmp === 0 && existing.sourceId === 'official' && plugin.sourceId !== 'official')) {
      byId.set(plugin.id, plugin);
    }
  }
  const unique = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const categories = [...new Set(unique.map((item) => item.category).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN'));

  return {
    sources,
    catalogs,
    plugins: unique,
    categories,
    errors,
    query,
    category,
    sourceId: sourceId || '',
    updatedAt: Date.now(),
    expiresAt,
  };
}

async function getMarketPlugin(id, options = {}) {
  const snapshot = await pluginMarketSnapshot(options);
  const plugin = snapshot.plugins.find((item) => item.id === id);
  if (!plugin) throw catalogError('NOT_FOUND', `市场中没有插件：${id}`);
  return plugin;
}

async function resolveMarketInstallSource(pluginId, options = {}) {
  const requestedVersion = typeof options.version === 'string' ? options.version.trim() : '';
  const sourceId = typeof options.sourceId === 'string' ? options.sourceId.trim() : '';
  const snapshot = await pluginMarketSnapshot({ sourceId });
  const plugin = snapshot.plugins.find((item) => item.id === pluginId);
  if (!plugin) throw catalogError('NOT_FOUND', `市场中没有插件：${pluginId}`);
  if (snapshot.errors.some(error => error.sourceId === plugin.sourceId)) {
    throw catalogError('SOURCE_UNAVAILABLE', '无法确认插件源中的安装版本，请刷新目录后重试');
  }
  const version = requestedVersion
    ? plugin.versions.find((item) => item.version === requestedVersion)
    : pickLatestVersion(plugin.versions);
  if (!version) throw catalogError('VERSION_NOT_FOUND', `没有版本：${pluginId}@${requestedVersion || 'latest'}`);

  if (version.resolvedPackagePath) {
    if (!fs.existsSync(version.resolvedPackagePath)) {
      throw catalogError('PACKAGE_MISSING', `本地插件包不存在：${version.resolvedPackagePath}`);
    }
    return {
      source: version.resolvedPackagePath,
      kind: 'local-directory',
      pluginId: plugin.id,
      version: version.version,
      expectedSha256: version.sha256 || '',
    };
  }

  if (version.download && !isRemote(version.download) && fs.existsSync(version.download)) {
    return {
      source: version.download,
      kind: 'local-archive',
      pluginId: plugin.id,
      version: version.version,
      expectedSha256: version.sha256 || '',
    };
  }

  if (version.download && isRemote(version.download)) {
    const { response } = await fetchHttps(version.download, `插件 ${plugin.id} 下载`, 60_000);
    const bytes = await readLimitedResponse(response, '插件包', MAX_ARCHIVE_BYTES);
    if (version.sha256) {
      const hash = crypto.createHash('sha256').update(bytes).digest('hex');
      if (hash !== version.sha256) {
        throw catalogError('INTEGRITY_MISMATCH', `插件包校验失败：期望 ${version.sha256}，实际 ${hash}`);
      }
    }
    const tempDir = path.join(quarantineDirectory('plugins'), `dl-${crypto.randomUUID()}`);
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    const archivePath = path.join(tempDir, `${plugin.id}-${version.version}.zip`);
    fs.writeFileSync(archivePath, bytes, { mode: 0o600 });
    return {
      source: archivePath,
      kind: 'downloaded-archive',
      pluginId: plugin.id,
      version: version.version,
      expectedSha256: version.sha256 || '',
      cleanup: tempDir,
    };
  }

  throw catalogError('UNRESOLVABLE', `无法解析插件安装来源：${plugin.id}@${version.version}`);
}

module.exports = {
  SOURCES_KEY,
  DEFAULT_OFFICIAL_REGISTRY_URL,
  OFFICIAL_SOURCE,
  officialPluginsRoot,
  officialRegistryLocation,
  listPluginSources,
  addPluginSource,
  setPluginSourceEnabled,
  removePluginSource,
  pluginMarketSnapshot,
  getMarketPlugin,
  resolveMarketInstallSource,
  parseRegistry,
  __test: {
    normalizeSources,
    normalizeProvides,
    matchesQuery,
  },
};
