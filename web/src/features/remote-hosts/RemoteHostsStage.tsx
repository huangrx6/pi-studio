import type { ReactNode } from 'react';
import { FeatureEmptyState } from '../../shared/ui/StudioArtwork';
import { StageHeader, StageFooter } from '../../shared/ui/StageMeta';
import { FileDown, Plus } from 'lucide-react';

export function RemoteStageFrame({
  sectionLabel,
  securityBadge = 'SSH 加密直连 · 凭据本机隔离',
  footLeft,
  footRight,
  scene,
  title,
  create,
  onAddHost,
  onImportSsh,
}: {
  sectionLabel: string;
  securityBadge?: string;
  footLeft: ReactNode;
  footRight?: ReactNode;
  scene: 'hosts' | 'files' | 'ports' | 'jobs';
  title: string;
  create?: { label: string; run: () => void };
  onAddHost?: () => void;
  onImportSsh?: () => void;
}) {
  return (
    <div className="rh-stage">
      <div className="stage-content">
        <StageHeader security={securityBadge}>{sectionLabel}</StageHeader>

        <div className="rh-stage-body">
          <FeatureEmptyState scene={scene} title={title}>
            {(create || onAddHost) && <button type="button" className="rh-cta-primary" onClick={create?.run ?? onAddHost}>
              <Plus aria-hidden="true" />{create?.label ?? '添加主机'}
            </button>}
            {!create && onImportSsh && <button type="button" className="rh-cta-glass" data-secondary onClick={onImportSsh}>
              <FileDown aria-hidden="true" />导入 SSH 配置
            </button>}
          </FeatureEmptyState>
        </div>

        <StageFooter>{footLeft}{footRight}</StageFooter>
      </div>
    </div>
  );
}

export function RemoteWorkspaceShell({
  title,
  count,
  subtitle,
  actions,
  children,
  footer,
}: {
  title: string;
  count?: number;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="rh-workspace">
      <div className="rh-workspace-shell">
        <header className="rh-workspace-hero">
          <div className="rh-workspace-hero-left">
            <div className="rh-workspace-title-row">
              <h1>{title}</h1>
              {typeof count === 'number' && <span className="rh-count-pill">{count}</span>}
            </div>
            {subtitle && <div className="rh-workspace-sub">{subtitle}</div>}
          </div>
          {actions && <div className="rh-workspace-actions">{actions}</div>}
        </header>

        <div className="rh-workspace-body">{children}</div>

        {footer && <footer className="rh-workspace-foot">{footer}</footer>}
      </div>
    </div>
  );
}
