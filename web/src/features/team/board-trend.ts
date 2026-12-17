export type ChartSeries = { category: string; values: (number | null)[] };

// Describe the entire ordered series separately from the selected interval.
// A gap breaks the sequence. Never join the two points on either side of it.
export function trendShape(values: ChartSeries['values']) {
  if (values.length < 2) return '';
  let direction = 0;
  let turns = 0;
  let flat = false;
  for (let i = 1; i < values.length; i++) {
    const before = values[i - 1], after = values[i];
    if (before == null || after == null || !Number.isFinite(before) || !Number.isFinite(after)) return '数据有缺失';
    if (before === after) { flat = true; continue; }
    const next = after > before ? 1 : -1;
    if (direction && direction !== next) turns++;
    direction = next;
  }
  if (turns > 1) return '有升有降';
  if (turns === 1) return direction > 0 ? '先降后升' : '先升后降';
  if (direction === 0) return '全程持平';
  if (flat) return direction > 0 ? '上升或持平' : '下降或持平';
  return direction > 0 ? '逐项上升' : '逐项下降';
}

export function intervalChange(before: number | null, after: number | null) {
  if (before == null || after == null || !Number.isFinite(before) || !Number.isFinite(after)) return '缺数据';
  if (before === after) return '持平';
  const diff = after - before;
  if (!Number.isFinite(diff)) return after > before ? '上升' : '下降';
  // Trim floating point noise in the delta only. Source readings are unchanged.
  const value = Number.isSafeInteger(diff) ? diff : Number(diff.toPrecision(12));
  return (value > 0 ? '+' : '−') + Math.abs(value);
}
