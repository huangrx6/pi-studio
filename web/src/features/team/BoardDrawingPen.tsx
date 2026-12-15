import { useLayoutEffect, useRef } from 'react';
import type { BoardCanvasScene, CanvasElement } from './board-v2';

function signature(el: CanvasElement) {
  if (el.kind === 'box') return el.label + '\n' + (el.detail || '');
  if (el.kind === 'text' || el.kind === 'callout') return el.text;
  if (el.kind === 'arrow') return el.label || el.id;
  return el.id;
}

// Follow the path in its own SVG coordinate system. Using a sibling HTML
// overlay keeps the nib legible even on a very large logical canvas.
export function BoardDrawingPen({ scene }: { scene?: BoardCanvasScene }) {
  const pen = useRef<HTMLSpanElement>(null);
  const seen = useRef(new Map<string, string>());
  const active = useRef('');
  const started = useRef(0);
  const elements = scene?.elements;
  useLayoutEffect(() => {
    const marker = pen.current;
    const host = marker?.parentElement;
    if (!marker || !host) return;
    const changes = elements?.filter(el => seen.current.get(el.id) !== signature(el)) || [];
    seen.current = new Map(elements?.map(el => [el.id, signature(el)]));
    const next = changes.filter(el => el.kind !== 'zone').at(-1) || changes.at(-1);
    const id = next?.id || active.current;
    active.current = id;
    const group = Array.from(host.querySelectorAll<SVGGElement>('.bcv-el')).find(el => el.dataset.sceneElement === id);
    const path = group?.querySelector<SVGGeometryElement>('.bcv-ink')
      ?? group?.querySelector<SVGGeometryElement>('.bcv-shape, .bcv-highlight-card, .bcv-zone')
      ?? (!group ? host.querySelector<SVGPathElement>('.turn-first-stroke') : null);
    const target = path || group;
    const svg = target?.ownerSVGElement;
    if (!target || !svg) return;
    const reduced = document.documentElement.dataset.reducedMotion === 'true'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const length = path?.getTotalLength() || 0;
    const box = target.getBBox();
    // Prose and tool updates may resend the same scene mid-stroke. Continue
    // from the actual SVG stroke animation, or its prior start time for text.
    const animation = path?.getAnimations().find(a => a instanceof CSSAnimation &&
      (a.animationName === 'bcv-stroke-draw' || a.animationName === 'turn-ink') && a.playState !== 'finished');
    const now = performance.now();
    if (next || !started.current) started.current = now;
    let frame = 0;
    const draw = (now: number) => {
      const progress = animation?.effect?.getComputedTiming().progress;
      const t = reduced ? 1 : progress ?? Math.min(1, Math.max(0, (now - started.current) / (group ? 340 : 1250)));
      const point = path && length ? path.getPointAtLength(length * t)
        : new DOMPoint(box.x + box.width * t, box.y + box.height);
      const transform = target.getScreenCTM();
      const rect = host.getBoundingClientRect();
      if (transform && rect.width && rect.height) {
        const tip = point.matrixTransform(transform);
        marker.style.left = (100 * (tip.x - rect.left) / rect.width) + '%';
        marker.style.top = (100 * (tip.y - rect.top) / rect.height) + '%';
      }
      if (t < 1) frame = requestAnimationFrame(draw);
    };
    draw(now);
    return () => cancelAnimationFrame(frame);
  }, [elements]);

  return <span className="turn-drawing-pen" aria-hidden="true" ref={pen}>
    <svg width="36" height="36" viewBox="0 0 36 36">
      <path d="M3 33 6 22 24 4Q27 1 30 4L32 6Q35 9 32 12L14 30Z" stroke="var(--surface)" strokeWidth="3" fill="var(--accent)" strokeLinejoin="round" />
      <path d="m6 22 8 8-11 3z" fill="var(--surface)" stroke="var(--accent)" strokeLinejoin="round" />
      <path d="m5 28 3 3-5 2z" fill="var(--accent)" />
      <path d="m22 7 7 7M10 22l11-11" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  </span>;
}

export function EmptyDrawing({ busy, label }: { busy: boolean; label: string }) {
  return <div className="turn-blank" role="img" aria-label={label}>
    <svg width="160" height="64" viewBox="0 0 160 64" aria-hidden="true">
      <path className="turn-first-stroke" d="M14 43 Q56 39 70 24 C94 -1 32 58 62 47 S112 20 99 36 S107 36 144 32"
        fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" pathLength="1" />
    </svg>
    {busy && <BoardDrawingPen />}
  </div>;
}
