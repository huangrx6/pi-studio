import { CapabilityHeader } from '../../shared/ui/CapabilityHeader';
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
        <StageHeader heading={sectionLabel} security={securityBadge} />

        <div className="rh-stage-body">
          <FeatureEmptyState heading="h2" scene={scene} title={title}
            description={scene === 'hosts' ? '手动填写连接信息，或从 SSH 配置中导入。'
              : !create ? '先添加一台主机，或导入已有的 SSH 配置。' : undefined}
          >
            {(create || onAddHost) && <button type="button" className="primary-button" onClick={create?.run ?? onAddHost}>
              <Plus aria-hidden="true" />{create?.label ?? '添加主机'}
            </button>}
            {!create && onImportSsh && <button type="button" className="secondary-button" data-secondary onClick={onImportSsh}>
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
        <CapabilityHeader title={title} count={count} description={subtitle} actions={actions} />

        <div className="rh-workspace-body">{children}</div>

        {footer && <footer className="rh-workspace-foot">{footer}</footer>}
      </div>
    </div>
  );
}
