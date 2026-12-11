'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { listEngineSpecs, getEngineSpec } = require('./catalog.cjs');

const execFileAsync = promisify(execFile);

const PROBE_TIMEOUT_MS = 1_500;
const HEALTH_PROBE_TIMEOUT_MS = 15_000;
const CACHE_TTL_MS = 5 * 60_000;
const STALE_TTL_MS = 30 * 60_000;

let cachedDiscovery = null;
let cachedDiscoveryKey = '';
let cachedAt = 0;
let inFlightDiscovery = null;
let inFlightDiscoveryKey = '';
let cachedLoginShellEnv = null;
let loginShellEnvPromise = null;

// Per-binary version cache keyed by realPath (or binaryPath) + stat signature (mtimeMs:size).
// Avoids re-spawning `--version` when the underlying executable has not changed.
const binaryVersionCache = new Map();

const LOGIN_SHELL_ENV_TIMEOUT_MS = 5_000;
const LOGIN_SHELL_ENV_FAIL_RETRY_MS = 10_000;
let loginShellEnvFailedAt = 0;

async function getLoginShellEnv() {
  if (process.platform === 'win32' || process.env.NODE_ENV === 'test' || process.env.PI_STUDIO_SKIP_SHELL_ENV === '1') {
    return {};
  }
  if (cachedLoginShellEnv) return cachedLoginShellEnv;
  if (loginShellEnvFailedAt && Date.now() - loginShellEnvFailedAt < LOGIN_SHELL_ENV_FAIL_RETRY_MS) {
    return {};
  }
  if (loginShellEnvPromise) return loginShellEnvPromise;

  loginShellEnvPromise = (async () => {
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    try {
      const { stdout } = await execFileAsync(shell, ['-ilc', 'env -0'], {
        timeout: LOGIN_SHELL_ENV_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
        env: process.env,
      });
      const parsed = {};
      for (const entry of String(stdout || '').split('\0')) {
        const idx = entry.indexOf('=');
        if (idx <= 0) continue;
        const key = entry.slice(0, idx);
        const val = entry.slice(idx + 1);
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && val) {
          parsed[key] = val;
        }
      }
      cachedLoginShellEnv = parsed;
      loginShellEnvFailedAt = 0;
      return parsed;
    } catch {
      // Do not poison cache permanently on a transient cold-boot shell timeout.
      loginShellEnvFailedAt = Date.now();
      return {};
    } finally {
      loginShellEnvPromise = null;
    }
  })();

  return loginShellEnvPromise;
}

function compareSemverNamesDesc(a, b) {
  const parse = (name) => String(name || '').replace(/^v/i, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(b).localeCompare(String(a));
}

function mergeLoginAndProcessEnv(loginEnv = {}, procEnv = process.env) {
  const sep = process.platform === 'win32' ? ';' : ':';
  const merged = { ...loginEnv, ...procEnv };
  const pathParts = [
    ...String(loginEnv?.PATH || '').split(sep),
    ...String(procEnv?.PATH || '').split(sep),
  ].filter(Boolean);
  if (pathParts.length > 0) {
    merged.PATH = [...new Set(pathParts)].join(sep);
  }
  return merged;
}

function prependBinaryDirToEnv(baseEnv = process.env, binaryPath = '') {
  if (!binaryPath || !path.isAbsolute(binaryPath)) return baseEnv;
  const binDir = path.dirname(binaryPath);
  const sep = process.platform === 'win32' ? ';' : ':';
  const existing = String(baseEnv?.PATH || '').split(sep).filter(Boolean);
  return {
    ...baseEnv,
    PATH: [...new Set([binDir, ...existing])].join(sep),
  };
}

const SYSTEM_PROXY_CACHE_TTL_MS = 15_000;
let cachedSystemProxy = null;
let cachedSystemProxyAt = 0;

function parseMacScutilProxy(stdout = '') {
  const text = String(stdout || '');
  if (!text.trim()) return null;
  const field = (name) => {
    const match = text.match(new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'm'));
    return match ? match[1].trim() : '';
  };
  const enabled = (name) => field(name) === '1';
  const formatUrl = (scheme, host, port) => {
    if (!host || !port || !/^\d+$/.test(port)) return '';
    return `${scheme}://${host}:${port}`;
  };
  const http = enabled('HTTPEnable') ? formatUrl('http', field('HTTPProxy'), field('HTTPPort')) : '';
  const https = enabled('HTTPSEnable') ? formatUrl('http', field('HTTPSProxy'), field('HTTPSPort')) : '';
  const socks = enabled('SOCKSEnable') ? formatUrl('socks5', field('SOCKSProxy'), field('SOCKSPort')) : '';
  if (!http && !https && !socks) return null;

  const exceptions = [];
  const listMatch = text.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/);
  if (listMatch) {
    for (const line of listMatch[1].split(/\r?\n/)) {
      const item = line.match(/^\s*\d+\s*:\s*(.+)$/);
      const value = item ? item[1].trim() : '';
      if (value && value !== '<local>') exceptions.push(value);
    }
  }
  return {
    http: http || https,
    https: https || http,
    socks,
    bypass: exceptions.join(','),
  };
}

