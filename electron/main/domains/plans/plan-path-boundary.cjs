/**
 * Open-time `O_NOFOLLOW` + `realpath` path boundary & sensitive-file guard
 * for Scheduled Plans.
 *
 * Security invariants (Q1 + PR 1B-3):
 * 1. Sensitive path blacklist (`~/.ssh`, `.env`, Keychains, private keys,
 *    Studio SQLite database/backups) is evaluated on BOTH the raw resolved path
 *    AND `fs.realpathSync` so symlinks inside `readRoots` or `workdir` pointing
 *    to `~/.ssh` or `.env` cannot bypass checks.
 * 2. Every file access verifies that the canonical real path stays within the
 *    allowed roots (`read`: `[workdir, outputDir, ...readRoots]`; `write`:
 *    strictly managed `[managedWorkdir, outputDir]` in `safe` mode or
 *    `[workdir, outputDir]` otherwise — `readRoots` are ALWAYS read-only!).
 * 3. `openPlanFileSafely` opens files with `O_NOFOLLOW` on POSIX and checks
 *    `fstatSync(fd)` `(dev, ino)` against the pre-verified `lstatSync` to guard
 *    against symlink-swap TOCTOU races at open time.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');
const { isManagedPlanPath } = require('./plan-storage.cjs');
const { normalizePlanPermissionPolicy } = require('./plan-permission-policy.cjs');

const SAFE_ENV_TEMPLATE_RE = /^\.env\.(?:example|sample|template|dist)$/i;
const SENSITIVE_DOTENV_RE = /^\.env(?:\..+)?$/i;
const SENSITIVE_FILENAMES = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'authorized_keys',
  'known_hosts',
  'credentials',
  'credentials.json',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'weave.sqlite',
  'weave.sqlite-wal',
  'weave.sqlite-shm',
  'weave.sqlite-journal',
  'pi-studio.sqlite',
  'pi-studio.sqlite-wal',
  'pi-studio.sqlite-shm',
]);
const SENSITIVE_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore']);

function isWithinOrEqual(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function safeRealpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

/**
 * Resolve the deepest existing ancestor via `realpathSync` and append any
 * non-existent trailing segments (used when validating new files to be written).
 */
function resolveRealpathOrNearestAncestor(target) {
  const resolved = path.resolve(target);
  const direct = safeRealpath(resolved);
  if (direct) return { realPath: direct, exists: true };

  const missingSegments = [];
  let cursor = resolved;
  while (true) {
    const parent = path.dirname(cursor);
    missingSegments.unshift(path.basename(cursor));
    if (parent === cursor) {
      return { realPath: resolved, exists: false };
    }
    const parentReal = safeRealpath(parent);
    if (parentReal) {
      return {
        realPath: path.join(parentReal, ...missingSegments),
        exists: false,
      };
    }
    cursor = parent;
  }
}

function buildSensitiveDirectoryRoots({ homeDir = os.homedir(), studioRoot = studioDataDirectory() } = {}) {
  const home = path.resolve(homeDir || os.homedir());
  const rawDirs = [
    path.join(home, '.ssh'),
    path.join(home, '.aws'),
    path.join(home, '.gnupg'),
    path.join(home, '.kube'),
    path.join(home, '.docker'),
    path.join(home, 'Library', 'Keychains'),
    path.join(home, 'Library', 'Cookies'),
    path.join(home, '.pi'),
    '/etc/shadow',
    '/etc/sudoers',
    '/etc/sudoers.d',
  ];
  const expanded = new Set();
  for (const dir of rawDirs) {
    const resolved = path.resolve(dir);
    expanded.add(resolved);
    const real = safeRealpath(resolved);
    if (real) expanded.add(real);
  }
  const studioDirs = [];
  if (studioRoot) {
    const resolvedStudio = path.resolve(studioRoot);
    studioDirs.push(resolvedStudio);
    const realStudio = safeRealpath(resolvedStudio);
    if (realStudio && realStudio !== resolvedStudio) studioDirs.push(realStudio);
  }
  return {
    sensitiveDirs: [...expanded],
    studioRoots: studioDirs,
  };
}

/**
 * Check whether a candidate path (evaluated on raw and real paths) hits a
 * sensitive credential/key/system blacklist. Own managed plan workdir/outputDir
 * are exempt from the `studioDataDirectory` block while sibling plans and
 * `pi-studio.sqlite` remain blocked.
 */
