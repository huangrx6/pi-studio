'use strict';

const { distributionError } = require('./distribution-validation.cjs');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function pathExists(value) {
  try {
    return fs.existsSync(value);
  } catch {
    return false;
  }
}

function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(directory, 0o700); } catch { /* best effort on non-POSIX filesystems */ }
}

function isPathInside(base, target) {
  const relative = path.relative(base, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function ensureContainedDirectory(directory, boundary) {
  const resolvedBoundary = path.resolve(boundary);
  ensurePrivateDirectory(resolvedBoundary);
  const realBoundary = fs.realpathSync(resolvedBoundary);
  const resolvedTarget = path.resolve(directory);
  const relative = path.relative(resolvedBoundary, resolvedTarget);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw distributionError('UNSAFE_MANAGED_PATH', '受管扩展目录越过了应用或工作区边界');
  }
  let cursor = resolvedBoundary;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    if (fs.existsSync(cursor)) {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        throw distributionError('UNSAFE_MANAGED_PATH', `受管扩展目录不能包含符号链接：${cursor}`);
      }
      if (!stat.isDirectory()) {
        throw distributionError('UNSAFE_MANAGED_PATH', `受管扩展路径不是目录：${cursor}`);
      }
    } else {
      fs.mkdirSync(cursor, { mode: 0o700 });
    }
  }
  const realTarget = fs.realpathSync(resolvedTarget);
  if (!isPathInside(realBoundary, realTarget)) {
    throw distributionError('UNSAFE_MANAGED_PATH', '受管扩展目录通过符号链接越界');
  }
  return realTarget;
}

function assertManagedPathInside(base, target, label) {
  const resolvedBase = path.resolve(base);
  const resolvedTarget = path.resolve(target);
  if (!isPathInside(resolvedBase, resolvedTarget)) {
    throw distributionError('UNSAFE_MANAGED_PATH', `${label}越过了受管目录`);
  }
  if (!fs.existsSync(resolvedBase)) return;
  const realBase = fs.realpathSync(resolvedBase);
  let cursor = resolvedBase;
  const relative = path.relative(resolvedBase, resolvedTarget);
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    if (!fs.existsSync(cursor)) break;
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      throw distributionError('UNSAFE_MANAGED_PATH', `${label}不能通过符号链接越界`);
    }
  }
  if (fs.existsSync(resolvedTarget)) {
    const realTarget = fs.realpathSync(resolvedTarget);
    if (!isPathInside(realBase, realTarget)) {
      throw distributionError('UNSAFE_MANAGED_PATH', `${label}通过符号链接越过了受管目录`);
    }
  }
}

function pathIdentity(stat) {
  if (!stat) return undefined;
  return {
    dev: stat.dev,
    ino: stat.ino,
    kind: stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'special',
  };
}

function samePathIdentity(left, right) {
  return Boolean(
    left
    && right
    && left.dev === right.dev
    && left.ino === right.ino
    && left.kind === right.kind,
  );
}

