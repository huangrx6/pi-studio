import { compactWorkspaceParent } from '../../shared/lib/workspace-path.ts';
import type { TeamThread, TeamThreadDisplayState } from '../../types/team.ts';
import type { PiWorkspace } from '../../types/workspace.ts';
import { boardLabels, compareBoards, shortPath } from './boards.ts';
import type { CapabilitiesTab, SpatialLocation } from './spatial-types.ts';

export type PaletteScope = 'all' | 'boards' | 'projects' | 'actions' | 'spaces' | 'settings';
export type ConcretePaletteScope = Exclude<PaletteScope, 'all'>;

export const PALETTE_SCOPES: ReadonlyArray<{ id: PaletteScope; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'boards', label: '画板' },
  { id: 'projects', label: '项目' },
  { id: 'actions', label: '操作' },
  { id: 'spaces', label: '空间与能力' },
  { id: 'settings', label: '设置' },
];

export type PaletteBadgeTone = TeamThreadDisplayState | 'accent';

export type PaletteItem = {
  id: string;
  scope: ConcretePaletteScope;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: PaletteBadgeTone;
  seqNo?: number;
  shortcut?: string;
  keywords?: readonly string[];
  current?: boolean;
  featured?: boolean;
  featuredLimitGroup?: 'continue' | 'context' | 'actions' | 'boards' | 'projects' | 'spaces';
  featuredOrder?: number;
  searchOnly?: boolean;
  boardState?: TeamThreadDisplayState;
  iconKey: string;
  select: () => void;
};

export type PaletteCapabilityEntry = {
  tab: CapabilitiesTab;
  pageId: string;
  groupLabel: string;
  label: string;
  iconKey: string;
  active?: boolean;
  keywords: readonly string[];
  select: () => void;
};

export type PaletteSettingsEntry = {
  id: string;
  group: string;
  label: string;
  keywords: readonly string[];
  active?: boolean;
  select: () => void;
};

export type PaletteScratchDraft = {
  id: string;
  title?: string | null;
  active?: boolean;
  select: () => void;
};

export type PaletteActionEntry = {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: PaletteBadgeTone;
  shortcut?: string;
  keywords?: readonly string[];
  iconKey: string;
  current?: boolean;
  featured?: boolean;
  featuredLimitGroup?: 'continue' | 'context' | 'actions' | 'spaces';
  featuredOrder?: number;
  select: () => void;
};

export type BuildPaletteInput = {
  route: SpatialLocation;
  workspaces: readonly PiWorkspace[];
  threads: readonly TeamThread[];
  substateLabels?: Record<string, string>;
  continueItems?: readonly PaletteActionEntry[];
  contextActions?: readonly PaletteActionEntry[];
  globalActions?: readonly PaletteActionEntry[];
  spaceEntries?: readonly PaletteActionEntry[];
  capabilities?: readonly PaletteCapabilityEntry[];
  scratchDrafts?: readonly PaletteScratchDraft[];
  settings?: readonly PaletteSettingsEntry[];
  onOpenBoard: (cwd: string, threadId: string) => void;
  onOpenProject: (cwd: string) => void;
};

const FEATURED_GROUP_LIMITS: Record<NonNullable<PaletteItem['featuredLimitGroup']>, number> = {
  continue: 2,
  context: 4,
  actions: 6,
  boards: 5,
  projects: 5,
  spaces: 5,
};

const SCOPE_BASE_ORDER: Record<ConcretePaletteScope, number> = {
  actions: 0,
  boards: 1,
  projects: 2,
  spaces: 3,
  settings: 4,
};

