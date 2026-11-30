import { ChevronDown, ChevronUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { parseIsoDay } from '../../shared/ui/date-picker';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { PlanDayEntry, StudioPlan } from '../../types/plans';
import { runStatus, scheduleLabel, timeLabel, weekdayNames } from './plan-display';

const INITIAL_DAY_ENTRIES_LIMIT = 6;

export function PlanDayAgenda({ day, today, entries, plans, workspaceName, onEdit, onHistory }: {
  day: string; today: string; entries?: PlanDayEntry[]; plans: StudioPlan[];
  workspaceName: (cwd: string) => string;
  onEdit: (draft: Partial<StudioPlan>) => void; onHistory: (id: string | null) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [day]);
  const date = parseIsoDay(day)!;
  const isPast = day < today;
  const label = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  const list = entries ?? [];
  const hasOverflow = list.length > INITIAL_DAY_ENTRIES_LIMIT;
  const visibleEntries = hasOverflow && !expanded ? list.slice(0, INITIAL_DAY_ENTRIES_LIMIT) : list;

  return (
    <div className="plan-day-layout">
      <section className="plan-day" aria-labelledby="plan-day-heading">
        <header className="plan-list-heading">
          <h2 className="plan-section-label" id="plan-day-heading">
            {day === today ? '今日日程' : '当日日程'}
            <span>{label} · 周{weekdayNames[date.getDay()]}{list.length > 0 ? ` · ${list.length} 项` : ''}</span>
          </h2>
          {hasOverflow && (
            <button
              type="button"
              className="plan-browse"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? <>收起日程<ChevronUp size={14} /></> : <>展开全部 {list.length} 项<ChevronDown size={14} /></>}
            </button>
          )}
        </header>
        {!entries ? (
          <LoadingState>正在读取当日日程…</LoadingState>
        ) : visibleEntries.length ? (
          <ol className="plan-day-list">
            {visibleEntries.map((entry) => {
              const plan = plans.find((item) => item.id === entry.planId);
              const scheduled = entry.status === 'scheduled';
              const detail = scheduled && plan?.schedule.kind === 'interval'
                ? scheduleLabel(plan.schedule)
                : entry.runs > 1 ? `当天 ${entry.runs} 次，显示最近一次` : '';
              const scopeText = entry.projectCwd === null
                ? '独立计划'
                : (entry.projectCwd ? workspaceName(entry.projectCwd) : (plan ? (plan.projectCwd ? workspaceName(plan.projectCwd) : '独立计划') : workspaceName(entry.workspace)));
              return (
                <li key={JSON.stringify([entry.planId, entry.workspace, entry.name, scheduled, entry.at])}>
                  <time dateTime={new Date(entry.at).toISOString()}>{timeLabel(entry.at)}</time>
                  <button
                    type="button"
                    className="plan-day-item"
                    title={scheduled ? '编辑计划' : '查看运行记录'}
                    onClick={() => { if (scheduled && plan) onEdit(plan); else onHistory(entry.planId); }}
                  >
                    <strong>{entry.name}</strong>
                    <small>{scopeText}{detail && ` · ${detail}`}</small>
                    <span className={`plan-state state-${entry.status}`}>
                      {entry.status === 'scheduled' ? '待执行' : runStatus[entry.status]}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="plan-day-empty">
            <div className="plan-hour-ruler" aria-hidden="true">
              {['00:00', '08:00', '16:00', '24:00'].map((hour) => <span key={hour}>{hour}</span>)}
            </div>
            <p className="plan-empty-note">{day === today ? '今天还没有安排' : isPast ? '当天没有执行记录' : '这一天还没有安排'}</p>
          </div>
        )}
      </section>
    </div>
  );
}
