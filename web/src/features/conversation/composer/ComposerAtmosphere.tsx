import { memo, useEffect, useRef, useState } from 'react';
import { EyeOff } from 'lucide-react';
import {
  COMPOSER_ATMOSPHERE_STYLES,
  getActivePreferences,
  requestPreferenceUpdate,
  type ComposerAtmosphereStyle,
} from '../../../shared/lib/preferences';
import '../styles/composer-atmosphere.css';

type ComposerAtmosphereProps = {
  /** Explicit style override for Settings live preview; defaults to active preference. */
  styleOverride?: ComposerAtmosphereStyle;
  /** Preview mode omits the hover dismiss pill and uses a compact stage height. */
  preview?: boolean;
};

type SnowParticle = {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
};

type SakuraParticle = {
  x: number;
  y: number;
  size: number;
  vy: number;
  vx: number;
  rot: number;
  rotSpeed: number;
  flipPhase: number;
  flipSpeed: number;
  swayPhase: number;
  alpha: number;
  tint: number;
};

type SettledPetal = {
  u: number; // normalized 0..1 across inner width
  size: number;
  rot: number;
  tint: number;
  alpha: number;
};

type FireflyParticle = {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  pulsePhase: number;
  pulseSpeed: number;
  driftPhase: number;
  warm: boolean;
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

function hideLabelFor(style: ComposerAtmosphereStyle): string {
  return COMPOSER_ATMOSPHERE_STYLES.find((item) => item.id === style)?.hideLabel || '隐藏动效';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function createSnowflakes(width: number, height: number, count: number): SnowParticle[] {
  return Array.from({ length: count }, (_, i) => {
    const depth = (i % 7) / 6; // 0 = far/small, 1 = close/bright
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      r: 0.75 + depth * 1.65 + (Math.random() > 0.88 ? 0.55 : 0),
      vy: 10 + depth * 18 + Math.random() * 6,
      vx: -3 + Math.random() * 7,
      swayAmp: 4 + Math.random() * 9,
      swayFreq: 0.7 + Math.random() * 1.1,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.28 + depth * 0.62,
    };
  });
}

function createSnowDrift(buckets: number, maxH: number): number[] {
  const arr = new Array<number>(buckets);
  for (let i = 0; i < buckets; i += 1) {
    const u = i / Math.max(1, buckets - 1);
    // Smooth organic multi-harmonic winter drift ridge.
    const base = 0.42
      + 0.22 * Math.sin(u * Math.PI * 3.1 + 0.5)
      + 0.14 * Math.sin(u * Math.PI * 7.4 + 1.8)
      + 0.08 * Math.cos(u * Math.PI * 13.2 + 0.3);
    arr[i] = clamp(base * maxH, 1.4, maxH);
  }
  return arr;
}

function createSakuraPetals(width: number, height: number, count: number): SakuraParticle[] {
  return Array.from({ length: count }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    size: 3.2 + Math.random() * 3.4,
    vy: 11 + Math.random() * 13,
    vx: 6 + Math.random() * 11,
    rot: Math.random() * Math.PI * 2,
    rotSpeed: (Math.random() - 0.5) * 1.6,
    flipPhase: Math.random() * Math.PI * 2,
    flipSpeed: 1.6 + Math.random() * 1.8,
    swayPhase: Math.random() * Math.PI * 2,
    alpha: 0.48 + Math.random() * 0.42,
    tint: Math.random(),
  }));
}

function createSettledPetals(count: number): SettledPetal[] {
  return Array.from({ length: count }, (_, i) => ({
    u: clamp((i + 0.3 + Math.random() * 0.4) / count, 0.04, 0.96),
    size: 2.8 + Math.random() * 2.2,
    rot: -0.35 + Math.random() * 0.7,
    tint: Math.random(),
    alpha: 0.42 + Math.random() * 0.38,
  }));
}

function createFireflies(width: number, height: number, count: number): FireflyParticle[] {
  return Array.from({ length: count }, (_, i) => ({
    x: Math.random() * width,
    y: Math.random() * height,
    r: 1.3 + Math.random() * 1.6,
    vx: (Math.random() - 0.5) * 14,
    vy: -(4 + Math.random() * 9),
    pulsePhase: Math.random() * Math.PI * 2,
    pulseSpeed: 1.2 + Math.random() * 1.8,
    driftPhase: Math.random() * Math.PI * 2,
    warm: i % 4 !== 0,
  }));
}

