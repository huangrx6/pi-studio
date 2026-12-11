import type { ReactNode } from 'react';
import inboxDarkUrl from './assets/inbox-hero-dark.webp';
import inboxLightUrl from './assets/inbox-hero-light.webp';
import boardDarkUrl from './assets/board-hero-dark.webp';
import boardLightUrl from './assets/board-hero-light.webp';
import membersDarkUrl from './assets/members-hero-dark.webp';
import membersLightUrl from './assets/members-hero-light.webp';
import workspaceDarkUrl from './assets/workspace-hero-dark.webp';
import workspaceLightUrl from './assets/workspace-hero-light.webp';
import popInboxDarkUrl from './assets/pop-inbox-hero-dark.webp';
import popInboxLightUrl from './assets/pop-inbox-hero-light.webp';
import popBoardDarkUrl from './assets/pop-board-hero-dark.webp';
import popBoardLightUrl from './assets/pop-board-hero-light.webp';
import popMembersDarkUrl from './assets/pop-members-hero-dark.webp';
import popMembersLightUrl from './assets/pop-members-hero-light.webp';
import popWorkspaceDarkUrl from './assets/pop-workspace-hero-dark.webp';
import popWorkspaceLightUrl from './assets/pop-workspace-hero-light.webp';
import type { TeamVisualTheme } from '../../types/team';
import { useTeamVisualTheme } from './team-visual-theme';
import './styles/team-stage.css';

export type TeamArtKind = 'inbox' | 'board' | 'members' | 'templates' | 'workspace';

export const TEAM_HERO_ARTS: Record<TeamArtKind, { dark: string; light: string }> = {
  inbox: { dark: inboxDarkUrl, light: inboxLightUrl },
  board: { dark: boardDarkUrl, light: boardLightUrl },
  members: { dark: membersDarkUrl, light: membersLightUrl },
  templates: { dark: workspaceDarkUrl, light: workspaceLightUrl },
  workspace: { dark: workspaceDarkUrl, light: workspaceLightUrl },
};

export const TEAM_POP_HERO_ARTS: Record<TeamArtKind, { dark: string; light: string }> = {
  inbox: { dark: popInboxDarkUrl, light: popInboxLightUrl },
  board: { dark: popBoardDarkUrl, light: popBoardLightUrl },
  members: { dark: popMembersDarkUrl, light: popMembersLightUrl },
  templates: { dark: popWorkspaceDarkUrl, light: popWorkspaceLightUrl },
  workspace: { dark: popWorkspaceDarkUrl, light: popWorkspaceLightUrl },
};

function resolveHeroPair(art: TeamArtKind, visualTheme: TeamVisualTheme) {
  return visualTheme === 'anime' ? TEAM_POP_HERO_ARTS[art] : TEAM_HERO_ARTS[art];
}

export const TEAM_SECTION_META: Record<
  TeamArtKind,
  { title: string; description: string }
> = {
  inbox: {
    title: '待处理',
    description: '需要你审批的拆解计划、权限确认、提问与待验收改动',
  },
  board: {
    title: '协作看板',
    description: '多成员并行任务看板与交付验收',
  },
  members: {
    title: 'Team Bots',
    description: '管理协作 Bot，配置角色指令、引擎与权限策略',
  },
  templates: {
    title: '模板库',
    description: '管理和复用 Bot 角色模板',
  },
  workspace: {
    title: '工作区与群聊',
    description: '项目群聊与协同讨论',
  },
};

export function TeamHeroSculpture({
  art,
  className = '',
}: {
  art: TeamArtKind;
  className?: string;
}) {
  const [visualTheme] = useTeamVisualTheme();
  const pair = resolveHeroPair(art, visualTheme);
  return (
    <div className={`tm-sculpture-wrap ${className}`.trim()} aria-hidden="true">
      <img src={pair.dark} alt="" className="tm-hero-art is-dark-art" decoding="async" />
      <img src={pair.light} alt="" className="tm-hero-art is-light-art" decoding="async" />
    </div>
  );
}

export type TeamOpsMetric = {
  key: string;
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  badge?: ReactNode;
  badgeTone?: 'neutral' | 'success' | 'accent' | 'warning';
  progress?: number;
  wash?: 'none' | 'accent' | 'warning';
};

export function TeamOpsStrip({
  metrics,
  ariaLabel,
  columns = 4,
}: {
  metrics: readonly TeamOpsMetric[];
  ariaLabel: string;
  columns?: 3 | 4;
}) {
  if (!metrics.length) return null;
  return (
    <section
      className={'tm-ops-strip' + (columns === 3 ? ' is-cols-3' : '')}
      aria-label={ariaLabel}
    >
      {metrics.map((metric) => (
        <article
          key={metric.key}
          className="tm-ops-card"
          data-wash={metric.wash && metric.wash !== 'none' ? metric.wash : undefined}
        >
          <div className="tm-ops-top">
            <span className="tm-ops-label">{metric.label}</span>
            {metric.badge && (
              <span className="tm-ops-badge" data-tone={metric.badgeTone ?? 'neutral'}>
                {metric.badge}
              </span>
            )}
          </div>
          <div className="tm-ops-value">{metric.value}</div>
          {typeof metric.progress === 'number' && (
            <div className="tm-ops-meter" aria-hidden="true">
              <div
                className="tm-ops-meter-fill"
                style={{ width: `${Math.max(0, Math.min(100, metric.progress))}%` }}
              />
            </div>
          )}
          {metric.sub && <div className="tm-ops-sub">{metric.sub}</div>}
        </article>
      ))}
    </section>
  );
}

export function TeamWorkspaceShell({
  art,
  title,
  description,
  count,
  statusPill,
  headerExtra,
  actions,
  opsMetrics,
  opsColumns = 4,
  opsAriaLabel,
  wide = false,
  children,
}: {
  art: TeamArtKind;
  title?: string;
  description?: string;
  count?: number;
  statusPill?: ReactNode;
  headerExtra?: ReactNode;
  actions?: ReactNode;
  opsMetrics?: readonly TeamOpsMetric[];
  opsColumns?: 3 | 4;
  opsAriaLabel?: string;
  footerLeft?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const [visualTheme] = useTeamVisualTheme();
  const pair = resolveHeroPair(art, visualTheme);
  const meta = TEAM_SECTION_META[art];
  return (
    <div className="tm-workspace" data-section={art} data-visual-theme={visualTheme}>
      <div className="tm-workspace-ambient" aria-hidden="true">
        <img src={pair.dark} alt="" className="tm-ambient-art is-dark-art" decoding="async" />
        <img src={pair.light} alt="" className="tm-ambient-art is-light-art" decoding="async" />
      </div>

      <div className={'tm-workspace-shell' + (wide ? ' is-wide' : '')}>
        <header className="tm-workspace-hero">
          <div className="tm-workspace-hero-left">
            <div className="tm-workspace-title-row">
              <h1>{title || meta.title}</h1>
              {typeof count === 'number' && <span className="tm-count-pill">{count}</span>}
              {statusPill}
            </div>
            <div className="tm-workspace-sub">
              <span>{description || meta.description}</span>
            </div>
          </div>
          {(headerExtra || actions) && (
            <div className="tm-workspace-actions">
              {headerExtra}
              {actions}
            </div>
          )}
        </header>

        {opsMetrics && opsMetrics.length > 0 && (
          <TeamOpsStrip
            metrics={opsMetrics}
            columns={opsColumns}
            ariaLabel={opsAriaLabel ?? `${title || meta.title}概览`}
          />
        )}

        <div className="tm-workspace-body">{children}</div>
      </div>
    </div>
  );
}