async function detectSystemProxy() {
  if (process.env.NODE_ENV === 'test') return null;
  if (cachedSystemProxy !== null && Date.now() - cachedSystemProxyAt < SYSTEM_PROXY_CACHE_TTL_MS) {
    return cachedSystemProxy;
  }

  let detected = null;
  if (process.platform === 'darwin') {
    const stdout = await new Promise((resolve) => {
      execFile('scutil', ['--proxy'], { timeout: 1_500, windowsHide: true }, (err, out) => {
        resolve(err ? '' : String(out || ''));
      });
    });
    detected = parseMacScutilProxy(stdout);
  }

  if (!detected) {
    try {
      const { networkService } = require('../../network/index.cjs');
      const info = await networkService().inspect({ mode: 'system', proxyUrl: '', bypassRules: '' }, false);
      const url = typeof info?.detectedProxyUrl === 'string' ? info.detectedProxyUrl.trim() : '';
      if (url) {
        detected = url.startsWith('socks')
          ? { http: '', https: '', socks: url, bypass: '' }
          : { http: url, https: url, socks: '', bypass: '' };
      }
    } catch {
      // Network service is unavailable outside Electron main process.
    }
  }

  cachedSystemProxy = detected || false;
  cachedSystemProxyAt = Date.now();
  return detected;
}

function readStudioProxyConfig() {
  try {
    const { getStudioDatabase } = require('../../../core/studio-db.cjs');
    return getStudioDatabase().getSetting('studio.network.proxy', null);
  } catch {
    return null;
  }
}

function hasAnyProxyEnv(env) {
  return Boolean(
    env.HTTP_PROXY || env.HTTPS_PROXY || env.ALL_PROXY
    || env.http_proxy || env.https_proxy || env.all_proxy,
  );
}