export function buildCommandPaletteItems(input: BuildPaletteInput): PaletteItem[] {
  const {
    route,
    workspaces,
    threads,
    substateLabels = {},
    continueItems = [],
    contextActions = [],
    globalActions = [],
    spaceEntries = [],
    capabilities = [],
    scratchDrafts = [],
    settings = [],
    onOpenBoard,
    onOpenProject,
  } = input;

  const items: PaletteItem[] = [];
  const wsNameMap = new Map(workspaces.map(ws => [ws.cwd, ws.name]));
  const boardStats = new Map<string, { total: number; needsYou: number; running: number }>();

  for (const t of threads) {
    if (t.parentThreadId) continue;
    const stat = boardStats.get(t.workspace) ?? { total: 0, needsYou: 0, running: 0 };
    stat.total += 1;
    if (t.displayState === 'needs_you') stat.needsYou += 1;
    if (t.displayState === 'running') stat.running += 1;
    boardStats.set(t.workspace, stat);
  }

  for (const entry of continueItems) {
    items.push({
      ...entry,
      scope: 'actions',
      featured: entry.featured ?? true,
      featuredLimitGroup: entry.featuredLimitGroup ?? 'continue',
      featuredOrder: entry.featuredOrder ?? 10,
    });
  }

  for (const entry of contextActions) {
    items.push({
      ...entry,
      scope: 'actions',
      featured: entry.featured ?? true,
      featuredLimitGroup: entry.featuredLimitGroup ?? 'context',
      featuredOrder: entry.featuredOrder ?? 20,
    });
  }

  for (const entry of globalActions) {
    items.push({
      ...entry,
      scope: 'actions',
      featuredLimitGroup: entry.featuredLimitGroup ?? 'actions',
      featuredOrder: entry.featuredOrder ?? 30,
    });
  }

  const sortedThreads = threads.slice().sort(compareBoards);
  for (const t of sortedThreads) {
    const isCurrent = route.level === 'board' && route.threadId === t.id;
    const state: TeamThreadDisplayState = t.internalSubstate === 'answered' ? 'settled' : t.displayState;
    const statusLabel = substateLabels[t.internalSubstate] || boardLabels[state];
    const wsName = wsNameMap.get(t.workspace) || shortPath(t.workspace);
    const isChild = Boolean(t.parentThreadId);
    const isActive = !isChild && state !== 'settled';
    items.push({
      id: `board:${t.id}`,
      scope: 'boards',
      group: isActive ? '活跃画板' : '已归档画板',
      title: t.title,
      subtitle: wsName,
      badge: statusLabel,
      badgeTone: state,
      seqNo: t.seqNo,
      current: isCurrent,
      featured: isActive,
      featuredLimitGroup: 'boards',
      featuredOrder: 40,
      searchOnly: isChild,
      boardState: state,
      iconKey: 'board',
      keywords: [
        wsName,
        t.workspace,
        `#${t.seqNo}`,
        String(t.seqNo),
        t.branchName || '',
        t.description || '',
        statusLabel,
        '画板',
        'board',
      ].filter(Boolean),
      select: () => onOpenBoard(t.workspace, t.id),
    });
  }

  for (const ws of workspaces) {
    const isCurrent = 'cwd' in route && route.cwd === ws.cwd;
    const parentHint = compactWorkspaceParent(ws.cwd, ws.name, workspaces as PiWorkspace[]);
    const stat = boardStats.get(ws.cwd);
    const subtitle = parentHint || shortPath(ws.cwd);
    let badge: string | undefined;
    let badgeTone: PaletteBadgeTone | undefined;
    if (stat?.needsYou) {
      badge = `待处理 ${stat.needsYou}`;
      badgeTone = 'needs_you';
    } else if (stat?.running) {
      badge = `运行中 ${stat.running}`;
      badgeTone = 'running';
    } else if (stat?.total) {
      badge = `${stat.total} 张画板`;
    }
    items.push({
      id: `project:${ws.cwd}`,
      scope: 'projects',
      group: '项目',
      title: ws.name,
      subtitle,
      badge,
      badgeTone,
      current: isCurrent,
      featured: true,
      featuredLimitGroup: 'projects',
      featuredOrder: 50,
      iconKey: 'project',
      keywords: [ws.cwd, parentHint, '项目', '工作区', 'project', 'workspace'].filter(Boolean),
      select: () => onOpenProject(ws.cwd),
    });
  }

  for (const entry of spaceEntries) {
    items.push({
      ...entry,
      scope: 'spaces',
      featuredLimitGroup: entry.featuredLimitGroup ?? 'spaces',
      featuredOrder: entry.featuredOrder ?? 60,
    });
  }

  for (const cap of capabilities) {
    items.push({
      id: `cap:${cap.tab}:${cap.pageId}`,
      scope: 'spaces',
      group: `能力中心 · ${cap.groupLabel}`,
      title: cap.label,
      subtitle: `能力中心 · ${cap.groupLabel}`,
      current: cap.active,
      iconKey: cap.iconKey,
      keywords: [...cap.keywords, cap.groupLabel, '能力中心', 'capabilities'],
      select: cap.select,
    });
  }

  for (const draft of scratchDrafts.slice(0, 12)) {
    const title = draft.title?.trim() || '未命名草稿';
    items.push({
      id: `scratch:${draft.id}`,
      scope: 'spaces',
      group: '临时对话历史',
      title,
      subtitle: '临时对话草稿',
      current: draft.active,
      iconKey: 'scratch-history',
      keywords: [title, '临时对话', '草稿', 'scratchpad', 'temporary'],
      select: draft.select,
    });
  }

  for (const page of settings) {
    items.push({
      id: `settings:${page.id}`,
      scope: 'settings',
      group: `系统设置 · ${page.group}`,
      title: page.label,
      subtitle: `设置 · ${page.group}`,
      current: page.active,
      iconKey: `settings:${page.id}`,
      keywords: [...page.keywords, page.group, '设置', '系统设置', 'settings', page.id],
      select: page.select,
    });
  }

  return items;
}

