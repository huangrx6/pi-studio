import { forwardRef, useId, type ButtonHTMLAttributes } from 'react';
import '../styles/hint-button.css';

type HintButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  hint?: string;
  placement?: 'left' | 'right' | 'below' | 'above' | 'above-end';
};

/** Chromium's interest invoker handles hover, keyboard focus, Escape and top-layer positioning. */
export const HintButton = forwardRef<HTMLButtonElement, HintButtonProps>(
  function HintButton({ hint, placement = 'below', children, className = '', onClick, onPointerEnter, onBlur, ...props }, ref) {
    const hintId = useId();
    return <>
      <button {...props} {...{ interestfor: hintId }} ref={ref} type="button"
        aria-describedby={hint ? hintId : undefined} className={`hint-trigger ${className}`}
        onPointerEnter={event => {
          event.currentTarget.removeAttribute('data-suppress-hint');
          onPointerEnter?.(event);
        }}
        onBlur={event => {
          event.currentTarget.removeAttribute('data-suppress-hint');
          onBlur?.(event);
        }}
        onClick={event => {
          event.currentTarget.setAttribute('data-suppress-hint', '');
          try { document.getElementById(hintId)?.hidePopover(); } catch { /* ignore */ }
          onClick?.(event);
        }}>
        {children}
      </button>
      <span id={hintId} {...{ popover: 'hint' }} role="tooltip" data-placement={placement}
        className="button-hint">{hint || props['aria-label']}</span>
    </>;
  },
);