function applyStudioProxyEnv(baseEnv = process.env, systemProxy = null, cfgOverride = undefined) {
  const next = { ...baseEnv };
  const cfg = cfgOverride !== undefined ? cfgOverride : readStudioProxyConfig();

  const mergeNoProxy = (extraRules = '') => {
    const existing = String(next.NO_PROXY || next.no_proxy || '').split(/[,;]/);
    const extras = String(extraRules || '').split(/[,;]/);
    const merged = [...new Set(['localhost', '127.0.0.1', '::1', ...existing, ...extras].map((s) => s.trim()).filter(Boolean))].join(',');
    next.NO_PROXY = merged;
    next.no_proxy = merged;
  };

  if (cfg && typeof cfg === 'object') {
    if (cfg.mode === 'manual' && typeof cfg.proxyUrl === 'string' && cfg.proxyUrl.trim()) {
      const proxyUrl = cfg.proxyUrl.trim();
      for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
        next[key] = proxyUrl;
      }
      mergeNoProxy(cfg.bypassRules);
      return next;
    }
    if (cfg.mode === 'direct') {
      for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
        delete next[key];
      }
      return next;
    }
  }

  if (!hasAnyProxyEnv(next) && systemProxy && typeof systemProxy === 'object') {
    const httpProxy = systemProxy.http || systemProxy.https || '';
    const httpsProxy = systemProxy.https || systemProxy.http || '';
    if (httpProxy) {
      next.HTTP_PROXY = httpProxy;
      next.http_proxy = httpProxy;
    }
    if (httpsProxy) {
      next.HTTPS_PROXY = httpsProxy;
      next.https_proxy = httpsProxy;
    }
    if (!httpProxy && !httpsProxy && systemProxy.socks) {
      next.ALL_PROXY = systemProxy.socks;
      next.all_proxy = systemProxy.socks;
    }
    if (hasAnyProxyEnv(next)) {
      mergeNoProxy(systemProxy.bypass);
      return next;
    }
  }

  if (hasAnyProxyEnv(next)) {
    mergeNoProxy();
  }
  return next;
}

function collectSearchPathEntries(env = process.env) {
  const home = os.homedir();
  const sep = process.platform === 'win32' ? ';' : ':';
  const raw = String(env.PATH || '').split(sep).filter(Boolean);
  const extras = [];

  if (process.platform !== 'win32') {
    extras.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.opencode', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, 'go', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.asdf', 'shims'),
      path.join(home, '.mise', 'shims'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    );
    if (process.platform === 'darwin') {
      extras.push(path.join(home, 'Library', 'pnpm'));
    }
    const nvmVersionsDir = path.join(home, '.nvm', 'versions', 'node');
    try {
      if (fs.existsSync(nvmVersionsDir)) {
        const versions = fs.readdirSync(nvmVersionsDir).sort(compareSemverNamesDesc);
        for (const ver of versions.slice(0, 6)) {
          extras.push(path.join(nvmVersionsDir, ver, 'bin'));
        }
      }
    } catch {
      // Ignore unreadable nvm directory.
    }
  } else {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    extras.push(
      path.join(appData, 'npm'),
      path.join(localAppData, 'Programs'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
    );
  }

  return [...new Set([...raw, ...extras])];
}

function buildEnrichedEnv(baseEnv = process.env) {
  const sep = process.platform === 'win32' ? ';' : ':';
  return {
    ...baseEnv,
    PATH: collectSearchPathEntries(baseEnv).join(sep),
  };
}

function isExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function isExecutableFileAsync(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return null;
    if (process.platform !== 'win32') {
      await fsp.access(filePath, fs.constants.X_OK);
    }
    return stat;
  } catch {
    return null;
  }
}

