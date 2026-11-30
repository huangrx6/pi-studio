import type { ReactNode } from 'react';
import '../styles/settings-empty-state.css';

/**
 * Shared architectural empty state for Pi Studio settings pages.
 *
 * - `stage`: standalone card with concise left-aligned copy, optional action(s),
 *   and a right-side domain schematic visual.
 * - `inline`: compact empty row nested inside an existing PreferenceGroup or section.
 */
export function SettingsEmptyState({
  variant = 'stage',
  heading = 'h3',
  titleId,
  title,
  description,
  visual,
  actions,
  aside,
  bare = false,
  role,
  className = '',
}: {
  variant?: 'stage' | 'inline';
  heading?: 'h2' | 'h3';
  titleId?: string;
  title: string;
  description?: ReactNode;
  visual?: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  /** When variant="inline", sit cleanly beneath a group divider without an inset box. */
  bare?: boolean;
  role?: 'status';
  className?: string;
}) {
  if (variant === 'inline') {
    const singleLine = !description;
    return (
      <div
        className={`empty-state empty-state-inline${bare ? ' is-bare' : ''}${singleLine ? ' is-single-line' : ''} ${className}`.trim()}
        role={role}
      >
        {visual && <span className="empty-state-inline-glyph" aria-hidden="true">{visual}</span>}
        <div className="empty-state-inline-copy">
          <strong id={titleId}>{title}</strong>
          {description && <p>{description}</p>}
        </div>
        {(aside || actions) && (
          <div className="empty-state-inline-aside">
            {aside}
            {actions}
          </div>
        )}
      </div>
    );
  }

  const Heading = heading;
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
      {visual && <div className="empty-state-visual" aria-hidden="true">{visual}</div>}
    </div>
  );
}
