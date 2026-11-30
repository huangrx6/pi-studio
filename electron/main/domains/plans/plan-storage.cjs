/**
 * Managed filesystem storage for scheduled plans and per-run deliverables.
 *
 * Layout under `<studioDataDirectory>/data/plans/`:
 *   <plan-id>/
 *     workspace/          Default workdir when a plan is not bound to a project.
 *     runs/
 *       <run-id>/
 *         report.md       Complete, untruncated final Markdown answer.
 *         files/          Default isolated output directory for this run.
 *         meta.json       Frozen prompt/config snapshot, timing, status, artifacts, sessionId.
 *
 * Retention policy:
 *   1. Normal rule (union — keeps MORE): a finished run directory is pruned only when
 *      BOTH rank >= retentionCount (default 30) AND age > retentionDays (default 90d).
 *   2. Emergency disk-cap override (`retentionMaxMb`, default 512 MiB): when total
 *      finished run storage still exceeds the cap after the normal rule, this emergency
 *      override MAY evict older finished run directories even if they do not satisfy
 *      the normal union rule (active runs and the single newest finished run are never
 *      evicted). Every emergency override records `reason: 'disk_cap_override'` into
 *      meta.json and returns a structured event so the scheduler notifies the user.
 *   Pruning removes only the managed `runs/<run-id>/` directory; user custom output
 *   directories and SQLite summary rows are never deleted.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  STUDIO_MANAGED_DATA_DIR,
  managedDataSubdirectory,
  plansDirectory,
  studioDataDirectory,
} = require('../../core/studio-paths.cjs');

const SAFE_ENTITY_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const DEFAULT_RETENTION_COUNT = 30;
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_RETENTION_MAX_MB = 512;
const MAX_ARTIFACTS = 100;
const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_ENTRIES = 1_000;
const SCAN_SKIP_DIRS = new Set(['.git', 'node_modules', '.pi-studio', '.pi', '.hg', '.svn']);

function assertSafePlanEntityId(value, label = '标识') {
  if (typeof value !== 'string' || !SAFE_ENTITY_ID.test(value)) {
    throw new Error(`无效的计划${label}`);
  }
  return value;
}

function plansRoot(root = studioDataDirectory()) {
  return plansDirectory(root);
}

function ensurePlanDirectory(planId, { root = studioDataDirectory() } = {}) {
  const safePlanId = assertSafePlanEntityId(planId, ' ID');
  return managedDataSubdirectory(root, [STUDIO_MANAGED_DATA_DIR, 'plans', safePlanId], { create: true });
}

function ensurePlanWorkdir(planId, { root = studioDataDirectory() } = {}) {
  const safePlanId = assertSafePlanEntityId(planId, ' ID');
  return managedDataSubdirectory(
    root,
    [STUDIO_MANAGED_DATA_DIR, 'plans', safePlanId, 'workspace'],
    { create: true },
  );
}

function managedPlanWorkdirPath(planId, { root = studioDataDirectory() } = {}) {
  const safePlanId = assertSafePlanEntityId(planId, ' ID');
  return path.join(plansRoot(root), safePlanId, 'workspace');
}

function isManagedPlanPath(targetPath, { root = studioDataDirectory() } = {}) {
  if (typeof targetPath !== 'string' || !targetPath) return false;
  const resolvedRoot = path.resolve(plansRoot(root));
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    return true;
  }
  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.existsSync(resolvedTarget) ? fs.realpathSync(resolvedTarget) : resolvedTarget;
    return realTarget === realRoot || realTarget.startsWith(`${realRoot}${path.sep}`);
  } catch {
    return false;
  }
}

function ensurePlanRunDirectories(planId, runId, { root = studioDataDirectory() } = {}) {
  const safePlanId = assertSafePlanEntityId(planId, ' ID');
  const safeRunId = assertSafePlanEntityId(runId, '运行 ID');
  const runDir = managedDataSubdirectory(
    root,
    [STUDIO_MANAGED_DATA_DIR, 'plans', safePlanId, 'runs', safeRunId],
    { create: true },
  );
  const filesDir = managedDataSubdirectory(
    root,
    [STUDIO_MANAGED_DATA_DIR, 'plans', safePlanId, 'runs', safeRunId, 'files'],
    { create: true },
  );
  return {
    runDir,
    filesDir,
    reportPath: path.join(runDir, 'report.md'),
    metaPath: path.join(runDir, 'meta.json'),
  };
}

/**
 * Resolve an existing managed run directory strictly under `<root>/data/plans/<planId>/runs/<runId>`.
 * Rejects path traversal and symlinks escaping the managed plans root.
 */
