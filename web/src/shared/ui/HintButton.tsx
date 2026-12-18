import { forwardRef, useId, type ButtonHTMLAttributes } from 'react';
import { HintText } from './HintText';

type HintButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  hint?: string;
  placement?: 'left' | 'right' | 'below' | 'above' | 'above-end';
};

/** Chromium's interest invoker handles hover, keyboard focus, Escape and top-layer positioning. */
export const HintButton = forwardRef<HTMLButtonElement, HintButtonProps>(
  function HintButton({ hint, placement = 'below', children, className = '', onClick, onPointerDown, onPointerEnter, onPointerLeave, onBlur, ...props }, ref) {
    const hintId = useId();
    const expanded = Boolean(props['aria-haspopup']) && (props['aria-expanded'] === true || props['aria-expanded'] === 'true');
    const hideHint = (target: HTMLButtonElement) => {
      target.setAttribute('data-suppress-hint', '');
      try { document.getElementById(hintId)?.hidePopover(); } catch { /* ignore */ }
    };
    return <>
      <button {...props} {...(!expanded ? { interestfor: hintId } : {})} ref={ref} type="button"
        aria-describedby={hint && !expanded ? hintId : undefined} className={`hint-trigger ${className}`}
        onPointerEnter={event => {
          if (!expanded) event.currentTarget.removeAttribute('data-suppress-hint');
          onPointerEnter?.(event);
        }}
        onPointerLeave={event => {
          event.currentTarget.removeAttribute('data-suppress-hint');
          onPointerLeave?.(event);
        }}
        onPointerDown={event => {
          hideHint(event.currentTarget);
          onPointerDown?.(event);
        }}
        onBlur={event => {
          event.currentTarget.removeAttribute('data-suppress-hint');
          onBlur?.(event);
        }}
        onClick={event => {
          hideHint(event.currentTarget);
          onClick?.(event);
        }}>
        {children}
      </button>
      <span id={hintId} {...{ popover: 'hint' }} role="tooltip" data-placement={placement}
        className="button-hint hint-surface"><HintText text={hint || props['aria-label']} /></span>
    </>;
  },
);
