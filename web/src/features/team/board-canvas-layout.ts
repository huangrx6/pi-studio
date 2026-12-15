import type { BoardCanvasScene, BoardPoint, CanvasArrow, CanvasElement, CanvasPath, CanvasRect } from './board-v2.ts';

export const CANVAS: CanvasRect = { x: 0, y: 0, w: 960, h: 540 };
export function sceneCanvas(scene?: Pick<BoardCanvasScene, 'canvasSize'>): CanvasRect {
  const size = scene?.canvasSize;
  if (Array.isArray(size) && size.length === 2 && Number.isFinite(size[0]) && Number.isFinite(size[1])) {
    return { x: 0, y: 0, w: Math.max(480, size[0]), h: Math.max(320, size[1]) };
  }
  return CANVAS;
}
type AspectRatio = NonNullable<BoardCanvasScene['imageSlot']>['aspectRatio'];
type BoxShape = Extract<CanvasElement, { kind: 'box' }>['shape'];

export function imageBounds(aspect: AspectRatio | [number, number]): CanvasRect {
  const [a, b] = typeof aspect === 'string' ? aspect.split(':').map(Number) : aspect;
  const scale = Math.min(CANVAS.w / a, CANVAS.h / b);
  const w = a * scale, h = b * scale;
  return { x: (CANVAS.w - w) / 2, y: (CANVAS.h - h) / 2, w, h };
}

function point([x, y]: BoardPoint, area: CanvasRect): BoardPoint {
  return [area.x + x * area.w, area.y + y * area.h];
}

export function canvasBounds(rect: CanvasRect, area = CANVAS): CanvasRect {
  const [x, y] = point([rect.x, rect.y], area);
  return { x, y, w: rect.w * area.w, h: rect.h * area.h };
}

export function boxShape(shape: BoxShape, w: number, h: number) {
  const r = shape === 'rect' ? 0 : Math.min(w / 2, h / 2, shape === 'pill' ? h / 2 : 15);
  if (shape === 'diamond') {
    return { d: `M${w / 2} 0L${w} ${h / 2}L${w / 2} ${h}L0 ${h / 2}Z` };
  }
  if (shape === 'cylinder') {
    const lip = Math.min(h * .18, w * .18, 17);
    const d = `M0 ${lip}C0 ${-lip / 3} ${w} ${-lip / 3} ${w} ${lip}`
      + `V${h - lip}C${w} ${h + lip / 3} 0 ${h + lip / 3} 0 ${h - lip}Z`;
    return { d, rim: `M0 ${lip}C0 ${lip * 7 / 3} ${w} ${lip * 7 / 3} ${w} ${lip}`, lip };
  }
  return { d: r === 0 ? `M0 0H${w}V${h}H0Z` : `M${r} 0H${w - r}Q${w} 0 ${w} ${r}V${h - r}`
    + `Q${w} ${h} ${w - r} ${h}H${r}Q0 ${h} 0 ${h - r}V${r}Q0 0 ${r} 0Z` };
}

export function ellipsePath(w: number, h: number) {
  const rx = w / 2, ry = h / 2;
  return `M0 ${ry}A${rx} ${ry} 0 1 1 ${w} ${ry}A${rx} ${ry} 0 1 1 0 ${ry}Z`;
}

// Convert validated points to locally generated path commands. Smooth paths
// pass through their knots. Explicit cubic segments retain the given handles.
export function canvasPath(element: CanvasPath, area = CANVAS) {
  const points = element.points.map(p => point(p, area));
  const n = points.length;
  const d = ['M' + points[0]];
  if (element.curve === 'bezier') {
    for (let i = 1; i + 2 < n; i += 3) d.push('C' + points[i], String(points[i + 1]), String(points[i + 2]));
  } else if (element.curve === 'smooth' && n > 2) {
    const at = (i: number) => points[element.closed ? (n + i) % n : Math.max(0, Math.min(n - 1, i))];
    const handle = (i: number, sign: number) => at(i).map((v, axis) => Math.min(axis ? area.h : area.w,
      Math.max(0, v + sign * (at(i + 1)[axis] - at(i - 1)[axis]) / 6)));
    for (let i = 1; i < n + Number(Boolean(element.closed)); i++) {
      d.push('C' + handle(i - 1, 1), String(handle(i, -1)), String(at(i)));
    }
  } else {
    for (const p of points.slice(1)) d.push('L' + p);
  }
  if (element.closed) d.push('Z');
  return d.join(' ');
}

