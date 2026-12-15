import { ARROW_FONT_SIZE, sceneCanvas, textUnits } from './board-canvas-layout.ts';
import { cardHeight, cx, cy, rowsOf, sum, type Block } from './board-card-metrics.ts';
import type { BoardCanvasScene, BoardPoint, CanvasArrow, CanvasElement, CanvasRect } from './board-v2.ts';

type Box = Extract<Block, { kind: 'box' }>;
type Zone = Extract<Block, { kind: 'zone' }>;
type Line = { note?: Block; boxes: Box[]; zone?: Zone; gaps: number[]; below: number };
type Lane = { lines: Line[]; width: number; rail: number; x: number };
type Slot = { box: Box; lane: Lane; line: Line; row: number; col: number };
type Edge = { arrow: CanvasArrow; a: Slot; b: Slot; rail?: number; track?: number };
const right = (r: CanvasRect) => r.x + r.w;
const bottom = (r: CanvasRect) => r.y + r.h;
const pad = 22;

// Old canvases have only ports. Don't guess a connection on an ambiguous
// boundary or move an independent annotation along with an unrelated box.
function legacyPort(boxes: Box[], [x, y]: BoardPoint, world: CanvasRect) {
  const candidates = boxes.map(box => {
    const dx = Math.max(box.x - x, x - right(box), 0) * world.w;
    const dy = Math.max(box.y - y, y - bottom(box), 0) * world.h;
    return { box, distance: Math.hypot(dx, dy) };
  }).sort((a, b) => a.distance - b.distance);
  if (candidates.length < 2 || candidates[0].distance > 22 || candidates[1].distance - candidates[0].distance < .5) return;
  return candidates[0].box.id;
}

// Split only across a continuous empty strip. A pair of components side by
// side at the bottom of a stack still belongs to the same stack.
function columns(boxes: Box[]) {
  const sorted = boxes.slice().sort((a, b) => a.x - b.x);
  let end = 0, split = 0, gap = .01;
  sorted.forEach((box, i) => {
    if (i >= 2 && sorted.length - i >= 2 && box.x - end > gap) {
      gap = box.x - end;
      split = i;
    }
    end = Math.max(end, right(box));
  });
  return split ? [sorted.slice(0, split), sorted.slice(split)] : [sorted];
}

function wrap(boxes: Box[], zone?: Zone): Line[] {
  const lines: Line[] = [];
  for (const row of rowsOf(boxes)) {
    // Balance the last two rows, then alternate direction to keep a chain's
    // last and first nodes on the same side of the bend.
    let count = Math.ceil(row.length / 3);
    for (let i = 0; count; i++, count--) {
      const part = row.splice(0, Math.ceil(row.length / count));
      lines.push({ boxes: i % 2 ? part.reverse() : part, zone,
        gaps: part.map((_, j) => j ? 28 : 0), below: 0 });
    }
  }
  return lines;
}

function cardWidth(box: Box) {
  const copy = Math.max(textUnits(box.label) * 20, textUnits(box.detail || '') * 8);
  return Math.max(254, Math.min(332, Math.ceil((copy + (box.icon ? 54 : 10)) / .88)));
}

function reserve(edge: Edge) {
  const { a, b, arrow } = edge;
  const label = Math.ceil(textUnits(arrow.label || '') * ARROW_FONT_SIZE);
  if (a.lane !== b.lane) return;
  if (a.line === b.line && Math.abs(a.col - b.col) === 1) {
    const j = Math.max(a.col, b.col);
    if (a.line.gaps[j] === 28) {
      a.line.gaps[j] = label + 74;
      return;
    }
  }
  if (a.line === b.line) {
    edge.track = a.line.below + 34;
    a.line.below += 62;
  } else if (Math.abs(a.row - b.row) > 1) {
    const width = Math.max(60, label + 48);
    edge.rail = a.lane.rail + width / 2;
    a.lane.rail += width;
  } else {
    const line = a.row < b.row ? a.line : b.line;
    edge.track = line.below + 36;
    line.below += 72;
  }
}

// Use pairs of points around each corner so the existing quadratic SVG
// renderer rounds just the elbows, never a sweep through intervening cards.
function elbows(points: BoardPoint[]) {
  const route: BoardPoint[] = [];
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const toward = ([u, v]: BoardPoint): BoardPoint => {
      const f = Math.min(.5, 12 / (Math.hypot(u - x, v - y) || 1));
      return [x + (u - x) * f, y + (v - y) * f];
    };
    route.push(toward(points[i - 1]), points[i], toward(points[i + 1]));
  }
  return route;
}

