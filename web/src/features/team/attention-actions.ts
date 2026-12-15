import type { TeamAttentionNeedsYouItem, TeamPermissionDecision } from '../../types/team';

export type AttentionChoice =
  | { kind: 'permission'; decision: TeamPermissionDecision; label: string }
  | { kind: 'reply'; label: string }
  | { kind: 'retry' | 'relay'; label: string };

export function attentionChoices(item: TeamAttentionNeedsYouItem): AttentionChoice[] {
  switch (item.kind) {
    case 'permission_request':
      if (item.payload?.canAllowOnce === false) return [{ kind: 'permission', decision: 'deny', label: '拒绝' }];
      return [
        { kind: 'permission', decision: 'allow_once', label: '仅本次允许' },
        { kind: 'permission', decision: 'allow_turn', label: '本轮允许' },
        { kind: 'permission', decision: 'allow_always', label: '此画板始终允许' },
        { kind: 'permission', decision: 'deny', label: '拒绝' },
      ];
    case 'plan_proposal':
      // The board owns unsaved annotations and dependencies. Never approve the unedited proposal here.
      return [];
    case 'relay_cap': return [{ kind: 'relay', label: '继续接力' }];
    case 'failed': return [{ kind: 'retry', label: '重新执行' }];
    case 'interrupted': return [{ kind: 'retry', label: '恢复执行' }];
    case 'escalation': {
      const raw = Array.isArray(item.payload?.options) ? item.payload.options : [];
      const labels = raw.filter((value): value is string => typeof value === 'string' && !!value.trim());
      return [...new Set([...labels, '由智能体决定并继续'])].map(label => ({ kind: 'reply', label }));
    }
  }
}

export const attentionLabels: Record<TeamAttentionNeedsYouItem['kind'], string> = {
  permission_request: '权限确认', plan_proposal: '计划待审', escalation: '等待回复',
  relay_cap: '接力暂停', failed: '执行失败', interrupted: '执行中断',
};

export async function submitAttentionChoice(item: TeamAttentionNeedsYouItem, choice: AttentionChoice) {
  const api = window.piApi;
  switch (choice.kind) {
    case 'permission': return api.teamThreadResolvePermission(item.threadId, item.id, choice.decision);
    case 'reply': return api.teamThreadReplyEscalation(item.threadId, item.id, { reply: choice.label, resume: true });
    case 'relay': return api.teamThreadContinueRelay(item.threadId);
    case 'retry': return api.teamThreadDispatch(item.threadId);
  }
}