function resolveBinaryPath(binaryName, { env = process.env, explicitPath = '' } = {}) {
  if (explicitPath) {
    const trimmed = String(explicitPath).trim();
    if (path.isAbsolute(trimmed) && isExecutableFile(trimmed)) return trimmed;
  }
  const clean = String(binaryName || '').trim();
  if (!clean) return '';
  if (path.isAbsolute(clean)) {
    return isExecutableFile(clean) ? clean : '';
  }

  const dirs = collectSearchPathEntries(env);
  const exts = process.platform === 'win32'
    ? ['', '.exe', '.cmd', '.bat']
    : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${clean}${ext}`);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return '';
}

async function buildDirectoryIndex(searchDirs) {
  const index = new Map();
  await Promise.all(searchDirs.map(async (dir) => {
    try {
      const entries = await fsp.readdir(dir);
      index.set(dir, new Set(entries));
    } catch {
      // Directory missing or unreadable; omit from index.
    }
  }));
  return index;
}

async function resolveBinaryPathIndexed(binaryName, { searchDirs, dirIndex, explicitPath = '' }) {
  if (explicitPath) {
    const trimmed = String(explicitPath).trim();
    if (path.isAbsolute(trimmed)) {
      const stat = await isExecutableFileAsync(trimmed);
      if (stat) return { binaryPath: trimmed, stat };
    }
  }
  const clean = String(binaryName || '').trim();
  if (!clean) return { binaryPath: '', stat: null };
  if (path.isAbsolute(clean)) {
    const stat = await isExecutableFileAsync(clean);
    return stat ? { binaryPath: clean, stat } : { binaryPath: '', stat: null };
  }

  const exts = process.platform === 'win32'
    ? ['', '.exe', '.cmd', '.bat']
    : [''];

  for (const dir of searchDirs) {
    const entries = dirIndex.get(dir);
    if (!entries) continue;
    for (const ext of exts) {
      const filename = `${clean}${ext}`;
      if (!entries.has(filename)) continue;
      const candidate = path.join(dir, filename);
      const stat = await isExecutableFileAsync(candidate);
      if (stat) return { binaryPath: candidate, stat };
    }
  }
  return { binaryPath: '', stat: null };
}

function parseVersionText(stdout, stderr) {
  const combined = `${stdout || ''}\n${stderr || ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!combined.length) return '';
  return combined[0].slice(0, 120);
}

/**
 * Check whether `pkgDir` is an installed npm package directory directly inside
 * a `node_modules` tree (`.../node_modules/<name>` or `.../node_modules/@scope/<name>`).
 */
function isNodeModulesPackageDir(pkgDir) {
  const parent = path.dirname(pkgDir);
  if (path.basename(parent) === 'node_modules') return true;
  if (path.basename(parent).startsWith('@')) {
    const grandParent = path.dirname(parent);
    if (path.basename(grandParent) === 'node_modules') return true;
  }
  return false;
}

/**
 * Fast zero-spawn version reader for npm/Node CLIs whose realpath resides inside
 * `node_modules/<pkg>/...`. Cuts cold detection of Node CLIs from ~500-1500ms to <1ms.
 */
async function readNpmPackageVersionFast(realPath) {
  if (!realPath || !realPath.includes(`${path.sep}node_modules${path.sep}`)) return '';
  let dir = path.dirname(realPath);
  for (let depth = 0; depth < 5; depth += 1) {
    if (!dir || dir === path.dirname(dir) || path.basename(dir) === 'node_modules') break;
    if (isNodeModulesPackageDir(dir)) {
      try {
        const raw = await fsp.readFile(path.join(dir, 'package.json'), 'utf8');
        const pkg = JSON.parse(raw);
        if (typeof pkg?.version === 'string' && pkg.version.trim()) {
          return pkg.version.trim().slice(0, 120);
        }
      } catch {
        return '';
      }
      break;
    }
    dir = path.dirname(dir);
  }
  return '';
}

async function probeBinaryVersion(binaryPath, spec, { env, stat } = {}) {
  let realPath = binaryPath;
  try {
    realPath = await fsp.realpath(binaryPath);
  } catch {
    // Keep original path when realpath fails.
  }

  const effectiveStat = stat || await isExecutableFileAsync(realPath);
  const sig = effectiveStat ? `${effectiveStat.mtimeMs}:${effectiveStat.size}` : '';
  const cacheKey = `${realPath}::${(spec.versionArgs || []).join('\0')}`;
  const cached = sig ? binaryVersionCache.get(cacheKey) : null;
  if (cached && cached.sig === sig) {
    return { version: cached.version, error: cached.error };
  }

  // Fast path: npm/Node CLIs carry their exact semver in package.json without spawning Node/Bun.
  const fastVersion = await readNpmPackageVersionFast(realPath);
  if (fastVersion) {
    if (sig) binaryVersionCache.set(cacheKey, { sig, version: fastVersion, error: '' });
    return { version: fastVersion, error: '' };
  }

  let version = '';
  let error = '';
  if (Array.isArray(spec.versionArgs) && spec.versionArgs.length > 0) {
    try {
      const { stdout, stderr } = await execFileAsync(binaryPath, spec.versionArgs, {
        env: prependBinaryDirToEnv(env, binaryPath),
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 128 * 1024,
      });
      version = parseVersionText(stdout, stderr);
    } catch (cause) {
      version = parseVersionText(cause?.stdout, cause?.stderr);
      if (!version) {
        error = cause?.killed ? '版本探测超时' : (cause?.message || '版本探测失败').slice(0, 120);
      }
    }
  }

  if (sig && !error) {
    binaryVersionCache.set(cacheKey, { sig, version, error: '' });
  }
  return { version, error };
}

