import { ARROW_FONT_SIZE, sceneCanvas, textUnits } from './board-canvas-layout.ts';
import { layoutFlowScene } from './board-flow-layout.ts';
import type { BoardCanvasScene, BoardPoint, CanvasArrow, CanvasElement, CanvasRect } from './board-v2.ts';

import { cardHeight, cx, cy, rowsOf, sum, type Block, type Row } from './board-card-metrics.ts';

type Edge = { arrow: CanvasArrow; a: Block; b: Block; horizontal: boolean; reverse: boolean };

function ports(a: CanvasRect, b: CanvasRect, horizontal: boolean, inset = 0): [BoardPoint, BoardPoint] {
  return horizontal
    ? [[a.x + a.w + inset, cy(a)], [b.x - inset, cy(b)]]
    : [[cx(a), a.y + a.h + inset], [cx(b), b.y - inset]];
}

// Only move links we can associate with adjacent cards. A legacy link can
// have both endpoints on the same seam after the boxes were widened.
function matchEdge(arrow: CanvasArrow, pairs: Omit<Edge, 'arrow' | 'reverse'>[], world: CanvasRect): Edge | undefined {
  let best: Edge | undefined;
  let score = Infinity;
  const distance = (p: BoardPoint, q: BoardPoint) => Math.hypot((p[0] - q[0]) * world.w, (p[1] - q[1]) * world.h);
  for (const pair of pairs) {
    const { a, b, horizontal } = pair;
    const [p, q] = ports(a, b, horizontal);
    const forward = distance(arrow.from, p) + distance(arrow.to, q);
    const backward = distance(arrow.from, q) + distance(arrow.to, p);
    const cost = Math.min(forward, backward);
    if (cost >= score || cost > Math.max(64, distance(p, q) * .6)) continue;
    score = cost;
    best = { arrow, ...pair, reverse: backward + 2 < forward };
  }
  return best;
}

/** Reflow crowded, row-based infographics in logical pixels. The input is the
 * validated, possibly cached scene. Keep its ids, reading order and data intact. */