export const ARROW_FONT_SIZE = 14;
const lineHeight = 1.18;
export function canvasArrow(arrow: CanvasArrow, area = CANVAS, measure = textUnits) {
  const from = point(arrow.from, area);
  const to = point(arrow.to, area);
  const via = arrow.via && point(arrow.via, area);
  const route = arrow.route?.map(p => point(p, area)) || [];
  const last = via || route.at(-1);
  const tangent = last && (last[0] !== to[0] || last[1] !== to[1]) ? last : from;
  const halfway = (a: BoardPoint, b: BoardPoint): BoardPoint => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let d = 'M' + from;
  if (route.length) {
    route.forEach((p, i) => { d += 'Q' + p + ' ' + (route[i + 1] ? halfway(p, route[i + 1]) : to); });
  } else d += (via ? 'Q' + via + ' ' : 'L') + to;
  const control = via || route[0];
  const mid = Math.floor(route.length / 2);
  const middle = arrow.labelAt ? point(arrow.labelAt, area)
    : route.length > 1 ? (route.length % 2 ? route[mid] : halfway(route[mid - 1], route[mid]))
    : control ? halfway(halfway(from, to), control) : halfway(from, to);
  const segStart = route.length > 1
    ? halfway(route[route.length - 2], route[route.length - 1])
    : from;
  const armOut = last ? Math.hypot(to[0] - last[0], to[1] - last[1]) : 0;
  const armIn = last ? Math.hypot(last[0] - segStart[0], last[1] - segStart[1]) : 0;
  let angle: number;
  if (last && armOut > 0 && armOut < 96 && armIn > armOut * 1.5) {
    // When a quadratic curve's final control arm is much shorter than the
    // incoming span (e.g. cached Dagre elbows), align the arrowhead along the
    // chord from ~13px back on the curve to `to` so its tail sits on the stroke.
    const evalQ = (t: number): BoardPoint => {
      const mt = 1 - t;
      return [
        mt * mt * segStart[0] + 2 * mt * t * last[0] + t * t * to[0],
        mt * mt * segStart[1] + 2 * mt * t * last[1] + t * t * to[1],
      ];
    };
    const targetDist = Math.min(13, Math.hypot(to[0] - segStart[0], to[1] - segStart[1]) * 0.45);
    let lo = 0, hi = 1;
    for (let iter = 0; iter < 12; iter++) {
      const midT = (lo + hi) / 2;
      const p = evalQ(midT);
      if (Math.hypot(to[0] - p[0], to[1] - p[1]) > targetDist) lo = midT;
      else hi = midT;
    }
    const tail = evalQ((lo + hi) / 2);
    angle = Math.atan2(to[1] - tail[1], to[0] - tail[0]) * 180 / Math.PI;
  } else {
    angle = Math.atan2(to[1] - tangent[1], to[0] - tangent[0]) * 180 / Math.PI;
  }
  // When the gap is too small, keep the label beside the line so that the
  // direction and both endpoints are still visible.
  const label = arrow.label || '';
  const natural = measure(label) * ARROW_FONT_SIZE;
  const span = Math.abs(to[0] - from[0]);
  const available = Math.max(arrow.labelAt && arrow.fromId ? 160 : 0, span - 36, Math.sqrt(natural * ARROW_FONT_SIZE * 5));
  const w = Math.min(area.w, Math.ceil(Math.min(natural, available)) + 16);
  const lines = wrapText(label, Math.max(1, (w - 12) / ARROW_FONT_SIZE), measure);
  const h = Math.min(area.h, Math.ceil(Math.max(1, lines.length) * ARROW_FONT_SIZE * lineHeight) + 8);
  let x = middle[0] - w / 2, y = middle[1] - h / 2;
  const nearEnd = ([px, py]: BoardPoint) => Math.abs(middle[0] - px) < w / 2 + 18
    && Math.abs(middle[1] - py) < h / 2 + 18;
  if (!(arrow.labelAt && arrow.fromId) && (nearEnd(to) || nearEnd(from))) {
    if (Math.abs(to[0] - from[0]) >= Math.abs(to[1] - from[1])) {
      y = middle[1] - h - 10 >= area.y ? middle[1] - h - 10 : middle[1] + 10;
    } else {
      x = middle[0] + w + 10 <= area.x + area.w ? middle[0] + 10 : middle[0] - w - 10;
    }
  }
  x = Math.max(area.x, Math.min(area.x + area.w - w, x));
  y = Math.max(area.y, Math.min(area.y + area.h - h, y));
  return { d, to, middle, angle, label: { x, y, w, h } };
}

