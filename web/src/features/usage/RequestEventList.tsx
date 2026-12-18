import { ChevronRight } from 'lucide-react';
import type { RequestEventItem } from '../../types/usage-types';
import { formatEventTime, formatLatency, formatModelHeading, formatModelSubline, formatOutcome } from './request-events-presentation';

type Props = {
  items: RequestEventItem[];
  lockedConversation: boolean;
  selected?: string | null;
  onSelect: (id: string) => void;
};

export function RequestEventList({ items, lockedConversation, selected, onSelect }: Props) {
  const rows = items.map(event => ({ event, context: formatModelSubline(event, lockedConversation) }));
  const showContext = rows.some(row => row.context);
  return (
    <div className="request-events-list" data-context={showContext || undefined} role="group" aria-label="调用记录列表">
      <div className="req-event-columns" aria-hidden="true">
        <span>模型</span>
        {showContext && <span className="req-event-source">{lockedConversation ? '来源' : '会话'}</span>}
        <span>调用时间</span>
        <span className="req-event-latency">耗时</span>
      </div>
      {rows.map(({ event, context }) => {
        const outcome = formatOutcome(event.outcome);
        const current = selected === event.requestId;
        const model = formatModelHeading(event);
        const time = formatEventTime(event.startedAt);
        return (
          <button key={event.requestId} type="button" data-panel-row
            className={`req-event-row${current ? ' is-selected' : ''}`}
            aria-current={current || undefined} onClick={() => onSelect(event.requestId)}>
            <span className="req-event-head">
              <i className={`req-status-dot is-${outcome.tone}`} aria-hidden="true" />
              <strong className="req-model-main" title={model}>{model}</strong>
              {event.outcome !== 'done' && <span className={`req-outcome-badge is-${outcome.tone}`}>{outcome.label}</span>}
            </span>
            {showContext && <span className="req-event-source" title={context}>{context || '—'}</span>}
            <span className="req-event-time" title={time}>{time.replace(/^\d{4}[/.-]/, '')}</span>
            <span className="req-event-latency">{formatLatency(event.durationMs)}</span>
            <ChevronRight className="req-row-chevron" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
