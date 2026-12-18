import { useEffect, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, Clock, RefreshCw } from 'lucide-react';
import { SideDrawer } from '../../shared/ui/SideDrawer';
import { LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import type { RequestEventItem, UsageCurrency } from '../../types/usage-types';
import { RequestEventDetailBody } from '../usage/RequestEventDetailDrawer';
import {
  formatEventCost,
  formatEventTime,
  formatExactTokens,
  formatLatency,
  formatModelHeading,
  formatSourceKind,
} from '../usage/request-events-presentation';

export type TeamTurnRequestTarget = {
  eventId: string;
  conversationId: string;
  engineId?: string;
  model?: string;
  fromAt?: number;
  toAt?: number;
  durationMs?: number;
  tokens?: number;
  costUsd?: number;
};

export function TeamTurnRequestsDrawer({
  target,
  onClose,
}: {
  target: TeamTurnRequestTarget | null;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [items, setItems] = useState<RequestEventItem[]>([]);
  const [currency, setCurrency] = useState<UsageCurrency>('USD');
  const [rate, setRate] = useState(7.2);
  const [selectedId, setSelectedId] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!target?.eventId) return;
    return window.piApi.onRequestEventRecorded(notice => {
      if (notice.boardEventId === target.eventId) setReloadNonce(n => n + 1);
    });
  }, [target]);

  useEffect(() => {
    if (!target) return;
    setError('');
    setItems([]);
    if (!target.conversationId && !target.eventId) {
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void window.piApi
      .usageTurnRequests({
        conversationId: target.conversationId,
        boardEventId: target.eventId,
        fromAt: target.fromAt ? Math.max(0, target.fromAt - 5_000) : undefined,
        toAt: target.toAt ? target.toAt + 10_000 : undefined,
      })
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res?.items) ? res.items : [];
        setItems(list);
        setCurrency(res?.displayCurrency || 'USD');
        setRate(res?.usdToCnyRate || 7.2);
        setSelectedId(id => list.some(item => item.requestId === id) ? id : list[0]?.requestId || '');
      })
      .catch((cause) => {
        if (active) setError(errorText(cause));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [target, reloadNonce]);

  if (!target) return null;

  const selected = items.find((item) => item.requestId === selectedId) || items[0] || null;

  const hasList = items.length > 1;
  const subbar = (
    <div className="t2-turn-req-subbar">
      <span>{items.length === 1 && selected?.sourceKind === 'diagram'
        ? <><span>{formatSourceKind(selected.sourceKind)}</span> · {formatModelHeading(selected)}</>
        : items.length > 0 ? `共 ${items.length} 次模型请求` : (target.model || target.engineId || '本轮请求记录')}</span>
      {(target.conversationId || target.eventId) && (
        <button
          type="button"
          className="t2-turn-req-refresh"
          title="刷新本轮请求记录"
          aria-label="刷新本轮请求记录"
          onClick={() => setReloadNonce((n) => n + 1)}
        >
          <RefreshCw size={13} />
          <span>刷新</span>
        </button>
      )}
    </div>
  );

  return (
    <SideDrawer
      layout={hasList ? 'workspace' : 'list'} label="本轮网络与模型调用" icon={Activity}
      itemKey={target.eventId}
      onClose={onClose}
      className="t2-turn-requests-drawer"
    >
      {!hasList && subbar}
      <div className="t2-turn-req-body">
        {loading ? (
          <div className="t2-turn-req-state">
            <LoadingState variant="section">正在加载本轮请求轨迹…</LoadingState>
          </div>
        ) : error ? (
          <div className="t2-turn-req-state is-error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        ) : items.length === 0 ? (
          <div className="t2-turn-req-empty">
            <Activity size={20} aria-hidden="true" />
            <strong>暂无可展开的模型 HTTP 请求记录</strong>
            <p>
              {target.conversationId
                ? '该轮可能尚未产生持久化请求事件，或已在日志设置中关闭请求采集。'
                : '外部 CLI 引擎由本地进程直接发起网络调用，主进程不拦截其原始 HTTP 报文。'}
            </p>
            {(target.durationMs || target.tokens || target.costUsd) ? (
              <div className="t2-turn-req-fallback-meta">
                {target.durationMs ? <span><Clock size={12} /> 耗时 {formatLatency(target.durationMs)}</span> : null}
                {target.tokens ? <span>用量 {formatExactTokens(target.tokens)} tokens</span> : null}
                {target.costUsd ? <span>费用 ${target.costUsd.toFixed(4)}</span> : null}
              </div>
            ) : null}
          </div>
        ) : (
          <div data-panel-workspace={hasList || undefined} className={`t2-turn-req-layout${hasList ? ' has-rail' : ''}`}>
            {hasList && (
              <div className="t2-turn-req-rail">
                {subbar}
                <div className="t2-turn-req-list" role="tablist" aria-label="本轮请求列表">
                  {items.map((item, idx) => {
                    const ok = item.status === 'done';
                    const active = selected?.requestId === item.requestId;
                    const totalTokens = item.inputTokens + item.outputTokens + item.cacheReadTokens + item.cacheWriteTokens;
                    return (
                      <button
                        key={item.requestId}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`t2-turn-req-item${active ? ' is-active' : ''}`}
                        onClick={() => setSelectedId(item.requestId)}
                      >
                        <span className={`t2-turn-req-status ${ok ? 'is-ok' : 'is-err'}`}>
                          {ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
                        </span>
                        <span className="t2-turn-req-main">
                          <strong>#{idx + 1} · {item.sourceKind === 'diagram' && formatSourceKind(item.sourceKind) + ' · '}{formatModelHeading(item)}</strong>
                          <small>
                            {formatEventTime(item.finishedAt)} · {formatLatency(item.durationMs)} · {formatExactTokens(totalTokens)} tok
                            {item.costUsd > 0 ? ` · ${formatEventCost(item, currency, rate).label}` : ''}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {selected && (
              <div className="t2-turn-req-detail">
                <RequestEventDetailBody
                  key={selected.requestId}
                  event={selected}
                  displayCurrency={currency}
                  usdToCnyRate={rate}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </SideDrawer>
  );
}
