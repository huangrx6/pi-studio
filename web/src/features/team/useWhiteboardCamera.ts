import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { zoomAt, type Camera } from './whiteboard';

const top = 24;
// Reserve symmetric horizontal clearance for the left tool rail (.wb-tools),
// block grip/pin gutter (-34px), and right zoom/history dock (.wb-view-dock).
const edge = (width: number) => (width < 620 ? 64 : 84);

export function useWhiteboardCamera(lockedWidth?: number, resetKey?: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useState<Camera>({ x: 0, y: top, zoom: 1 });
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = ref.current!;
    if (node.clientWidth) setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => {
      if (node.clientWidth) setWidth(node.clientWidth);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const pageWidth = lockedWidth ?? pageWidthFor(width);
  function home() {
    const available = Math.max(120, width - 2 * edge(width));
    const zoom = Math.max(.12, Math.min(1, available / pageWidth));
    setCamera({ x: (width - pageWidth * zoom) / 2, y: top, zoom });
  }
  useLayoutEffect(() => { if (width) home(); }, [width, pageWidth, resetKey]);

  function fit() {
    const node = ref.current!;
    const box = node.getBoundingClientRect();
    const bounds = [...node.querySelectorAll<HTMLElement>('.wb-page, [data-wb-id], [data-wb-block]')]
      .map(el => el.getBoundingClientRect());
    const left = Math.min(...bounds.map(r => r.left));
    const right = Math.max(...bounds.map(r => r.right));
    const first = Math.min(...bounds.map(r => r.top));
    const last = Math.max(...bounds.map(r => r.bottom));
    const availableW = Math.max(120, width - 2 * edge(width));
    const availableH = Math.max(120, box.height - top - 28);
    const ratio = Math.min(availableW / Math.max(1, right - left), availableH / Math.max(1, last - first));
    const zoom = Math.max(.12, Math.min(1.5, ratio * camera.zoom));
    setCamera({ zoom,
      x: width / 2 - ((left + right) / 2 - box.left - camera.x) * zoom / camera.zoom,
      y: top - (first - box.top - camera.y) * zoom / camera.zoom });
  }

  function zoomBy(ratio: number) {
    setCamera(c => zoomAt(c, [width / 2, ref.current!.clientHeight / 2], ratio));
  }

  useEffect(() => {
    const node = ref.current!;
    function wheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey) {
        const rect = node.getBoundingClientRect();
        setCamera(c => zoomAt(c, [e.clientX - rect.left, e.clientY - rect.top], Math.exp(-e.deltaY * .008)));
      } else {
        // Let tables, code and long diagrams consume their own scroll first.
        for (let el = e.target as HTMLElement; el && el !== node; el = el.parentElement!) {
          const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
          const style = getComputedStyle(el);
          if (!['scroll', 'auto'].includes(horizontal ? style.overflowX : style.overflowY)) continue;
          const value = horizontal ? el.scrollLeft : el.scrollTop;
          const max = horizontal ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
          if ((horizontal ? e.deltaX : e.deltaY) < 0 ? value > 0 : value < max - 1) return;
        }
        const factor = e.deltaMode ? 16 : 1;
        setCamera(c => ({ ...c, x: c.x - factor * e.deltaX, y: c.y - factor * e.deltaY }));
      }
      e.preventDefault();
      e.stopPropagation();
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, []);

  function reveal(el: HTMLElement) {
    const area = ref.current!.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    const hGap = edge(width);
    const vGap = 16;
    const dx = rect.left < area.left + hGap ? area.left + hGap - rect.left
      : rect.right > area.right - hGap ? area.right - hGap - rect.right : 0;
    const dy = rect.top < area.top + top ? area.top + top - rect.top
      : rect.bottom > area.bottom - vGap ? Math.max(area.top + top - rect.top, area.bottom - vGap - rect.bottom) : 0;
    if (dx || dy) setCamera(c => ({ ...c, x: c.x + dx, y: c.y + dy }));
  }
  return { ref, width, pageWidth, camera, setCamera, zoomBy, home, fit, reveal };
}

export function pageWidthFor(width: number) {
  return Math.round(Math.min(1400, Math.max(260, width - 2 * edge(width))));
}
