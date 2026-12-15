import type { TeamBotRoleKind } from '../../types/team';

export type TeamCardTone = 'ocean' | 'teal' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';

const ROLE_TONE: Record<TeamBotRoleKind, TeamCardTone> = {
  lead: 'ocean',
  worker: 'teal',
  reviewer: 'violet',
  researcher: 'amber',
};

export const ROLE_WATERMARK_TEXT: Record<TeamBotRoleKind, string> = {
  lead: 'LEAD',
  worker: 'BUILD',
  reviewer: 'REVIEW',
  researcher: 'SCOUT',
};

export function resolveBotCardTone(roleKind?: TeamBotRoleKind): TeamCardTone {
  return ROLE_TONE[roleKind || 'worker'] || 'ocean';
}
