import type { TeamBotRoleKind } from '../../types/team';

export type TeamCardTone = 'ocean' | 'teal' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';

const AVATAR_TONE_MAP: Record<string, TeamCardTone> = {
  'bot-cobalt-visor': 'ocean',
  'bot-whale-architect': 'ocean',
  'bot-astro-helm': 'ocean',
  'bot-mint-cube': 'teal',
  'bot-octo-coder': 'teal',
  'bot-jade-cat': 'emerald',
  'bot-panda-core': 'emerald',
  'bot-amber-lens': 'amber',
  'bot-shiba-scout': 'amber',
  'bot-duck-debug': 'amber',
  'bot-copper-retro': 'amber',
  'bot-bear-ops': 'amber',
  'bot-coral-ears': 'rose',
  'bot-fox-mech': 'rose',
  'bot-bunny-fast': 'rose',
  'bot-violet-orb': 'violet',
  'bot-obsidian-owl': 'violet',
  'bot-slate-knight': 'slate',
};

const ROLE_FALLBACK_TONE: Record<TeamBotRoleKind, TeamCardTone> = {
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

export function resolveBotCardTone(avatarId?: string, roleKind?: TeamBotRoleKind): TeamCardTone {
  if (avatarId && AVATAR_TONE_MAP[avatarId]) {
    return AVATAR_TONE_MAP[avatarId];
  }
  return ROLE_FALLBACK_TONE[roleKind || 'worker'] || 'ocean';
}
