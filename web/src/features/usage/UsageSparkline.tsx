import type { UsageAnalyticsSnapshot } from '../../types/usage-types';
import { dayFromToday } from './usage-presentation';

function compact(value: number): string {
  return new Intl.NumberFormat('zh-CN', { notation: value >= 10_000 ? 'compact' : 'standard', maximumFractionDigits: 1 }).format(value || 0);
}

export function UsageSparkline({ daily, generatedAt }: Pick<UsageAnalyticsSnapshot, 'daily' | 'generatedAt'>) {
  // The database only returns active dates. Keep gaps and anchor today to the snapshot.
  const totals = new Map(daily.map(item => [item.day, item.totalTokens]));
  const points = Array.from({ length: 30 }, (_, i) => totals.get(dayFromToday(i - 29, generatedAt)) ?? 0);
  if (points.filter(value => value > 0).length < 3 || points.every(value => value === points[0])) return null;
  const max = Math.max(...points);
  const step = 100 / (points.length - 1);
  const coords = points.map((value, index) => `${(index * step).toFixed(2)},${(38 - (value / max) * 34).toFixed(2)}`).join(' ');
  const label = `近 ${points.length} 天每日 Token 趋势，峰值 ${compact(max)}`;
  return <svg
    className="usage-sparkline"
    viewBox="0 0 100 40"
    preserveAspectRatio="none"
    role="img"
    aria-label={label}
  >
    <title>{label}</title>
    <polygon points={`0,40 ${coords} 100,40`} fill="var(--accent-tint)" />
    <polyline
      points={coords}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
    />
  </svg>;
}
