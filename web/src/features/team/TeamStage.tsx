import type { ReactNode } from 'react';
import { Box, Sparkles } from 'lucide-react';
import { InfoHint } from '../../shared/ui/InfoHint';
import inboxDarkUrl from './assets/inbox-hero-dark.webp';
import inboxLightUrl from './assets/inbox-hero-light.webp';
import boardDarkUrl from './assets/board-hero-dark.webp';
import boardLightUrl from './assets/board-hero-light.webp';
import membersDarkUrl from './assets/members-hero-dark.webp';
import membersLightUrl from './assets/members-hero-light.webp';
import workspaceDarkUrl from './assets/workspace-hero-dark.webp';
import workspaceLightUrl from './assets/workspace-hero-light.webp';
import animeInboxDarkUrl from './assets/anime-inbox-hero-dark.webp';
import animeInboxLightUrl from './assets/anime-inbox-hero-light.webp';
import animeBoardDarkUrl from './assets/anime-board-hero-dark.webp';
import animeBoardLightUrl from './assets/anime-board-hero-light.webp';
import animeMembersDarkUrl from './assets/anime-members-hero-dark.webp';
import animeMembersLightUrl from './assets/anime-members-hero-light.webp';
import animeWorkspaceDarkUrl from './assets/anime-workspace-hero-dark.webp';
import animeWorkspaceLightUrl from './assets/anime-workspace-hero-light.webp';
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

export const TEAM_ANIME_HERO_ARTS: Record<TeamArtKind, { dark: string; light: string }> = {
  inbox: { dark: animeInboxDarkUrl, light: animeInboxLightUrl },
  board: { dark: animeBoardDarkUrl, light: animeBoardLightUrl },
  members: { dark: animeMembersDarkUrl, light: animeMembersLightUrl },
  templates: { dark: animeWorkspaceDarkUrl, light: animeWorkspaceLightUrl },
  workspace: { dark: animeWorkspaceDarkUrl, light: animeWorkspaceLightUrl },
};

function resolveHeroPair(art: TeamArtKind, visualTheme: TeamVisualTheme) {
  return visualTheme === 'anime' ? TEAM_ANIME_HERO_ARTS[art] : TEAM_HERO_ARTS[art];
}

export const TEAM_SECTION_META: Record<
  TeamArtKind,
  { title: string; description: string; hint?: string; footHint: string }
> = {
  inbox: {
    title: '指挥台',
    description: '汇聚跨项目遇阻求助、DAG 编排计划审批、待验收成果与活跃舰队实时态势',
    hint: '任何隔离 Worktree 内的官方 CLI 成员都可通过本地 Team MCP 桥接向指挥台发起决策求助。',
    footHint: '所有审批动作即时同步至底部状态栏、菜单栏托盘与已配对手机端',
  },
  board: {
    title: '协作看板',
    description: '在隔离 Git Worktree 中并行派发异构官方 CLI 成员，支持看板、DAG 拓扑与 Best-of-N 方案竞速',
    hint: '按 C 键快速建卡；支持行级 Diff 批注回传、自动验证钩子与 Merge / Apply / PR 一键交付。',
    footHint: '每个任务运行于独立命名分支 Worktree，零污染主工作区',
  },
  members: {
    title: 'AI 成员',
    description: '为不同研发岗位绑定官方 Coding Agent CLI、模型、执行主机与按需隔离的 Skill / MCP 能力',
    hint: '同一 CLI 可创建多个不同职责、模型与权限档位的成员；外部 CLI 默认沿用其自身配置。',
    footHint: '支持本机及远程 SSH 主机执行，托管 Skill 与 MCP 仅在任务隔离 Worktree 内生效',
  },
  templates: {
    title: '模板库',
    description: '沉淀可复用的 AI 成员蓝图——新建自定义模板、从现有成员一键提取保存，或基于任意模板快速生成上岗成员',
    hint: '自定义模板持久化保存在本机 Studio 数据库中，不绑定具体项目，可跨所有仓库复用。',
    footHint: '支持为模板预设推荐官方 CLI、模型、权限档位、隔离策略与角色指令',
  },
  workspace: {
    title: '工作区与群聊',
    description: '进入项目群聊可见信箱，使用 @成员、/plan 拆解依赖图或将任意讨论一键转为看板任务',
    footHint: '跨成员协作消息自动折叠投影于频道中，透明可追溯且受防死循环熔断保护',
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
  footerLeft,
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
  const [visualTheme, setVisualTheme] = useTeamVisualTheme();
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
              {meta.hint && <InfoHint label={meta.hint} />}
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

        <footer className="tm-workspace-footer">
          <div className="tm-workspace-footer-left">
            <span>{footerLeft || 'Pi Studio 多智能体协作与研发工作台'}</span>
            <span className="tm-footer-hint-sep" aria-hidden="true">·</span>
            <span>{meta.footHint}</span>
          </div>
          <div className="tm-segmented tm-theme-switch" role="group" aria-label="切换团队视觉主题">
            <button
              type="button"
              className={visualTheme === 'anime' ? 'is-active' : ''}
              aria-pressed={visualTheme === 'anime'}
              title="切换为日系 3D 动漫风主题"
              onClick={() => setVisualTheme('anime')}
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>3D 动漫风</span>
            </button>
            <button
              type="button"
              className={visualTheme === 'sculpture' ? 'is-active' : ''}
              aria-pressed={visualTheme === 'sculpture'}
              title="切换为 3D 科技雕塑主题"
              onClick={() => setVisualTheme('sculpture')}
            >
              <Box size={12} aria-hidden="true" />
              <span>3D 科技雕塑</span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
