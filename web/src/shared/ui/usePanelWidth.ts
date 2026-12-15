import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { maximumPanelWidth, MIN_PANEL_WIDTH, normalizePanelWidth, panelUsesOverlay } from './panel-width.ts';

const STORAGE_KEY = 'pi-studio:panel-width';

/** Preserve the user's preferred width while temporarily clamping it to the current window. */
export function usePanelWidth(sidebarCollapsed: boolean, storageKey = STORAGE_KEY, initialWidth?: number) {
  const [preferred, setPreferred] = useState<number>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
      return normalizePanelWidth(saved ?? initialWidth ?? null);
    } catch { return normalizePanelWidth(initialWidth ?? null); }
  });
  const [maximum, setMaximum] = useState(() => maximumPanelWidth(window.innerWidth, 0));
  const [overlay, setOverlay] = useState(() => panelUsesOverlay(window.innerWidth, 0));
  useLayoutEffect(() => {
    const sidebar = document.querySelector('.sidebar');
    const measure = () => {
      // Fullscreen temporarily hides the sidebar; its configured width still
      // applies when returning to the conversation after a window resize.
      const sidebarWidth = sidebarCollapsed ? 0 : sidebar ? Number.parseFloat(getComputedStyle(sidebar).width) || 0 : 0;
      setMaximum(maximumPanelWidth(window.innerWidth, sidebarWidth));
      setOverlay(panelUsesOverlay(window.innerWidth, sidebarWidth));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (sidebar) observer.observe(sidebar);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [sidebarCollapsed]);
  const resizePanel = useCallback((width: number) => {
    if (!Number.isFinite(width)) return;
    setPreferred(Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(maximum, width))));
  }, [maximum]);
  useEffect(() => {
    // 拖动时每次 pointermove 都会调用 resizePanel；落盘交给 effect 合并。
    const timer = setTimeout(() => {
      try { localStorage.setItem(storageKey, JSON.stringify(preferred)); }
      catch { /* The window remains usable if storage is unavailable. */ }
    }, 200);
    return () => clearTimeout(timer);
  }, [preferred, storageKey]);
  return { panelWidth: Math.min(preferred, maximum), panelMaxWidth: maximum, panelOverlay: overlay, resizePanel };
}
