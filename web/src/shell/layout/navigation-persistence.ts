import type { HostsView, MobileView, PluginWorkspaceSection, SidebarSection } from './app-shell-config.tsx';
import type { PlansView } from './app-shell-config.tsx';
import type { TeamRoute, TeamThreadTab } from '../../types/team.ts';

export const NAVIGATION_STORAGE_KEY = 'pi-studio:navigation:v1';

const VALID_SECTIONS = new Set<SidebarSection>([
  'conversations',
  'temporary',
  'team',
  'plugins',
  'plans',
  'hosts',
  'mobile',
]);

const VALID_PLUGIN_SECTIONS = new Set<PluginWorkspaceSection>([
  'plugins',
  'mcp',
  'skills',
  'extensions',
]);

const VALID_PLANS_VIEWS = new Set<PlansView>([
  'schedule',
  'plans',
  'runs',
]);

const VALID_HOSTS_VIEWS = new Set<HostsView>([
  'list',
  'workspaces',
  'tunnels',
  'placements',
]);

const VALID_MOBILE_VIEWS = new Set<MobileView>([
  'pairing',
  'devices',
]);

export type CachedNavigationState = {
  section: SidebarSection;
  teamRoute: TeamRoute;
  pluginSection: PluginWorkspaceSection;
  plansView: PlansView;
  hostsView: HostsView;
  mobileView: MobileView;
};

export type ParsedSavedNavigation = {
  section?: SidebarSection;
  teamRoute?: TeamRoute;
  pluginSection?: PluginWorkspaceSection;
  plansView?: PlansView;
  hostsView?: HostsView;
  mobileView?: MobileView;
  cwd?: string;
  sessionId?: string;
  worktree?: string;
  temporaryId?: string;
};

export const DEFAULT_NAVIGATION_STATE: Readonly<CachedNavigationState> = Object.freeze<CachedNavigationState>({
  section: 'conversations',
  teamRoute: { view: 'inbox' },
  pluginSection: 'plugins',
  plansView: 'schedule',
  hostsView: 'list',
  mobileView: 'pairing',
});

export function normalizeSidebarSection(value: unknown): SidebarSection | undefined {
  return typeof value === 'string' && VALID_SECTIONS.has(value as SidebarSection)
    ? (value as SidebarSection)
    : undefined;
}

export function normalizePluginSection(value: unknown): PluginWorkspaceSection | undefined {
  return typeof value === 'string' && VALID_PLUGIN_SECTIONS.has(value as PluginWorkspaceSection)
    ? (value as PluginWorkspaceSection)
    : undefined;
}

export function normalizePlansView(value: unknown): PlansView | undefined {
  return typeof value === 'string' && VALID_PLANS_VIEWS.has(value as PlansView)
    ? (value as PlansView)
    : undefined;
}

export function normalizeHostsView(value: unknown): HostsView | undefined {
  return typeof value === 'string' && VALID_HOSTS_VIEWS.has(value as HostsView)
    ? (value as HostsView)
    : undefined;
}

export function normalizeMobileView(value: unknown): MobileView | undefined {
  return typeof value === 'string' && VALID_MOBILE_VIEWS.has(value as MobileView)
    ? (value as MobileView)
    : undefined;
}

const VALID_THREAD_TABS = new Set<TeamThreadTab>(['board', 'chat', 'terminal', 'diff']);

export function normalizeTeamRoute(value: unknown): TeamRoute | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.view === 'inbox' || record.view === 'board' || record.view === 'workspace') {
    const cwd = typeof record.cwd === 'string' && record.cwd ? record.cwd : undefined;
    return cwd ? { view: 'inbox', cwd } : { view: 'inbox' };
  }
  if (record.view === 'members') {
    const subview = record.subview === 'templates' ? 'templates' : record.subview === 'bots' ? 'bots' : undefined;
    return subview ? { view: 'members', subview } : { view: 'members' };
  }
  if (record.view === 'templates') {
    return { view: 'members', subview: 'templates' };
  }
  if (record.view === 'new') {
    const cwd = typeof record.cwd === 'string' && record.cwd ? record.cwd : undefined;
    return cwd ? { view: 'new', cwd } : { view: 'new' };
  }
  if (record.view === 'thread') {
    const cwd = typeof record.cwd === 'string' ? record.cwd.trim() : '';
    const threadId = typeof record.threadId === 'string' ? record.threadId.trim() : '';
    if (!cwd || !threadId) return undefined;
    const tab = typeof record.tab === 'string' && VALID_THREAD_TABS.has(record.tab as TeamThreadTab)
      ? (record.tab as TeamThreadTab)
      : undefined;
    return tab ? { view: 'thread', cwd, threadId, tab } : { view: 'thread', cwd, threadId };
  }
  if (record.view === 'task') {
    const cwd = typeof record.cwd === 'string' && record.cwd ? record.cwd : undefined;
    return cwd ? { view: 'inbox', cwd } : { view: 'inbox' };
  }
  return undefined;
}

