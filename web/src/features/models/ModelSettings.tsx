import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Ellipsis,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../shared/ui/ActionMenu';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { ModelEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
import { SettingsTabs } from '../../shared/settings/SettingsTabs';
import { Select } from '../../shared/ui/Select';
import { tokenLabel } from '../../shared/lib/token-units';
import { ProviderIcon } from './ProviderIcon';
import { ModelPricingPanel } from './ModelPricingPanel';
import { ProviderInlineSettings } from './ProviderInlineSettings';
import { formatCompactRateGlance, reasoningLevelPills } from './model-pricing-presentation';
import { apiSpecShortLabel, isLocalProviderBaseUrl } from './provider-presets';
import { thinkingLabels, type ModelOption, type ThinkingLevel } from '../../types/model-types';
import type { UsageCurrency } from '../../types/usage-types';
import { discoverySelection, MODEL_CATALOG_PAGE_SIZE, modelCatalogPage } from './model-settings-catalog.ts';
import type {
  ModelProvider,
  ModelSettingsActions,
  ModelSettingsProps,
  ProviderCatalogState,
  ProviderDiscoveryState,
  ProviderModelInfo,
} from './model-settings-types';
import './styles/model-settings.css';

export type { ModelSettingsActions, ModelSettingsProps } from './model-settings-types';

type CatalogFilter = 'all' | 'enabled';
type ProviderSubTab = 'models' | 'connection' | 'quota';
type RailSelection = 'enabled' | 'pricing' | string;

function providerStatusMeta(provider: ModelProvider) {
  const enabled = provider.enabled !== false;
  const isLocal = provider.billingMode === 'free' || isLocalProviderBaseUrl(provider.baseUrl);
  const needsAuth = provider.authConfigured === false && !isLocal;
  const label = !enabled
    ? '已停用'
    : needsAuth
      ? '未配置凭据'
      : isLocal && provider.authConfigured === false
        ? '本地就绪'
        : provider.mode === 'oauth'
          ? 'OAuth'
          : provider.mode === 'env'
            ? (provider.envAvailable ? '环境变量' : '环境变量未设置')
            : 'API Key';
  const tone = !enabled ? 'off' : needsAuth || (provider.mode === 'env' && !provider.envAvailable) ? 'warn' : 'ready';
  return { enabled, needsAuth, isLocal, label, tone };
}

function providerBillingShortBadge(provider: ModelProvider): string | null {
  if (provider.billingMode === 'plan') return '套餐制';
  if (provider.billingMode === 'free') return '免费 / 本地';
  if (provider.pricingMultiplier && provider.pricingMultiplier !== 1) return `倍率 ×${provider.pricingMultiplier}`;
  if (provider.pricingCurrency === 'CNY') return 'CNY';
  return null;
}

function reasoningSummary(levels: string[]): string | null {
  if (!levels.length) return null;
  if (levels.length === 1) return `思考 ${levels[0]}`;
  return `思考 ${levels[0]}–${levels[levels.length - 1]}`;
}

function ModelCapabilityPills({ item }: {
  item: Pick<ModelOption, 'contextWindow' | 'maxTokens' | 'supportsImages' | 'reasoning' | 'thinkingLevels'>;
}) {
  const levels = item.reasoning ? reasoningLevelPills(item.thinkingLevels) : [];
  const reasoningText = reasoningSummary(levels);
  const hasSpecs = Boolean(item.contextWindow || item.maxTokens || item.supportsImages || reasoningText);
  if (!hasSpecs) return null;
  return (
    <div className="model-capability-meta">
      {item.contextWindow && (
        <span title={`${item.contextWindow.toLocaleString()} tokens 上下文`}>
          {tokenLabel(item.contextWindow)} 上下文
        </span>
      )}
      {item.maxTokens && (
        <span title={`${item.maxTokens.toLocaleString()} tokens 最大输出`}>
          {tokenLabel(item.maxTokens)} 输出
        </span>
      )}
      {reasoningText && (
        <span title={`支持思考强度：${levels.join(' / ')}`}>
          {reasoningText}
        </span>
      )}
      {item.supportsImages && <span>图片</span>}
    </div>
  );
}