// Spread fan-in / fan-out ports in destination order. Otherwise the next
// edge can trace straight through the previous edge's caption.
function portX(slot: Slot, edge: Edge, edges: Edge[], frames: Map<Block, CanvasRect>) {
  const other = (e: Edge) => e.a === slot ? e.b : e.a;
  const down = other(edge).row >= slot.row;
  const peers = edges.filter(e => e.track !== undefined && (e.a === slot || e.b === slot)
    && (other(e).row >= slot.row) === down);
  if (peers.length < 2) return;
  peers.sort((a, b) => cx(frames.get(other(a).box)!) - cx(frames.get(other(b).box)!));
  const r = frames.get(slot.box)!;
  return r.x + r.w * (peers.indexOf(edge) + .5) / peers.length;
}

function connect(edge: Edge, edges: Edge[], frames: Map<Block, CanvasRect>, w: number, h: number): CanvasArrow {
  const { arrow, a, b, track, rail } = edge;
  const p = frames.get(a.box)!, q = frames.get(b.box)!;
  const norm = ([x, y]: BoardPoint): BoardPoint => [x / w, y / h];
  let points: BoardPoint[], caption: BoardPoint;
  if (rail !== undefined) {
    const x = a.lane.x + a.lane.width + rail;
    const exit = (r: CanvasRect, slot: Slot, down: boolean): BoardPoint[] => {
      if (slot.col === slot.line.boxes.length - 1) return [[right(r) + 5, cy(r)], [x, cy(r)]];
      const y = down ? bottom(r) + 22 : r.y - 22;
      return [[cx(r), down ? bottom(r) + 5 : r.y - 5], [cx(r), y], [x, y]];
    };
    const start = exit(p, a, a.row < b.row), end = exit(q, b, b.row < a.row);
    points = [...start, ...end.reverse()];
    caption = [x, (start.at(-1)![1] + end[0][1]) / 2];
  } else if (track !== undefined) {
    const same = a.line === b.line;
    const upper = a.row <= b.row ? p : q;
    const y = bottom(upper) + track + (a.line.zone !== b.line.zone ? pad : 0);
    const left = Math.max(p.x, q.x), rightEdge = Math.min(right(p), right(q));
    const portA = portX(a, edge, edges, frames), portB = portX(b, edge, edges, frames);
    const common = portA ?? portB ?? (left + rightEdge) / 2;
    const aligned = !same && common >= left + 24 && common <= rightEdge - 24
      && (portB === undefined || portB === common);
    const x1 = aligned ? common : portA ?? cx(p), x2 = aligned ? common : portB ?? cx(q);
    const start: BoardPoint = [x1, a.row <= b.row ? bottom(p) + 5 : p.y - 5];
    const end: BoardPoint = [x2, b.row <= a.row ? bottom(q) + 5 : q.y - 5];
    points = aligned ? [start, end] : [start, [x1, y], [x2, y], end];
    caption = [(x1 + x2) / 2, y];
  } else {
    const forward = p.x < q.x;
    const bridges = edges.filter(e => e.a.lane !== e.b.lane);
    const portY = (slot: Slot, r: CanvasRect) => {
      const opposite = (e: Edge) => frames.get((slot === e.a ? e.b : e.a).box)!;
      const peers = bridges.filter(e => e.a === slot || e.b === slot)
        .sort((e1, e2) => cy(opposite(e1)) - cy(opposite(e2)));
      return peers.length > 1 ? r.y + r.h * (peers.indexOf(edge) + 1) / (peers.length + 1) : cy(r);
    };
    const start: BoardPoint = [forward ? right(p) + 5 : p.x - 5, portY(a, p)];
    const end: BoardPoint = [forward ? q.x - 5 : right(q) + 5, portY(b, q)];
    const x = (start[0] + end[0]) / 2 + (bridges.includes(edge)
      ? (bridges.indexOf(edge) - (bridges.length - 1) / 2) * 22 : 0);
    points = start[1] === end[1] ? [start, end] : [start, [x, start[1]], [x, end[1]], end];
    caption = [x, (start[1] + end[1]) / 2];
  }
  const result: CanvasArrow = { ...arrow, fromId: a.box.id, toId: b.box.id,
    from: norm(points[0]), to: norm(points.at(-1)!), labelAt: norm(caption) };
  delete result.via;
  delete result.route;
  if (points.length > 2) result.route = elbows(points).map(norm);
  return result;
}

