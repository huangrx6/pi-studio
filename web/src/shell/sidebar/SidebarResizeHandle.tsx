import { useEffect, useRef, useState, type PointerEvent } from 'react';

const STORAGE_KEY = 'pi-studio:sidebar-width';

function readSidebarWidth() {
  try {
    const value = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export function useSidebarWidth() {
  const [width, setWidth] = useState(readSidebarWidth);
  useEffect(() => {
    if (width === undefined) return;
    // 拖动时每个 pointermove 都会改宽度；合并成一次落盘，拖动结束只写一条。
    const timer = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEY, String(width)); }
      catch { /* The layout can still be resized when storage is unavailable. */ }
    }, 200);
    return () => clearTimeout(timer);
  }, [width]);
  return [width, setWidth] as const;
}

type SidebarDrag = { pointerId: number; offset: number; min: number; max: number; appEl: HTMLElement | null; lastWidth: number | null };

export function SidebarResizeHandle({ collapsed = false, onResize }: { collapsed?: boolean; onResize: (width: number) => void }) {
  const drag = useRef<SidebarDrag | null>(null);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (!resizing) return;
    document.body.classList.add('is-sidebar-resizing');
    return () => document.body.classList.remove('is-sidebar-resizing');
  }, [resizing]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (collapsed || event.button !== 0 || drag.current) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const style = getComputedStyle(handle);
    drag.current = {
      offset: event.clientX - parseFloat(style.left),
      min: parseFloat(style.getPropertyValue('--sidebar-min-width')),
      max: parseFloat(style.getPropertyValue('--sidebar-max-width')),
      pointerId: event.pointerId,
      appEl: handle.closest<HTMLElement>('.app'),
      lastWidth: null,
    };
    handle.setPointerCapture(event.pointerId);
    setResizing(true);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const bounds = drag.current;
    if (!bounds || event.pointerId !== bounds.pointerId) return;
    const clamped = Math.min(bounds.max, Math.max(bounds.min, Math.round(event.clientX - bounds.offset)));
    if (clamped === bounds.lastWidth) return;
    bounds.lastWidth = clamped;
    if (bounds.appEl) {
      bounds.appEl.style.setProperty('--sidebar-preferred-width', `${clamped}px`);
    } else {
      onResize(clamped);
    }
  }

  function finish() {
    const finalWidth = drag.current?.lastWidth ?? null;
    drag.current = null;
    setResizing(false);
    if (finalWidth !== null) {
      onResize(finalWidth);
    }
  }

  return <div
    className={`workspace-splitter sidebar-resize-handle${resizing ? ' is-resizing' : ''}`}
    role="separator"
    aria-label="调整侧边栏宽度"
    aria-orientation="vertical"
    aria-hidden={collapsed || undefined}
    tabIndex={collapsed ? -1 : 0}
    onPointerDown={start}
    onPointerMove={move}
    onLostPointerCapture={finish}
    onKeyDown={(event) => {
      if (collapsed || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const style = getComputedStyle(event.currentTarget);
      const min = parseFloat(style.getPropertyValue('--sidebar-min-width'));
      const max = parseFloat(style.getPropertyValue('--sidebar-max-width'));
      const width = parseFloat(style.left);
      if (![min, max, width].every(Number.isFinite)) return;
      event.preventDefault();
      if (event.key === 'Home') onResize(min);
      else if (event.key === 'End') onResize(max);
      else onResize(Math.min(max, Math.max(min, width + (event.key === 'ArrowLeft' ? -24 : 24))));
    }}
  />;
}