// Keep the original objects until the synchronous metadata commit succeeds.
// Tombstones stay beside their source so every rename is on the same volume.
// A caller may persist the plans before staging so another process can recover
// after a crash; this helper itself remains usable without a journal.
function removeManagedExtensionPaths(entries, commit = () => {}, options = {}) {
  const stat = (target) => {
    try { return fs.lstatSync(target); } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const same = (left, right) => left && right && left.dev === right.dev && left.ino === right.ino;
  const inspect = (entry) => {
    const boundary = path.resolve(entry.boundary);
    const target = path.resolve(entry.target);
    const relative = path.relative(boundary, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw distributionError('UNSAFE_MANAGED_PATH', '卸载路径必须位于受管目录内');
    }
    let cursor = boundary;
    const boundaryStat = stat(boundary);
    if (!boundaryStat?.isDirectory() || boundaryStat.isSymbolicLink()) {
      throw distributionError('UNSAFE_MANAGED_PATH', '卸载边界不是安全目录');
    }
    const parts = relative.split(path.sep);
    for (const segment of parts.slice(0, -1)) {
      cursor = path.join(cursor, segment);
      const current = stat(cursor);
      if (!current?.isDirectory() || current.isSymbolicLink()) {
        throw distributionError('UNSAFE_MANAGED_PATH', '卸载路径不能包含符号链接或缺失的父目录');
      }
    }
    const targetStat = stat(target);
    if (targetStat?.isSymbolicLink() || (targetStat && !targetStat.isDirectory() && !targetStat.isFile())) {
      throw distributionError('UNSAFE_MANAGED_PATH', '卸载目标不能是符号链接或特殊文件');
    }
    return { boundary, target, boundaryStat, parentStat: stat(path.dirname(target)), targetStat };
  };
  const plans = entries.map(inspect);
  for (const plan of plans) {
    if (!plan.targetStat) continue;
    plan.tombstone = path.join(path.dirname(plan.target), `.uninstall-${crypto.randomUUID()}`);
    if (stat(plan.tombstone)) throw distributionError('UNSAFE_MANAGED_PATH', '卸载暂存路径已存在');
  }
  if (plans.some((plan) => plan.targetStat)) {
    options.beforeStage?.(plans.filter((plan) => plan.targetStat).map((plan) => ({
      boundary: plan.boundary,
      target: plan.target,
      tombstone: plan.tombstone,
      identity: pathIdentity(plan.targetStat),
    })));
  }
  const staged = [];
  const assertParent = (plan) => {
    const current = inspect({ boundary: plan.boundary, target: plan.tombstone || plan.target });
    if (!same(current.boundaryStat, plan.boundaryStat) || !same(current.parentStat, plan.parentStat)) {
      throw distributionError('UNSAFE_MANAGED_PATH', '卸载期间受管目录已被替换');
    }
  };
  try {
    for (const plan of plans) {
      assertParent(plan);
      const current = stat(plan.target);
      if (!plan.targetStat && !current) continue;
      if (!same(current, plan.targetStat)) {
        throw distributionError('UNSAFE_MANAGED_PATH', '卸载期间目标已被替换');
      }
      fs.renameSync(plan.target, plan.tombstone);
      staged.push(plan);
      if (!same(stat(plan.tombstone), plan.targetStat)) {
        throw distributionError('UNSAFE_MANAGED_PATH', '卸载暂存目标已被替换');
      }
    }
    // Only internal synchronous DB transactions may be supplied here. No IPC,
    // runtime refresh or other postcommit operation belongs in this callback.
    commit();
  } catch (error) {
    const recoveryErrors = [];
    for (const plan of staged.reverse()) {
      try {
        assertParent(plan);
        if (!same(stat(plan.tombstone), plan.targetStat) || stat(plan.target)) {
          throw distributionError('UNSAFE_MANAGED_PATH', '原路径或卸载暂存已被替换，未覆盖用户文件');
        }
        fs.renameSync(plan.tombstone, plan.target);
      } catch (recoveryError) {
        recoveryErrors.push(recoveryError instanceof Error ? recoveryError.message : String(recoveryError));
      }
    }
    if (recoveryErrors.length) {
      throw distributionError('TRANSACTION_RECOVERY_FAILED', '扩展卸载未完成，部分原始文件保留在隐藏暂存目录；请检查受管目录', {
        operation: error instanceof Error ? error.message : String(error), recoveryErrors,
      });
    }
    options.afterRollback?.();
    throw error;
  }
  const cleanupErrors = [];
  for (const plan of staged) {
    try {
      assertParent(plan);
      if (same(stat(plan.tombstone), plan.targetStat)) fs.rmSync(plan.tombstone, { recursive: true, force: true });
    } catch (error) {
      // The metadata commit has completed. Leave this owned tombstone for
      // explicit maintenance; never retry deletion against the original path.
      cleanupErrors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { cleanupErrors };
}

/**
 * Resume a persisted uninstall after the previous process exited.
 *
 * `rollback` restores every owned tombstone before metadata was committed;
 * `cleanup` only removes exact identities recorded by the interrupted process.
 * A replacement at either the original or hidden path is preserved and
 * reported, so restart recovery never converts user files into deletion.
 */
function recoverManagedExtensionPaths(entries, mode) {
  if (mode !== 'rollback' && mode !== 'cleanup') {
    throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载恢复模式无效');
  }
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 8) {
    throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载恢复记录条目数量无效');
  }
  const stat = (target) => {
    try { return fs.lstatSync(target); } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const inspect = (entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载恢复记录条目无效');
    }
    if (!path.isAbsolute(entry.boundary) || !path.isAbsolute(entry.target) || !path.isAbsolute(entry.tombstone)) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载恢复路径必须是绝对路径');
    }
    const boundary = path.resolve(entry.boundary);
    const target = path.resolve(entry.target);
    const tombstone = path.resolve(entry.tombstone);
    if (path.dirname(target) !== path.dirname(tombstone)) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载暂存必须与原路径位于同一目录');
    }
    if (!/^\.uninstall-[0-9a-f-]{36}$/.test(path.basename(tombstone))) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载暂存路径名称无效');
    }
    const relative = path.relative(boundary, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw distributionError('UNSAFE_MANAGED_PATH', '恢复路径越过了受管目录');
    }
    const boundaryStat = stat(boundary);
    if (!boundaryStat?.isDirectory() || boundaryStat.isSymbolicLink()) {
      throw distributionError('UNSAFE_MANAGED_PATH', '恢复边界不是安全目录');
    }
    let cursor = boundary;
    for (const segment of relative.split(path.sep).slice(0, -1)) {
      cursor = path.join(cursor, segment);
      const current = stat(cursor);
      if (!current?.isDirectory() || current.isSymbolicLink()) {
        throw distributionError('UNSAFE_MANAGED_PATH', '恢复路径不能包含符号链接或缺失的父目录');
      }
    }
    if (
      !entry.identity
      || !Number.isFinite(entry.identity.dev)
      || !Number.isFinite(entry.identity.ino)
      || !['file', 'directory'].includes(entry.identity.kind)
    ) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '卸载恢复目标身份无效');
    }
    return { boundary, target, tombstone, identity: entry.identity };
  };
  const plans = entries.map(inspect);
  const errors = [];
  for (const plan of plans) {
    try {
      const target = stat(plan.target);
      const tombstone = stat(plan.tombstone);
      if (target?.isSymbolicLink() || tombstone?.isSymbolicLink()) {
        throw distributionError('UNSAFE_MANAGED_PATH', '恢复路径不能是符号链接');
      }
      if (mode === 'cleanup') {
        if (!tombstone) continue;
        if (!samePathIdentity(pathIdentity(tombstone), plan.identity)) {
          throw distributionError('UNSAFE_MANAGED_PATH', '卸载暂存已被替换，保留用户文件');
        }
        fs.rmSync(plan.tombstone, { recursive: true, force: true });
        continue;
      }
      if (tombstone) {
        if (!samePathIdentity(pathIdentity(tombstone), plan.identity)) {
          throw distributionError('UNSAFE_MANAGED_PATH', '卸载暂存已被替换，保留用户文件');
        }
        if (target) {
          throw distributionError('UNSAFE_MANAGED_PATH', '原路径已有文件，未覆盖用户文件');
        }
        fs.renameSync(plan.tombstone, plan.target);
      } else if (!target || !samePathIdentity(pathIdentity(target), plan.identity)) {
        throw distributionError('UNSAFE_MANAGED_PATH', '原始文件与卸载暂存均不存在或已被替换');
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (errors.length > 0) {
    throw distributionError(
      'UNINSTALL_RECOVERY_FAILED',
      '扩展卸载恢复未完成；已保留可用文件和隐藏暂存，请检查受管目录',
      { recoveryErrors: errors },
    );
  }
}

/**
 * 路径是否以给定的相对片段结尾。
 *
 * 数据目录迁移后，状态里的旧路径与当前受管路径只差前缀；而被篡改的状态会指向
 * 完全不相干的位置。只接受"相对受管目录的那几段完全一致"的差异，才不会把
 * `.../outside` 之类当成旧根重新拼到受管目录下。
 */
function pathEndsWithSegments(target, segments) {
  if (typeof target !== 'string' || !target || segments.length === 0) return false;
  const parts = path.resolve(target).split(path.sep).filter(Boolean);
  if (segments.length > parts.length) return false;
  const tail = parts.slice(parts.length - segments.length);
  return tail.every((part, index) => part === segments[index]);
}

function atomicWriteFile(file, content, mode = 0o600) {
  ensurePrivateDirectory(path.dirname(file));
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temporary, content, { flag: 'wx', mode });
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function atomicWriteJson(file, value) {
  atomicWriteFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readJsonFile(file, label) {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw distributionError('INVALID_JSON', `无法读取 ${label}：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw distributionError('INVALID_JSON', `${label} 必须是对象`);
  }
  return value;
}

function fileSizeWithin(file, maximum) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw distributionError('INVALID_SOURCE', '扩展包必须是普通文件');
  if (stat.size > maximum) throw distributionError('PACKAGE_TOO_LARGE', `扩展包超过 ${maximum} 字节上限`);
  return stat.size;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function removeDirectoryIfEmpty(directory) {
  if (!directory) return;
  try {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return;
    if (fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  } catch {
    // Concurrent writer or non-empty directory; leave untouched.
  }
}

async function withInstallLock(lockPath, callback) {
  ensurePrivateDirectory(path.dirname(lockPath));
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      fs.mkdirSync(lockPath, { mode: 0o700 });
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs > 30_000) fs.rmSync(lockPath, { recursive: true, force: true });
      } catch {
        // Another process may have released it between stat and read.
      }
      if (Date.now() >= deadline) {
        throw distributionError('INSTALL_BUSY', '另一个扩展安装操作仍在进行，请稍后重试');
      }
      await sleep(25);
    }
  }
  try {
    return await callback();
  } finally {
    try {
      fs.rmSync(lockPath, { recursive: true, force: true });
      removeDirectoryIfEmpty(path.dirname(lockPath));
    } catch {
      // Lock cleanup must not disguise a committed operation as a failed write,
      // or replace the original failure. A leftover lock follows the existing
      // stale-lock timeout above; do not repeat the mutation to clean it up.
    }
  }
}

module.exports = {
  assertManagedPathInside,
  atomicWriteFile,
  atomicWriteJson,
  ensureContainedDirectory,
  ensurePrivateDirectory,
  fileSizeWithin,
  isPathInside,
  pathEndsWithSegments,
  pathExists,
  readJsonFile,
  recoverManagedExtensionPaths,
  removeDirectoryIfEmpty,
  removeManagedExtensionPaths,
  withInstallLock,
};
