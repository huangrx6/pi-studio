import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, PencilLine, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { tokenLabel } from '../../shared/lib/token-units';
import { ModelPricingFields } from './ModelPricingFields';
import { modelPricingDraft, modelPricingPayload, type ModelPricingDraft } from './model-pricing-draft';
import { ProviderIcon } from './ProviderIcon';
import {
  formatCatalogUpdatedAt,
  formatPricingStatusText,
  formatMultiplierPreview,
  formatUnitRate,
} from './model-pricing-presentation';
import type {
  ModelPricingOverviewItem,
  ModelPricingOverviewSnapshot,
  UsageCurrency,
} from '../../types/usage-types';

type PriceViewMode = 'effective' | 'standard';
type PricingScope = 'enabled' | 'all' | 'unpriced';
type InlinePriceDraft = ModelPricingDraft & { recalculate: 'none' | 'unpriced' | 'all' };

function draftFromItem(item: ModelPricingOverviewItem, fallbackCurrency: UsageCurrency): InlinePriceDraft {
  return {
    ...modelPricingDraft(item.pricing, item.effectivePricing, item.providerMultiplier, fallbackCurrency),
    recalculate: 'none',
  };
}

export function ModelPricingPanel({
  focusModelRef,
  onFocusConsumed,
  onPricingChanged,
  onOpenProvider,
}: {
  focusModelRef?: string | null;
  onFocusConsumed?: () => void;
  onPricingChanged?: (providerId?: string) => void;
  onOpenProvider?: (providerId: string) => void;
}) {
  const showToast = useSettingsToast();
  const [snapshot, setSnapshot] = useState<ModelPricingOverviewSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priceView, setPriceView] = useState<PriceViewMode>('effective');
  const [scope, setScope] = useState<PricingScope>('enabled');
  const [providerFilter, setProviderFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [displayCurrency, setDisplayCurrency] = useState<UsageCurrency>('USD');
  const [fxRateInput, setFxRateInput] = useState('7.2');
  const [savingCurrency, setSavingCurrency] = useState(false);
  const priceEditor = useRef<HTMLDivElement>(null);
  const priceTrigger = useRef<HTMLButtonElement | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<InlinePriceDraft | null>(null);
  useEffect(() => {
    if (editingId && priceEditor.current) {
      priceEditor.current.scrollIntoView({ block: 'nearest' });
      priceEditor.current.querySelector<HTMLElement>('input:enabled, .pi-select-trigger:enabled, button:enabled')?.focus({ preventScroll: true });
    } else if (!editingId) {
      if (document.activeElement === document.body) priceTrigger.current?.focus({ preventScroll: true });
      priceTrigger.current = null;
    }
  }, [editingId]);
  const [savingPrice, setSavingPrice] = useState(false);

  const loadOverview = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const next = await window.piApi.modelPricingOverview({ forceRefresh });
      setSnapshot(next);
      setDisplayCurrency(next.currency.displayCurrency);
      setFxRateInput(String(next.currency.usdToCnyRate));
      if (forceRefresh) {
        showToast('已重新拉取最新模型目录价格', 'success');
        onPricingChanged?.();
      }
    } catch (err) {
      const message = errorText(err);
      setError(message);
      if (forceRefresh) showToast(`拉取价格失败：${message}`, 'error');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onPricingChanged, showToast]);

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  useEffect(() => {
    if (!focusModelRef || !snapshot) return;
    const match = snapshot.items.find((item) => item.id === focusModelRef);
    if (match) {
      if (!match.enabled) setScope('all');
      setProviderFilter('all');
      setQuery('');
      setEditingId(match.id);
      setDraft(draftFromItem(match, snapshot.currency.displayCurrency));
    }
    onFocusConsumed?.();
  }, [focusModelRef, snapshot, onFocusConsumed]);

  const fxRate = useMemo(() => {
    const parsed = Number(fxRateInput);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : (snapshot?.currency.usdToCnyRate || 7.2);
  }, [fxRateInput, snapshot?.currency.usdToCnyRate]);

  const handleCurrencySave = useCallback(async (nextCurrency: UsageCurrency, nextFxRaw?: string) => {
    const parsedFx = Number(nextFxRaw ?? fxRateInput);
    const safeFx = Number.isFinite(parsedFx) && parsedFx > 0 ? parsedFx : (snapshot?.currency.usdToCnyRate || 7.2);
    setDisplayCurrency(nextCurrency);
    setSavingCurrency(true);
    try {
      const saved = await window.piApi.saveUsageCurrencySettings({
        displayCurrency: nextCurrency,
        usdToCnyRate: safeFx,
      });
      setDisplayCurrency(saved.displayCurrency);
      setFxRateInput(String(saved.usdToCnyRate));
      setSnapshot((current) => current ? { ...current, currency: saved } : current);
    } catch (err) {
      showToast(`保存币种汇率失败：${errorText(err)}`, 'error');
    } finally {
      setSavingCurrency(false);
    }
  }, [fxRateInput, showToast, snapshot?.currency.usdToCnyRate]);

  const counts = useMemo(() => {
    const items = snapshot?.items || [];
    let enabled = 0;
    let unpriced = 0;
    for (const item of items) {
      if (item.enabled) enabled += 1;
      if (item.effectivePricing.pricingStatus === 'unpriced') unpriced += 1;
    }
    return { total: items.length, enabled, unpriced };
  }, [snapshot?.items]);

  const filteredItems = useMemo(() => {
    const items = snapshot?.items || [];
    const needle = query.trim().toLocaleLowerCase();
    return items.filter((item) => {
      if (scope === 'enabled' && !item.enabled) return false;
      if (scope === 'unpriced' && item.effectivePricing.pricingStatus !== 'unpriced') return false;
      if (providerFilter !== 'all' && item.providerId !== providerFilter) return false;
      if (!needle) return true;
      const hay = `${item.name} ${item.modelId} ${item.providerName} ${item.providerId}`.toLocaleLowerCase();
      return hay.includes(needle);
    });
  }, [snapshot?.items, scope, providerFilter, query]);

  const openInlineEditor = useCallback((item: ModelPricingOverviewItem) => {
    if (editingId === item.id) {
      setEditingId(null);
      setDraft(null);
      return;
    }
    setEditingId(item.id);
    setDraft(draftFromItem(item, displayCurrency));
  }, [editingId, displayCurrency]);

  const saveInlinePrice = useCallback(async (item: ModelPricingOverviewItem, resetToInherit = false) => {
    if (!draft && !resetToInherit) return;
    setSavingPrice(true);
    try {
      const pricingPayload = !resetToInherit && draft ? modelPricingPayload(draft) : null;
      const result = await window.piApi.saveModelPricing({
        providerId: item.providerId,
        modelId: item.modelId,
        pricing: pricingPayload,
        recalculate: resetToInherit ? 'none' : (draft?.recalculate || 'none'),
      });
      const recalcNote = result.recalculatedCount > 0 ? `，已重算 ${result.recalculatedCount} 条历史请求` : '';
      showToast(resetToInherit ? '已恢复跟随来源设置' : `模型计费设置已保存${recalcNote}`, 'success');
      setEditingId(null);
      setDraft(null);
      onPricingChanged?.(item.providerId);
      await loadOverview(false);
    } catch (err) {
      showToast(`保存计费设置失败：${errorText(err)}`, 'error');
    } finally {
      setSavingPrice(false);
    }
  }, [draft, loadOverview, onPricingChanged, showToast]);

  const providerOptions = useMemo(() => [
    { value: 'all', label: '全部来源' },
    ...(snapshot?.providers || []).map((provider) => ({
      value: provider.id,
      label: provider.name,
      description: provider.billingMode === 'plan'
        ? '套餐制'
        : provider.billingMode === 'free'
          ? '免费 / 本地'
          : provider.pricingMultiplier !== 1
            ? `默认 ×${provider.pricingMultiplier}`
            : undefined,
    })),
  ], [snapshot?.providers]);

  const fxDirty = snapshot ? Math.abs(Number(fxRateInput) - snapshot.currency.usdToCnyRate) > 0.0001 : false;
  const showSearch = counts.total > 6 || Boolean(query);
  const showProviderFilter = (counts.total > 6 && providerOptions.length > 2) || providerFilter !== 'all';
  const showScopeFilter = counts.enabled !== counts.total || counts.unpriced > 0 || scope !== 'enabled';
  const showToolbar = showSearch || showProviderFilter || showScopeFilter;
  const hasCacheWrite = useMemo(() => filteredItems.some((item) => {
    const pricing = priceView === 'standard' ? item.standardPricing : item.effectivePricing;
    return Boolean(pricing.rates?.cacheWrite && pricing.rates.cacheWrite > 0);
  }), [filteredItems, priceView]);
  const rateColCount = hasCacheWrite ? 4 : 3;
  const totalColCount = rateColCount + 2;

  return (
    <section className="settings-preference-card model-stage model-pricing-stage" aria-label="模型价格总览">
      <header className="model-pricing-head">
        <div className="model-pricing-head-copy">
          <h2>每百万 Token 单价</h2>
        </div>
        <div className="model-pricing-head-actions">
          <button
            type="button"
            className={`settings-outline model-pricing-mode-btn${priceView === 'standard' ? ' is-active' : ''}`}
            aria-pressed={priceView === 'standard'}
            title={priceView === 'standard' ? '当前为目录标准价，点击切回实际生效价' : '点击对比官方 / models.dev 标准目录价'}
            onClick={() => setPriceView((current) => (current === 'effective' ? 'standard' : 'effective'))}
          >
            {priceView === 'standard' ? '目录标准价' : '对比标准价'}
          </button>
          <div className="settings-segments" role="group" aria-label="展示币种">
            <button
              type="button"
              disabled={savingCurrency}
              aria-pressed={displayCurrency === 'USD'}
              onClick={() => void handleCurrencySave('USD')}
            >
              USD
            </button>
            <button
              type="button"
              disabled={savingCurrency}
              aria-pressed={displayCurrency === 'CNY'}
              onClick={() => void handleCurrencySave('CNY')}
            >
              CNY
            </button>
          </div>
          <button
            type="button"
            className="icon-button model-pricing-refresh-btn"
            aria-label="重新拉取价格"
            title="重新拉取最新目录价格"
            disabled={refreshing || loading}
            onClick={() => void loadOverview(true)}
          >
            {refreshing ? <LoadingIndicator /> : <RefreshCw aria-hidden="true" />}
          </button>
        </div>
      </header>

      {showToolbar && (
        <div className="model-pricing-toolbar">
          {showSearch && (
            <label className="model-list-search model-pricing-search">
              <Search aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索模型价格"
                placeholder="搜索模型名称、ID 或来源…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          )}
          {showProviderFilter && (
            <div className="model-pricing-provider-filter">
              <Select
                label="按模型来源筛选"
                value={providerFilter}
                options={providerOptions}
                onChange={setProviderFilter}
              />
            </div>
          )}
          {showScopeFilter && (
            <div className="settings-segments" role="group" aria-label="价格列表范围">
              <button type="button" aria-pressed={scope === 'enabled'} onClick={() => setScope('enabled')}>
                已启用 {counts.enabled}
              </button>
              <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
                全部 {counts.total}
              </button>
              {counts.unpriced > 0 && (
                <button type="button" aria-pressed={scope === 'unpriced'} onClick={() => setScope('unpriced')}>
                  未定价 {counts.unpriced}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="model-settings-catalog-error">
          <p role="alert">{error}</p>
          <button type="button" className="settings-text-button" onClick={() => void loadOverview(false)}>重试</button>
        </div>
      )}

      {loading && !snapshot ? (
        <div className="model-stage-loading">
          <LoadingState variant="section">正在读取模型价格目录…</LoadingState>
        </div>
      ) : (
        <div className="model-pricing-table-wrap">
          <table className="model-pricing-table" aria-label="模型单价明细表">
            <colgroup>
              <col className="col-model" />
              <col className="col-rate" />
              <col className="col-rate" />
              <col className="col-rate" />
              {hasCacheWrite && <col className="col-rate" />}
              <col className="col-action" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">模型</th>
                <th scope="col" className="is-num">输入</th>
                <th scope="col" className="is-num">输出</th>
                <th scope="col" className="is-num">缓存读取</th>
                {hasCacheWrite && <th scope="col" className="is-num">缓存写入</th>}
                <th scope="col" className="is-action"><span className="sr-only">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const activePricing = priceView === 'standard' ? item.standardPricing : item.effectivePricing;
                const isEditing = editingId === item.id;
                const hasReference = Boolean(item.standardPricing.rates)
                  && (!item.standardPricing.inferred || snapshot?.providers.find(p => p.id === item.providerId)?.allowInferredPricing !== false);
                const showSpecialSpan = activePricing.pricingStatus === 'plan'
                  || activePricing.pricingStatus === 'free'
                  || (activePricing.pricingStatus === 'unpriced' && !activePricing.rates);
                const statusBadge = activePricing.modelMultiplier !== undefined
                  ? `模型 ×${activePricing.modelMultiplier}`
                  : activePricing.providerMultiplier !== 1 && activePricing.rates
                    ? `来源 ×${activePricing.providerMultiplier}`
                    : activePricing.pricingStatus === 'user_override'
                      ? '手填单价' : activePricing.rates?.tiers?.length ? '含阶梯价' : '';
                const statusTitle = formatPricingStatusText(activePricing);
                const inputRate = formatUnitRate(activePricing.rates?.input, activePricing.currency, displayCurrency, fxRate, { fixedDecimals: 2 });
                const outputRate = formatUnitRate(activePricing.rates?.output, activePricing.currency, displayCurrency, fxRate, { fixedDecimals: 2 });
                const cacheReadRate = formatUnitRate(activePricing.rates?.cacheRead, activePricing.currency, displayCurrency, fxRate, { zeroAsDash: true, fixedDecimals: 2 });
                const cacheWriteRate = formatUnitRate(activePricing.rates?.cacheWrite, activePricing.currency, displayCurrency, fxRate, { zeroAsDash: true, fixedDecimals: 2 });
                const exactInput = formatUnitRate(activePricing.rates?.input, activePricing.currency, displayCurrency, fxRate);
                const exactOutput = formatUnitRate(activePricing.rates?.output, activePricing.currency, displayCurrency, fxRate);
                const exactCacheRead = formatUnitRate(activePricing.rates?.cacheRead, activePricing.currency, displayCurrency, fxRate, { zeroAsDash: true });
                const exactCacheWrite = formatUnitRate(activePricing.rates?.cacheWrite, activePricing.currency, displayCurrency, fxRate, { zeroAsDash: true });

                return (
                  <Fragment key={item.id}>
                    <tr className={`model-pricing-row${isEditing ? ' is-editing' : ''}${!item.enabled ? ' is-muted' : ''}`}>
                      <td className="model-pricing-model-cell">
                        <div className="model-pricing-model-main">
                          {providerFilter === 'all' && onOpenProvider ? (
                            <button
                              type="button"
                              className="model-pricing-provider-link"
                              aria-label={'打开来源 ' + item.providerName}
                              title={'打开来源 ' + item.providerName}
                              onClick={() => onOpenProvider(item.providerId)}
                            >
                              <ProviderIcon provider={item.providerId} name={item.providerName} icon={item.providerIcon} size={18} />
                            </button>
                          ) : (
                            <ProviderIcon provider={item.providerId} name={item.providerName} icon={item.providerIcon} size={18} />
                          )}
                          <strong title={[item.name, item.id, item.contextWindow && tokenLabel(item.contextWindow) + ' 上下文'].filter(Boolean).join('\n')}>{item.name}</strong>
                          {item.isDefault && <span className="model-default-badge"><Check aria-hidden="true" />默认</span>}
                          {statusBadge && <span className="model-pricing-tag">{statusBadge}</span>}
                          {activePricing.inferred && <span className="model-pricing-tag" title={activePricing.matchedRef}>参考估算</span>}
                        </div>
                      </td>

                      {showSpecialSpan ? (
                        <td colSpan={rateColCount} className="model-pricing-special-cell">
                          <button
                            type="button"
                            className={`model-pricing-special-note${activePricing.pricingStatus === 'unpriced' ? ' is-actionable' : ''}`}
                            onClick={() => openInlineEditor(item)}
                          >
                            {statusTitle}
                          </button>
                        </td>
                      ) : (
                        <>
                          <td className={`is-num${inputRate === '-' ? ' is-dash' : ''}`} title={exactInput !== inputRate ? `${statusTitle}（精确 ${exactInput}）` : statusTitle}>
                            {inputRate}
                          </td>
                          <td className={`is-num${outputRate === '-' ? ' is-dash' : ''}`} title={exactOutput !== outputRate ? `${statusTitle}（精确 ${exactOutput}）` : statusTitle}>
                            {outputRate}
                          </td>
                          <td className={`is-num${cacheReadRate === '-' ? ' is-dash' : ''}`} title={exactCacheRead !== cacheReadRate ? `${statusTitle}（精确 ${exactCacheRead}）` : statusTitle}>
                            {cacheReadRate}
                          </td>
                          {hasCacheWrite && (
                            <td className={`is-num${cacheWriteRate === '-' ? ' is-dash' : ''}`} title={exactCacheWrite !== cacheWriteRate ? `${statusTitle}（精确 ${exactCacheWrite}）` : statusTitle}>
                              {cacheWriteRate}
                            </td>
                          )}
                        </>
                      )}

                      <td className="is-action">
                        <button
                          type="button"
                          className={`icon-button model-pricing-edit-btn${isEditing ? ' is-active' : ''}`}
                          aria-label={`编辑 ${item.name} 的单价`}
                          aria-expanded={isEditing}
                          title={isEditing ? '收起单价编辑' : '编辑单价'}
                          onClick={event => { priceTrigger.current = event.currentTarget; openInlineEditor(item); }}
                        >
                          {isEditing ? <X aria-hidden="true" /> : <PencilLine aria-hidden="true" />}
                        </button>
                      </td>
                    </tr>

                    {isEditing && draft && (
                      <tr className="model-pricing-editor-row">
                        <td colSpan={totalColCount}>
                          <div ref={priceEditor} className="model-pricing-inline-editor">
                            <div className="model-pricing-editor-grid">
                              <ModelPricingFields draft={draft} disabled={savingPrice}
                                sourceMode={item.providerBillingMode} sourceMultiplier={item.providerMultiplier}
                                unpriced={!hasReference}
                                preview={draft.mode === 'multiplier' && hasReference
                                  ? formatMultiplierPreview(item.standardPricing, Number(draft.multiplier), displayCurrency, fxRate)
                                  : undefined}
                                onChange={change => setDraft(current => current ? { ...current, ...change } : current)} />
                              <div className="settings-field">
                                <span>历史请求费用</span>
                                <Select
                                  label="历史请求费用重算"
                                  value={draft.recalculate}
                                  disabled={savingPrice}
                                  onChange={(value) => setDraft((current) => current ? { ...current, recalculate: value as InlinePriceDraft['recalculate'] } : current)}
                                  options={[
                                    { value: 'unpriced', label: '补算未定价和参考估算记录' },
                                    { value: 'all', label: '重算历史（保留实付）' },
                                    { value: 'none', label: '仅对后续请求生效' },
                                  ]}
                                />
                              </div>
                            </div>

                            <div className="model-pricing-editor-footer">
                              <div className="model-pricing-editor-meta">
                                {hasReference && item.standardPricing.matchedRef && (draft.mode === 'inherit' || draft.mode === 'multiplier') && (
                                  <span>{item.standardPricing.inferred ? '参考模型' : '匹配目录'} <code>{item.standardPricing.matchedRef}</code></span>
                                )}
                                {item.pricing && (
                                  <button
                                    type="button"
                                    className="settings-text-button"
                                    disabled={savingPrice}
                                    onClick={() => void saveInlinePrice(item, true)}
                                  >
                                    <RotateCcw aria-hidden="true" />恢复跟随来源
                                  </button>
                                )}
                              </div>
                              <div className="model-pricing-editor-actions">
                                <button
                                  type="button"
                                  className="settings-outline"
                                  disabled={savingPrice}
                                  onClick={() => { setEditingId(null); setDraft(null); }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  className="settings-save"
                                  disabled={savingPrice}
                                  onClick={() => void saveInlinePrice(item, false)}
                                >
                                  {savingPrice && <LoadingIndicator />}
                                  保存计费设置
                                </button>
                              </div>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>

          {filteredItems.length === 0 && (
            <p className="model-stage-empty">
              {scope === 'enabled'
                ? '暂无已启用模型。请先在模型来源中启用模型，或切换到「全部」。'
                : scope === 'unpriced'
                  ? '所有模型均已匹配价格或计费方式。'
                  : '没有匹配的模型。'}
            </p>
          )}

          <footer className="model-pricing-foot">
            <span className="model-pricing-sync-note">{formatCatalogUpdatedAt(snapshot?.catalogUpdatedAt)}</span>
            {displayCurrency === 'CNY' && (
              <label className="model-pricing-fx-inline">
                <span>汇率 1 USD =</span>
                <input
                  type="number"
                  aria-label="USD 兑 CNY 汇率"
                  step="0.01"
                  min="0.01"
                  max="100"
                  value={fxRateInput}
                  onChange={(event) => setFxRateInput(event.target.value)}
                  onBlur={() => {
                    if (fxDirty) void handleCurrencySave(displayCurrency, fxRateInput);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && fxDirty) {
                      event.preventDefault();
                      void handleCurrencySave(displayCurrency, fxRateInput);
                    }
                  }}
                />
                <span>CNY</span>
              </label>
            )}
          </footer>
        </div>
      )}
    </section>
  );
}
