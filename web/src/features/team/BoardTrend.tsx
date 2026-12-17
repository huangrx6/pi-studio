import { createContext, useContext } from 'react';
import { LineChartCondensed } from '@openuidev/react-ui';
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react';
import { intervalChange, trendShape, type ChartSeries } from './board-trend';

export const ChartPreview = createContext(false);

type TrendProps = {
  labels: string[];
  series: ChartSeries[];
  variant?: 'linear' | 'step' | 'natural';
  height?: number;
  selection?: number;
  select: (index: number) => void;
};

// Use the SDK chart directly to expose its point click callback. Keep the
// ordered samples independent of the table's current filter and sort order.
export function BoardTrend({ labels, series, variant, height, selection, select }: TrendProps) {
  const last = labels.length - 1;
  const at = Math.min(selection ?? last, last);
  const move = (index: number) => select(Math.min(last, Math.max(1, index)));
  // Numeric height lets the SDK measure the plot without clipping its legend.
  const preview = useContext(ChartPreview);
  const detailHeight = typeof height === 'number' && Number.isFinite(height)
    ? Math.max(180, Math.min(600, height)) : 300;
  const data = labels.map((label, index) => ({
    category: label, ...Object.fromEntries(series.map(s => [s.category, s.values[index]])),
  }));

  return <div className="answer-trend">
    <div className="answer-trend-plot" onPointerDown={e => { if (e.button === 0) e.stopPropagation(); }}
      onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <LineChartCondensed data={data} categoryKey="category" variant={variant ?? 'linear'}
        height={preview ? 196 : detailHeight} fitLegendInHeight={false} isAnimationActive={false}
        showDots={labels.length <= 20} onClick={(_, index) => move(index)} />
    </div>
    <div className="answer-interval">
      <div role="group" aria-label="相邻区间" onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.stopPropagation();
        e.preventDefault();
        if (e.key === 'Home' || e.key === 'End') move(e.key === 'Home' ? 1 : last);
        else move(at + (e.key === 'ArrowLeft' ? -1 : 1));
      }}>
        {last > 1 && <button type="button" aria-label="上一区间" aria-disabled={at === 1}
          onClick={() => move(at - 1)}><ChevronLeft /></button>}
        <strong>{labels[at - 1]}</strong><ArrowRight aria-hidden="true" /><strong>{labels[at]}</strong>
        {last > 1 && <button type="button" aria-label="下一区间" aria-disabled={at === last}
          onClick={() => move(at + 1)}><ChevronRight /></button>}
      </div>
      <div className="answer-trend-readings" aria-live="polite" aria-atomic="true">
        {series.map(({ category, values }) => {
          const before = values[at - 1], after = values[at];
          return <div key={category}>
            <div><strong>{category}</strong>{last > 1 && <span>全段 · {trendShape(values)}</span>}</div>
            <div aria-label={labels[at - 1] + ' 到 ' + labels[at]}>
              <span>{before ?? '—'}</span><ArrowRight aria-hidden="true" /><strong>{after ?? '—'}</strong>
              <b>{intervalChange(before, after)}</b>
            </div>
          </div>;
        })}
      </div>
    </div>
  </div>;
}