function matchSensitiveBlacklist(candidatePath, {
  homeDir = os.homedir(),
  studioRoot = studioDataDirectory(),
  ownManagedRoots = [],
} = {}) {
  const resolved = path.resolve(candidatePath);
  const base = path.basename(resolved);
  const lowerBase = base.toLowerCase();
  const ext = path.extname(lowerBase);

  if (SENSITIVE_DOTENV_RE.test(base) && !SAFE_ENV_TEMPLATE_RE.test(base)) {
    return { blocked: true, reason: `禁止访问敏感环境变量文件（${base}）` };
  }
  if (SENSITIVE_FILENAMES.has(lowerBase)) {
    return { blocked: true, reason: `禁止访问敏感凭据/密钥文件（${base}）` };
  }
  if (SENSITIVE_EXTENSIONS.has(ext)) {
    return { blocked: true, reason: `禁止访问私钥/证书文件（${base}）` };
  }

  const { sensitiveDirs, studioRoots } = buildSensitiveDirectoryRoots({ homeDir, studioRoot });
  for (const blockedDir of sensitiveDirs) {
    if (isWithinOrEqual(resolved, blockedDir)) {
      return { blocked: true, reason: `禁止访问敏感系统或凭据目录（${blockedDir}）` };
    }
  }

  // Block Studio's own database / backups / other plans while allowing this run's own managed roots.
  const canonicalOwnRoots = ownManagedRoots
    .filter((root) => typeof root === 'string' && root.trim())
    .flatMap((root) => {
      const abs = path.resolve(root);
      const real = safeRealpath(abs);
      return real && real !== abs ? [abs, real] : [abs];
    });
  for (const sRoot of studioRoots) {
    if (isWithinOrEqual(resolved, sRoot)) {
      const insideOwnManaged = canonicalOwnRoots.some((own) => isWithinOrEqual(resolved, own));
      if (!insideOwnManaged) {
        return { blocked: true, reason: '禁止访问 Weave 应用数据目录或其它计划目录' };
      }
    }
  }

  return { blocked: false, reason: '' };
}

/**
 * Validate extra `readRoots` at save-time and runtime using `realpathSync`
 * so symlinks pointing into `~/.ssh`, Keychains, or Studio DB are rejected.
 */
function validatePlanReadRoots(readRoots, {
  homeDir = os.homedir(),
  storageOptions,
} = {}) {
  if (!Array.isArray(readRoots) || !readRoots.length) return { ok: true, roots: [] };
  const studioRoot = storageOptions?.root || studioDataDirectory();
  const validated = [];

  for (const rawRoot of readRoots) {
    if (typeof rawRoot !== 'string' || !rawRoot.trim()) continue;
    const resolved = path.resolve(rawRoot.trim());
    const rawCheck = matchSensitiveBlacklist(resolved, { homeDir, studioRoot });
    if (rawCheck.blocked) {
      return { ok: false, error: `额外可读目录不安全（${resolved}）：${rawCheck.reason}` };
    }
    const { realPath } = resolveRealpathOrNearestAncestor(resolved);
    const realCheck = matchSensitiveBlacklist(realPath, { homeDir, studioRoot });
    if (realCheck.blocked) {
      return { ok: false, error: `额外可读目录真实路径不安全（${resolved} -> ${realPath}）：${realCheck.reason}` };
    }
    validated.push({ rawPath: resolved, realPath });
  }

  return { ok: true, roots: validated };
}

function canonicalizeRoots(roots) {
  const result = [];
  const seen = new Set();
  for (const root of roots) {
    if (typeof root !== 'string' || !root.trim()) continue;
    const resolved = path.resolve(root.trim());
    const { realPath } = resolveRealpathOrNearestAncestor(resolved);
    if (!seen.has(realPath)) {
      seen.add(realPath);
      result.push({ rawPath: resolved, realPath });
    }
  }
  return result;
}

/**
 * Check whether any component between `matchedRoot` and `targetPath` is a symlink.
 */
function findSymlinkInSubpath(rawTarget, rawRoot) {
  const rel = path.relative(rawRoot, rawTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  if (!rel) {
    const stat = fs.lstatSync(rawTarget, { throwIfNoEntry: false });
    return stat?.isSymbolicLink() ? rawTarget : null;
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = rawRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const stat = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) return cursor;
  }
  return null;
}

/**
 * Validate a file/directory path for a scheduled plan tool call (`read` / `write`).
 * Uses `realpathSync` + `lstatSync` symlink inspection + sensitive blacklist.
 */