function drawSakuraPetal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  rot: number,
  scaleY: number,
  tint: number,
  alpha: number,
  dark: boolean,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(1, Math.max(0.28, scaleY));
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.65);
  ctx.bezierCurveTo(size * 0.75, -size * 0.85, size * 0.9, size * 0.35, 0, size * 0.85);
  ctx.bezierCurveTo(-size * 0.9, size * 0.35, -size * 0.75, -size * 0.85, 0, -size * 0.65);
  ctx.closePath();
  const r = dark ? Math.round(252 - tint * 8) : Math.round(244 - tint * 12);
  const g = dark ? Math.round(182 + tint * 28) : Math.round(148 + tint * 28);
  const b = dark ? Math.round(206 + tint * 24) : Math.round(176 + tint * 22);
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  ctx.fill();
  ctx.restore();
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

    let snow: SnowParticle[] = [];
    let drift: number[] = [];
    let sakura: SakuraParticle[] = [];
    let settledPetals: SettledPetal[] = [];
    let fireflies: FireflyParticle[] = [];

    const reseed = () => {
      const densityScale = preview ? 0.62 : 1;
      const spanScale = clamp(width / 680, 0.45, 1.35);
      if (mode === 'snow') {
        const count = Math.max(12, Math.round(34 * spanScale * densityScale));
        snow = createSnowflakes(width, height, count);
        const buckets = Math.max(24, Math.min(84, Math.round(width / 10)));
        drift = createSnowDrift(buckets, preview ? 4.4 : 5.4);
      } else if (mode === 'sakura') {
        const count = Math.max(8, Math.round(16 * spanScale * densityScale));
        sakura = createSakuraPetals(width, height, count);
        settledPetals = createSettledPetals(Math.max(4, Math.round(9 * spanScale * densityScale)));
      } else {
        const count = Math.max(8, Math.round(18 * spanScale * densityScale));
        fireflies = createFireflies(width, height, count);
      }
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(1, Math.round(rect.width));
      const nextH = Math.max(1, Math.round(rect.height));
      const nextDpr = Math.min(window.devicePixelRatio || 1, 1.5);
      if (nextW === width && nextH === height && nextDpr === dpr) return;
      width = nextW;
      height = nextH;
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      reseed();
    };

    const drawSnowFrame = (dt: number) => {
      ctx.clearRect(0, 0, width, height);
      const maxDrift = preview ? 5.2 : 6.4;
      const edgeInset = Math.min(14, width * 0.04);
      const innerSpan = Math.max(1, width - edgeInset * 2);

      // Update and render snowflakes.
      for (let i = 0; i < snow.length; i += 1) {
        const p = snow[i];
        if (dt > 0) {
          p.y += p.vy * dt;
          p.x += (p.vx + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp) * dt;
          if (p.x < -4) p.x = width + 4;
          else if (p.x > width + 4) p.x = -4;
          if (p.y >= height - 2) {
            // Gently deposit a tiny bit of snow onto the drift bucket where this flake landed.
            if (drift.length > 0 && p.x >= edgeInset && p.x <= width - edgeInset) {
              const idx = clamp(Math.floor(((p.x - edgeInset) / innerSpan) * (drift.length - 1)), 0, drift.length - 1);
              drift[idx] = Math.min(maxDrift, drift[idx] + 0.18);
            }
            p.y = -3 - Math.random() * 14;
            p.x = Math.random() * width;
          }
        }
        // Soft top-edge entrance fade so flakes emerge naturally out of empty space.
        const topFade = clamp(p.y / (height * 0.36), 0, 1);
        const alpha = p.alpha * topFade;
        if (alpha <= 0.01) continue;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = dark
          ? `rgba(244, 249, 255, ${alpha.toFixed(3)})`
          : `rgba(130, 166, 212, ${(alpha * 0.78).toFixed(3)})`;
        ctx.fill();
      }

      // Smooth & relax snowdrift gently so it stays organic and never overgrows.
      if (dt > 0 && drift.length > 2) {
        const relax = Math.min(0.15, dt * 0.25);
        for (let i = 1; i < drift.length - 1; i += 1) {
          const avg = (drift[i - 1] + drift[i] * 2 + drift[i + 1]) * 0.25;
          drift[i] += (avg - drift[i]) * 0.12 - Math.max(0, drift[i] - maxDrift * 0.72) * relax;
        }
      }

      // Draw organic snowdrift ridge resting seamlessly on the composer top border.
      if (drift.length >= 2) {
        const yAt = (idx: number) => {
          const u = idx / (drift.length - 1);
          // Smooth corner taper so the snow hugs the rounded composer corners cleanly.
          const cornerFade = Math.min(1, Math.min(u / 0.08, (1 - u) / 0.08));
          const eased = cornerFade * cornerFade * (3 - 2 * cornerFade);
          return height - drift[idx] * eased;
        };
        const xAt = (idx: number) => edgeInset + (idx / (drift.length - 1)) * innerSpan;

        ctx.beginPath();
        ctx.moveTo(edgeInset, height);
        ctx.lineTo(xAt(0), yAt(0));
        for (let i = 0; i < drift.length - 1; i += 1) {
          const xc = (xAt(i) + xAt(i + 1)) * 0.5;
          const yc = (yAt(i) + yAt(i + 1)) * 0.5;
          ctx.quadraticCurveTo(xAt(i), yAt(i), xc, yc);
        }
        ctx.lineTo(xAt(drift.length - 1), yAt(drift.length - 1));
        ctx.lineTo(width - edgeInset, height);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, height - maxDrift - 1, 0, height);
        if (dark) {
          grad.addColorStop(0, 'rgba(255, 255, 255, 0.94)');
          grad.addColorStop(0.65, 'rgba(232, 241, 252, 0.86)');
          grad.addColorStop(1, 'rgba(210, 225, 244, 0.72)');
        } else {
          grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
          grad.addColorStop(0.7, 'rgba(236, 244, 255, 0.92)');
          grad.addColorStop(1, 'rgba(214, 229, 248, 0.85)');
        }
        ctx.fillStyle = grad;
        ctx.fill();

        // Delicate rim stroke so the drift stays legible on both dark & light themes.
        ctx.strokeStyle = dark ? 'rgba(255, 255, 255, 0.35)' : 'rgba(130, 166, 212, 0.42)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
    };

    const drawSakuraFrame = (dt: number) => {
      ctx.clearRect(0, 0, width, height);
      const edgeInset = Math.min(18, width * 0.05);
      const innerSpan = Math.max(1, width - edgeInset * 2);

      // Soft settled petals resting delicately along the composer top edge.
      for (let i = 0; i < settledPetals.length; i += 1) {
        const sp = settledPetals[i];
        drawSakuraPetal(
          ctx,
          edgeInset + sp.u * innerSpan,
          height - 1.5,
          sp.size,
          sp.rot,
          0.42,
          sp.tint,
          sp.alpha * (dark ? 0.78 : 0.85),
          dark,
        );
      }

      for (let i = 0; i < sakura.length; i += 1) {
        const p = sakura[i];
        if (dt > 0) {
          p.y += p.vy * dt;
          p.x += (p.vx + Math.sin(elapsed * 1.1 + p.swayPhase) * 9) * dt;
          p.rot += p.rotSpeed * dt;
          p.flipPhase += p.flipSpeed * dt;
          if (p.y > height + 6 || p.x > width + 10) {
            p.y = -6 - Math.random() * 14;
            p.x = Math.random() * width * 0.92;
          }
        }
        const topFade = clamp(p.y / (height * 0.32), 0, 1);
        const bottomFade = clamp((height - p.y + 4) / 14, 0, 1);
        const alpha = p.alpha * topFade * bottomFade;
        if (alpha <= 0.01) continue;
        drawSakuraPetal(
          ctx,
          p.x,
          p.y,
          p.size,
          p.rot,
          0.32 + 0.68 * Math.abs(Math.cos(p.flipPhase)),
          p.tint,
          alpha,
          dark,
        );
      }
    };

    const drawFirefliesFrame = (dt: number) => {
      ctx.clearRect(0, 0, width, height);
      for (let i = 0; i < fireflies.length; i += 1) {
        const p = fireflies[i];
        if (dt > 0) {
          p.y += p.vy * dt;
          p.x += (p.vx + Math.sin(elapsed * 0.9 + p.driftPhase) * 10) * dt;
          if (p.y < -8) {
            p.y = height + 4;
            p.x = Math.random() * width;
          }
          if (p.x < -8) p.x = width + 8;
          else if (p.x > width + 8) p.x = -8;
        }
        const edgeFade = clamp(p.y / (height * 0.28), 0, 1) * clamp((height - p.y) / 10, 0, 1);
        const pulse = 0.22 + 0.78 * (0.5 + 0.5 * Math.sin(elapsed * p.pulseSpeed + p.pulsePhase));
        const alpha = edgeFade * pulse * (dark ? 0.92 : 0.78);
        if (alpha <= 0.02) continue;

        const haloR = p.r * 5.2;
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, haloR);
        if (p.warm) {
          grad.addColorStop(0, `rgba(255, 240, 178, ${alpha.toFixed(3)})`);
          grad.addColorStop(0.35, `rgba(252, 206, 102, ${(alpha * 0.45).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(252, 206, 102, 0)');
        } else {
          grad.addColorStop(0, `rgba(220, 255, 194, ${alpha.toFixed(3)})`);
          grad.addColorStop(0.35, `rgba(146, 224, 152, ${(alpha * 0.42).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(146, 224, 152, 0)');
        }
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const draw = (dt: number) => {
      if (width < 2 || height < 2) return;
      if (mode === 'snow') drawSnowFrame(dt);
      else if (mode === 'sakura') drawSakuraFrame(dt);
      else drawFirefliesFrame(dt);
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
      draw(dt);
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
        draw(0);
      }
    };

    resize();
    draw(0);
    wake();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { resize(); draw(0); }) : null;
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
        if (nextDark !== dark) {
          dark = nextDark;
          draw(0);
        }
      })
      : null;
    themeObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const onVisibility = () => wake();
    document.addEventListener('visibilitychange', onVisibility);
    reducedMotion?.addEventListener?.('change', onVisibility);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      io?.disconnect();
      themeObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      reducedMotion?.removeEventListener?.('change', onVisibility);
    };
  }, [mode, preview]);

  return (
    <div className={`composer-atmosphere-stage is-${mode}${preview ? ' is-preview' : ''}`} aria-hidden="true">
      <canvas ref={canvasRef} className="composer-atmosphere-canvas" />
    </div>
  );
}

