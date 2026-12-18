import { useState } from 'react';
import { SegmentedControl } from '../../shared/settings/SegmentedControl';
import type { UsageCurrency } from '../../types/usage-types';
import { formatCompactTokens, formatCurrencyAmount, formatExactTokens, formatLatency } from './request-events-presentation';
import './styles/request-charts.css';

export function ResponseTimeline({ duration, first }: { duration: number; first: number | null }) {
  if (duration <= 0 || first === null || first < 0 || first > duration) return null;
  const percent = first / duration * 100;
  return <figure className="response-timeline" aria-label="响应耗时分布">
    <figcaption>
      <span>首字等待 <b>{formatLatency(first)}</b></span>
      <span>生成 <b>{formatLatency(duration - first)}</b></span>
    </figcaption>
    <div className="response-track" aria-hidden="true">
      <i style={{ width: `${percent}%` }} />
      <i style={{ width: `${100 - percent}%` }} />
    </div>
    <div className="response-axis" aria-hidden="true">
      <span>0</span>
      {percent > 20 && percent < 80 && <span style={{ left: `${percent}%` }}>{formatLatency(first)}</span>}
      <span>{formatLatency(duration)}</span>
    </div>
  </figure>;
}

type TokenSlice = { key: string; label: string; count: number; cost?: number };
const metrics = [{ value: 'tokens', label: '用量占比' }, { value: 'cost', label: '费用占比' }] as const;

export function TokenComposition({ rows, currency }: { rows: TokenSlice[]; currency: UsageCurrency }) {
  const [metric, setMetric] = useState<'tokens' | 'cost'>('tokens');
  const [hovered, setHovered] = useState<string>();
  const [pinned, setPinned] = useState<string>();
  const current = rows.find(row => row.key === (hovered ?? pinned));
  // Only compare costs when every part has a recorded, non-negative subtotal.
  const canCompare = rows.every(row => row.cost !== undefined && Number.isFinite(row.cost) && row.cost >= 0)
    && rows.some(row => (row.cost ?? 0) > 0);
  const cost = canCompare && metric === 'cost';
  const amount = (row: TokenSlice) => cost ? row.cost ?? 0 : row.count;
  const total = rows.reduce((sum, row) => sum + amount(row), 0);
  if (total <= 0) return null;
  const value = (row: TokenSlice) => cost ? formatCurrencyAmount(amount(row), currency, true) : formatExactTokens(row.count);
  const share = (row: TokenSlice) => amount(row) / total * 100;
  const percentage = (row: TokenSlice) => amount(row) > 0 && share(row) < 0.01 ? '<0.01%' : `${Number(share(row).toFixed(2))}%`;
  return <>
    {canCompare && <SegmentedControl className="composition-metric" label="构成指标" options={metrics} value={metric} onChange={setMetric} />}
    <div className="token-composition" onMouseLeave={() => setHovered(undefined)}>
      <div className="token-wheel" aria-hidden="true">
        <svg viewBox="0 0 100 100">
          {rows.map((row, index) => {
            if (!amount(row)) return null;
            const start = rows.slice(0, index).reduce((sum, prior) => sum + share(prior), 0);
            const gap = amount(row) === total ? 0 : Math.min(0.65, share(row) / 4);
            return <circle key={row.key} cx="50" cy="50" r="42" fill="none" pathLength="100"
              strokeDasharray={`${share(row) - gap} ${100 - share(row) + gap}`} strokeDashoffset={-start}
              data-part={row.key} data-muted={current && current.key !== row.key || undefined}
              onMouseEnter={() => setHovered(row.key)} onMouseLeave={() => setHovered(undefined)}
              onClick={() => setPinned(pinned === row.key ? undefined : row.key)} />;
          })}
        </svg>
        <div><strong>{current ? percentage(current) : cost ? formatCurrencyAmount(total, currency) : formatCompactTokens(total)}</strong>
          <span>{current ? current.label : cost ? '费用合计' : 'Token 总量'}</span></div>
      </div>
      <div className="token-legend" role="group" aria-label={cost ? '费用构成' : 'Token 构成'}>
        {rows.map(row => <button type="button" key={row.key} data-part={row.key} aria-pressed={pinned === row.key}
          aria-label={`${row.label} ${value(row)}，占 ${percentage(row)}`}
          data-current={current === row || undefined}
          onMouseEnter={() => setHovered(row.key)} onMouseLeave={() => setHovered(undefined)}
          onFocus={() => setHovered(row.key)} onBlur={() => setHovered(undefined)}
          onClick={() => setPinned(pinned === row.key ? undefined : row.key)}>
          <i /><span>{row.label}</span><b>{value(row)}</b>
        </button>)}
      </div>
    </div>
  </>;
}