export function tokenizePaletteQuery(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function scoreItem(item: PaletteItem, tokens: readonly string[]): number {
  const title = item.title.toLowerCase();
  const subtitle = (item.subtitle || '').toLowerCase();
  const group = item.group.toLowerCase();
  const seq = item.seqNo != null ? `#${item.seqNo}` : '';
  const keywords = (item.keywords || []).map(k => k.toLowerCase());
  const fullQuery = tokens.join(' ');

  let score = 0;
  for (const token of tokens) {
    let tokenScore = 0;
    if (title === token) tokenScore = Math.max(tokenScore, 130);
    else if (title.startsWith(token)) tokenScore = Math.max(tokenScore, 92);
    else if (title.includes(token)) tokenScore = Math.max(tokenScore, 64);

    if (seq && (seq === token || String(item.seqNo) === token)) {
      tokenScore = Math.max(tokenScore, 84);
    }

    if (subtitle.startsWith(token)) tokenScore = Math.max(tokenScore, 44);
    else if (subtitle.includes(token)) tokenScore = Math.max(tokenScore, 34);

    if (group.includes(token)) tokenScore = Math.max(tokenScore, 26);

    for (const kw of keywords) {
      if (kw === token) tokenScore = Math.max(tokenScore, 54);
      else if (kw.startsWith(token)) tokenScore = Math.max(tokenScore, 40);
      else if (kw.includes(token)) tokenScore = Math.max(tokenScore, 24);
    }

    if (tokenScore === 0) return -1;
    score += tokenScore;
  }

  if (tokens.length > 1) {
    if (title === fullQuery) score += 80;
    else if (title.startsWith(fullQuery)) score += 40;
    else if (title.includes(fullQuery)) score += 20;
  }

  if (item.featured) score += 6;
  if (item.boardState === 'needs_you') score += 8;
  else if (item.boardState === 'running') score += 5;

  return score;
}

export function filterCommandPaletteItems(
  items: readonly PaletteItem[],
  query: string,
  scope: PaletteScope = 'all',
): PaletteItem[] {
  const tokens = tokenizePaletteQuery(query);

  if (tokens.length === 0) {
    if (scope !== 'all') {
      return items.filter(item => item.scope === scope && !item.searchOnly);
    }
    const counts: Record<string, number> = {};
    const picked: PaletteItem[] = [];
    const sortedFeatured = items
      .filter(item => item.featured && !item.searchOnly)
      .sort((a, b) => (a.featuredOrder ?? 99) - (b.featuredOrder ?? 99));

    for (const item of sortedFeatured) {
      const bucket = item.featuredLimitGroup;
      if (bucket) {
        const limit = FEATURED_GROUP_LIMITS[bucket];
        const used = counts[bucket] ?? 0;
        if (used >= limit) continue;
        counts[bucket] = used + 1;
      }
      picked.push(item);
    }
    return picked;
  }

  const scored: { item: PaletteItem; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    if (scope !== 'all' && item.scope !== scope) return;
    const score = scoreItem(item, tokens);
    if (score >= 0) scored.push({ item, score, index });
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const scopeDiff = SCOPE_BASE_ORDER[a.item.scope] - SCOPE_BASE_ORDER[b.item.scope];
    if (scopeDiff !== 0) return scopeDiff;
    return a.index - b.index;
  });

  return scored.map(entry => entry.item);
}