/**
 * Lightweight seasonal/ambient atmosphere around the composer:
 * 1) Drifting particle strip + top-border snowdrift/petals above `.composer`
 * 2) Coordinated frost/blush/glow accent inside `.composer`
 * 3) Hover quick-dismiss pill (`隐藏飘雪` / `隐藏樱花` / `隐藏萤火虫`)
 */
export const ComposerAtmosphere = memo(function ComposerAtmosphere({
  styleOverride,
  preview = false,
}: ComposerAtmosphereProps) {
  const [activeStyle, setActiveStyle] = useState<ComposerAtmosphereStyle>(
    () => styleOverride ?? readAtmosphereStyle(),
  );

  useEffect(() => {
    if (styleOverride !== undefined) {
      setActiveStyle(styleOverride);
      return undefined;
    }
    setActiveStyle(readAtmosphereStyle());
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return undefined;
    const observer = new MutationObserver(() => {
      setActiveStyle(readAtmosphereStyle());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-composer-atmosphere'],
    });
    return () => observer.disconnect();
  }, [styleOverride]);

  const effectiveStyle = styleOverride ?? activeStyle;
  if (effectiveStyle === 'off') return null;

  const hideLabel = hideLabelFor(effectiveStyle);

  return (
    <>
      <AtmosphereCanvas mode={effectiveStyle} preview={preview} />
      <div className={`composer-atmosphere-surface is-${effectiveStyle}`} aria-hidden="true" />
      {!preview && (
        <button
          type="button"
          className="composer-atmosphere-dismiss"
          title={`${hideLabel}（可在「设置 → 外观」重新开启）`}
          aria-label={hideLabel}
          onClick={() => requestPreferenceUpdate('composerAtmosphere', 'off')}
        >
          <EyeOff aria-hidden="true" />
          <span>{hideLabel}</span>
        </button>
      )}
    </>
  );
});
