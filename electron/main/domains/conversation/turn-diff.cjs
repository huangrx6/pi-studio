/**
 * 每轮对话的 Git 变更快照。
 *
 * 只靠 write/edit 工具参数会漏掉 bash 生成的文件，所以这里在回合开始/结束时
 * 用临时 index 各拍一张工作树快照（`git add -A` 到临时 index + `write-tree`），
 * 再对比两棵树，得到本轮真实变更：
 *   - 包含 bash、脚本、cp、git 操作等任何方式改动的文件；
 *   - 包含新增与删除文件；
 *   - 不触碰用户真实的 index / HEAD。
 *
 * 非 Git 仓库直接返回 null，渲染层回退到工具参数统计。
 * 快照生成在回合开始前同步完成；结束统计异步执行，不阻塞流式输出。
 */

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { readAbsoluteFile } = require('../workspace/workspace.cjs');
const { publishFileChanges } = require('../workspace/file-change-events.cjs');

const execFileAsync = promisify(execFile);
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_FILES = 100;
const MAX_PATCH_CHARS = 80_000;
const GIT_TIMEOUT = 20_000;
/** 开始快照会阻塞发送，限制得更短；超时就放弃本轮 Git 统计。 */
const SNAPSHOT_TIMEOUT = 5_000;

/** requestId → 回合开始时的快照。 */
const snapshots = new Map();

/** A turn cannot stay open longer than a scheduled plan run; older snapshots are abandoned. */
const SNAPSHOT_TTL_MS = 60 * 60 * 1000;

/**
 * Drop snapshots whose turn never reached `endTurn` (deleted conversation,
 * crash, cancelled send), so their temporary Git index does not accumulate in
 * the OS temp directory for the rest of the session.
 */
function discardStaleSnapshots(now = Date.now()) {
  for (const [requestId, snapshot] of snapshots) {
    if (now - snapshot.createdAt <= SNAPSHOT_TTL_MS) break;
    snapshots.delete(requestId);
    try { fs.rmSync(snapshot.dir, { recursive: true, force: true }); }
    catch (error) { console.warn('[pi-studio] 无法清理过期回合快照', error.code || error.name); }
  }
}

async function git(cwd, args, env, timeout = GIT_TIMEOUT) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
      env: { ...process.env, ...env },
      timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    // git diff --no-index exits 1 on changes; treat stdout as success when present.
    if (error && error.stdout != null && String(error.stdout).length) return String(error.stdout);
    throw error;
  }
}

/** 读取某会话已持久化的回合 diff，供打开历史会话时展示。 */
function readTurnDiffs(sessionId) {
  return getStudioDatabase().readTurnDiffs(String(sessionId));
}

/** 保存一轮 diff；同一时间戳重复保存时覆盖，避免重试产生重复项。 */
function saveTurnDiff(sessionId, diff) {
  return getStudioDatabase().saveTurnDiff(String(sessionId), diff);
}

/**
 * 开始一轮：记录工作树快照。
 * @returns 快照令牌；非 Git 仓库或失败时返回 null
 */
async function beginTurn(cwd, key = randomUUID()) {
  if (!cwd) return null;
  const requestId = key;
  let dir;
  try {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'], undefined, SNAPSHOT_TIMEOUT)).trim();
    if (!root) return null;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-diff-'));
    const index = path.join(dir, 'index');
    const env = { GIT_INDEX_FILE: index };
    // 没有提交的仓库用空树作为基线。
    try {
      const head = (await git(cwd, ['rev-parse', 'HEAD'], undefined, SNAPSHOT_TIMEOUT)).trim();
      await git(cwd, ['read-tree', head || EMPTY_TREE], env, SNAPSHOT_TIMEOUT);
    } catch {
      await git(cwd, ['read-tree', EMPTY_TREE], env, SNAPSHOT_TIMEOUT);
    }
    await git(cwd, ['add', '-A', '--', '.'], env, SNAPSHOT_TIMEOUT);
    const tree = (await git(cwd, ['write-tree'], env, SNAPSHOT_TIMEOUT)).trim();
    snapshots.set(requestId, { cwd, root, dir, index, env, startTree: tree, createdAt: Date.now() });
    discardStaleSnapshots();
    return requestId;
  } catch {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
}

/** 解析 `git diff --name-status` 输出为 path → 状态。 */
function parseStatus(text) {
  const map = new Map();
  const fields = text.split('\0');
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const code = fields[index];
    const file = fields[index + 1];
    if (!file) continue;
    map.set(file, code.startsWith('A') ? 'added' : code.startsWith('D') ? 'deleted' : 'modified');
  }
  return map;
}

