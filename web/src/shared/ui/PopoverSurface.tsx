import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { X } from 'lucide-react';
import '../styles/settings-popover.css';

/** Keep portaled controls inside the owning modal's accessibility tree and palette. */
export function popoverPortalTarget(anchor: Element | null) {
  return anchor?.closest('dialog, .settings-overlay') ??
    anchor?.closest('[aria-modal="true"]')?.parentElement ?? document.body;
}

/** Focus can scroll a trigger into view before opening, then dispatch the scroll event afterwards. */
export function scrollMovedAnchor(event: Event, anchor: HTMLElement, openingRect: DOMRect) {
  if (!(event.target instanceof Node && event.target.contains(anchor))) return false;
  const rect = anchor.getBoundingClientRect();
  return rect.top !== openingRect.top || rect.left !== openingRect.left;
}

/**
 * 沿祖先链查找最近的纵向裁剪容器（overflow-y 为 hidden / clip / auto / scroll），
 * 返回浮层在不被任何外层裁切前提下可用的视口上下边界。
 */
export function resolvePopoverClipBounds(anchor: Element | null): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  let node = anchor?.parentElement ?? null;
  while (node && node !== document.documentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'hidden' || overflowY === 'clip' || overflowY === 'auto' || overflowY === 'scroll') {
      const box = node.getBoundingClientRect();
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    node = node.parentElement;
  }
  return { top, bottom };
}

/**
 * 解析主内容画布（`.content-region > .shell-canvas`）的可视内框，
 * 供顶栏或画布内弹层避开外框圆角与边框线；若不在主内容区内则回退到视口。
 */
export function resolveContentCanvasBounds(
  anchor: Element | null,
  inset = 10,
): { left: number; top: number; right: number; bottom: number } {
  const region = anchor?.closest<HTMLElement>('.content-region');
  const canvas = region?.querySelector<HTMLElement>(':scope > .shell-canvas') ?? region;
  const rect = canvas?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    return {
      left: rect.left + inset,
      top: rect.top + inset,
      right: rect.right - inset,
      bottom: rect.bottom - inset,
    };
  }
  return {
    left: inset,
    top: inset,
    right: window.innerWidth - inset,
    bottom: window.innerHeight - inset,
  };
}

/** 计算锚定浮层的展开方向与精确最大高度（扣除裁剪边界、偏移间距与视觉留白）。 */
export function computeAnchoredPopoverPlacement(
  anchor: Element | null,
  options: {
    prefer?: 'above' | 'below';
    gap?: number;
    edgePadding?: number;
    maxHeight?: number;
    minPreferredHeight?: number;
  } = {},
): { below: boolean; maxHeight: number } {
  const {
    prefer = 'above',
    gap = 8,
    edgePadding = 12,
    maxHeight = 480,
    minPreferredHeight = 280,
  } = options;
  if (!anchor) return { below: prefer === 'below', maxHeight };
  const rect = anchor.getBoundingClientRect();
  const { top: clipTop, bottom: clipBottom } = resolvePopoverClipBounds(anchor);
  const above = Math.max(120, Math.floor(rect.top - clipTop - gap - edgePadding));
  const below = Math.max(120, Math.floor(clipBottom - rect.bottom - gap - edgePadding));
  const useBelow = prefer === 'below'
    ? !(below < minPreferredHeight && above > below)
    : above < minPreferredHeight && below > above;
  const available = useBelow ? below : above;
  return { below: useBelow, maxHeight: Math.min(maxHeight, available) };
}

/** Shared surface for anchored menus and compact detail panels. Positioning stays with the caller. */
export const PopoverSurface = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & {
  heading?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  topLayer?: boolean;
}>(function PopoverSurface({ heading, onClose, closeLabel = '关闭', className = '', topLayer, children, ...props }, ref) {
  const surface = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => surface.current!, []);
  useLayoutEffect(() => {
    if (!topLayer) return;
    const panel = surface.current!;
    // Keep modal focus ownership while escaping animated containing blocks and overflow.
    panel.popover = 'manual';
    panel.showPopover();
    return () => {
      if (panel.matches(':popover-open')) panel.hidePopover();
      panel.removeAttribute('popover');
    };
  }, [topLayer]);
  return <div ref={surface} className={`popover-surface ${className}`} {...props}>
    {heading && <header className="popover-heading">
      <div className="popover-title">{heading}</div>
      {onClose && <button type="button" className="popover-close" aria-label={closeLabel} onClick={onClose}><X /></button>}
    </header>}
    {children}
  </div>;
});