async function probeSingleEngine(spec, { env = buildEnrichedEnv(), customBinary = '', searchDirs, dirIndex } = {}) {
  if (spec.id === 'pi-studio') {
    return {
      ...spec,
      available: true,
      binaryPath: 'builtin:pi-durable',
      version: 'builtin',
      error: '',
      checkedAt: Date.now(),
    };
  }
  if (spec.group === 'custom') {
    let resolved = '';
    if (customBinary) {
      resolved = searchDirs && dirIndex
        ? (await resolveBinaryPathIndexed(customBinary, { searchDirs, dirIndex })).binaryPath
        : resolveBinaryPath(customBinary, { env });
    }
    return {
      ...spec,
      available: Boolean(resolved) || !customBinary,
      binaryPath: resolved,
      version: resolved ? 'custom' : '',
      error: '',
      checkedAt: Date.now(),
    };
  }

  let binaryPath = '';
  let binaryStat = null;
  const resolveOne = async (bin) => {
    if (searchDirs && dirIndex) {
      return resolveBinaryPathIndexed(bin, { searchDirs, dirIndex });
    }
    const found = resolveBinaryPath(bin, { env });
    return { binaryPath: found, stat: null };
  };

  if (customBinary) {
    const found = await resolveOne(customBinary);
    binaryPath = found.binaryPath;
    binaryStat = found.stat;
  }
  if (!binaryPath) {
    for (const bin of spec.binaries || []) {
      const found = await resolveOne(bin);
      if (found.binaryPath) {
        binaryPath = found.binaryPath;
        binaryStat = found.stat;
        break;
      }
    }
  }

  let acpBinaryPath = '';
  let acpMode = 'none';
  if (Array.isArray(spec.acpBinaries) && spec.acpBinaries.length > 0) {
    for (const acpBin of spec.acpBinaries) {
      const found = await resolveOne(acpBin);
      if (found.binaryPath) {
        acpBinaryPath = found.binaryPath;
        acpMode = 'bridge';
        break;
      }
    }
  } else if (binaryPath && (spec.protocol === 'acp' || spec.acpNative)) {
    acpBinaryPath = binaryPath;
    acpMode = 'native';
  }

  if (!binaryPath && !acpBinaryPath) {
    return {
      ...spec,
      available: false,
      binaryPath: '',
      version: '',
      error: '',
      acpAvailable: false,
      acpBinaryPath: '',
      acpMode: 'none',
      checkedAt: Date.now(),
    };
  }

  const effectiveBin = binaryPath || acpBinaryPath;
  const { version, error } = await probeBinaryVersion(effectiveBin, spec, { env, stat: binaryStat });

  return {
    ...spec,
    available: true,
    binaryPath: effectiveBin,
    version,
    error,
    acpAvailable: Boolean(acpBinaryPath),
    acpBinaryPath,
    acpMode,
    checkedAt: Date.now(),
  };
}

async function runDiscoveryScan(baseEnv, binaryOverrides = {}) {
  const searchDirs = collectSearchPathEntries(baseEnv);
  const sep = process.platform === 'win32' ? ';' : ':';
  const enrichedEnv = { ...baseEnv, PATH: searchDirs.join(sep) };
  const dirIndex = await buildDirectoryIndex(searchDirs);
  const specs = listEngineSpecs();
  return Promise.all(
    specs.map((spec) => probeSingleEngine(spec, {
      env: enrichedEnv,
      searchDirs,
      dirIndex,
      customBinary: typeof binaryOverrides?.[spec.id] === 'string' ? binaryOverrides[spec.id] : '',
    })),
  );
}

