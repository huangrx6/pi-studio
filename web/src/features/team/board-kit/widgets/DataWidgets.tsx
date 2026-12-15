import { useRef, useState } from 'react';
import {
  AreaChart, BarChart, Card, LineChart, PieChart, RadarChart,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@openuidev/react-components';
import { ArrowUpDown, ChartNoAxesCombined, Table2 } from 'lucide-react';
import { InkFrame } from '../primitives/InkFrame';
import { KitIcon } from '../primitives/KitIcon';
import { Panel } from '../primitives/Panel';
import { CAT_INKS, useBoardKit, type Rows } from '../context';

function parseGaugeRatio(rawVal: string | number, rawMax?: string | number): { ratio: number; display: string } {
  const numStr = String(rawVal ?? '').trim();
  const numMatch = numStr.match(/-?\d+(?:\.\d+)?/);
  const num = typeof rawVal === 'number' ? rawVal : (numMatch ? Number(numMatch[0]) : 0);
  const maxStr = rawMax !== undefined ? String(rawMax).trim() : '';
  const maxNum = typeof rawMax === 'number'
    ? rawMax
    : (/^\d+(?:\.\d+)?$/.test(maxStr) ? Number(maxStr) : 100);
  const ratio = maxNum > 0 ? Math.min(1, Math.max(0, num / maxNum)) : 0;
  const unit = typeof rawMax === 'string' && !/^\d+(?:\.\d+)?$/.test(maxStr) ? maxStr : (numStr.includes('%') ? '' : (maxNum === 100 ? '%' : ` / ${maxNum}`));
  const display = typeof rawVal === 'number' ? `${rawVal}${unit}` : (unit && !numStr.endsWith(unit) ? `${numStr}${unit}` : numStr);
  return { ratio, display };
}

function DialGaugeSvg({ ratio, color, display }: { ratio: number; color: string; display: string }) {
  const startDeg = -210;
  const sweepDeg = 240;
  const needleDeg = startDeg + ratio * sweepDeg;
  const r = 44;
  const cx = 60;
  const cy = 62;
  const arcPath = (pct: number) => {
    const a1 = (startDeg * Math.PI) / 180;
    const a2 = ((startDeg + Math.max(0.001, pct) * sweepDeg) * Math.PI) / 180;
    const x1 = cx + r * Math.cos(a1);
    const y1 = cy + r * Math.sin(a1);
    const x2 = cx + r * Math.cos(a2);
    const y2 = cy + r * Math.sin(a2);
    const large = pct * sweepDeg > 180 ? 1 : 0;
    return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  };
  const rad = (needleDeg * Math.PI) / 180;
  const nx = cx + 34 * Math.cos(rad);
  const ny = cy + 34 * Math.sin(rad);

  return (
    <svg className="kit-gauge-dial-svg" viewBox="0 0 120 92" aria-hidden="true">
      <path d={arcPath(1)} fill="none" stroke="var(--divider)" strokeWidth="8" strokeLinecap="round" />
      <path d={arcPath(ratio)} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" />
      <line x1={cx} y1={cy} x2={nx.toFixed(1)} y2={ny.toFixed(1)} stroke="var(--text)" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx={cx} cy={cy} r="4.2" fill={color} />
      <text x={cx} y="86" textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--text)">{display}</text>
    </svg>
  );
}

