/**
 * 工作区路径的紧凑展示工具。
 *
 * 目标：在下拉菜单与项目列表里避免冗长的绝对路径换行或重复项目名，
 * 默认只展示最关键的父级目录（遇到同名项目且父目录撞名时自动多展开一层），
 * 完整路径继续通过原生 title 提示保留。
 */

function normalizeSlashes(raw: string): string {
  return String(raw || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
}

/** 将本机常见家目录前缀（/Users/<name>、/home/<name>、C:/Users/<name>）折叠为 ~。 */
export function shortenHomePath(fullPath: string): string {
  const normalized = normalizeSlashes(fullPath);
  if (!normalized) return '';
  if (/^\/(?:Users|home)\/[^/]+(?:\/|$)/i.test(normalized)) {
    return normalized.replace(/^\/(?:Users|home)\/[^/]+/i, '~') || '~';
  }
  if (/^[a-zA-Z]:\/Users\/[^/]+(?:\/|$)/.test(normalized)) {
    return normalized.replace(/^[a-zA-Z]:\/Users\/[^/]+/, '~') || '~';
  }
  return normalized;
}

function parentSegments(fullPath: string, name?: string): string[] {
  const shortened = shortenHomePath(fullPath);
  if (!shortened || shortened === '~' || shortened === '/') return [];
  const parts = shortened.split('/').filter(Boolean);
  if (parts.length === 0) return [];
  const label = (name || '').trim();
  const last = parts[parts.length - 1] || '';
  const hasSameTail = label ? last.toLowerCase() === label.toLowerCase() : parts.length > 1;
  return hasSameTail ? parts.slice(0, -1) : parts;
}

function tailPath(segments: string[], depth: number): string {
  if (segments.length === 0) return '';
  if (segments.length <= depth) {
    return segments[0] === '~' ? segments.join('/') : segments.join('/');
  }
  return segments.slice(-depth).join('/');
}

/**
 * 为工作区生成紧凑的单行父目录标签。
 *
 * - `/Users/alice/Documents/workspace/project-personal/pi-studio` (name: `pi-studio`)
 *   → `project-personal`
 * - 若同一列表中存在两个同名的项目且最后一级父目录相同，自动向上多展示一层（最多 3 层）以区分。
 */
export function compactWorkspaceParent(
  fullPath: string,
  name?: string,
  siblings?: Array<{ cwd: string; name?: string }>,
): string {
  const segments = parentSegments(fullPath, name);
  if (segments.length === 0) {
    const shortened = shortenHomePath(fullPath);
    return shortened === '~' ? '~' : '';
  }

  let depth = 1;
  if (siblings && siblings.length > 1) {
    const normalizedSelf = normalizeSlashes(fullPath);
    const selfName = (name || '').trim().toLowerCase();
    const peers = siblings.filter((item) => {
      if (normalizeSlashes(item.cwd) === normalizedSelf) return false;
      const peerName = (item.name || '').trim().toLowerCase();
      return !selfName || !peerName || peerName === selfName;
    });
    if (peers.length > 0) {
      while (depth < Math.min(3, segments.length)) {
        const candidate = tailPath(segments, depth);
        const collides = peers.some(
          (peer) => tailPath(parentSegments(peer.cwd, peer.name), depth) === candidate,
        );
        if (!collides) break;
        depth += 1;
      }
    }
  }

  return tailPath(segments, depth);
}