// Score label positions against the other contents of this particular
// drawing. Leave the provider's objects, image coordinates and path intact.
export function layoutArrows(elements: CanvasElement[], area = CANVAS, measure = textUnits) {
  const result = new Map<string, ReturnType<typeof canvasArrow>>();
  const occupied: CanvasRect[] = [];
  for (const el of elements) {
    if ('x' in el) {
      const r = canvasBounds(el, area);
      if (el.kind === 'zone') {
        if (el.sideLabelWidth) r.w *= el.sideLabelWidth;
        else r.h = Math.min(r.h, 38);
      }
      occupied.push(r);
    } else if (el.kind === 'ellipse' && el.label) {
      occupied.push(canvasBounds({ x: el.cx - el.rx, y: el.cy - el.ry, w: el.rx * 2, h: el.ry * 2 }, area));
    } else if (el.kind === 'arrow') {
      const geometry = canvasArrow(el, area, measure);
      result.set(el.id, geometry);
      for (const [x, y] of [point(el.from, area), geometry.to]) occupied.push({ x: x - 10, y: y - 10, w: 20, h: 20 });
    }
  }
  function penalty({ x, y, w, h }: CanvasRect) {
    let overlap = 0;
    for (const b of occupied) {
      const dx = Math.min(x + w, b.x + b.w + 4) - Math.max(x, b.x - 4);
      const dy = Math.min(y + h, b.y + b.h + 4) - Math.max(y, b.y - 4);
      if (dx > 0 && dy > 0) overlap += dx * dy;
    }
    return overlap;
  }
  for (const el of elements) {
    if (el.kind !== 'arrow' || !el.label) continue;
    const geometry = result.get(el.id)!;
    let best = geometry.label;
    let score = penalty(best);
    if (score && !el.labelAt) {
      const { w, h } = best;
      const [cx, cy] = geometry.middle;
      const [ax, ay] = point(el.from, area), [bx, by] = geometry.to;
      const horizontal = Math.abs(ax - bx) >= Math.abs(ay - by);
      for (const offset of [0, -.18, .18]) {
        for (const side of [0, -1, 1]) {
          const dx = (bx - ax) * offset + (horizontal ? 0 : side * (w / 2 + 10));
          const dy = (by - ay) * offset + (horizontal ? side * (h / 2 + 9) : 0);
          const x = Math.max(area.x, Math.min(area.x + area.w - w, cx + dx - w / 2));
          const y = Math.max(area.y, Math.min(area.y + area.h - h, cy + dy - h / 2));
          const option = { x, y, w, h };
          const cost = penalty(option) + Math.hypot(dx, dy) * .1;
          if (cost < score) { score = cost; best = option; }
        }
      }
    }
    geometry.label = best;
    occupied.push(best);
  }
  return result;
}

const words = new Intl.Segmenter(undefined, { granularity: 'word' });
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const characters = (s: string) => Array.from(graphemes.segment(s), part => part.segment);

// Before font measurement is available (including non-browser rendering),
// reserve one em per grapheme, with a narrower estimate for Latin text.
export function textUnits(text: string): number {
  return characters(text).reduce((sum, char) => sum + (/^[\x20-\x7e]$/.test(char) ? .6 : 1), 0);
}

function wrapText(text: string, width: number, measure: typeof textUnits) {
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    let current = '';
    function put(word: string) {
      if (current && measure(current + word) > width) {
        lines.push(current.trimEnd());
        current = '';
      }
      if (current || word.trim()) current += word;
    }
    for (const { segment } of words.segment(line)) {
      if (measure(segment) <= width) put(segment);
      else characters(segment).forEach(put);
    }
    if (current) lines.push(current.trimEnd());
  }
  return lines;
}

export function fitCanvasText(text: string, width: number, height: number, preferred: number, measure = textUnits) {
  if (!(width >= 1 && height >= 1 && Number.isFinite(preferred))) return { lines: [], size: 1, leading: 1 };
  const max = Math.max(1, Math.floor(Math.min(preferred, height / lineHeight, width)));
  const min = Math.min(max, 11);
  for (let size = max; ; size--) {
    const leading = size * lineHeight;
    const limit = Math.max(1, width / size);
    const rows = Math.max(1, Math.floor(height / leading));
    const lines = wrapText(text, limit, measure);
    if (lines.length <= rows) return { lines, size, leading };
    if (size === min) {
      const tail = characters(lines[rows - 1]);
      while (tail.length && measure(tail.join('') + '…') > limit) tail.pop();
      lines[rows - 1] = tail.join('').trimEnd() + '…';
      return { lines: lines.slice(0, rows), size, leading };
    }
  }
}