function discardTurn(requestId) {
  const snap = snapshots.get(requestId);
  if (!snap) return;
  snapshots.delete(requestId);
  try { fs.rmSync(snap.dir, { recursive: true, force: true }); }
  catch (error) { console.warn('[pi-studio] 无法清理回合临时快照', error.code || error.name); }
}

/**
 * 结束一轮：生成快照并计算差异。
 * @returns { files, totalAdded, totalRemoved } 或 null
 */
async function endTurn(requestId) {
  const snap = snapshots.get(requestId);
  if (!snap) return null;
  snapshots.delete(requestId);
  try {
    await git(snap.cwd, ['add', '-A', '--', '.'], snap.env);
    const endTree = (await git(snap.cwd, ['write-tree'], snap.env)).trim();
    if (endTree === snap.startTree) return { files: [], totalAdded: 0, totalRemoved: 0 };

    const numstat = await git(snap.cwd, ['diff', '--numstat', '-z', '--no-renames', snap.startTree, endTree]);
    const status = parseStatus(await git(snap.cwd, ['diff', '--name-status', '-z', '--no-renames', snap.startTree, endTree]));
    const files = [];
    let totalAdded = 0;
    let totalRemoved = 0;
    for (const line of numstat.split('\0')) {
      if (!line.trim()) continue;
      const [addedRaw, removedRaw, ...rest] = line.split('\t');
      const file = rest.join('\t');
      if (!file) continue;
      const binary = addedRaw === '-';
      let added = binary ? 0 : Number(addedRaw) || 0;
      let removed = binary ? 0 : Number(removedRaw) || 0;
      totalAdded += added;
      totalRemoved += removed;
      // 用 realpath 对齐 /var → /private/var 这类符号链接，避免展示路径变成 ../..。
      let absolute = path.resolve(snap.root, file);
      let label = path.relative(snap.cwd, absolute) || file;
      try {
        absolute = path.join(fs.realpathSync(snap.root), file);
        label = path.relative(fs.realpathSync(snap.cwd), absolute) || file;
      } catch { /* 路径不存在时保留原始值 */ }
      if (!label || label.startsWith('..') || path.isAbsolute(label)) label = file;
      let patch = '';
      if (!binary) {
        try {
          patch = await git(snap.root, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', snap.startTree, endTree, '--', file]);
        } catch { /* 单个文件 diff 失败不影响汇总 */ }
        // 个别环境下 tree diff 会给出 numstat 却吐出空补丁；用 blob 内容再生成一次。
        if (!patch) {
          try {
            patch = await rebuildPatchFromTrees(snap.root, snap.startTree, endTree, file, status.get(file) || 'modified');
          } catch { /* 保持空补丁，渲染层可回退到快照预览 */ }
        }
        if (patch && added === 0 && removed === 0) {
          const counted = countUnifiedPatch(patch);
          added = counted.added;
          removed = counted.removed;
          totalAdded += added;
          totalRemoved += removed;
        }
      }
      files.push({
        path: absolute,
        label,
        status: status.get(file) || 'modified',
        added,
        removed,
        binary,
        truncated: patch.length > MAX_PATCH_CHARS,
        patch: patch.slice(0, MAX_PATCH_CHARS),
        completeCounts: !binary,
      });
      if (files.length >= MAX_FILES) break;
    }
    return { files, totalAdded, totalRemoved, truncated: files.length >= MAX_FILES, snapshot: { root: fs.realpathSync(snap.root), before: snap.startTree, after: endTree } };
  } finally {
    fs.rmSync(snap.dir, { recursive: true, force: true });
  }
}

function recordedFile({ sessionId, at, path: requested }) {
  const turn = readTurnDiffs(sessionId).find(item => item.at === at);
  const file = turn?.files.find(item => item.path === requested);
  if (!file) throw new Error('找不到该轮文件变更');
  if (!turn.snapshot) throw new Error('这条历史记录没有保存完整快照，只能查看已保存的差异');
  const { root, before, after } = turn.snapshot;
  if (![before, after].every(value => /^[a-f0-9]{40,64}$/.test(value))) throw new Error('快照标识无效');
  const relative = path.relative(root, requested);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('文件不在快照中');
  return { file, root, before, after, relative: relative.split(path.sep).join('/') };
}

/** Re-read immutable trees, never compare historical patches against today's working tree. */
async function readTurnDiffFile({ sessionId, at, path, full = false, ignoreWhitespace = false }) {
  const { file, root, before, after, relative } = recordedFile({ sessionId, at, path });
  const patch = file.binary ? '' : await git(root, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', full ? '--unified=100000' : '--unified=3', ...(ignoreWhitespace ? ['--ignore-all-space'] : []), before, after, '--', relative]);
  const limit = full ? 2_000_000 : MAX_PATCH_CHARS;
  return { ...file, patch: patch.slice(0, limit), truncated: patch.length > limit };
}

async function readTurnFilePreview(input) {
  const { root, before, after, relative, file } = recordedFile(input);
  const side = input.side ?? (file.status === 'deleted' ? 'before' : 'after');
  if (!['before', 'after'].includes(side) || (side === 'before' && file.status === 'added') || (side === 'after' && file.status === 'deleted')) {
    throw new Error('该文件在所选版本中不存在。');
  }
  const { previewGitVersion } = require('../git/git-file-preview.cjs');
  const { runGitCommand } = require('../git/git-tools.cjs');
  return previewGitVersion(runGitCommand, root, { tree: side === 'before' ? before : after, path: relative });
}

const undoingRoots = new Set();

/** Reverse only the stored tree delta, using a private index so staged changes survive. */
async function undoTurnDiff({ sessionId, at }) {
  const turn = readTurnDiffs(sessionId).find(item => item.at === at);
  if (!turn?.snapshot || turn.truncated || !turn.files.length) throw new Error('本轮没有可撤销的完整快照。');
  if (turn.undone) return;
  const { root, before, after } = turn.snapshot;
  if (![before, after].every(hash => /^[a-f0-9]{40,64}$/.test(hash))) throw new Error('本轮快照无效。');
  if (undoingRoots.has(root)) throw new Error('正在撤销此工作区的变更。');
  undoingRoots.add(root);
  let directory;
  try {
    if (fs.realpathSync((await git(root, ['rev-parse', '--show-toplevel'])).trim()) !== root) throw new Error('workspace changed');
    const names = (await git(root, ['diff', '--name-only', '-z', '--no-renames', before, after])).split('\0').filter(Boolean);
    const recorded = new Set(turn.files.map(file => file.path));
    if (!names.length || names.length !== recorded.size || names.some(name => !recorded.has(path.join(root, name)))) throw new Error('incomplete file list');
    directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'pi-studio-undo-'));
    const env = { GIT_INDEX_FILE: path.join(directory, 'index') };
    await git(root, ['read-tree', after], env);
    // Refresh stat information only. Compare every touched path including edits outside patch hunks.
    await git(root, ['update-index', '-q', '--refresh'], env);
    await git(root, ['--literal-pathspecs', 'diff-files', '--quiet', '--', ...names], env);
    for (const file of turn.files) {
      if (file.status !== 'deleted') continue;
      // A deleted path is untracked in the private index, so diff-files alone cannot detect its recreation.
      const exists = await fs.promises.lstat(file.path).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
      if (exists) throw new Error('deleted path was recreated');
    }
    const { stdout: patch } = await execFileAsync('git', ['-C', root, 'diff', '--binary', '--full-index',
      '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', before, after], {
      encoding: 'buffer', timeout: GIT_TIMEOUT, maxBuffer: 16 * 1024 * 1024,
    });
    if (/^(?:(?:old|new|deleted file|new file) mode 160000|index [a-f0-9.]+ 160000)$/m.test(patch.toString('latin1'))) throw new Error('submodule');
    const patchPath = path.join(directory, 'turn.patch');
    await fs.promises.writeFile(patchPath, patch);
    // --index rechecks the worktree before writing. git apply checks the whole patch by default.
    await git(root, ['apply', '--reverse', '--index', '--whitespace=nowarn', patchPath], env);
  } catch {
    throw new Error('无法撤销本轮变更。请查看差异，确认文件仍与回合结束时一致且 Git 快照可用。');
  } finally {
    undoingRoots.delete(root);
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
  if (readTurnDiffs(sessionId).some(item => item.at === at && item.snapshot?.after === after)) {
    saveTurnDiff(sessionId, { ...turn, undone: true });
  }
  publishFileChanges(turn.files.map(file => file.path));
}

/**
 * Open a changed file referenced by one of this session's persisted turn diffs.
 * Canonicalizing before the membership check prevents a later symlink swap from
 * turning a previously approved path into an arbitrary-file read.
 */
function resolveTurnDiffAbsoluteFile({ sessionId, path: requested } = {}) {
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('缺少会话标识');
  if (typeof requested !== 'string' || !path.isAbsolute(requested)) throw new Error('需要绝对路径');
  let target;
  try {
    target = fs.realpathSync(requested);
  } catch {
    throw new Error('文件不存在或无法访问');
  }
  const authorized = readTurnDiffs(sessionId).some((turn) => (
    Array.isArray(turn.files) && turn.files.some((file) => file.path === target)
  ));
  if (!authorized) throw new Error('文件不在当前会话的变更记录中');
  return target;
}

function readTurnDiffAbsoluteFile(payload = {}) {
  return readAbsoluteFile(resolveTurnDiffAbsoluteFile(payload));
}

/** Count +/- lines inside unified hunks. */
function countUnifiedPatch(patch) {
  let added = 0;
  let removed = 0;
  let inHunk = false;
  for (const line of String(patch || '').split('\n')) {
    if (line.startsWith('@@ ')) { inHunk = true; continue; }
    if (!inHunk) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

/**
 * When `git diff tree tree -- path` returns empty, rebuild from blob contents.
 * Uses a private no-index diff so we never touch the user index.
 */
async function rebuildPatchFromTrees(root, beforeTree, afterTree, relative, status) {
  const show = async (tree) => {
    try {
      return await git(root, ['--literal-pathspecs', 'show', `${tree}:${relative}`]);
    } catch {
      return null;
    }
  };
  const before = status === 'added' ? null : await show(beforeTree);
  const after = status === 'deleted' ? null : await show(afterTree);
  if (before === after) return '';
  if (before == null && after == null) return '';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-patch-'));
  try {
    const leftFile = path.join(dir, 'before');
    const rightFile = path.join(dir, 'after');
    fs.writeFileSync(leftFile, before == null ? '' : before);
    fs.writeFileSync(rightFile, after == null ? '' : after);
    let patch = await git(dir, [
      '--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
      '--no-index', '--unified=3', leftFile, rightFile,
    ]);
    const safe = String(relative).replace(/\\/g, '/');
    patch = patch
      .replace(/^diff --git .*$/m, `diff --git a/${safe} b/${safe}`)
      .replace(/^--- .*$/m, before == null ? '--- /dev/null' : `--- a/${safe}`)
      .replace(/^\+\+\+ .*$/m, after == null ? '+++ /dev/null' : `+++ b/${safe}`);
    if (before == null && !/new file mode/.test(patch)) {
      patch = patch.replace(/^diff --git .*\n/, (line) => `${line}new file mode 100644\n`);
    }
    if (after == null && !/deleted file mode/.test(patch)) {
      patch = patch.replace(/^diff --git .*\n/, (line) => `${line}deleted file mode 100644\n`);
    }
    return patch;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  beginTurn,
  discardStaleSnapshots,
  discardTurn,
  endTurn,
  readTurnDiffs,
  saveTurnDiff,
  readTurnDiffFile,
  readTurnFilePreview,
  undoTurnDiff,
  resolveTurnDiffAbsoluteFile,
  readTurnDiffAbsoluteFile,
};
