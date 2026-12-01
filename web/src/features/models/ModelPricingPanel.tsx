import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Check, PencilLine, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { errorText } from '../../shared/lib/error-text';
import { tokenLabel } from '../../shared/lib/token-units';
import { ProviderIcon } from './ProviderIcon';
import {
  formatCatalogUpdatedAt,
  formatPricingStatusText,
  formatUnitRate,
} from './model-pricing-presentation';
import type {
  BillingMode,
  ModelPricingConfig,
  ModelPricingOverviewItem,
  ModelPricingOverviewSnapshot,
  UsageCurrency,
} from '../../types/usage-types';

type PriceViewMode = 'effective' | 'standard';
type PricingScope = 'enabled' | 'all' | 'unpriced';
type EditorBillingMode = 'inherit' | BillingMode;

type InlinePriceDraft = {
  mode: EditorBillingMode;
  currency: UsageCurrency;
  input: string;
  output: string;
  cacheRead: string;
  cacheWrite: string;
  recalculate: 'none' | 'unpriced' | 'all';
};

function draftFromItem(item: ModelPricingOverviewItem, fallbackCurrency: UsageCurrency): InlinePriceDraft {
  if (item.pricing) {
    return {
      mode: item.pricing.billingMode,
      currency: item.pricing.currency || fallbackCurrency,
      input: String(item.pricing.input ?? ''),
      output: String(item.pricing.output ?? ''),
      cacheRead: String(item.pricing.cacheRead ?? ''),
      cacheWrite: String(item.pricing.cacheWrite ?? ''),
      recalculate: 'unpriced',
    };
  }
  const reference = item.effectivePricing.rates || item.standardPricing.rates;
  return {
    mode: 'inherit',
    currency: item.effectivePricing.currency || fallbackCurrency,
    input: reference?.input ? String(reference.input) : '',
    output: reference?.output ? String(reference.output) : '',
    cacheRead: reference?.cacheRead ? String(reference.cacheRead) : '',
    cacheWrite: reference?.cacheWrite ? String(reference.cacheWrite) : '',
    recalculate: 'unpriced',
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
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<InlinePriceDraft | null>(null);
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
      let pricingPayload: ModelPricingConfig | null = null;
      if (!resetToInherit && draft && draft.mode !== 'inherit') {
        pricingPayload = {
          billingMode: draft.mode,
          currency: draft.currency,
          input: draft.mode === 'auto' ? Math.max(0, Number(draft.input) || 0) : 0,
          output: draft.mode === 'auto' ? Math.max(0, Number(draft.output) || 0) : 0,
          cacheRead: draft.mode === 'auto' ? Math.max(0, Number(draft.cacheRead) || 0) : 0,
          cacheWrite: draft.mode === 'auto' ? Math.max(0, Number(draft.cacheWrite) || 0) : 0,
        };
      }
      const result = await window.piApi.saveModelPricing({
        providerId: item.providerId,
        modelId: item.modelId,
        pricing: pricingPayload,
        recalculate: resetToInherit ? 'none' : (draft?.recalculate || 'none'),
      });
      const recalcNote = result.recalculatedCount > 0 ? `，已重算 ${result.recalculatedCount} 条历史请求` : '';
      showToast(resetToInherit ? '已恢复继承来源与目录单价' : `模型单价已保存${recalcNote}`, 'success');
      setEditingId(null);
      setDraft(null);
      onPricingChanged?.(item.providerId);
      await loadOverview(false);
    } catch (err) {
      showToast(`保存单价失败：${errorText(err)}`, 'error');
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
            ? `倍率 ×${provider.pricingMultiplier}`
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
            className={`model-ghost-btn model-pricing-mode-btn${priceView === 'standard' ? ' is-active' : ''}`}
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
                const showSpecialSpan = activePricing.pricingStatus === 'plan'
                  || activePricing.pricingStatus === 'free'
                  || (activePricing.pricingStatus === 'unpriced' && !activePricing.rates);
                const statusBadge = item.pricing
                  ? '自定义'
                  : priceView === 'effective' && activePricing.providerMultiplier !== 1 && activePricing.rates
                    ? `×${activePricing.providerMultiplier}`
                    : activePricing.rates?.tiers?.length
                      ? '含阶梯价'
                      : '';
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
                          <ProviderIcon provider={item.providerId} name={item.providerName} icon={item.providerIcon} size={18} />
                          <strong title={item.id}>{item.name}</strong>
                          {item.isDefault && <span className="model-default-badge"><Check aria-hidden="true" />默认</span>}
                          {statusBadge && <span className="model-pricing-tag">{statusBadge}</span>}
                        </div>
                        <div className="model-pricing-sub">
                          {providerFilter === 'all' && (
                            <button
                              type="button"
                              className="model-pricing-provider-link"
                              title={`打开来源 ${item.providerName}`}
                              onClick={() => onOpenProvider?.(item.providerId)}
                            >
                              {item.providerName}
                            </button>
                          )}
                          {item.contextWindow && (
                            <span>{tokenLabel(item.contextWindow)} 上下文</span>
                          )}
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
                          onClick={() => openInlineEditor(item)}
                        >
                          {isEditing ? <X aria-hidden="true" /> : <PencilLine aria-hidden="true" />}
                        </button>
                      </td>
                    </tr>

                    {isEditing && draft && (
                      <tr className="model-pricing-editor-row">
                        <td colSpan={totalColCount}>
                          <div className="model-pricing-inline-editor">
                            <div className="model-pricing-editor-grid">
                              <div className="settings-field">
                                <span>计费方式</span>
                                <Select
                                  label="模型计费方式"
                                  value={draft.mode}
                                  disabled={savingPrice}
                                  onChange={(value) => setDraft((current) => current ? { ...current, mode: value as EditorBillingMode } : current)}
                                  options={[
                                    { value: 'inherit', label: '继承来源 / 目录自动匹配' },
                                    { value: 'auto', label: '自定义按量单价' },
                                    { value: 'plan', label: '套餐 / 订阅内' },
                                    { value: 'free', label: '免费 / 本地' },
                                  ]}
                                />
                              </div>

                              {draft.mode === 'auto' && (
                                <>
                                  <div className="settings-field">
                                    <span>单价币种（每百万 Token）</span>
                                    <Select
                                      label="单价币种"
                                      value={draft.currency}
                                      disabled={savingPrice}
                                      onChange={(value) => setDraft((current) => current ? { ...current, currency: value as UsageCurrency } : current)}
                                      options={[
                                        { value: 'USD', label: '美元 ($ / 1M)' },
                                        { value: 'CNY', label: '人民币 (¥ / 1M)' },
                                      ]}
                                    />
                                  </div>
                                  <label className="settings-field">
                                    <span>输入单价</span>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0"
                                      disabled={savingPrice}
                                      value={draft.input}
                                      placeholder="0"
                                      onChange={(event) => setDraft((current) => current ? { ...current, input: event.target.value } : current)}
                                    />
                                  </label>
                                  <label className="settings-field">
                                    <span>输出单价</span>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0"
                                      disabled={savingPrice}
                                      value={draft.output}
                                      placeholder="0"
                                      onChange={(event) => setDraft((current) => current ? { ...current, output: event.target.value } : current)}
                                    />
                                  </label>
                                  <label className="settings-field">
                                    <span>缓存读取</span>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0"
                                      disabled={savingPrice}
                                      value={draft.cacheRead}
                                      placeholder="0"
                                      onChange={(event) => setDraft((current) => current ? { ...current, cacheRead: event.target.value } : current)}
                                    />
                                  </label>
                                  <label className="settings-field">
                                    <span>缓存写入</span>
                                    <input
                                      type="number"
                                      step="any"
                                      min="0"
                                      disabled={savingPrice}
                                      value={draft.cacheWrite}
                                      placeholder="0"
                                      onChange={(event) => setDraft((current) => current ? { ...current, cacheWrite: event.target.value } : current)}
                                    />
                                  </label>
                                </>
                              )}

                              <div className="settings-field">
                                <span>历史请求费用</span>
                                <Select
                                  label="历史请求费用重算"
                                  value={draft.recalculate}
                                  disabled={savingPrice}
                                  onChange={(value) => setDraft((current) => current ? { ...current, recalculate: value as InlinePriceDraft['recalculate'] } : current)}
                                  options={[
                                    { value: 'unpriced', label: '同时补算未定价历史' },
                                    { value: 'all', label: '重算该模型全部历史' },
                                    { value: 'none', label: '仅对后续请求生效' },
                                  ]}
                                />
                              </div>
                            </div>

                            <div className="model-pricing-editor-footer">
                              <div className="model-pricing-editor-meta">
                                {item.effectivePricing.matchedRef && (
                                  <span>匹配目录：<code>{item.effectivePricing.matchedRef}</code></span>
                                )}
                                {item.pricing && (
                                  <button
                                    type="button"
                                    className="settings-text-button"
                                    disabled={savingPrice}
                                    onClick={() => void saveInlinePrice(item, true)}
                                  >
                                    <RotateCcw aria-hidden="true" />恢复继承目录价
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
                                  保存单价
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
