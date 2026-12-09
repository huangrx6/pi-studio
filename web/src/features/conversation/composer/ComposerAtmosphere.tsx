import { memo, useEffect, useRef, useState } from 'react';
import { EyeOff } from 'lucide-react';
import {
  COMPOSER_ATMOSPHERE_STYLES,
  getActivePreferences,
  requestPreferenceUpdate,
  type ComposerAtmosphereStyle,
  type VisualStyle,
} from '../../../shared/lib/preferences';
import { atmosphereTextures, createAtmosphereScene } from './composer-atmosphere-scenes';
import '../styles/composer-atmosphere.css';

type ComposerAtmosphereProps = {
  style: ComposerAtmosphereStyle;
  preview?: boolean;
};

const VALID_STYLES = new Set<string>(COMPOSER_ATMOSPHERE_STYLES.map((item) => item.id));
const MIN_FRAME_MS = 32; // ~30fps cap for ultra-low CPU/GPU footprint

function readAtmosphereStyle(): ComposerAtmosphereStyle {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.composerAtmosphere;
    if (attr && VALID_STYLES.has(attr)) return attr as ComposerAtmosphereStyle;
  }
  return getActivePreferences().composerAtmosphere;
}

function readIsDark(): boolean {
  if (typeof document === 'undefined') return true;
  return document.documentElement.dataset.theme !== 'light';
}

function readVisualStyle(): VisualStyle {
  if (typeof document === 'undefined') return getActivePreferences().visualStyle;
  return document.documentElement.dataset.visualStyle === 'pop3d' ? 'pop3d' : 'sculpture';
}

export function useComposerAtmosphereStyle(): ComposerAtmosphereStyle {
  const [style, setStyle] = useState(readAtmosphereStyle);
  useEffect(() => {
    const syncStyle = () => setStyle(readAtmosphereStyle());
    const observer = new MutationObserver(syncStyle);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-composer-atmosphere'],
    });
    syncStyle();
    return () => observer.disconnect();
  }, []);
  return style;
}

function AtmosphereCanvas({
  mode,
  preview,
}: {
  mode: Exclude<ComposerAtmosphereStyle, 'off'>;
  preview: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let dark = readIsDark();
    let visualStyle = readVisualStyle();
    const textureUrl = atmosphereTextures[mode];
    const image = textureUrl ? new Image() : undefined;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let lastTime = 0;
    let elapsed = 0;
    let visible = true;
    const reducedMotion = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

    let draw: ReturnType<typeof createAtmosphereScene> | undefined;
    const rebuildScene = () => {
      draw = width > 1 && height > 1
        ? createAtmosphereScene(mode, { ctx, width, height, dark, preview, visualStyle, image })
        : undefined;
      draw?.(0, elapsed);
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(1, Math.round(rect.width));
      const nextH = Math.max(1, Math.round(rect.height));
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      if (nextW === width && nextH === height && nextDpr === dpr) return;
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      rebuildScene();
    };

    const shouldAnimate = () => visible && !document.hidden && !(reducedMotion?.matches);

    const tick = (now: number) => {
      rafId = 0;
      if (!shouldAnimate()) {
        lastTime = 0;
        return;
      }
      if (lastTime && now - lastTime < MIN_FRAME_MS) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      const dt = lastTime ? Math.min(0.08, (now - lastTime) / 1000) : 0;
      lastTime = now;
      elapsed += dt;
      draw?.(dt, elapsed);
      rafId = requestAnimationFrame(tick);
    };

    const wake = () => {
      if (shouldAnimate()) {
        if (!rafId) rafId = requestAnimationFrame(tick);
      } else {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        lastTime = 0;
      }
    };

    if (image && textureUrl) {
      // Repaint on load even if reduced motion or visibility has stopped the frame loop.
      image.onload = () => draw?.(0, elapsed);
      image.src = textureUrl;
    }
    resize();
    wake();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
        visible = entries.at(-1)?.isIntersecting ?? true;
        wake();
      })
      : null;
    io?.observe(canvas);
    const themeObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
        const nextDark = readIsDark();
        const nextStyle = readVisualStyle();
        if (nextDark !== dark || nextStyle !== visualStyle) {
          dark = nextDark;
          visualStyle = nextStyle;
          rebuildScene();
        }
      })
      : null;
    themeObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-visual-style'],
    });

    const onVisibility = () => wake();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion?.addEventListener?.('change', onVisibility);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (image) image.onload = null;
      ro?.disconnect();
      io?.disconnect();
      themeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion?.removeEventListener?.('change', onVisibility);
    };
  }, [mode, preview]);

  return (
    <>
      <div className={`composer-atmosphere-stage is-${mode}${preview ? ' is-preview' : ''}`} aria-hidden="true">
        <canvas ref={canvasRef} className="composer-atmosphere-canvas" />
      </div>
      <div className={`composer-atmosphere-surface is-${mode}`} aria-hidden="true" />
    </>
  );
}

export const ComposerAtmosphere = memo(function ComposerAtmosphere({ style, preview = false }: ComposerAtmosphereProps) {
  if (style === 'off') return null;
  return <AtmosphereCanvas mode={style} preview={preview} />;
});

export function ComposerAtmosphereDismiss({ style }: { style: ComposerAtmosphereStyle }) {
  if (style === 'off') return null;
  const label = COMPOSER_ATMOSPHERE_STYLES.find((item) => item.id === style)?.hideLabel ?? '隐藏动效';
  return (
    <button
      type="button"
      className="icon-button composer-atmosphere-dismiss"
      title={`${label}（可在「设置 → 外观」重新开启）`}
      aria-label={label}
      onClick={() => requestPreferenceUpdate('composerAtmosphere', 'off')}
    >
      <EyeOff aria-hidden="true" />
    </button>
  );
}
