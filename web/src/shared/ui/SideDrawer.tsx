import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Pin, PinOff, X, type LucideIcon } from 'lucide-react';
import { isComposingKey, restoreDismissedFocus } from '../lib/keyboard-navigation';
import { usePanelWidth } from './usePanelWidth';
import { RightPanelGrip } from './RightPanelGrip';
import { useModalKeyboard } from './useModalDialog';
import { usePanelMotion } from './usePanelMotion';
import { usePanelEntry } from './PanelDock';
import '../styles/side-drawer.css';

export type SideDrawerClose = (afterClose?: () => void) => void;
export type SideDrawerProps = {
  label: string;
  icon?: LucideIcon;
  itemKey?: string;
  size?: 'md' | 'lg' | 'xl';
  expandWidth?: 'reading' | 'wide';
  className?: string;
  customHeader?: boolean;
  onClose: () => void;
  beforeClose?: () => boolean | Promise<boolean>;
  children: ReactNode | ((controls: { requestClose: SideDrawerClose }) => ReactNode);
};

const Tools = createContext<ReactNode>(null);
export function DrawerTools() { return useContext(Tools); }

function resolvePanelHighlightTarget(trigger: HTMLElement | null): HTMLElement | null {
  if (!trigger || !trigger.isConnected) return null;
  // Any trigger nested inside a card (<article> or card <li>) highlights the entire
  // card rather than a partial inner hit area or bare title text.
  const card = trigger.closest<HTMLElement>(
    'article, .mcp-server-row, .installed-skill-row, .installed-extension-card',
  );
  if (card) return card;
  const isStretchedTrigger =
    getComputedStyle(trigger, '::after').position === 'absolute'
    && getComputedStyle(trigger, '::after').content !== 'none';
  if (isStretchedTrigger) {
    return trigger.closest<HTMLElement>('li') ?? trigger;
  }
  return trigger;
}

const FLOATING_PREF_KEY = 'studio.detail.floating';

function readFloatingPreference(): boolean {
  try {
    return localStorage.getItem(FLOATING_PREF_KEY) === 'true';
  } catch {
    return false;
  }
}

