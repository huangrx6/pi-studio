import type { TeamRoomMessage } from '../../types/team';

export function describeEscalationDecision(payload: TeamRoomMessage['payload']) {
  if (payload?.resumeState === 'live_resumed') return '已放行，代理原地继续执行';
  if (payload?.resumeState === 'cancelled') return '已取消';
  if (payload?.resumeState === 'waiting') return '当前执行收尾后将继续';
  if (payload?.resumeState === 'failed') return String(payload.resumeError || '任务未能继续');
  if (payload?.resumeState === 'scheduled') return '已安排继续执行';
  return '已记录决定';
}

export function TeamEscalationDecision({
  payload,
  busy,
  onRetry,
}: {
  payload: TeamRoomMessage['payload'];
  busy: boolean;
  onRetry?: () => void;
}) {
  return (
    <div className="team-escalation-decision">
      <p className="team-room-msg-text"><strong>已记录决定</strong> · {String(payload?.reply || '已处理')}</p>
      {(payload?.resumeState === 'live_resumed' || payload?.resumeState === 'waiting' || payload?.resumeState === 'failed' || payload?.resumeState === 'scheduled') && (
        <p className="team-room-msg-text" role={payload.resumeState === 'failed' ? 'alert' : 'status'}>
          {describeEscalationDecision(payload)}
        </p>
      )}
      {onRetry && payload?.resumeState === 'failed' && (
        <button type="button" className="secondary-button" disabled={busy} onClick={onRetry}>重试继续</button>
      )}
    </div>
  );
}
