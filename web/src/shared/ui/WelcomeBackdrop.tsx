import { useEffect, useRef, useState } from 'react';
import {
  getActivePreferences,
  WELCOME_BACKDROP_STYLES,
  type WelcomeBackdropStyle,
} from '../lib/preferences';
import { ShaderArt } from './ShaderArt';
import '../styles/welcome-backdrop.css';

type WelcomeBackdropProps = {
  variant?: 'conversation' | 'temporary';
  /** Explicit style for live settings previews; defaults to active appearance preference. */
  styleOverride?: WelcomeBackdropStyle;
  /** Preview mode keeps a self-contained compact height inside Settings. */
  preview?: boolean;
};

type Rgb = [number, number, number];

const VALID_STYLES = new Set<string>(WELCOME_BACKDROP_STYLES.map((item) => item.id));

function readBackdropStyle(): WelcomeBackdropStyle {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.welcomeBackdrop;
    if (attr && VALID_STYLES.has(attr)) {
      return attr as WelcomeBackdropStyle;
    }
  }
  return getActivePreferences().welcomeBackdrop;
}

function parseRgb(raw: string, fallback: Rgb): Rgb {
  const value = raw.trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex6) {
    const num = parseInt(hex6[1], 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return fallback;
}

function readCanvasPalette() {
  const root = document.documentElement;
  const dark = root.dataset.theme === 'dark';
  const style = getComputedStyle(root);
  const probe = (token: string, fallback: Rgb): Rgb => {
    const direct = style.getPropertyValue(token).trim();
    if (/^(?:#[0-9a-f]{6}|rgba?\()/i.test(direct)) return parseRgb(direct, fallback);
    // Resolve color-mix / nested vars cleanly via a temporary probe color on root.
    const el = document.createElement('span');
    el.style.color = `var(${token})`;
    root.appendChild(el);
    const resolved = getComputedStyle(el).color;
    el.remove();
    return parseRgb(resolved, fallback);
  };
  return {
    dark,
    accent: probe('--accent', [59, 130, 246]),
    secondary: probe('--glow-c2', [45, 212, 191]),
    tertiary: probe('--glow-c3', [167, 139, 250]),
    ink: probe('--text', dark ? [242, 242, 246] : [28, 30, 36]),
    muted: probe('--text-2', dark ? [164, 168, 180] : [102, 108, 120]),
  };
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function rgba(c: Rgb, a: number): string {
  return `rgb(${c[0]} ${c[1]} ${c[2]} / ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

/** Interactive magnetic Dot Matrix: breathing diagonal wave + cursor micro-swell & luminous halo. */
function DotFieldCanvas({
  pointerTarget,
  preview,
  temporary,
}: {
  pointerTarget: HTMLElement | null;
  preview: boolean;
  temporary: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let palette = readCanvasPalette();
    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let stopped = false;

    const pointer = {
      tx: 0.5,
      ty: 0.45,
      x: 0.5,
      y: 0.45,
      active: 0,
      targetActive: 0,
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);

    const themeObserver = new MutationObserver(() => {
      palette = readCanvasPalette();
      if (reducedMotion) render(performance.now());
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'data-glow-palette'],
    });

    const host = pointerTarget ?? canvas.parentElement;
    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointer.tx = (event.clientX - rect.left) / rect.width;
      pointer.ty = (event.clientY - rect.top) / rect.height;
      pointer.targetActive = 1;
    };
    const onLeave = () => {
      pointer.targetActive = 0;
    };
    host?.addEventListener('pointermove', onMove, { passive: true });
    host?.addEventListener('pointerleave', onLeave, { passive: true });

    const render = (nowMs: number) => {
      const t = reducedMotion ? 0 : nowMs * 0.001;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // In Settings preview, glide an orbital beam when user isn't hovering so the effect is alive immediately.
      const autoOrbit = preview && pointer.targetActive < 0.01 && !reducedMotion;
      const goalX = autoOrbit ? 0.5 + Math.cos(t * 0.75) * 0.28 : pointer.tx;
      const goalY = autoOrbit ? 0.5 + Math.sin(t * 1.1) * 0.22 : pointer.ty;
      const goalActive = autoOrbit ? 0.85 : pointer.targetActive;

      pointer.x += (goalX - pointer.x) * (reducedMotion ? 1 : 0.12);
      pointer.y += (goalY - pointer.y) * (reducedMotion ? 1 : 0.12);
      pointer.active += (goalActive - pointer.active) * (reducedMotion ? 1 : 0.08);

      const px = pointer.x * width;
      const py = pointer.y * height;
      const spacing = preview ? 15 : temporary ? 20 : 22;
      const spotRadius = preview ? Math.max(width, height) * 0.42 : Math.min(260, Math.max(width, height) * 0.26);
      const spotRadiusSq = spotRadius * spotRadius;
      const accentTone = temporary ? mix(palette.muted, palette.accent, 0.42) : palette.accent;
      const highlightTone = palette.dark
        ? mix(accentTone, palette.ink, 0.52)
        : mix(accentTone, palette.secondary, 0.35);

      // Soft radial beam beneath the dots
      if (pointer.active > 0.01) {
        const beam = ctx.createRadialGradient(px, py, 0, px, py, spotRadius * 1.12);
        const beamAlpha = (palette.dark ? 0.16 : 0.11) * pointer.active;
        beam.addColorStop(0, rgba(accentTone, beamAlpha));
        beam.addColorStop(0.55, rgba(palette.secondary, beamAlpha * 0.35));
        beam.addColorStop(1, rgba(accentTone, 0));
        ctx.fillStyle = beam;
        ctx.fillRect(0, 0, width, height);
      }

      const cx = width * 0.5;
      const cy = height * 0.46;
      const rx = width * 0.52;
      const ry = height * 0.52;
      const offsetX = (width % spacing) * 0.5;
      const offsetY = (height % spacing) * 0.5;
      const baseRadius = preview ? 0.95 : 1.05;
      const baseAlpha = palette.dark ? (temporary ? 0.20 : 0.24) : (temporary ? 0.18 : 0.22);

      for (let y = offsetY; y <= height; y += spacing) {
        const ny = (y - cy) / ry;
        const ny2 = ny * ny;
        if (ny2 > 1.15) continue;

        for (let x = offsetX; x <= width; x += spacing) {
          const nx = (x - cx) / rx;
          const ellipDist = Math.sqrt(nx * nx + ny2);
          if (ellipDist >= 1.05) continue;

          // Smooth vignette falloff towards canvas edges
          const edgeMask = Math.max(0, Math.min(1, (1.05 - ellipDist) / 0.55));
          const smoothMask = edgeMask * edgeMask * (3 - 2 * edgeMask);

          // Gentle diagonal living luminance ripple
          const wave = reducedMotion
            ? 0
            : 0.5 + 0.5 * Math.sin(x * 0.018 + y * 0.014 - t * 1.15);
          const waveBoost = wave * wave * (preview ? 0.24 : 0.18);

          // Cursor magnetic illumination + micro-swell
          const dx = x - px;
          const dy = y - py;
          const d2 = dx * dx + dy * dy;
          let spot = 0;
          if (pointer.active > 0.01 && d2 < spotRadiusSq) {
            const norm = 1 - Math.sqrt(d2) / spotRadius;
            spot = norm * norm * (3 - 2 * norm) * pointer.active;
          }

          const dotRadius = baseRadius + waveBoost * 0.35 + spot * (preview ? 0.95 : 1.15);
          const alpha = smoothMask * (baseAlpha + waveBoost * 0.22 + spot * (palette.dark ? 0.68 : 0.58));
          if (alpha < 0.012) continue;

          const colorMix = Math.min(1, spot * 1.05 + waveBoost * 0.45);
          const dotColor = spot > 0.55
            ? mix(accentTone, highlightTone, (spot - 0.55) / 0.45)
            : mix(palette.muted, accentTone, colorMix);

          ctx.fillStyle = rgba(dotColor, alpha);
          ctx.beginPath();
          ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (!reducedMotion && !stopped) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!stopped && !reducedMotion && rafId === 0) {
        rafId = window.requestAnimationFrame(render);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    if (reducedMotion) {
      render(performance.now());
    } else {
      rafId = window.requestAnimationFrame(render);
    }

    return () => {
      stopped = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      host?.removeEventListener('pointermove', onMove);
      host?.removeEventListener('pointerleave', onLeave);
    };
  }, [pointerTarget, preview, temporary]);

  return <canvas ref={canvasRef} className="welcome-backdrop-canvas" />;
}

/** Silky translucent harmonic wave ribbons: refined Apple / Stripe-inspired AI studio ambience. */
function SilkWavesCanvas({
  pointerTarget,
  preview,
  temporary,
}: {
  pointerTarget: HTMLElement | null;
  preview: boolean;
  temporary: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let palette = readCanvasPalette();
    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId = 0;
    let stopped = false;

    const pointer = { ty: 0.5, y: 0.5, tx: 0.5, x: 0.5 };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, rect.width);
      height = Math.max(1, rect.height);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);

    const themeObserver = new MutationObserver(() => {
      palette = readCanvasPalette();
      if (reducedMotion) render(performance.now());
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'data-glow-palette'],
    });

    const host = pointerTarget ?? canvas.parentElement;
    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointer.tx = (event.clientX - rect.left) / rect.width;
      pointer.ty = (event.clientY - rect.top) / rect.height;
    };
    const onLeave = () => {
      pointer.tx = 0.5;
      pointer.ty = 0.5;
    };
    host?.addEventListener('pointermove', onMove, { passive: true });
    host?.addEventListener('pointerleave', onLeave, { passive: true });

    const ribbons = [
      { yBase: 0.44, amp: 0.11, freq: 1.55, speed: 0.42, phase: 0.0, alpha: 0.48, tone: 0 },
      { yBase: 0.50, amp: 0.095, freq: 1.95, speed: -0.34, phase: 1.3, alpha: 0.40, tone: 1 },
      { yBase: 0.55, amp: 0.085, freq: 2.35, speed: 0.29, phase: 2.6, alpha: 0.32, tone: 2 },
      { yBase: 0.60, amp: 0.075, freq: 1.30, speed: -0.24, phase: 4.1, alpha: 0.26, tone: 1 },
      { yBase: 0.48, amp: 0.125, freq: 2.70, speed: 0.36, phase: 5.2, alpha: 0.22, tone: 0 },
    ] as const;

    const render = (nowMs: number) => {
      const t = reducedMotion ? 1.8 : nowMs * 0.001;
      pointer.x += (pointer.tx - pointer.x) * 0.06;
      pointer.y += (pointer.ty - pointer.y) * 0.06;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const toneSet: [Rgb, Rgb, Rgb] = temporary
        ? [
            mix(palette.muted, palette.accent, 0.35),
            palette.muted,
            mix(palette.accent, palette.ink, 0.25),
          ]
        : [
            palette.accent,
            palette.secondary,
            palette.tertiary,
          ];

      const pointerShiftY = (pointer.y - 0.5) * height * 0.08;
      const steps = preview ? 56 : 84;
      const alphaScale = palette.dark ? 1.0 : 0.85;

      for (const r of ribbons) {
        const baseColor = toneSet[r.tone];
        const ampPx = height * r.amp * (preview ? 1.25 : 0.85);
        const y0 = height * r.yBase + pointerShiftY * (0.6 + r.tone * 0.2);

        const strokeGrad = ctx.createLinearGradient(0, 0, width, 0);
        strokeGrad.addColorStop(0, rgba(baseColor, 0));
        strokeGrad.addColorStop(0.22, rgba(baseColor, r.alpha * alphaScale * 0.72));
        strokeGrad.addColorStop(0.50, rgba(mix(baseColor, palette.ink, palette.dark ? 0.35 : 0.08), r.alpha * alphaScale));
        strokeGrad.addColorStop(0.78, rgba(baseColor, r.alpha * alphaScale * 0.72));
        strokeGrad.addColorStop(1, rgba(baseColor, 0));

        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const u = i / steps;
          const x = u * width;
          const env = Math.sin(u * Math.PI);
          const wave =
            Math.sin(u * Math.PI * r.freq + t * r.speed + r.phase) * 0.65
            + Math.sin(u * Math.PI * (r.freq * 1.7) - t * (r.speed * 0.72) + r.phase * 1.4) * 0.35;
          const y = y0 + wave * ampPx * env;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        // Subtle luminous veil beneath each silk line
        ctx.save();
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.closePath();
        const veilGrad = ctx.createLinearGradient(0, y0 - ampPx, 0, Math.min(height, y0 + ampPx * 2.4));
        veilGrad.addColorStop(0, rgba(baseColor, r.alpha * (palette.dark ? 0.14 : 0.10)));
        veilGrad.addColorStop(1, rgba(baseColor, 0));
        ctx.fillStyle = veilGrad;
        ctx.fill();
        ctx.restore();

        // Crisp luminous silk hairline on top
        ctx.strokeStyle = strokeGrad;
        ctx.lineWidth = preview ? 1.15 : 1.25;
        ctx.stroke();
      }

      if (!reducedMotion && !stopped) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!stopped && !reducedMotion && rafId === 0) {
        rafId = window.requestAnimationFrame(render);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    if (reducedMotion) {
      render(performance.now());
    } else {
      rafId = window.requestAnimationFrame(render);
    }

    return () => {
      stopped = true;
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      themeObserver.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      host?.removeEventListener('pointermove', onMove);
      host?.removeEventListener('pointerleave', onLeave);
    };
  }, [pointerTarget, preview, temporary]);

  return <canvas ref={canvasRef} className="welcome-backdrop-canvas" />;
}

/** Reactive atmospheric backdrop shared by New Chat, Temporary Chat, and Appearance Settings previews. */
export function WelcomeBackdrop({
  variant = 'conversation',
  styleOverride,
  preview = false,
}: WelcomeBackdropProps) {
  const [storedStyle, setStoredStyle] = useState<WelcomeBackdropStyle>(readBackdropStyle);
  const hostRef = useRef<HTMLDivElement>(null);
  const [pointerHost, setPointerHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (styleOverride !== undefined) return;
    setStoredStyle(readBackdropStyle());
    const observer = new MutationObserver(() => setStoredStyle(readBackdropStyle()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-welcome-backdrop'],
    });
    return () => observer.disconnect();
  }, [styleOverride]);

  const activeStyle = styleOverride ?? storedStyle;

  useEffect(() => {
    setPointerHost(hostRef.current?.parentElement ?? null);
  }, [activeStyle]);

  if (activeStyle === 'minimal') return null;

  const isTemp = variant === 'temporary';

  return (
    <div
      ref={hostRef}
      className={`welcome-backdrop is-${activeStyle} is-${variant}${preview ? ' is-preview' : ''}`}
      aria-hidden="true"
    >
      {activeStyle === 'spotlight' && (
        <>
          <span className="welcome-spotlight-ambient" />
          <DotFieldCanvas pointerTarget={pointerHost} preview={preview} temporary={isTemp} />
        </>
      )}

      {activeStyle === 'waves' && (
        <>
          <span className="welcome-waves-glow" />
          <SilkWavesCanvas pointerTarget={pointerHost} preview={preview} temporary={isTemp} />
        </>
      )}

      {activeStyle === 'aurora' && (
        <div className="welcome-horizon-stage">
          <span className="welcome-horizon-curtain" />
          <span className="welcome-horizon-arc" />
          <span className="welcome-backdrop-vignette" />
        </div>
      )}

      {activeStyle === 'shader' && (
        <>
          <ShaderArt
            className="welcome-backdrop-shader"
            pointerTarget={pointerHost}
            speed={preview ? 1.8 : isTemp ? 1.15 : 1.45}
            intensity={isTemp ? 0.36 : 0.48}
            scale={isTemp ? 1.45 : 1.25}
            interactive
            colors={
              isTemp
                ? { base: 'var(--bg)', accent: 'var(--text-2)', ink: 'var(--accent)' }
                : { base: 'var(--bg)', accent: 'var(--accent)', ink: 'var(--text)' }
            }
          />
          <span className="welcome-backdrop-vignette" />
        </>
      )}
    </div>
  );
}
