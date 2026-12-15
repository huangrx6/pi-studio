export type CapabilitiesTab =
  | 'bots'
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

// Settings uses its own controller and is never persisted as a project route.
export type SpatialLocation = SpatialRoute | { level: 'settings' };

export const SPATIAL_NAV_STORAGE_KEY = 'pi-studio:spatial-nav:v2';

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
        : 'bots';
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