function serializeBinaryOverrides(binaryOverrides) {
  if (!binaryOverrides || typeof binaryOverrides !== 'object') return '';
  const entries = Object.entries(binaryOverrides)
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([key, value]) => [key, value.trim()])
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? JSON.stringify(entries) : '';
}

async function discoverLocalEngines({ forceRefresh = false, env, binaryOverrides } = {}) {
  if (env) {
    return runDiscoveryScan(env, binaryOverrides || {});
  }

  const overridesKey = serializeBinaryOverrides(binaryOverrides);
  const now = Date.now();
  const sameKey = cachedDiscovery && cachedDiscoveryKey === overridesKey;
  const age = now - cachedAt;

  // Fresh cache hit: immediate 0ms return (including when custom binary overrides are configured).
  if (!forceRefresh && sameKey && age < CACHE_TTL_MS) {
    return cachedDiscovery;
  }

  // Stale-while-revalidate window: return cached immediately and refresh quietly in background.
  if (!forceRefresh && sameKey && age < STALE_TTL_MS) {
    if (!inFlightDiscovery || inFlightDiscoveryKey !== overridesKey) {
      const bgPromise = runDiscoveryScan(process.env, binaryOverrides || {})
        .then((results) => {
          cachedDiscovery = results;
          cachedDiscoveryKey = overridesKey;
          cachedAt = Date.now();
          return results;
        })
        .catch(() => cachedDiscovery)
        .finally(() => {
          if (inFlightDiscovery === bgPromise) {
            inFlightDiscovery = null;
            inFlightDiscoveryKey = '';
          }
        });
      inFlightDiscovery = bgPromise;
      inFlightDiscoveryKey = overridesKey;
    }
    return cachedDiscovery;
  }

  // Deduplicate concurrent cold misses or concurrent forceRefresh calls with matching overrides.
  if (inFlightDiscovery && inFlightDiscoveryKey === overridesKey && !forceRefresh) {
    return inFlightDiscovery;
  }

  const scanPromise = runDiscoveryScan(process.env, binaryOverrides || {})
    .then((results) => {
      cachedDiscovery = results;
      cachedDiscoveryKey = overridesKey;
      cachedAt = Date.now();
      return results;
    })
    .finally(() => {
      if (inFlightDiscovery === scanPromise) {
        inFlightDiscovery = null;
        inFlightDiscoveryKey = '';
      }
    });
  inFlightDiscovery = scanPromise;
  inFlightDiscoveryKey = overridesKey;
  return scanPromise;
}

function prewarmLocalEngines() {
  if (process.env.NODE_ENV === 'test' || process.env.PI_STUDIO_SKIP_ENGINE_PREWARM === '1') {
    return;
  }
  if (cachedDiscovery || inFlightDiscovery) return;
  void discoverLocalEngines().catch(() => {});
}

function clearEngineDiscoveryCache() {
  cachedDiscovery = null;
  cachedDiscoveryKey = '';
  cachedAt = 0;
  inFlightDiscovery = null;
  inFlightDiscoveryKey = '';
  cachedSystemProxy = null;
  cachedSystemProxyAt = 0;
  binaryVersionCache.clear();
}

function listExecutionHosts() {
  const hosts = [
    {
      id: 'local',
      name: '本地电脑',
      kind: 'local',
      status: 'reachable',
      host: 'localhost',
      defaultWorkdir: '',
    },
  ];
  try {
    const remoteHosts = require('../../remote-hosts/index.cjs');
    for (const host of remoteHosts.listHosts() || []) {
      hosts.push({
        id: host.id,
        name: host.name || host.host,
        kind: 'remote_ssh',
        status: host.lastProbeStatus || 'unknown',
        host: host.host,
        defaultWorkdir: host.defaultWorkdir || '',
      });
    }
  } catch {
    // Remote hosts module may be unavailable in isolated unit tests.
  }
  return hosts;
}

