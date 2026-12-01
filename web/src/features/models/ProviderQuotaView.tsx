import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExtensionStatusIcon } from '../extensions/ExtensionStatusIcon';
import type { StatusPanel } from '../../shared/lib/extension-appearance';
import { CircleAlert, Clock, Gauge, RefreshCw, X } from 'lucide-react';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import { errorText } from '../../shared/lib/error-text';
import type { ProviderQuotaSnapshot, QuotaMetric } from '../../types/provider-quota';
import { useSurfaceActive } from '../../shared/lib/surface-visibility';
import './styles/provider-quota.css';

export type QuotaProviderItem = { id: string; name: string };

function useProviderQuota(id: string) {
  const active = useSurfaceActive();
  const [snapshot, setSnapshot] = useState<ProviderQuotaSnapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const request = useRef(0);
  const read = useCallback(async (refresh = false) => {
    const revision = ++request.current;
    setBusy(true);
    try {
      const value = await window.piApi.providerQuota(id, refresh);
      if (revision === request.current) {
        setSnapshot(value);
        if (refresh) window.dispatchEvent(new CustomEvent('pi-studio:quota-refreshed', { detail: { id, snapshot: value } }));
      }
    } catch (error) {
      if (revision === request.current) setSnapshot({ status: 'error', metrics: [], message: errorText(error) });
    } finally { if (revision === request.current) setBusy(false); }
  }, [id]);
  useEffect(() => {
    const readWhenVisible = () => { if (active && !document.hidden) void read(); };
    const unsubscribe = window.piApi.onProviderQuotaInvalidated(changedId => {
      if (changedId !== id) return;
      ++request.current;
      setSnapshot(null);
      setBusy(true);
      readWhenVisible();
    });
    if (!active) return unsubscribe;
    const onRefreshed = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; snapshot: ProviderQuotaSnapshot }>).detail;
      if (detail?.id !== id) return;
      ++request.current;
      setSnapshot(detail.snapshot);
      setBusy(false);
    };
    document.addEventListener('visibilitychange', readWhenVisible);
    window.addEventListener('pi-studio:quota-refreshed', onRefreshed);
    readWhenVisible();
    const timer = window.setInterval(readWhenVisible, 60_000);
    return () => {
      ++request.current;
      unsubscribe();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', readWhenVisible);
      window.removeEventListener('pi-studio:quota-refreshed', onRefreshed);
    };
  }, [active, id, read]);
  return { snapshot, busy, read };
}

const noMappedFields = '返回值与映射不匹配，请检查字段路径和显示格式。';
function quotaNotice(snapshot: ProviderQuotaSnapshot) {
  if (snapshot.status === 'disabled') return '此来源的额度监控已关闭。';
  if (snapshot.status === 'unmapped') return noMappedFields;
  if (snapshot.status === 'error') return snapshot.message || '额度查询失败，请重试。';
  if (snapshot.status === 'stale') return snapshot.message || '暂时无法更新，显示上次成功的读数。';
  return snapshot.message;
}

// A configured field may use a currency symbol as its entire label. Keep that
// currency when the API value is unitless, or use the unit already mapped.
function displayMetric({ label, value }: QuotaMetric) {
  const currencyLabel = /^\p{Sc}$/u.test(label.trim());
  const reading = value?.match(/^([+-]?[\d,]+(?:\.\d+)?)\s*(\p{Sc})$/u);
  if (reading) value = reading[2] + reading[1];
  else if (currencyLabel && value && /^[+-]?[\d,]+(?:\.\d+)?$/.test(value)) value = label.trim() + value;
  return { label: currencyLabel ? '余额' : label, value };
}

function percentTone(percent: number): 'normal' | 'warning' | 'critical' {
  if (percent >= 95) return 'critical';
  if (percent >= 80) return 'warning';
  return 'normal';
}

function isTimeLike(metric: QuotaMetric): boolean {
  if (/(?:重置|reset|到期|过期|刷新|时间)/i.test(metric.label)) return true;
  return Boolean(metric.value && /\d{2}\/\d{2}\s+\d{2}:\d{2}|\d{4}[/-]\d{2}[/-]\d{2}/.test(metric.value));
}