export function countPaletteScopes(
  items: readonly PaletteItem[],
  query: string,
): Record<PaletteScope, number> {
  const tokens = tokenizePaletteQuery(query);
  const counts: Record<PaletteScope, number> = {
    all: 0,
    boards: 0,
    projects: 0,
    actions: 0,
    spaces: 0,
    settings: 0,
  };

  if (tokens.length === 0) {
    for (const item of items) {
      if (item.searchOnly) continue;
      counts[item.scope] += 1;
      counts.all += 1;
    }
    return counts;
  }

  for (const item of items) {
    if (scoreItem(item, tokens) >= 0) {
      counts[item.scope] += 1;
      counts.all += 1;
    }
  }
  return counts;
}

export type PaletteGroup = {
  label: string;
  items: { item: PaletteItem; flatIndex: number }[];
};

/** Preserve flat keyboard order while grouping adjacent or matching-category items cleanly. */
export function groupPaletteResults(items: readonly PaletteItem[], preserveOrder: boolean): {
  groups: PaletteGroup[];
  flat: PaletteItem[];
} {
  if (preserveOrder) {
    const groups: PaletteGroup[] = [];
    const byLabel = new Map<string, PaletteItem[]>();
    for (const item of items) {
      const list = byLabel.get(item.group) ?? [];
      if (list.length === 0) byLabel.set(item.group, list);
      list.push(item);
    }
    const flat: PaletteItem[] = [];
    for (const [label, list] of byLabel) {
      const entries = list.map(item => {
        const flatIndex = flat.length;
        flat.push(item);
        return { item, flatIndex };
      });
      groups.push({ label, items: entries });
    }
    return { groups, flat };
  }

  // Search mode: keep relevance order inside scope buckets so top hit stays first.
  const groups: PaletteGroup[] = [];
  const byLabel = new Map<string, PaletteItem[]>();
  for (const item of items) {
    const label = item.group.startsWith('系统设置 ·') ? '系统设置' : item.group.startsWith('能力中心 ·') ? '能力中心' : item.group;
    const list = byLabel.get(label) ?? [];
    if (list.length === 0) byLabel.set(label, list);
    list.push(item);
  }
  const flat: PaletteItem[] = [];
  for (const [label, list] of byLabel) {
    const entries = list.map(item => {
      const flatIndex = flat.length;
      flat.push(item);
      return { item, flatIndex };
    });
    groups.push({ label, items: entries });
  }
  return { groups, flat };
}

export type HighlightSegment = { text: string; match: boolean };

export function splitMatchSegments(text: string, query: string): HighlightSegment[] {
  const tokens = tokenizePaletteQuery(query);
  if (!text || tokens.length === 0) return [{ text, match: false }];

  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const token of tokens) {
    let pos = 0;
    while (pos < lower.length) {
      const idx = lower.indexOf(token, pos);
      if (idx < 0) break;
      ranges.push([idx, idx + token.length]);
      pos = idx + token.length;
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}