async function resolveEngineBinary(engineId, customEngine = {}, options = {}) {
  const spec = getEngineSpec(engineId);
  const baseEnv = options.env
    ? options.env
    : mergeLoginAndProcessEnv(await getLoginShellEnv(), process.env);
  const enriched = buildEnrichedEnv(baseEnv);
  const proxyCfg = readStudioProxyConfig();
  const needSystemProxy = (!proxyCfg || proxyCfg.mode === 'system') && !hasAnyProxyEnv(enriched);
  const systemProxy = needSystemProxy ? await detectSystemProxy() : null;
  const env = applyStudioProxyEnv(enriched, systemProxy, proxyCfg);
  const customCmd = typeof customEngine?.binaryPath === 'string' ? customEngine.binaryPath.trim() : '';
  const probe = await probeSingleEngine(spec, { env, customBinary: customCmd });
  let execEnv = probe.binaryPath ? prependBinaryDirToEnv(env, probe.binaryPath) : env;
  if (probe.acpBinaryPath && probe.acpBinaryPath !== probe.binaryPath) {
    execEnv = prependBinaryDirToEnv(execEnv, probe.acpBinaryPath);
  }
  return { spec, probe, env: execEnv };
}

// Presence-only auth indicators for external CLIs (never reads secret values, never touches ~/.pi).
const ENGINE_AUTH_ENV_HINTS = Object.freeze({
  'claude-code': ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'],
  codex: ['OPENAI_API_KEY'],
  'gemini-cli': ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  'antigravity-cli': ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  opencode: ['OPENCODE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY'],
  'qwen-code': ['DASHSCOPE_API_KEY', 'OPENAI_API_KEY'],
  'kimi-cli': ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
  'codebuddy-cli': ['CODEBUDDY_API_KEY', 'TENCENT_API_KEY'],
  'cursor-agent': ['CURSOR_API_KEY'],
  'copilot-cli': ['GITHUB_TOKEN', 'GH_TOKEN'],
  'factory-droid': ['FACTORY_API_KEY'],
  aider: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY'],
});

const ENGINE_AUTH_DIR_HINTS = Object.freeze({
  'claude-code': [['.claude']],
  codex: [['.codex']],
  'gemini-cli': [['.gemini']],
  'antigravity-cli': [['.gemini']],
  opencode: [['.local', 'share', 'opencode'], ['.config', 'opencode']],
  'qwen-code': [['.qwen']],
  'kimi-cli': [['.kimi']],
  'codebuddy-cli': [['.codebuddy']],
  'cursor-agent': [['.cursor']],
  'kiro-cli': [['.kiro']],
  'copilot-cli': [['.config', 'gh']],
  'factory-droid': [['.factory']],
});

async function detectEngineAuthHint(engineId, env) {
  const envKeys = ENGINE_AUTH_ENV_HINTS[engineId] || [];
  for (const key of envKeys) {
    if (env && typeof env[key] === 'string' && env[key].trim()) {
      return { authStatus: 'ready', authDetail: `检测到环境变量 ${key}` };
    }
  }
  const home = os.homedir();
  const dirHints = ENGINE_AUTH_DIR_HINTS[engineId] || [];
  for (const segments of dirHints) {
    try {
      await fsp.access(path.join(home, ...segments));
      return { authStatus: 'ready', authDetail: '检测到本机 CLI 登录/配置目录' };
    } catch {
      // Try next indicator.
    }
  }
  return { authStatus: 'unknown', authDetail: 'CLI 可执行（未检测到显式凭据环境变量，如未登录请先在终端完成授权）' };
}

