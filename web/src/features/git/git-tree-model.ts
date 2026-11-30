/**
 * 将平铺的 Git 变更文件列表聚合成 IntelliJ IDEA 风格的目录树（支持单子目录压缩，如 `web/src/features/git`）。
 * 纯函数模型，便于单测和按目录批量暂存 / 取消暂存 / 回滚。
 */

import type { GitFile } from '../../types/git-types';

export type GitTreeFolderNode = {
  kind: 'folder';
  /** 唯一目录路径，如 `web/src/features/git`。 */
  id: string;
  /** 展示名（压缩后的相对段，如 `web/src/features/git`）。 */
  name: string;
  /** 该目录下所有叶子文件（递归，用于批量操作）。 */
  files: GitFile[];
  children: GitTreeNode[];
};

export type GitTreeFileNode = {
  kind: 'file';
  id: string;
  name: string;
  file: GitFile;
};

export type GitTreeNode = GitTreeFolderNode | GitTreeFileNode;

export type FlatGitTreeRow =
  | { kind: 'folder'; depth: number; node: GitTreeFolderNode; collapsed: boolean }
  | { kind: 'file'; depth: number; node: GitTreeFileNode };

type MutableFolder = {
  name: string;
  path: string;
  folders: Map<string, MutableFolder>;
  files: GitFile[];
};

function createFolder(name: string, folderPath: string): MutableFolder {
  return { name, path: folderPath, folders: new Map(), files: [] };
}

function finalizeFolder(folder: MutableFolder, compact: boolean): GitTreeFolderNode {
  // 压缩只有单一子目录且无直接文件的中间目录（类似 IDEA Compact Middle Packages）
  let current = folder;
  let displayName = current.name;
  while (compact && current.files.length === 0 && current.folders.size === 1) {
    const [onlyChild] = current.folders.values();
    displayName = `${displayName}/${onlyChild.name}`;
    current = onlyChild;
  }

  const childFolders = [...current.folders.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((child) => finalizeFolder(child, compact));

  const childFiles: GitTreeFileNode[] = [...current.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => {
      const slash = file.path.lastIndexOf('/');
      return {
        kind: 'file',
        id: file.path,
        name: slash >= 0 ? file.path.slice(slash + 1) : file.path,
        file,
      };
    });

  const allFiles: GitFile[] = [
    ...childFolders.flatMap((child) => child.files),
    ...childFiles.map((entry) => entry.file),
  ];

  return {
    kind: 'folder',
    id: current.path,
    name: displayName,
    files: allFiles,
    children: [...childFolders, ...childFiles],
  };
}

/** 按路径构建目录树；`compact = true` 时自动压缩单链中间目录。 */
export function buildGitFileTree(files: readonly GitFile[], compact = true): GitTreeNode[] {
  const root = createFolder('', '');
  for (const file of files) {
    const normalized = file.path.replaceAll('\\', '/');
    const parts = normalized.split('/').filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(file);
      continue;
    }
    let cursor = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i += 1) {
      const segment = parts[i];
      prefix = prefix ? `${prefix}/${segment}` : segment;
      let next = cursor.folders.get(segment);
      if (!next) {
        next = createFolder(segment, prefix);
        cursor.folders.set(segment, next);
      }
      cursor = next;
    }
    cursor.files.push(file);
  }

  const folders = [...root.folders.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((child) => finalizeFolder(child, compact));

  const rootFiles: GitTreeFileNode[] = [...root.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((file) => ({
      kind: 'file',
      id: file.path,
      name: file.path,
      file,
    }));

  return [...folders, ...rootFiles];
}

/** 收集树中所有目录节点 ID（用于一键全部折叠）。 */
export function collectTreeFolderIds(nodes: readonly GitTreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: readonly GitTreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'folder') {
        ids.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

/** 将树按当前折叠状态展开为扁平行，供渲染或虚拟滚动使用。 */
export function flattenVisibleTree(
  nodes: readonly GitTreeNode[],
  collapsedIds: ReadonlySet<string>,
  depth = 0,
): FlatGitTreeRow[] {
  const rows: FlatGitTreeRow[] = [];
  for (const node of nodes) {
    if (node.kind === 'folder') {
      const collapsed = collapsedIds.has(node.id);
      rows.push({ kind: 'folder', depth, node, collapsed });
      if (!collapsed) {
        rows.push(...flattenVisibleTree(node.children, collapsedIds, depth + 1));
      }
    } else {
      rows.push({ kind: 'file', depth, node });
    }
  }
  return rows;
}
