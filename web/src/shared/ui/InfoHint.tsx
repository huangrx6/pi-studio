import { HintButton } from './HintButton';
import { Info } from 'lucide-react';
import '../styles/info-hint.css';

export function InfoHint({
  label,
  align = 'start',
  placement = 'bottom',
  className = '',
}: {
  label: string;
  align?: 'start' | 'end';
  placement?: 'top' | 'bottom';
  className?: string;
}) {
  return <HintButton
    className={`info-hint is-${align} is-${placement}${className ? ` ${className}` : ''}`}
    aria-label={label}
    hint={label}
    placement={placement === 'top' ? 'above' : 'below'}
    onClick={(event) => event.stopPropagation()}
  >
    <Info aria-hidden="true" />
  </HintButton>;
}
