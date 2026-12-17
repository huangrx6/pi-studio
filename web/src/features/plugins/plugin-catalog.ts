import type { PluginMarketItem, StudioPluginSummary } from '../../types/global';

export type PluginCatalogEntry = {
  item: PluginMarketItem | StudioPluginSummary;
  installed?: StudioPluginSummary;
};

export type PluginVersionRelation = 'update' | 'ahead' | 'latest' | 'none';

function parseSemverParts(version: string) {
  const clean = version.trim().replace(/^v/i, '');
  const [core, prerelease = ''] = clean.split('-', 2);
  const nums = core.split('.').map(part => {
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
  while (nums.length < 3) nums.push(0);
  return { nums, prerelease };
}

export function comparePluginVersions(a: string, b: string): number {
  if (a.trim() === b.trim()) return 0;
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa.nums[i] ?? 0) - (pb.nums[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

export function getPluginVersionRelation(installedVersion?: string | null, latestVersion?: string | null): PluginVersionRelation {
  if (!installedVersion || !latestVersion) return 'none';
  const cmp = comparePluginVersions(latestVersion, installedVersion);
  if (cmp > 0) return 'update';
  if (cmp < 0) return 'ahead';
  return 'latest';
}

export function formatPluginTimestamp(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${year}/${month}/${day} ${hour}:${minute}`;
}

/** A source filter selects that source's version. The full directory also includes local-only installs. */
export function pluginCatalogEntries(listings: readonly PluginMarketItem[], installed: readonly StudioPluginSummary[], includeLocal: boolean) {
  const installs = new Map(installed.map(plugin => [plugin.id, plugin]));
  const byId = new Map<string, PluginCatalogEntry>();
  for (const item of listings) {
    if (!byId.has(item.id)) byId.set(item.id, { item, installed: installs.get(item.id) });
  }
  if (includeLocal) {
    for (const item of installed) {
      if (!byId.has(item.id)) byId.set(item.id, { item, installed: item });
    }
  }
  return [...byId.values()].sort((a, b) => a.item.name.localeCompare(b.item.name, 'zh-CN') || a.item.id.localeCompare(b.item.id));
}

const categoryLabels = new Map([
  ['productivity', '效率工具'],
  ['utilities', '实用工具'],
  ['development', '开发工具'],
  ['design', '设计'],
  ['automation', '自动化'],
]);

export function pluginCategoryLabel(category: string) {
  return categoryLabels.get(category?.toLowerCase()) ?? category;
}

export function matchesPluginQuery({ item, installed }: PluginCatalogEntry, query: string) {
  if (!query) return true;
  const listing = 'sourceId' in item ? item : undefined;
  return [
    item.id, item.name, item.publisher, item.description, item.category, pluginCategoryLabel(item.category),
    listing?.summary, listing?.sourceName, ...(listing?.keywords ?? []),
    ...(listing?.provides.mcpNames ?? []), ...(listing?.provides.skillNames ?? []), ...(listing?.provides.cliNames ?? []),
    installed?.name, installed?.publisher, installed?.description, installed?.category,
    ...(installed?.provides.mcp ?? []).map(server => server.name),
    ...(installed?.provides.skills ?? []).flatMap(skill => [skill.name, skill.path]),
    ...(installed?.provides.cli ?? []).flatMap(cli => [cli.id, cli.name]),
    ...(installed?.provides.extension?.tools ?? []),
  ].join('\n').toLowerCase().includes(query);
}
