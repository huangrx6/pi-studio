import { ArrowUpCircle, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Accordion } from '../../shared/ui/Accordion';
import { PageLoading } from '../../shared/ui/PageLoading';
import { LoadingIndicator } from '../../shared/ui/LoadingState';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { PluginPreview, extractPluginCapabilityLabels } from './PluginPreview';
import { Select } from '../../shared/ui/Select';
import type { PluginMarketItem, PluginMarketSnapshot, StudioPluginSummary } from '../../types/global';
import { getPluginVersionRelation, matchesPluginQuery, pluginCatalogEntries, pluginCategoryLabel, type PluginCatalogEntry } from './plugin-catalog';

type InstallFilter = 'all' | 'installed' | 'updatable' | 'available';

type CardActions = {
  busy: boolean;
  preparingId: string;
  catalogUnavailable: boolean;
  openablePanels?: ReadonlyMap<string, string>;
  onOpenApp?: (panelId: string) => void;
  onOpen: (entry: PluginCatalogEntry, section?: 'overview' | 'resources') => void;
  onInstall: (item: PluginMarketItem, origin: HTMLButtonElement) => void;
  onToggle: (plugin: StudioPluginSummary) => void;
};

function PluginPackageCard({
  entry,
  busy,
  preparingId,
  catalogUnavailable,
  openablePanels,
  onOpenApp,
  onOpen,
  onInstall,
  onToggle,
}: CardActions & { entry: PluginCatalogEntry }) {
  const { item, installed } = entry;
  const listing = 'sourceId' in item ? item : undefined;
  const preparing = preparingId === item.id;
  const description = listing?.summary || item.description || installed?.description;
  const panel = installed?.enabled && openablePanels?.get(item.id);
  const versionRelation = getPluginVersionRelation(installed?.version, listing?.latestVersion);
  const update = Boolean(listing && installed && versionRelation === 'update');
  const status = update ? '有新版本' : installed ? (installed.enabled ? '已启用' : '已停用') : '';
  const statusState = update ? 'update' : installed ? (installed.enabled ? 'enabled' : 'disabled') : 'available';
  const categoryLabel = pluginCategoryLabel(item.category);
  const footerMeta = [categoryLabel || item.publisher || listing?.sourceName, status].filter(Boolean).join(' · ');
  const meta = [status, item.publisher || listing?.sourceName, categoryLabel,
    ...extractPluginCapabilityLabels(item)].filter(Boolean).join(' · ');

  let label = '查看能力';
  let action = (_origin: HTMLButtonElement) => onOpen(entry, 'resources');
  if (!installed && listing) {
    label = '安装';
    action = origin => onInstall(listing, origin);
  } else if (update && listing) {
    label = '更新';
    action = origin => onInstall(listing, origin);
  } else if (installed && !installed.enabled) {
    label = '启用';
    action = () => onToggle(installed);
  } else if (panel && onOpenApp) {
    label = '打开';
    action = () => onOpenApp(panel);
  }

  return (
    <li className="plugin-package-card" data-state={statusState}>
      <div className="plugin-card-stage">
        <PluginPreview item={item} />
      </div>

      <div className="plugin-card-body">
        <div className="plugin-card-copy">
          <h2>
            <button
              type="button"
              className="plugin-card-open"
              aria-label={`查看插件 ${item.name}`}
              aria-haspopup="dialog"
              aria-description={meta}
              title={[item.name, meta].filter(Boolean).join(' · ')}
              disabled={busy}
              onClick={() => onOpen(entry)}
            >
              {item.name}
            </button>
          </h2>
          {description && <p className="plugin-card-description">{description}</p>}
        </div>
        <div className="plugin-card-footer">
          <div className="plugin-card-meta">
            {status && <span className={`plugin-card-dot is-${statusState}`} aria-hidden="true" />}
            <span>{footerMeta || '插件'}</span>
          </div>
          <div className="plugin-card-actions">
            {update && panel && onOpenApp && (
              <button type="button" aria-label={`打开 ${item.name}`} disabled={busy} onClick={() => onOpenApp(panel)}>
                打开
              </button>
            )}
            <button
              type="button"
              className={!installed || update ? 'is-primary' : undefined}
              aria-label={`${label} ${item.name}`}
              disabled={busy || ((!installed || update) && catalogUnavailable)}
              aria-busy={preparing || undefined}
              onClick={event => action(event.currentTarget)}
            >
              {preparing ? <LoadingIndicator /> : update ? <ArrowUpCircle aria-hidden="true" /> : null}
              {label}
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

export function PluginCatalog({ plugins, catalog, loading, error, showStatusFilter = false, ...actions }: CardActions & {
  plugins: readonly StudioPluginSummary[];
  catalog?: PluginMarketSnapshot;
  loading: boolean;
  error: string;
  showStatusFilter?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [source, setSource] = useState('');
  const [category, setCategory] = useState('');
  const [installFilter, setInstallFilter] = useState<InstallFilter>('all');
  const sources = catalog?.sources.filter(item => item.enabled) ?? [];
  const selectedSource = sources.some(item => item.id === source) ? source : '';
  const directory = selectedSource ? catalog?.catalogs.find(item => item.source.id === selectedSource) : undefined;
  const listings = selectedSource ? directory?.plugins : catalog?.plugins;
  const entries = useMemo(() => pluginCatalogEntries(listings ?? [], plugins, !selectedSource), [listings, plugins, selectedSource]);
  const installedCount = useMemo(() => entries.filter(entry => Boolean(entry.installed)).length, [entries]);
  const updatableCount = useMemo(() => entries.filter(entry => {
    const listing = 'sourceId' in entry.item ? entry.item : undefined;
    return Boolean(listing && entry.installed && getPluginVersionRelation(entry.installed.version, listing.latestVersion) === 'update');
  }).length, [entries]);
  const availableCount = entries.length - installedCount;
  const categories = [...new Set(entries.map(({ item }) => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const selectedCategory = categories.includes(category) ? category : '';
  const normalizedQuery = query.trim().toLowerCase();
  const visible = entries.filter(entry => {
    if (showStatusFilter && installFilter === 'installed' && !entry.installed) return false;
    if (showStatusFilter && installFilter === 'updatable') {
      const listing = 'sourceId' in entry.item ? entry.item : undefined;
      if (!listing || !entry.installed || getPluginVersionRelation(entry.installed.version, listing.latestVersion) !== 'update') return false;
    }
    if (showStatusFilter && installFilter === 'available' && entry.installed) return false;
    return (!selectedCategory || entry.item.category === selectedCategory) && matchesPluginQuery(entry, normalizedQuery);
  });
  const filtered = Boolean(normalizedQuery || selectedCategory || selectedSource || (showStatusFilter && installFilter !== 'all'));
  const sourceErrors = catalog?.errors ?? [];
  const showingLastCatalog = catalog?.catalogs.some(item => item.error && item.plugins.length > 0);
  const unreadable = Boolean(directory?.error || (!selectedSource && sourceErrors.length && !listings?.length));
  const installedIsEmpty = showStatusFilter && installFilter === 'installed' && !installedCount && !normalizedQuery && !selectedCategory && !selectedSource;

  return (
    <section className="plugin-catalog" aria-label="插件目录">
      {loading && !entries.length ? <div className="plugin-catalog-filters-placeholder" aria-hidden="true" /> : (
        <div className="plugin-catalog-filters" role="group" aria-label="目录筛选">
          {showStatusFilter && (
            <div className="plugin-status-tabs" role="tablist" aria-label="安装状态筛选">
              {([
                ['all', `全部 ${entries.length}`],
                ['installed', `已安装 ${installedCount}`],
                ['updatable', `可更新 ${updatableCount}`],
                ['available', `未安装 ${availableCount}`],
              ] as const).filter(([key]) => {
                if (key === 'available') return availableCount > 0 || installFilter === key;
                if (key === 'updatable') return updatableCount > 0 || installFilter === key;
                return true;
              }).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={installFilter === key}
                  className={`plugin-status-tab${installFilter === key ? ' is-active' : ''}${key === 'updatable' ? ' is-updatable' : ''}`}
                  onClick={() => setInstallFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <label className="plugin-catalog-search">
            <Search aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索插件"
              placeholder="搜索插件或能力…"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
          </label>
          {sources.length > 1 && <Select label="按来源筛选" value={selectedSource} options={[
            { value: '', label: '全部来源' }, ...sources.map(item => ({ value: item.id, label: item.name })),
          ]} onChange={value => { setSource(value); setCategory(''); }} />}
          {categories.length > 1 && <Select label="按分类筛选" value={selectedCategory} options={[
            { value: '', label: '全部分类' }, ...categories.map(value => ({ value, label: pluginCategoryLabel(value) })),
          ]} onChange={setCategory} />}
          {!showStatusFilter && entries.length > 0 && (
            <span className="plugin-catalog-count">
              {filtered ? `${visible.length} / ${entries.length}` : `${entries.length} 个插件`}
            </span>
          )}
        </div>
      )}

      {error && <p className="settings-error" role="alert">插件目录读取失败：{error}</p>}
      {loading && !visible.length && <PageLoading>正在读取插件目录…</PageLoading>}

      {visible.length > 0 ? (
        <ul className="plugin-card-grid" aria-label="插件卡片">
          {visible.map(entry => <PluginPackageCard key={entry.item.id} entry={entry} {...actions} />)}
        </ul>
      ) : !loading && !error && (
        filtered ? (
          <SettingsEmptyState
            role="status"
            scene="plugins"
            title={installedIsEmpty ? '从目录或本地安装插件' : '暂无匹配插件'}
            description={installedIsEmpty ? '可在「全部」中浏览插件，也可以从本地安装。' : '可调整上方筛选或搜索条件。'}
          />
        ) : (
          <SettingsEmptyState scene="plugins" role="status" heading="h2"
            title={unreadable ? '无法读取插件目录' : '目录为空，可从本地安装插件包'}
            description={unreadable ? '请刷新目录或检查插件源地址。' : undefined}
          />
        )
      )}

      {sourceErrors.length > 0 && <Accordion className="plugin-catalog-errors"
        summary={showingLastCatalog ? '来源刷新失败，已显示上次的目录' : '查看来源读取错误'} badge={sourceErrors.length}>
        <ul>{sourceErrors.map(item => <li key={item.sourceId}>
          <strong>{sources.find(source => source.id === item.sourceId)?.name || item.sourceId}</strong><span>{item.message}</span>
        </li>)}</ul>
      </Accordion>}
    </section>
  );
}
