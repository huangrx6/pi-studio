import type { ReactNode } from 'react';
import '../styles/settings-page-header.css';

/** A page title on the settings surface, separate from its editable cards. */
export function SettingsPageHeader({
  hint,
  title,
  meta,
  actions,
  className = '',
}: {
  hint?: string;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return <header className={['settings-page-header', className].filter(Boolean).join(' ')}>
    <div className="settings-page-header-copy">
      <div className="settings-page-header-title">
        <h1 title={hint}>{title}</h1>
        {meta && <div className="settings-page-header-meta">{meta}</div>}
      </div>
    </div>
    {actions && <div className="settings-page-header-actions">{actions}</div>}
  </header>;
}