function ProviderDiscovery({ provider, catalog, discovery, busy, recoveryPending, actions }: {
  provider: ModelProvider;
  catalog: ProviderModelInfo[];
  discovery: ProviderDiscoveryState;
  busy: boolean;
  recoveryPending: boolean;
  actions: ModelSettingsActions;
}) {
  const selectionDisabled = busy || recoveryPending || Boolean(discovery.importing);
  const selection = useMemo(
    () => discoverySelection(discovery.models || [], catalog, discovery.selected || []),
    [discovery.models, discovery.selected, catalog],
  );
  return <div className={`provider-discovery-panel ${discovery.error ? 'is-error' : ''}`}>
    <div className="provider-discovery-head">
      <div>{discovery.loading ? <LoadingState>正在读取模型列表…</LoadingState>
        : <strong role="status">{discovery.error ? '模型发现失败' : `发现 ${discovery.models?.length || 0} 个模型`}</strong>}
        {discovery.endpoint && <code title={discovery.endpoint}>{discovery.endpoint}</code>}
        {discovery.error && <p role="alert">{discovery.error}</p>}
      </div>
      <button type="button" className="icon-button" aria-label="关闭模型发现结果" title="关闭" disabled={discovery.importing} onClick={() => actions.onDismissDiscovery(provider.id)}><X /></button>
    </div>
    {!discovery.loading && !discovery.error && (discovery.models?.length ? <>
      <div className="provider-discovery-toolbar">
        <span>已选 {selection.selectedMissing.length} 个未添加模型</span>
        <button type="button" className="settings-text-button" disabled={!selection.missing.length || selectionDisabled}
          onClick={() => actions.onDiscoverySelection(provider.id, selection.allMissingSelected ? [] : selection.missing.map((item) => item.id))}>
          {selection.allMissingSelected ? '清空选择' : '全选未添加'}
        </button>
      </div>
      <div className="provider-discovery-list" role="group" aria-label={`${provider.name} 可添加模型`}>
        {(discovery.models || []).map((item) => {
          const added = selection.addedIds.has(item.id);
          const checked = added || selection.selectedIds.has(item.id);
          return <label className={`provider-discovery-option ${added ? 'is-added' : ''}`} key={item.id}>
            <input type="checkbox" checked={checked} disabled={added || selectionDisabled} aria-label={`${added ? '已添加模型' : '选择模型'} ${item.name}`}
              onChange={(event) => actions.onDiscoverySelection(provider.id, event.target.checked ? [...new Set([...(discovery.selected || []), item.id])] : (discovery.selected || []).filter((id) => id !== item.id))} />
            <span><strong>{item.name}</strong>{item.id.toLowerCase() !== item.name.toLowerCase() && <code>{item.id}</code>}</span>
            {added && <small>已添加</small>}
          </label>;
        })}
      </div>
      <div className="provider-discovery-footer">
        <span>{selection.missing.length ? `${selection.missing.length} 个尚未添加` : '接口返回的模型均已添加'}</span>
        <button type="button" className="settings-save" disabled={!selection.selectedMissing.length || selectionDisabled}
          onClick={() => actions.onImportModels(provider.id, selection.selectedMissing)}>
          {discovery.importing && <LoadingIndicator />}
          {discovery.importing ? '正在添加…' : selection.selectedMissing.length ? `添加所选 ${selection.selectedMissing.length} 个` : '请选择模型'}
        </button>
      </div>
    </> : <p className="model-settings-empty">接口返回了空列表。</p>)}
  </div>;
}

