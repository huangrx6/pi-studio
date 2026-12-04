import type { TeamRoomViewMode } from '../../types/team';

export const MAX_OPEN_ROOM_TABS = 12;
const OPEN_TABS_STORAGE_KEY = 'pi-studio:team:open-room-tabs:v1';
const VIEW_MODES_STORAGE_KEY = 'pi-studio:team:room-view-mode:v1';

export function pruneDeletedRoomTabs(openIds: string[], validRoomIds: string[]): string[] {
  const valid = new Set(validRoomIds);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of openIds) {
    if (!id || !valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= MAX_OPEN_ROOM_TABS) break;
  }
  return result;
}

export function ensureRoomTabOpen(
  openIds: string[],
  roomId: string | undefined,
  validRoomIds: string[],
): string[] {
  const pruned = pruneDeletedRoomTabs(openIds, validRoomIds);
  const valid = new Set(validRoomIds);
  if (!roomId || !valid.has(roomId)) {
    if (pruned.length > 0) return pruned;
    return validRoomIds.length > 0 ? [validRoomIds[0]] : [];
  }
  if (pruned.includes(roomId)) return pruned;
  const next = [...pruned, roomId];
  if (next.length > MAX_OPEN_ROOM_TABS) {
    return next.slice(next.length - MAX_OPEN_ROOM_TABS);
  }
  return next;
}

export function closeRoomTab(
  openIds: string[],
  closingId: string,
  activeId: string | undefined,
): { nextOpenIds: string[]; nextActiveId: string | undefined } {
  const idx = openIds.indexOf(closingId);
  if (idx === -1) return { nextOpenIds: openIds, nextActiveId: activeId };
  const nextOpenIds = openIds.filter((id) => id !== closingId);
  if (activeId !== closingId) {
    return { nextOpenIds, nextActiveId: activeId };
  }
  if (nextOpenIds.length === 0) {
    return { nextOpenIds: [], nextActiveId: undefined };
  }
  const nextActiveId = nextOpenIds[Math.min(idx, nextOpenIds.length - 1)];
  return { nextOpenIds, nextActiveId };
}

export function reorderRoomTabs(openIds: string[], fromIndex: number, toIndex: number): string[] {
  if (
    fromIndex < 0
    || toIndex < 0
    || fromIndex >= openIds.length
    || toIndex >= openIds.length
    || fromIndex === toIndex
  ) {
    return openIds;
  }
  const next = [...openIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function resolveRoomTabShortcut(openIds: string[], key: string): string | null {
  if (!openIds.length || !/^[1-9]$/.test(key)) return null;
  const digit = Number(key);
  if (digit === 9 && openIds.length >= 9) {
    return openIds[openIds.length - 1];
  }
  return openIds[digit - 1] ?? null;
}

export function resolveRoomViewMode(
  roomId: string | undefined,
  savedMap: Record<string, TeamRoomViewMode>,
  defaultMode: TeamRoomViewMode = 'chat',
): TeamRoomViewMode {
  const saved = roomId ? savedMap[roomId] : undefined;
  if (isRoomViewMode(saved)) return saved;
  return isRoomViewMode(defaultMode) ? defaultMode : 'chat';
}

function isRoomViewMode(mode: unknown): mode is TeamRoomViewMode {
  return mode === 'chat' || mode === 'split' || mode === 'cli-wall';
}

export function readOpenRoomTabsMap(): Record<string, string[]> {
  try {
    const raw = globalThis.localStorage?.getItem(OPEN_TABS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, string[]> = {};
    for (const [workspace, ids] of Object.entries(parsed)) {
      if (Array.isArray(ids)) {
        out[workspace] = ids.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, MAX_OPEN_ROOM_TABS);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeOpenRoomTabsMap(map: Record<string, string[]>): void {
  try {
    globalThis.localStorage?.setItem(OPEN_TABS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

export function readRoomViewModesMap(): Record<string, TeamRoomViewMode> {
  try {
    const raw = globalThis.localStorage?.getItem(VIEW_MODES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, TeamRoomViewMode> = {};
    for (const [roomId, mode] of Object.entries(parsed)) {
      if (isRoomViewMode(mode)) out[roomId] = mode;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeRoomViewModesMap(map: Record<string, TeamRoomViewMode>): void {
  try {
    globalThis.localStorage?.setItem(VIEW_MODES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}
