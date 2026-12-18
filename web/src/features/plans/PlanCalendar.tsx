import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock,
  Play,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { addPickerDays, isoDay, parseIsoDay } from '../../shared/ui/date-picker';
import type { PlanDayEntry, PlanWeek, StudioPlan } from '../../types/plans';
import {
  formatRelativeCountdown,
  runStatus,
  scheduleLabel,
  timeLabel,
  weekdayNames,
} from './plan-display';
import { planScopeLabel } from './plans-list-model';

const shortDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', year: 'numeric' });

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const HOUR_ROW_PX = 56;
const MINI_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

type CalendarMode = 'week' | 'day';

function rangeLabel(first: Date, last: Date) {
  if (first.getFullYear() !== last.getFullYear()) return fullDate.format(first) + ' – ' + fullDate.format(last);
  return fullDate.format(first) + ' – ' + (first.getMonth() === last.getMonth() ? last.getDate() + '日' : shortDate.format(last));
}

function formatHourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`;
}

function buildMonthCells(year: number, month: number): Array<{ iso: string; day: number; inMonth: boolean }> {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, idx) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + idx);
    return {
      iso: isoDay(d),
      day: d.getDate(),
      inMonth: d.getMonth() === month,
    };
  });
}

export function PlanCalendar({
  dates,
  entries,
  plans,
  selected,
  today,
  next,
  inspectedId,
  workspaceName,
  onSelect,
  onInspectPlan,
  onHistory,
  onRunNow,
  onCreateForDay,
  onOpenAllPlans,
}: {
  dates: string[];
  entries?: PlanWeek['days'];
  plans: StudioPlan[];
  selected: string;
  today: string;
  next?: StudioPlan;
  inspectedId?: string | null;
  workspaceName: (cwd: string) => string;
  onSelect: (day: string) => void;
  onInspectPlan?: (plan: StudioPlan) => void;
  onHistory?: (planId: string | null) => void;
  onRunNow?: (plan: StudioPlan) => void;
  onCreateForDay?: (day: string, hour?: number) => void;
  onOpenAllPlans?: () => void;
}) {
  const selectedDate = parseIsoDay(selected)!;
  const [mode, setMode] = useState<CalendarMode>('week');
  const [viewMonth, setViewMonth] = useState<{ year: number; month: number }>(() => ({
    year: selectedDate.getFullYear(),
    month: selectedDate.getMonth(),
  }));
  const [clusterModal, setClusterModal] = useState<{ day: string; hour: number; items: PlanDayEntry[] } | null>(null);
  const [nowMinutes, setNowMinutes] = useState(() => {
    const n = new Date();
    return n.getHours() * 60 + n.getMinutes();
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const agendaRef = useRef<HTMLDivElement>(null);
  const ready = Boolean(entries);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const n = new Date();
      setNowMinutes(n.getHours() * 60 + n.getMinutes());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setClusterModal(null);
  }, [selected, mode]);

  const monthCells = useMemo(
    () => buildMonthCells(viewMonth.year, viewMonth.month),
    [viewMonth.year, viewMonth.month],
  );

  const weekSet = useMemo(() => new Set(dates), [dates]);
  const scheduledDaysSet = useMemo(() => {
    const set = new Set<string>();
    (entries || []).forEach((list, idx) => {
      if (list.length > 0 && dates[idx]) set.add(dates[idx]);
    });
    for (const plan of plans) {
      if (plan.nextAt !== null) set.add(isoDay(new Date(plan.nextAt)));
    }
    return set;
  }, [entries, dates, plans]);

  // Index entries by `${day}:${hour}` for O(1) cell lookup
  const entriesBySlot = useMemo(() => {
    const map = new Map<string, PlanDayEntry[]>();
    (entries || []).forEach((list, dayIdx) => {
      const day = dates[dayIdx];
      if (!day) return;
      for (const item of list) {
        const hour = new Date(item.at).getHours();
        const key = `${day}:${hour}`;
        const arr = map.get(key);
        if (arr) arr.push(item);
        else map.set(key, [item]);
      }
    });
    for (const arr of map.values()) {
      arr.sort((a, b) => a.at - b.at);
    }
    return map;
  }, [entries, dates]);

  // The split replaces the time grid with an agenda. Position only on reveal,
  // so background refreshes and resizing do not disturb manual scrolling.
  const scrollPeriod = mode === 'day' ? selected : dates[0];
  useLayoutEffect(() => {
    const grid = scrollRef.current;
    const agenda = agendaRef.current;
    if (!grid || !ready) return;
    const observer = new ResizeObserver(changes => {
      for (const { target, contentRect } of changes) {
        if (!contentRect.height) continue;
        if (target === agenda) {
          const day = agenda.querySelector<HTMLElement>('[aria-pressed="true"]');
          const row = day?.parentElement?.querySelector<HTMLElement>('[aria-current="true"]')
            ?? agenda.querySelector<HTMLElement>('[aria-current="true"]') ?? day;
          if (row) agenda.scrollTop += row.getBoundingClientRect().top - agenda.getBoundingClientRect().top - 56;
        } else {
          const first = grid.querySelector<HTMLElement>('.pcal-compact-pill, .pcal-day-event-card');
          grid.scrollTop = first ? Math.max(0, first.getBoundingClientRect().top - grid.getBoundingClientRect().top
            + grid.scrollTop - HOUR_ROW_PX - 10) : HOUR_ROW_PX * 7;
        }
        observer.unobserve(target);
      }
    });
    observer.observe(grid);
    if (agenda) observer.observe(agenda);
    return () => observer.disconnect();
  }, [mode, scrollPeriod, ready]);

  const nextAt = next?.nextAt;
  const nextDay = nextAt != null ? isoDay(new Date(nextAt)) : '';
  const selectedDayIdx = Math.max(0, dates.indexOf(selected));
  const selectedDayEntries = entries?.[selectedDayIdx] || [];
  const totalWeekEntries = (entries || []).reduce((sum, list) => sum + list.length, 0);
  const heading = mode === 'day'
    ? `${fullDate.format(selectedDate)} · 周${weekdayNames[selectedDate.getDay()]}`
    : rangeLabel(parseIsoDay(dates[0])!, parseIsoDay(dates[6])!);

  const activePlans = useMemo(
    () => plans.filter((p) => p.status === 'active' || !!p.activeRunId).slice(0, 6),
    [plans],
  );

  function shiftMonth(delta: number) {
    setViewMonth((prev) => {
      const d = new Date(prev.year, prev.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  }

  function handleSelectDay(day: string) {
    const d = parseIsoDay(day);
    if (d) {
      setViewMonth({ year: d.getFullYear(), month: d.getMonth() });
    }
    onSelect(day);
  }

  function resolveScope(entry: PlanDayEntry): string {
    const matched = plans.find((p) => p.id === entry.planId);
    if (entry.projectCwd === null) return '独立计划';
    if (entry.projectCwd) return workspaceName(entry.projectCwd);
    if (matched) return planScopeLabel(matched, workspaceName);
    return workspaceName(entry.workspace);
  }

  function openEntry(entry: PlanDayEntry) {
    const matched = plans.find((item) => item.id === entry.planId);
    setClusterModal(null);
    if (entry.status === 'scheduled' && matched && onInspectPlan) {
      handleSelectDay(isoDay(new Date(entry.at)));
      onInspectPlan(matched);
      return;
    }
    if (onHistory) {
      onHistory(entry.planId);
    } else if (matched && onInspectPlan) {
      onInspectPlan(matched);
    }
  }

  const nowTopPx = (nowMinutes / 60) * HOUR_ROW_PX;

  return (
    <section className="pcal-board" aria-label="周执行日程工作台">
      <aside className="pcal-rail">
        <div className="pcal-mini-card">
          <div className="pcal-mini-head">
            <strong>{viewMonth.year}年{viewMonth.month + 1}月</strong>
            <div className="pcal-mini-nav">
              <button type="button" className="icon-button compact" aria-label="上个月" onClick={() => shiftMonth(-1)}>
                <ChevronLeft size={14} />
              </button>
              <button type="button" className="icon-button compact" aria-label="下个月" onClick={() => shiftMonth(1)}>
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
          <div className="pcal-mini-weekdays" aria-hidden="true">
            {MINI_WEEKDAYS.map((w) => <span key={w}>{w}</span>)}
          </div>
          <div className="pcal-mini-grid" role="grid" aria-label="月历快选">
            {monthCells.map((cell) => {
              const isToday = cell.iso === today;
              const isSelected = cell.iso === selected;
              const inWeek = weekSet.has(cell.iso);
              const hasEvent = scheduledDaysSet.has(cell.iso);
              return (
                <button
                  key={cell.iso}
                  type="button"
                  className={[
                    'pcal-mini-day',
                    !cell.inMonth ? 'is-outside' : '',
                    inWeek ? 'is-in-week' : '',
                    isToday ? 'is-today' : '',
                    isSelected ? 'is-selected' : '',
                  ].filter(Boolean).join(' ')}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectDay(cell.iso)}
                >
                  <span>{cell.day}</span>
                  {hasEvent && <i className="pcal-mini-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="pcal-next">
          {next && nextAt != null ? (
            <>
              <button type="button" className="pcal-spotlight-hero"
                onClick={() => onInspectPlan ? onInspectPlan(next) : handleSelectDay(nextDay)}>
                <span><Clock size={13} />下次执行 · {formatRelativeCountdown(nextAt)}</span>
                <strong title={next.name}>{next.name}</strong>
                <time dateTime={new Date(nextAt).toISOString()}>
                  {shortDate.format(nextAt)} {nextDay === today ? '今天' : '周' + weekdayNames[new Date(nextAt).getDay()]} · {timeLabel(nextAt)}
                </time>
              </button>
              {onRunNow && !next.activeRunId && (
                <button type="button" className="icon-button" title="立即运行" aria-label={`立即运行 ${next.name}`}
                  onClick={() => onRunNow(next)}>
                  <Play size={14} />
                </button>
              )}
            </>
          ) : <span>暂无待执行排期</span>}
        </div>

        {/* Active Plans Quick Legend */}
        <div className="pcal-legend-card">
          <div className="pcal-legend-head">
            <span>启用中的计划</span>
            {onOpenAllPlans && (
              <button type="button" onClick={onOpenAllPlans}>
                全部 ({plans.length})
              </button>
            )}
          </div>
          {activePlans.length > 0 ? (
            <ul className="pcal-legend-list">
              {activePlans.map((plan) => (
                <li key={plan.id}>
                  <button
                    type="button"
                    onClick={() => onInspectPlan?.(plan)}
                  >
                    <span className="pcal-legend-title">
                      <span className={`pcal-legend-dot${plan.activeRunId ? ' is-running' : plan.consecutiveFailures > 0 ? ' is-error' : ''}`} aria-hidden="true" />
                      <strong>{plan.name}</strong>
                    </span>
                    <small className="pcal-legend-meta">{scheduleLabel(plan.schedule)}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="pcal-legend-empty">当前没有启用中的定时计划</p>
          )}
        </div>
      </aside>

      {/* Right Main Stage: Crisp Fixed-Height-Row 24h Scrollable Grid (Week / Day Mode) */}
      <div className="pcal-stage">
        <header className="pcal-stage-bar">
          <div className="pcal-stage-title">
            <h2>{heading}</h2>
            <span className="pcal-week-badge">
              {mode === 'day'
                ? (selectedDayEntries.length > 0 ? `当日 ${selectedDayEntries.length} 项` : '当日空闲')
                : (totalWeekEntries > 0 ? `本周 ${totalWeekEntries} 项` : '本周空闲')}
            </span>
          </div>

          <div className="pcal-stage-controls">
            <div className="pcal-mode-seg" role="group" aria-label="日历视图切换">
              <button
                type="button"
                aria-pressed={mode === 'week'}
                onClick={() => setMode('week')}
              >
                周视图
              </button>
              <button
                type="button"
                aria-pressed={mode === 'day'}
                onClick={() => setMode('day')}
              >
                日视图
              </button>
            </div>

            <nav className="pcal-stage-nav" aria-label="切换日期范围">
              <button
                type="button"
                className="icon-button"
                aria-label={mode === 'day' ? '前一天' : '上一周'}
                title={mode === 'day' ? '前一天' : '上一周'}
                onClick={() => handleSelectDay(addPickerDays(selected, mode === 'day' ? -1 : -7))}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="plan-today"
                title="回到今天"
                onClick={() => handleSelectDay(today)}
              >
                今天
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={mode === 'day' ? '后一天' : '下一周'}
                title={mode === 'day' ? '后一天' : '下一周'}
                onClick={() => handleSelectDay(addPickerDays(selected, mode === 'day' ? 1 : 7))}
              >
                <ChevronRight size={15} />
              </button>
            </nav>
          </div>
        </header>

        {/* Column Headers (Sticky above scrollable 24h grid) */}
        {mode === 'week' ? (
          <div className="pcal-days-header">
            <div className="pcal-axis-corner">时刻</div>
            {dates.map((day, idx) => {
              const d = parseIsoDay(day)!;
              const isToday = day === today;
              const isSelected = day === selected;
              const count = entries?.[idx]?.length ?? 0;
              return (
                <button
                  key={day}
                  type="button"
                  className={`pcal-day-col-head${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => handleSelectDay(day)}
                  onDoubleClick={() => {
                    handleSelectDay(day);
                    setMode('day');
                  }}
                >
                  <span className="pcal-day-col-wk">{isToday ? '今天' : `周${weekdayNames[d.getDay()]}`}</span>
                  <strong className="pcal-day-col-num">{d.getDate()}</strong>
                  {count > 0 && <span className="pcal-day-col-count">{count}</span>}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="pcal-day-header-bar">
            <div className="pcal-axis-corner">时刻</div>
            <div className="pcal-day-banner">
              <span>{selected === today ? '今天' : `周${weekdayNames[selectedDate.getDay()]}`} · 同点多任务自动横向并排展示</span>
              {selected >= today && onCreateForDay && (
                <button
                  type="button"
                  className="pcal-day-add-btn"
                  onClick={() => onCreateForDay(selected)}
                >
                  <CalendarPlus size={12} aria-hidden="true" />
                  <span>为此日新建计划</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Scrollable 24-Hour Fixed-Height Matrix */}
        {mode === 'week' && (
          <div className="pcal-week-agenda" ref={agendaRef}>
            {dates.map((day, idx) => {
              const items = entries?.[idx] || [];
              const date = parseIsoDay(day)!;
              return (
                <section key={day} aria-label={shortDate.format(date)}>
                  <button type="button" className="pcal-agenda-date" aria-pressed={day === selected}
                    onClick={() => { handleSelectDay(day); setMode('day'); }}>
                    <span>{day === today ? '今天' : '周' + weekdayNames[date.getDay()]}</span>
                    <strong>{date.getDate()}</strong>
                  </button>
                  <div>
                    {items.map((entry, index) => (
                      <button type="button" key={index} className="pcal-agenda-event"
                        aria-current={entry.status === 'scheduled' && entry.planId != null && entry.planId === inspectedId || undefined}
                        onClick={() => openEntry(entry)}>
                        <time>{timeLabel(entry.at)}</time>
                        <strong title={entry.name}>{entry.name}</strong>
                        <span className={`plan-state state-${entry.status}`}>
                          {entry.status === 'scheduled' ? '待执行' : runStatus[entry.status]}
                        </span>
                      </button>
                    ))}
                    {!items.length && <button type="button" className="pcal-agenda-empty"
                      onClick={() => { handleSelectDay(day); setMode('day'); }}>暂无安排</button>}
                  </div>
                </section>
              );
            })}
          </div>
        )}
        <div className="pcal-grid-scroll" ref={scrollRef}>
          {mode === 'week' ? (
            <div className="pcal-hourly-week">
              {HOURS.map((hour) => (
                <div key={hour} className="pcal-hour-row">
                  <div className="pcal-hour-label">
                    <time>{formatHourLabel(hour)}</time>
                  </div>
                  {dates.map((day) => {
                    const slotItems = entriesBySlot.get(`${day}:${hour}`) || [];
                    const isToday = day === today;
                    const isSelected = day === selected;
                    const primaryItem = slotItems[0];
                    const overflowCount = slotItems.length - 1;
                    return (
                      <div
                        key={`${hour}-${day}`}
                        className={`pcal-hour-cell${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}`}
                      >
                        {primaryItem && (
                          <button
                            type="button"
                            className={`pcal-compact-pill is-${primaryItem.status}${overflowCount > 0 ? ' is-stacked' : ''}`}
                            title={`${timeLabel(primaryItem.at)} · ${primaryItem.name} · ${resolveScope(primaryItem)}`}
                            onClick={() => openEntry(primaryItem)}
                          >
                            <span className="pcal-compact-top">
                              <time>{timeLabel(primaryItem.at)}</time>
                              {overflowCount === 0 && (
                                <span className="pcal-compact-state">
                                  {primaryItem.status === 'scheduled' ? '待执行' : runStatus[primaryItem.status]}
                                </span>
                              )}
                            </span>
                            <strong className="pcal-compact-title">{primaryItem.name}</strong>
                          </button>
                        )}

                        {overflowCount > 0 && (
                          <button
                            type="button"
                            className="pcal-cluster-pill"
                            title={`查看 ${day} ${formatHourLabel(hour)} 的全部 ${slotItems.length} 项任务`}
                            onClick={() => setClusterModal({ day, hour, items: slotItems })}
                          >
                            +{overflowCount} 项同点任务
                          </button>
                        )}

                        {slotItems.length === 0 && onCreateForDay && day >= today && (
                          <button
                            type="button"
                            className="pcal-slot-add"
                            title={`在 ${day} ${formatHourLabel(hour)} 添加计划`}
                            aria-label={`在 ${day} ${formatHourLabel(hour)} 添加计划`}
                            onClick={() => {
                              handleSelectDay(day);
                              onCreateForDay(day, hour);
                            }}
                          >
                            <CalendarPlus size={12} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}

              {/* Subtle live current-time hairline across today's column */}
              {dates.includes(today) && (
                <div
                  className="pcal-now-line"
                  style={{ top: `${nowTopPx}px` }}
                  aria-hidden="true"
                >
                  <span className="pcal-now-dot" />
                </div>
              )}
            </div>
          ) : (
            <div className="pcal-hourly-day">
              {HOURS.map((hour) => {
                const slotItems = entriesBySlot.get(`${selected}:${hour}`) || [];
                return (
                  <div key={hour} className="pcal-day-hour-row">
                    <div className="pcal-hour-label">
                      <time>{formatHourLabel(hour)}</time>
                    </div>
                    <div className="pcal-day-hour-lane">
                      {slotItems.map((entry) => {
                        const matched = plans.find((p) => p.id === entry.planId);
                        return (
                          <div
                            key={`${entry.planId || entry.name}-${entry.at}-${entry.status}`}
                            className={`pcal-day-event-card is-${entry.status}`}
                          >
                            <button
                              type="button"
                              className="pcal-day-event-hit"
                              onClick={() => openEntry(entry)}
                            >
                              <span className="pcal-day-event-top">
                                <time>{timeLabel(entry.at)}</time>
                                <span className="pcal-compact-state">
                                  {entry.status === 'scheduled' ? '待执行' : runStatus[entry.status]}
                                </span>
                              </span>
                              <strong>{entry.name}</strong>
                              <small>{resolveScope(entry)}</small>
                            </button>
                            {entry.status === 'scheduled' && matched && onRunNow && !matched.activeRunId && (
                              <button
                                type="button"
                                className="pcal-day-event-run"
                                title={`立即运行 ${matched.name}`}
                                aria-label={`立即运行 ${matched.name}`}
                                onClick={() => onRunNow(matched)}
                              >
                                <Play size={11} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                      {slotItems.length === 0 && onCreateForDay && selected >= today && (
                        <button
                          type="button"
                          className="pcal-day-lane-add"
                          onClick={() => onCreateForDay(selected, hour)}
                        >
                          <CalendarPlus size={12} aria-hidden="true" />
                          <span>添加 {formatHourLabel(hour)} 计划</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {selected === today && (
                <div
                  className="pcal-now-line"
                  style={{ top: `${nowTopPx}px` }}
                  aria-hidden="true"
                >
                  <span className="pcal-now-dot" />
                </div>
              )}
            </div>
          )}

          {/* Floating Cluster Popover when clicking "+N 项同点任务" */}
          {clusterModal && (
            <div className="pcal-cluster-overlay" role="dialog" aria-label="同时间点任务列表">
              <div className="pcal-cluster-sheet">
                <div className="pcal-cluster-head">
                  <div>
                    <strong>{clusterModal.day} · {formatHourLabel(clusterModal.hour)}</strong>
                    <span>共 {clusterModal.items.length} 项安排</span>
                  </div>
                  <div className="pcal-cluster-head-actions">
                    <button
                      type="button"
                      className="pcal-cluster-switch"
                      onClick={() => {
                        handleSelectDay(clusterModal.day);
                        setMode('day');
                        setClusterModal(null);
                      }}
                    >
                      切到日视图
                    </button>
                    <button
                      type="button"
                      className="icon-button compact"
                      aria-label="关闭任务列表"
                      onClick={() => setClusterModal(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
                <ul className="pcal-cluster-list">
                  {clusterModal.items.map((entry) => {
                    const matched = plans.find((p) => p.id === entry.planId);
                    return (
                      <li key={`${entry.planId || entry.name}-${entry.at}-${entry.status}`}>
                        <button
                          type="button"
                          className={`pcal-cluster-row is-${entry.status}`}
                          onClick={() => openEntry(entry)}
                        >
                          <time>{timeLabel(entry.at)}</time>
                          <span className="pcal-cluster-copy">
                            <strong>{entry.name}</strong>
                            <small>{resolveScope(entry)}</small>
                          </span>
                          <span className={`plan-state state-${entry.status}`}>
                            {entry.status === 'scheduled' ? '待执行' : runStatus[entry.status]}
                          </span>
                        </button>
                        {entry.status === 'scheduled' && matched && onRunNow && !matched.activeRunId && (
                          <button
                            type="button"
                            className="pcal-day-event-run"
                            title={`立即运行 ${matched.name}`}
                            aria-label={`立即运行 ${matched.name}`}
                            onClick={() => {
                              setClusterModal(null);
                              onRunNow(matched);
                            }}
                          >
                            <Play size={11} aria-hidden="true" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
