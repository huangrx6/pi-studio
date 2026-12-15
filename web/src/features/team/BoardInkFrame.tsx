import { useLayoutEffect, useRef } from 'react';
import rough from 'roughjs';
import { useBoardStyle } from './BoardStyle';

function roundedRectPath(x: number, y: number, w: number, h: number, radius: number): string {
  const r = Math.min(radius, w / 2, h / 2);
  return [
    `M ${x + r} ${y}`,
    `H ${x + w - r}`,
    `Q ${x + w} ${y} ${x + w} ${y + r}`,
    `V ${y + h - r}`,
    `Q ${x + w} ${y + h} ${x + w - r} ${y + h}`,
    `H ${x + r}`,
    `Q ${x} ${y + h} ${x} ${y + h - r}`,
    `V ${y + r}`,
    `Q ${x} ${y} ${x + r} ${y}`,
    'Z',
  ].join(' ');
}

// Use the block's logical size. Measuring a transformed client rect would redraw
// the pencil outline every time the whiteboard zooms.
export function BoardInkFrame({ seed = 7 }: { seed?: number }) {
  const ref = useRef<SVGSVGElement>(null);
  const sketch = useBoardStyle()?.style !== 'poster';
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const host = svg.parentElement!;
    const canvas = rough.svg(svg);
    const paint = () => {
      const w = host.offsetWidth, h = host.offsetHeight;
      if (w < 8 || h < 8) return;
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      svg.replaceChildren(canvas.path(roundedRectPath(1.5, 1.5, w - 3, h - 3, 12), {
        stroke: 'currentColor',
        strokeWidth: 1.25,
        roughness: 0.65,
        bowing: 0.4,
        seed,
      }));
    };
    const observer = new ResizeObserver(paint);
    observer.observe(host);
    paint();
    return () => observer.disconnect();
  }, [sketch, seed]);
  return sketch ? <svg className="oui-ink-frame" ref={ref} aria-hidden="true" /> : null;
}
