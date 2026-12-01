import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { restoreDismissedFocus } from '../lib/keyboard-navigation';
import '../styles/side-drawer.css';

export type SideDrawerClose = (afterClose?: () => void) => void;

export type SideDrawerProps = {
  /** Accessible label for the dialog container. */
  label: string;
  /** Panel width preset: `md` (600px, default), `lg` (680px), or `xl` (1040px IDE split view). */
  size?: 'md' | 'lg' | 'xl';
  className?: string;
  backdropClassName?: string;
  /** Invoked after the exit animation settles (or immediately under reduced motion). */
  onClose: () => void;
  /** Optional guard invoked before closing; return false to keep the drawer open (e.g. unsaved edits). */
  beforeClose?: () => boolean | Promise<boolean>;
  /** Content or render function receiving the animated `requestClose` callback. */
  children: ReactNode | ((controls: { requestClose: SideDrawerClose }) => ReactNode);
};

const SideDrawerCloseContext = createContext<SideDrawerClose | null>(null);

export function useSideDrawerClose(): SideDrawerClose | null {
  return useContext(SideDrawerCloseContext);
}

/** Shared floating slide-over drawer with unified inset framing, scrim blur, and enter/exit motion. */
export function SideDrawer({
  label,
  size = 'md',
  className = '',
  backdropClassName = '',
  onClose,
  beforeClose,
  children,
}: SideDrawerProps) {
  const [phase, setPhase] = useState<'entering' | 'open' | 'closing'>('entering');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const closingRef = useRef(false);
  const checkingCloseRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const requestClose = useCallback<SideDrawerClose>((afterClose) => {
    if (closingRef.current || checkingCloseRef.current) return;
    const performClose = () => {
      if (closingRef.current) return;
      closingRef.current = true;
      const reduced = typeof window !== 'undefined'
        && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        onCloseRef.current();
        afterClose?.();
        return;
      }
      setPhase('closing');
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        onCloseRef.current();
        afterClose?.();
      }, 185);
    };

    const guard = beforeCloseRef.current;
    if (!guard) {
      performClose();
      return;
    }
    checkingCloseRef.current = true;
    void Promise.resolve(guard())
      .then((allowed) => {
        checkingCloseRef.current = false;
        if (allowed) performClose();
      })
      .catch(() => {
        checkingCloseRef.current = false;
      });
  }, []);

  useEffect(() => {
    closingRef.current = false;
    setPhase('entering');
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setPhase('open');
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, []);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (previous?.isConnected && (document.activeElement === document.body || !document.activeElement)) {
        restoreDismissedFocus(previous);
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('dialog.confirm-native-dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [requestClose]);

  const panelClass = `pi-side-drawer${size === 'xl' ? ' is-xl' : size === 'lg' ? ' is-lg' : ''}${className ? ` ${className}` : ''}`;
  const backdropClass = `pi-side-drawer-backdrop${backdropClassName ? ` ${backdropClassName}` : ''}`;

  const content = (
    <SideDrawerCloseContext.Provider value={requestClose}>
      <div
        className={backdropClass}
        data-drawer-phase={phase}
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) requestClose();
        }}
      >
        <aside
          className={panelClass}
          role="dialog"
          aria-modal="true"
          aria-label={label}
        >
          {typeof children === 'function' ? children({ requestClose }) : children}
        </aside>
      </div>
    </SideDrawerCloseContext.Provider>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
