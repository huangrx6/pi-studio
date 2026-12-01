/**
 * Bounded SFTP file browsing & CAS write engine for Remote Workspaces (Phase 2b).
 *
 * Security & correctness invariants:
 * - Strict POSIX path containment inside workspace root, verified BOTH lexically
 *   and via SFTP `realpath` to prevent `..` traversal and symlink escapes.
 * - Reads are bounded to `MAX_SFTP_FILE_BYTES` (1 MiB) and `MAX_SFTP_DIR_ENTRIES` (500).
 * - Writes enforce SHA-256 Compare-And-Swap (`expectedSha256`) before writing a
 *   sibling temp file and renaming via OpenSSH `posix-rename@openssh.com`
 *   (`sftp.ext_openssh_rename`), falling back cleanly to standard `sftp.rename`.
 * - Residual race declaration: SFTP lacks a server-side atomic compare-and-rename
 *   primitive; a narrow TOCTOU window remains between pre-write SHA-256 verification
 *   and the final rename if an external process mutates the file concurrently.
 */

const crypto = require('node:crypto');
const path = require('node:path');

const MAX_SFTP_FILE_BYTES = 1 * 1024 * 1024;
const MAX_SFTP_DIR_ENTRIES = 500;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

function makeSftpError(code, message, extras = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extras);
  return err;
}

function normalizeRemoteRoot(rootPath) {
  const raw = typeof rootPath === 'string' ? rootPath.trim() : '';
  if (!raw || !raw.startsWith('/')) {
    throw makeSftpError('PATH_OUT_OF_BOUNDS', '远端工作区路径必须是以 / 开头的 POSIX 绝对路径');
  }
  if (/[\x00-\x1f\x7f]/u.test(raw)) {
    throw makeSftpError('PATH_OUT_OF_BOUNDS', '远端路径不能包含控制字符');
  }
  const normalized = path.posix.normalize(raw);
  return normalized.length > 1 && normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
}

function isWithinRoot(root, candidate) {
  if (root === '/') return candidate.startsWith('/');
  return candidate === root || candidate.startsWith(`${root}/`);
}

function resolveRemoteWorkspacePath(rootPath, relativePath = '') {
  const root = normalizeRemoteRoot(rootPath);
  const rawRel = typeof relativePath === 'string' ? relativePath.trim() : '';
  if (!rawRel || rawRel === '.' || rawRel === '/') {
    return { root, target: root, relative: '' };
  }
  if (/[\x00-\x1f\x7f]/u.test(rawRel)) {
    throw makeSftpError('PATH_OUT_OF_BOUNDS', '文件路径包含非法控制字符');
  }
  const cleaned = rawRel.replace(/^\/+/, '');
  const resolved = path.posix.resolve(root, cleaned);
  if (!isWithinRoot(root, resolved)) {
    throw makeSftpError('PATH_OUT_OF_BOUNDS', `路径「${rawRel}」超出远程工作区边界`);
  }
  const rel = path.posix.relative(root, resolved);
  return { root, target: resolved, relative: rel };
}

function openSftpSubsystem(client) {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) reject(makeSftpError('SFTP_ERROR', `无法打开远端 SFTP 子系统：${err.message}`));
      else resolve(sftp);
    });
  });
}

