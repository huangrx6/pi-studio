import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Folder, RefreshCw } from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { UsageEmptyVisual } from '../../shared/settings/SettingsEmptyVisuals';
import type { UsageAnalyticsSnapshot, UsageCurrency, UsageProject, UsageTotals } from '../../types/usage-types';
import type { RequestEventsInitialFilter } from './RequestEventsSettings';
import { DatePicker } from '../../shared/ui/DatePicker';
import { InfoHint } from '../../shared/ui/InfoHint';
import { Select } from '../../shared/ui/Select';
import { SettingsPageHeader } from '../../shared/settings/SettingsPageHeader';
import {
  ALL_MODELS, dayFromToday, dayKey, heatLevel, heatmapDates, heatmapNavigation,
  modelKey, shareLabel, shareOf, tokenParts, usageModelWindow, type ModelRange,
} from './usage-presentation';
import { useUsageResource } from './use-usage-resource';
import { UsageSparkline } from './UsageSparkline';
import './styles/usage-settings.css';

const RANGE_OPTIONS = [90, 180, 365] as const;
const DAY_LABELS = ['一', '', '三', '', '五', '', '日'];
const MODEL_RANGES: { value: ModelRange; label: string }[] = [
  { value: 'all', label: '全部时间' }, { value: 'today', label: '今天' },
  { value: '7', label: '7 天' }, { value: '30', label: '30 天' },
  { value: '90', label: '90 天' }, { value: '365', label: '1 年' }, { value: 'custom', label: '自定义' },
];
const exactNumber = (value: number) => new Intl.NumberFormat('zh-CN').format(value || 0);
function tokenNumber(value: number): string {
  return new Intl.NumberFormat('zh-CN', { notation: value >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: value >= 1_000_000 ? 2 : 1 }).format(value || 0);
}
function costNumber(value: number, currency: UsageCurrency = 'USD', fxRate = 7.2): string {
  const scaled = currency === 'CNY' ? (value || 0) * fxRate : (value || 0);
  const symbol = currency === 'CNY' ? '¥' : '$';
  if (!scaled) return `${symbol}0`;
  if (scaled > 0 && scaled < .0001) return `<${symbol}0.0001`;
  return `${symbol}${scaled.toFixed(scaled < .01 ? 4 : 2)}`;
}
function dateLabel(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' }).format(new Date(`${value}T00:00:00`));
}
function TokenSplit({ totals }: { totals: UsageTotals }) {
  const parts = tokenParts(totals);
  return <div className="usage-token-split" aria-label="所选日期范围的 Token 构成">
    <div className="usage-token-bar" aria-hidden="true">{parts.map(part => <i className={part.className} key={part.label} style={{ width: `${part.share * 100}%` }} />)}</div>
    <div className="usage-token-legend">{parts.map(part => <span key={part.label} title={`${part.label} ${exactNumber(part.value)} tokens`}>
      <i className={part.className} aria-hidden="true" /><span>{part.label}</span><strong>{tokenNumber(part.value)}</strong>
    </span>)}</div>
  </div>;
}
function ResourceStatus({ pending, error, hasData, onRetry, label }: {
  pending: boolean; error: string | null; hasData: boolean; onRetry: () => void; label: string;
}) {
  if (error) return <div className="usage-read-error" role="alert"><span>{label}读取失败：{error}{hasData ? '（以下显示上次读取结果）' : ''}</span><button type="button" className="settings-text-button" onClick={onRetry}>重试{label}</button></div>;
  if (pending) return <LoadingState variant={hasData ? 'inline' : 'section'} className="usage-loading">{hasData ? `正在更新${label}，以下显示上次读取结果…` : `正在读取${label}…`}</LoadingState>;
  return null;
}