export function layoutCardScene(scene: BoardCanvasScene): BoardCanvasScene {
  if (scene.imageSlot) return scene;
  const flow = layoutFlowScene(scene);
  if (flow) return flow;
  const blocks: Block[] = [], arrows: CanvasArrow[] = [];
  for (const el of scene.elements) {
    if (el.kind === 'arrow' && !el.route?.length) arrows.push(el);
    else if ((el.kind === 'box' && ['rounded', 'rect', 'pill'].includes(el.shape))
      || (el.kind === 'zone' && !el.sideLabelWidth) || el.kind === 'text'
      || (el.kind === 'callout' && el.style === 'highlight')) blocks.push(el);
    else return scene; // Geometry, routed graphs and image overlays need their original coordinates.
  }
  const boxes = blocks.filter(b => b.kind === 'box');
  if (boxes.length < 2) return scene;
  const world = sceneCanvas(scene);
  const zones = blocks.filter(b => b.kind === 'zone');
  const children = new Map<Block, Block[]>(zones.map(z => [z, []]));
  const roots: Block[] = [];
  let crowded = false;
  for (const b of blocks) {
    const owner = zones.find(z => z !== b && cx(b) > z.x && cx(b) < z.x + z.w && cy(b) > z.y && cy(b) < z.y + z.h);
    if (!owner) roots.push(b);
    else {
      if (b.kind !== 'box') return scene;
      children.get(owner)!.push(b);
      if ((b.y - owner.y) * world.h < 42 || b.y + b.h > owner.y + owner.h) crowded = true;
    }
  }
  const groups = new Map<Block, Row[]>();
  const pairs: Omit<Edge, 'arrow' | 'reverse'>[] = [];
  function inspect(rows: Row[]) {
    rows.forEach((row, i) => row.forEach((b, j) => {
      const left = row[j - 1];
      if (left) {
        if ((b.x - left.x - left.w) * world.w < 12) crowded = true;
        if (left.kind === 'box' && b.kind === 'box') pairs.push({ a: left, b, horizontal: true });
      }
      for (const a of rows[i - 1] || []) {
        if (Math.min(a.x + a.w, b.x + b.w) <= Math.max(a.x, b.x)) continue;
        if ((b.y - a.y - a.h) * world.h < 10 && b.kind === 'box' && a.kind === 'box') crowded = true;
        if (a.kind === 'box' && b.kind === 'box' && Math.abs(cx(a) - cx(b)) < Math.min(a.w, b.w) / 2)
          pairs.push({ a, b, horizontal: false });
      }
    }));
  }
  for (const [zone, members] of children) {
    if (!members.length) return scene;
    const rows = rowsOf(members);
    groups.set(zone, rows);
    inspect(rows);
  }
  const rows = rowsOf(roots);
  inspect(rows);
  const links: Edge[] = [];
  const gap = (e: Edge) => e.horizontal
    ? Math.ceil(textUnits(e.arrow.label || '') * ARROW_FONT_SIZE) + 72 : e.arrow.label ? 80 : 52;
  for (const arrow of arrows) {
    const edge = matchEdge(arrow, pairs, world);
    if (!edge || links.some(e => e.a === edge.a && e.b === edge.b)) return scene;
    links.push(edge);
    const { a, b, horizontal } = edge;
    if ((horizontal ? (b.x - a.x - a.w) * world.w : (b.y - a.y - a.h) * world.h) < gap(edge) - .5) crowded = true;
  }
  if (!crowded) return scene;

  const gutter = (a: Block, b: Block) => {
    const edge = links.find(e => e.a === a && e.b === b);
    return edge ? gap(edge) : 24;
  };
  const minWidth = (b: Block): number => {
    if (b.kind === 'zone') return Math.max(...groups.get(b)!.map(rowWidth)) + 36;
    if (b.kind !== 'box') return 240;
    const copy = Math.max(textUnits(b.label) * 19, textUnits(b.detail || '') * 8);
    return Math.max(180, Math.min(316, Math.ceil((copy + (b.icon ? 52 : 8)) / .88)));
  };
  function rowWidth(row: Row): number {
    return sum(row.map((b, j) => minWidth(b) + (j ? gutter(row[j - 1], b) : 0)));
  }

  const frames = new Map<Block, CanvasRect>();
  function place(stack: Row[], x: number, y: number, width: number, inner = false) {
    for (const [i, row] of stack.entries()) {
      if (i) {
        const prev = stack[i - 1];
        const connections = links.filter(e => !e.horizontal && prev.includes(e.a) && row.includes(e.b));
        y += Math.max(inner ? 16 : prev[0].kind === 'text' ? 10 : 24, ...connections.map(gap));
      }
      const spare = Math.max(0, width - rowWidth(row));
      const equal = (width - sum(row.slice(1).map((b, j) => gutter(row[j], b)))) / row.length;
      const balanced = row.every(b => minWidth(b) <= equal);
      let left = x, height = 0;
      for (const [j, b] of row.entries()) {
        if (j) left += gutter(row[j - 1], b);
        const w = balanced ? equal : minWidth(b) + spare / row.length;
        const h = b.kind === 'zone'
          ? place(groups.get(b)!, left + 18, y + 50, w - 36, true) + 18 - y
          : cardHeight(b, w);
        frames.set(b, { x: left, y, w, h });
        left += w;
        height = Math.max(height, h);
      }
      for (const b of row) frames.get(b)!.h = height;
      y += height;
    }
    return y;
  }
  const w = Math.max(world.w, Math.max(...rows.map(rowWidth)) + 56);
  const contentH = place(rows, 28, 24, w - 56) + 24;
  const h = Math.max(320, contentH);
  const top = (h - contentH) / 2;
  const positioned = new Map<string, CanvasElement>();
  for (const [b, r] of frames) {
    positioned.set(b.id, { ...b, x: r.x / w, y: (r.y + top) / h, w: r.w / w, h: r.h / h });
  }
  for (const { a, b, arrow, horizontal, reverse } of links) {
    const [p, q] = ports(frames.get(a)!, frames.get(b)!, horizontal, 5);
    const normalize = ([x, y]: BoardPoint): BoardPoint => [x / w, (y + top) / h];
    const link = { ...arrow, from: normalize(reverse ? q : p), to: normalize(reverse ? p : q) };
    delete link.via;
    delete link.labelAt;
    positioned.set(arrow.id, link);
  }
  return { ...scene, canvasSize: [w, h], elements: scene.elements.map(e => positioned.get(e.id)!) };
}
