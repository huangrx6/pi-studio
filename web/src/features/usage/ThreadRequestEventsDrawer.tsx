import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { LoadingState } from '../../shared/ui/LoadingState';
import { DrawerTools, SideDrawer } from '../../shared/ui/SideDrawer';
import { errorText } from '../../shared/lib/error-text';
import type {
  RequestEventItem,
  RequestEventOutcome,
  RequestEventsPage,
  UsageCurrency,
} from '../../types/usage-types';
import { RequestEventDetailBody } from './RequestEventDetailDrawer';
import {
  formatCacheHitRate,
  formatCompactTokens,
  formatEventCost,
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatOutcome,
  formatSourceKind,
  formatSpeed,
  formatSummaryCost,
} from './request-events-presentation';
import './styles/request-events.css';
import './styles/thread-request-events.css';

const PAGE_SIZE = 50;

const OUTCOME_FILTERS: ReadonlyArray<{ value: RequestEventOutcome | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'done', label: '成功' },
  { value: 'failed', label: '失败' },
  { value: 'aborted', label: '已中断' },
];

export function ThreadRequestEventsDrawer({
  threadId,
  threadTitle,
  onClose,
  onOpenSettings,
}: {
  threadId: string;
  threadTitle?: string;
  onClose: () => void;
  onOpenSettings?: () => void;
}) {
  const conversationScope = `thread:${threadId}`;
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<RequestEventOutcome | 'all'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pendingNewCount, setPendingNewCount] = useState(0);

  const [pageData, setPageData] = useState<RequestEventsPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [displayCurrency, setDisplayCurrency] = useState<UsageCurrency>('USD');
  const [usdToCnyRate, setUsdToCnyRate] = useState(7.2);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setCurrentPage(1);
  }, [threadId, debouncedQuery, outcomeFilter]);

  useEffect(() => {
    setSelectedRequestId(null);
    setPendingNewCount(0);
  }, [threadId]);

  useEffect(() => {
    return window.piApi.onRequestEventRecorded(() => {
      setPendingNewCount((count) => count + 1);
    });
  }, []);

  const loadPage = useCallback(() => {
    let active = true;
    setLoading(true);
    setError('');
    void window.piApi.usageRequestEvents({
      conversationId: conversationScope,
      query: debouncedQuery || undefined,
      outcome: outcomeFilter !== 'all' ? outcomeFilter : undefined,
      limit: PAGE_SIZE,
      offset: (currentPage - 1) * PAGE_SIZE,
    })
      .then((result) => {
        if (!active) return;
        setPageData(result);
        setDisplayCurrency(result.displayCurrency);
        setUsdToCnyRate(result.usdToCnyRate);
        setPendingNewCount(0);
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [conversationScope, debouncedQuery, outcomeFilter, currentPage]);

  useEffect(() => loadPage(), [loadPage, reloadNonce]);

  const items = pageData?.items ?? [];
  const summary = pageData?.summary;
  const totalCount = pageData?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const selectedIndex = useMemo(
    () => (selectedRequestId ? items.findIndex((item) => item.requestId === selectedRequestId) : -1),
    [items, selectedRequestId],
  );
  const selectedEvent: RequestEventItem | null = selectedIndex >= 0 ? items[selectedIndex] : null;
  const selectedOutcome = selectedEvent ? formatOutcome(selectedEvent.outcome) : null;

  const summaryTokens = summary
    ? summary.totalInputTokens + summary.totalCacheReadTokens + summary.totalCacheWriteTokens + summary.totalOutputTokens
    : 0;
  const summaryHit = formatCacheHitRate(summary?.avgCacheHitRatio ?? null);
  const summaryCost = summary ? formatSummaryCost(summary, displayCurrency, usdToCnyRate) : '—';

  function moveDetail(delta: -1 | 1) {
    if (selectedIndex < 0) return;
    const next = items[selectedIndex + delta];
    if (next) setSelectedRequestId(next.requestId);
  }

  return (
    <SideDrawer
      customHeader
      label="线程调用记录"
      icon={Activity}
      itemKey={conversationScope}
      size="lg"
      expandWidth="wide"
      className="req-thread-drawer"
      onClose={onClose}
      beforeEscape={() => {
        if (selectedEvent) {
          setSelectedRequestId(null);
          return true;
        }
        return false;
      }}
    >
      {({ requestClose }) => (
        <>
          <header className="req-thread-header">
            <div className="req-thread-topbar" data-panel-bar>
              {selectedEvent ? (
                <div className="req-thread-title-group">
                  <button
                    type="button"
                    className="req-thread-back"
                    onClick={() => setSelectedRequestId(null)}
                    title="返回本次线程调用列表（Esc）"
                  >
                    <ArrowLeft aria-hidden="true" />
                    <span>列表</span>
                  </button>
                  <strong className="req-thread-heading" title={formatModelHeading(selectedEvent)}>
                    {formatModelHeading(selectedEvent)}
                  </strong>
                  {selectedOutcome && (
                    <span className={`req-outcome-pill is-${selectedOutcome.tone}`}>
                      <i aria-hidden="true" />{selectedOutcome.label}
                    </span>
                  )}
                </div>
              ) : (
                <div className="req-thread-title-group">
                  <Activity className="req-thread-icon" aria-hidden="true" />
                  <strong className="req-thread-heading">调用记录</strong>
                  {totalCount > 0 && (
                    <span className="req-thread-count">{totalCount}</span>
                  )}
                </div>
              )}

              <div className="req-thread-controls">
                {!selectedEvent && (
                  <button
                    type="button"
                    className="icon-button"
                    title="刷新调用记录"
                    aria-label="刷新调用记录"
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    <RefreshCw aria-hidden="true" />
                  </button>
                )}
                {onOpenSettings && (
                  <button
                    type="button"
                    className="icon-button"
                    title="在系统设置中打开完整调用记录"
                    aria-label="在系统设置中打开完整调用记录"
                    onClick={() => requestClose(() => onOpenSettings())}
                  >
                    <ArrowUpRight aria-hidden="true" />
                  </button>
                )}
                <DrawerTools />
                <button
                  ref={closeRef}
                  type="button"
                  className="icon-button"
                  aria-label="关闭调用记录"
                  title="关闭（Esc）"
                  onClick={() => requestClose()}
                >
                  <X aria-hidden="true" />
                </button>
              </div>
            </div>

            {selectedEvent ? (
              <div className="req-detail-meta">
                <span>{formatEventTime(selectedEvent.startedAt)}</span>
                <span>·</span>
                <span>{formatSourceKind(selectedEvent.sourceKind)}</span>
                {selectedEvent.attempt > 1 && (
                  <>
                    <span>·</span>
                    <span>第 {selectedEvent.attempt} 次尝试</span>
                  </>
                )}
              </div>
            ) : threadTitle ? (
              <div className="req-thread-subline" title={threadTitle}>
                <span>当前线程：{threadTitle}</span>
              </div>
            ) : null}
          </header>

          {selectedEvent ? (
            <>
              <RequestEventDetailBody
                key={selectedEvent.requestId}
                event={selectedEvent}
                displayCurrency={displayCurrency}
                usdToCnyRate={usdToCnyRate}
                onPricingUpdated={() => setReloadNonce((n) => n + 1)}
              />
              {items.length > 1 && (
                <nav className="req-detail-nav" aria-label="切换请求记录">
                  <button type="button" disabled={selectedIndex <= 0} onClick={() => moveDetail(-1)}>
                    <ChevronLeft aria-hidden="true" />上一条
                  </button>
                  <span>{selectedIndex + 1} / {items.length}</span>
                  <button type="button" disabled={selectedIndex + 1 >= items.length} onClick={() => moveDetail(1)}>
                    下一条<ChevronRight aria-hidden="true" />
                  </button>
                </nav>
              )}
            </>
          ) : (
            <div className="req-thread-content">
              {summary && totalCount > 0 && (
                <div className="req-thread-kpis" aria-label="本次线程汇总">
                  <div className="req-thread-kpi">
                    <span>请求数</span>
                    <strong>
                      {totalCount}
                      {summary.failedCount > 0 && <em className="is-danger"> · {summary.failedCount} 失败</em>}
                    </strong>
                  </div>
                  <div className="req-thread-kpi">
                    <span>总 Token</span>
                    <strong title={formatExactTokens(summaryTokens)}>{formatCompactTokens(summaryTokens)}</strong>
                  </div>
                  <div className="req-thread-kpi">
                    <span>缓存命中</span>
                    <strong>{summaryHit.label}</strong>
                  </div>
                  <div className="req-thread-kpi">
                    <span>估算费用</span>
                    <strong>{summaryCost}</strong>
                  </div>
                </div>
              )}

              <div className="req-thread-filters">
                <label className="req-thread-search">
                  <Search aria-hidden="true" />
                  <input
                    type="search"
                    value={searchInput}
                    placeholder="搜索模型、错误或请求 ID…"
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                  {searchInput && (
                    <button
                      type="button"
                      className="req-thread-search-clear"
                      aria-label="清空搜索"
                      onClick={() => setSearchInput('')}
                    >
                      <X aria-hidden="true" />
                    </button>
                  )}
                </label>
                <div className="req-thread-outcome-pills" role="group" aria-label="按结果筛选">
                  {OUTCOME_FILTERS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`req-thread-pill${outcomeFilter === opt.value ? ' is-active' : ''}`}
                      aria-pressed={outcomeFilter === opt.value}
                      onClick={() => setOutcomeFilter(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {pendingNewCount > 0 && (
                <button
                  type="button"
                  className="req-thread-new-banner"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  <RefreshCw aria-hidden="true" />
                  <span>有 {pendingNewCount} 条新的模型请求，点击刷新</span>
                </button>
              )}

              <div className="req-thread-list-scroll">
                {loading && !pageData ? (
                  <div className="req-thread-state">
                    <LoadingState variant="section">正在加载线程调用记录…</LoadingState>
                  </div>
                ) : error ? (
                  <div className="req-thread-state is-error" role="alert">
                    <span>{error}</span>
                    <button type="button" className="secondary-button" onClick={() => setReloadNonce((n) => n + 1)}>
                      重试
                    </button>
                  </div>
                ) : items.length === 0 ? (
                  <div className="req-thread-empty">
                    <Activity aria-hidden="true" />
                    <strong>{debouncedQuery || outcomeFilter !== 'all' ? '没有匹配的调用记录' : '本次线程暂无模型调用记录'}</strong>
                    <p>
                      {debouncedQuery || outcomeFilter !== 'all'
                        ? '调整搜索关键词或结果筛选后重试。'
                        : '发送消息产生模型请求后，这里会实时展示主线程、分支与子线程的所有调用明细。'}
                    </p>
                  </div>
                ) : (
                  <div className="req-thread-list" role="list">
                    {items.map((event) => {
                      const outcome = formatOutcome(event.outcome);
                      const cost = formatEventCost(event, displayCurrency, usdToCnyRate);
                      const totalEventTokens = event.inputTokens + event.cacheReadTokens + event.cacheWriteTokens + event.outputTokens;
                      const speedText = formatSpeed(event.tps, event.outputTokens, event.usageIncomplete);
                      return (
                        <button
                          key={event.requestId}
                          type="button"
                          role="listitem"
                          className={`req-thread-row${event.outcome === 'failed' ? ' is-failed' : ''}`}
                          onClick={() => setSelectedRequestId(event.requestId)}
                        >
                          <div className="req-thread-row-top">
                            <span className="req-thread-row-model" title={formatModelHeading(event)}>
                              {formatModelHeading(event)}
                            </span>
                            <span className={`req-outcome-pill is-${outcome.tone}`}>
                              <i aria-hidden="true" />{outcome.label}
                            </span>
                            {event.sourceKind !== 'conversation' && (
                              <span className="req-thread-source-tag">{formatSourceKind(event.sourceKind)}</span>
                            )}
                            {event.attempt > 1 && (
                              <span className="req-thread-source-tag">重试 #{event.attempt}</span>
                            )}
                            <span className="req-thread-row-time">{formatEventTime(event.startedAt)}</span>
                          </div>
                          <div className="req-thread-row-meta">
                            <span title={`输入 ${formatExactTokens(event.inputTokens)} · 缓存读 ${formatExactTokens(event.cacheReadTokens)} · 输出 ${formatExactTokens(event.outputTokens)}`}>
                              {formatCompactTokens(totalEventTokens, event.usageIncomplete)} tok
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatLatency(event.durationMs)}</span>
                            {speedText !== '—' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{speedText}</span>
                              </>
                            )}
                            <span className={`req-thread-row-cost is-${cost.tone}`} title={cost.title}>
                              {cost.label}
                            </span>
                          </div>
                          {event.errorMessage && (
                            <p className="req-thread-row-error" title={event.errorMessage}>
                              {event.errorMessage}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {totalPages > 1 && (
                <nav className="req-detail-nav" aria-label="调用记录分页">
                  <button
                    type="button"
                    disabled={currentPage <= 1 || loading}
                    onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                  >
                    <ChevronLeft aria-hidden="true" />上一页
                  </button>
                  <span>第 {currentPage} / {totalPages} 页</span>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages || loading}
                    onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                  >
                    下一页<ChevronRight aria-hidden="true" />
                  </button>
                </nav>
              )}
            </div>
          )}
        </>
      )}
    </SideDrawer>
  );
}