/** Recover the structure before measuring. Only the final drawing is converted
 * back to fractions. Its logical bounds are independent of the visible window. */
export function layoutFlowScene(scene: BoardCanvasScene): BoardCanvasScene | undefined {
  const boxes: Box[] = [], zones: Zone[] = [], arrows: CanvasArrow[] = [], notes: Block[] = [];
  for (const el of scene.elements) {
    if (el.kind === 'box') boxes.push(el.shape === 'symbol' ? { ...el, shape: 'rounded' } : el);
    else if (el.kind === 'zone') zones.push(el);
    else if (el.kind === 'arrow') arrows.push(el);
    else if (el.kind === 'text' || (el.kind === 'callout' && el.style !== 'circle')) notes.push(el);
    else return;
  }
  if (!boxes.length || (boxes.length < 4 && !zones.length) || scene.imageSlot) return;
  const world = sceneCanvas(scene);
  const containsPoint = (z: Zone, [x, y]: BoardPoint) => x > z.x && x < right(z) && y > z.y && y < bottom(z);
  const contains = (z: Zone, b: Block) => containsPoint(z, [cx(b), cy(b)]);
  const inside = notes.filter(n => zones.some(z => contains(z, n)));
  const outside = notes.filter(n => !inside.includes(n));
  const first = Math.min(...[...boxes, ...zones].map(b => b.y));
  const last = Math.max(...[...boxes, ...zones].map(bottom));
  if (outside.some(n => cy(n) > first && cy(n) < last)) return;
  const lanes: Lane[] = [];
  const add = (lines: Line[]) => lanes.push({ lines, width: 0, rail: 0, x: 0 });
  if (zones.length) {
    // Freeform models often mix full-width bands, pairs of panels and
    // small annotations. Rebuild these in reading order, assigning each
    // annotation its own line instead of painting over a module.
    const ordered = rowsOf(zones).flat();
    const parallel = ordered.length === 2 && ordered[1].x >= right(ordered[0]) - .005;
    const bands: Line[] = [];
    const assigned = new Set<Block>();
    for (const z of ordered) {
      const members = boxes.filter(b => contains(z, b));
      const comments = inside.filter(n => contains(z, n));
      for (const b of [...members, ...comments]) {
        if (assigned.has(b)) return;
        assigned.add(b);
      }
      // Compact independent lists into a pair of readable columns. Keep
      // directional processes in their original row order.
      const connected = arrows.some(a => members.some(b => a.fromId === b.id || a.toId === b.id)
        || containsPoint(z, a.from) || containsPoint(z, a.to));
      const lines = parallel && arrows.length
        ? rowsOf(members).flat().flatMap(b => wrap([b], z)) : wrap(members, z);
      if (!parallel && !connected && !comments.length && members.length >= 4 && lines.length === members.length) {
        lines.length = 0;
        const items = rowsOf(members).flat();
        for (let i = 0; i < items.length; i += 2) {
          const pair = items.slice(i, i + 2);
          lines.push({ boxes: pair, zone: z, gaps: pair.map((_, j) => j ? 28 : 0), below: 0 });
        }
      }
      for (const note of comments) {
        const after = lines.findIndex(l => l.boxes.length && l.boxes[0].y > note.y);
        lines.splice(after < 0 ? lines.length : after, 0, { zone: z, note, boxes: [], gaps: [], below: 0 });
      }
      // An init directive can reserve groups ahead of the first node.
      if (!lines.length) lines.push({ zone: z, boxes: [], gaps: [], below: 0 });
      if (parallel) add(lines);
      else bands.push(...lines);
    }
    if (!parallel) add(bands);
  } else {
    if (!arrows.length || !boxes.some(b => b.h * world.h < 76 || b.w * world.w < 170)) return;
    // Free-positioned or radial illustrations don't have repeating stacks.
    const groups = columns(boxes);
    if (groups.some(group => rowsOf(group).length < 2)) return;
    for (const group of groups) add(wrap(group));
  }
  const slots = new Map<string, Slot>();
  for (const lane of lanes) lane.lines.forEach((line, row) => line.boxes.forEach((box, col) =>
    slots.set(box.id, { box, lane, line, row, col })));
  if (slots.size !== boxes.length) return;
  const edges: Edge[] = [];
  let between = 32;
  for (const arrow of arrows) {
    const a = slots.get(arrow.fromId ?? legacyPort(boxes, arrow.from, world) ?? '');
    const b = slots.get(arrow.toId ?? legacyPort(boxes, arrow.to, world) ?? '');
    if (!a || !b || a === b) return;
    if (a.lane !== b.lane) {
      const delta = lanes.indexOf(b.lane) - lanes.indexOf(a.lane);
      const [left, right] = delta > 0 ? [a, b] : [b, a];
      if (Math.abs(delta) !== 1 || left.col !== left.line.boxes.length - 1 || right.col !== 0) return;
      between = Math.max(between, 86 + Math.ceil(textUnits(arrow.label || '') * ARROW_FONT_SIZE));
    }
    const edge = { arrow, a, b };
    reserve(edge);
    edges.push(edge);
  }

  between += Math.max(0, edges.filter(e => e.a.lane !== e.b.lane).length - 1) * 22;
  // Stacked layers get their own heading column. Incoming lines can enter
  // through the top of a layer without running through the section title.
  const side = lanes.length === 1 && zones.length
    ? Math.min(244, Math.ceil(Math.max(...zones.map(z => textUnits(z.label) * 18))) + 56) : 0;
  const inset = zones.length ? pad : 0;
  let w = pad;
  for (const lane of lanes) {
    lane.x = w;
    lane.width = side + 2 * inset + Math.max(lanes.length === 1 ? 990 : 406,
      ...lane.lines.map(line => sum(line.boxes.map(cardWidth)) + sum(line.gaps)));
    w += lane.width + lane.rail + between;
  }
  w += pad - between;
  const frames = new Map<Block, CanvasRect>();
  function placeNotes(items: Block[], y: number) {
    for (const row of rowsOf(items)) {
      const available = w - pad * (row.length + 1);
      const equal = available / row.length;
      const needed = row.map(n => {
        if (n.kind !== 'callout') return equal;
        const text = textUnits(n.text) * 18;
        return Math.ceil(n.style === 'sticky' ? text / .92 : text + 38);
      });
      // Borrow only the missing space from shorter notes if that keeps the
      // whole row on one line. Keep paired headings and subtitles balanced.
      const extra = sum(needed.map(w => Math.max(0, w - equal)));
      const spare = sum(needed.map(w => Math.max(0, equal - w)));
      const widths = needed.map(w => !extra || extra > spare ? equal
        : w >= equal ? w : equal - (equal - w) * extra / spare);
      const height = Math.max(...row.map((n, i) => cardHeight(n, widths[i]))) + 8;
      let x = pad;
      row.forEach((n, i) => {
        frames.set(n, { x, y, w: widths[i], h: height });
        x += widths[i] + pad;
      });
      y += height + pad;
    }
    return y;
  }
  const top = placeNotes(outside.filter(n => cy(n) <= first), pad);
  let end = top;
  for (const lane of lanes) {
    let y = top, zoneStart = y;
    for (const [i, line] of lane.lines.entries()) {
      const { zone, boxes: row } = line;
      if (zone && zone !== lane.lines[i - 1]?.zone) {
        zoneStart = y;
        y += side ? inset : 52;
      }
      const width = (lane.width - side - 2 * inset - sum(line.gaps)) / Math.max(1, row.length);
      const height = line.note ? cardHeight(line.note, width)
        : row.length ? Math.max(88, ...row.map(b => cardHeight(b, width))) : side ? 26 : 0;
      if (line.note) frames.set(line.note, { x: lane.x + inset + side, y, w: width, h: height });
      let x = lane.x + inset + side;
      row.forEach((box, j) => {
        x += line.gaps[j];
        frames.set(box, { x, y, w: width, h: height });
        x += width;
      });
      y += height;
      if (zone && zone !== lane.lines[i + 1]?.zone) {
        frames.set(zone, { x: lane.x, y: zoneStart, w: lane.width, h: y + inset - zoneStart });
        y += inset;
      }
      y += Math.max(28, line.below);
    }
    end = Math.max(end, y);
  }
  const h = Math.max(320, Math.ceil(placeNotes(outside.filter(n => cy(n) > first), end)));
  const placed = new Map<string, CanvasElement>();
  for (const [block, r] of frames) {
    const item = { ...block, x: r.x / w, y: r.y / h, w: r.w / w, h: r.h / h };
    if (item.kind === 'zone') {
      if (side) item.sideLabelWidth = side / r.w;
      else delete item.sideLabelWidth;
    }
    placed.set(item.id, item);
  }
  for (const edge of edges) placed.set(edge.arrow.id, connect(edge, edges, frames, w, h));
  return { ...scene, canvasSize: [w, h], elements: scene.elements.map(el => placed.get(el.id)!) };
}
