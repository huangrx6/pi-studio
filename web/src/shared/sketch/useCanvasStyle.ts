import { createContext, useContext, useSyncExternalStore } from 'react';
import type { CanvasStyle } from '../lib/preferences';

function readCanvasStyle(): CanvasStyle {
  return typeof document !== 'undefined' && document.documentElement.dataset.canvasStyle === 'minimal' ? 'minimal' : 'sketch';
}

// A gallery may contain hundreds of previews. Observe the root once for all of them.
const listeners = new Set<() => void>();
let observer: MutationObserver | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!observer) {
    observer = new MutationObserver(() => listeners.forEach(notify => notify()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-canvas-style'] });
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      observer?.disconnect();
      observer = undefined;
    }
  };
}

export const CanvasStyleContext = createContext<CanvasStyle | undefined>(undefined);

export function useCanvasStyle(): CanvasStyle {
  const fallback = useSyncExternalStore(subscribe, readCanvasStyle, readCanvasStyle);
  return useContext(CanvasStyleContext) ?? fallback;
}
