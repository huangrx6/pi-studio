/** The launch screen renders the same mark before React mounts. */
export function LoadingMark() {
  return <span className="loading-weave" aria-hidden="true">
    <span className="pi-mark" /><span className="pi-mark" /><span className="pi-mark" />
  </span>;
}

/** At control sizes use three short threads, keeping the label and hit area still. */
export function LoadingIndicator({ className = '', size }: { className?: string; size?: number }) {
  return <svg className={`loading-indicator ${className}`.trim()} width={size ?? '1em'} height={size ?? '1em'}
    viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
    <path d="M3 13l2-6" /><path d="M8.5 15l3-10" /><path d="M15 13l2-6" />
  </svg>;
}

type LoadingStateProps = {
  children: string;
  /** Inline in a row, section inside existing content, panel in an empty pane. */
  variant?: 'inline' | 'section' | 'panel';
  className?: string;
};

export function LoadingState({ children, variant = 'inline', className = '' }: LoadingStateProps) {
  return <span className={`loading-state loading-state--${variant} ${className}`.trim()} role="status">
    {variant === 'inline' ? <LoadingIndicator /> : <LoadingMark />}
    <span className="loading-state-label">{children}</span>
  </span>;
}
