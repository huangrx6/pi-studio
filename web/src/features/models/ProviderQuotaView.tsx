import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, Gauge, RefreshCw, X } from 'lucide-react';
import { DetailDialog } from '../../shared/ui/DetailDialog';
import { LoadingIndicator, LoadingState } from '../../shared/ui/LoadingState';
import type { ProviderQuotaSnapshot, QuotaMetric } from '../../types/provider-quota';
import { useProviderQuota } from './use-provider-quota';
import './styles/provider-quota.css';

export type QuotaProviderItem = { id: string; name: string };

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

export function quotaSummary(metrics: QuotaMetric[]) {
  if (!metrics.some(metric => metric.value !== null)) return noMappedFields;
  return metrics.filter(metric => metric.summary && metric.value !== null).map(displayMetric).map(metric => `${metric.label} ${metric.value}`).join(' · ') || `查看全部 ${metrics.length} 项额度`;
}

function highestPercentTone(metrics: QuotaMetric[]): 'normal' | 'warning' | 'critical' {
  let maxPct = -1;
  for (const metric of metrics) {
    if (metric.percent !== undefined && metric.percent > maxPct) {
      maxPct = metric.percent;
    }
  }
  return maxPct >= 0 ? percentTone(maxPct) : 'normal';
}

/** 左侧来源分组标题旁的极简额度徽标：命中缓存瞬显，不闪烁占位。 */
export function ProviderQuotaGroupBadge({ id, name }: { id: string; name: string }) {
  const { snapshot } = useProviderQuota(id);
  if (!snapshot || (snapshot.status !== 'ready' && snapshot.status !== 'stale')) return null;
  const summaryMetrics = snapshot.metrics.filter(metric => metric.summary && metric.value !== null);
  if (!summaryMetrics.length) return null;
  const tone = highestPercentTone(summaryMetrics);
  return (
    <span className={`model-group-quota is-${tone}`} title={`${name} · ${quotaSummary(snapshot.metrics)}`}>
      {summaryMetrics.slice(0, 2).map(displayMetric).map(({ label, value }, index) =>
        <span key={index}>{label} {value}</span>)}
    </span>
  );
}

/** 双栏模型选择器右栏内嵌的紧凑额度区。 */
export function ProviderQuotaCompactSection({
  id,
  name,
  hasMultipleProviders = false,
  onOpenAll,
}: {
  id: string;
  name: string;
  hasMultipleProviders?: boolean;
  onOpenAll?: () => void;
}) {
  const { snapshot, busy, read } = useProviderQuota(id);
  const notice = snapshot ? quotaNotice(snapshot) : undefined;
  return (
    <section className="model-picker-quota" aria-label={`${name} 来源额度`}>
      <div className="model-picker-quota-head">
        <span className="model-picker-quota-title">来源额度</span>
        <div className="model-picker-quota-actions">
          {hasMultipleProviders && onOpenAll && (
            <button
              type="button"
              className="model-picker-quota-all"
              onClick={onOpenAll}
            >
              全部来源
            </button>
          )}
          <button
            type="button"
            className="model-picker-quota-refresh"
            disabled={busy || snapshot?.status === 'disabled'}
            aria-label={`刷新 ${name} 额度`}
            title="刷新额度"
            onClick={() => void read(true)}
          >
            {busy ? <LoadingIndicator /> : <RefreshCw aria-hidden="true" />}
          </button>
        </div>
      </div>
      {!snapshot ? (
        <LoadingState variant="inline" className="quota-detail-loading">正在查询额度</LoadingState>
      ) : (
        <>
          {notice && (
            <p className="quota-detail-notice" data-status={snapshot.status} role="status">
              <CircleAlert aria-hidden="true" /><span>{notice}</span>
            </p>
          )}
          {snapshot.metrics.length > 0 && <QuotaMetricList metrics={snapshot.metrics} emphasize />}
        </>
      )}
    </section>
  );
}

export function QuotaMetricList({ metrics, emphasize = false }: { metrics: QuotaMetric[]; emphasize?: boolean }) {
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

  // Keep every configured label next to its value, including reset times for different windows.
  const barMetrics = metrics.filter(metric => metric.percent !== undefined);
  const otherMetrics = metrics.filter(metric => metric.percent === undefined);
  return <div className="quota-readings-stack">
    {barMetrics.length > 0 && (
      <div className="quota-limit-grid">
        {barMetrics.map((metric, index) => {
          const { label, value } = displayMetric(metric);
          const pct = Math.max(0, Math.min(100, metric.percent ?? 0));
          const tone = percentTone(pct);
          return (
            <div className="quota-limit-item" key={`${metric.label}-${index}`}>
              <span className="quota-limit-label" title={metric.label}>{label}</span>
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
              <strong className={`quota-limit-value is-${tone}`}>
                {value ?? <small>{metric.issue || '—'}</small>}
              </strong>
            </div>
          );
        })}
      </div>
    )}

    {otherMetrics.length > 0 && (
      <dl className={`quota-stat-grid${barMetrics.length > 0 ? ' has-divider' : ''}`}>
        {otherMetrics.map((metric, index) => {
          const { label, value } = displayMetric(metric);
          const isSingleHero = metrics.length === 1 && !isTimeLike(metric);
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

export function ProviderQuotaDialog({
  id,
  name,
  providers,
  onClose,
}: {
  id: string;
  name: string;
  providers?: QuotaProviderItem[];
  onClose: () => void;
}) {
  return <DetailDialog side label="来源额度" className="provider-quota-dialog" onClose={onClose}>
    {(close, tools) => <>
    <header className="detail-header"><div className="detail-heading"><span className="detail-icon"><Gauge /></span>
      <div><h2>来源额度</h2><p>{providers && providers.length > 1 ? `已启用 ${providers.length} 个来源` : name}</p></div></div>
      {tools}<button type="button" className="icon-button" aria-label="关闭额度详情" onClick={close}><X /></button></header>
    <ProviderQuotaPanel id={id} name={name} providers={providers} />
    </>}
  </DetailDialog>;
}
