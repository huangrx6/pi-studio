import { useState } from 'react';
import '../styles/duration-chart.css';

export type DurationPoint = {
  id: string;
  time: number;
  duration: number;
  label: string;
  failed: boolean;
};

const clock = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

/** One bar per observation, ordered by start time. Missing observations are never zero-filled. */
export function DurationChart({ title, points, format }: {
  title: string;
  points: DurationPoint[];
  format: (ms: number) => string;
}) {
  const [hover, setHover] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const rows = points.filter(p => Number.isFinite(p.time) && Math.abs(p.time) <= 8.64e15 && Number.isFinite(p.duration) && p.duration >= 0)
    .sort((a, b) => a.time - b.time);
  const peak = Math.max(0, ...rows.map(p => p.duration));
  if (rows.length < 2 || !peak) return null;
  const current = rows.find(p => p.id === (hover ?? focus));
  const entry = rows.find(p => p.id === focus) ?? rows[0];
  return <figure className="duration-chart" aria-label={title}>
    <figcaption>
      <strong>{title}</strong>
      <span>{current ? current.label : `${rows.length} 次`}</span>
      <b>{current ? format(current.duration) : `最长 ${format(peak)}`}</b>
    </figcaption>
    <div className="duration-plot" onMouseLeave={() => setHover(undefined)}
      onKeyDown={event => {
        const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        if (!step && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        setHover(undefined);
        const index = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : rows.indexOf(entry) + step;
        (event.currentTarget.children[index] as HTMLElement | undefined)?.focus();
      }}>
      {rows.map(row => {
        const description = `${clock.format(row.time)} · ${row.label} · ${format(row.duration)}`;
        const bar = <i style={{ height: `${100 * row.duration / peak}%` }} />;
        const props = {
          className: 'duration-column',
          'aria-label': description,
          'data-failed': row.failed || undefined,
          'data-current': current?.id === row.id || undefined,
          tabIndex: row === entry ? 0 : -1,
          onMouseEnter: () => setHover(row.id),
          onFocus: () => setFocus(row.id),
          onBlur: () => setFocus(undefined),
        };
        return <span key={row.id} role="img" {...props}>{bar}</span>;
      })}
    </div>
    <div className="duration-axis">
      <span>{clock.format(rows[0].time)}</span>
      <span>{current && clock.format(current.time)}</span>
      <span>{clock.format(rows[rows.length - 1].time)}</span>
    </div>
  </figure>;
}
