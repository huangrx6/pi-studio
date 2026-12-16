export type CapabilitiesTab =
  | 'plugins'
  | 'plans'
  | 'hosts'
  | 'mobile';

export type SpatialRoute =
  | { level: 'desktop' }
  | { level: 'project'; cwd: string }
  | { level: 'board'; cwd: string; threadId: string; tab?: 'board' | 'chat' | 'diff' | 'terminal' }
  | { level: 'scratchpad' }
  | { level: 'capabilities'; tab: CapabilitiesTab };

export type BoardRoute = Extract<SpatialRoute, { level: 'board' }>;

// Settings uses its own controller and is never persisted as a project route.
export type SpatialLocation = SpatialRoute | { level: 'settings' };

export type SpatialHistoryState = {
  entries: SpatialLocation[];
  index: number;
};

export const SPATIAL_NAV_STORAGE_KEY = 'pi-studio:spatial-nav:v2';
export const SPATIAL_LAST_BOARD_STORAGE_KEY = 'pi-studio:spatial-last-board:v1';
const MAX_SPATIAL_HISTORY = 40;

export function sameSpatialLocation(a?: SpatialLocation | null, b?: SpatialLocation | null): boolean {
  if (!a || !b || a.level !== b.level) return false;
  if (a.level === 'project' && b.level === 'project') return a.cwd === b.cwd;
  if (a.level === 'board' && b.level === 'board') {
    return a.cwd === b.cwd && a.threadId === b.threadId && (a.tab || 'board') === (b.tab || 'board');
  }
  if (a.level === 'capabilities' && b.level === 'capabilities') return a.tab === b.tab;
  return true;
}

export function pushSpatialHistory(state: SpatialHistoryState, next: SpatialLocation): SpatialHistoryState {
  const current = state.entries[state.index];
  if (sameSpatialLocation(current, next)) return state;
  const trimmed = state.entries.slice(0, state.index + 1);
  trimmed.push(next);
  if (trimmed.length > MAX_SPATIAL_HISTORY) {
    const excess = trimmed.length - MAX_SPATIAL_HISTORY;
    return { entries: trimmed.slice(excess), index: trimmed.length - excess - 1 };
  }
  return { entries: trimmed, index: trimmed.length - 1 };
}

export function stepSpatialHistory(
  state: SpatialHistoryState,
  delta: -1 | 1,
): { next: SpatialLocation | null; state: SpatialHistoryState } {
  const targetIndex = state.index + delta;
  if (targetIndex < 0 || targetIndex >= state.entries.length) {
    return { next: null, state };
  }
  return {
    next: state.entries[targetIndex],
    state: { ...state, index: targetIndex },
  };
}

export function readLastBoardRoute(): BoardRoute | null {
  try {
    const raw = window.localStorage.getItem(SPATIAL_LAST_BOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed
      && parsed.level === 'board'
      && typeof parsed.cwd === 'string' && parsed.cwd
      && typeof parsed.threadId === 'string' && parsed.threadId
    ) {
      const tab = parsed.tab === 'chat' || parsed.tab === 'diff' || parsed.tab === 'terminal'
        ? parsed.tab
        : 'board';
      return { level: 'board', cwd: parsed.cwd, threadId: parsed.threadId, tab };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function writeLastBoardRoute(route: BoardRoute | null): void {
  try {
    if (!route) window.localStorage.removeItem(SPATIAL_LAST_BOARD_STORAGE_KEY);
    else window.localStorage.setItem(SPATIAL_LAST_BOARD_STORAGE_KEY, JSON.stringify(route));
  } catch {
    // Ignore storage quota errors
  }
}

export function readSpatialRoute(): SpatialRoute {
  try {
    const raw = window.localStorage.getItem(SPATIAL_NAV_STORAGE_KEY);
    if (!raw) return { level: 'desktop' };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return { level: 'desktop' };
    if (parsed.level === 'project' && typeof parsed.cwd === 'string' && parsed.cwd) {
      return { level: 'project', cwd: parsed.cwd };
    }
    if (
      parsed.level === 'board'
      && typeof parsed.cwd === 'string' && parsed.cwd
      && typeof parsed.threadId === 'string' && parsed.threadId
    ) {
      const tab = parsed.tab === 'chat' || parsed.tab === 'diff' || parsed.tab === 'terminal'
        ? parsed.tab
        : 'board';
      return { level: 'board', cwd: parsed.cwd, threadId: parsed.threadId, tab };
    }
    if (parsed.level === 'scratchpad') return { level: 'scratchpad' };
    if (parsed.level === 'capabilities') {
      const tab = parsed.tab === 'plugins' || parsed.tab === 'plans' || parsed.tab === 'hosts' || parsed.tab === 'mobile'
        ? parsed.tab
        : 'plugins';
      return { level: 'capabilities', tab };
    }
  } catch {
    // Ignore storage read errors
  }
  return { level: 'desktop' };
}

export function writeSpatialRoute(route: SpatialRoute): void {
  try {
    window.localStorage.setItem(SPATIAL_NAV_STORAGE_KEY, JSON.stringify(route));
  } catch {
    // Ignore storage quota errors
  }
}