function resolveManagedRunDir(planId, runId, { root = studioDataDirectory() } = {}) {
  const safePlanId = assertSafePlanEntityId(planId, ' ID');
  const safeRunId = assertSafePlanEntityId(runId, '运行 ID');
  const rootReal = managedDataSubdirectory(root, [STUDIO_MANAGED_DATA_DIR, 'plans'], { create: false });
  if (!rootReal) return null;
  const candidate = path.join(rootReal, safePlanId, 'runs', safeRunId);
  const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) return null;
  const realCandidate = fs.realpathSync(candidate);
  const expectedPrefix = path.join(rootReal, safePlanId, 'runs') + path.sep;
  if (!realCandidate.startsWith(expectedPrefix)) {
    throw new Error('计划运行目录越界，已拒绝访问');
  }
  return realCandidate;
}

function atomicWriteText(filePath, content) {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try { fs.rmSync(tempPath, { force: true }); } catch { /* ignore cleanup error */ }
    throw error;
  }
}

function writeRunDeliverables(runDir, { report = '', meta = {} } = {}) {
  if (!runDir) return { reportPath: '', metaPath: '' };
  const reportPath = path.join(runDir, 'report.md');
  const metaPath = path.join(runDir, 'meta.json');
  atomicWriteText(reportPath, String(report || ''));
  atomicWriteText(metaPath, JSON.stringify(meta, null, 2));
  return { reportPath, metaPath };
}

function readRunReport(planId, runId, { root = studioDataDirectory() } = {}) {
  const dir = resolveManagedRunDir(planId, runId, { root });
  if (!dir) return null;
  const reportPath = path.join(dir, 'report.md');
  const stat = fs.lstatSync(reportPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink()) return null;
  return fs.readFileSync(reportPath, 'utf8');
}

function readRunMeta(planId, runId, { root = studioDataDirectory() } = {}) {
  const dir = resolveManagedRunDir(planId, runId, { root });
  if (!dir) return null;
  const metaPath = path.join(dir, 'meta.json');
  const stat = fs.lstatSync(metaPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink()) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function summarizeReport(text, maxLength = 320) {
  const cleaned = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^[#>*\-\d.\s]+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

function normalizeRelative(baseDir, absolutePath) {
  if (!baseDir) return path.basename(absolutePath);
  const rel = path.relative(baseDir, absolutePath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return absolutePath;
  return rel.replaceAll('\\', '/');
}

/**
 * Collect output artifacts for a finished run.
 *
 * Tool-recorded write/edit paths are the primary source (with explicit created vs
 * modified distinction). A bounded mtime scan of outputDir supplements files produced
 * via shell commands or external scripts without performing a full-tree diff.
 */
function collectRunArtifacts({
  workdir = '',
  outputDir = '',
  startedAt = 0,
  toolMutations = [],
} = {}) {
  const byPath = new Map();
  const resolvedWorkdir = workdir ? path.resolve(workdir) : '';
  const resolvedOutputDir = outputDir ? path.resolve(outputDir) : '';

  for (const mutation of toolMutations) {
    if (!mutation || typeof mutation.path !== 'string' || !mutation.path.trim()) continue;
    const raw = mutation.path.trim();
    const abs = path.isAbsolute(raw)
      ? path.resolve(raw)
      : resolvedWorkdir
        ? path.resolve(resolvedWorkdir, raw)
        : '';
    if (!abs) continue;
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) continue;
    const existing = byPath.get(abs);
    const kind = existing?.kind === 'created'
      ? 'created'
      : mutation.kind === 'created'
        ? 'created'
        : 'modified';
    const baseForRel = resolvedOutputDir && (abs === resolvedOutputDir || abs.startsWith(`${resolvedOutputDir}${path.sep}`))
      ? resolvedOutputDir
      : resolvedWorkdir;
    byPath.set(abs, {
      path: abs,
      relativePath: normalizeRelative(baseForRel, abs),
      name: path.basename(abs),
      kind,
      size: stat.size,
      source: 'tool',
    });
    if (byPath.size >= MAX_ARTIFACTS) break;
  }

  if (resolvedOutputDir && byPath.size < MAX_ARTIFACTS) {
    const outStat = fs.lstatSync(resolvedOutputDir, { throwIfNoEntry: false });
    if (outStat?.isDirectory() && !outStat.isSymbolicLink()) {
      const thresholdMs = Math.max(0, Number(startedAt || 0) - 1_000);
      let scanned = 0;
      const walk = (dir, depth) => {
        if (depth > MAX_SCAN_DEPTH || scanned >= MAX_SCAN_ENTRIES || byPath.size >= MAX_ARTIFACTS) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
        catch { return; }
        for (const entry of entries) {
          scanned += 1;
          if (scanned > MAX_SCAN_ENTRIES || byPath.size >= MAX_ARTIFACTS) break;
          if (entry.isSymbolicLink()) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (SCAN_SKIP_DIRS.has(entry.name)) continue;
            walk(full, depth + 1);
            continue;
          }
          if (!entry.isFile() || byPath.has(full)) continue;
          let stat;
          try { stat = fs.lstatSync(full); }
          catch { continue; }
          if (stat.isSymbolicLink() || stat.mtimeMs < thresholdMs) continue;
          const created = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs >= thresholdMs;
          byPath.set(full, {
            path: full,
            relativePath: normalizeRelative(resolvedOutputDir, full),
            name: entry.name,
            kind: created ? 'created' : 'modified',
            size: stat.size,
            source: 'mtime',
          });
        }
      };
      walk(resolvedOutputDir, 0);
    }
  }

  return [...byPath.values()].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function directorySizeBytes(dir) {
  let total = 0;
  const walk = (current) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try { total += fs.lstatSync(full).size; }
        catch { /* ignore unreadable file */ }
      }
    }
  };
  walk(dir);
  return total;
}

