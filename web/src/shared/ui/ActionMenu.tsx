import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSurfaceActive } from '../lib/surface-visibility';
import { Check, ChevronLeft, ChevronRight, Trash2, type LucideIcon } from 'lucide-react';
import { PopoverSurface, popoverPortalTarget, scrollMovedAnchor } from './PopoverSurface';
import { isComposingKey, menuFocusIndex, restoreDismissedFocus } from '../lib/keyboard-navigation';
export type MenuAction = {
  label: string; description?: string; run: () => void; icon?: LucideIcon; destructive?: boolean; disabled?: boolean; checked?: boolean;
  id?: string; dividerBefore?: boolean; sectionLabel?: string; navigation?: 'forward' | 'back';
  iconUrl?: string; shortcut?: string[];
};
export type MenuPosition =
  | { x: number; y: number; anchor?: HTMLElement; placement?: never }
  | { anchor: HTMLElement; placement: 'above' | 'below'; x?: never; y?: never };

export type ActionMenuBounds = { left: number; top: number; right: number; bottom: number };

export function ActionMenu({ x, y, items, align = 'start', anchor, placement, bounds, className = '', id, label, hint, maxHeight = Infinity, initialFocus, topLayer, onClose }: MenuPosition & {
  align?: 'start' | 'end'; items: MenuAction[]; bounds?: ActionMenuBounds; className?: string; id?: string; label?: string; hint?: string; maxHeight?: number; initialFocus?: string; topLayer?: boolean; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const active = useSurfaceActive();
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const previousRef = useRef<HTMLElement | null>(null);
  const skipRestore = useRef(false);
  const [portalTarget] = useState(() => popoverPortalTarget(anchor ?? document.activeElement));
  useLayoutEffect(() => { if (!active) closeRef.current(); }, [active]);
  useLayoutEffect(() => {
    if (!active) return;
    const previous = anchor ?? (document.activeElement as HTMLElement | null);
    previousRef.current = previous;
    const menu = ref.current!;
    const openingRect = anchor?.getBoundingClientRect();
    function positionMenu() {
      const edge = 8;
      const minLeft = bounds ? bounds.left : edge;
      const maxRight = bounds ? bounds.right : innerWidth - edge;
      const minTop = bounds ? bounds.top : edge;
      const maxBottom = bounds ? bounds.bottom : innerHeight - edge;
      let left: number, top: number;
      if (placement) {
        const gap = 5;
        const rect = openingRect!;
        const above = Math.max(0, rect.top - gap - minTop);
        const below = Math.max(0, maxBottom - rect.bottom - gap);
        const preferAbove = placement === 'above';
        const fullHeight = Math.min(maxHeight, menu.scrollHeight + menu.offsetHeight - menu.clientHeight);
        const fits = fullHeight <= (preferAbove ? above : below);
        const showAbove = fits ? preferAbove : above >= below;
        menu.dataset.above = String(showAbove);
        menu.style.maxHeight = Math.min(maxHeight, showAbove ? above : below) + 'px';
        left = align === 'end' ? rect.right - menu.offsetWidth : rect.left;
        top = showAbove ? rect.top - gap - menu.offsetHeight : rect.bottom + gap;
      } else {
        menu.style.maxHeight = Math.min(maxHeight, Math.max(0, maxBottom - minTop)) + 'px';
        left = align === 'end' ? x - menu.offsetWidth : x;
        top = y;
      }
      menu.style.left = Math.max(minLeft, Math.min(left, maxRight - menu.offsetWidth)) + 'px';
      menu.style.top = Math.max(minTop, Math.min(top, maxBottom - menu.offsetHeight)) + 'px';
    }
    positionMenu();
    const resize = placement ? new ResizeObserver(positionMenu) : null;
    resize?.observe(menu);
    const first = menu.querySelector<HTMLButtonElement>('button:not(:disabled)');
    const selected = menu.querySelector<HTMLButtonElement>('[data-initial-focus]:not(:disabled)');
    (selected ?? first ?? menu).focus({ preventScroll: true });
    selected?.scrollIntoView({ block: 'nearest' });
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node) && !anchor?.contains(event.target as Node)) { skipRestore.current = true; closeRef.current(); }
    };
    const close = () => closeRef.current();
    const onScroll = (event: Event) => {
      if (anchor && openingRect && scrollMovedAnchor(event, anchor, openingRect)) close();
    };
    document.addEventListener('pointerdown', outside); window.addEventListener('resize', close);
    if (anchor) document.addEventListener('scroll', onScroll, true);
    return () => {
      resize?.disconnect();
      document.removeEventListener('pointerdown', outside); window.removeEventListener('resize', close);
      if (anchor) document.removeEventListener('scroll', onScroll, true);
      const active = document.activeElement;
      if (!skipRestore.current && previous?.isConnected && (active === document.body || menu.contains(active))) {
        restoreDismissedFocus(previous);
      }
    };
  }, [x, y, align, anchor, placement, bounds, active, initialFocus, maxHeight]);
  if (!active) return null;
  return createPortal(<PopoverSurface ref={ref} topLayer={Boolean(topLayer || portalTarget.matches('dialog, .settings-overlay') || anchor?.closest?.('[popover]'))} id={id}
    className={`action-menu ${className}`.trim()} role="menu" aria-description={hint} aria-label={label ?? (anchor?.getAttribute('aria-label') || undefined)} tabIndex={-1} onKeyDown={event => {
    if (isComposingKey(event.nativeEvent)) return;
    const back = items.find(item => item.navigation === 'back');
    if (event.key === 'Escape' || (event.key === 'ArrowLeft' && back)) {
      event.preventDefault(); event.stopPropagation(); (back?.run ?? closeRef.current)(); return;
    }
    if (event.key === 'ArrowRight' && document.activeElement instanceof HTMLButtonElement && document.activeElement.dataset.navigation === 'forward') {
      event.preventDefault(); event.stopPropagation(); document.activeElement.click(); return;
    }
    if (event.key === 'Tab') {
      // Return to the opener before the native default moves to its logical neighbour.
      previousRef.current?.focus({ preventScroll: true });
      skipRestore.current = true;
      closeRef.current();
      return;
    }
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const next = menuFocusIndex(event.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length, true);
    if (next !== null) {
      event.preventDefault();
      buttons[next]?.focus();
      buttons[next]?.scrollIntoView({ block: 'nearest' });
    }
  }}>
    {hint && <small aria-hidden="true" className="action-menu-hint" title={hint}>{hint}</small>}
    {items.map((item, index) => {
    const Icon = item.icon ?? (item.navigation === 'back' ? ChevronLeft : item.destructive ? Trash2 : null);
    return <Fragment key={item.id ?? item.label}>
      {item.dividerBefore && index > 0 && <div className="popover-divider" role="separator" />}
      {item.sectionLabel && <span className="action-menu-section" aria-hidden="true">{item.sectionLabel}</span>}
      <button type="button" className={item.destructive ? 'is-danger' : undefined} tabIndex={-1}
      role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked} disabled={item.disabled}
      data-navigation={item.navigation} aria-haspopup={item.navigation === 'forward' ? 'menu' : undefined}
      data-initial-focus={initialFocus && item.id === initialFocus ? true : undefined}
      onClick={() => { if (!item.navigation) closeRef.current(); item.run(); }}>
      {item.iconUrl ? <img src={item.iconUrl} alt="" /> : Icon && <Icon aria-hidden="true" />}
      {item.description ? (
        <span className="action-menu-copy">
          <span className="action-menu-label">{item.label}</span>
          <small className="action-menu-desc">{item.description}</small>
        </span>
      ) : <span>{item.label}</span>}
      {item.shortcut && <kbd aria-hidden="true">{item.shortcut.join(' ')}</kbd>}
      {item.checked && <Check aria-hidden="true" />}
      {item.navigation === 'forward' && <ChevronRight aria-hidden="true" />}
    </button></Fragment>;
  })}</PopoverSurface>, portalTarget);
}