async function probeLocalEngineHealth(engineId, { env, customBinary = '' } = {}) {
  const startedAt = Date.now();
  const spec = getEngineSpec(engineId);
  if (!spec) {
    return {
      engineId: String(engineId || ''),
      ok: false,
      available: false,
      version: '',
      binaryPath: '',
      authStatus: 'missing',
      authDetail: '未识别的引擎标识',
      mcpSupported: false,
      checkedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }
  if (spec.id === 'pi-studio') {
    return {
      engineId: spec.id,
      ok: true,
      available: true,
      version: 'builtin',
      binaryPath: 'builtin',
      authStatus: 'ready',
      authDetail: '内置 Pi Durable 运行时与 Studio 模型配置已就绪',
      mcpSupported: true,
      checkedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }

  const baseEnv = env ? env : mergeLoginAndProcessEnv(await getLoginShellEnv(), process.env);
  const enrichedEnv = buildEnrichedEnv(baseEnv);
  const probe = await probeSingleEngine(spec, { env: enrichedEnv, customBinary });
  const mcpSupported = Boolean(spec.mcpInjection && spec.mcpInjection !== 'prompt_only');

  if (!probe.available || !probe.binaryPath) {
    return {
      engineId: spec.id,
      ok: false,
      available: false,
      version: '',
      binaryPath: '',
      authStatus: 'missing',
      authDetail: customBinary ? `未在指定路径找到可执行文件：${customBinary}` : '本机 PATH 中未检测到该 CLI',
      mcpSupported,
      checkedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }

  // Fresh spawn check to confirm the binary actually launches cleanly.
  const spawnEnv = prependBinaryDirToEnv(enrichedEnv, probe.binaryPath);
  let liveVersion = probe.version || '';
  let execOk = true;
  let execError = '';
  try {
    const versionArgs = Array.isArray(spec.versionArgs) && spec.versionArgs.length > 0
      ? spec.versionArgs
      : ['--version'];
    const { stdout, stderr } = await execFileAsync(probe.binaryPath, versionArgs, {
      timeout: HEALTH_PROBE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      env: spawnEnv,
    });
    const combined = `${stdout || ''}\n${stderr || ''}`.trim();
    const firstLine = combined.split(/\r?\n/).find((line) => line.trim()) || '';
    const match = firstLine.match(/\b\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?\b/);
    if (match) liveVersion = match[0];
    else if (firstLine) liveVersion = firstLine.slice(0, 48);
  } catch (err) {
    execOk = false;
    if (err?.killed || err?.signal === 'SIGTERM' || err?.code === 'ETIMEDOUT') {
      execError = `响应超时（超过 ${Math.round(HEALTH_PROBE_TIMEOUT_MS / 1000)} 秒，首次运行可能正在等待系统安全校验，请稍后重试）`;
    } else {
      const stderrLine = String(err?.stderr || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      execError = stderrLine || (err instanceof Error ? err.message : String(err));
    }
  }

  if (!execOk) {
    return {
      engineId: spec.id,
      ok: false,
      available: true,
      version: liveVersion,
      binaryPath: probe.binaryPath,
      authStatus: 'unconfigured',
      authDetail: `CLI 执行自检失败：${execError.slice(0, 140)}`,
      mcpSupported,
      checkedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }

  const hint = await detectEngineAuthHint(spec.id, enrichedEnv);
  return {
    engineId: spec.id,
    ok: true,
    available: true,
    version: liveVersion || 'installed',
    binaryPath: probe.binaryPath,
    authStatus: hint.authStatus,
    authDetail: hint.authDetail,
    mcpSupported,
    checkedAt: Date.now(),
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

module.exports = {
  applyStudioProxyEnv,
  buildEnrichedEnv,
  clearEngineDiscoveryCache,
  collectSearchPathEntries,
  discoverLocalEngines,
  listExecutionHosts,
  mergeLoginAndProcessEnv,
  parseMacScutilProxy,
  prependBinaryDirToEnv,
  prewarmLocalEngines,
  probeLocalEngineHealth,
  probeSingleEngine,
  readNpmPackageVersionFast,
  resolveBinaryPath,
  resolveEngineBinary,
};
