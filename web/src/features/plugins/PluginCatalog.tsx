import { ArrowUpRight, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Accordion } from '../../shared/ui/Accordion';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { SearchEmptyArt } from '../../shell/session/SessionEmptyArt';
import { PluginPreview, extractPluginCapabilityLabels } from './PluginPreview';
import { PluginHeroSculpture } from './PluginStage';
import { Select } from '../../shared/ui/Select';
import type { PluginMarketItem, PluginMarketSnapshot, StudioPluginSummary } from '../../types/global';
import { matchesPluginQuery, pluginCatalogEntries, type PluginCatalogEntry } from './plugin-catalog';

type InstallFilter = 'all' | 'installed' | 'available';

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
  const update = listing && installed && installed.version !== listing.latestVersion;
  const status = update ? '有新版本' : installed ? (installed.enabled ? '已启用' : '已停用') : '';
  const statusState = update ? 'update' : installed ? (installed.enabled ? 'enabled' : 'disabled') : 'available';
  const versionText = installed?.version || listing?.latestVersion || '';
  const sourceText = item.publisher || listing?.sourceName || '本地安装';
  const capabilities = extractPluginCapabilityLabels(item);
  const capabilitySummary = capabilities.length ? capabilities.slice(0, 2).join(' · ') : '插件包';

  let label = '查看能力';
  let primaryCta = false;
  let action = (_origin: HTMLButtonElement) => onOpen(entry, 'resources');
  if (!installed && listing) {
    label = '安装';
    primaryCta = true;
    action = origin => onInstall(listing, origin);
  } else if (installed && !installed.enabled) {
    label = '启用';
    primaryCta = true;
    action = () => onToggle(installed);
  } else if (panel && onOpenApp) {
    label = '打开';
    primaryCta = true;
    action = () => onOpenApp(panel);
  }

  return (
    <li className="plugin-package-card" data-state={statusState}>
      <div className="plugin-card-stage">
        <PluginPreview item={item} />
        <div className="plugin-card-stage-overlay" aria-hidden="true">
          {item.category ? (
            <span className="plugin-card-category-chip">{item.category}</span>
          ) : <span />}
          {status && (
            <span className="plugin-card-status-chip" data-state={statusState}>
              <i className="plugin-card-status-dot" />
              <span>{status}</span>
            </span>
          )}
        </div>
      </div>

      <div className="plugin-card-body">
        <div className="plugin-card-title-row">
          <h2>
            <button
              type="button"
              className="plugin-card-open"
              aria-label={`查看插件 ${item.name}`}
              disabled={busy}
              onClick={() => onOpen(entry)}
            >
              {item.name}
            </button>
          </h2>
          <span className="plugin-card-jump" aria-hidden="true">
            <ArrowUpRight />
          </span>
        </div>
        {description && <p className="plugin-card-description">{description}</p>}
      </div>

      <dl className="plugin-card-specs" aria-label="插件规格">
        <div>
          <dt>能力构成</dt>
          <dd title={capabilities.join(' · ') || capabilitySummary}>{capabilitySummary}</dd>
        </div>
        <div>
          <dt>版本</dt>
          <dd className="is-mono">{versionText ? `v${versionText}` : '—'}</dd>
        </div>
        <div>
          <dt>来源</dt>
          <dd title={sourceText}>{sourceText}</dd>
        </div>
      </dl>

      <div className="plugin-card-footer">
        <small className="plugin-card-meta" data-state={statusState}>
          <i className="plugin-card-status-dot" aria-hidden="true" />
          <span>{status || (listing ? '可安装' : '本地插件')}</span>
        </small>
        <button
          type="button"
          className={primaryCta ? 'plugin-card-primary-btn' : 'settings-outline'}
          aria-label={`${label} ${item.name}`}
          disabled={busy || (!installed && catalogUnavailable)}
          aria-busy={preparing || undefined}
          onClick={event => action(event.currentTarget)}
        >
          {preparing ? <LoadingIndicator /> : null}
          {label}
        </button>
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
  const availableCount = entries.length - installedCount;
  const categories = [...new Set(entries.map(({ item }) => item.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const selectedCategory = categories.includes(category) ? category : '';
  const normalizedQuery = query.trim().toLowerCase();
  const visible = entries.filter(entry => {
    if (showStatusFilter && installFilter === 'installed' && !entry.installed) return false;
    if (showStatusFilter && installFilter === 'available' && entry.installed) return false;
    return (!selectedCategory || entry.item.category === selectedCategory) && matchesPluginQuery(entry, normalizedQuery);
  });
  const filtered = Boolean(normalizedQuery || selectedCategory || selectedSource || (showStatusFilter && installFilter !== 'all'));
  const sourceErrors = catalog?.errors ?? [];
  const showingLastCatalog = catalog?.catalogs.some(item => item.error && item.plugins.length > 0);
  const unreadable = Boolean(directory?.error || (!selectedSource && sourceErrors.length && !listings?.length));

  return (
    <section className="plugin-catalog" aria-label="插件目录">
      <div className="plugin-catalog-filters" role="group" aria-label="目录筛选">
        {showStatusFilter && (
          <div className="plugin-status-tabs" role="tablist" aria-label="安装状态筛选">
            {([
              ['all', `全部 ${entries.length}`],
              ['installed', `已安装 ${installedCount}`],
              ['available', `未安装 ${availableCount}`],
            ] as const).filter(([key]) => key !== 'available' || availableCount > 0 || installFilter === key).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={installFilter === key}
                className={`plugin-status-tab${installFilter === key ? ' is-active' : ''}`}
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
            placeholder="搜索插件名称、能力或关键词…"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        </label>
        {sources.length > 1 && <Select label="按来源筛选" value={selectedSource} options={[
          { value: '', label: '全部来源' }, ...sources.map(item => ({ value: item.id, label: item.name })),
        ]} onChange={value => { setSource(value); setCategory(''); }} />}
        {categories.length > 1 && <Select label="按分类筛选" value={selectedCategory} options={[
          { value: '', label: '全部分类' }, ...categories.map(value => ({ value, label: value })),
        ]} onChange={setCategory} />}
        {!showStatusFilter && entries.length > 0 && (
          <span className="plugin-catalog-count">
            {filtered ? `${visible.length} / ${entries.length}` : `${entries.length} 个插件`}
          </span>
        )}
      </div>

      {error && <p className="settings-error" role="alert">插件目录读取失败：{error}</p>}
      {loading && !catalog && <div className="settings-loading-card"><LoadingState variant="section">正在读取插件目录…</LoadingState></div>}

      {visible.length > 0 ? (
        <ul className="plugin-card-grid" aria-label="插件卡片">
          {visible.map(entry => <PluginPackageCard key={entry.item.id} entry={entry} {...actions} />)}
        </ul>
      ) : !loading && !error && (
        filtered ? (
          <SettingsEmptyState
            role="status"
            visual={<SearchEmptyArt />}
            title="暂无匹配插件"
            description="可调整上方筛选或搜索条件。"
          />
        ) : (
          <div className="plg-empty-stage" role="status">
            <PluginHeroSculpture section="plugins" />
            <h3>{unreadable ? '插件源暂不可读' : '暂无可用插件'}</h3>
            <p>
              {unreadable
                ? '可在插件源中检查地址或刷新重试，也可以直接从本地目录或插件包安装。'
                : '通过插件包一站式引入独立工作台面板、MCP 工具服务、指令技能与原生扩展。'}
            </p>
          </div>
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
