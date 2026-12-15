import { useMemo } from 'react';
import { Moon, Sun } from 'lucide-react';
import { Panel } from '../primitives/Panel';
import { CAT_INKS, type Rows } from '../context';
import { useBoardStyle } from '../../BoardStyle';

type ParsedClock = {
  hours: number;
  minutes: number;
  seconds: number;
  hasSeconds: boolean;
  isDay: boolean;
  display: string;
  parts: Array<{ value: string; unit: string }>;
};

function parseClockTime(raw: string | number): ParsedClock {
  const str = String(raw ?? '').trim();
  const hms = str.match(/(\d{1,3})\s*[:：]\s*(\d{1,2})(?:\s*[:：]\s*(\d{1,2}))?/);
  const pm = /\bpm\b|下午|晚上/i.test(str);
  const am = /\bam\b|上午|凌晨/i.test(str);
  let hours = 10;
  let minutes = 10;
  let seconds = 0;
  let hasSeconds = false;
  if (hms) {
    hours = Number(hms[1]);
    minutes = Math.min(59, Number(hms[2]));
    if (hms[3] !== undefined) {
      seconds = Math.min(59, Number(hms[3]));
      hasSeconds = true;
    }
    if (pm && hours < 12) hours += 12;
    if (am && hours === 12) hours = 0;
  }
  const dayMatch = str.match(/(\d+)\s*(?:天|d\b|days?)/i);
  const days = dayMatch ? Number(dayMatch[1]) : 0;
  const pad = (n: number) => String(Math.max(0, Math.floor(n))).padStart(2, '0');
  const display = hms
    ? (hasSeconds ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(hours)}:${pad(minutes)}`)
    : (str || '--:--');
  const parts: Array<{ value: string; unit: string }> = [];
  if (days > 0) parts.push({ value: pad(days), unit: '天' });
  parts.push({ value: pad(hours), unit: '时' });
  parts.push({ value: pad(minutes), unit: '分' });
  if (hasSeconds || days > 0) parts.push({ value: pad(seconds), unit: '秒' });
  return {
    hours: hours % 24,
    minutes,
    seconds,
    hasSeconds,
    isDay: (hours % 24) >= 6 && (hours % 24) < 19,
    display,
    parts,
  };
}

function AnalogFace({ parsed, size = 112, accent }: { parsed: ParsedClock; size?: number; accent: string }) {
  const poster = useBoardStyle()?.style === 'poster';
  const hourAngle = ((parsed.hours % 12) + parsed.minutes / 60) * 30;
  const minAngle = (parsed.minutes + parsed.seconds / 60) * 6;
  const secAngle = parsed.seconds * 6;

  return (
    <svg className="kit-clock-svg" width={size} height={size} viewBox="0 0 120 120" aria-hidden="true">
      <circle
        cx="60"
        cy="60"
        r="54"
        fill="var(--surface-canvas)"
        stroke={poster ? 'var(--poster-type)' : 'var(--border-strong)'}
        strokeWidth={poster ? 2.4 : 1.8}
      />
      <circle cx="60" cy="60" r="48" fill="none" stroke="var(--divider)" strokeWidth="0.9" strokeDasharray={poster ? undefined : '2 3'} />
      {Array.from({ length: 12 }, (_, i) => {
        const angle = i * 30;
        const major = i % 3 === 0;
        return (
          <line
            key={i}
            x1="60"
            y1={major ? 12 : 14}
            x2="60"
            y2={major ? 21 : 18}
            stroke={major ? 'var(--text)' : 'var(--muted)'}
            strokeWidth={major ? 2.2 : 1.2}
            strokeLinecap="round"
            transform={`rotate(${angle} 60 60)`}
          />
        );
      })}
      {/* Hour hand */}
      <line
        x1="60"
        y1="60"
        x2="60"
        y2="34"
        stroke="var(--text)"
        strokeWidth="3.2"
        strokeLinecap="round"
        transform={`rotate(${hourAngle} 60 60)`}
      />
      {/* Minute hand */}
      <line
        x1="60"
        y1="60"
        x2="60"
        y2="22"
        stroke={accent}
        strokeWidth="2.2"
        strokeLinecap="round"
        transform={`rotate(${minAngle} 60 60)`}
      />
      {/* Second hand */}
      {parsed.hasSeconds && (
        <line
          x1="60"
          y1="68"
          x2="60"
          y2="18"
          stroke="var(--error)"
          strokeWidth="1.2"
          strokeLinecap="round"
          transform={`rotate(${secAngle} 60 60)`}
        />
      )}
      <circle cx="60" cy="60" r="3.6" fill={accent} />
      <circle cx="60" cy="60" r="1.4" fill="var(--surface-canvas)" />
    </svg>
  );
}

export function BoardClock({
  title,
  items,
  variant = 'analog',
}: {
  title: string;
  items: Rows;
  variant?: string;
}) {
  const mode = variant || 'analog';

  return (
    <Panel title={title} icon={mode === 'countdown' ? 'timer' : 'clock'}>
      <div className={`kit-clocks is-${mode}`}>
        {items.map((row, idx) => {
          const label = String(row[0] ?? '');
          const rawTime = row[1] ?? row[0] ?? '';
          const note = row[2] !== undefined ? String(row[2]).trim() : '';
          const extra = row[3] !== undefined ? String(row[3]).trim() : '';
          const parsed = parseClockTime(rawTime);
          const accent = CAT_INKS[idx % CAT_INKS.length];

          if (mode === 'digital') {
            return (
              <div key={idx} className={`kit-clock-card is-digital is-cat-${(idx % 6) + 1}`}>
                <div className="kit-clock-meta">
                  <span className="kit-clock-label">{label}</span>
                  {note && <span className="kit-clock-badge">{note}</span>}
                </div>
                <div className="kit-clock-led">{parsed.display}</div>
                {extra && <div className="kit-clock-note">{extra}</div>}
              </div>
            );
          }

          if (mode === 'flip' || mode === 'countdown') {
            return (
              <div key={idx} className={`kit-clock-card is-flip is-cat-${(idx % 6) + 1}`}>
                <div className="kit-clock-meta">
                  <span className="kit-clock-label">{label}</span>
                  {note && <span className="kit-clock-badge">{note}</span>}
                </div>
                <div className="kit-flip-row">
                  {parsed.parts.map((part, pi) => (
                    <div key={pi} className="kit-flip-unit">
                      <div className="kit-flip-tile">
                        <span>{part.value}</span>
                      </div>
                      <small>{part.unit}</small>
                    </div>
                  ))}
                </div>
                {extra && <div className="kit-clock-note">{extra}</div>}
              </div>
            );
          }

          if (mode === 'world') {
            return (
              <div key={idx} className={`kit-clock-card is-world is-cat-${(idx % 6) + 1}`}>
                <AnalogFace parsed={parsed} size={74} accent={accent} />
                <div className="kit-clock-world-info">
                  <div className="kit-clock-world-head">
                    <strong>{label}</strong>
                    <span className="kit-clock-daynight" title={parsed.isDay ? '白天' : '夜间'}>
                      {parsed.isDay ? <Sun size={13} /> : <Moon size={13} />}
                    </span>
                  </div>
                  <div className="kit-clock-world-time">{parsed.display}</div>
                  {note && <span className="kit-clock-badge">{note}</span>}
                </div>
              </div>
            );
          }

          return (
            <div key={idx} className={`kit-clock-card is-analog is-cat-${(idx % 6) + 1}`}>
              <AnalogFace parsed={parsed} size={112} accent={accent} />
              <div className="kit-clock-analog-caption">
                <strong>{label}</strong>
                <span className="kit-clock-subtime">{parsed.display}</span>
                {note && <small>{note}</small>}
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

type ParsedDate = { year?: number; month?: number; day?: number; raw: string };

function parseDateToken(raw: string | number): ParsedDate {
  const s = String(raw ?? '').trim();
  const full = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (full) return { year: Number(full[1]), month: Number(full[2]), day: Number(full[3]), raw: s };
  const md = s.match(/(\d{1,2})[-/.月](\d{1,2})/);
  if (md) return { month: Number(md[1]), day: Number(md[2]), raw: s };
  const dOnly = s.match(/^(\d{1,2})$/);
  if (dOnly) return { day: Number(dOnly[1]), raw: s };
  return { raw: s };
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function MonthGrid({ items, anchor }: { items: Rows; anchor?: string }) {
  const grid = useMemo(() => {
    const now = new Date();
    let year = now.getFullYear();
    let month = now.getMonth() + 1;
    const anchorMatch = String(anchor || '').match(/(\d{4})[-/.年](\d{1,2})/);
    if (anchorMatch) {
      year = Number(anchorMatch[1]);
      month = Math.min(12, Math.max(1, Number(anchorMatch[2])));
    } else {
      for (const row of items) {
        const parsed = parseDateToken(row[0]);
        if (parsed.year) year = parsed.year;
        if (parsed.month) {
          month = Math.min(12, Math.max(1, parsed.month));
          break;
        }
      }
    }
    const firstDay = new Date(year, month - 1, 1);
    const startOffset = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(year, month, 0).getDate();
    const marked = new Map<number, { title: string; note: string; idx: number }>();
    items.forEach((row, idx) => {
      const parsed = parseDateToken(row[0]);
      if (parsed.day && parsed.day >= 1 && parsed.day <= daysInMonth && (!parsed.month || parsed.month === month)) {
        marked.set(parsed.day, {
          title: String(row[1] ?? ''),
          note: row[2] !== undefined ? String(row[2]) : '',
          idx,
        });
      }
    });
    const cells: Array<{ day: number | null; mark?: { title: string; note: string; idx: number } }> = [];
    for (let i = 0; i < startOffset; i++) cells.push({ day: null });
    for (let d = 1; d <= daysInMonth; d++) cells.push({ day: d, mark: marked.get(d) });
    return { year, month, cells };
  }, [items, anchor]);

  return (
    <div className="kit-cal-month">
      <div className="kit-cal-month-head">
        <strong>{grid.year} 年 {grid.month} 月</strong>
        <span>{items.length} 项日程标记</span>
      </div>
      <div className="kit-cal-weekdays">
        {WEEKDAYS.map(w => <span key={w}>{w}</span>)}
      </div>
      <div className="kit-cal-grid">
        {grid.cells.map((cell, i) => (
          <div
            key={i}
            className={`kit-cal-cell${cell.day === null ? ' is-empty' : ''}${cell.mark ? ` is-marked is-cat-${(cell.mark.idx % 6) + 1}` : ''}`}
            title={cell.mark ? `${cell.mark.title}${cell.mark.note ? ' · ' + cell.mark.note : ''}` : undefined}
          >
            {cell.day !== null && <span>{cell.day}</span>}
            {cell.mark && <i aria-hidden="true" />}
          </div>
        ))}
      </div>
      <div className="kit-cal-legend">
        {items.map((row, idx) => (
          <div key={idx} className={`kit-cal-legend-item is-cat-${(idx % 6) + 1}`}>
            <i aria-hidden="true" />
            <span className="kit-cal-legend-date">{String(row[0] ?? '')}</span>
            <strong>{String(row[1] ?? '')}</strong>
            {row[2] !== undefined && String(row[2]).trim() && <small>{String(row[2])}</small>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function BoardCalendar({
  title,
  items,
  variant = 'tearoff',
  anchor,
}: {
  title: string;
  items: Rows;
  variant?: string;
  anchor?: string;
}) {
  const mode = variant || 'tearoff';

  return (
    <Panel title={title} icon="calendar">
      {mode === 'month' ? (
        <MonthGrid items={items} anchor={anchor} />
      ) : mode === 'schedule' ? (
        <div className="kit-cal-schedule">
          {items.map((row, idx) => (
            <div key={idx} className={`kit-cal-slot is-cat-${(idx % 6) + 1}`}>
              <span className="kit-cal-slot-time">{String(row[0] ?? '')}</span>
              <span className="kit-cal-slot-bar" aria-hidden="true" />
              <div className="kit-cal-slot-body">
                <strong>{String(row[1] ?? '')}</strong>
                {row[2] !== undefined && String(row[2]).trim() && <p>{String(row[2])}</p>}
              </div>
              {row[3] !== undefined && String(row[3]).trim() && (
                <span className="kit-cal-slot-tag">{String(row[3])}</span>
              )}
            </div>
          ))}
        </div>
      ) : mode === 'range' ? (
        <div className="kit-cal-ranges">
          {items.map((row, idx) => (
            <div key={idx} className={`kit-cal-range is-cat-${(idx % 6) + 1}`}>
              <div className="kit-cal-range-dates">
                <span>{String(row[0] ?? '')}</span>
                <span className="kit-cal-range-arrow" aria-hidden="true">→</span>
                <span>{String(row[1] ?? '')}</span>
              </div>
              <div className="kit-cal-range-body">
                <strong>{String(row[2] ?? row[1] ?? '')}</strong>
                {row[3] !== undefined && String(row[3]).trim() && <small>{String(row[3])}</small>}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="kit-cal-tearoffs">
          {items.map((row, idx) => {
            const parsed = parseDateToken(row[0]);
            const monthLabel = parsed.year && parsed.month
              ? `${parsed.year}.${String(parsed.month).padStart(2, '0')}`
              : parsed.month
                ? `${parsed.month} 月`
                : '日期';
            const bigDay = parsed.day !== undefined ? String(parsed.day).padStart(2, '0') : parsed.raw;
            const heading = String(row[1] ?? '');
            const note = row[2] !== undefined ? String(row[2]).trim() : '';
            const tag = row[3] !== undefined ? String(row[3]).trim() : '';
            return (
              <div key={idx} className={`kit-cal-tearoff is-cat-${(idx % 6) + 1}`}>
                <div className="kit-cal-tearoff-top">
                  <span className="kit-cal-rings" aria-hidden="true"><i /><i /></span>
                  <span>{monthLabel}</span>
                </div>
                <div className="kit-cal-tearoff-body">
                  <div className="kit-cal-tearoff-day">{bigDay}</div>
                  {heading && <strong>{heading}</strong>}
                  {note && <small>{note}</small>}
                  {tag && <span className="kit-cal-tearoff-tag">{tag}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
