import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { useVisualStyle } from '../../shared/lib/visual-style';
import scheduleDarkUrl from './assets/schedule-hero-dark.webp';
import scheduleLightUrl from './assets/schedule-hero-light.webp';
import plansDarkUrl from './assets/plans-hero-dark.webp';
import plansLightUrl from './assets/plans-hero-light.webp';
import runsDarkUrl from './assets/runs-hero-dark.webp';
import runsLightUrl from './assets/runs-hero-light.webp';
import popScheduleDarkUrl from './assets/pop-schedule-hero-dark.webp';
import popScheduleLightUrl from './assets/pop-schedule-hero-light.webp';
import popPlansDarkUrl from './assets/pop-plans-hero-dark.webp';
import popPlansLightUrl from './assets/pop-plans-hero-light.webp';
import popRunsDarkUrl from './assets/pop-runs-hero-dark.webp';
import popRunsLightUrl from './assets/pop-runs-hero-light.webp';

export type PlanArtKind = 'schedule' | 'plans' | 'runs';

export const PLAN_HERO_ARTS: Record<PlanArtKind, { dark: string; light: string }> = {
  schedule: { dark: scheduleDarkUrl, light: scheduleLightUrl },
  plans: { dark: plansDarkUrl, light: plansLightUrl },
  runs: { dark: runsDarkUrl, light: runsLightUrl },
};

export const PLAN_POP_HERO_ARTS: Record<PlanArtKind, { dark: string; light: string }> = {
  schedule: { dark: popScheduleDarkUrl, light: popScheduleLightUrl },
  plans: { dark: popPlansDarkUrl, light: popPlansLightUrl },
  runs: { dark: popRunsDarkUrl, light: popRunsLightUrl },
};

export function PlanHeroSculpture({
  art,
  className = '',
}: {
  art: PlanArtKind;
  className?: string;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? PLAN_POP_HERO_ARTS[art] : PLAN_HERO_ARTS[art];
  return (
    <div className={`ps-sculpture-wrap ${className}`.trim()} aria-hidden="true">
      <img src={pair.dark} alt="" className="ps-hero-art is-dark-art" decoding="async" />
      <img src={pair.light} alt="" className="ps-hero-art is-light-art" decoding="async" />
    </div>
  );
}

/**
 * Flagship empty-state stage shell for Plans views (top edge status corners +
 * bottom hairline footbar), allowing each of the 3 views to render its own
 * distinct editorial layout inside `children`.
 */
export function PlanStageFrame({
  sectionLabel,
  ready = true,
  badgeText = '无人值守权限隔离 · 独立报告归档',
  footLeft,
  footRight,
  children,
}: {
  sectionLabel: string;
  ready?: boolean;
  badgeText?: string;
  footLeft: ReactNode;
  footRight?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="ps-stage">
      <div className="ps-stage-content">
        <header className="ps-stage-topmeta">
          <span className="ps-meta-tag">
            <span className={`ps-meta-dot${ready ? ' is-ready' : ''}`} aria-hidden="true" />
            <span>{sectionLabel}</span>
          </span>
          <span className="ps-meta-badge">
            <ShieldCheck aria-hidden="true" />
            <span>{badgeText}</span>
          </span>
        </header>

        <div className="ps-stage-body">{children}</div>

        <footer className="ps-stage-footbar">
          <div className="ps-foot-side">{footLeft}</div>
          {footRight && <div className="ps-foot-side">{footRight}</div>}
        </footer>
      </div>
    </div>
  );
}

/**
 * Flagship populated workspace shell with per-view atmospheric 3D corner sculpture,
 * editorial header, and bottom status hairline.
 */
export function PlanWorkspaceShell({
  art,
  title,
  count,
  statusPill,
  subtitle,
  actions,
  children,
  footer,
}: {
  art: PlanArtKind;
  title: string;
  count?: number;
  statusPill?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const visualStyle = useVisualStyle();
  const pair = visualStyle === 'pop3d' ? PLAN_POP_HERO_ARTS[art] : PLAN_HERO_ARTS[art];
  return (
    <div className="ps-workspace">
      <div className="ps-workspace-ambient" aria-hidden="true">
        <img src={pair.dark} alt="" className="ps-ambient-art is-dark-art" decoding="async" />
        <img src={pair.light} alt="" className="ps-ambient-art is-light-art" decoding="async" />
      </div>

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
