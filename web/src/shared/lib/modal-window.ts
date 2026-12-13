import { useEffect } from 'react';
import { RADIUS_PRESETS, type RadiusStyle } from './preferences';

export type ModalWindowAppearance = {
  theme: 'light' | 'dark';
  palette?: string;
  radiusStyle?: string;
  visualStyle?: string;
};

/** Apply resolved Studio appearance to standalone modal windows before React mounts. */
export function applyModalAppearance(
  appearance: ModalWindowAppearance,
  root: HTMLElement = document.documentElement,
) {
  root.dataset.theme = appearance.theme;
  root.style.colorScheme = appearance.theme;
  if (appearance.palette) {
    root.dataset.palette = appearance.palette;
  }
  if (appearance.visualStyle) {
    root.dataset.visualStyle = appearance.visualStyle;
  }
  const radiusKey = appearance.radiusStyle as RadiusStyle | undefined;
  if (radiusKey && radiusKey in RADIUS_PRESETS) {
    const radii = RADIUS_PRESETS[radiusKey];
    for (const [role, radius] of Object.entries(radii)) {
      root.style.setProperty(`--radius-${role}`, `${radius}px`);
    }
  }
}

/**
 * Notify the Electron main process only after React has committed the dialog
 * (including `showModal()` in `useLayoutEffect`) and Chromium has painted a frame.
 */
export function useModalWindowReady(onReady?: () => Promise<void>) {
  useEffect(() => {
    if (!onReady) return;
    let notified = false;
    let frame1 = 0;
    let frame2 = 0;
    const notify = () => {
      if (notified) return;
      notified = true;
      window.clearTimeout(fallbackTimer);
      if (frame1) cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
      void onReady().catch(() => {});
    };
    const fallbackTimer = window.setTimeout(notify, 80);
    frame1 = requestAnimationFrame(() => {
      frame1 = 0;
      frame2 = requestAnimationFrame(() => {
        frame2 = 0;
        notify();
      });
    });
    return () => {
      notified = true;
      window.clearTimeout(fallbackTimer);
      if (frame1) cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
    };
  }, [onReady]);
}