/**
 * Prune managed run directories for one plan.
 *
 * Normal rule (union — keeps MORE): a finished run directory is pruned only when
 * BOTH its rank >= retentionCount AND its age > retentionDays.
 * Emergency disk-cap override: if remaining finished directories still exceed
 * retentionMaxMb, oldest finished directories (excluding active runs and the single
 * newest finished run) are evicted even if they do not satisfy the normal union rule.
 * When triggered, the override reason (`disk_cap_override`) is persisted into the
 * target/newest kept run's `meta.json` and returned so the caller notifies the user.
 */
function prunePlanRunDirectories({
  planId,
  runs = [],
  retentionCount = DEFAULT_RETENTION_COUNT,
  retentionDays = DEFAULT_RETENTION_DAYS,
  retentionMaxMb = DEFAULT_RETENTION_MAX_MB,
  now = Date.now(),
  root = studioDataDirectory(),
  recordMetaRunDir = '',
} = {}) {
  const safePlanId = assertSafePlanEntityId(planId, ' ID');
  const rootReal = managedDataSubdirectory(root, [STUDIO_MANAGED_DATA_DIR, 'plans'], { create: false });
  if (!rootReal) {
    return { prunedRunIds: [], countAgePrunedIds: [], diskCapPrunedIds: [], diskCapOverride: null, remainingBytes: 0 };
  }
  const runsBase = path.join(rootReal, safePlanId, 'runs');
  const runsBaseStat = fs.lstatSync(runsBase, { throwIfNoEntry: false });
  if (!runsBaseStat?.isDirectory() || runsBaseStat.isSymbolicLink()) {
    return { prunedRunIds: [], countAgePrunedIds: [], diskCapPrunedIds: [], diskCapOverride: null, remainingBytes: 0 };
  }
  const realRunsBase = fs.realpathSync(runsBase);
  if (!realRunsBase.startsWith(`${rootReal}${path.sep}`)) {
    throw new Error('计划运行根目录越界，已中止清理');
  }

  const maxCount = Math.max(1, Number(retentionCount) || DEFAULT_RETENTION_COUNT);
  const maxAgeMs = Math.max(1, Number(retentionDays) || DEFAULT_RETENTION_DAYS) * 86_400_000;
  const maxBytes = Math.max(1, Number(retentionMaxMb) || DEFAULT_RETENTION_MAX_MB) * 1024 * 1024;

  const activeIds = new Set(
    runs
      .filter((r) => r && (r.status === 'queued' || r.status === 'running'))
      .map((r) => String(r.id)),
  );
  const runTimestamp = new Map(
    runs.map((r) => [String(r.id), Number(r.finishedAt ?? r.queuedAt ?? 0)]),
  );

  let entries;
  try { entries = fs.readdirSync(realRunsBase, { withFileTypes: true }); }
  catch {
    return { prunedRunIds: [], countAgePrunedIds: [], diskCapPrunedIds: [], diskCapOverride: null, remainingBytes: 0 };
  }

  const finished = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (!SAFE_ENTITY_ID.test(entry.name)) continue;
    if (activeIds.has(entry.name)) continue;
    const candidate = path.join(realRunsBase, entry.name);
    const realCandidate = fs.realpathSync(candidate);
    if (!realCandidate.startsWith(`${realRunsBase}${path.sep}`)) continue;
    const stat = fs.lstatSync(realCandidate);
    const at = runTimestamp.get(entry.name) || stat.mtimeMs;
    finished.push({
      id: entry.name,
      dir: realCandidate,
      at,
      bytes: directorySizeBytes(realCandidate),
    });
  }

  // Sort newest -> oldest so rank 0 is the newest finished run.
  finished.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));

  const countAgePrunedIds = [];
  const diskCapPrunedIds = [];
  const kept = [];

  const removeDirSafely = (item, bucket) => {
    const resolved = fs.realpathSync(item.dir);
    if (!resolved.startsWith(`${realRunsBase}${path.sep}`)) {
      throw new Error('清理目标超出计划托管目录，已拒绝删除');
    }
    fs.rmSync(resolved, { recursive: true, force: true });
    bucket.push(item.id);
  };

  for (let index = 0; index < finished.length; index += 1) {
    const item = finished[index];
    const overCount = index >= maxCount;
    const overAge = (now - item.at) > maxAgeMs;
    if (overCount && overAge) {
      removeDirSafely(item, countAgePrunedIds);
    } else {
      kept.push(item);
    }
  }

  // Emergency disk-cap override: evict oldest kept finished runs (never the newest single finished run).
  let totalBytes = kept.reduce((sum, item) => sum + item.bytes, 0);
  while (totalBytes > maxBytes && kept.length > 1) {
    const oldest = kept.pop();
    removeDirSafely(oldest, diskCapPrunedIds);
    totalBytes -= oldest.bytes;
  }

  let diskCapOverride = null;
  if (diskCapPrunedIds.length > 0) {
    diskCapOverride = {
      triggered: true,
      reason: 'disk_cap_override',
      maxMb: Math.max(1, Number(retentionMaxMb) || DEFAULT_RETENTION_MAX_MB),
      prunedRunIds: [...diskCapPrunedIds],
      remainingBytes: totalBytes,
      triggeredAt: now,
    };
    const metaTargetDir = recordMetaRunDir && fs.existsSync(recordMetaRunDir)
      ? recordMetaRunDir
      : kept[0]?.dir;
    if (metaTargetDir) {
      try {
        const realMetaDir = fs.realpathSync(metaTargetDir);
        if (realMetaDir.startsWith(`${realRunsBase}${path.sep}`)) {
          const metaPath = path.join(realMetaDir, 'meta.json');
          let existingMeta = {};
          if (fs.existsSync(metaPath)) {
            try { existingMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); }
            catch { existingMeta = {}; }
          }
          atomicWriteText(metaPath, JSON.stringify({
            ...existingMeta,
            retentionOverride: diskCapOverride,
          }, null, 2));
        }
      } catch { /* best effort meta annotation */ }
    }
  }

  return {
    prunedRunIds: [...countAgePrunedIds, ...diskCapPrunedIds],
    countAgePrunedIds,
    diskCapPrunedIds,
    diskCapOverride,
    remainingBytes: totalBytes,
  };
}

module.exports = {
  DEFAULT_RETENTION_COUNT,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_RETENTION_MAX_MB,
  SAFE_ENTITY_ID,
  assertSafePlanEntityId,
  collectRunArtifacts,
  directorySizeBytes,
  ensurePlanDirectory,
  ensurePlanRunDirectories,
  ensurePlanWorkdir,
  isManagedPlanPath,
  managedPlanWorkdirPath,
  plansRoot,
  prunePlanRunDirectories,
  readRunMeta,
  readRunReport,
  resolveManagedRunDir,
  summarizeReport,
  writeRunDeliverables,
};
