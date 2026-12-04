const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const resolveAliasesScript = `
function run() {
  ObjC.import('Foundation');
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const files = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding)));
  const withoutUI = 1 << 8;
  const withoutMounting = 1 << 9;
  return JSON.stringify(files.map(file => {
    const url = $.NSURL.fileURLWithPath(file);
    const isAlias = Ref();
    if (!url.getResourceValueForKeyError(isAlias, $.NSURLIsAliasFileKey, null) || !ObjC.unwrap(isAlias[0])) return null;
    const target = $.NSURL.URLByResolvingAliasFileAtURLOptionsError(url, withoutUI | withoutMounting, null);
    return target.isNil() ? '' : ObjC.unwrap(target.path);
  }));
}`;

function fileStat(file) {
  try { return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false }); }
  catch { return undefined; }
}

function identity(stat) {
  return stat && `${stat.dev}:${stat.ino}`;
}

// Only cache resolved targets and ordinary files. A broken alias may recover
// when its target comes back, even if the alias file itself did not change.
const resolutionCache = new Map();

function finderAliasesInDirectory(root, maxEntries) {
  if (process.platform !== 'darwin') return [];
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (entries.length > maxEntries) return [];

  const aliases = [];
  const pending = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;
    const file = path.join(root, entry.name);
    const stat = fileStat(file);
    if (!stat?.isFile()) continue;
    const signature = `${identity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const cached = resolutionCache.get(file);
    if (cached?.signature === signature && (!cached.target || identity(fileStat(cached.target)) === cached.targetIdentity)) {
      if (cached.target) aliases.push({ file, target: cached.target });
    } else {
      resolutionCache.delete(file);
      pending.push({ file, signature });
    }
  }
  if (pending.length) {
    const targets = JSON.parse(execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', resolveAliasesScript], {
      input: JSON.stringify(pending.map(({ file }) => file)),
      encoding: 'utf8',
      timeout: 2000,
    }));
    for (const [index, { file, signature }] of pending.entries()) {
      const target = targets[index];
      if (typeof target === 'string') aliases.push({ file, target });
      const targetIdentity = target && identity(fileStat(target));
      if (target === null || targetIdentity) resolutionCache.set(file, { signature, target, targetIdentity });
    }
    while (resolutionCache.size > maxEntries) resolutionCache.delete(resolutionCache.keys().next().value);
  }
  return aliases.sort((left, right) => left.file.localeCompare(right.file));
}

module.exports = { finderAliasesInDirectory };
