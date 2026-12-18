import type { ReactNode } from 'react';
import { StudioArtwork, type ArtworkSubject } from '../ui/StudioArtwork';
import '../styles/settings-empty-state.css';

/** Settings use a standalone prompt or a compact row inside a preference group. */
export function SettingsEmptyState({
  variant = 'stage',
  heading = 'h3',
  titleId,
  title,
  description,
  scene,
  actions,
  bare = false,
  hideIcon = false,
  role,
  className = '',
}: {
  variant?: 'stage' | 'inline' | 'panel';
  heading?: 'h2' | 'h3';
  titleId?: string;
  title: string;
  description?: ReactNode;
  scene: ArtworkSubject;
  actions?: ReactNode;
  /** When variant="inline", sit cleanly beneath a group divider without an inset box. */
  bare?: boolean;
  /** Omit the illustration when the page header already provides the subject icon. */
  hideIcon?: boolean;
  role?: 'status';
  className?: string;
}) {
  const visual = hideIcon ? null : <StudioArtwork scene={scene} size={variant === 'inline' ? 'glyph' : 'small'} />;
  if (variant === 'inline') {
    const singleLine = !description;
    return (
      <div
        className={`empty-state empty-state-inline${bare ? ' is-bare' : ''}${singleLine ? ' is-single-line' : ''} ${className}`.trim()}
        role={role}
      >
        {visual}
        <div className="empty-state-inline-copy">
          <strong id={titleId}>{title}</strong>
          {description && <p>{description}</p>}
        </div>
      </div>
    );
  }

  const Heading = heading;
  if (variant === 'panel') {
    return (
      <div
        className={`empty-state empty-state-panel ${className}`.trim()}
        aria-labelledby={titleId}
        role={role}
      >
        {visual}
        <div className="empty-state-panel-copy">
          <Heading id={titleId}>{title}</Heading>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="empty-state-panel-actions">{actions}</div>}
      </div>
    );
  }

  return (
    <div
      className={`empty-state empty-state-stage ${className}`.trim()}
      aria-labelledby={titleId}
      role={role}
    >
      <div className="empty-state-copy">
        <Heading id={titleId}>{title}</Heading>
        {description && <p>{description}</p>}
        {actions && <div className="empty-state-actions">{actions}</div>}
      </div>
      {visual}
    </div>
  );
}
