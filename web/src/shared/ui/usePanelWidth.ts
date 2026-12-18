import { useCallback, useLayoutEffect, useState } from 'react';
import { MIN_PANEL_WIDTH, normalizePanelWidth, panelDimensions } from './panel-width.ts';

const STORAGE_KEY = 'studio.detail.md';
let preference: number | null | undefined;
let pendingSave: number | undefined;

function readWidth() {
  if (preference !== undefined) return preference;
  try {
    return normalizePanelWidth(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'));
  } catch { return null; }
}

export function usePanelWidth(workspace: HTMLElement | null | undefined, railOpen?: boolean) {
  const [preferred, setPreferred] = useState(readWidth);
  const [available, setAvailable] = useState(window.innerWidth);
  // Remeasure synchronously on rail changes. ResizeObserver handles manual resizing.
  useLayoutEffect(() => {
    if (!workspace) return;
    const measure = () => setAvailable(workspace.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    measure();
    return () => observer.disconnect();
  }, [workspace, railOpen]);
  const dimensions = panelDimensions(available, preferred);
  const save = useCallback((width: number | null) => {
    preference = width;
    setPreferred(width);
    window.clearTimeout(pendingSave);
    pendingSave = window.setTimeout(() => {
      try {
        if (width === null) localStorage.removeItem(STORAGE_KEY);
        else localStorage.setItem(STORAGE_KEY, String(width));
      } catch { /* Keep the in-memory preference. */ }
    }, 150);
  }, []);
  const resizePanel = useCallback((width: number) => {
    if (Number.isFinite(width)) save(Math.max(MIN_PANEL_WIDTH, Math.min(dimensions.panelMaxWidth, Math.round(width))));
  }, [dimensions.panelMaxWidth, save]);
  const resetPanel = useCallback(() => save(null), [save]);
  return { ...dimensions, hasCustomWidth: preferred !== null, resizePanel, resetPanel };
}
