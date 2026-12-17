import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { DatePicker } from '../../shared/ui/DatePicker';
import { LoadingState } from '../../shared/ui/LoadingState';
import { Select } from '../../shared/ui/Select';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import { useSettingsToast } from '../../shared/settings/SettingsToast';
import { SettingsEmptyState } from '../../shared/settings/SettingsEmptyState';
import { errorText } from '../../shared/lib/error-text';
import { isComposingKey } from '../../shared/lib/keyboard-navigation';
import type {
  RequestEventFilterOptions,
  RequestEventItem,
  RequestEventOutcome,
  RequestEventSourceKind,
  RequestEventsPage,
  RequestEventsQuery,
  UsageCurrency,
} from '../../types/usage-types';
import { ALL_MODELS, dayFromToday, modelKey } from './usage-presentation';
import { RequestEventDetailDrawer } from './RequestEventDetailDrawer';
import {
  buildPaginationItems,
  formatCacheHitRate,
  formatCompactTokens,
  formatEventCost,
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatModelSubline,
  formatOutcome,
  formatSourceKind,
  formatSpeed,
  formatSummaryCost,
} from './request-events-presentation';
import './styles/request-events.css';

export type RequestEventsInitialFilter = {
  conversationId?: string;
  modelKey?: string;
  day?: string;
  workspace?: string;
};

type TimePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

const OUTCOME_OPTIONS: Array<{ value: RequestEventOutcome | 'all'; label: string }> = [
  { value: 'all', label: '全部结果' },
  { value: 'done', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'length', label: '触达上限' },
  { value: 'aborted', label: '已中断' },
];

const SOURCE_OPTIONS: Array<{ value: RequestEventSourceKind | 'all'; label: string }> = [
  { value: 'all', label: '全部来源' },
  { value: 'conversation', label: '项目线程' },
  { value: 'temporary', label: '临时对话' },
  { value: 'subagent', label: '子智能体' },
  { value: 'plan', label: '计划任务' },
  { value: 'compaction', label: '自动压缩' },
  { value: 'title', label: '自动命名' },
  { value: 'diagram', label: '画板图解' },
  { value: 'other', label: '其他' },
];

const PRICING_GROUP_OPTIONS = [
  { value: 'all', label: '全部计费类型' },
  { value: 'billed', label: '按量计费' },
  { value: 'plan', label: '套餐内' },
  { value: 'free', label: '免费 / 本地' },
  { value: 'unpriced', label: '未定价' },
] as const;

const TIME_PRESET_OPTIONS: Array<{ value: TimePreset; label: string }> = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '最近 7 天' },
  { value: '30d', label: '最近 30 天' },
  { value: 'custom', label: '自定义日期' },
];

const PAGE_SIZE_OPTIONS = [
  { value: '20', label: '20 条/页' },
  { value: '50', label: '50 条/页' },
  { value: '100', label: '100 条/页' },
];