/** A single persistent portal target lets resizing switch presentation without remounting a form. */
export function SideDrawer({ label, icon: Icon, itemKey, size = 'md', expandWidth, className = '', customHeader, onClose, beforeClose, children }: SideDrawerProps) {
  const [container] = useState(() => document.createElement('div'));
  const [nested] = useState(() => !!document.activeElement?.closest('dialog:modal'));
  const [floating, setFloating] = useState(readFloatingPreference);
  const [expanded, setExpanded] = useState(false);
  const [narrow, setNarrow] = useState(() => window.innerWidth <= 1040);
  const [closing, setClosing] = useState(false);
  const [visible, setVisible] = useState(true);
  const marker = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const afterExit = useRef<(() => void) | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const modalKeys = useModalKeyboard(modal);
  const origin = useRef<HTMLElement | null>(null);
  const width = usePanelWidth(true, 'studio.detail.' + size, size === 'lg' ? 480 : 420);
  const busy = useRef(false);
  const latest = useRef({ onClose, beforeClose });
  latest.current = { onClose, beforeClose };

  const dismiss = useCallback(() => {
    if (busy.current) return;
    const check = latest.current.beforeClose?.();
    if (check === false) return;
    if (check instanceof Promise) {
      void check.then(accepted => { if (accepted) latest.current.onClose(); });
      return;
    }
    latest.current.onClose();
  }, []);

  const { host, active } = usePanelEntry(label, visible && !nested, itemKey, dismiss);
  const shown = visible && (nested || active);
  const page = size === 'xl';
  const expandedModal = expanded && !page;
  const expandedTier = expandWidth ?? (size === 'lg' ? 'wide' : 'reading');
  const blocking = narrow || page || nested || expanded || !host;

  const requestClose = useCallback<SideDrawerClose>(async afterClose => {
    if (busy.current) return;
    busy.current = true;
    let accepted = false;
    try {
      if (latest.current.beforeClose && !await latest.current.beforeClose()) return;
      if (!panel.current) return;
      accepted = true;
      afterExit.current = afterClose;
      setClosing(true);
    } finally {
      if (!accepted) busy.current = false;
    }
  }, []);

  useLayoutEffect(() => {
    const base = marker.current?.closest<HTMLElement>('.spatial-base');
    const measure = () => {
      setVisible(!base?.hidden);
      setNarrow(window.innerWidth <= 1040);
    };
    const observer = new MutationObserver(measure);
    if (base) observer.observe(base, { attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  useLayoutEffect(() => {
    const target = modal.current!;
    if (!shown) return;
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && previous !== document.body && !container.contains(previous)) origin.current = previous;
    const trigger = origin.current;
    const highlight = resolvePanelHighlightTarget(trigger);
    if (!blocking && highlight?.isConnected) highlight.setAttribute('data-panel-trigger', '');
    const owner = blocking ? target : host!;
    owner.append(container);
    if (blocking) target.showModal();
    if (!container.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => {
      if (!blocking && highlight?.isConnected && highlight.getClientRects().length) {
        highlight.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      highlight?.removeAttribute('data-panel-trigger');
      const restore = container.contains(document.activeElement) || document.activeElement === document.body;
      if (target.open) target.close();
      container.remove();
      if (restore && origin.current?.isConnected) restoreDismissedFocus(origin.current);
    };
  }, [container, host, shown, blocking, label, itemKey]);

  useLayoutEffect(() => {
    if (!shown) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event)) return;
      if (document.querySelector('dialog:modal, [popover]:popover-open, [role="menu"], [data-status-popover="open"]')) return;
      event.preventDefault();
      requestClose();
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [shown, requestClose]);

  const rememberBounds = usePanelMotion(frameRef, expanded, closing, () => {
    latest.current.onClose();
    afterExit.current?.();
  });
  const toggleSize = () => {
    if (busy.current) return;
    rememberBounds();
    setExpanded(value => !value);
  };
  const toggleFloating = () => {
    setFloating(value => {
      const next = !value;
      try { localStorage.setItem(FLOATING_PREF_KEY, String(next)); } catch { /* ignore */ }
      return next;
    });
  };
  const panelStyle = { '--panel-width': width.panelWidth + 'px' } as CSSProperties;
  const toggle = expanded ? '还原面板' : '放大面板';
  const pin = floating ? '固定到右侧' : '悬浮显示';
  const tools = !page && <>
    {!blocking && <button type="button" className="icon-button" title={pin} aria-label={pin} onClick={toggleFloating}>
      {floating ? <Pin /> : <PinOff />}
    </button>}
    <button type="button" className="icon-button" title={toggle} aria-label={toggle} aria-pressed={expanded} onClick={toggleSize}>
      {expanded ? <Minimize2 /> : <Maximize2 />}
    </button>
  </>;

  return <>
    <span hidden ref={marker} />
    {shown && host && !nested && !page && createPortal(
      <div aria-hidden="true" className="studio-panel-slot" style={panelStyle}
        data-floating={floating || expanded || undefined} data-closing={closing || undefined} />, host)}
    <dialog data-closing={closing || undefined} ref={modal} className="studio-sheet" aria-label={label}
      data-page={page || undefined} data-expanded={expandedModal || undefined}
      onCancel={e => { e.preventDefault(); if (expanded) toggleSize(); else requestClose(); }}
      onMouseDown={e => { if (e.target === e.currentTarget && !page) { if (expanded) toggleSize(); else requestClose(); } }} />
    {createPortal(<Tools.Provider value={tools}>
      <div ref={frameRef} className="studio-panel-frame" onKeyDown={blocking ? modalKeys : undefined}
        data-floating={floating && !blocking || undefined}
        data-expanded={expandedModal || undefined}
        data-expand-width={expandedModal ? expandedTier : undefined}
        data-closing={closing || undefined}
        style={panelStyle}>
        {!blocking && <RightPanelGrip label="调整详情宽度" {...width} />}
        <aside role={blocking ? undefined : 'dialog'} tabIndex={-1} className={('pi-side-drawer ' + className).trim()}
          data-page={expanded || page || undefined}
          data-expanded={expandedModal || undefined}
          aria-label={label} ref={panel}>
          {!customHeader && <header className="studio-panel-heading">
            {Icon && <Icon className="studio-panel-mark" aria-hidden="true" />}
            <strong>{label}</strong>{tools}
            <button type="button" className="icon-button" aria-label="关闭详情" onClick={() => requestClose()}><X /></button>
          </header>}
          {typeof children === 'function' ? children({ requestClose }) : children}
        </aside>
      </div>
    </Tools.Provider>, container)}
  </>;
}