function resolveAndValidatePlanPath(targetPath, {
  access = 'read',
  workdir = '',
  outputDir = '',
  readRoots = [],
  permissionPolicy,
  storageOptions,
  homeDir = os.homedir(),
  disallowSymlinks = false,
} = {}) {
  const studioRoot = storageOptions?.root || studioDataDirectory();
  const baseDir = workdir ? path.resolve(workdir) : process.cwd();
  const rawInput = typeof targetPath === 'string' && targetPath.trim() ? targetPath.trim() : '.';
  const resolved = path.isAbsolute(rawInput) ? path.resolve(rawInput) : path.resolve(baseDir, rawInput);

  const effectivePolicy = normalizePlanPermissionPolicy(permissionPolicy, {
    readRoots,
    storageOptions,
  });

  const ownManagedRoots = [];
  if (workdir && isManagedPlanPath(workdir, storageOptions)) ownManagedRoots.push(workdir);
  if (outputDir && isManagedPlanPath(outputDir, storageOptions)) ownManagedRoots.push(outputDir);

  // 1. Check raw path against sensitive blacklist.
  const rawSensitive = matchSensitiveBlacklist(resolved, { homeDir, studioRoot, ownManagedRoots });
  if (rawSensitive.blocked) {
    return { allowed: false, reason: 'sensitive_blacklist', error: rawSensitive.reason, resolvedPath: resolved };
  }

  // 2. Resolve canonical realpath (or deepest existing ancestor) and re-check sensitive blacklist.
  const { realPath, exists } = resolveRealpathOrNearestAncestor(resolved);
  const realSensitive = matchSensitiveBlacklist(realPath, { homeDir, studioRoot, ownManagedRoots });
  if (realSensitive.blocked) {
    return {
      allowed: false,
      reason: 'sensitive_blacklist_realpath',
      error: `${realSensitive.reason}（真实路径：${realPath}）`,
      resolvedPath: resolved,
      realPath,
    };
  }

  // 3. Build allowed roots for read vs write.
  let allowedRootsList;
  if (access === 'write') {
    // `readRoots` are strictly READ-ONLY and never included in write roots.
    if (effectivePolicy.mode === 'safe') {
      allowedRootsList = [
        ...(outputDir ? [outputDir] : []),
        ...(workdir && isManagedPlanPath(workdir, storageOptions) ? [workdir] : []),
      ];
    } else {
      allowedRootsList = [
        ...(workdir ? [workdir] : []),
        ...(outputDir ? [outputDir] : []),
      ];
    }
  } else {
    allowedRootsList = [
      ...(workdir ? [workdir] : []),
      ...(outputDir ? [outputDir] : []),
      ...(Array.isArray(readRoots) ? readRoots : []),
    ];
  }

  const canonicalAllowed = canonicalizeRoots(allowedRootsList);
  if (!canonicalAllowed.length) {
    return {
      allowed: false,
      reason: 'no_allowed_roots',
      error: access === 'write'
        ? '当前计划策略未配置允许写入的目标目录'
        : '当前计划未配置允许读取的工作目录',
      resolvedPath: resolved,
      realPath,
    };
  }

  // Verify the canonical realpath lies within at least one allowed root.
  const matchedRealRoot = canonicalAllowed.find((entry) => isWithinOrEqual(realPath, entry.realPath));
  if (!matchedRealRoot) {
    const readRootEscape = access === 'write'
      && canonicalizeRoots(readRoots).some((entry) => isWithinOrEqual(realPath, entry.realPath));
    return {
      allowed: false,
      reason: readRootEscape ? 'read_root_write_denied' : 'outside_allowed_roots',
      error: readRootEscape
        ? `额外可读目录仅允许只读访问，禁止写入（${resolved}）`
        : access === 'write'
          ? `写入路径超出计划允许的写入边界（${resolved} -> ${realPath}）`
          : `读取路径超出计划允许的目录边界（${resolved} -> ${realPath}）`,
      resolvedPath: resolved,
      realPath,
    };
  }

  // Detect leaf/subpath symlinks: always block writing through symlinks, and block
  // symlinks that jump outside their containing root (or any symlink when disallowSymlinks=true).
  const matchedRawRoot = canonicalAllowed.find((entry) => isWithinOrEqual(resolved, entry.rawPath));
  const symlinkHit = matchedRawRoot ? findSymlinkInSubpath(resolved, matchedRawRoot.rawPath) : null;
  const leafStat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  const leafIsSymlink = Boolean(leafStat?.isSymbolicLink());

  if (access === 'write' && (leafIsSymlink || symlinkHit)) {
    return {
      allowed: false,
      reason: 'symlink_write_denied',
      error: `禁止通过符号链接写入文件（${symlinkHit || resolved}）`,
      resolvedPath: resolved,
      realPath,
    };
  }
  if (disallowSymlinks && (leafIsSymlink || symlinkHit)) {
    return {
      allowed: false,
      reason: 'symlink_denied',
      error: `打开时路径边界禁止符号链接（${symlinkHit || resolved}）`,
      resolvedPath: resolved,
      realPath,
    };
  }

  return {
    allowed: true,
    reason: 'within_boundary',
    resolvedPath: resolved,
    realPath,
    exists,
    matchedRoot: matchedRealRoot.realPath,
    lstat: leafStat || null,
  };
}

/**
 * Open-time TOCTOU-resistant file opener using `O_NOFOLLOW` + `fstat` `(dev, ino)`
 * verification. Caller is responsible for closing the returned `fd` (or using
 * `readPlanFileSafely` / `writePlanFileSafely`).
 */
