import { ChevronDown, ChevronRight, ChevronUp, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { parseIsoDay } from '../../shared/ui/date-picker';
import { LoadingState } from '../../shared/ui/LoadingState';
import type { PlanDayEntry, StudioPlan } from '../../types/plans';
import { runStatus, scheduleLabel, timeLabel, weekdayNames } from './plan-display';
import { permissionModeLabel } from './plans-list-model';

const INITIAL_DAY_ENTRIES_LIMIT = 8;

export function PlanDayAgenda({
  day,
  today,
  entries,
  plans,
  workspaceName,
  onInspect,
  onEdit,
  onHistory,
  onRunNow,
  onOpenAllPlans,
}: {
  day: string;
  today: string;
  entries?: PlanDayEntry[];
  plans: StudioPlan[];
  workspaceName: (cwd: string) => string;
  onInspect?: (plan: StudioPlan) => void;
  onEdit: (draft: Partial<StudioPlan>) => void;
  onHistory: (id: string | null) => void;
  onRunNow?: (plan: StudioPlan) => void;
  onOpenAllPlans?: () => void;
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
          <div className="plan-day-heading-actions">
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
            {onOpenAllPlans && plans.length > 0 && (
              <button type="button" className="plan-browse" onClick={onOpenAllPlans}>
                管理全部计划 ({plans.length})<ChevronRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </header>
        {!entries ? (
          <LoadingState variant="section">正在读取当日日程…</LoadingState>
        ) : visibleEntries.length ? (
          <ol className="plan-day-timeline">
            {visibleEntries.map((entry) => {
              const plan = plans.find((item) => item.id === entry.planId);
              const scheduled = entry.status === 'scheduled';
              const detail = scheduled && plan?.schedule.kind === 'interval'
                ? scheduleLabel(plan.schedule)
                : entry.runs > 1 ? `当天 ${entry.runs} 次，显示最近一次` : '';
              const scopeText = entry.projectCwd === null
                ? '独立计划'
                : (entry.projectCwd
                  ? workspaceName(entry.projectCwd)
                  : (plan
                    ? (plan.projectCwd ? workspaceName(plan.projectCwd) : '独立计划')
                    : workspaceName(entry.workspace)));
              const handleOpen = () => {
                if (scheduled && plan) {
                  if (onInspect) onInspect(plan);
                  else onEdit(plan);
                } else {
                  onHistory(entry.planId);
                }
              };
              return (
                <li
                  key={JSON.stringify([entry.planId, entry.workspace, entry.name, scheduled, entry.at])}
                  className={`plan-timeline-row is-${entry.status}`}
                >
                  <div className="plan-timeline-axis" aria-hidden="true">
                    <time dateTime={new Date(entry.at).toISOString()}>{timeLabel(entry.at)}</time>
                    <span className={`plan-timeline-dot is-${entry.status}`} />
                  </div>
                  <div className={`plan-timeline-card is-${entry.status}`}>
                    <button
                      type="button"
                      className="plan-timeline-hit"
                      title={scheduled ? '查看计划详情' : '查看运行记录'}
                      onClick={handleOpen}
                    >
                      <span className="plan-day-item-copy">
                        <span className="plan-timeline-title-line">
                          <strong>{entry.name}</strong>
                          <span className={`plan-state state-${entry.status}`}>
                            {entry.status === 'scheduled' ? '待执行' : runStatus[entry.status]}
                          </span>
                        </span>
                        <small>
                          {scopeText}
                          {detail && ` · ${detail}`}
                          {plan?.permissionPolicy?.mode ? ` · ${permissionModeLabel(plan.permissionPolicy.mode)}` : ''}
                          {plan?.modelRef ? ` · ${plan.modelRef}` : ''}
                        </small>
                      </span>
                      <ChevronRight className="plan-day-item-chevron" aria-hidden="true" />
                    </button>
                    {scheduled && plan && onRunNow && !plan.activeRunId && (
                      <button
                        type="button"
                        className="plan-timeline-run-btn"
                        title={`立即运行 ${plan.name}`}
                        aria-label={`立即运行 ${plan.name}`}
                        onClick={() => onRunNow(plan)}
                      >
                        <Play size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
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
