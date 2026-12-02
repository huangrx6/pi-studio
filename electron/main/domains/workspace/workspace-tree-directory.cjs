const path = require('node:path');
const fs = require('node:fs/promises');
const { parseWorktrees, runGit } = require('../git/git-workspace.cjs');

const CACHE_TTL_MS = 15_000;
const WORKTREE_LIST_TIMEOUT_MS = 3_000;
const treeCache = new Map();

async function readGitHeadSignature(canonical, gitStat) {
  const dotGit = path.join(canonical, '.git');
  try {
    if (gitStat.isDirectory()) {
      return (await fs.readFile(path.join(dotGit, 'HEAD'), 'utf8')).trim();
    }
    if (gitStat.isFile()) {
      const pointer = (await fs.readFile(dotGit, 'utf8')).trim();
      const match = /^gitdir:\s*(.+)$/i.exec(pointer);
      if (!match) return null;
      const gitDir = path.resolve(canonical, match[1].trim());
      const head = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
      return `${pointer}\0${head}`;
    }
  } catch {
    return null;
  }
  return null;
}

async function sameCanonicalPath(entryPath, canonical) {
  if (path.relative(entryPath, canonical) === '') return true;
  try {
    const resolved = await fs.realpath(entryPath);
    if (path.relative(resolved, canonical) === '') return true;
    if (process.platform === 'darwin' || process.platform === 'win32') {
      return resolved.toLowerCase() === canonical.toLowerCase();
    }
  } catch {
    // Ignore unreachable worktree entries while matching the current checkout.
  }
  return false;
}

// Directory identity belongs to Studio. Only complete, explicitly opened checkout
// roots can share a project heading. Opening a subfolder never authorizes its parent.
async function readTree(cwd, options = {}) {
  const executeGit = options.runGit || runGit;
  const ttlMs = options.cacheTtlMs ?? CACHE_TTL_MS;
  let canonical;
  try { canonical = await fs.realpath(cwd); }
  catch (error) {
    treeCache.delete(cwd);
    return { missing: ['ENOENT', 'ENOTDIR'].includes(error.code) };
  }
  let gitStat;
  try { gitStat = await fs.stat(path.join(canonical, '.git')); }
  catch (error) {
    treeCache.delete(cwd);
    if (error.code === 'ENOTDIR') return { missing: true };
    return error.code === 'ENOENT' ? { tree: null } : {};
  }
  const headSignature = await readGitHeadSignature(canonical, gitStat);
  const cached = treeCache.get(cwd);
  if (
    ttlMs > 0
    && !options.runGit
    && cached
    && cached.canonical === canonical
    && headSignature !== null
    && cached.headSignature === headSignature
    && Date.now() - cached.at < ttlMs
  ) {
    return { tree: cached.tree };
  }
  const { stdout, error } = await executeGit(
    canonical,
    ['worktree', 'list', '--porcelain', '-z'],
    { timeout: WORKTREE_LIST_TIMEOUT_MS },
  );
  if (error || !stdout || !stdout.trim()) return {};
  const list = parseWorktrees(stdout, canonical);
  if (list.length === 0) return {};
  let current = null;
  for (const entry of list) {
    if (await sameCanonicalPath(entry.path, canonical)) {
      current = entry;
      break;
    }
  }
  // `.git` exists at this directory root; a mismatching/partial git output must
  // not wipe the last known worktree record.
  if (!current) return {};
  const tree = {
    projectRoot: list[0].path,
    main: current === list[0],
    branch: current.branch || current.head.slice(0, 8),
    detached: current.detached,
  };
  if (!options.runGit) {
    treeCache.set(cwd, { canonical, headSignature, tree, at: Date.now() });
  }
  return { tree };
}

const inflight = new Map();
function inspect(cwd, options) {
  if (options?.runGit || options?.cacheTtlMs !== undefined) return readTree(cwd, options);
  if (!inflight.has(cwd)) inflight.set(cwd, readTree(cwd).finally(() => inflight.delete(cwd)));
  return inflight.get(cwd);
}

async function describeWorkspaceTrees(workspaces, db, options) {
  const stored = db.workspaceTreeRecords();
  const described = [...workspaces];
  let next = 0;
  async function readNext() {
    while (next < workspaces.length) {
      const index = next++;
      const item = workspaces[index];
      const storedTree = stored.get(item.cwd);
      const last = storedTree ?? treeCache.get(item.cwd)?.tree;
      const result = await inspect(item.cwd, options);
      if (result.tree !== undefined && JSON.stringify(result.tree) !== JSON.stringify(storedTree ?? null)) {
        db.setWorkspaceTreeRecord(item.cwd, result.tree);
      }
      const tree = result.tree === undefined ? last : result.tree;
      if (tree || result.missing) described[index] = { ...item, ...(tree && { worktree: tree }), ...(result.missing && { missing: true }) };
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, workspaces.length) }, readNext));
  return described;
}

function clearWorkspaceTreeCache() {
  treeCache.clear();
}

module.exports = { clearWorkspaceTreeCache, describeWorkspaceTrees };