function openPlanFileSafely(targetPath, options = {}) {
  const access = options.access === 'write' ? 'write' : 'read';
  const check = resolveAndValidatePlanPath(targetPath, {
    ...options,
    access,
    disallowSymlinks: true,
  });
  if (!check.allowed) {
    const error = new Error(check.error);
    error.code = 'EPLANBOUNDARY';
    error.boundaryReason = check.reason;
    throw error;
  }

  const nofollow = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0;
  const flags = access === 'write'
    ? (fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | nofollow)
    : (fs.constants.O_RDONLY | nofollow);

  if (access === 'write') {
    fs.mkdirSync(path.dirname(check.realPath), { recursive: true });
  }

  let fd;
  try {
    fd = fs.openSync(check.resolvedPath, flags, 0o600);
  } catch (openError) {
    if (openError?.code === 'ELOOP') {
      const error = new Error(`打开文件时检测到符号链接（O_NOFOLLOW 拦截）：${check.resolvedPath}`);
      error.code = 'EPLANBOUNDARY';
      error.boundaryReason = 'o_nofollow_symlink';
      throw error;
    }
    throw openError;
  }

  // Re-verify opened descriptor identity (`dev`, `ino`) against pre-open `lstat`
  // when reading an existing file to catch concurrent swap races.
  try {
    const fdStat = fs.fstatSync(fd);
    if (check.lstat && (fdStat.dev !== check.lstat.dev || fdStat.ino !== check.lstat.ino)) {
      fs.closeSync(fd);
      const error = new Error(`打开文件时检测到并发替换（dev/ino 失配）：${check.resolvedPath}`);
      error.code = 'EPLANBOUNDARY';
      error.boundaryReason = 'toctou_inode_mismatch';
      throw error;
    }
    return {
      fd,
      resolvedPath: check.resolvedPath,
      realPath: check.realPath,
      stat: fdStat,
    };
  } catch (verifyError) {
    try { fs.closeSync(fd); } catch { /* already closed */ }
    throw verifyError;
  }
}

function readPlanFileSafely(targetPath, options = {}) {
  const opened = openPlanFileSafely(targetPath, { ...options, access: 'read' });
  try {
    return fs.readFileSync(opened.fd, options.encoding || 'utf8');
  } finally {
    fs.closeSync(opened.fd);
  }
}

function writePlanFileSafely(targetPath, content, options = {}) {
  const opened = openPlanFileSafely(targetPath, { ...options, access: 'write' });
  try {
    fs.writeFileSync(opened.fd, content, options.encoding || 'utf8');
    return { resolvedPath: opened.resolvedPath, realPath: opened.realPath };
  } finally {
    fs.closeSync(opened.fd);
  }
}

const PLAN_READ_PATH_TOOLS = new Set(['read', 'ls', 'find', 'grep']);
const PLAN_WRITE_PATH_TOOLS = new Set(['write', 'edit']);

/**
 * Validate a Durable file tool call (`read`/`ls`/`find`/`grep`/`write`/`edit`)
 * against the run's frozen path boundary. Returns `null` when allowed, or
 * `{ reason, block }` when blocked.
 */
function validatePlanToolPathCall(call, {
  configSnapshot = {},
  effectiveOutputDir = '',
  storageOptions,
  homeDir = os.homedir(),
} = {}) {
  const name = String(call?.name || '').trim().toLowerCase();
  const isRead = PLAN_READ_PATH_TOOLS.has(name);
  const isWrite = PLAN_WRITE_PATH_TOOLS.has(name);
  if (!isRead && !isWrite) return null;

  const args = call?.arguments && typeof call.arguments === 'object' ? call.arguments : {};
  const targetPath = typeof args.path === 'string' && args.path.trim()
    ? args.path.trim()
    : (isRead ? '.' : '');
  if (!targetPath) return null;

  const check = resolveAndValidatePlanPath(targetPath, {
    access: isWrite ? 'write' : 'read',
    workdir: configSnapshot.workdir || '',
    outputDir: effectiveOutputDir || configSnapshot.outputDir || '',
    readRoots: configSnapshot.readRoots || [],
    permissionPolicy: configSnapshot.permissionPolicy,
    storageOptions,
    homeDir,
  });

  if (check.allowed) return null;
  return {
    reason: check.reason,
    block: `计划路径边界校验已拦截工具调用（${call?.name || name}）：${check.error}`,
  };
}

module.exports = {
  PLAN_READ_PATH_TOOLS,
  PLAN_WRITE_PATH_TOOLS,
  matchSensitiveBlacklist,
  openPlanFileSafely,
  readPlanFileSafely,
  resolveAndValidatePlanPath,
  validatePlanReadRoots,
  validatePlanToolPathCall,
  writePlanFileSafely,
};