export function RequestEventsSettings({
  active,
  initialFilter,
  onInitialFilterConsumed,
  onOpenExtensions,
  onOpenConversation,
}: {
  active: boolean;
  initialFilter?: RequestEventsInitialFilter;
  onInitialFilterConsumed?: () => void;
  onOpenExtensions?: () => void;
  onOpenConversation?: (conversationId: string) => void;
}) {
  const showToast = useSettingsToast();
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [selectedModel, setSelectedModel] = useState<string>(ALL_MODELS);
  const [selectedConversation, setSelectedConversation] = useState<string>('__all__');
  const [selectedOutcome, setSelectedOutcome] = useState<RequestEventOutcome | 'all'>('all');

  // Secondary filters
  const [moreOpen, setMoreOpen] = useState(false);
  const [timePreset, setTimePreset] = useState<TimePreset>('all');
  const [customFrom, setCustomFrom] = useState(() => dayFromToday(-6));
  const [customTo, setCustomTo] = useState(() => dayFromToday(0));
  const [selectedWorkspace, setSelectedWorkspace] = useState<string>('all');
  const [selectedSource, setSelectedSource] = useState<RequestEventSourceKind | 'all'>('all');
  const [selectedPricingGroup, setSelectedPricingGroup] = useState<'all' | 'billed' | 'plan' | 'free' | 'unpriced'>('all');
  const [lowCacheOnly, setLowCacheOnly] = useState(false);
  const [retriesOnly, setRetriesOnly] = useState(false);
  const [hasTraceOnly, setHasTraceOnly] = useState(false);

  // Currency settings popover
  const [currencyOpen, setCurrencyOpen] = useState(false);
  const [displayCurrency, setDisplayCurrency] = useState<UsageCurrency>('USD');
  const [usdToCnyRate, setUsdToCnyRate] = useState<number>(7.2);
  const [rateDraft, setRateDraft] = useState<string>('7.2');

  // Export menu
  const [exportOpen, setExportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Data state
  const [filters, setFilters] = useState<RequestEventFilterOptions | null>(null);
  const [page, setPage] = useState<RequestEventsPage | null>(null);
  const [items, setItems] = useState<RequestEventItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [pageSize, setPageSize] = useState(20);
  const [pageState, setPageState] = useState<{ page: number; filterKey: string }>({ page: 1, filterKey: '' });
  const [error, setError] = useState<string | null>(null);
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const [revision, setRevision] = useState(0);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const currencyRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const listTopRef = useRef<HTMLDivElement>(null);

  // Consume external deep-link filter (e.g. from Usage page or a Conversation)
  useEffect(() => {
    if (!initialFilter) return;
    if (initialFilter.conversationId) {
      setSelectedConversation(initialFilter.conversationId);
    } else {
      setSelectedConversation('__all__');
    }
    if (initialFilter.modelKey) {
      setSelectedModel(initialFilter.modelKey);
    } else if (initialFilter.conversationId || initialFilter.day) {
      setSelectedModel(ALL_MODELS);
    }
    if (initialFilter.day) {
      setTimePreset('custom');
      setCustomFrom(initialFilter.day);
      setCustomTo(initialFilter.day);
    } else if (initialFilter.conversationId) {
      setTimePreset('all');
    }
    if (initialFilter.workspace) {
      setSelectedWorkspace(initialFilter.workspace);
    }
    setSelectedOutcome('all');
    setSelectedRequestId(null);
    onInitialFilterConsumed?.();
  }, [initialFilter, onInitialFilterConsumed]);

  // Debounce search text
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Dismiss popovers on outside click
  useEffect(() => {
    if (!moreOpen && !currencyOpen && !exportOpen) return;
    const onPointer = (event: Event) => {
      const target = event.target as Node;
      // Select portals the listbox outside this panel. Its trigger still
      // owns the list, so keep the panel mounted until option click fires.
      const listId = target instanceof Element && target.closest('[role="listbox"]')?.id;
      const inside = (panel: HTMLElement | null) => panel?.contains(target)
        || (listId && panel?.querySelector(`[aria-controls="${CSS.escape(listId)}"]`));
      if (moreOpen && !inside(moreRef.current)) setMoreOpen(false);
      if (currencyOpen && !inside(currencyRef.current)) setCurrencyOpen(false);
      if (exportOpen && !inside(exportRef.current)) setExportOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        setCurrencyOpen(false);
        setExportOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen, currencyOpen, exportOpen]);

  // Subscribe to lightweight live request notifications
  useEffect(() => {
    if (!active) return;
    return window.piApi.onRequestEventRecorded(() => {
      setPendingNewCount((count) => count + 1);
    });
  }, [active]);

  const dateBounds = useMemo(() => {
    if (timePreset === 'today') {
      const today = dayFromToday(0);
      return { sinceDay: today, untilDay: today };
    }
    if (timePreset === '7d') {
      return { sinceDay: dayFromToday(-6), untilDay: dayFromToday(0) };
    }
    if (timePreset === '30d') {
      return { sinceDay: dayFromToday(-29), untilDay: dayFromToday(0) };
    }
    if (timePreset === 'custom') {
      return {
        sinceDay: customFrom && customTo && customFrom <= customTo ? customFrom : undefined,
        untilDay: customFrom && customTo && customFrom <= customTo ? customTo : undefined,
      };
    }
    return { sinceDay: undefined, untilDay: undefined };
  }, [timePreset, customFrom, customTo]);

  const activeQuery = useMemo<RequestEventsQuery>(() => ({
    query: debouncedQuery || undefined,
    modelKey: selectedModel !== ALL_MODELS ? selectedModel : undefined,
    conversationId: selectedConversation !== '__all__' ? selectedConversation : undefined,
    outcome: selectedOutcome !== 'all' ? selectedOutcome : undefined,
    workspace: selectedWorkspace !== 'all' ? selectedWorkspace : undefined,
    sourceKind: selectedSource !== 'all' ? selectedSource : undefined,
    pricingGroup: selectedPricingGroup !== 'all' ? selectedPricingGroup : undefined,
    sinceDay: dateBounds.sinceDay,
    untilDay: dateBounds.untilDay,
    lowCacheOnly: lowCacheOnly || undefined,
    retriesOnly: retriesOnly || undefined,
    hasTraceOnly: hasTraceOnly || undefined,
  }), [
    debouncedQuery,
    selectedModel,
    selectedConversation,
    selectedOutcome,
    selectedWorkspace,
    selectedSource,
    selectedPricingGroup,
    dateBounds.sinceDay,
    dateBounds.untilDay,
    lowCacheOnly,
    retriesOnly,
    hasTraceOnly,
  ]);

  const filterKey = useMemo(() => JSON.stringify(activeQuery), [activeQuery]);
  const currentPage = pageState.filterKey === filterKey ? pageState.page : 1;

  const secondaryFilterCount = (
    (timePreset !== 'all' ? 1 : 0)
    + (selectedWorkspace !== 'all' ? 1 : 0)
    + (selectedSource !== 'all' ? 1 : 0)
    + (selectedPricingGroup !== 'all' ? 1 : 0)
    + (lowCacheOnly ? 1 : 0)
    + (retriesOnly ? 1 : 0)
    + (hasTraceOnly ? 1 : 0)
  );

  const hasAnyFilter = Boolean(
    debouncedQuery
    || selectedModel !== ALL_MODELS
    || selectedConversation !== '__all__'
    || selectedOutcome !== 'all'
    || secondaryFilterCount > 0,
  );

  // Load filter options
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    window.piApi.usageRequestEventFilters({
      workspace: selectedWorkspace !== 'all' ? selectedWorkspace : undefined,
    }).then((result) => {
      if (disposed) return;
      setFilters(result);
      setDisplayCurrency(result.displayCurrency);
      setUsdToCnyRate(result.usdToCnyRate);
      setRateDraft(String(result.usdToCnyRate));
    }).catch(() => {});
    return () => { disposed = true; };
  }, [active, selectedWorkspace, revision]);

  // Load active page when filters, page, pageSize, or revision change
  useEffect(() => {
    if (!active) return;
    let disposed = false;
    setLoading(true);
    setError(null);
    window.piApi.usageRequestEvents({
      ...activeQuery,
      limit: pageSize,
      offset: (currentPage - 1) * pageSize,
    })
      .then((result) => {
        if (disposed) return;
        const maxPage = Math.max(1, Math.ceil((result.totalCount || 0) / pageSize));
        if (currentPage > maxPage) {
          setPageState({ page: maxPage, filterKey });
          return;
        }
        setPage(result);
        setItems(result.items);
        setDisplayCurrency(result.displayCurrency);
        setUsdToCnyRate(result.usdToCnyRate);
        setPendingNewCount(0);
      })
      .catch((cause) => {
        if (!disposed) setError(errorText(cause));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });
    return () => { disposed = true; };
  }, [active, activeQuery, currentPage, filterKey, pageSize, revision]);

  const goToPage = useCallback((nextPage: number) => {
    const totalPages = Math.max(1, Math.ceil((page?.totalCount || 0) / pageSize));
    const bounded = Math.min(totalPages, Math.max(1, nextPage));
    if (bounded === currentPage) return;
    setSelectedRequestId(null);
    setPageState({ page: bounded, filterKey });
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [currentPage, filterKey, page?.totalCount, pageSize]);

  const changePageSize = useCallback((nextSize: number) => {
    if (!Number.isFinite(nextSize) || nextSize === pageSize) return;
    setSelectedRequestId(null);
    setPageSize(nextSize);
    setPageState({ page: 1, filterKey });
  }, [filterKey, pageSize]);

  const refresh = useCallback(() => {
    setPendingNewCount(0);
    setPageState({ page: 1, filterKey });
    setRevision((v) => v + 1);
  }, [filterKey]);

  function resetAllFilters() {
    setSearchInput('');
    setDebouncedQuery('');
    setSelectedModel(ALL_MODELS);
    setSelectedConversation('__all__');
    setSelectedOutcome('all');
    setTimePreset('all');
    setSelectedWorkspace('all');
    setSelectedSource('all');
    setSelectedPricingGroup('all');
    setLowCacheOnly(false);
    setRetriesOnly(false);
    setHasTraceOnly(false);
    setMoreOpen(false);
  }

  async function changeCurrency(nextCurrency: UsageCurrency) {
    setDisplayCurrency(nextCurrency);
    try {
      const saved = await window.piApi.saveUsageCurrencySettings({ displayCurrency: nextCurrency });
      setDisplayCurrency(saved.displayCurrency);
      setUsdToCnyRate(saved.usdToCnyRate);
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function saveFxRate() {
    const parsed = Number(rateDraft);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000) {
      showToast('请输入有效的美元兑人民币汇率（例如 7.20）。', 'error');
      return;
    }
    try {
      const saved = await window.piApi.saveUsageCurrencySettings({ usdToCnyRate: parsed });
      setUsdToCnyRate(saved.usdToCnyRate);
      setRateDraft(String(saved.usdToCnyRate));
      setCurrencyOpen(false);
      showToast(`参考汇率已更新为 1 USD = ${saved.usdToCnyRate} CNY。`, 'success');
    } catch (cause) {
      showToast(errorText(cause), 'error');
    }
  }

  async function handleExport(format: 'csv' | 'json') {
    setExportOpen(false);
    if (exporting) return;
    setExporting(true);
    try {
      const result = await window.piApi.usageRequestEventsExport({ filter: activeQuery, format });
      if (!result.canceled) {
        showToast(`已导出 ${result.count} 条调用记录（${format.toUpperCase()}）。`, 'success');
      }
    } catch (cause) {
      showToast(errorText(cause), 'error');
    } finally {
      setExporting(false);
    }
  }

  const modelOptions = useMemo(() => [
    { value: ALL_MODELS, label: '全部模型' },
    ...(filters?.models || []).map((item) => ({
      value: modelKey(item.providerId, item.modelId),
      label: item.displayName,
      description: `${item.providerName}${item.enabled ? '' : ' · 已停用'}`,
    })),
  ], [filters?.models]);

  const conversationOptions = useMemo(() => {
    const list = filters?.conversations || [];
    const options = [
      { value: '__all__', label: '全部会话' },
      ...list.map((item) => ({
        value: item.id,
        label: item.title,
        description: [
          item.workspaceName || '未归属项目',
          `${item.requests} 次请求`,
          !item.exists ? '已删除' : item.archived ? '已归档' : '',
        ].filter(Boolean).join(' · '),
      })),
    ];
    // Preserve deep-linked conversation option even if outside top 100
    if (selectedConversation !== '__all__' && !options.some((o) => o.value === selectedConversation)) {
      options.splice(1, 0, {
        value: selectedConversation,
        label: '当前选定会话',
        description: selectedConversation,
      });
    }
    return options;
  }, [filters?.conversations, selectedConversation]);

  const projectOptions = useMemo(() => [
    { value: 'all', label: '全部项目' },
    ...(filters?.projects || []).map((p) => ({
      value: p.workspace,
      label: p.removed ? `${p.name}（已移除）` : p.name,
    })),
  ], [filters?.projects]);

  const selectedIndex = selectedRequestId ? items.findIndex((item) => item.requestId === selectedRequestId) : -1;
  const selectedEvent = selectedIndex >= 0 ? items[selectedIndex] : null;
  const lockedConversation = selectedConversation !== '__all__';

  const summary = page?.summary;
  const successRate = summary && summary.totalRequests > 0
    ? ((summary.successCount / summary.totalRequests) * 100).toFixed(1)
    : null;
  const avgHit = summary ? formatCacheHitRate(summary.avgCacheHitRatio) : null;
  const isCompletelyEmpty = Boolean(page && page.totalCount === 0 && !hasAnyFilter);

  return (
    <div className="settings-preference-page request-events-page">
      <SettingsPageHeader
        iconPosition="end"
        iconName="request-events"
        title="调用记录"
        meta="查看每次回复的耗时、速度与费用明细。"
      />

      <div className="request-events-shell">
        {/* Two-row compact toolbar tailored to 740px settings column */}
        <div className="request-events-toolbar">
          <div className="request-events-toolbar-top">
            <label className="request-events-search">
              <Search aria-hidden="true" />
              <input
                ref={searchRef}
                type="search"
                aria-label="搜索调用记录"
                placeholder="搜索模型、会话或错误信息…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposingKey(e.nativeEvent)) return;
                  if (e.key === 'Escape' && searchInput) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchInput('');
                  }
                }}
              />
              {searchInput && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="清空搜索"
                  onClick={() => { setSearchInput(''); searchRef.current?.focus(); }}
                >
                  <X aria-hidden="true" />
                </button>
              )}
            </label>

            <div className="request-events-actions">
              <div className="req-popover-anchor" ref={moreRef}>
                <button
                  type="button"
                  className={`req-toolbar-pill${secondaryFilterCount > 0 ? ' is-active' : ''}`}
                  aria-expanded={moreOpen}
                  aria-label="更多筛选条件"
                  title="更多筛选（时间、项目、来源、计费类型）"
                  onClick={() => setMoreOpen((v) => !v)}
                >
                  <SlidersHorizontal aria-hidden="true" />
                  {secondaryFilterCount > 0 && <span className="req-filter-badge">{secondaryFilterCount}</span>}
                </button>
                {moreOpen && (
                  <div className="req-popover-panel" role="dialog" aria-label="更多筛选条件">
                    <div className="req-popover-row">
                      <span>时间范围</span>
                      <Select
                        label="时间范围"
                        value={timePreset}
                        onChange={(v) => setTimePreset(v as TimePreset)}
                        options={TIME_PRESET_OPTIONS}
                      />
                    </div>
                    {timePreset === 'custom' && (
                      <div className="req-popover-dates">
                        <DatePicker label="开始日期" value={customFrom} max={customTo} onChange={setCustomFrom} />
                        <span>至</span>
                        <DatePicker label="结束日期" value={customTo} min={customFrom} onChange={setCustomTo} />
                      </div>
                    )}
                    <div className="req-popover-row">
                      <span>所属项目</span>
                      <Select
                        label="按项目筛选"
                        value={selectedWorkspace}
                        onChange={setSelectedWorkspace}
                        options={projectOptions}
                      />
                    </div>
                    <div className="req-popover-row">
                      <span>请求来源</span>
                      <Select
                        label="按来源筛选"
                        value={selectedSource}
                        onChange={(v) => setSelectedSource(v as RequestEventSourceKind | 'all')}
                        options={SOURCE_OPTIONS}
                      />
                    </div>
                    <div className="req-popover-row">
                      <span>计费类型</span>
                      <Select
                        label="按计费类型筛选"
                        value={selectedPricingGroup}
                        onChange={(v) => setSelectedPricingGroup(v as typeof selectedPricingGroup)}
                        options={[...PRICING_GROUP_OPTIONS]}
                      />
                    </div>
                    <div className="req-popover-checks">
                      <label>
                        <input type="checkbox" checked={lowCacheOnly} onChange={(e) => setLowCacheOnly(e.target.checked)} />
                        <span>仅看低缓存命中（&lt; 50%）</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={retriesOnly} onChange={(e) => setRetriesOnly(e.target.checked)} />
                        <span>仅看重试请求</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={hasTraceOnly} onChange={(e) => setHasTraceOnly(e.target.checked)} />
                        <span>仅看含载荷快照</span>
                      </label>
                    </div>
                    {hasAnyFilter && (
                      <div className="req-popover-footer">
                        <button type="button" className="text-button" onClick={resetAllFilters}>重置全部筛选</button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="req-popover-anchor" ref={currencyRef}>
                <button
                  type="button"
                  className="req-toolbar-pill"
                  aria-expanded={currencyOpen}
                  title={`当前显示币种：${displayCurrency}（参考汇率 1 USD = ${usdToCnyRate} CNY）`}
                  onClick={() => setCurrencyOpen((v) => !v)}
                >
                  {displayCurrency === 'CNY' ? '¥ CNY' : '$ USD'}
                </button>
                {currencyOpen && (
                  <div className="req-popover-panel is-currency" role="dialog" aria-label="显示币种与汇率">
                    <div className="req-currency-switch" role="group" aria-label="选择显示币种">
                      <button
                        type="button"
                        aria-pressed={displayCurrency === 'USD'}
                        onClick={() => void changeCurrency('USD')}
                      >
                        USD ($)
                      </button>
                      <button
                        type="button"
                        aria-pressed={displayCurrency === 'CNY'}
                        onClick={() => void changeCurrency('CNY')}
                      >
                        CNY (¥)
                      </button>
                    </div>
                    <label className="req-fx-field">
                      <span>参考汇率（1 USD = ? CNY）</span>
                      <div className="req-fx-input-row">
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={rateDraft}
                          onChange={(e) => setRateDraft(e.target.value)}
                        />
                        <button type="button" className="settings-outline" onClick={() => void saveFxRate()}>应用</button>
                      </div>
                    </label>
                    <p className="req-fx-hint">原生人民币计价请求切至 CNY 时直接展示原值，无汇率折算损耗。</p>
                  </div>
                )}
              </div>

              <div className="req-popover-anchor" ref={exportRef}>
                <button
                  type="button"
                  className="req-toolbar-pill"
                  aria-expanded={exportOpen}
                  disabled={exporting || !page || page.totalCount === 0}
                  title="导出当前筛选结果"
                  onClick={() => setExportOpen((v) => !v)}
                >
                  <Download aria-hidden="true" />
                </button>
                {exportOpen && (
                  <div className="req-popover-panel is-export" role="menu">
                    <button type="button" role="menuitem" onClick={() => void handleExport('csv')}>导出 CSV 表格</button>
                    <button type="button" role="menuitem" onClick={() => void handleExport('json')}>导出 JSON 明细</button>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="req-toolbar-pill"
                disabled={loading}
                aria-label="刷新调用记录"
                title="刷新"
                onClick={refresh}
              >
                <RefreshCw aria-hidden="true" className={loading ? 'spin' : undefined} />
              </button>
            </div>
          </div>

          <div className="request-events-filters">
            <Select
              className="req-filter-select"
              label="按模型筛选"
              value={selectedModel}
              onChange={setSelectedModel}
              options={modelOptions}
            />
            <Select
              className="req-filter-select"
              label="按会话筛选"
              value={selectedConversation}
              onChange={setSelectedConversation}
              options={conversationOptions}
            />
            <Select
              className="req-filter-select"
              label="按结果筛选"
              value={selectedOutcome}
              onChange={(val) => setSelectedOutcome(val as RequestEventOutcome | 'all')}
              options={OUTCOME_OPTIONS}
            />
          </div>
        </div>

        {page && !page.collectionEnabled && (
          <div className="usage-collection-note" role="status">
            <span>请求采集已关闭。历史记录会保留；重新开启内置 Studio Metrics 后继续记录新请求。</span>
            {onOpenExtensions && (
              <button type="button" className="settings-text-button" onClick={onOpenExtensions}>前往扩展</button>
            )}
          </div>
        )}

        {pendingNewCount > 0 && (
          <button type="button" className="req-new-events-banner" onClick={refresh}>
            <RefreshCw aria-hidden="true" />
            <span>有 {pendingNewCount} 条新请求记录，点击刷新</span>
          </button>
        )}

        {error && (
          <div className="usage-read-error" role="alert">
            <span>调用记录读取失败：{error}</span>
            <button type="button" className="settings-text-button" onClick={refresh}>重试</button>
          </div>
        )}

        {/* Main full-width table card (detail opens in a right slide-over drawer) */}
        <div className="request-events-workspace">
          <div className="request-events-table-card">
            {summary && summary.totalRequests > 0 && (
              <div className="request-events-kpi-strip" aria-live="polite">
                <span>共 <strong>{formatExactTokens(summary.totalRequests)}</strong> 条</span>
                <span className="req-kpi-sep">·</span>
                <span>成功率 <strong>{successRate}%</strong></span>
                {avgHit && avgHit.tone !== 'none' && (
                  <>
                    <span className="req-kpi-sep">·</span>
                    <span>平均缓存命中 <strong className={`is-hit-${avgHit.tone}`}>{avgHit.label}</strong></span>
                  </>
                )}
                {summary.medianDurationMs !== null && (
                  <>
                    <span className="req-kpi-sep">·</span>
                    <span>中位耗时 <strong>{formatLatency(summary.medianDurationMs)}</strong></span>
                  </>
                )}
                <span className="req-kpi-sep">·</span>
                <span>费用 <strong>{formatSummaryCost(summary, displayCurrency, usdToCnyRate)}</strong></span>
                {(summary.planCount > 0 || summary.unpricedCount > 0) && (
                  <span className="req-kpi-footnote">
                    （{[
                      summary.planCount > 0 ? `含 ${summary.planCount} 次套餐内` : '',
                      summary.unpricedCount > 0 ? `${summary.unpricedCount} 条未定价` : '',
                    ].filter(Boolean).join(' · ')}）
                  </span>
                )}
                {hasAnyFilter && (
                  <button type="button" className="text-button req-kpi-clear" onClick={resetAllFilters}>清除筛选</button>
                )}
              </div>
            )}

            {loading && !page ? (
              <div className="request-events-loading">
                <LoadingState variant="section">正在读取调用记录…</LoadingState>
              </div>
            ) : isCompletelyEmpty ? (
              <SettingsEmptyState role="status" variant="panel"
                scene={page?.collectionEnabled !== false ? 'request-events' : 'paused'}
                title={page?.collectionEnabled !== false ? '尚无调用记录' : '调用采集已关闭'}
                description={page?.collectionEnabled !== false
                  ? '发送消息后，可查看每次模型调用的延迟、吞吐、缓存命中与费用。'
                  : '在扩展中重新开启 Studio Metrics 即可记录模型请求。'}
                actions={page?.collectionEnabled === false && onOpenExtensions && (
                  <button type="button" className="settings-outline" onClick={onOpenExtensions}>前往扩展</button>
                )}
              />
            ) : items.length === 0 ? (
              <div className="request-events-empty-filter" role="status">
                <strong>没有符合条件的调用记录</strong>
                <button type="button" className="text-button" onClick={resetAllFilters}>清除全部筛选</button>
              </div>
            ) : (
              <>
                <div ref={listTopRef} className={`request-events-list${loading ? ' is-paging' : ''}`} role="list" aria-label="调用记录列表">
                  {items.map((event) => {
                    const outcome = formatOutcome(event.outcome);
                    const hit = formatCacheHitRate(event.cacheHitRatio);
                    const cost = formatEventCost(event, displayCurrency, usdToCnyRate);
                    const subline = formatModelSubline(event, lockedConversation);
                    const selected = event.requestId === selectedRequestId;
                    const speedText = formatSpeed(event.tps, event.outputTokens, event.usageIncomplete);
                    const latencyText = formatLatency(event.durationMs);
                    const fullTime = formatEventTime(event.startedAt);
                    const [datePart, clockPart] = fullTime.includes(' ') ? fullTime.split(' ') : ['', fullTime];
                    const shortDate = datePart.length >= 10 ? datePart.slice(5) : datePart;
                    const hasCache = !event.usageIncomplete && (event.cacheReadTokens > 0 || event.cacheWriteTokens > 0);
                    const rowTitle = [
                      `${event.providerName} · ${event.providerId}/${event.modelId}`,
                      `${fullTime} → ${formatEventTime(event.finishedAt)}`,
                      event.conversationTitle ? `会话 ${event.conversationTitle}` : formatSourceKind(event.sourceKind),
                    ].filter(Boolean).join('\n');

                    return (
                      <button
                        key={event.requestId}
                        type="button"
                        role="listitem"
                        className={`req-event-row${selected ? ' is-selected' : ''}`}
                        aria-current={selected ? 'true' : undefined}
                        title={rowTitle}
                        onClick={() => setSelectedRequestId(selected ? null : event.requestId)}
                      >
                        <div className="req-event-main">
                          <div className="req-event-head">
                            <i className={`req-status-dot is-${outcome.tone}`} aria-label={outcome.label} />
                            <strong className="req-model-main">{formatModelHeading(event)}</strong>
                            {event.outcome !== 'done' && (
                              <span className={`req-outcome-badge is-${outcome.tone}`}>{outcome.label}</span>
                            )}
                          </div>
                          <div className="req-event-meta">
                            <span className="req-event-time">{shortDate ? `${shortDate} ${clockPart}` : clockPart}</span>
                            {subline && (
                              <>
                                <span className="req-meta-sep" aria-hidden="true">·</span>
                                <span className="req-event-sub">{subline}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="req-event-metrics">
                          <div className="req-event-primary">
                            {speedText !== '—' && <span className="req-speed-main">{speedText}</span>}
                            <span className="req-metric-muted">{latencyText}</span>
                            <span className={`is-cost-${cost.tone}`} title={cost.title}>
                              {cost.tone === 'plan' || cost.tone === 'free'
                                ? <span className={`req-cost-chip is-${cost.tone}`}>{cost.label}</span>
                                : <span className="req-cost-value">{cost.label}</span>}
                            </span>
                            <ChevronRight className="req-row-chevron" aria-hidden="true" />
                          </div>
                          <div className="req-event-secondary">
                            {event.usageIncomplete ? (
                              <span className="req-token-muted">用量未返回</span>
                            ) : (
                              <>
                                <span><em>入</em> {formatCompactTokens(event.inputTokens)}</span>
                                <span className="req-token-sep">·</span>
                                <span><em>出</em> {formatCompactTokens(event.outputTokens)}</span>
                                {hasCache && (
                                  <>
                                    <span className="req-token-sep">·</span>
                                    <span>
                                      <em>缓存</em> {formatCompactTokens(event.cacheReadTokens)}
                                      {hit.tone !== 'none' && (
                                        <> <strong className={`is-hit-${hit.tone}`}>{hit.label}</strong></>
                                      )}
                                    </span>
                                  </>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {(() => {
                  const totalCount = page?.totalCount || items.length;
                  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
                  const rangeStart = totalCount === 0 ? 0 : (currentPage - 1) * pageSize + 1;
                  const rangeEnd = Math.min(totalCount, rangeStart + items.length - 1);
                  const paginationTokens = buildPaginationItems(currentPage, totalPages);
                  return (
                    <footer className="request-events-footer">
                      <span className="req-pagination-summary">
                        第 {formatExactTokens(rangeStart)}–{formatExactTokens(rangeEnd)} 条，共 {formatExactTokens(totalCount)} 条
                      </span>

                      <div className="req-pagination-controls">
                        <div className="req-page-size">
                          <Select
                            label="每页显示条数"
                            value={String(pageSize)}
                            options={PAGE_SIZE_OPTIONS}
                            onChange={(val) => changePageSize(Number(val))}
                          />
                        </div>

                        {totalPages > 1 && (
                          <nav className="req-pagination-nav" aria-label="调用记录分页">
                            <button
                              type="button"
                              className="req-page-btn"
                              aria-label="上一页"
                              title="上一页"
                              disabled={loading || currentPage <= 1}
                              onClick={() => goToPage(currentPage - 1)}
                            >
                              <ChevronLeft aria-hidden="true" />
                            </button>
                            {paginationTokens.map((token, idx) => (
                              token === 'ellipsis' ? (
                                <span key={`ellipsis-${idx}`} className="req-page-ellipsis" aria-hidden="true">…</span>
                              ) : (
                                <button
                                  key={token}
                                  type="button"
                                  className={`req-page-btn${token === currentPage ? ' is-active' : ''}`}
                                  aria-label={`第 ${token} 页`}
                                  aria-current={token === currentPage ? 'page' : undefined}
                                  disabled={loading}
                                  onClick={() => goToPage(token)}
                                >
                                  {token}
                                </button>
                              )
                            ))}
                            <button
                              type="button"
                              className="req-page-btn"
                              aria-label="下一页"
                              title="下一页"
                              disabled={loading || currentPage >= totalPages}
                              onClick={() => goToPage(currentPage + 1)}
                            >
                              <ChevronRight aria-hidden="true" />
                            </button>
                          </nav>
                        )}
                      </div>
                    </footer>
                  );
                })()}
              </>
            )}
          </div>

          {selectedEvent && (
            <RequestEventDetailDrawer
              event={selectedEvent}
              displayCurrency={displayCurrency}
              usdToCnyRate={usdToCnyRate}
              index={selectedIndex}
              count={items.length}
              onMove={(dir) => {
                const target = items[selectedIndex + dir];
                if (target) setSelectedRequestId(target.requestId);
              }}
              onClose={() => setSelectedRequestId(null)}
              onOpenConversation={onOpenConversation}
              onPricingUpdated={(count) => {
                showToast(
                  count > 0
                    ? `模型单价已保存，并已重算 ${count} 条历史记录。`
                    : '模型单价已保存，将应用于后续请求。',
                  'success',
                );
                refresh();
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
