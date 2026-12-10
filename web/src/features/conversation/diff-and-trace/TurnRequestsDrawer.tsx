import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowUpRight, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { LoadingState } from '../../../shared/ui/LoadingState';
import { SideDrawer } from '../../../shared/ui/SideDrawer';
import { errorText } from '../../../shared/lib/error-text';
import type { RequestTrace } from '../../../types/chat-types';
import type { RequestEventItem, UsageCurrency } from '../../../types/usage-types';
import { RequestEventDetailBody, type RequestEventDetailTab } from '../../usage/RequestEventDetailDrawer';
import {
  formatCacheHitRate,
  formatCurrencyAmount,
  formatEventCost,
  formatLatency,
  formatOutcome,
} from '../../usage/request-events-presentation';
import { RequestInspector } from '../../../shared/ui/ModelRequestTrace';
import '../styles/turn-requests-drawer.css';
import '../../usage/styles/request-events.css';

export type TurnRequestsTarget = {
  conversationId: string;
  taskIds?: string[];
  fromAt?: number;
  toAt?: number;
  fallbackTraces?: RequestTrace[];
  initialTab?: RequestEventDetailTab;
  title?: string;
};

export function TurnRequestsDrawer({
  target,
  onClose,
  onOpenSessionEvents,
}: {
  target: TurnRequestsTarget;
  onClose: () => void;
  onOpenSessionEvents?: (conversationId: string) => void;
}) {
  const [items, setItems] = useState<RequestEventItem[]>([]);
  const [displayCurrency, setDisplayCurrency] = useState<UsageCurrency>('USD');
  const [usdToCnyRate, setUsdToCnyRate] = useState<number>(7.2);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [fallbackTrace, setFallbackTrace] = useState<RequestTrace | null>(null);
  const [revision, setRevision] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  const activeStepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, [target]);

  useEffect(() => {
    if (items.length <= 1) return;
    activeStepRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedIndex, items.length]);

  useEffect(() => {
    if (items.length <= 1) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const el = event.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSelectedIndex((prev) => Math.max(0, prev - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setSelectedIndex((prev) => Math.min(items.length - 1, prev + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items.length]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setFallbackTrace(null);
    window.piApi.usageTurnRequests({
      conversationId: target.conversationId,
      taskIds: target.taskIds,
      fromAt: target.fromAt,
      toAt: target.toAt,
    }).then(async (res) => {
      if (!active) return;
      setItems(res.items);
      setDisplayCurrency(res.displayCurrency);
      setUsdToCnyRate(res.usdToCnyRate);
      setSelectedIndex(res.items.length > 0 ? res.items.length - 1 : 0);
      if (res.items.length === 0 && target.fallbackTraces?.length) {
        const latest = target.fallbackTraces.at(-1);
        if (latest) {
          const full = latest.snapshot === 'deferred' || !Array.isArray(latest.messages)
            ? await window.piApi.conversationRequestTrace(latest.conversationId, latest.requestId).catch(() => undefined)
            : latest;
          if (active && full) setFallbackTrace(full);
        }
      }
    }).catch((cause) => {
      if (active) setError(errorText(cause));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [target, revision]);

  const activeEvent = items[selectedIndex] ?? items[0] ?? null;
  const totalDuration = items.reduce((sum, item) => sum + (item.durationMs || 0), 0);
  const maxDuration = items.reduce((max, item) => Math.max(max, item.durationMs || 0), 0);
  const totalCostAmount = items.reduce((sum, item) => {
    const formatted = formatEventCost(item, displayCurrency, usdToCnyRate);
    return sum + formatted.amount;
  }, 0);

  return (
    <SideDrawer
      label={target.title || '本轮请求详情'}
      className="turn-requests-drawer"
      onClose={onClose}
    >
      {({ requestClose }) => (
        <>
          <header className="turn-requests-header">
            <div className="turn-requests-heading">
              <span className="turn-requests-icon" aria-hidden="true"><Activity /></span>
              <div>
                <strong>{target.title || '本轮请求详情'}</strong>
                {items.length > 0 && (
                  <small>
                    共 {items.length} 次模型调用 · 总耗时 {formatLatency(totalDuration)}
                    {totalCostAmount > 0 ? ` · 合计 ${formatCurrencyAmount(totalCostAmount, displayCurrency)}` : ''}
                  </small>
                )}
              </div>
            </div>
            <button
              ref={closeRef}
              type="button"
              className="icon-button"
              aria-label="关闭本轮请求详情"
              title="关闭（Esc）"
              onClick={() => requestClose()}
            >
              <X />
            </button>
          </header>

          {items.length > 1 && (
            <section className="turn-requests-nav" aria-label="本轮模型调用切换">
              <div className="turn-requests-nav-bar">
                <span className="turn-requests-nav-summary">
                  <strong>#{selectedIndex + 1}</strong>
                  <span>{activeEvent?.stopReason || (activeEvent ? formatOutcome(activeEvent.outcome).label : '')}</span>
                  {activeEvent && (
                    <span className="turn-requests-nav-latency">{formatLatency(activeEvent.durationMs)}</span>
                  )}
                </span>
                <div className="turn-requests-stepper" role="group" aria-label="切换上下一次调用">
                  <button
                    type="button"
                    className="turn-requests-step-btn"
                    aria-label="上一次调用"
                    title="上一次调用（←）"
                    disabled={selectedIndex <= 0}
                    onClick={() => setSelectedIndex((prev) => Math.max(0, prev - 1))}
                  >
                    <ChevronLeft aria-hidden="true" />
                  </button>
                  <span className="turn-requests-step-counter" aria-live="polite">
                    {selectedIndex + 1} / {items.length}
                  </span>
                  <button
                    type="button"
                    className="turn-requests-step-btn"
                    aria-label="下一次调用"
                    title="下一次调用（→）"
                    disabled={selectedIndex >= items.length - 1}
                    onClick={() => setSelectedIndex((prev) => Math.min(items.length - 1, prev + 1))}
                  >
                    <ChevronRight aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="turn-requests-steps" role="tablist" aria-label="本轮模型调用列表">
                {items.map((item, idx) => {
                  const outcome = formatOutcome(item.outcome);
                  const hit = formatCacheHitRate(item.cacheHitRatio);
                  const cost = formatEventCost(item, displayCurrency, usdToCnyRate);
                  const selected = idx === selectedIndex;
                  const stopLabel = item.stopReason || outcome.label;
                  const isFinalStop = stopLabel === 'stop';
                  const ratio = maxDuration > 0 && item.durationMs ? Math.max(10, Math.round((item.durationMs / maxDuration) * 100)) : 0;
                  const tooltipParts = [
                    `#${idx + 1}`,
                    stopLabel,
                    formatLatency(item.durationMs),
                    hit.tone !== 'none' ? `缓存 ${hit.label}` : '',
                    cost.label !== '—' ? cost.label : '',
                  ].filter(Boolean);
                  return (
                    <button
                      key={item.requestId}
                      ref={selected ? activeStepRef : undefined}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      title={tooltipParts.join(' · ')}
                      className={`turn-request-step is-${outcome.tone}${isFinalStop ? ' is-stop' : ''}${selected ? ' is-selected' : ''}`}
                      onClick={() => setSelectedIndex(idx)}
                    >
                      <span className="turn-request-step-top">
                        <span className="turn-request-step-dot" aria-hidden="true" />
                        <span className="turn-request-step-index">#{idx + 1}</span>
                        <span className="turn-request-step-meta">{formatLatency(item.durationMs)}</span>
                      </span>
                      <span className="turn-request-step-bar" aria-hidden="true">
                        <span style={{ width: `${ratio}%` }} />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <div className="turn-requests-body">
            {loading ? (
              <div className="turn-requests-state">
                <LoadingState variant="section">正在读取本轮请求记录…</LoadingState>
              </div>
            ) : error ? (
              <div className="turn-requests-state" role="alert">
                <p>{error}</p>
              </div>
            ) : activeEvent ? (
              <RequestEventDetailBody
                event={activeEvent}
                displayCurrency={displayCurrency}
                usdToCnyRate={usdToCnyRate}
                initialTab={target.initialTab || 'overview'}
                onPricingUpdated={() => setRevision((v) => v + 1)}
              />
            ) : fallbackTrace ? (
              <div className="turn-requests-fallback">
                <p className="req-detail-note">该轮为旧版本历史记录，未记录延迟与费用指标，以下展示已保存的脱敏请求载荷：</p>
                <RequestInspector trace={fallbackTrace} fillHeight />
              </div>
            ) : (
              <div className="turn-requests-state">
                <p>本轮暂无可展示的模型请求记录。</p>
              </div>
            )}
          </div>

          {onOpenSessionEvents && (
            <footer className="turn-requests-footer">
              <button
                type="button"
                className="text-button turn-requests-open-all"
                onClick={() => {
                  requestClose(() => onOpenSessionEvents(target.conversationId));
                }}
              >
                <span>在「调用记录」中查看本会话全部记录</span>
                <ArrowUpRight aria-hidden="true" />
              </button>
            </footer>
          )}
        </>
      )}
    </SideDrawer>
  );
}
