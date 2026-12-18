import type { ReactNode, Ref } from 'react';
import '../styles/capability-header.css';

export type CapabilityHeaderProps = {
  title: string;
  /** In split view the window already shows the page name. */
  splitLabel?: string;
  count?: number;
  status?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
};

export function CapabilityHeader({
  title, splitLabel, count, status, description, actions, actionsRef,
}: CapabilityHeaderProps) {
  return (
    <header className="capability-header">
      <div className="capability-header-heading">
        <h1>{title}</h1>
        {splitLabel && <span className="capability-header-label">{splitLabel}</span>}
        {count != null && <span className="capability-header-count">
          <span>共 </span>{count}<span> 项</span>
        </span>}
        {status}
      </div>
      {(actions || actionsRef) && (
        <div className="capability-header-actions" role="group" aria-label={`${title}操作`} ref={actionsRef}>
          {actions}
        </div>
      )}
      {description && <div className="capability-header-description">{description}</div>}
    </header>
  );
}
