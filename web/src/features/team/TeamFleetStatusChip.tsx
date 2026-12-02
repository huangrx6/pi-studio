import { useCallback, useEffect, useState } from 'react';
import { UsersRound } from 'lucide-react';
import type { TeamAttentionCounts } from '../../types/team';

interface TeamFleetStatusChipProps {
  onOpen?: () => void;
}

/**
 * Compact status bar capsule shown whenever the multi-agent team has active runs
 * or pending human attention items (escalations, DAG approvals, reviews).
 */
export function TeamFleetStatusChip({ onOpen }: TeamFleetStatusChipProps) {
  const [counts, setCounts] = useState<TeamAttentionCounts | null>(null);

  const refresh = useCallback(async () => {
    if (!window.piApi?.teamAttention) return;
    try {
      const snapshot = await window.piApi.teamAttention();
      setCounts(snapshot.counts);
    } catch {
      // Ignore startup read failure before DB initializes.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubBadge = window.piApi?.onAttentionBadgeChanged?.((next) => {
      setCounts(next);
    });
    const unsubTeam = window.piApi?.onTeamStateChanged?.(() => {
      void refresh();
    });
    return () => {
      unsubBadge?.();
      unsubTeam?.();
    };
  }, [refresh]);

  if (!counts || (counts.active === 0 && counts.queued === 0 && counts.totalBadge === 0)) {
    return null;
  }

  const parts: string[] = [];
  if (counts.active > 0) parts.push(`${counts.active} 运行`);
  else if (counts.queued > 0) parts.push(`${counts.queued} 排队`);
  if (counts.needsDecision > 0) parts.push(`${counts.needsDecision} 待拍板`);
  if (counts.inReview > 0) parts.push(`${counts.inReview} 待验收`);
  const label = `舰队 ${parts.join(' · ')}`;

  return (
    <button
      type="button"
      className={'extension-status-chip' + (counts.needsDecision > 0 ? ' is-attention' : '')}
      aria-label={`多智能体舰队状态：${label}`}
      title={`${label}（点击进入指挥台收件箱）`}
      onClick={onOpen}
    >
      <UsersRound aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
