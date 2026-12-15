import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import '../styles/stage-meta.css';

export function StageHeader({ children, security, online, onOpen, title }: {
  children: ReactNode;
  security: string;
  online?: boolean;
  onOpen?: () => void;
  title?: string;
}) {
  const status = <><i className="stage-status-dot" data-online={online} aria-hidden="true" />{children}</>;
  return <header className="stage-meta">
    {onOpen ? <button type="button" onClick={onOpen} title={title}>{status}</button> : <span>{status}</span>}
    <span><Lock aria-hidden="true" />{security}</span>
  </header>;
}

export function StageFooter({ children }: { children: ReactNode }) {
  return <footer className="stage-meta">{children}</footer>;
}
