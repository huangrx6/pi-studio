import type { TeamBotRoleKind } from '../../types/team';

export type TeamCardTone = 'ocean' | 'teal' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';

const AVATAR_TONE_MAP: Record<string, TeamCardTone> = {
  // Japanese 3D Anime character pack
  'anime-lead-mina': 'ocean',
  'anime-reviewer-sora': 'violet',
  'anime-dev-hana': 'rose',
  'anime-backend-ren': 'emerald',
  'anime-design-momo': 'rose',
  'anime-sec-kai': 'slate',
  'anime-qa-yuzu': 'amber',
  'anime-ai-rei': 'violet',
  'anime-ops-haru': 'ocean',
  'anime-neko-rin': 'teal',
  'anime-fox-leo': 'amber',
  'anime-cyber-nova': 'teal',
  'anime-samurai-jin': 'ocean',
  'anime-writer-saki': 'amber',
  'anime-bunny-mei': 'rose',
  'anime-pet-shiba': 'amber',
  'anime-pet-kuro': 'teal',
  'anime-pet-panda': 'emerald',

  // Classic 3D Mecha & Companions pack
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