function EnabledModelsPanel({
  enabledModels,
  modelById,
  providersById,
  defaultModelRef,
  view,
  busy,
  defaultModelBusy,
  actions,
  onSelectProvider,
  onOpenPricing,
}: {
  enabledModels: string[];
  modelById: Map<string, ModelOption>;
  providersById: Map<string, ModelProvider>;
  defaultModelRef: string;
  view: 'all' | 'provider';
  busy: boolean;
  defaultModelBusy: boolean;
  actions: ModelSettingsActions;
  onSelectProvider: (providerId: string) => void;
  onOpenPricing: (modelRef?: string) => void;
}) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();

  const matches = useMemo(() => {
    const list = enabledModels.map((id) => {
      const model = modelById.get(id);
      const providerId = model?.provider || id.split('/')[0] || '';
      const provider = providersById.get(providerId);
      return {
        id,
        model,
        name: model?.name || id,
        providerId,
        providerName: provider?.name || model?.providerName || providerId,
        providerIcon: provider?.icon,
      };
    }).filter((item) => !needle || `${item.name} ${item.id} ${item.providerName}`.toLocaleLowerCase().includes(needle));
    return list.sort((a, b) => (
      view === 'provider'
        ? a.providerName.localeCompare(b.providerName) || a.providerId.localeCompare(b.providerId)
        : 0
    ) || Number(b.id === defaultModelRef) - Number(a.id === defaultModelRef) || a.name.localeCompare(b.name));
  }, [enabledModels, modelById, providersById, needle, view, defaultModelRef]);

  const showSearch = enabledModels.length > 5 || Boolean(query);
  const distinctProviders = useMemo(() => {
    const ids = new Set<string>();
    for (const id of enabledModels) {
      const pid = modelById.get(id)?.provider || id.split('/')[0];
      if (pid) ids.add(pid);
    }
    return ids.size;
  }, [enabledModels, modelById]);
  const showToolbar = showSearch || distinctProviders > 1 || view === 'provider';

  return (
    <section className="settings-preference-card model-stage" aria-label="全部已启用模型">
      <div className="model-stage-body">
        {showToolbar && (
          <div className="model-stage-toolbar">
            {showSearch ? (
              <label className="model-list-search model-stage-search">
                <Search aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索已启用模型"
                  placeholder="搜索模型名称、ID 或来源…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            ) : (
              <span className="model-toolbar-hint">当前可用于对话的模型</span>
            )}
            <div className="settings-segments model-stage-filter" role="group" aria-label="查看方式">
              <button type="button" aria-pressed={view === 'all'} onClick={() => actions.onModelViewChange('all')}>全部</button>
              <button type="button" aria-pressed={view === 'provider'} onClick={() => actions.onModelViewChange('provider')}>按来源分组</button>
            </div>
          </div>
        )}

        <div className="model-stage-list" role="list" aria-label="已启用模型列表">
          {matches.map((item, index) => {
            const isDefault = item.id === defaultModelRef;
            const showGroupHeader = view === 'provider' && matches[index - 1]?.providerId !== item.providerId;
            return (
              <div key={item.id}>
                {showGroupHeader && (
                  <div className="model-enabled-group-head">
                    <button
                      type="button"
                      className="model-enabled-group-link"
                      onClick={() => onSelectProvider(item.providerId)}
                    >
                      <ProviderIcon provider={item.providerId} name={item.providerName} icon={item.providerIcon} size={16} />
                      <span>{item.providerName}</span>
                    </button>
                  </div>
                )}
                <div className="model-stage-row is-enabled" data-enabled-model-id={item.id} role="listitem">
                  <div className={`model-stage-row-copy${view === 'all' ? ' has-provider-icon' : ''}`}>
                    <div className="model-stage-row-title">
                      {view === 'all' && (
                        <ProviderIcon provider={item.providerId} name={item.providerName} icon={item.providerIcon} size={18} />
                      )}
                      <strong title={item.name}>{item.name}</strong>
                      <code title={item.id}>{item.id}</code>
                      {isDefault && <span className="model-default-badge"><Check aria-hidden="true" />默认</span>}
                    </div>
                    {item.model && <ModelCapabilityPills item={item.model} />}
                  </div>
                  <div className="model-stage-row-actions">
                    <div className="model-row-hover-actions">
                      <button
                        type="button"
                        className="settings-text-button"
                        onClick={() => onOpenPricing(item.id)}
                        title="查看或校准此模型单价"
                      >
                        单价
                      </button>
                      {!isDefault && (
                        <button
                          type="button"
                          className="settings-text-button model-set-default-btn"
                          disabled={busy || defaultModelBusy}
                          aria-label={`设 ${item.name} 为默认模型`}
                          onClick={() => actions.onSelectDefaultModel(item.id)}
                        >
                          设为默认
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked
                      className="switch model-row-switch is-on"
                      aria-label={`停用模型 ${item.name}`}
                      disabled={busy}
                      onClick={() => actions.onSetEnabled(enabledModels.filter((id) => id !== item.id))}
                    >
                      <span />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {matches.length === 0 && (
          <p className="model-stage-empty">
            {needle
              ? '没有匹配的已启用模型。'
              : '还没有启用的模型。在「模型来源」中即可获取并启用模型。'}
          </p>
        )}
      </div>
    </section>
  );
}

function ProviderWorkbenchStage({
  provider,
  catalog,
  state,
  discovery,
  query,
  enabledModels,
  defaultModelRef,
  defaultModelBusy,
  busy,
  recoveryPending,
  quotaAvailable,
  displayCurrency,
  fxRate,
  initialSubTab,
  actions,
  onOpenPricingForModel,
}: {
  provider: ModelProvider;
  catalog?: ProviderModelInfo[];
  state?: ProviderCatalogState;
  discovery?: ProviderDiscoveryState;
  query: string;
  enabledModels: string[];
  defaultModelRef: string;
  defaultModelBusy: boolean;
  busy: boolean;
  recoveryPending: boolean;
  quotaAvailable: boolean;
  displayCurrency: UsageCurrency;
  fxRate: number;
  initialSubTab?: ProviderSubTab;
  actions: ModelSettingsActions;
  onOpenPricingForModel: (modelRef: string) => void;
}) {
  const [subTab, setSubTab] = useState<ProviderSubTab>(initialSubTab || 'models');
  const [filter, setFilter] = useState<CatalogFilter>('all');
  const [pagination, setPagination] = useState({ providerId: provider.id, query, filter, limit: MODEL_CATALOG_PAGE_SIZE });
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; x: number; y: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusNewItem = useRef<number | null>(null);

  useEffect(() => {
    setFilter('all');
    setMenu(null);
    setSubTab(initialSubTab || 'models');
  }, [provider.id, initialSubTab]);

  const enabledSet = useMemo(() => new Set(enabledModels), [enabledModels]);
  const enabledCountInCatalog = useMemo(
    () => (catalog ? catalog.filter((item) => enabledSet.has(item.id)).length : 0),
    [catalog, enabledSet],
  );
  const filteredSource = useMemo(() => {
    const items = catalog || [];
    if (filter === 'enabled') return items.filter((item) => enabledSet.has(item.id));
    return items;
  }, [catalog, filter, enabledSet]);

  const limit = pagination.providerId === provider.id && pagination.query === query && pagination.filter === filter
    ? pagination.limit
    : MODEL_CATALOG_PAGE_SIZE;
  const page = useMemo(() => modelCatalogPage(filteredSource, query, limit), [filteredSource, query, limit]);

  useLayoutEffect(() => {
    if (focusNewItem.current === null) return;
    const node = listRef.current?.querySelectorAll<HTMLElement>('[data-model-id]')[focusNewItem.current];
    focusNewItem.current = null;
    node?.querySelector<HTMLButtonElement>('button[role="switch"]')?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [page.items]);

  const { enabled, needsAuth, label: status, tone: statusTone } = providerStatusMeta(provider);
  const billingBadge = providerBillingShortBadge(provider);
  const protocolBadge = apiSpecShortLabel(provider.api);
  const modelTotalCount = catalog ? catalog.length : provider.models;
  const showCatalogToolbar = Boolean((catalog && catalog.length > 5) || query || filter !== 'all');

  const tabs = useMemo(() => {
    const list: Array<{ value: ProviderSubTab; label: string; count?: number; dot?: 'ready' | 'warn' }> = [
      { value: 'models', label: '模型', count: modelTotalCount || undefined },
      { value: 'connection', label: '连接与计费', dot: needsAuth ? 'warn' : undefined },
    ];
    if (quotaAvailable) {
      list.push({ value: 'quota', label: '额度', dot: provider.quotaEnabled ? 'ready' : undefined });
    }
    return list;
  }, [modelTotalCount, provider.quotaEnabled, needsAuth, quotaAvailable]);

  const mediaCandidates = useMemo(
    () => (catalog || []).map((item) => ({ id: item.model, name: item.name })),
    [catalog],
  );

  const overflowItems: MenuAction[] = [
    {
      label: enabled ? '停用来源' : '启用来源',
      disabled: busy || recoveryPending,
      run: () => actions.onToggleProvider(provider, !enabled),
    },
    {
      label: '删除来源',
      destructive: true,
      disabled: busy || recoveryPending,
      run: () => actions.onDeleteProvider(provider),
    },
  ];

  function openMenu(anchor: HTMLButtonElement) {
    const bounds = anchor.getBoundingClientRect();
    setMenu({ anchor, x: bounds.right, y: bounds.bottom + 4 });
  }

  return (
    <section className="settings-preference-card model-stage" aria-label={`管理来源 ${provider.name}`}>
      <header className="model-stage-head">
        <div className="model-stage-identity">
          <span className="model-stage-avatar" aria-hidden="true">
            <ProviderIcon provider={provider.id} name={provider.name} icon={provider.icon} />
          </span>
          <div className="model-stage-copy">
            <div className="model-stage-title-row">
              <h2>{provider.name}</h2>
              <span className="model-source-status" data-tone={statusTone}>{status}</span>
              {billingBadge && <span className="model-stage-media-note">{billingBadge}</span>}
              {Boolean(provider.mediaModelCount) && (
                <span className="model-stage-media-note">{provider.mediaModelCount} 媒体</span>
              )}
            </div>
            <div className="model-stage-meta-line">
              <span>{protocolBadge}</span>
              {provider.baseUrl && (
                <code className="model-stage-env" title={provider.baseUrl}>{provider.baseUrl}</code>
              )}
            </div>
          </div>
        </div>

        <div className="model-stage-head-actions">
          {subTab === 'models' && enabled && (
            <>
              <button
                type="button"
                className="model-ghost-btn"
                title="从模型列表地址或 /models 接口拉取模型"
                disabled={discovery?.loading || discovery?.importing || busy}
                onClick={() => actions.onDiscoverProvider(provider.id)}
              >
                {discovery?.loading ? <LoadingIndicator /> : <RefreshCw aria-hidden="true" />}获取模型
              </button>
              <button
                type="button"
                className="model-ghost-btn"
                disabled={busy}
                onClick={() => actions.onOpenModelEditor(provider.id)}
              >
                <Plus aria-hidden="true" />添加模型
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-button model-source-more"
            aria-label={`${provider.name} 的更多操作`}
            title="更多操作"
            aria-haspopup="menu"
            aria-expanded={Boolean(menu)}
            onKeyDown={(event) => { if (event.key === 'ArrowDown') { event.preventDefault(); openMenu(event.currentTarget); } }}
            onClick={(event) => { if (menu) setMenu(null); else openMenu(event.currentTarget); }}
          >
            <Ellipsis aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="model-stage-underline-tabs" role="tablist" aria-label={`${provider.name} 配置分区`}>
        {tabs.map((tab) => {
          const active = tab.value === subTab;
          return (
            <button
              key={tab.value}
              type="button"
              role="tab"
              aria-selected={active}
              className={`model-stage-tab${active ? ' is-active' : ''}`}
              onClick={() => setSubTab(tab.value)}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && <span className="model-stage-tab-count">{tab.count}</span>}
              {tab.dot && <i className="model-rail-dot" data-tone={tab.dot} aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      {subTab === 'connection' ? (
        <div className="model-stage-body">
          {actions.onSaveProviderInline ? (
            <ProviderInlineSettings
              key={`${provider.id}:connection`}
              provider={provider}
              mode="connection"
              quotaAvailable={quotaAvailable}
              mediaCandidates={mediaCandidates}
              busy={busy || recoveryPending}
              onSaved={actions.onSaveProviderInline}
            />
          ) : (
            <div className="model-stage-disabled">
              <p>点击下方按钮编辑此来源的连接与计费配置。</p>
              <button type="button" className="settings-outline" onClick={() => actions.onEditProvider(provider.id)}>
                编辑连接与计费
              </button>
            </div>
          )}
        </div>
      ) : subTab === 'quota' && quotaAvailable ? (
        <div className="model-stage-body">
          {actions.onSaveProviderInline ? (
            <ProviderInlineSettings
              key={`${provider.id}:quota`}
              provider={provider}
              mode="quota"
              quotaAvailable={quotaAvailable}
              mediaCandidates={mediaCandidates}
              busy={busy || recoveryPending}
              onSaved={actions.onSaveProviderInline}
            />
          ) : (
            <p className="model-stage-empty">当前无法内联编辑额度配置。</p>
          )}
        </div>
      ) : !enabled ? (
        <div className="model-stage-disabled">
          <p>此模型来源已停用，停用期间不会出现在对话模型选择器中。</p>
          <button
            type="button"
            className="settings-outline"
            disabled={busy || recoveryPending}
            onClick={() => actions.onToggleProvider(provider, true)}
          >
            启用来源
          </button>
        </div>
      ) : (
        <div className="model-stage-body">
          {showCatalogToolbar && (
            <div className="model-stage-toolbar">
              <label className="model-list-search model-stage-search">
                <Search aria-hidden="true" />
                <input
                  className="model-search"
                  type="search"
                  aria-label={`搜索 ${provider.name} 的模型`}
                  value={query}
                  onChange={(event) => actions.onModelQueryChange(event.target.value)}
                  placeholder="搜索模型名称或 ID…"
                />
              </label>
              <div className="settings-segments model-stage-filter" role="group" aria-label="模型筛选">
                <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部</button>
                <button type="button" aria-pressed={filter === 'enabled'} onClick={() => setFilter('enabled')}>
                  已启用{catalog ? ` ${enabledCountInCatalog}` : ''}
                </button>
              </div>
            </div>
          )}

          {discovery && (
            <ProviderDiscovery
              provider={provider}
              catalog={catalog || []}
              discovery={discovery}
              busy={busy || catalog === undefined || Boolean(state?.loading)}
              recoveryPending={recoveryPending}
              actions={actions}
            />
          )}

          {(state?.loading || (catalog === undefined && !state?.error)) && (
            <div className="model-stage-loading"><LoadingState variant="section">正在加载模型目录…</LoadingState></div>
          )}

          {state?.error && (
            <div className="model-settings-catalog-error">
              <p role="alert">{state.error}</p>
              <button
                type="button"
                className="settings-text-button"
                disabled={state.loading}
                onClick={() => actions.onReloadProvider(provider.id)}
              >
                重新加载
              </button>
            </div>
          )}

          {catalog !== undefined && <>
            <div ref={listRef} className="model-stage-list" role="list" aria-label={`${provider.name} 模型目录`}>
              {page.items.map((item) => {
                const isEnabled = enabledSet.has(item.id);
                const isDefault = item.id === defaultModelRef;
                const showCode = item.model.toLowerCase() !== item.name.toLowerCase();
                const priceGlance = formatCompactRateGlance(item.effectivePricing, displayCurrency, fxRate);
                return (
                  <div className={`model-stage-row${isEnabled ? ' is-enabled' : ''}`} data-model-id={item.id} role="listitem" key={item.id}>
                    <div className="model-stage-row-copy">
                      <div className="model-stage-row-title">
                        <strong title={item.name}>{item.name}</strong>
                        {showCode && <code title={item.model}>{item.model}</code>}
                        {isDefault && <span className="model-default-badge"><Check aria-hidden="true" />默认</span>}
                        {item.origin === 'override' && <span className="model-override-badge">已覆盖</span>}
                      </div>
                      <ModelCapabilityPills item={item} />
                    </div>

                    <div className="model-stage-row-actions">
                      <div className="model-row-hover-actions">
                        {isEnabled && !isDefault && (
                          <button
                            type="button"
                            className="settings-text-button model-set-default-btn"
                            disabled={busy || recoveryPending || defaultModelBusy}
                            aria-label={`设 ${item.name} 为默认模型`}
                            onClick={() => actions.onSelectDefaultModel(item.id)}
                          >
                            设为默认
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`编辑模型 ${item.name}`}
                          title={item.origin === 'builtin' ? '覆盖内置模型参数' : '编辑模型参数'}
                          disabled={busy}
                          onClick={() => actions.onOpenModelEditor(provider.id, item)}
                        >
                          <Pencil aria-hidden="true" />
                        </button>
                        {item.deletable && (
                          <button
                            type="button"
                            className="icon-button resource-delete"
                            disabled={busy || recoveryPending}
                            aria-label={`${item.origin === 'override' ? '恢复' : '删除'}模型 ${item.name}`}
                            title={item.origin === 'override' ? '恢复内置参数' : '删除模型'}
                            onClick={() => actions.onDeleteModel(provider.id, item)}
                          >
                            <Trash2 aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        className={`model-price-glance is-${priceGlance.tone}`}
                        title={priceGlance.title}
                        onClick={() => onOpenPricingForModel(item.id)}
                      >
                        {priceGlance.text}
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={isEnabled}
                        className={`switch model-row-switch${isEnabled ? ' is-on' : ''}`}
                        aria-label={`${isEnabled ? '停用' : '启用'}模型 ${item.name}`}
                        disabled={busy || recoveryPending}
                        onClick={() => actions.onSetEnabled(
                          isEnabled ? enabledModels.filter((id) => id !== item.id) : [...new Set([...enabledModels, item.id])],
                        )}
                      >
                        <span />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {!page.total && (
              <div className="model-stage-empty-box">
                <p className="model-stage-empty">
                  {filter === 'enabled'
                    ? '此来源下还没有启用的模型。'
                    : catalog.length
                      ? '没有匹配的模型。'
                      : '此来源还没有模型，可从接口自动获取或手动添加。'}
                </p>
                {catalog.length === 0 && (
                  <div className="model-stage-empty-actions">
                    <button
                      type="button"
                      className="settings-save"
                      disabled={discovery?.loading || discovery?.importing || busy}
                      onClick={() => actions.onDiscoverProvider(provider.id)}
                    >
                      {discovery?.loading ? <LoadingIndicator /> : <RefreshCw aria-hidden="true" />}从接口获取模型
                    </button>
                    <button
                      type="button"
                      className="settings-outline"
                      disabled={busy}
                      onClick={() => actions.onOpenModelEditor(provider.id)}
                    >
                      <Plus aria-hidden="true" />手动添加模型
                    </button>
                  </div>
                )}
              </div>
            )}

            {page.remaining > 0 && (
              <div className="model-settings-pagination">
                <span role="status">已显示 {page.items.length} / {page.total} 个模型</span>
                <button
                  type="button"
                  className="settings-text-button"
                  onClick={() => {
                    focusNewItem.current = page.items.length;
                    setPagination({ providerId: provider.id, query, filter, limit: limit + MODEL_CATALOG_PAGE_SIZE });
                  }}
                >
                  加载更多（剩余 {page.remaining} 个）
                </button>
              </div>
            )}
          </>}
        </div>
      )}

      {menu && <ActionMenu {...menu} className="model-source-menu" align="end" items={overflowItems} onClose={() => setMenu(null)} />}
    </section>
  );
}

/** Same-screen master-detail workbench for providers, enabled models, and pricing overview. */
export function ModelSettings({
  providers,
  quotaAvailable,
  models,
  enabledModels,
  defaultModelSelection,
  defaultModelBusy,
  settingsBusy,
  recoveryPending = false,
  providerModels,
  providerCatalogState,
  providerDiscovery,
  expandedProvider,
  initialFocus,
  modelView,
  modelQuery,
  actions,
}: ModelSettingsProps) {
  const modelById = useMemo(() => new Map(models.map((item) => [item.id, item])), [models]);
  const providersById = useMemo(() => new Map(providers.map((provider) => [provider.id, provider])), [providers]);

  const [sourceQuery, setSourceQuery] = useState('');
  const [selection, setSelection] = useState<RailSelection>(() => {
    if (initialFocus?.view === 'pricing') return 'pricing';
    if (initialFocus?.view === 'enabled') return 'enabled';
    if (initialFocus?.view === 'provider') return initialFocus.providerId;
    if (expandedProvider && providers.some((p) => p.id === expandedProvider)) return expandedProvider;
    return enabledModels.length > 0 ? 'enabled' : (providers[0]?.id || 'enabled');
  });
  const [providerInitialSubTab, setProviderInitialSubTab] = useState<ProviderSubTab | undefined>(
    initialFocus?.view === 'provider' ? initialFocus.tab : undefined,
  );
  const [pricingFocusModelRef, setPricingFocusModelRef] = useState<string | null>(
    initialFocus?.view === 'pricing' ? (initialFocus.modelRef || null) : null,
  );
  const [currencyState, setCurrencyState] = useState<{ displayCurrency: UsageCurrency; usdToCnyRate: number }>({
    displayCurrency: 'USD',
    usdToCnyRate: 7.2,
  });

  const refreshCurrencyState = useCallback(() => {
    if (typeof window === 'undefined' || !window.piApi?.usageCurrencySettings) return;
    void window.piApi.usageCurrencySettings()
      .then((next) => setCurrencyState(next))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshCurrencyState();
  }, [refreshCurrencyState]);

  useEffect(() => {
    if (!initialFocus) return;
    if (initialFocus.view === 'pricing') {
      setSelection('pricing');
      setPricingFocusModelRef(initialFocus.modelRef || null);
    } else if (initialFocus.view === 'enabled') {
      setSelection('enabled');
    } else if (initialFocus.view === 'provider') {
      setSelection(initialFocus.providerId);
      setProviderInitialSubTab(initialFocus.tab);
      actions.onManageProvider(initialFocus.providerId);
    }
    actions.onFocusConsumed?.();
  }, [initialFocus, actions]);

  useEffect(() => {
    if (expandedProvider && providersById.has(expandedProvider)) {
      setSelection(expandedProvider);
    }
  }, [expandedProvider, providersById]);

  // Keep selection valid if a provider is deleted
  const effectiveSelection: RailSelection = useMemo(() => {
    if (selection === 'enabled' || selection === 'pricing') return selection;
    if (providersById.has(selection)) return selection;
    return enabledModels.length > 0 ? 'enabled' : (providers[0]?.id || 'enabled');
  }, [selection, providersById, enabledModels.length, providers]);

  const focusedProvider = effectiveSelection !== 'enabled' && effectiveSelection !== 'pricing'
    ? providersById.get(effectiveSelection)
    : undefined;

  useEffect(() => {
    if (focusedProvider && !providerModels[focusedProvider.id] && !providerCatalogState[focusedProvider.id]?.loading && !providerCatalogState[focusedProvider.id]?.error) {
      actions.onManageProvider(focusedProvider.id);
    }
  }, [focusedProvider, providerModels, providerCatalogState, actions]);

  const enabledCountByProvider = useMemo(() => {
    const counts = new Map<string, number>();
    for (const id of enabledModels) {
      const providerId = modelById.get(id)?.provider || id.split('/')[0];
      if (providerId) counts.set(providerId, (counts.get(providerId) || 0) + 1);
    }
    return counts;
  }, [enabledModels, modelById]);

  const needle = sourceQuery.trim().toLocaleLowerCase();
  const matchingSources = useMemo(
    () => providers.filter((source) => `${source.name} ${source.id}`.toLocaleLowerCase().includes(needle)),
    [providers, needle],
  );

  const defaultOptions = useMemo(() => {
    return [...new Set([defaultModelSelection.modelRef, ...enabledModels].filter(Boolean))].map((id) => {
      const model = modelById.get(id);
      return {
        value: id,
        label: model?.name || (id === defaultModelSelection.modelRef ? defaultModelSelection.label : '') || id,
        description: `${model?.providerName || model?.provider || id.split('/')[0]} · ${id}`,
      };
    });
  }, [defaultModelSelection.modelRef, defaultModelSelection.label, enabledModels, modelById]);

  const thinkingOptions = defaultModelSelection.thinkingLevels.map((level) => ({
    value: level,
    label: thinkingLabels[level],
    description: level === 'default' ? '跟随模型和 Pi 的默认推理等级' : `固定使用 ${thinkingLabels[level]}`,
  }));

  const [lastProviderId, setLastProviderId] = useState<string>(() => {
    if (initialFocus?.view === 'provider') return initialFocus.providerId;
    if (expandedProvider && providers.some((p) => p.id === expandedProvider)) return expandedProvider;
    return providers[0]?.id || '';
  });

  const selectProviderInRail = useCallback((providerId: string) => {
    setLastProviderId(providerId);
    setSelection(providerId);
    setProviderInitialSubTab(undefined);
    actions.onManageProvider(providerId);
  }, [actions]);

  const openPricingForModel = useCallback((modelRef?: string) => {
    setSelection('pricing');
    setPricingFocusModelRef(modelRef || null);
  }, []);

  const topTabValue = effectiveSelection === 'enabled'
    ? 'enabled'
    : effectiveSelection === 'pricing'
      ? 'pricing'
      : 'providers';

  const topTabs = useMemo(() => [
    { value: 'providers', label: `模型来源 (${providers.length})` },
    { value: 'enabled', label: `已启用 (${enabledModels.length})` },
    { value: 'pricing', label: '价格总览' },
  ], [providers.length, enabledModels.length]);

  function handleTopTabChange(next: string) {
    if (next === 'enabled') {
      setSelection('enabled');
      return;
    }
    if (next === 'pricing') {
      openPricingForModel();
      return;
    }
    const targetId = (lastProviderId && providersById.has(lastProviderId))
      ? lastProviderId
      : (providers[0]?.id || '');
    if (targetId) selectProviderInRail(targetId);
  }

  return <div className={`settings-preference-page model-settings${providers.length > 0 ? ' has-workbench' : ''}`}>
    <SettingsPageHeader
      title="模型配置"
      iconPosition="end"
      icon={<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
        <path d="m2.5 10 13.5-7 13.5 7L16 17zM2.5 16l13.5 7 13.5-7M2.5 22l13.5 7 13.5-7" />
        <path d="m12.5 10 3.5-1.8 3.5 1.8-3.5 1.8z" />
      </svg>}
    />

    <div className="settings-preference-groups">
      {providers.length === 0 ? (
        <section aria-labelledby="model-first-run-heading">
          <SettingsEmptyState
            className="settings-preference-card model-first-run"
            heading="h2"
            titleId="model-first-run-heading"
            title="连接一个模型来源"
            description="添加模型来源后，即可启用模型并选择新对话的默认模型。"
            visual={<ModelEmptyVisual />}
            actions={
              <button type="button" className="settings-save model-add-source" disabled={settingsBusy} onClick={actions.onAddProvider}>
                <Plus aria-hidden="true" />添加模型来源
              </button>
            }
          />
        </section>
      ) : (
        <>
          <section className="settings-preference-card model-default-bar" aria-label="新对话默认配置">
            {defaultOptions.length > 0 ? (
              <div className="model-default-grid">
                <label>
                  <span className="model-default-label">
                    默认模型
                    {defaultModelBusy && <LoadingIndicator />}
                  </span>
                  <Select
                    label="新对话默认模型"
                    value={defaultModelSelection.modelRef}
                    options={defaultOptions}
                    disabled={defaultModelBusy || !enabledModels.length}
                    onChange={actions.onSelectDefaultModel}
                  />
                </label>
                <label>
                  <span>默认思考强度</span>
                  <Select
                    label="新对话默认思考强度"
                    value={defaultModelSelection.thinkingLevel}
                    options={thinkingOptions}
                    disabled={defaultModelBusy || !enabledModels.length || defaultModelSelection.unavailable || thinkingOptions.length <= 1}
                    onChange={(level) => actions.onSelectDefaultThinking(level as ThinkingLevel)}
                  />
                </label>
              </div>
            ) : (
              <div className="model-default-empty-row">
                <span className="model-default-empty">在下方来源启用模型后，可在此设置新对话默认模型。</span>
              </div>
            )}
            {defaultModelSelection.unavailable && (
              <p className="model-settings-unavailable" role="status">
                {defaultModelSelection.unavailableReason || '默认模型暂不可用，请选择其他已启用模型。'}
              </p>
            )}
          </section>

          <div className="model-workbench">
            <div className="model-workbench-nav">
              <div className="model-workbench-bar">
                <SettingsTabs
                  id="model-settings-view"
                  label="模型配置视图"
                  tabs={topTabs}
                  value={topTabValue}
                  onChange={handleTopTabChange}
                />
                <button
                  type="button"
                  className="settings-save model-add-source"
                  disabled={settingsBusy}
                  onClick={actions.onAddProvider}
                >
                  <Plus aria-hidden="true" />添加来源
                </button>
              </div>

              {topTabValue === 'providers' && (
                <div className="model-provider-strip" aria-label="已连接的模型来源">
                  <div className="model-provider-chips" role="list">
                    {matchingSources.map((provider) => {
                      const active = effectiveSelection === provider.id;
                      const enabledCount = enabledCountByProvider.get(provider.id) || 0;
                      const { tone, enabled } = providerStatusMeta(provider);
                      return (
                        <button
                          key={provider.id}
                          type="button"
                          role="listitem"
                          data-provider-id={provider.id}
                          className={`model-provider-chip${active ? ' is-active' : ''}${!enabled ? ' is-disabled' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          onClick={() => selectProviderInRail(provider.id)}
                        >
                          <ProviderIcon provider={provider.id} name={provider.name} icon={provider.icon} size={16} />
                          <span className="model-provider-chip-name">{provider.name}</span>
                          <i className="model-rail-dot" data-tone={tone} aria-hidden="true" />
                          <span className="model-provider-chip-count">
                            {enabledCount > 0 ? `${enabledCount}/${provider.models}` : provider.models}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {(providers.length > 8 || sourceQuery) && (
                    <label className="model-list-search model-strip-search">
                      <Search aria-hidden="true" />
                      <input
                        type="search"
                        aria-label="筛选模型来源"
                        placeholder="筛选来源…"
                        value={sourceQuery}
                        onChange={(event) => setSourceQuery(event.target.value)}
                      />
                    </label>
                  )}
                  {matchingSources.length === 0 && (
                    <p className="model-rail-empty">无匹配来源</p>
                  )}
                </div>
              )}
            </div>

            <div className="model-workbench-stage">
              {effectiveSelection === 'enabled' ? (
                <EnabledModelsPanel
                  enabledModels={enabledModels}
                  modelById={modelById}
                  providersById={providersById}
                  defaultModelRef={defaultModelSelection.modelRef}
                  view={modelView}
                  busy={settingsBusy || recoveryPending}
                  defaultModelBusy={defaultModelBusy}
                  actions={actions}
                  onSelectProvider={selectProviderInRail}
                  onOpenPricing={openPricingForModel}
                />
              ) : effectiveSelection === 'pricing' ? (
                <ModelPricingPanel
                  focusModelRef={pricingFocusModelRef}
                  onFocusConsumed={() => setPricingFocusModelRef(null)}
                  onPricingChanged={(providerId) => {
                    refreshCurrencyState();
                    if (providerId) {
                      actions.onReloadProvider(providerId);
                    }
                  }}
                  onOpenProvider={selectProviderInRail}
                />
              ) : focusedProvider ? (
                <ProviderWorkbenchStage
                  provider={focusedProvider}
                  catalog={providerModels[focusedProvider.id]}
                  state={providerCatalogState[focusedProvider.id]}
                  discovery={providerDiscovery[focusedProvider.id]}
                  query={modelQuery}
                  enabledModels={enabledModels}
                  defaultModelRef={defaultModelSelection.modelRef}
                  defaultModelBusy={defaultModelBusy}
                  busy={settingsBusy}
                  recoveryPending={recoveryPending}
                  quotaAvailable={quotaAvailable}
                  displayCurrency={currencyState.displayCurrency}
                  fxRate={currencyState.usdToCnyRate}
                  initialSubTab={providerInitialSubTab}
                  actions={actions}
                  onOpenPricingForModel={openPricingForModel}
                />
              ) : null}
            </div>
          </div>
        </>
      )}
    </div>
  </div>;
}