function sftpCall(sftp, method, ...args) {
  return new Promise((resolve, reject) => {
    sftp[method](...args, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function resolveCanonicalRoot(sftp, rootPath) {
  try {
    return await sftpCall(sftp, 'realpath', rootPath);
  } catch {
    return rootPath;
  }
}

async function assertRealpathContained(sftp, canonicalRoot, targetPath, { allowMissingLeaf = false } = {}) {
  try {
    const resolvedReal = await sftpCall(sftp, 'realpath', targetPath);
    if (!isWithinRoot(canonicalRoot, resolvedReal)) {
      throw makeSftpError('PATH_OUT_OF_BOUNDS', '目标路径（或符号链接指向）超出工作区边界，已拒绝访问');
    }
    return resolvedReal;
  } catch (err) {
    if (err?.code === 'PATH_OUT_OF_BOUNDS') throw err;
    if (!allowMissingLeaf) throw err;
    const parent = path.posix.dirname(targetPath);
    const parentReal = await sftpCall(sftp, 'realpath', parent);
    if (!isWithinRoot(canonicalRoot, parentReal)) {
      throw makeSftpError('PATH_OUT_OF_BOUNDS', '父目录（或符号链接指向）超出工作区边界，已拒绝写入');
    }
    // Check if the leaf itself is a dangling symlink pointing outside
    try {
      const lstat = await sftpCall(sftp, 'lstat', targetPath);
      if (lstat && (lstat.mode & S_IFMT) === S_IFLNK) {
        throw makeSftpError('PATH_OUT_OF_BOUNDS', '拒绝写入指向工作区外的符号链接目标');
      }
    } catch (lstatErr) {
      if (lstatErr?.code === 'PATH_OUT_OF_BOUNDS') throw lstatErr;
      // ENOENT is expected for brand-new files.
    }
    return path.posix.join(parentReal, path.posix.basename(targetPath));
  }
}

function readSftpFileBuffer(sftp, remotePath, maxBytes = MAX_SFTP_FILE_BYTES) {
  return new Promise((resolve, reject) => {
    const stream = sftp.createReadStream(remotePath);
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { stream.destroy(); } catch { /* noop */ }
      reject(err);
    };

    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        fail(makeSftpError('FILE_TOO_LARGE', `远端文件超过 ${Math.round(maxBytes / 1024)} KB 读取上限`));
        return;
      }
      chunks.push(buf);
    });
    stream.on('error', fail);
    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
  });
}

function writeSftpFileBuffer(sftp, remotePath, buffer, mode = 0o600) {
  return new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(remotePath, { mode });
    let settled = false;
    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    stream.on('close', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    stream.end(buffer);
  });
}

function entryKindFromMode(mode) {
  const type = (Number(mode) || 0) & S_IFMT;
  if (type === S_IFDIR) return 'directory';
  if (type === S_IFLNK) return 'symlink';
  return 'file';
}

async function listRemoteDirectory(client, rootPath, relativePath = '') {
  const { root, target, relative } = resolveRemoteWorkspacePath(rootPath, relativePath);
  const sftp = await openSftpSubsystem(client);
  try {
    const canonicalRoot = await resolveCanonicalRoot(sftp, root);
    await assertRealpathContained(sftp, canonicalRoot, target);
    const rawEntries = await sftpCall(sftp, 'readdir', target);
    const mapped = (Array.isArray(rawEntries) ? rawEntries : [])
      .filter((item) => item && item.filename && item.filename !== '.' && item.filename !== '..')
      .map((item) => {
        const kind = entryKindFromMode(item.attrs?.mode);
        const relPath = relative ? `${relative}/${item.filename}` : item.filename;
        return {
          name: item.filename,
          path: relPath,
          kind,
          size: Number(item.attrs?.size) || 0,
          mtimeMs: (Number(item.attrs?.mtime) || 0) * 1000,
        };
      })
      .sort((a, b) => {
        if (a.kind === 'directory' && b.kind !== 'directory') return -1;
        if (a.kind !== 'directory' && b.kind === 'directory') return 1;
        return a.name.localeCompare(b.name);
      });

    const truncated = mapped.length > MAX_SFTP_DIR_ENTRIES;
    return {
      ok: true,
      path: relative,
      entries: truncated ? mapped.slice(0, MAX_SFTP_DIR_ENTRIES) : mapped,
      truncated,
    };
  } finally {
    try { sftp.end(); } catch { /* noop */ }
  }
}

async function readRemoteFile(client, rootPath, relativePath) {
  const { root, target, relative } = resolveRemoteWorkspacePath(rootPath, relativePath);
  if (!relative) {
    throw makeSftpError('PATH_OUT_OF_BOUNDS', '请指定要读取的文件路径');
  }
  const sftp = await openSftpSubsystem(client);
  try {
    const canonicalRoot = await resolveCanonicalRoot(sftp, root);
    await assertRealpathContained(sftp, canonicalRoot, target);
    const stats = await sftpCall(sftp, 'stat', target);
    if (stats && (stats.mode & S_IFMT) === S_IFDIR) {
      throw makeSftpError('SFTP_ERROR', '目标路径是目录，无法作为文件读取');
    }
    if (stats && Number(stats.size) > MAX_SFTP_FILE_BYTES) {
      throw makeSftpError('FILE_TOO_LARGE', `远端文件大小为 ${Math.round(stats.size / 1024)} KB，超过 1024 KB 上限`);
    }
    const buf = await readSftpFileBuffer(sftp, target, MAX_SFTP_FILE_BYTES);
    const isBinary = buf.subarray(0, Math.min(8192, buf.length)).includes(0);
    return {
      ok: true,
      path: relative,
      content: isBinary ? '' : buf.toString('utf8'),
      size: buf.length,
      sha256: sha256Hex(buf),
      mtimeMs: (Number(stats?.mtime) || 0) * 1000,
      isBinary,
    };
  } finally {
    try { sftp.end(); } catch { /* noop */ }
  }
}