/** 尝试将独立的时间/重置字段就近归属到同窗口的百分比限额项下方，其余保留在统计行。 */
function partitionQuotaMetrics(metrics: QuotaMetric[]) {
  const barMetrics: Array<{ metric: QuotaMetric; meta: QuotaMetric[] }> = [];
  const otherMetrics: QuotaMetric[] = [];
  const remainingExtras: QuotaMetric[] = [];

  for (const metric of metrics) {
    if (metric.percent !== undefined) {
      barMetrics.push({ metric, meta: [] });
    } else {
      remainingExtras.push(metric);
    }
  }

  for (const extra of remainingExtras) {
    const extraLower = extra.label.toLowerCase();
    const matched = barMetrics.length > 0 && barMetrics.find((entry) => {
      const key = entry.metric.label.toLowerCase().replace(/(?:限额|额度|用量|使用率|usage|limit)/g, '').trim();
      if (!key || key.length < 2) return false;
      return extraLower.includes(key) && isTimeLike(extra);
    });
    if (matched) {
      matched.meta.push(extra);
    } else {
      otherMetrics.push(extra);
    }
  }

  return { barMetrics, otherMetrics };
}

export function quotaSummary(metrics: QuotaMetric[]) {
  if (!metrics.some(metric => metric.value !== null)) return noMappedFields;
  return metrics.filter(metric => metric.summary && metric.value !== null).map(displayMetric).map(metric => `${metric.label} ${metric.value}`).join(' · ') || `查看全部 ${metrics.length} 项额度`;
}

export function ProviderQuotaInline({ id, name }: { id: string; name: string }) {
  const { snapshot, busy } = useProviderQuota(id);
  const text = snapshot && (snapshot.status === 'ready' || snapshot.status === 'stale'
    ? quotaSummary(snapshot.metrics) : quotaNotice(snapshot));
  const label = text || (snapshot ? '额度待更新' : '正在查询额度');
  return <span aria-busy={!snapshot && busy} title={`${name} · ${label}`}>{label}</span>;
}

export function ProviderQuotaStatus({ id, name, item }: { id: string; name: string; item: StatusPanel }) {
  const [open, setOpen] = useState(false);
  return <div className="extension-summaries is-statusbar" role="group" aria-label="临时对话额度">
    <button type="button" className="extension-summary-item" aria-haspopup="dialog"
      aria-label={`查看 ${name} 额度详情`} onClick={() => setOpen(true)}>
      <ExtensionStatusIcon item={item} />
      <span className="extension-summary-content"><ProviderQuotaInline id={id} name={name} /></span>
    </button>
    {open && <ProviderQuotaDialog id={id} name={name} item={item} onClose={() => setOpen(false)} />}
  </div>;
}

