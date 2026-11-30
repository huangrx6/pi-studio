import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, ArrowUpRight, X } from 'lucide-react';
import { LoadingState } from '../../../shared/ui/LoadingState';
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
import { RequestInspector } from './ModelRequestTrace';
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
  const [phase, setPhase] = useState<'entering' | 'open' | 'closing'>('entering');
  const closeRef = useRef<HTMLButtonElement>(null);
  const closingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const requestClose = useCallback((afterClose?: () => void) => {
    if (closingRef.current) return;
    closingRef.current = true;
    const reduced = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      onClose();
      afterClose?.();
      return;
    }
    setPhase('closing');
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
      afterClose?.();
    }, 185);
  }, [onClose]);

  useEffect(() => {
    closingRef.current = false;
    setPhase('entering');
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setPhase('open');
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [target]);

  useEffect(() => () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
  }, [target]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [requestClose]);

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
  const totalCostAmount = items.reduce((sum, item) => {
    const formatted = formatEventCost(item, displayCurrency, usdToCnyRate);
    return sum + formatted.amount;
  }, 0);

  return createPortal(
    <div
      className="turn-requests-backdrop"
      data-drawer-phase={phase}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <aside className="turn-requests-drawer" role="dialog" aria-modal="true" aria-label={target.title || '本轮请求详情'}>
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
          <div className="turn-requests-steps" role="tablist" aria-label="本轮模型调用列表">
            {items.map((item, idx) => {
              const outcome = formatOutcome(item.outcome);
              const hit = formatCacheHitRate(item.cacheHitRatio);
              const cost = formatEventCost(item, displayCurrency, usdToCnyRate);
              const selected = idx === selectedIndex;
              return (
                <button
                  key={item.requestId}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  className={`turn-request-step is-${outcome.tone}${selected ? ' is-selected' : ''}`}
                  onClick={() => setSelectedIndex(idx)}
                >
                  <span className="turn-request-step-index">#{idx + 1}</span>
                  <span className="turn-request-step-stop">{item.stopReason || outcome.label}</span>
                  <span className="turn-request-step-meta">
                    {formatLatency(item.durationMs)}
                    {hit.tone !== 'none' ? ` · ${hit.label}` : ''}
                    {cost.label !== '—' ? ` · ${cost.label}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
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
              <span>在「请求事件」中查看本会话全部记录</span>
              <ArrowUpRight aria-hidden="true" />
            </button>
          </footer>
        )}
      </aside>
    </div>,
    document.body,
  );
}
