import { useCallback, useEffect, useState } from 'react';
import type { TeamBotTemplateRecord, TeamVisualTheme } from '../../types/team';

const STORAGE_KEY = 'pi-studio:team-visual-theme';
const THEME_EVENT = 'pi-studio:team-visual-theme-change';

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

export function normalizeTeamVisualTheme(value: unknown): TeamVisualTheme {
  return value === 'sculpture' ? 'sculpture' : 'anime';
}

export function readStoredTeamVisualTheme(): TeamVisualTheme {
  try {
    const raw = window.localStorage?.getItem(STORAGE_KEY);
    if (raw === 'sculpture' || raw === 'anime') return raw;
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'anime';
}

export function applyTeamVisualThemeLocally(theme: TeamVisualTheme): void {
  const next = normalizeTeamVisualTheme(theme);
  try {
    window.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage write errors.
  }
  window.dispatchEvent(new CustomEvent<TeamVisualTheme>(THEME_EVENT, { detail: next }));
}

export function useTeamVisualTheme(): [TeamVisualTheme, (next: TeamVisualTheme) => void] {
  const [theme, setThemeState] = useState<TeamVisualTheme>(() => readStoredTeamVisualTheme());

  useEffect(() => {
    const onCustom = (event: Event) => {
      const detail = (event as CustomEvent<TeamVisualTheme>).detail;
      setThemeState(normalizeTeamVisualTheme(detail));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setThemeState(normalizeTeamVisualTheme(event.newValue));
      }
    };
    window.addEventListener(THEME_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(THEME_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    let active = true;
    window.piApi?.teamOverview?.()
      .then((overview) => {
        if (!active) return;
        const persisted = overview?.settings?.visualTheme;
        if (persisted === 'anime' || persisted === 'sculpture') {
          setThemeState(persisted);
          try {
            window.localStorage?.setItem(STORAGE_KEY, persisted);
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {});
    const unsub = window.piApi?.onTeamStateChanged?.((event) => {
      if (event?.kind !== 'settings') return;
      window.piApi?.teamOverview?.()
        .then((overview) => {
          if (!active) return;
          const persisted = overview?.settings?.visualTheme;
          if (persisted === 'anime' || persisted === 'sculpture') {
            applyTeamVisualThemeLocally(persisted);
          }
        })
        .catch(() => {});
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  const setVisualTheme = useCallback((next: TeamVisualTheme) => {
    const normalized = normalizeTeamVisualTheme(next);
    applyTeamVisualThemeLocally(normalized);
    window.piApi?.teamSaveSettings?.({ visualTheme: normalized }).catch(() => {});
  }, []);

  return [theme, setVisualTheme];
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
