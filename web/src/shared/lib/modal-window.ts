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
 * (including `showModal()` in `useLayoutEffect`), fonts and inline images have
 * settled, and Chromium has painted the complete layout.
 */
export function useModalWindowReady(onReady?: () => Promise<void>) {
  useEffect(() => {
    if (!onReady) return;
    let cancelled = false;
    let notified = false;
    let frame1 = 0;
    let frame2 = 0;
    let fallbackTimer = 0;

    const notify = () => {
      if (cancelled || notified) return;
      notified = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      if (frame1) cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
      void onReady().catch(() => {});
    };

    const waitAssets = async () => {
      const pending: Promise<unknown>[] = [];
      if (document.fonts?.ready) {
        pending.push(document.fonts.ready.catch(() => {}));
      }
      for (const img of document.querySelectorAll('img')) {
        if (!img.complete && typeof img.decode === 'function') {
          pending.push(img.decode().catch(() => {}));
        }
      }
      if (!pending.length) return;
      await Promise.race([
        Promise.all(pending),
        new Promise<void>(resolve => window.setTimeout(resolve, 150)),
      ]);
    };

    void waitAssets().then(() => {
      if (cancelled || notified) return;
      // Flush layout before waiting for the compositor frames.
      void document.documentElement.offsetHeight;
      fallbackTimer = window.setTimeout(notify, 120);
      frame1 = requestAnimationFrame(() => {
        frame1 = 0;
        frame2 = requestAnimationFrame(() => {
          frame2 = 0;
          notify();
        });
      });
    });

    return () => {
      cancelled = true;
      notified = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      if (frame1) cancelAnimationFrame(frame1);
      if (frame2) cancelAnimationFrame(frame2);
    };
  }, [onReady]);
}
