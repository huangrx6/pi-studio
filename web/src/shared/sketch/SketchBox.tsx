import { useEffect, useRef, useState, type ReactNode } from 'react';
import rough from 'roughjs';
import { useCanvasStyle } from './useCanvasStyle';
import './sketch.css';

export type SketchBoxVariant = 'default' | 'adopted' | 'rejected' | 'gate' | 'sticky';

const STROKE_VAR_BY_VARIANT: Record<SketchBoxVariant, string> = {
  default: '--sketch-ink',
  adopted: '--sketch-adopt-border',
  rejected: '--sketch-ink-muted',
  gate: '--sketch-gate-border',
  sticky: '--sketch-sticky-border',
};

function resolveCssColor(varName: string): string {
  if (typeof window === 'undefined') return 'currentColor';
  const value = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  return value || 'currentColor';
}

function resolveCssRadius(varName: string, fallback: number): number {
  if (typeof window === 'undefined') return fallback;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Dual-style container:
 * - In `sketch` mode: renders a crisp Rough.js hand-drawn SVG border frame over clean DOM content.
 * - In `minimal` mode: renders a pure 1px hairline CSS border with zero SVG overhead.
 */
export function SketchBox({
  variant = 'default',
  seed = 17,
  className = '',
  children,
}: {
  variant?: SketchBoxVariant;
  seed?: number;
  className?: string;
  children: ReactNode;
}) {
  const canvasStyle = useCanvasStyle();
  const rootRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [themeTick, setThemeTick] = useState(0);

  useEffect(() => {
    if (canvasStyle !== 'sketch' || !rootRef.current || typeof ResizeObserver === 'undefined') return undefined;
    const el = rootRef.current;
    const update = () => {
      // Use untransformed dimensions inside a zoomable board.
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [canvasStyle]);

  useEffect(() => {
    if (canvasStyle !== 'sketch' || typeof document === 'undefined') return undefined;
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-palette', 'style'],
    });
    return () => observer.disconnect();
  }, [canvasStyle]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || canvasStyle !== 'sketch' || size.w < 4 || size.h < 4) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const rc = rough.svg(svg);
    const stroke = resolveCssColor(STROKE_VAR_BY_VARIANT[variant]);
    const isDashed = variant === 'rejected';
    const inset = 2;
    const w = Math.max(4, size.w - inset * 2);
    const h = Math.max(4, size.h - inset * 2);
    const r = Math.min(resolveCssRadius('--radius-card', 10), w / 4, h / 4);
    const path = [
      `M ${inset + r} ${inset}`,
      `L ${inset + w - r} ${inset}`,
      `Q ${inset + w} ${inset} ${inset + w} ${inset + r}`,
      `L ${inset + w} ${inset + h - r}`,
      `Q ${inset + w} ${inset + h} ${inset + w - r} ${inset + h}`,
      `L ${inset + r} ${inset + h}`,
      `Q ${inset} ${inset + h} ${inset} ${inset + h - r}`,
      `L ${inset} ${inset + r}`,
      `Q ${inset} ${inset} ${inset + r} ${inset}`,
      'Z',
    ].join(' ');
    const node = rc.path(path, {
      seed,
      roughness: variant === 'sticky' ? 0.95 : 0.62,
      bowing: 0.6,
      disableMultiStroke: true,
      stroke,
      strokeWidth: variant === 'adopted' || variant === 'gate' ? 1.35 : 1.05,
      ...(isDashed ? { strokeLineDash: [6, 5] } : {}),
    });
    if (variant === 'default') {
      node.setAttribute('opacity', '0.38');
    }
    svg.appendChild(node);
  }, [canvasStyle, seed, size.h, size.w, themeTick, variant]);

  return (
    <div
      ref={rootRef}
      className={`sketch-box is-${variant}${canvasStyle === 'sketch' ? ' is-sketch' : ' is-minimal'} ${className}`.trim()}
    >
      {canvasStyle === 'sketch' && size.w > 0 && size.h > 0 && (
        <svg
          ref={svgRef}
          className="sketch-box-frame"
          width={size.w}
          height={size.h}
          viewBox={`0 0 ${size.w} ${size.h}`}
          aria-hidden="true"
        />
      )}
      <div className="sketch-box-content">{children}</div>
    </div>
  );
}
