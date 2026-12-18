import type { ReactNode } from 'react';
import './styles/team-stage.css';

export type TeamArtKind = 'inbox' | 'board' | 'members' | 'templates' | 'workspace';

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
    title: '角色预设',
    description: '配置智能体的角色、执行引擎和权限。',
  },
  templates: {
    title: '角色模板',
    description: '管理可复用的智能体角色与配置。',
  },
  workspace: {
    title: '工作区与线程',
    description: '项目线程与协同讨论',
  },
};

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
                style={{ transform: `scaleX(${Math.max(0, Math.min(100, metric.progress)) / 100})` }}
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
  const meta = TEAM_SECTION_META[art];
  return (
    <div className="tm-workspace" data-section={art}>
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