async function writeRemoteFileCas(client, rootPath, relativePath, content, {
  expectedSha256,
  createIfMissing = false,
} = {}) {
  const { root, target, relative } = resolveRemoteWorkspacePath(rootPath, relativePath);
  if (!relative) {
    throw makeSftpError('PATH_OUT_OF_BOUNDS', '请指定要写入的文件路径');
  }
  const nextBuf = Buffer.from(String(content ?? ''), 'utf8');
  if (nextBuf.length > MAX_SFTP_FILE_BYTES) {
    throw makeSftpError('FILE_TOO_LARGE', `写入内容超过 ${Math.round(MAX_SFTP_FILE_BYTES / 1024)} KB 上限`);
  }

  const sftp = await openSftpSubsystem(client);
  let tmpPath = null;
  try {
    const canonicalRoot = await resolveCanonicalRoot(sftp, root);
    await assertRealpathContained(sftp, canonicalRoot, target, { allowMissingLeaf: true });

    let existingStats = null;
    try {
      existingStats = await sftpCall(sftp, 'stat', target);
    } catch {
      existingStats = null;
    }

    if (existingStats) {
      if ((existingStats.mode & S_IFMT) === S_IFDIR) {
        throw makeSftpError('SFTP_ERROR', '目标路径是目录，无法写入文件');
      }
      if (Number(existingStats.size) > MAX_SFTP_FILE_BYTES) {
        throw makeSftpError('FILE_TOO_LARGE', '远端原文件超过 1024 KB 校验上限，已拒绝覆盖');
      }
      const currentBuf = await readSftpFileBuffer(sftp, target, MAX_SFTP_FILE_BYTES);
      const actualSha256 = sha256Hex(currentBuf);
      if (!expectedSha256 || actualSha256 !== expectedSha256) {
        return {
          ok: false,
          code: 'CAS_CONFLICT',
          actualSha256,
          message: '远端文件已被外部修改（SHA256 与读取时不一致），已中止保存以防覆盖。请先刷新远端版本。',
        };
      }
    } else if (!createIfMissing) {
      return {
        ok: false,
        code: 'FILE_NOT_FOUND',
        message: '远端文件不存在（如需创建新文件请显式开启 createIfMissing）。',
      };
    }

    const dir = path.posix.dirname(target);
    const nonce = crypto.randomBytes(6).toString('hex');
    tmpPath = path.posix.join(dir, `.pi-studio-tmp-${nonce}`);
    const fileMode = existingStats?.mode ? (existingStats.mode & 0o777) : 0o600;
    await writeSftpFileBuffer(sftp, tmpPath, nextBuf, fileMode);

    let atomicRename = 'posix-rename';
    let renamed = false;
    if (typeof sftp.ext_openssh_rename === 'function') {
      try {
        await sftpCall(sftp, 'ext_openssh_rename', tmpPath, target);
        renamed = true;
      } catch {
        renamed = false;
      }
    }
    if (!renamed) {
      atomicRename = 'sftp-rename-fallback';
      try {
        await sftpCall(sftp, 'rename', tmpPath, target);
      } catch (renameErr) {
        // Legacy SFTP v3 servers reject rename over an existing destination.
        if (existingStats) {
          await sftpCall(sftp, 'unlink', target);
          await sftpCall(sftp, 'rename', tmpPath, target);
        } else {
          throw renameErr;
        }
      }
    }
    tmpPath = null;

    return {
      ok: true,
      path: relative,
      sha256: sha256Hex(nextBuf),
      size: nextBuf.length,
      atomicRename,
    };
  } finally {
    if (tmpPath) {
      try { await sftpCall(sftp, 'unlink', tmpPath); } catch { /* noop */ }
    }
    try { sftp.end(); } catch { /* noop */ }
  }
}

module.exports = {
  MAX_SFTP_FILE_BYTES,
  MAX_SFTP_DIR_ENTRIES,
  normalizeRemoteRoot,
  resolveRemoteWorkspacePath,
  listRemoteDirectory,
  readRemoteFile,
  writeRemoteFileCas,
};
