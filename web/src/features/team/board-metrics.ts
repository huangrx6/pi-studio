import { intervalChange } from './board-trend.ts';

export type MetricSample = number | null;

export function metricDifference(before: MetricSample, after: MetricSample, unit: string, relative: boolean) {
  if (before == null || after == null || !Number.isFinite(before) || !Number.isFinite(after)) return '缺少数据';
  if (relative && before <= 0) return before === 0 ? '基准为零' : '基准为负';
  if (before === after) return '持平';
  if (relative) {
    const percent = (after - before) / before * 100;
    if (!Number.isFinite(percent)) return '超出范围';
    const magnitude = Math.abs(percent);
    if (magnitude < 0.01) return (percent < 0 ? '下降' : '上升') + '不足 0.01%';
    return (percent < 0 ? '−' : '+') + Number(magnitude.toFixed(2)) + '%';
  }
  if (!Number.isFinite(after - before)) return '超出范围';
  const suffix = ['%', '％'].includes(unit.trim()) ? '个百分点' : unit.trim();
  return [intervalChange(before, after), suffix].filter(Boolean).join(' ');
}

// A single zero baseline per pair. Scale first to avoid overflow for large opposite signs.
export function metricBars(before: MetricSample, after: MetricSample) {
  const max = Math.max(Math.abs(before ?? 0), Math.abs(after ?? 0)) || 1;
  const a = (before ?? 0) / max, b = (after ?? 0) / max;
  const low = Math.min(0, a, b);
  const scale = 100 / (Math.max(0, a, b) - low || 1);
  const bar = (value: number) => ({
    left: (Math.min(0, value) - low) * scale + '%',
    width: Math.abs(value) * scale + '%',
  });
  return { zero: -low * scale + '%', before: bar(a), after: bar(b) };
}
