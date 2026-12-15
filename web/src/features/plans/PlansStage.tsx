import type { ReactNode } from 'react';

export function PlanStageFrame({ children }: { children: ReactNode }) {
  return <div className="ps-stage">{children}</div>;
}

export function PlanWorkspaceShell({
  title,
  count,
  statusPill,
  subtitle,
  actions,
  children,
  footer,
}: {
  title: string;
  count?: number;
  statusPill?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="ps-workspace">
      <div className="ps-workspace-shell">
        <header className="ps-workspace-hero">
          <div className="ps-workspace-hero-left">
            <div className="ps-workspace-title-row">
              <h1>{title}</h1>
              {typeof count === 'number' && <span className="ps-count-pill">{count}</span>}
              {statusPill}
            </div>
            {subtitle && <div className="ps-workspace-sub">{subtitle}</div>}
          </div>
          {actions && <div className="ps-workspace-actions">{actions}</div>}
        </header>

        <div className="ps-workspace-body">{children}</div>

        {footer && <footer className="ps-workspace-foot">{footer}</footer>}
      </div>
    </div>
  );
}