export function parseSavedNavigation(raw: unknown): ParsedSavedNavigation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const section = normalizeSidebarSection(record.section);
  const teamRoute = normalizeTeamRoute(record.teamRoute);
  const pluginSection = normalizePluginSection(record.pluginSection);
  const plansView = normalizePlansView(record.plansView);
  const hostsView = normalizeHostsView(record.hostsView);
  const mobileView = normalizeMobileView(record.mobileView);
  const cwd = typeof record.cwd === 'string' && record.cwd ? record.cwd : undefined;
  const sessionId = typeof record.sessionId === 'string' && record.sessionId ? record.sessionId : undefined;
  const worktree = typeof record.worktree === 'string' && record.worktree ? record.worktree : undefined;
  const temporaryId = typeof record.temporaryId === 'string' && record.temporaryId ? record.temporaryId : undefined;
  return {
    ...(section ? { section } : {}),
    ...(teamRoute ? { teamRoute } : {}),
    ...(pluginSection ? { pluginSection } : {}),
    ...(plansView ? { plansView } : {}),
    ...(hostsView ? { hostsView } : {}),
    ...(mobileView ? { mobileView } : {}),
    ...(cwd ? { cwd } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(worktree ? { worktree } : {}),
    ...(temporaryId ? { temporaryId } : {}),
  };
}

/**
 * Reconcile a restored TeamRoute against the loaded workspace list so deleted
 * projects fall back cleanly to the Team inbox without flashing during boot.
 */
export function resolveTeamRouteForWorkspaces(
  route: TeamRoute | undefined,
  workspaces: ReadonlyArray<{ cwd: string }>,
): TeamRoute {
  if (!route) return { view: 'inbox' };
  if (route.view === 'members') return route;
  if (route.view === 'inbox' || route.view === 'new') {
    if (route.cwd && !workspaces.some((item) => item.cwd === route.cwd)) {
      return { view: route.view };
    }
    return route;
  }
  if (route.view === 'thread') {
    return workspaces.some((item) => item.cwd === route.cwd)
      ? route
      : { view: 'inbox' };
  }
  return { view: 'inbox' };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export function hasCachedNavigation(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return Boolean(storage.getItem(NAVIGATION_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function readCachedNavigation(storage: StorageLike | null = defaultStorage()): CachedNavigationState {
  if (!storage) return { ...DEFAULT_NAVIGATION_STATE };
  try {
    const raw = storage.getItem(NAVIGATION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_NAVIGATION_STATE };
    const parsed = parseSavedNavigation(JSON.parse(raw));
    return {
      section: parsed.section ?? DEFAULT_NAVIGATION_STATE.section,
      teamRoute: parsed.teamRoute ?? DEFAULT_NAVIGATION_STATE.teamRoute,
      pluginSection: parsed.pluginSection ?? DEFAULT_NAVIGATION_STATE.pluginSection,
      plansView: parsed.plansView ?? DEFAULT_NAVIGATION_STATE.plansView,
      hostsView: parsed.hostsView ?? DEFAULT_NAVIGATION_STATE.hostsView,
      mobileView: parsed.mobileView ?? DEFAULT_NAVIGATION_STATE.mobileView,
    };
  } catch {
    return { ...DEFAULT_NAVIGATION_STATE };
  }
}

export function writeCachedNavigation(
  state: Partial<CachedNavigationState>,
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const current = readCachedNavigation(storage);
    const next: CachedNavigationState = {
      section: normalizeSidebarSection(state.section) ?? current.section,
      teamRoute: normalizeTeamRoute(state.teamRoute) ?? current.teamRoute,
      pluginSection: normalizePluginSection(state.pluginSection) ?? current.pluginSection,
      plansView: normalizePlansView(state.plansView) ?? current.plansView,
      hostsView: normalizeHostsView(state.hostsView) ?? current.hostsView,
      mobileView: normalizeMobileView(state.mobileView) ?? current.mobileView,
    };
    storage.setItem(NAVIGATION_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}