export function QuotaMetricList({ metrics, emphasize = false }: { metrics: QuotaMetric[]; emphasize?: boolean }) {
  const { barMetrics, otherMetrics } = useMemo(() => partitionQuotaMetrics(metrics), [metrics]);

  if (!emphasize) {
    return <dl className="quota-detail-metrics">
      {metrics.map((metric, index) => {
        const { label, value } = displayMetric(metric);
        const pct = metric.percent !== undefined ? Math.max(0, Math.min(100, metric.percent)) : undefined;
        return <div key={index}>
          <dt title={metric.label}>{label}</dt>
          <dd>{value ?? <small>{metric.issue || '暂无数据'}</small>}</dd>
          {pct !== undefined && (
            <div className="quota-progress-track" role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <span className={`quota-progress-fill is-${percentTone(pct)}`} style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>;
      })}
    </dl>;
  }

  return <div className="quota-readings-stack">
    {barMetrics.length > 0 && (
      <div className={`quota-limit-grid${barMetrics.length === 1 ? ' is-single' : ''}`}>
        {barMetrics.map(({ metric, meta }, index) => {
          const { label, value } = displayMetric(metric);
          const pct = Math.max(0, Math.min(100, metric.percent ?? 0));
          const tone = percentTone(pct);
          return (
            <div className="quota-limit-item" key={`${metric.label}-${index}`}>
              <div className="quota-limit-head">
                <span className="quota-limit-label" title={metric.label}>{label}</span>
                <strong className={`quota-limit-value is-${tone}`}>
                  {value ?? <small>{metric.issue || '—'}</small>}
                </strong>
              </div>
              <div
                className="quota-progress-track"
                role="progressbar"
                aria-label={label}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span className={`quota-progress-fill is-${tone}`} style={{ width: `${pct}%` }} />
              </div>
              {meta.length > 0 && (
                <div className="quota-limit-meta">
                  {meta.map((item, metaIdx) => {
                    const formatted = displayMetric(item);
                    return (
                      <span className="quota-limit-meta-item" key={metaIdx} title={item.label}>
                        <Clock aria-hidden="true" />
                        <span>{formatted.value ?? '—'}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    )}

    {otherMetrics.length > 0 && (
      <dl className={`quota-stat-grid${barMetrics.length > 0 ? ' has-divider' : ''}`}>
        {otherMetrics.map((metric, index) => {
          const { label, value } = displayMetric(metric);
          const isSingleHero = barMetrics.length === 0 && otherMetrics.length === 1;
          return (
            <div className={`quota-stat-item${isSingleHero ? ' is-hero' : ''}`} key={`${metric.label}-${index}`}>
              <dt title={metric.label}>{label}</dt>
              <dd>{value ?? <small>{metric.issue || '暂无数据'}</small>}</dd>
            </div>
          );
        })}
      </dl>
    )}
  </div>;
}

function QuotaMetrics({ snapshot }: { snapshot: ProviderQuotaSnapshot | null }) {
  if (!snapshot) return <LoadingState variant="inline" className="quota-detail-loading">正在查询额度</LoadingState>;
  const notice = quotaNotice(snapshot);
  return <>
    {notice && <p className="quota-detail-notice" data-status={snapshot.status} role="status">
      <CircleAlert aria-hidden="true" /><span>{notice}</span>
    </p>}
    {snapshot.metrics.length > 0 && <QuotaMetricList metrics={snapshot.metrics} emphasize />}
  </>;
}

function QuotaFooter({ snapshot, busy, refresh }: {
  snapshot: ProviderQuotaSnapshot | null; busy: boolean; refresh: () => void;
}) {
  const updated = snapshot?.updatedAt ? new Date(snapshot.updatedAt) : null;
  return <footer className="quota-detail-footer">
    {updated && <span title={updated.toLocaleString()}>
      {snapshot?.status === 'stale' ? '上次成功' : '更新于'} <time dateTime={updated.toISOString()}>{updated.toLocaleTimeString()}</time>
    </span>}
    <button type="button" className="settings-outline" disabled={busy || snapshot?.status === 'disabled'} onClick={refresh}>
      {busy ? <LoadingIndicator /> : <RefreshCw aria-hidden="true" />}刷新额度
    </button>
  </footer>;
}

function ProviderQuotaCard({
  provider,
  isCurrent,
  embedded = false,
  refreshToken,
  onReportMeta,
}: {
  provider: QuotaProviderItem;
  isCurrent: boolean;
  embedded?: boolean;
  refreshToken: number;
  onReportMeta?: (id: string, meta: { updatedAt?: number; busy: boolean; status?: ProviderQuotaSnapshot['status'] }) => void;
}) {
  const { snapshot, busy, read } = useProviderQuota(provider.id);
  const lastToken = useRef(0);

  useEffect(() => {
    if (refreshToken > 0 && refreshToken !== lastToken.current) {
      lastToken.current = refreshToken;
      void read(true);
    }
  }, [refreshToken, read]);

  useEffect(() => {
    onReportMeta?.(provider.id, {
      updatedAt: snapshot?.updatedAt,
      busy,
      status: snapshot?.status,
    });
  }, [provider.id, snapshot?.updatedAt, snapshot?.status, busy, onReportMeta]);

  return (
    <section className={`quota-provider-card${isCurrent ? ' is-current' : ''}`} aria-label={provider.name}>
      {!embedded && (
        <header className="quota-provider-card-head">
          <h3>{provider.name}</h3>
          {isCurrent && <span className="quota-provider-badge">当前来源</span>}
        </header>
      )}
      <QuotaMetrics snapshot={snapshot} />
    </section>
  );
}

export function ProviderQuotaPanel({
  id,
  name,
  providers,
  embedded = false,
}: {
  id: string;
  name?: string;
  providers?: QuotaProviderItem[];
  embedded?: boolean;
}) {
  const orderedProviders = useMemo<QuotaProviderItem[]>(() => {
    const list = Array.isArray(providers) && providers.length > 0
      ? providers
      : [{ id, name: name || id }];
    const current = list.find((item) => item.id === id) || { id, name: name || id };
    const others = list.filter((item) => item.id !== id);
    return [current, ...others];
  }, [id, name, providers]);

  const [refreshToken, setRefreshToken] = useState(0);
  const [metaMap, setMetaMap] = useState<Record<string, { updatedAt?: number; busy: boolean; status?: ProviderQuotaSnapshot['status'] }>>({});

  const reportMeta = useCallback(
    (providerId: string, meta: { updatedAt?: number; busy: boolean; status?: ProviderQuotaSnapshot['status'] }) => {
      setMetaMap((prev) => {
        const existing = prev[providerId];
        if (existing && existing.updatedAt === meta.updatedAt && existing.busy === meta.busy && existing.status === meta.status) {
          return prev;
        }
        return { ...prev, [providerId]: meta };
      });
    },
    [],
  );

  const anyBusy = orderedProviders.some((item) => metaMap[item.id]?.busy);
  const latestUpdatedAt = orderedProviders.reduce<number | undefined>((max, item) => {
    const ts = metaMap[item.id]?.updatedAt;
    if (!ts) return max;
    return max === undefined || ts > max ? ts : max;
  }, undefined);
  const anyStale = orderedProviders.some((item) => metaMap[item.id]?.status === 'stale');
  const allDisabled = orderedProviders.every((item) => metaMap[item.id]?.status === 'disabled');

  const aggregateSnapshot: ProviderQuotaSnapshot | null = latestUpdatedAt || allDisabled
    ? { status: allDisabled ? 'disabled' : anyStale ? 'stale' : 'ready', metrics: [], updatedAt: latestUpdatedAt }
    : null;

  return <div className={`provider-quota-panel${embedded ? ' is-embedded' : ''}`}>
    <div className="quota-detail-body">
      {orderedProviders.map((provider) => (
        <ProviderQuotaCard
          key={provider.id}
          provider={provider}
          isCurrent={provider.id === id && orderedProviders.length > 1}
          embedded={embedded && orderedProviders.length === 1}
          refreshToken={refreshToken}
          onReportMeta={reportMeta}
        />
      ))}
    </div>
    <QuotaFooter
      snapshot={aggregateSnapshot}
      busy={anyBusy}
      refresh={() => setRefreshToken((value) => value + 1)}
    />
  </div>;
}

export function ProviderQuotaDialog({ id, name, item, onClose }: { id: string; name: string; item?: StatusPanel; onClose: () => void }) {
  const { snapshot, busy, read } = useProviderQuota(id);
  return <DetailDialog className="provider-quota-dialog" onClose={onClose}>
    {close => <>
    <header className="detail-header"><div className="detail-heading"><span className="detail-icon">{item ? <ExtensionStatusIcon item={item} /> : <Gauge />}</span>
      <div><h2>额度监控</h2><p>{name}</p></div></div>
      <button type="button" className="icon-button" aria-label="关闭额度详情" onClick={close}><X /></button></header>
    <div className="quota-detail-body">
      <section className="quota-provider-card">
        <header className="quota-provider-card-head">
          <h3>{name}</h3>
        </header>
        <QuotaMetrics snapshot={snapshot} />
      </section>
    </div>
    <QuotaFooter snapshot={snapshot} busy={busy} refresh={() => void read(true)} />
    </>}
  </DetailDialog>;
}
