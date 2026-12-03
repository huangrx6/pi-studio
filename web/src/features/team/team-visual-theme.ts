import { useVisualStyle } from '../../shared/lib/visual-style';
import type { TeamBotTemplateRecord, TeamVisualTheme } from '../../types/team';
import type { VisualStyle } from '../../shared/lib/preferences';

const BUILTIN_TEMPLATE_ANIME_AVATAR: Record<string, string> = {
  'tpl-architect-lead': 'anime-lead-mina',
  'tpl-fullstack-dev': 'anime-dev-hana',
  'tpl-frontend-craft': 'anime-design-momo',
  'tpl-backend-core': 'anime-backend-ren',
  'tpl-code-reviewer': 'anime-reviewer-sora',
  'tpl-bug-debugger': 'anime-pet-shiba',
  'tpl-qa-automation': 'anime-qa-yuzu',
  'tpl-tech-researcher': 'anime-ai-rei',
};

export function visualStyleToTeamTheme(style: VisualStyle): TeamVisualTheme {
  return style === 'pop3d' ? 'anime' : 'sculpture';
}

export function useTeamVisualTheme(): [TeamVisualTheme, (next: TeamVisualTheme) => void] {
  const globalStyle = useVisualStyle();
  return [visualStyleToTeamTheme(globalStyle), () => {}];
}

export function resolveTemplateDisplayAvatar(
  template: Pick<TeamBotTemplateRecord, 'id' | 'avatarId' | 'builtin'>,
  visualTheme: TeamVisualTheme,
): string {
  if (template.builtin && visualTheme === 'anime' && BUILTIN_TEMPLATE_ANIME_AVATAR[template.id]) {
    return BUILTIN_TEMPLATE_ANIME_AVATAR[template.id];
  }
  return template.avatarId;
}
