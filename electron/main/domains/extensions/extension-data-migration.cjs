'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { fileDigest } = require('./extension-package.cjs');

function outside(relative) {
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}

// V1 moves .data out of the code directory. Its absence marks completion.
// Keep the source until every missing entry has been published, so retries
// can recognize an interrupted copy by comparing the overlapping entries.
function migrateExtensionDataV1(source, destination) {
  if (!fs.lstatSync(source).isDirectory()) throw new Error('扩展的旧 .data 必须是目录');
  const missing = [];
  function inspect(from, to, covered = false) {
    const old = fs.lstatSync(from);
    const current = covered ? undefined : fs.lstatSync(to, { throwIfNoEntry: false });
    if (!covered && !current) missing.push({ from, to });
    if (old.isDirectory() && (!current || current.isDirectory())) {
      for (const name of fs.readdirSync(from)) {
        inspect(path.join(from, name), path.join(to, name), !current);
      }
      return;
    }
    if (old.isFile() && (!current || (current.isFile()
      && old.size === current.size && fileDigest(from) === fileDigest(to)))) return;
    if (old.isSymbolicLink() && (!current || current.isSymbolicLink())) {
      const link = fs.readlinkSync(from);
      const inside = path.relative(source, path.resolve(path.dirname(from), link));
      const portable = !path.isAbsolute(link) && !outside(inside)
        && path.resolve(destination, inside) === path.resolve(path.dirname(to), link);
      if (portable && (!current || fs.readlinkSync(to) === link)) {
        // A matching published link may outlive its old target during cleanup.
        const usePublished = current && !fs.existsSync(from);
        const relative = usePublished
          ? path.relative(destination, fs.realpathSync(to))
          : path.relative(source, fs.realpathSync(from));
        if (!outside(relative)) return;
      }
    }
    throw new Error(`扩展数据迁移遇到冲突或无法迁移的文件，请检查：${from}`);
  }
  inspect(source, destination);
  // Extension IDs cannot start with a dot. This private sibling can be
  // reclaimed after a crash without touching any published extension data.
  const stage = path.join(path.dirname(destination), '.data-migration-v1-' + path.basename(destination));
  fs.rmSync(stage, { recursive: true, force: true });
  if (missing[0]?.from === source) {
    try {
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
    }
  }
  if (missing.length) {
    fs.mkdirSync(stage, { mode: 0o700 });
    try {
      const copy = path.join(stage, 'copy');
      for (const { from, to } of missing) {
        fs.cpSync(from, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
        fs.renameSync(copy, to);
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  fs.rmSync(source, { recursive: true });
}

module.exports = { migrateExtensionDataV1 };
