/**
 * 把聊天输出里出现的各种合法路径写法收敛成一个可读的绝对路径。
 *
 * 模型可能给出 `/Users/x/a.xlsx`、`~/Downloads/a.xlsx`、`./out/a.xlsx`、
 * `out/a.xlsx` 甚至 `file:///...`；渲染层不该自己猜，也不能把聊天里的任意
 * 字符串当成可信路径。统一在这里展开、归一化，并在 realpath 之后做一次
 * 保护性检查，越权与凭据类文件一律拒绝。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { studioDataDirectory } = require('../../core/studio-paths.cjs');

/** 相对主目录的敏感目录：即使文件存在也不允许预览。 */
const PROTECTED_HOME_DIRECTORIES = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.config/gh',
  '.config/gcloud',
  'Library/Keychains',
  'Library/Application Support/pi-studio',
  'Library/Application Support/pi',
];

/** Studio 自己的数据根（会话、扩展数据、SQLite 主库）也按受保护位置处理。 */
function protectedDataRoots() {
  const roots = new Set([studioDataDirectory()]);
  return roots;
}

/** 系统目录：只读系统文件没有预览价值，直接拒绝。 */
const PROTECTED_SYSTEM_DIRECTORIES = ['/etc', '/private/etc', '/System', '/Library/Keychains'];

/** 文件名命中即拒绝：凭据与密钥。 */
const PROTECTED_FILE_NAMES = new Set([
  '.env',
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.pgpass',
  'auth.json',
  'credentials',
  'credentials.json',
  'id_dsa',
  'id_ed25519',
  'id_rsa',
  'models.json',
]);

/** 展开 `~`、`file://` 前缀并去掉首尾空白。 */
function expandUserPath(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('缺少文件路径');
  if (raw.includes('\0')) throw new Error('文件路径包含非法字符');
  let value = raw;
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.replace(/^file:\/\//i, ''));
    } catch {
      throw new Error('文件路径无法解码');
    }
  }
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function realpathOrSelf(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return value;
  }
}

function isInside(directory, target) {
  return target === directory || target.startsWith(`${directory}${path.sep}`);
}

function assertNotProtected(target) {
  for (const directory of PROTECTED_SYSTEM_DIRECTORIES) {
    if (isInside(directory, target)) throw new Error('这个位置的文件不在预览范围内');
  }
  for (const root of protectedDataRoots()) {
    if (isInside(root, target) || isInside(realpathOrSelf(root), target)) {
      throw new Error('这个位置的文件不在预览范围内');
    }
  }
  // realpath 之后再校验一遍时，HOME 也必须解析过：macOS 的 /var → /private/var、
  // 企业环境的符号链接 home 会让未解析的 HOME 让这一段整体失效。
  const home = realpathOrSelf(os.homedir());
  const relative = path.relative(home, target).split(path.sep).join('/');
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    for (const directory of PROTECTED_HOME_DIRECTORIES) {
      if (relative === directory || relative.startsWith(`${directory}/`)) {
        throw new Error('这个位置的文件不在预览范围内');
      }
    }
  }
  const name = path.basename(target).toLowerCase();
  if (PROTECTED_FILE_NAMES.has(name) || /^\.env(\..+)?$/.test(name)) {
    throw new Error('这个文件可能包含凭据，不能在预览中打开');
  }
}

/**
 * 定位一条用户可见的文件引用：展开、解析、保护检查、realpath，并给出条目类型。
 * 相对路径以当前会话工作目录为基准，工作目录缺失时退回主目录。
 * 找不到时抛错；调用方决定文件、目录各自是否可用。
 */
function locateUserEntry(input, { cwd } = {}) {
  const expanded = expandUserPath(input);
  const base = typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : os.homedir();
  const absolute = path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(base, expanded);
  // 先按请求路径判定保护范围：受保护的位置即使文件不存在也报同一句，
  // 不泄露这些路径是否存在。realpath 之后再校验一次，防止符号链接换向。
  assertNotProtected(absolute);
  let target;
  try {
    target = fs.realpathSync(absolute);
  } catch {
    // 不猜路径：引用就是引用，找不到就明确报错（和 opencode / Claude Code 的做法一致）。
    // 工具轨迹里的文件路径来自工具参数，本来就准确，不依赖这里的推断。
    throw new Error(`文件不存在或无法访问：${expanded}`);
  }
  assertNotProtected(target);
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    throw new Error('文件不存在或无法访问');
  }
  const kind = stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other';
  return { target, kind, expanded };
}

/** 解析一条用户可见的文件引用（预览用）：只接受普通文件。 */
function resolveUserTarget(input, options) {
  const { target, kind } = locateUserEntry(input, options);
  if (kind !== 'file') throw new Error('不是文件');
  return target;
}

/** 解析一条用户可见的引用，文件与目录都接受：供 Finder 定位、打开方式等不读内容的能力使用。 */
function resolveUserEntry(input, options) {
  const { target, kind } = locateUserEntry(input, options);
  if (kind === 'other') throw new Error('不是文件或目录');
  return target;
}

/**
 * 只判断引用在磁盘上是否存在，任何失败都返回 null：供渲染层决定聊天正文里的
 * 路径候选要不要渲染成链接。与 resolveUserTarget 共用同一套保护规则，
 * 受保护的位置在这里同样“不存在”，不泄露它们是否真实存在。
 */
function inspectUserEntry(input, options) {
  try {
    const { target, kind } = locateUserEntry(input, options);
    return kind === 'other' ? null : { target, kind };
  } catch {
    return null;
  }
}

module.exports = {
  PROTECTED_FILE_NAMES,
  PROTECTED_HOME_DIRECTORIES,
  assertNotProtected,
  expandUserPath,
  inspectUserEntry,
  resolveUserEntry,
  resolveUserTarget,
};
