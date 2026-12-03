import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { useVisualStyle } from '../../shared/lib/visual-style';
import hostsHeroDarkUrl from './assets/hosts-hero-dark.webp';
import hostsHeroLightUrl from './assets/hosts-hero-light.webp';
import workspacesHeroDarkUrl from './assets/workspaces-hero-dark.webp';
import workspacesHeroLightUrl from './assets/workspaces-hero-light.webp';
import tunnelsHeroDarkUrl from './assets/tunnels-hero-dark.webp';
import tunnelsHeroLightUrl from './assets/tunnels-hero-light.webp';
import placementsHeroDarkUrl from './assets/placements-hero-dark.webp';
import placementsHeroLightUrl from './assets/placements-hero-light.webp';
import popHostsHeroDarkUrl from './assets/pop-hosts-hero-dark.webp';
import popHostsHeroLightUrl from './assets/pop-hosts-hero-light.webp';
import popWorkspacesHeroDarkUrl from './assets/pop-workspaces-hero-dark.webp';
import popWorkspacesHeroLightUrl from './assets/pop-workspaces-hero-light.webp';
import popTunnelsHeroDarkUrl from './assets/pop-tunnels-hero-dark.webp';
import popTunnelsHeroLightUrl from './assets/pop-tunnels-hero-light.webp';
import popPlacementsHeroDarkUrl from './assets/pop-placements-hero-dark.webp';
import popPlacementsHeroLightUrl from './assets/pop-placements-hero-light.webp';

export type RemoteArtKind = 'hosts' | 'workspaces' | 'tunnels' | 'placements';

export const REMOTE_HERO_ARTS: Record<RemoteArtKind, { dark: string; light: string }> = {
  hosts: { dark: hostsHeroDarkUrl, light: hostsHeroLightUrl },
  workspaces: { dark: workspacesHeroDarkUrl, light: workspacesHeroLightUrl },
  tunnels: { dark: tunnelsHeroDarkUrl, light: tunnelsHeroLightUrl },
  placements: { dark: placementsHeroDarkUrl, light: placementsHeroLightUrl },
};

export const REMOTE_POP_HERO_ARTS: Record<RemoteArtKind, { dark: string; light: string }> = {
  hosts: { dark: popHostsHeroDarkUrl, light: popHostsHeroLightUrl },
  workspaces: { dark: popWorkspacesHeroDarkUrl, light: popWorkspacesHeroLightUrl },
  tunnels: { dark: popTunnelsHeroDarkUrl, light: popTunnelsHeroLightUrl },
  placements: { dark: popPlacementsHeroDarkUrl, light: popPlacementsHeroLightUrl },
};

export function RemoteHeroSculpture({
  art,
  className = '',
}: {
  art: RemoteArtKind;
  className?: string;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? REMOTE_POP_HERO_ARTS[art] : REMOTE_HERO_ARTS[art];
  return (
    <div className={`rh-sculpture-wrap ${className}`.trim()} aria-hidden="true">
      <img src={pair.dark} alt="" className="rh-hero-art is-dark-art" decoding="async" />
      <img src={pair.light} alt="" className="rh-hero-art is-light-art" decoding="async" />
    </div>
  );
}

/**
 * Shared frame shell for empty showcases (top edge corners + bottom hairline footbar),
 * while each of the 4 pages renders its OWN distinct centerpiece layout inside `children`.
 */
export function RemoteStageFrame({
  sectionLabel,
  securityBadge = 'SSH 加密直连 · 凭据本机隔离',
  footLeft,
  footRight,
  children,
}: {
  sectionLabel: string;
  securityBadge?: string;
  footLeft: ReactNode;
  footRight?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="rh-stage">
      <div className="rh-stage-content">
        <header className="rh-stage-topmeta">
          <span className="rh-meta-tag">
            <span className="rh-meta-dot" aria-hidden="true" />
            <span>{sectionLabel}</span>
          </span>
          <span className="rh-meta-badge">
            <Lock aria-hidden="true" />
            <span>{securityBadge}</span>
          </span>
        </header>

        <div className="rh-stage-body">{children}</div>

        <footer className="rh-stage-footbar">
          <div className="rh-foot-side">{footLeft}</div>
          {footRight && <div className="rh-foot-side">{footRight}</div>}
        </footer>
      </div>
    </div>
  );
}

/**
 * Populated workspace shell with per-page dedicated 3D ambient lighting + crisp editorial header.
 */
export function RemoteWorkspaceShell({
  art = 'hosts',
  showAmbient = true,
  title,
  count,
  subtitle,
  actions,
  children,
  footer,
}: {
  art?: RemoteArtKind;
  showAmbient?: boolean;
  title: string;
  count?: number;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? REMOTE_POP_HERO_ARTS[art] : REMOTE_HERO_ARTS[art];
  return (
    <div className="rh-workspace">
      {showAmbient && (
        <div className="rh-workspace-ambient" aria-hidden="true">
          <img src={pair.dark} alt="" className="rh-ambient-art is-dark-art" decoding="async" />
          <img src={pair.light} alt="" className="rh-ambient-art is-light-art" decoding="async" />
        </div>
      )}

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
