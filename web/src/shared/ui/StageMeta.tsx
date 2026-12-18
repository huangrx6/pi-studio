import type { ReactNode } from 'react';
import { CapabilityHeader } from './CapabilityHeader';
import { Lock } from 'lucide-react';
import '../styles/stage-meta.css';

export function StageHeader({ heading, children, security, online, onOpen, title }: {
  heading: string;
  children?: ReactNode;
  security: string;
  online?: boolean;
  onOpen?: () => void;
  title?: string;
}) {
  const status = <><i className="stage-status-dot" data-online={online} aria-hidden="true" />{children}</>;
  return <CapabilityHeader
    title={heading}
    status={children && <div className="stage-meta">
      {onOpen ? <button type="button" onClick={onOpen} title={title}>{status}</button> : <span>{status}</span>}
    </div>}
    actions={<div className="stage-meta"><span><Lock aria-hidden="true" />{security}</span></div>}
  />;
}

export function StageFooter({ children }: { children: ReactNode }) {
  return <footer className="stage-meta">{children}</footer>;
}
