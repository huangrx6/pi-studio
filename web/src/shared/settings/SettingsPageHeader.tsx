import type { ReactNode } from 'react';
import { StudioArtwork, type ArtworkSubject } from '../ui/StudioArtwork';
import '../styles/settings-page-header.css';

/** A page title on the settings surface, separate from its editable cards. */
export function SettingsPageHeader({
  icon,
  iconName,
  iconPosition = 'start',
  title,
  meta,
  actions,
  className = '',
}: {
  icon?: ReactNode;
  iconName?: ArtworkSubject;
  iconPosition?: 'start' | 'end';
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const renderedIcon = iconName ? <StudioArtwork scene={iconName} size="glyph" /> : icon;
  return <header className={`settings-page-header${iconPosition === 'end' ? ' has-trailing-icon' : ''} ${className}`.trim()}>
    <div className="settings-page-header-copy">
      {renderedIcon && <span className="settings-page-header-icon" aria-hidden="true">{renderedIcon}</span>}
      <div className="settings-page-header-title">
        <h1>{title}</h1>
        {meta && <div className="settings-page-header-meta">{meta}</div>}
      </div>
    </div>
    {actions && <div className="settings-page-header-actions">{actions}</div>}
  </header>;
}
