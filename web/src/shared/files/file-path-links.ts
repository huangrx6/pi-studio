/**
 * Local-path detection for rendered chat markdown.
 *
 * Model output frequently mentions deliverables such as `travel/一周旅游计划.md`
 * or `/Users/me/report.pdf`. Those are files on disk, so they should behave like
 * the file chips elsewhere in Studio: click opens the preview, right click
 * offers Finder and "open with".
 *
 * The rules stay deliberately conservative: a candidate must either start with
 * an explicit path root, or end in a known file extension. Anything that could
 * be prose (spaces, punctuation-heavy, URLs, emails) is left as plain text.
 *
 * A token passing these rules is only a *candidate*: `/eval` and `/etc/hosts`
 * share the same shape. The renderer confirms candidates against the disk
 * (see path-existence.ts) before turning them into links.
 */

export const KNOWN_EXTENSIONS = new Set([
  'aac', 'ai', 'apk', 'avif', 'bash', 'bmp', 'c', 'cc', 'cfg', 'conf', 'cpp', 'cs',
  'css', 'csv', 'dmg', 'doc', 'docx', 'eot', 'epub', 'exe', 'gif', 'go', 'gz', 'h',
  'heic', 'hpp', 'htm', 'html', 'ico', 'ini', 'java', 'jpeg', 'jpg', 'js', 'json',
  'jsonl', 'jsx', 'kt', 'less', 'lock', 'log', 'md', 'mdx', 'mkv', 'mov', 'mp3',
  'mp4', 'mjs', 'cjs', 'otf', 'pdf', 'php', 'plist', 'png', 'ppt', 'pptx', 'py',
  'rb', 'rpm', 'rs', 'rst', 'sass', 'scss', 'sh', 'sql', 'sqlite', 'svg', 'swift',
  'tar', 'tex', 'tgz', 'toml', 'ts', 'tsx', 'ttf', 'txt', 'vue', 'wav', 'webm',
  'webp', 'woff', 'woff2', 'xls', 'xlsx', 'xml', 'yaml', 'yml', 'zip', 'zsh',
]);

/** Trailing prose punctuation that is not part of a path. */
const TRAILING = /[.,;:!?，。、；：！？）」』】》〉”’]$/u;

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCHEME_LIKE = /^(mailto|data|tel|javascript):/i;
export const WINDOWS_DRIVE_ROOT = /^[a-z]:[\\/]/i;

export function isAbsoluteFileToken(path: string) {
  return path.startsWith('/') || path.startsWith('~/') || WINDOWS_DRIVE_ROOT.test(path);
}

export function isWebUrl(text: string) {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

function extensionOf(path: string) {
  const name = path.split(/[\\/]/).pop() || '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/** Strip wrapping punctuation that markdown prose often glues to a path. */
export function trimPathPunctuation(text: string) {
  let value = String(text || '').trim();
  for (let index = 0; index < 8 && value; index += 1) {
    const next = value.replace(TRAILING, '');
    if (next === value) break;
    value = next.trim();
  }
  return value;
}

/** Return the path a token refers to, or null when the token is ordinary prose. */
export function pathToken(raw: string) {
  const text = trimPathPunctuation(raw);
  if (!text || text.length > 400) return null;
  const hasDrive = WINDOWS_DRIVE_ROOT.test(text);
  if (/\s/.test(text) && !hasDrive) return null;
  if (URL_LIKE.test(text) || SCHEME_LIKE.test(text)) return null;
  if (text.startsWith('#') || text.startsWith('@')) return null;
  // Prose glued to a path ("已交付（travel/") never survives: parentheses,
  // CJK punctuation and quotes cannot appear in a path we link.
  const name = hasDrive ? text.slice(2) : text;
  if (/[（）()「」『』【】《》〈〉“”‘’"'`,;:：；，。！？、]/.test(name)) return null;
  if (hasDrive) return text.length > 3 ? text : null;
  // A bare word is never enough: it must either carry a path root or a known
  // extension, otherwise "readme" and "TODO" would turn into links.
  const rooted = text.startsWith('/') || text.startsWith('~/') || text.startsWith('./') || text.startsWith('../');
  if (rooted) return text.length > (text.startsWith('/') ? 1 : 2) ? text : null;
  if (!text.includes('/')) return KNOWN_EXTENSIONS.has(extensionOf(text)) ? text : null;
  if (text.startsWith('-') || text.includes('..') && !text.startsWith('../')) return null;
  // A directory token is only a path when every segment is path-shaped, so
  // "已交付（travel/" stays prose while "travel/" links.
  if (text.endsWith('/')) return /^[\w.@~/-]+$/.test(text) && text.length > 1 ? text : null;
  return KNOWN_EXTENSIONS.has(extensionOf(text)) ? text : null;
}

/** Resolve a detected token against the conversation working directory. */
export function resolvePathToken(token: string, cwd = '') {
  const text = String(token || '');
  if (!text) return '';
  if (!cwd || isAbsoluteFileToken(text)) return text;
  const drive = WINDOWS_DRIVE_ROOT.test(cwd) ? cwd.slice(0, 2) : '';
  const parts = drive
    ? `${cwd.slice(2)}/${text}`.split(/[\\/]/)
    : `${cwd}/${text}`.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return drive ? `${drive}\\${stack.join('\\')}` : `/${stack.join('/')}`;
}

/**
 * Convert a Markdown href into a local path when it is an explicit file link.
 *
 * Markdown links bypass the prose scanner above, so absolute links such as
 * `[手册](/Users/me/docs/手册.md)` need the same path handling as inline paths.
 * Web URLs and non-file schemes intentionally return null.
 */
export function localHrefPath(href: string) {
  const raw = String(href || '').trim();
  if (!raw || raw.startsWith('#') || isWebUrl(raw) || SCHEME_LIKE.test(raw)) return null;
  if (/^file:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.protocol !== 'file:') return null;
      if (url.hostname && url.hostname !== 'localhost') return null;
      const path = decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:\/)/i, '');
      return pathToken(path) ? path : null;
    } catch {
      return null;
    }
  }
  let path = raw;
  try { path = decodeURIComponent(path); } catch { /* keep the original href */ }
  // A fragment/query belongs to the link target, not the filesystem path.
  path = path.split(/[?#]/, 1)[0];
  return pathToken(path) ? path : null;
}