function UsageHeatmap({ snapshot, modelFilter, onModelFilterChange, onOpenDayEvents }: {
  snapshot: UsageAnalyticsSnapshot;
  modelFilter: string;
  onModelFilterChange: (key: string) => void;
  onOpenDayEvents?: (day: string) => void;
}) {
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const positioned = useRef({ range: '', width: 0 });
  const selectedModel = snapshot.filterModels.find(item => modelKey(item.providerId, item.modelId) === modelFilter);
  // Removed models with history normally remain in filterModels. A vanished filter
  // must visibly fall back to "all", never keep a selected label over all-model values.
  const effectiveFilter = selectedModel ? modelFilter : ALL_MODELS;
  const filterLabel = selectedModel ? `${selectedModel.providerName} · ${selectedModel.displayName}` : '全部模型';
  const dailyByDate = useMemo(() => new Map(
    (effectiveFilter === ALL_MODELS ? snapshot.daily : snapshot.dailyModels.filter(item => modelKey(item.providerId, item.modelId) === effectiveFilter)).map(item => [item.day, item]),
  ), [snapshot, effectiveFilter]);
  const dates = useMemo(() => heatmapDates(snapshot), [snapshot]);
  const activeDates = useMemo(() => dates.filter(date => date >= snapshot.sinceDay), [dates, snapshot.sinceDay]);
  const lastDay = activeDates.at(-1) || '';
  const activeDay = selectedDay && activeDates.includes(selectedDay) ? selectedDay : lastDay;
  useLayoutEffect(() => {
    const rangeKey = `${snapshot.sinceDay}:${lastDay}:${snapshot.days}`;
    const scroller = scrollRef.current;
    const cell = gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${activeDay}"]`);
    if (!scroller || !cell) return;
    const revealDay = () => {
      const width = scroller.clientWidth;
      if (!width || (positioned.current.range === rangeKey && positioned.current.width === width)) return;
      positioned.current = { range: rangeKey, width };
      const viewport = scroller.getBoundingClientRect();
      const target = cell.getBoundingClientRect();
      if (target.right > viewport.right) scroller.scrollLeft += target.right - viewport.right;
      else if (target.left < viewport.left) scroller.scrollLeft -= viewport.left - target.left;
    };
    revealDay();
    const observer = new ResizeObserver(revealDay);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [snapshot.sinceDay, snapshot.days, lastDay, activeDay]);
  const detailDay = hoveredDay && activeDates.includes(hoveredDay) ? hoveredDay : activeDay;
  const selected = dailyByDate.get(detailDay);
  const maximum = Math.max(0, ...[...dailyByDate.values()].map(item => item.totalTokens));
  function navigate(event: KeyboardEvent<HTMLButtonElement>, date: string) {
    const next = heatmapNavigation(activeDates, date, event.key);
    if (!next) return;
    event.preventDefault();
    setSelectedDay(next);
    setHoveredDay(null);
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${next}"]`)?.focus();
  }
  return <section className="usage-heatmap-card" aria-labelledby="usage-daily-title">
    <header className="usage-section-head">
      <h3 id="usage-daily-title">每日趋势</h3>
      {snapshot.filterModels.length > 0 && <Select className="usage-model-filter"
        label="按模型筛选热力图"
        value={effectiveFilter}
        onChange={onModelFilterChange}
        options={[
          { value: ALL_MODELS, label: '全部模型' },
          ...snapshot.filterModels.map(item => ({
            value: modelKey(item.providerId, item.modelId),
            label: item.displayName,
            description: `${item.providerName}${item.enabled ? '' : ' · 已停用'}`,
          })),
        ]}
      />}
    </header>
    <div className={`usage-heatmap-layout is-days-${snapshot.days}`}>
      <div className="usage-calendar">
        <div className="usage-heatmap-days" aria-hidden="true">{DAY_LABELS.map((label, index) => <span key={index}>{label}</span>)}</div>
        <div ref={scrollRef} className="usage-heatmap-scroll">
          <div ref={gridRef} className="usage-heatmap-grid" style={{ '--usage-weeks': Math.max(1, Math.ceil(dates.length / 7)) } as CSSProperties} role="group" aria-label={`${filterLabel}，${snapshot.days} 天 Token 使用量；上下键移动一天，左右键移动一周`} onMouseLeave={() => setHoveredDay(null)}>
            {dates.map(date => {
              const item = dailyByDate.get(date);
              const inRange = date >= snapshot.sinceDay;
              const description = `${dateLabel(date)}，${exactNumber(item?.totalTokens || 0)} tokens，${exactNumber(item?.requests || 0)} 次请求`;
              return <button type="button" key={date} data-date={date} title={description} aria-label={description} aria-pressed={activeDay === date} tabIndex={activeDay === date ? 0 : -1} disabled={!inRange}
                className={`usage-heat-cell level-${heatLevel(item?.totalTokens || 0, maximum)} ${inRange ? '' : 'is-outside'} ${activeDay === date ? 'is-selected' : ''}`}
                onFocus={() => { setSelectedDay(date); setHoveredDay(null); }} onMouseEnter={() => setHoveredDay(date)} onClick={() => setSelectedDay(date)} onKeyDown={event => navigate(event, date)} />;
            })}
          </div>
        </div>
      </div>
      <div className="usage-legend"><span>每日最高 {tokenNumber(maximum)} tokens</span><span className="usage-legend-scale">少{[0, 1, 2, 3, 4].map(level => <i aria-hidden="true" className={`level-${level}`} key={level} />)}多</span></div>
    </div>
    <div className="usage-day-detail" aria-live="polite">
      {detailDay ? <>
        <div><span>{dateLabel(detailDay)}</span><div className="usage-day-parts">
          <span>输入 {tokenNumber(selected?.input || 0)}</span><span>输出 {tokenNumber(selected?.output || 0)}</span>
          <span>缓存 {tokenNumber((selected?.cacheRead || 0) + (selected?.cacheWrite || 0))}</span>
        </div></div>
        <div className="usage-day-value"><strong title={exactNumber(selected?.totalTokens || 0)}>{tokenNumber(selected?.totalTokens || 0)} tokens</strong>
          {onOpenDayEvents && (selected?.requests || 0) > 0
            ? <button type="button" className="settings-text-button" onClick={() => onOpenDayEvents(detailDay)}>{exactNumber(selected?.requests || 0)} 次请求 →</button>
            : <span>{exactNumber(selected?.requests || 0)} 次请求</span>}</div>
      </> : <span>暂无每日数据</span>}
    </div>
  </section>;
}

export function UsageSettings({ active, includeRemoved, onIncludeRemovedChange, onOpenExtensions, onOpenRequestEvents, onOpenModelPricing }: {
  active: boolean;
  includeRemoved: boolean;
  onIncludeRemovedChange: (value: boolean) => void;
  onOpenExtensions?: () => void;
  onOpenRequestEvents?: (filter?: RequestEventsInitialFilter) => void;
  onOpenModelPricing?: (modelRef?: string) => void;
}) {
  const [days, setDays] = useState<number>(365);
  const [project, setProject] = useState('all');
  const [projects, setProjects] = useState<UsageProject[]>([]);
  const [displayCurrency, setDisplayCurrency] = useState<UsageCurrency>('USD');
  const [usdToCnyRate, setUsdToCnyRate] = useState<number>(7.2);
  const projectOptions = useMemo(() => {
    const visible = projects.filter(p => includeRemoved || !p.removed);
    const names = new Set<string>(), duplicates = new Set<string>();
    for (const p of visible) {
      if (names.has(p.name)) duplicates.add(p.name);
      names.add(p.name);
    }
    return [{ value: 'all', label: '全部项目' }, ...visible.map(p => ({
      value: p.workspace, label: p.removed ? `${p.name}（已移除）` : p.name,
      description: !p.workspace ? '缺少可核实项目的使用记录' : duplicates.has(p.name) ? p.workspace : undefined,
    }))];
  }, [projects, includeRemoved]);
  const scope = useMemo(() => ({ workspace: project === 'all' ? undefined : project, includeRemoved }), [project, includeRemoved]);
  const [modelFilter, setModelFilter] = useState(ALL_MODELS);
  const [modelRange, setModelRange] = useState<ModelRange>('all');
  const [customFrom, setCustomFrom] = useState(() => dayFromToday(-29));
  const [customTo, setCustomTo] = useState(() => dayFromToday(0));
  const [summaryRequest, setSummaryRequest] = useState(0);
  const [mixRequest, setMixRequest] = useState(0);
  const loadSummary = useCallback(() => window.piApi.usageSummary({ days, ...scope }), [days, scope]);
  const summary = useUsageResource(active, JSON.stringify([days, scope]), summaryRequest, loadSummary);
  const snapshot = summary.value;
  useEffect(() => {
    if (!snapshot) return;
    setProjects(snapshot.projects);
    if (snapshot.currency) {
      setDisplayCurrency(snapshot.currency.displayCurrency);
      setUsdToCnyRate(snapshot.currency.usdToCnyRate);
    }
    if (project !== 'all' && !snapshot.projects.some(p => p.workspace === project && (includeRemoved || !p.removed))) setProject('all');
  }, [snapshot, project, includeRemoved]);
  async function toggleDisplayCurrency() {
    const next: UsageCurrency = displayCurrency === 'USD' ? 'CNY' : 'USD';
    setDisplayCurrency(next);
    try {
      const saved = await window.piApi.saveUsageCurrencySettings({ displayCurrency: next });
      setDisplayCurrency(saved.displayCurrency);
      setUsdToCnyRate(saved.usdToCnyRate);
    } catch { /* keep optimistic toggle */ }
  }
  useEffect(() => {
    if (snapshot && modelFilter !== ALL_MODELS && !snapshot.filterModels.some(item => modelKey(item.providerId, item.modelId) === modelFilter)) setModelFilter(ALL_MODELS);
  }, [snapshot, modelFilter]);
  // Recompute "today" on explicit refresh/reopening, including across midnight.
  const modelWindow = useMemo(() => usageModelWindow(modelRange, customFrom, customTo), [modelRange, customFrom, customTo, mixRequest, active]);
  const loadMix = useCallback(() => window.piApi.usageModels({ ...modelWindow, ...scope }), [modelWindow, scope]);
  const mixState = useUsageResource(active && Boolean(modelWindow), JSON.stringify([modelWindow, scope]), mixRequest, loadMix);
  const mix = modelWindow ? mixState.value : null;
  const refreshing = summary.pending || (Boolean(modelWindow) && mixState.pending);
  const empty = Boolean(snapshot && snapshot.allTime.totalTokens === 0 && snapshot.allTime.requests === 0);
  function refresh() { setSummaryRequest(value => value + 1); setMixRequest(value => value + 1); }
  return <div className="settings-preference-page usage-settings">
    <SettingsPageHeader iconPosition="end" title="Token 使用量" meta="按本地日期汇总各项目的请求、Token 和估算成本。"
      icon={<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 28h28M6 23v-7m7 7V7m7 16V12" /><path d="M27 23V3" stroke="var(--accent)" />
      </svg>} />
    <div className="settings-preference-groups">
      <div className="settings-preference-card usage-project-filter" role="group" aria-label="用量统计范围">
        <Select label="按项目筛选使用量" leadingIcon={<Folder />} value={project} onChange={setProject}
          menuClassName="usage-project-menu" options={projectOptions} />
        {projects.some(p => p.removed) && <label className="usage-include-removed" title="已从侧栏移除但仍保留用量记录的项目">
          <input type="checkbox" checked={includeRemoved} onChange={event => {
            const checked = event.target.checked;
            if (!checked && projects.some(p => p.workspace === project && p.removed)) setProject('all');
            onIncludeRemovedChange(checked);
          }} />
          <span>包括已移除项目</span>
        </label>}
        <div className="usage-refresh">
          {snapshot && <span>更新于 {new Date(snapshot.generatedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</span>}
          {onOpenModelPricing && (
            <button
              type="button"
              className="settings-outline"
              title="查看和校准各模型的每百万 Token 单价与汇率"
              onClick={() => onOpenModelPricing()}
            >
              模型价格
            </button>
          )}
          <button
            type="button"
            className="settings-outline"
            title={`点击切换费用显示币种（当前 ${displayCurrency}，参考汇率 1 USD = ${usdToCnyRate} CNY）`}
            onClick={() => void toggleDisplayCurrency()}
          >
            {displayCurrency === 'CNY' ? '¥ CNY' : '$ USD'}
          </button>
          <button type="button" className="settings-outline" disabled={refreshing} onClick={refresh}><RefreshCw aria-hidden="true" className={refreshing ? 'spin' : undefined} />刷新</button>
        </div>
      </div>
      <section className="settings-preference-card usage-summary-section" aria-label="Token 使用概览" aria-busy={summary.pending}>
        <header className="usage-section-head">
          <div><h2>近期用量</h2>{snapshot && !empty && <p className="usage-window-label">{snapshot.sinceDay} 至 {dayKey(new Date(snapshot.generatedAt))} · 全部模型</p>}</div>
          {!empty && <div className="settings-segments usage-range-switch" role="group" aria-label="热力图日期范围">{RANGE_OPTIONS.map(option => <button type="button" key={option} aria-pressed={days === option} onClick={() => setDays(option)}>{option === 365 ? '1 年' : `${option} 天`}</button>)}</div>}
        </header>
        <ResourceStatus label="用量" pending={summary.pending} error={summary.error} hasData={Boolean(snapshot)} onRetry={() => setSummaryRequest(value => value + 1)} />
        {snapshot && (empty
          ? <div className="usage-empty-state" role="status">
              <div className="usage-empty-visual" aria-hidden="true">
                <UsageEmptyVisual paused={!snapshot.collection.enabled} />
              </div>
              <strong>{snapshot.collection.enabled ? '还没有使用记录' : '用量采集已关闭'}</strong>
              <span>{snapshot.collection.enabled
                ? '开始对话后，这里会显示按本地日期汇总的 Token 和请求。'
                : '历史数据会保留。可在扩展页重新开启内置的 Studio Metrics。'}</span>
              {!snapshot.collection.enabled && onOpenExtensions && (
                <button type="button" className="settings-outline" onClick={onOpenExtensions}>前往扩展</button>
              )}
            </div>
          : <>
              {!snapshot.collection.enabled && (
                <div className="usage-collection-note" role="status">
                  <span>用量采集已关闭。历史数据会保留；重新开启内置 Studio Metrics 后继续记录。</span>
                  {onOpenExtensions && <button type="button" className="settings-text-button" onClick={onOpenExtensions}>前往扩展</button>}
                </div>
              )}
              <div className="usage-hero">
                <dl className="usage-stat-grid">
                  <div className="usage-stat"><dt>Token 总量</dt><dd title={`${exactNumber(snapshot.range.totalTokens)} tokens`}>{tokenNumber(snapshot.range.totalTokens)}</dd></div>
                  <div className="usage-stat"><dt>请求</dt><dd>{exactNumber(snapshot.range.requests)}</dd></div>
                  <div className="usage-stat"><dt>活跃天数</dt><dd>{snapshot.range.activeDays} 天</dd></div>
                  <div className="usage-stat"><dt>估算成本 <InfoHint label={`以 ${displayCurrency} 汇总已记录的按量请求成本（参考汇率 1 USD = ${usdToCnyRate} CNY）。套餐内和未定价请求不计入。`} /></dt><dd>{costNumber(snapshot.range.cost, displayCurrency, usdToCnyRate)}</dd></div>
                </dl>
                <div className="usage-composition">
                  <TokenSplit totals={snapshot.range} />
                  <UsageSparkline daily={snapshot.daily} />
                </div>
              </div>
              <p className="usage-cumulative">
                <span>累计 {tokenNumber(snapshot.allTime.totalTokens)} tokens</span> · <span>{exactNumber(snapshot.allTime.requests)} 次请求</span> · <span>估算成本 {costNumber(snapshot.allTime.cost, displayCurrency, usdToCnyRate)}</span> · <span>当前连续 {snapshot.allTime.currentStreak} 天</span>，<span>最长 {snapshot.allTime.longestStreak} 天</span>
              </p>
              <UsageHeatmap
                snapshot={snapshot}
                modelFilter={modelFilter}
                onModelFilterChange={setModelFilter}
                onOpenDayEvents={onOpenRequestEvents ? (day) => onOpenRequestEvents({
                  day,
                  modelKey: modelFilter !== ALL_MODELS ? modelFilter : undefined,
                  workspace: project !== 'all' ? project : undefined,
                }) : undefined}
              />
            </>)}
      </section>
      {!empty && <section className="settings-preference-card usage-models-card" aria-labelledby="usage-models-title" aria-busy={Boolean(modelWindow) && mixState.pending}>
        <header className="usage-section-head">
          <div><h2 id="usage-models-title">模型分布</h2>
            {mix && <div className="usage-models-meta">
              {!mix.window.all && <span>{mix.window.sinceDay} 至 {mix.window.untilDay || dayKey(new Date(mix.generatedAt))}</span>}
              <span className="usage-model-counts"><span>{mix.models.length} 个模型</span> · <span>{tokenNumber(mix.totals.totalTokens)} tokens</span> · <span>{exactNumber(mix.totals.requests)} 次请求</span></span>
            </div>}
          </div>
          <Select label="模型分布时间范围" value={modelRange} options={MODEL_RANGES} onChange={value => setModelRange(value as ModelRange)} />
        </header>
        {modelRange === 'custom' && <div className="usage-range-custom">
          <div><span>开始日期</span><DatePicker label="模型分布起始日期" value={customFrom} max={customTo} onChange={setCustomFrom} /></div>
          <div><span>结束日期</span><DatePicker label="模型分布结束日期" value={customTo} min={customFrom} onChange={setCustomTo} /></div>
        </div>}
        {!modelWindow ? <p className="usage-read-error" role="alert">请选择有效的起止日期，结束日期不能早于开始日期。</p> : <ResourceStatus label="模型分布" pending={mixState.pending} error={mixState.error} hasData={Boolean(mix)} onRetry={() => setMixRequest(value => value + 1)} />}
        {mix && <>
          {mix.models.length ? <div className="usage-model-list">{mix.models.map(model => {
            const share = shareOf(model.totalTokens, mix.totals.totalTokens);
            return <article
              className={`usage-model-row${onOpenRequestEvents ? ' is-interactive' : ''}`}
              key={modelKey(model.providerId, model.modelId)}
              onClick={onOpenRequestEvents ? () => onOpenRequestEvents({
                modelKey: modelKey(model.providerId, model.modelId),
                workspace: project !== 'all' ? project : undefined,
              }) : undefined}
              title={onOpenRequestEvents ? '点击查看该模型的请求事件明细' : undefined}
            >
              <div className="usage-model-title"><strong>{model.displayName}</strong><span>{model.providerName} · {model.modelId}</span></div>
              <div className="usage-model-numbers"><strong title={`${exactNumber(model.totalTokens)} tokens`}>{tokenNumber(model.totalTokens)} tokens</strong><span>{shareLabel(share)} · {exactNumber(model.requests)} 次请求{model.cost > 0 ? ` · ${costNumber(model.cost, displayCurrency, usdToCnyRate)}` : ''}</span></div>
              <div className="usage-model-track" aria-hidden="true"><i style={{ width: `${share * 100}%` }} /></div>
            </article>;
          })}</div> : <p className="usage-empty">这个时间范围内没有模型请求。</p>}
        </>}
      </section>}
    </div>
  </div>;
}