export function BoardGauge({
  title,
  items,
  variant = 'dial',
}: {
  title: string;
  items: Rows;
  variant?: string;
}) {
  const mode = variant || 'dial';

  return (
    <Panel title={title} icon={mode === 'thermometer' ? 'thermometer' : 'gauge'}>
      <div className={`kit-gauges is-${mode}`}>
        {items.map((row, idx) => {
          const label = String(row[0] ?? '');
          const { ratio, display } = parseGaugeRatio(row[1], row[2]);
          const note = row[3] !== undefined ? String(row[3]).trim() : '';
          const color = CAT_INKS[idx % CAT_INKS.length];

          if (mode === 'ring') {
            const circ = 2 * Math.PI * 34;
            const dash = circ * ratio;
            return (
              <div key={idx} className={`kit-gauge-card is-ring is-cat-${(idx % 6) + 1}`}>
                <svg className="kit-gauge-ring-svg" width="88" height="88" viewBox="0 0 88 88" aria-hidden="true">
                  <circle cx="44" cy="44" r="34" fill="none" stroke="var(--divider)" strokeWidth="7" />
                  <circle
                    cx="44"
                    cy="44"
                    r="34"
                    fill="none"
                    stroke={color}
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
                    transform="rotate(-90 44 44)"
                  />
                  <text x="44" y="48" textAnchor="middle" fontSize="14" fontWeight="700" fill="var(--text)">{display}</text>
                </svg>
                <strong>{label}</strong>
                {note && <small>{note}</small>}
              </div>
            );
          }

          if (mode === 'segments') {
            const filled = Math.round(ratio * 10);
            return (
              <div key={idx} className={`kit-gauge-row is-cat-${(idx % 6) + 1}`}>
                <div className="kit-gauge-row-head">
                  <strong>{label}</strong>
                  <span>{display}</span>
                </div>
                <div className="kit-gauge-segs" aria-hidden="true">
                  {Array.from({ length: 10 }, (_, s) => (
                    <i key={s} className={s < filled ? 'is-on' : undefined} />
                  ))}
                </div>
                {note && <small>{note}</small>}
              </div>
            );
          }

          if (mode === 'battery') {
            return (
              <div key={idx} className={`kit-gauge-row is-cat-${(idx % 6) + 1}`}>
                <div className="kit-gauge-row-head">
                  <strong>{label}</strong>
                  <span>{display}</span>
                </div>
                <div className="kit-gauge-battery">
                  <div className="kit-gauge-battery-shell">
                    <div className="kit-gauge-battery-fill" style={{ width: `${Math.round(ratio * 100)}%` }} />
                  </div>
                  <span className="kit-gauge-battery-cap" aria-hidden="true" />
                </div>
                {note && <small>{note}</small>}
              </div>
            );
          }

          if (mode === 'thermometer') {
            return (
              <div key={idx} className={`kit-gauge-card is-thermo is-cat-${(idx % 6) + 1}`}>
                <div className="kit-thermo-tube" aria-hidden="true">
                  <div className="kit-thermo-fill" style={{ height: `${Math.max(8, Math.round(ratio * 100))}%` }} />
                </div>
                <div className="kit-thermo-bulb" aria-hidden="true" />
                <span className="kit-thermo-val">{display}</span>
                <strong>{label}</strong>
                {note && <small>{note}</small>}
              </div>
            );
          }

          return (
            <div key={idx} className={`kit-gauge-card is-dial is-cat-${(idx % 6) + 1}`}>
              <DialGaugeSvg ratio={ratio} color={color} display={display} />
              <strong>{label}</strong>
              {note && <small>{note}</small>}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

export function BoardMetrics({ items, variant = 'cards' }: { items: Rows; variant?: string }) {
  const mode = variant || 'cards';

  if (mode === 'compact') {
    return (
      <div className="kit-metrics-compact">
        {items.map(([label, value, note, icon], i) => (
          <div key={i} className={`kit-metric-inline is-cat-${(i % 6) + 1}`}>
            {icon !== undefined && <KitIcon name={icon} size={14} className="kit-metric-icon" />}
            <span>{label}</span>
            <strong>{value}</strong>
            {note !== undefined && String(note).trim() && <small>{note}</small>}
          </div>
        ))}
      </div>
    );
  }

  if (mode === 'flip') {
    return (
      <div className="kit-metrics-flip">
        {items.map(([label, value, note, icon], i) => (
          <div key={i} className={`kit-metric-flip is-cat-${(i % 6) + 1}`}>
            <div className="kit-metric-flip-head">
              {icon !== undefined && <KitIcon name={icon} size={14} className="kit-metric-icon" />}
              <span>{label}</span>
            </div>
            <div className="kit-flip-tile is-wide"><span>{value}</span></div>
            {note !== undefined && String(note).trim() && <small>{note}</small>}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={mode === 'hero' ? 'oui-metrics is-hero' : 'oui-metrics'}>
      {items.map(([label, value, note, icon], i) => (
        <Card width="full" className={mode === 'hero' && i === 0 ? 'oui-metric is-hero-lead' : 'oui-metric'} key={i}>
          <InkFrame seed={i + 20} />
          <span className="kit-metric-label">
            {icon !== undefined && <KitIcon name={icon} size={14} className="kit-metric-icon" />}
            <span>{label}</span>
          </span>
          <strong>{value}</strong>
          {note !== undefined && String(note).trim() && <small>{note}</small>}
        </Card>
      ))}
    </div>
  );
}

const TABLE_PAGE_SIZE = 50;
const TABLE_PREVIEW_ROWS = 20;

export function DataTable({ columns, rows, compact }: { columns: string[]; rows: Rows; compact?: boolean }) {
  const { preview } = useBoardKit();
  const [sort, setSort] = useState({ index: -1, direction: 1 });
  const viewport = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const changePage = (next: number) => {
    if (viewport.current) viewport.current.scrollTop = 0;
    setPage(next);
  };
  const [showAll, setShowAll] = useState(false);
  const { index, direction } = sort;
  const display = preview || index < 0 ? rows : [...rows].sort((a, b) => {
    const x = a[index];
    const y = b[index];
    return direction * (typeof x === 'number' && typeof y === 'number'
      ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true }));
  });
  const totalRows = display.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / TABLE_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleRows = preview
    ? display.slice(0, TABLE_PREVIEW_ROWS)
    : (showAll || totalRows <= TABLE_PAGE_SIZE
      ? display
      : display.slice(safePage * TABLE_PAGE_SIZE, (safePage + 1) * TABLE_PAGE_SIZE));

  return (
    <div>
      <div ref={viewport} className={compact ? 'oui-table is-compact' : 'oui-table'}>
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((label, i) => (
                <TableHead
                  key={i}
                  aria-sort={index === i ? (direction === 1 ? 'ascending' : 'descending') : undefined}
                >
                  {preview ? label : (
                    <button
                      type="button"
                      onClick={() => {
                        changePage(0);
                        setSort({ index: i, direction: index === i ? -direction : 1 });
                      }}
                    >
                      {label}<ArrowUpDown size={12} />
                    </button>
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map((row, n) => (
              <TableRow key={safePage * TABLE_PAGE_SIZE + n}>
                {row.map((v, i) => (
                  <TableCell key={i}>
                    {i === 0 && <i aria-hidden="true" className="oui-row-dot" />}
                    {v}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {preview && totalRows > TABLE_PREVIEW_ROWS && (
        <div className="kit-table-pager">
          <span>已显示前 {TABLE_PREVIEW_ROWS} 行，共 {totalRows} 行（双击查看全部）</span>
        </div>
      )}
      {!preview && totalRows > TABLE_PAGE_SIZE && (
        <div className="kit-table-pager">
          <span>
            {showAll
              ? `已展开全部 ${totalRows} 行`
              : `第 ${safePage + 1} / ${totalPages} 页 · 共 ${totalRows} 行`}
          </span>
          <div className="kit-table-pager-actions">
            {!showAll && (
              <>
                <button
                  type="button"
                  disabled={safePage <= 0}
                  onClick={() => changePage(safePage - 1)}
                >
                  上一页
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => changePage(safePage + 1)}
                >
                  下一页
                </button>
              </>
            )}
            <button type="button" onClick={() => {
              changePage(0);
              setShowAll(v => !v);
            }}>
              {showAll ? '分页浏览' : `展开全部 (${totalRows})`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function FunnelChart({ labels, series }: { labels: string[]; series: Rows }) {
  const vals = series[0]?.slice(1).map(v => Math.max(0, Number(v) || 0)) || [];
  const max = Math.max(...vals, 1);
  return (
    <div className="kit-funnel">
      {labels.map((label, i) => {
        const val = vals[i] ?? 0;
        const pct = Math.max(18, Math.round((val / max) * 100));
        const conv = i > 0 && vals[0] > 0 ? `${Math.round((val / vals[0]) * 100)}%` : '100%';
        return (
          <div key={i} className={`kit-funnel-row is-cat-${(i % 6) + 1}`}>
            <span className="kit-funnel-label">{label}</span>
            <div className="kit-funnel-track">
              <div className="kit-funnel-bar" style={{ width: `${pct}%` }}>
                <strong>{val}</strong>
              </div>
            </div>
            <span className="kit-funnel-pct">{conv}</span>
          </div>
        );
      })}
    </div>
  );
}

function HeatmapChart({ labels, series }: { labels: string[]; series: Rows }) {
  const allNums = series.flatMap(r => r.slice(1).map(v => Number(v) || 0));
  const min = Math.min(...allNums, 0);
  const max = Math.max(...allNums, 1);
  const span = Math.max(1e-6, max - min);

  return (
    <div className="kit-heatmap-wrap">
      <div className="kit-heatmap" style={{ gridTemplateColumns: `minmax(84px, auto) repeat(${labels.length}, minmax(48px, 1fr))` }}>
        <div className="kit-hm-corner" />
        {labels.map((l, i) => <div key={i} className="kit-hm-col">{l}</div>)}
        {series.map((row, ri) => (
          <div key={ri} className="kit-hm-row-group">
            <div className="kit-hm-row-label">{String(row[0] ?? '')}</div>
            {row.slice(1).map((v, ci) => {
              const num = Number(v) || 0;
              const level = Math.min(1, Math.max(0, (num - min) / span));
              return (
                <div key={ci} className="kit-hm-cell" title={`${row[0]} · ${labels[ci]}: ${num}`}>
                  <span className="kit-hm-bg" style={{ opacity: 0.1 + level * 0.72 }} aria-hidden="true" />
                  <span className="kit-hm-val">{num}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

// Cards have no hover tooltips. Keep each exact value visible alongside its
// bar, with one shared zero line for mixed positive and negative measurements.
function PreviewBars({ labels, series }: { labels: string[]; series: Rows[number] }) {
  const values = series.slice(1).map(Number);
  const low = values.reduce((min, n) => Math.min(min, n), 0);
  const high = values.reduce((max, n) => Math.max(max, n), 0);
  const span = high - low || 1;
  const zero = -low / span * 100;
  return <div className="oui-preview-bars">
    {labels.map((label, i) => {
      const length = values[i] / span * 100;
      return <div key={label}>
        <span>{label}</span>
        <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden>
          <rect width="100" height="10" fill="currentColor" opacity=".07" />
          <rect x={zero + Math.min(0, length)} width={Math.abs(length)} height="10"
            fill={values[i] < 0 ? 'var(--wb-red)' : 'var(--wb-blue)'} />
          <path d={'M' + zero + ' 0v10'} stroke="currentColor" strokeOpacity=".45" vectorEffect="non-scaling-stroke" />
        </svg>
        <b>{series[i + 1]}</b>
      </div>;
    })}
  </div>;
}

export function BoardChart({
  title,
  kind,
  labels,
  series,
}: {
  title: string;
  kind: string;
  labels: string[];
  series: Rows;
}) {
  const { preview } = useBoardKit();
  const [table, setTable] = useState(false);
  const names = series.map(row => String(row[0]));
  const rows = labels.map((label, i) => [label, ...series.map(row => row[i + 1])]);
  let category = '类别';
  while (names.includes(category)) category += '·';
  const keys = [category, ...names];
  const data = rows.map(row => Object.fromEntries(keys.map((key, i) => [key, row[i]])));
  const condensed = preview || labels.length <= 8;
  const base = {
    data,
    categoryKey: category,
    height: preview ? 166 : 264,
    isAnimationActive: false,
    legend: !preview && (names.length > 1 || kind === 'pie'),
  };

  return (
    <Panel
      title={title}
      icon="chart"
      tools={!preview && (
        <button type="button" className="oui-switch" onClick={() => setTable(v => !v)}>
          {table ? <ChartNoAxesCombined size={14} /> : <Table2 size={14} />}
          {table ? '图表' : '数据'}
        </button>
      )}
    >
      {table ? (
        <DataTable columns={keys} rows={rows} />
      ) : kind === 'funnel' ? (
        <FunnelChart labels={labels} series={series} />
      ) : kind === 'heatmap' ? (
        <HeatmapChart labels={labels} series={series} />
      ) : (
        <div className="oui-chart" role="group" aria-label={title}>
          {names.length === 1 && kind !== 'pie' && <small>{names[0]}</small>}
          {preview && kind === 'bar' && series.length === 1 ? <PreviewBars labels={labels} series={series[0]} />
            : kind === 'pie' ? <PieChart {...base} dataKey={names[0]} variant="donut" format="number" />
            : kind === 'radar' ? <RadarChart {...base} />
            : kind === 'line' ? <LineChart {...base} condensed={condensed} />
            : kind === 'area' ? <AreaChart {...base} stacked={false} variant="linear" condensed={condensed} />
            : <BarChart {...base} variant="grouped" condensed={condensed} />}
        </div>
      )}
    </Panel>
  );
}
