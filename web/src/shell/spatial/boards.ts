import type { TeamThread, TeamThreadDisplayState } from '../../types/team';
import { compactWorkspaceParent } from '../../shared/lib/workspace-path.ts';
import type { PiWorkspace } from '../../types/workspace';

export const boardLabels: Record<TeamThreadDisplayState, string> = {
  pending: '待启动', running: '进行中', needs_you: '待处理', ready: '待审阅', settled: '已完成',
};

const priority = { needs_you: 0, running: 1, ready: 2, pending: 3, settled: 4 };

export function compareBoards(a: TeamThread, b: TeamThread) {
  return priority[a.displayState] - priority[b.displayState] || b.updatedAt - a.updatedAt;
}

export function shortPath(cwd: string) {
  const parts = cwd.split(/[/\\]/).filter(Boolean);
  return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : cwd;
}

export function indexBoards(threads: TeamThread[]) {
  const projects = new Map<string, TeamThread[]>();
  const children = new Map<string, TeamThread[]>();
  for (const board of threads) {
    const map = board.parentThreadId ? children : projects;
    const key = board.parentThreadId || board.workspace;
    const list = map.get(key) ?? [];
    list.push(board);
    map.set(key, list);
  }
  for (const list of projects.values()) list.sort(compareBoards);
  return { projects, children };
}

// Sidebar counts and project rows share the same visible workspaces and root boards.
export function groupProjects(workspaces: PiWorkspace[], threads: TeamThread[]) {
  const { projects } = indexBoards(threads);
  const names = new Map<string, number>();
  for (const { name } of workspaces) names.set(name, (names.get(name) ?? 0) + 1);
  const all = workspaces.map(ws => {
    const boards = projects.get(ws.cwd) || [];
    let running = 0, needsYou = 0, updatedAt = 0;
    for (const board of boards) {
      if (board.displayState === 'running') running++;
      if (board.displayState === 'needs_you') needsYou++;
      updatedAt = Math.max(updatedAt, board.updatedAt);
    }
    const parent = (names.get(ws.name) ?? 0) > 1 ? compactWorkspaceParent(ws.cwd, ws.name, workspaces) : '';
    return { ws, boards, running, needsYou, updatedAt, parent };
  });
  return {
    all,
    needs_you: all.filter(row => row.needsYou > 0),
    running: all.filter(row => row.running > 0),
  };
}

export type ProjectGroups = ReturnType<typeof groupProjects>;
export type ProjectFilter = keyof ProjectGroups;

/** Only include root boards belonging to visible projects in the current filter. */
export function recentProjectBoards(groups: ProjectGroups, filter: ProjectFilter) {
  return groups[filter].flatMap(({ ws, boards, parent }) => boards
    .filter(board => filter === 'all' || board.displayState === filter)
    .map(board => ({ ws, parent, board })))
    .sort((a, b) => b.board.updatedAt - a.board.updatedAt)
    .slice(0, 5);
}

export function searchMatches(query: string, ...terms: string[]) {
  const text = terms.join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every(part => text.includes(part));
}

export type GallerySortMode = 'updated' | 'created' | 'name' | 'status' | 'manual';
export type GallerySortDir = 'desc' | 'asc';

export function sortGalleryBoards(
  boards: readonly TeamThread[],
  mode: GallerySortMode,
  dir: GallerySortDir = 'desc',
  manualOrder: readonly string[] = [],
): TeamThread[] {
  const list = boards.slice();
  if (mode === 'status') return list.sort(compareBoards);
  if (mode === 'manual') {
    const rank = new Map(manualOrder.map((id, i) => [id, i]));
    return list.sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return 1;
      if (rb !== undefined) return -1;
      return b.updatedAt - a.updatedAt;
    });
  }
  const sign = dir === 'asc' ? 1 : -1;
  if (mode === 'updated') {
    return list.sort((a, b) => sign * ((a.updatedAt - b.updatedAt) || (a.createdAt - b.createdAt)));
  }
  if (mode === 'created') {
    return list.sort((a, b) => sign * ((a.createdAt - b.createdAt) || (a.seqNo - b.seqNo)));
  }
  return list.sort((a, b) => sign * a.title.localeCompare(b.title, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }));
}

export function reorderBoardIds(
  currentVisibleIds: readonly string[],
  existingOrder: readonly string[],
  dragId: string,
  targetId: string,
): string[] {
  if (!dragId || !targetId || dragId === targetId) return existingOrder.slice();
  const merged = [...currentVisibleIds];
  const seen = new Set(merged);
  for (const id of existingOrder) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  const from = merged.indexOf(dragId);
  const to = merged.indexOf(targetId);
  if (from < 0 || to < 0) return merged;
  merged.splice(from, 1);
  merged.splice(to, 0, dragId);
  return merged;
}
