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
const CACHE_TTL_MS = 5 * 60_000;
const STALE_TTL_MS = 30 * 60_000;

let cachedDiscovery = null;
let cachedAt = 0;
let inFlightDiscovery = null;
let cachedLoginShellEnv = null;
let loginShellEnvPromise = null;

// Per-binary version cache keyed by realPath (or binaryPath) + stat signature (mtimeMs:size).
// Avoids re-spawning `--version` when the underlying executable has not changed.
const binaryVersionCache = new Map();

async function getLoginShellEnv() {
  if (process.platform === 'win32' || process.env.NODE_ENV === 'test' || process.env.PI_STUDIO_SKIP_SHELL_ENV === '1') {
    return {};
  }
  if (cachedLoginShellEnv) return cachedLoginShellEnv;
  if (loginShellEnvPromise) return loginShellEnvPromise;

  loginShellEnvPromise = (async () => {
    const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
    try {
      const { stdout } = await execFileAsync(shell, ['-ilc', 'env -0'], {
        timeout: 1_500,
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
      return parsed;
    } catch {
      cachedLoginShellEnv = {};
      return {};
    } finally {
      loginShellEnvPromise = null;
    }
  })();

  return loginShellEnvPromise;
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
        const versions = fs.readdirSync(nvmVersionsDir).sort().reverse();
        for (const ver of versions.slice(0, 3)) {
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
        env,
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

  if (!binaryPath) {
    return {
      ...spec,
      available: false,
      binaryPath: '',
      version: '',
      error: '',
      checkedAt: Date.now(),
    };
  }

  const { version, error } = await probeBinaryVersion(binaryPath, spec, { env, stat: binaryStat });

  return {
    ...spec,
    available: true,
    binaryPath,
    version,
    error,
    checkedAt: Date.now(),
  };
}

async function runDiscoveryScan(baseEnv) {
  const searchDirs = collectSearchPathEntries(baseEnv);
  const sep = process.platform === 'win32' ? ';' : ':';
  const enrichedEnv = { ...baseEnv, PATH: searchDirs.join(sep) };
  const dirIndex = await buildDirectoryIndex(searchDirs);
  const specs = listEngineSpecs();
  return Promise.all(
    specs.map((spec) => probeSingleEngine(spec, { env: enrichedEnv, searchDirs, dirIndex })),
  );
}

async function discoverLocalEngines({ forceRefresh = false, env } = {}) {
  if (env) {
    return runDiscoveryScan(env);
  }

  const now = Date.now();
  const age = now - cachedAt;

  // Fresh cache hit: immediate 0ms return.
  if (!forceRefresh && cachedDiscovery && age < CACHE_TTL_MS) {
    return cachedDiscovery;
  }

  // Stale-while-revalidate window: return cached immediately and refresh quietly in background.
  if (!forceRefresh && cachedDiscovery && age < STALE_TTL_MS) {
    if (!inFlightDiscovery) {
      inFlightDiscovery = runDiscoveryScan(process.env)
        .then((results) => {
          cachedDiscovery = results;
          cachedAt = Date.now();
          return results;
        })
        .catch(() => cachedDiscovery)
        .finally(() => {
          inFlightDiscovery = null;
        });
    }
    return cachedDiscovery;
  }

  // Deduplicate concurrent cold misses or concurrent forceRefresh calls.
  if (inFlightDiscovery && !forceRefresh) {
    return inFlightDiscovery;
  }

  const scanPromise = runDiscoveryScan(process.env)
    .then((results) => {
      cachedDiscovery = results;
      cachedAt = Date.now();
      return results;
    })
    .finally(() => {
      if (inFlightDiscovery === scanPromise) {
        inFlightDiscovery = null;
      }
    });
  inFlightDiscovery = scanPromise;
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
  cachedAt = 0;
  inFlightDiscovery = null;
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
    : { ...(await getLoginShellEnv()), ...process.env };
  const env = buildEnrichedEnv(baseEnv);
  const customCmd = typeof customEngine?.binaryPath === 'string' ? customEngine.binaryPath.trim() : '';
  const probe = await probeSingleEngine(spec, { env, customBinary: customCmd });
  return { spec, probe, env };
}

module.exports = {
  buildEnrichedEnv,
  clearEngineDiscoveryCache,
  collectSearchPathEntries,
  discoverLocalEngines,
  listExecutionHosts,
  prewarmLocalEngines,
  probeSingleEngine,
  readNpmPackageVersionFast,
  resolveBinaryPath,
  resolveEngineBinary,
};
