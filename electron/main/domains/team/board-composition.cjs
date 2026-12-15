'use strict';

// Provider-only shorthand. All positions, connector geometry and decorative
// decisions are local. Only validated BoardScene v2 leaves this domain.
const { $defs, properties } = require('./board-scene.v2.schema.json');
const { cleanStr, decimal, schemaIssue } = require('./board-input.cjs');
const { Segmenter } = Intl;
const graphemes = new Segmenter(undefined, { granularity: 'grapheme' });
const units = text => Array.from(graphemes.segment(text || '')).reduce((sum, { segment }) =>
  sum + (/^[\x20-\x7e]$/.test(segment) ? .6 : 1), 0);
const bounds = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const DEFAULT_W = 960;
const DEFAULT_H = 540;
let activeW = DEFAULT_W;
let activeH = DEFAULT_H;
const coord = (value, size) => Number(bounds(value / size, 0, 1).toFixed(5));
const point = (x, y) => [coord(x, activeW), coord(y, activeH)];
const rect = (x, y, w, h) => ({ x: coord(x, activeW), y: coord(y, activeH), w: coord(w, activeW), h: coord(h, activeH) });
const object = (required, fields) => ({ type: 'object', additionalProperties: false, required, properties: fields });
const name = $defs.box.properties.label;
const list = (items, minItems, maxItems) => ({ type: 'array', items, minItems, maxItems });

// Bound the graph solver independently of the final vector/byte budget.
const diagram = object(['kind', 'title', 'nodes'], {
  kind: { const: 'diagram' }, title: $defs.text.properties.text, alt: properties.alt,
  takeaway: $defs.callout.properties.text, focus: name,
  direction: { enum: ['auto', 'LR', 'TB', 'radial'] },
  groups: list(object(['id', 'label'], { id: name, label: name, tone: $defs.tone }), 1, 6),
  nodes: list(object(['label'], {
    id: name, label: name, detail: $defs.box.properties.detail, tone: $defs.tone,
    icon: name, shape: $defs.box.properties.shape, group: name,
  }), 1, 18),
  links: list(object(['from', 'to'], {
    from: name, to: name, label: $defs.arrow.properties.label, dashed: { type: 'boolean' }, tone: $defs.tone,
  }), 0, 32),
  imageSlot: { $ref: '#/$defs/imageSlot' },
});
const series = object(['kind', 'title', 'values'], {
  kind: { const: 'series' }, title: diagram.properties.title, alt: properties.alt,
  takeaway: diagram.properties.takeaway, mark: { enum: ['bar', 'line'] },
  unit: { ...name, maxLength: 12 }, focus: name,
  values: list(object(['label', 'value'], { label: name, value: { type: 'number' } }), 2, 12),
});

function sizeNode(node, emphasis) {
  const icon = $defs.iconName.enum.includes(node.icon) ? node.icon : undefined;
  const shape = node.shape === 'symbol' && !icon ? 'rounded' : node.shape || (icon ? 'symbol' : 'rounded');
  const symbol = shape === 'symbol';
  const natural = Math.max(units(node.label) * 23, units(node.detail) * 17);
  const width = bounds(natural + (symbol ? 12 : 44), symbol ? 146 : 156, 254);
  const height = (symbol ? 144 : 82) + (node.detail ? 32 : 0) + (natural > width ? 24 : 0);
  const weight = emphasis ? 1.14 : 1;
  return { width: width * weight, height: height * weight, shape, icon };
}

// Compare layouts in the actual strip left between title and conclusion.
// Object IDs never enter the layout library. Cycles and parallel links are
// allowed and preserve their direction.
function ranked(nodes, links, horizontal) {
  const dagre = require('@dagrejs/dagre');
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: horizontal ? 'LR' : 'TB', nodesep: 32, ranksep: horizontal ? 62 : 44, edgesep: 30 });
  nodes.forEach(({ width, height }, i) => graph.setNode(String(i), { width, height }));
  links.forEach(({ from, to, label }, i) => graph.setEdge(String(from), String(to), {
    width: label ? Math.min(150, units(label) * 19 + 20) : 0, height: label ? 34 : 0, labelpos: 'c',
  }, String(i)));
  dagre.layout(graph);
  return {
    ...graph.graph(), positions: nodes.map((_, i) => graph.node(String(i))),
    routes: links.map(({ from, to }, i) => {
      const { points } = graph.edge(String(from), String(to), String(i));
      return points.slice(1, -1);
    }),
  };
}

// With independent items or an unbranched sequence also consider wrapping
// across rows. A sequence reverses alternate rows to keep each edge local.
function packed(nodes, order, columns, linked, gap) {
  const w = Math.max(...nodes.map(n => n.width)), h = Math.max(...nodes.map(n => n.height));
  const rows = Math.ceil(order.length / columns);
  const positions = [];
  order.forEach((index, i) => {
    const row = Math.floor(i / columns);
    const column = linked && row % 2 ? columns - 1 - i % columns : i % columns;
    const inset = linked ? 0 : (columns - Math.min(columns, order.length - row * columns)) / 2;
    positions[index] = { x: w / 2 + (column + inset) * (w + gap), y: h / 2 + row * (h + gap) };
  });
  return { width: columns * w + (columns - 1) * gap, height: rows * h + (rows - 1) * gap, positions, routes: [] };
}

function sequence(count, links) {
  if (!links.length) return Array.from({ length: count }, (_, i) => i);
  if (links.length !== count - 1) return;
  const next = new Map(links.map(e => [e.from, e.to]));
  let i = links.find(e => !links.some(other => other.to === e.from))?.from;
  const order = [];
  while (i !== undefined && !order.includes(i)) { order.push(i); i = next.get(i); }
  if (order.length === count) return order;
}

function arrangeRadial(nodes, links, space, focusIndex) {
  if (nodes.length <= 1) return arrange(nodes, links, space, 'auto');
  let centerIdx = focusIndex >= 0 ? focusIndex : 0;
  if (focusIndex < 0 && links.length) {
    const degree = Array(nodes.length).fill(0);
    for (const e of links) { degree[e.from]++; degree[e.to]++; }
    centerIdx = degree.reduce((best, d, i) => d > degree[best] ? i : best, 0);
  }
  const outer = nodes.map((_, i) => i).filter(i => i !== centerIdx);
  const centerNode = nodes[centerIdx];
  const maxOuterW = Math.max(...outer.map(i => nodes[i].width));
  const maxOuterH = Math.max(...outer.map(i => nodes[i].height));
  const count = outer.length;
  // Choose radii that fit both the inner center box and outer ring cleanly.
  const minCircumference = count * (Math.max(maxOuterW * 0.85, maxOuterH * 0.95) + 26);
  const rx = Math.max(centerNode.width / 2 + maxOuterW / 2 + 44, minCircumference / (2 * Math.PI) * 1.25);
  const ry = Math.max(centerNode.height / 2 + maxOuterH / 2 + 34, minCircumference / (2 * Math.PI) * 0.85);
  const totalW = rx * 2 + maxOuterW;
  const totalH = ry * 2 + maxOuterH;
  const scale = Math.min(1.16, space.w / totalW, space.h / totalH);
  const cx = space.x + space.w / 2;
  const cy = space.y + space.h / 2;
  const boxes = Array(nodes.length);
  boxes[centerIdx] = {
    x: cx, y: cy,
    w: centerNode.width * scale, h: centerNode.height * scale,
    shape: centerNode.shape,
  };
  const startAngle = count === 2 ? Math.PI : -Math.PI / 2;
  outer.forEach((nodeIndex, idx) => {
    const angle = startAngle + (2 * Math.PI * idx) / count;
    const node = nodes[nodeIndex];
    boxes[nodeIndex] = {
      x: cx + Math.cos(angle) * rx * scale,
      y: cy + Math.sin(angle) * ry * scale,
      w: node.width * scale,
      h: node.height * scale,
      shape: node.shape,
    };
  });
  // Verify zero pairwise overlap; if crowded, cleanly fall back to dagre/packed.
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const overlapX = Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 6;
      const overlapY = Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 6;
      if (overlapX && overlapY) return arrange(nodes, links, space, 'auto');
    }
  }
  return { boxes, routes: links.map(() => []) };
}

const GROUP_PALETTE = ['accent', 'teal', 'violet', 'warning', 'positive', 'negative'];

// Order nodes within each group: preserve intra-group left-to-right flow (Kahn topological
// order) while choosing among ready nodes by Sugiyama barycenter against adjacent groups
// so cross-band edges align vertically and minimize crossings.
function orderGroupIndices(activeGroups, links) {
  const groupOf = new Map();
  const posOf = new Map();
  const intraAdj = new Map();
  const intraIn = new Map();

  activeGroups.forEach((g, gIdx) => {
    const members = new Set(g.indices);
    g.indices.forEach((nodeIdx, pos) => {
      groupOf.set(nodeIdx, gIdx);
      posOf.set(nodeIdx, pos);
      intraAdj.set(nodeIdx, []);
      intraIn.set(nodeIdx, 0);
    });
    for (const l of links) {
      if (members.has(l.from) && members.has(l.to) && l.from !== l.to) {
        intraAdj.get(l.from).push(l.to);
        intraIn.set(l.to, (intraIn.get(l.to) || 0) + 1);
      }
    }
  });

  const neighbors = new Map();
  for (const l of links) {
    if (!neighbors.has(l.from)) neighbors.set(l.from, []);
    if (!neighbors.has(l.to)) neighbors.set(l.to, []);
    neighbors.get(l.from).push(l.to);
    neighbors.get(l.to).push(l.from);
  }

  const topoOrderWithScore = (g, scoreOf) => {
    if (g.indices.length <= 1) return;
    const origPos = new Map(g.indices.map((idx, p) => [idx, p]));
    const indeg = new Map(g.indices.map(idx => [idx, intraIn.get(idx) || 0]));
    const scores = new Map(g.indices.map(idx => [idx, scoreOf(idx, origPos.get(idx))]));
    const ready = g.indices.filter(idx => indeg.get(idx) === 0);
    const ordered = [];
    const seen = new Set();
    while (ready.length) {
      ready.sort((a, b) => {
        const sa = scores.get(a) ?? origPos.get(a);
        const sb = scores.get(b) ?? origPos.get(b);
        return (sa - sb) || (origPos.get(a) - origPos.get(b));
      });
      const cur = ready.shift();
      if (seen.has(cur)) continue;
      seen.add(cur);
      ordered.push(cur);
      for (const nxt of intraAdj.get(cur) || []) {
        const nextDeg = (indeg.get(nxt) || 0) - 1;
        indeg.set(nxt, nextDeg);
        // Keep a dependent sibling with no external links close to its predecessor.
        if (scores.get(nxt) === null) scores.set(nxt, (scores.get(cur) ?? origPos.get(cur)) + 0.15);
        if (nextDeg === 0) ready.push(nxt);
      }
    }
    for (const idx of g.indices) {
      if (!seen.has(idx)) ordered.push(idx);
    }
    g.indices = ordered;
    g.indices.forEach((nodeIdx, pos) => posOf.set(nodeIdx, pos));
  };

  // Pass 1: Initial topological order within each group.
  for (const g of activeGroups) {
    topoOrderWithScore(g, (_idx, orig) => orig);
  }

  // Pass 2: Forward and backward Sugiyama layer-by-layer barycenter sweeps.
  const barycenter = (gIdx, direction) => (nodeIdx, orig) => {
    const g = activeGroups[gIdx];
    const external = (neighbors.get(nodeIdx) || []).filter(n => {
      const other = groupOf.get(n);
      return other !== undefined && (direction > 0 ? other < gIdx : other > gIdx);
    });
    if (!external.length) return (intraIn.get(nodeIdx) || 0) > 0 ? null : orig;
    const avg = external.reduce((sum, n) => {
      const otherGroup = activeGroups[groupOf.get(n)];
      const denom = Math.max(1, (otherGroup?.indices.length || 1) - 1);
      return sum + (posOf.get(n) || 0) / denom;
    }, 0) / external.length;
    return avg * (g.indices.length - 1);
  };

  for (let pass = 0; pass < 2; pass++) {
    for (let gIdx = 1; gIdx < activeGroups.length; gIdx++) {
      topoOrderWithScore(activeGroups[gIdx], barycenter(gIdx, 1));
    }
    for (let gIdx = activeGroups.length - 2; gIdx >= 0; gIdx--) {
      topoOrderWithScore(activeGroups[gIdx], barycenter(gIdx, -1));
    }
  }
}

function arrangeGrouped(nodes, groups, links, space, direction) {
  const groupIds = new Map(groups.map((g, i) => [g.id, i]));
  const buckets = groups.map(() => []);
  const ungrouped = [];
  nodes.forEach((node, i) => {
    const gi = node.group !== undefined ? groupIds.get(node.group) : undefined;
    if (gi !== undefined) buckets[gi].push(i);
    else ungrouped.push(i);
  });
  const activeGroups = groups
    .map((g, i) => ({ group: g, indices: buckets[i] }))
    .filter(item => item.indices.length > 0);
  if (ungrouped.length) {
    activeGroups.push({ group: { id: '_other', label: '其他', tone: 'muted' }, indices: ungrouped });
  }
  if (!activeGroups.length) return null;

  orderGroupIndices(activeGroups, links);

  // Decide stacked horizontal layers (TB) vs side-by-side comparison columns (LR).
  let verticalStack = direction === 'TB';
  if (direction === 'auto' || direction === 'radial') {
    verticalStack = activeGroups.length >= 3;
  }

  const gap = verticalStack
    ? (activeGroups.length >= 4 ? (space.h >= 620 ? 24 : 10) : (space.h >= 560 ? 34 : 18))
    : (space.w >= 1100 ? 32 : 20);
  const headerH = 44;
  const padX = space.w >= 1100 ? 24 : 18;
  const padY = 18;
  const boxes = Array(nodes.length);
  const zones = [];
  const nodeMeta = new Map();

  if (verticalStack) {
    // Horizontal layered architecture bands stacked top-to-bottom.
    const bandH = (space.h - gap * (activeGroups.length - 1)) / activeGroups.length;
    const sideLabelWidth = bandH < 112
      ? bounds(Math.max(...activeGroups.map(({ group }) => units(group.label) * 19 + 56)) / space.w, .18, .3)
      : 0;
    activeGroups.forEach(({ group, indices }, gIdx) => {
      const zx = space.x;
      const zy = space.y + gIdx * (bandH + gap);
      const zw = space.w;
      const zh = bandH;
      const zoneTone = group.tone && group.tone !== 'muted' ? group.tone : GROUP_PALETTE[gIdx % GROUP_PALETTE.length];
      zones.push({ id: 'zone_' + gIdx, label: group.label, tone: zoneTone, x: zx, y: zy, w: zw, h: zh,
        ...(sideLabelWidth && { sideLabelWidth }) });
      const insetY = sideLabelWidth ? Math.min(8, zh * .1) : padY;
      const top = sideLabelWidth ? insetY : headerH;
      const inner = { x: zx + padX + zw * sideLabelWidth, y: zy + top, w: zw * (1 - sideLabelWidth) - padX * 2, h: zh - top - insetY };
      const count = indices.length;
      const memberSet = new Set(indices);
      const hasIntraLinks = links.some(l => memberSet.has(l.from) && memberSet.has(l.to));
      const desiredGap = count > 1
        ? (hasIntraLinks ? Math.min(72, Math.max(44, inner.w * 0.05)) : Math.min(40, Math.max(20, inner.w * 0.025)))
        : 0;
      const maxGap = count > 1 ? Math.max(12, (inner.w - count * 120) / (count - 1)) : 0;
      const cellGap = count > 1 ? Math.min(desiredGap, maxGap) : 0;
      const maxSlotW = (inner.w - (count - 1) * cellGap) / count;
      const maxW = Math.max(...indices.map(i => nodes[i].width));
      const maxH = Math.max(...indices.map(i => nodes[i].height));
      const idealW = Math.max(sideLabelWidth ? 226 : 210, 1.25 * maxW);
      const slotW = Math.min(Math.max(idealW, Math.min(280, maxSlotW)), maxSlotW);
      const slotH = Math.min(Math.max(118, 1.05 * maxH), inner.h);
      const totalRowW = count * slotW + (count - 1) * cellGap;
      const startX = inner.x + (inner.w - totalRowW) / 2 + slotW / 2;
      const cy = inner.y + inner.h / 2;
      indices.forEach((nodeIndex, j) => {
        const node = nodes[nodeIndex];
        const useCard = node.shape === 'symbol' && (Boolean(node.detail) || slotH < 120);
        boxes[nodeIndex] = {
          x: startX + j * (slotW + cellGap),
          y: cy,
          w: slotW,
          h: slotH,
          shape: useCard ? 'rounded' : node.shape,
          groupTone: zoneTone,
        };
        nodeMeta.set(nodeIndex, { gIdx, pos: j, count, zone: zones[gIdx], inner });
      });
    });
  } else {
    // Side-by-side comparison / swimlane columns left-to-right.
    const colW = (space.w - gap * (activeGroups.length - 1)) / activeGroups.length;
    activeGroups.forEach(({ group, indices }, gIdx) => {
      const zx = space.x + gIdx * (colW + gap);
      const zy = space.y;
      const zw = colW;
      const zh = space.h;
      const zoneTone = group.tone && group.tone !== 'muted' ? group.tone : GROUP_PALETTE[gIdx % GROUP_PALETTE.length];
      zones.push({ id: 'zone_' + gIdx, label: group.label, tone: zoneTone, x: zx, y: zy, w: zw, h: zh });
      const inner = { x: zx + padX, y: zy + headerH, w: Math.max(80, zw - padX * 2), h: Math.max(44, zh - headerH - padY) };
      const count = indices.length;
      const cols = count >= 4 && inner.w > inner.h * 0.9 ? 2 : 1;
      const rows = Math.ceil(count / cols);
      const cellGap = Math.min(22, Math.max(12, inner.h * 0.035));
      const maxW = Math.max(...indices.map(i => nodes[i].width));
      const maxH = Math.max(...indices.map(i => nodes[i].height));
      const slotW = Math.min(Math.max(inner.w / cols - (cols > 1 ? cellGap : 0), 1.15 * maxW), (inner.w - (cols - 1) * cellGap) / cols);
      const slotH = Math.min(132, Math.max(96, 1.05 * maxH), (inner.h - (rows - 1) * cellGap) / rows);
      const gridW = cols * slotW + (cols - 1) * cellGap;
      const gridH = rows * slotH + (rows - 1) * cellGap;
      const ox = inner.x + (inner.w - gridW) / 2;
      const oy = inner.y + (inner.h - gridH) / 2;
      indices.forEach((nodeIndex, j) => {
        const node = nodes[nodeIndex];
        const r = Math.floor(j / cols);
        const c = j % cols;
        const rowItems = Math.min(cols, count - r * cols);
        const rowOffset = ((cols - rowItems) * (slotW + cellGap)) / 2;
        const useCard = node.shape === 'symbol' && (Boolean(node.detail) || slotH < 120);
        boxes[nodeIndex] = {
          x: ox + rowOffset + c * (slotW + cellGap) + slotW / 2,
          y: oy + r * (slotH + cellGap) + slotH / 2,
          w: useCard ? slotW : Math.min(slotW, Math.max(node.width * (slotH / maxH), slotW * 0.84)),
          h: slotH,
          shape: useCard ? 'rounded' : node.shape,
          groupTone: zoneTone,
        };
        nodeMeta.set(nodeIndex, { gIdx, pos: j, count, zone: zones[gIdx], inner });
      });
    });
  }

  // Compute obstacle-aware routes through inter-band / inter-column channels so links avoid cutting across nodes.
  const channelUse = new Map();
  const nextOffset = (channelKey, step = 10) => {
    const k = channelUse.get(channelKey) || 0;
    channelUse.set(channelKey, k + 1);
    if (k === 0) return 0;
    const sign = k % 2 === 1 ? 1 : -1;
    return sign * Math.ceil(k / 2) * step;
  };
  const routes = links.map(({ from, to }) => {
    const a = boxes[from], b = boxes[to];
    const mA = nodeMeta.get(from), mB = nodeMeta.get(to);
    if (!a || !b || !mA || !mB) return [];
    if (verticalStack) {
      if (mA.gIdx === mB.gIdx) {
        if (Math.abs(mA.pos - mB.pos) <= 1) return [];
        // Jump cleanly underneath intervening sibling cards inside the band.
        const detourY = Math.min(
          mA.zone.y + mA.zone.h - 6,
          Math.max(a.y + a.h / 2, b.y + b.h / 2) + 14 + Math.abs(nextOffset(`band:${mA.gIdx}`, 6)),
        );
        return [{ x: a.x, y: detourY }, { x: b.x, y: detourY }];
      }
      const stepDiff = Math.abs(mA.gIdx - mB.gIdx);
      if (stepDiff === 1) {
        if (Math.abs(a.x - b.x) < 90) return [];
        const topZone = mA.gIdx < mB.gIdx ? mA.zone : mB.zone;
        const botZone = mA.gIdx < mB.gIdx ? mB.zone : mA.zone;
        const midY = (topZone.y + topZone.h + botZone.y) / 2;
        const offset = Math.max(-gap * 0.3, Math.min(gap * 0.3, nextOffset(`gap:${Math.min(mA.gIdx, mB.gIdx)}`, 8)));
        const y = midY + offset;
        return [{ x: a.x, y }, { x: b.x, y }];
      }
      // Multi-band skip: route cleanly along the nearer outer edge of the bands.
      const goRight = (a.x + b.x) / 2 >= space.x + space.w / 2;
      const edgeX = goRight
        ? Math.min(activeW - 14, space.x + space.w - 10 + nextOffset('side:r', 6))
        : Math.max(14, space.x + 10 + nextOffset('side:l', 6));
      return [{ x: edgeX, y: a.y }, { x: edgeX, y: b.y }];
    }
    // Side-by-side columns
    if (mA.gIdx === mB.gIdx) return [];
    if (Math.abs(mA.gIdx - mB.gIdx) === 1 && Math.abs(a.y - b.y) < 70) return [];
    const leftZone = mA.gIdx < mB.gIdx ? mA.zone : mB.zone;
    const rightZone = mA.gIdx < mB.gIdx ? mB.zone : mA.zone;
    const midX = (leftZone.x + leftZone.w + rightZone.x) / 2;
    const offset = Math.max(-gap * 0.3, Math.min(gap * 0.3, nextOffset(`col:${Math.min(mA.gIdx, mB.gIdx)}`, 8)));
    const x = midX + offset;
    return [{ x, y: a.y }, { x, y: b.y }];
  });

  return { boxes, zones, routes };
}

function arrange(nodes, links, space, direction = 'auto') {
  const options = links.length
    ? (direction === 'LR' ? [ranked(nodes, links, true)]
      : direction === 'TB' ? [ranked(nodes, links, false)]
        : [ranked(nodes, links, true), ranked(nodes, links, false)])
    : [];
  const order = sequence(nodes.length, links);
  if (order && (direction === 'auto' || !links.length)) {
    const gap = links.length ? Math.max(58, ...links.map(e => Math.min(148, units(e.label) * 19 + 40))) : 34;
    for (let cols = 1; cols <= nodes.length; cols++) options.push(packed(nodes, order, cols, !!links.length, gap));
  }
  const score = option => Math.min(space.w / option.width, space.h / option.height);
  const layout = options.reduce((best, option) => score(option) > score(best) ? option : best);
  const scale = Math.min(1.28, score(layout));
  const sx = Math.min(scale * 1.55, space.w / layout.width);
  const sy = Math.min(scale * 1.17, space.h / layout.height);
  const x = value => space.x + space.w / 2 + (value - layout.width / 2) * sx;
  const y = value => space.y + space.h / 2 + (value - layout.height / 2) * sy;
  const boxes = nodes.map((node, i) => {
    const at = layout.positions[i];
    const w = node.width * scale, h = node.height * scale;
    return { x: x(at.x), y: y(at.y), w, h, shape: node.shape };
  });
  const routes = layout.routes.map(route => route.map(p => ({ x: x(p.x), y: y(p.y) })));
  return { boxes, routes };
}

function anchor(box) {
  return { x: box.x, y: box.shape === 'symbol' ? box.y - .26 * box.h : box.y };
}

// Terminate on the visible contour, leaving the arrowhead a little air.
function port(box, towards, margin = 6) {
  const { x, y } = anchor(box);
  const dx = towards.x - x, dy = towards.y - y, length = Math.hypot(dx, dy) || 1;
  const u = Math.abs(dx) * 2 / box.w, v = Math.abs(dy) * 2 / box.h;
  let distance = box.shape === 'diamond' ? 1 / (u + v) : 1 / Math.max(u, v);
  if (box.shape === 'symbol') {
    // Captions occupy the lower part of the symbol. Downward connectors
    // must clear them, while lateral/upward ones meet the circular medallion.
    distance = dy > Math.abs(dx) ? 1 / Math.max(u, dy / (.76 * box.h))
      : Math.min(box.w * .31, box.h * .24) / length;
  }
  const fraction = Math.min(.98, distance + margin / length);
  return point(x + dx * fraction, y + dy * fraction);
}

function segmentHitsBox(ax, ay, bx, by, box, pad = 8) {
  const minX = box.x - box.w / 2 - pad, maxX = box.x + box.w / 2 + pad;
  const minY = box.y - box.h / 2 - pad, maxY = box.y + box.h / 2 + pad;
  const dx = bx - ax, dy = by - ay;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, ax - minX], [dx, maxX - ax], [-dy, ay - minY], [dy, maxY - ay]]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function composeGraph(input, space, elements) {
  const keys = new Map(input.nodes.map((node, i) => [node.id || node.label, i]));
  if (keys.size !== input.nodes.length || (input.focus && !keys.has(input.focus))) return null;
  if (input.groups) {
    const groupKeys = new Set(input.groups.map(g => g.id));
    if (groupKeys.size !== input.groups.length) return null;
    if (input.nodes.some(node => node.group !== undefined && !groupKeys.has(node.group))) return null;
  }
  const links = (input.links || []).map(link => ({ ...link, from: keys.get(link.from), to: keys.get(link.to) }));
  if (links.some(e => e.from === undefined || e.to === undefined || e.from === e.to)) return null;
  const focusIndex = input.focus ? keys.get(input.focus) : -1;
  const nodes = input.nodes.map((node, i) => {
    const emphasis = i === focusIndex;
    return { ...node, ...sizeNode(node, emphasis), emphasis };
  });
  const direction = input.direction || 'auto';
  const layout = input.groups?.length
    ? arrangeGrouped(nodes, input.groups, links, space, direction)
    : direction === 'radial'
      ? arrangeRadial(nodes, links, space, focusIndex)
      : arrange(nodes, links, space, direction);
  if (!layout) return null;
  const { boxes, routes, zones = [] } = layout;
  for (const zone of zones) {
    elements.push({ kind: 'zone', id: zone.id, label: zone.label, tone: zone.tone,
      ...(zone.sideLabelWidth && { sideLabelWidth: zone.sideLabelWidth }), ...rect(zone.x, zone.y, zone.w, zone.h) });
  }
  const nodeTones = nodes.map(({ tone, emphasis }, i) => {
    if (tone && tone !== 'muted') return tone;
    if (emphasis) return 'accent';
    // Inside a tinted zone, ordinary nodes default to clean white cards ('ink')
    // matching Excalidraw's visual hierarchy (colored regions + crisp white cards + focal accents).
    if (boxes[i]?.groupTone) return 'ink';
    return GROUP_PALETTE[(i + 1) % GROUP_PALETTE.length];
  });
  nodes.forEach(({ label, detail, icon, emphasis }, i) => {
    const { x, y, w, h, shape } = boxes[i];
    elements.push({
      kind: 'box', id: 'node_' + i, label,
      ...(detail ? { detail } : {}),
      ...(icon ? { icon } : {}),
      shape,
      ...(emphasis ? { emphasis: true } : {}),
      tone: nodeTones[i],
      ...rect(x - w / 2, y - h / 2, w, h),
    });
  });
  const edgePairs = new Map();
  for (const e of links) {
    const pairKey = e.from < e.to ? `${e.from}:${e.to}` : `${e.to}:${e.from}`;
    edgePairs.set(pairKey, (edgePairs.get(pairKey) || 0) + 1);
  }
  links.forEach(({ from, to, label, tone, dashed }, i) => {
    const a = boxes[from], b = boxes[to];
    const route = (routes[i] || []).slice();
    const pairKey = from < to ? `${from}:${to}` : `${to}:${from}`;
    // Straighten unobstructed single-waypoint links (e.g. adjacent-rank fan-out)
    // so shafts and arrowheads stay cleanly collinear without Dagre elbow kinks.
    // Keep routes for parallel edges or multi-rank edges that bend around nodes.
    if (route.length === 1 && (edgePairs.get(pairKey) || 0) === 1) {
      const startAnchor = anchor(a), endAnchor = anchor(b);
      const blocked = boxes.some((box, idx) => idx !== from && idx !== to
        && segmentHitsBox(startAnchor.x, startAnchor.y, endAnchor.x, endAnchor.y, box));
      if (!blocked) route.pop();
    }
    const first = route[0] || anchor(b), last = route.at(-1) || anchor(a);
    // Two fixed 6px insets can erase or reverse a short link. Measure the
    // contour-to-contour gap before reserving breathing room for a direct edge.
    let margin = 6;
    if (!route.length) {
      const p = port(a, first, 0), q = port(b, last, 0);
      const gap = Math.hypot((p[0] - q[0]) * activeW, (p[1] - q[1]) * activeH);
      margin = Math.min(margin, gap * .12);
    }
    const start = port(a, first, margin), end = port(b, last, margin);
    const linkTone = tone && tone !== 'muted'
      ? tone
      : (nodeTones[from] && nodeTones[from] !== 'ink' ? nodeTones[from] : (boxes[from]?.groupTone || 'accent'));
    elements.push({ kind: 'arrow', id: 'link_' + i, fromId: 'node_' + from, toId: 'node_' + to, ...(label ? { label } : {}), tone: linkTone, ...(dashed ? { dashed } : {}), from: start, to: end,
      ...(route.length && { route: route.map(p => point(p.x, p.y)) }) });
  });
  return true;
}

// Round only the free end. The flat edge always rests on the zero line.
function barPath(cx, valueY, baseline, half) {
  const r = Math.min(8, half / 3, Math.abs(valueY - baseline) / 2);
  const dy = Math.sign(baseline - valueY) * r;
  const left = cx - half, right = cx + half;
  const a = point(left, baseline), b = point(left, valueY + dy), c = point(left + r, valueY);
  const d = point(right - r, valueY), e = point(right, valueY + dy), f = point(right, baseline);
  return [a, a, b, b, point(left, valueY), c, c, c, d, d, d, point(right, valueY), e, e, f, f];
}

// Direct value labels keep the same precision as the parsed numbers.
// Scale by magnitude first to handle mixed signs without range overflow.
function composeSeries({ values, unit = '', focus, mark }, space, elements) {
  if (focus && values.filter(v => v.label === focus).length !== 1) return false;
  const magnitude = Math.max(...values.map(v => Math.abs(v.value))) || 1;
  const ratios = values.map(v => v.value / magnitude);
  const low = Math.min(0, ...ratios), high = Math.max(0, ...ratios);
  const left = space.x + 32, width = space.w - 48;
  const step = width / values.length;
  const x = i => left + (i + .5) * step;
  const y = ratio => space.y + 36 + (space.h - 112) * (high === low ? .5 : (high - ratio) / (high - low));
  const zero = y(0);
  const line = mark === 'line';
  const rule = (id, at, dashed) => elements.push({ kind: 'path', id, tone: 'muted', dashed,
    points: [point(left, at), point(left + width, at)] });
  if (high !== low) {
    for (let i = 1; i < 4; i++) {
      const at = y(low + (high - low) * i / 4);
      if (Math.abs(at - zero) > 24) rule('guide_' + i, at, true);
    }
  }
  rule('baseline', zero, false);
  elements.push({ kind: 'text', id: 'zero', text: '0', tone: 'muted', size: 'sm', align: 'right',
    ...rect(left - 32, zero - 14, 20, 28) });
  if (line) elements.push({ kind: 'path', id: 'series', points: ratios.map((v, i) => point(x(i), y(v))), tone: 'accent' });
  values.forEach(({ label, value }, i) => {
    const px = x(i), py = y(ratios[i]);
    const tone = label === focus ? 'teal' : 'accent';
    const text = String(value) + unit;
    const caption = label + ' · ' + text;
    if (line) {
      const r = label === focus ? 9 : 6;
      elements.push({ kind: 'ellipse', id: 'mark_' + i, cx: coord(px, activeW), cy: coord(py, activeH),
        rx: r / activeW, ry: r / activeH, tone, caption });
    } else if (py !== zero) {
      const half = Math.min(58, step * .3);
      elements.push({ kind: 'path', id: 'mark_' + i, tone, caption, closed: true,
        fill: !focus || label === focus ? 'solid' : 'soft',
        curve: 'bezier', points: barPath(px, py, zero, half) });
    }
    // Keep line labels outside the bend, even at a trough above zero.
    const neighbors = [ratios[i - 1], ratios[i + 1]].filter(Number.isFinite);
    const below = line && neighbors.every(v => v > ratios[i]) ? true
      : line && neighbors.every(v => v < ratios[i]) ? false : value < 0;
    elements.push({ kind: 'text', id: 'value_' + i, text, tone, align: 'center',
      ...rect(px - step / 2 + 2, py + (below ? 8 : -36), step - 4, 28) });
    elements.push({ kind: 'text', id: 'category_' + i, text: label, size: 'sm', align: 'center',
      tone: label === focus ? tone : 'ink', ...rect(px - step / 2 + 2, space.y + space.h - 38, step - 4, 36) });
  });
  return true;
}

const TONE_SET = new Set($defs.tone.enum);
const SHAPE_SET = new Set($defs.box.properties.shape.enum);
const TONE_ALIASES = Object.freeze({
  blue: 'accent', primary: 'accent', brand: 'accent', highlight: 'accent',
  green: 'positive', success: 'positive', ok: 'positive',
  yellow: 'warning', orange: 'warning', amber: 'warning', gold: 'warning',
  red: 'negative', danger: 'negative', error: 'negative', rose: 'negative',
  purple: 'violet', indigo: 'violet', lavender: 'violet',
  cyan: 'teal', emerald: 'teal', aqua: 'teal', mint: 'teal',
  gray: 'muted', grey: 'muted', neutral: 'muted', slate: 'muted', secondary: 'muted',
  black: 'ink', dark: 'ink', default: 'ink',
});
const SHAPE_ALIASES = Object.freeze({
  rectangle: 'rect', box: 'rect', square: 'rect', card: 'rounded',
  circle: 'pill', oval: 'pill', stadium: 'pill', badge: 'pill',
  rhombus: 'diamond', decision: 'diamond',
  db: 'cylinder', database: 'cylinder', storage: 'cylinder',
  icon: 'symbol',
});
const DIRECTION_ALIASES = Object.freeze({
  auto: 'auto', lr: 'LR', rl: 'LR', horizontal: 'LR', row: 'LR', right: 'LR',
  tb: 'TB', td: 'TB', bt: 'TB', vertical: 'TB', column: 'TB', down: 'TB',
  radial: 'radial', center: 'radial', mindmap: 'radial', star: 'radial', hub: 'radial',
});

function normalizeTone(value) {
  if (typeof value !== 'string') return undefined;
  const k = value.trim().toLowerCase();
  if (TONE_SET.has(k)) return k;
  return Object.hasOwn(TONE_ALIASES, k) ? TONE_ALIASES[k] : undefined;
}

function normalizeShape(value) {
  if (typeof value !== 'string') return undefined;
  const k = value.trim().toLowerCase();
  if (SHAPE_SET.has(k)) return k;
  return Object.hasOwn(SHAPE_ALIASES, k) ? SHAPE_ALIASES[k] : undefined;
}

function refKey(value) {
  return Number.isSafeInteger(value) ? String(value) : cleanStr(value, Infinity);
}

// Resolve full-length references before display truncation. Explicit IDs take
// precedence over captions. Ambiguous captions must not create invented edges.
function addRef(map, key, id) {
  if (key) map.set(key, map.has(key) && map.get(key) !== id ? null : id);
}

function normalizeDiagramInput(raw) {
  if (!raw || typeof raw !== 'object' || raw.kind !== 'diagram') return raw;
  const title = cleanStr(raw.title, 144) || cleanStr(raw.alt, 144) || '结构图解';
  const alt = cleanStr(raw.alt, 240);
  const takeaway = cleanStr(raw.takeaway, 78);
  const dirKey = typeof raw.direction === 'string' ? raw.direction.trim().toLowerCase() : '';
  const direction = Object.hasOwn(DIRECTION_ALIASES, dirKey) ? DIRECTION_ALIASES[dirKey] : undefined;

  const groupMap = new Map();
  const groupLabels = new Map();
  const groups = [];
  if (Array.isArray(raw.groups)) {
    for (const g of raw.groups) {
      if (!g || typeof g !== 'object') continue;
      const label = cleanStr(g.label || g.title || g.name, 36);
      const id = cleanStr(refKey(g.id) || label, 36);
      if (!id || !label || groupMap.has(id)) continue;
      const tone = normalizeTone(g.tone);
      const item = { id, label, ...(tone ? { tone } : {}) };
      groupMap.set(id, id);
      groupMap.set(refKey(g.id) || label, id);
      addRef(groupLabels, label, id);
      groups.push(item);
    }
  }

  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const nodes = [];
  const usedKeys = new Set();
  const keyLookup = new Map();
  const labels = new Map();
  for (const item of rawNodes) {
    const n = typeof item === 'string' ? { label: item } : item;
    if (!n || typeof n !== 'object') continue;
    const fullLabel = refKey(n.label) || refKey(n.title || n.name || n.text);
    const label = cleanStr(fullLabel, 36);
    if (!label) continue;
    const original = refKey(n.id);
    let id = cleanStr(original, 36);
    const primaryKey = id || label;
    if (usedKeys.has(primaryKey)) {
      let suffix = 2;
      while (usedKeys.has(`${primaryKey.slice(0, 32)}_${suffix}`)) suffix++;
      id = `${primaryKey.slice(0, 32)}_${suffix}`;
    }
    const finalKey = id || label;
    usedKeys.add(finalKey);
    addRef(keyLookup, original, finalKey);
    addRef(labels, fullLabel, finalKey);
    addRef(labels, label, finalKey);
    const detail = cleanStr(n.detail || n.subtitle || n.description, 64);
    const tone = normalizeTone(n.tone);
    const shape = normalizeShape(n.shape);
    const icon = cleanStr(n.icon, 36);
    const rawGroup = refKey(n.group);
    const group = groupMap.get(rawGroup) ?? groupLabels.get(rawGroup);
    nodes.push({
      ...(id ? { id } : {}),
      label,
      ...(detail ? { detail } : {}),
      ...(tone ? { tone } : {}),
      ...(icon ? { icon } : {}),
      ...(shape ? { shape } : {}),
      ...(group ? { group } : {}),
    });
  }
  if (!nodes.length) return raw;

  const resolveRef = ref => {
    const k = refKey(ref);
    return keyLookup.has(k) ? keyLookup.get(k) : labels.get(k);
  };

  const links = [];
  const rawLinks = raw.links ?? raw.edges;
  if (Array.isArray(rawLinks)) {
    for (const l of rawLinks) {
      if (!l || typeof l !== 'object') continue;
      const from = resolveRef(l.from ?? l.source);
      const to = resolveRef(l.to ?? l.target);
      if (from && from === to) continue;
      const label = cleanStr(l.label, 26);
      const tone = normalizeTone(l.tone);
      links.push({
        from, to,
        ...(label ? { label } : {}),
        ...(l.dashed === true ? { dashed: true } : {}),
        ...(tone ? { tone } : {}),
      });
    }
  }

  const focus = resolveRef(raw.focus);
  return {
    kind: 'diagram',
    title,
    ...(alt ? { alt } : {}),
    ...(takeaway ? { takeaway } : {}),
    ...(focus ? { focus } : {}),
    ...(direction ? { direction } : {}),
    ...(groups.length ? { groups } : {}),
    nodes,
    ...(links.length ? { links } : {}),
    ...(raw.imageSlot && typeof raw.imageSlot === 'object' ? { imageSlot: raw.imageSlot } : {}),
  };
}

function normalizeSeriesInput(raw) {
  if (!raw || typeof raw !== 'object' || raw.kind !== 'series') return raw;
  const title = cleanStr(raw.title, 144) || cleanStr(raw.alt, 144) || '数据对比';
  const alt = cleanStr(raw.alt, 240);
  const takeaway = cleanStr(raw.takeaway, 78);
  const mark = raw.mark === 'line' ? 'line' : 'bar';
  const unit = cleanStr(raw.unit, 12);
  if (!Array.isArray(raw.values)) return raw;
  const values = raw.values.map(item => {
    const label = cleanStr(item?.label || item?.name, 36);
    const value = item?.value;
    // Never turn null, false or whitespace into a measured zero or silently
    // remove a sample and change the trend. Invalid entries fail the schema.
    return { label, value: decimal(value) };
  });
  const focus = cleanStr(raw.focus, 36);
  const validFocus = focus && values.filter(v => v.label === focus).length === 1 ? focus : undefined;
  return {
    kind: 'series',
    title,
    ...(alt ? { alt } : {}),
    ...(takeaway ? { takeaway } : {}),
    mark,
    ...(unit ? { unit } : {}),
    ...(validFocus ? { focus: validFocus } : {}),
    values,
  };
}

function pickCanvasDimensions(normalized, tolerateQuirks) {
  if (normalized.kind !== 'diagram') return [DEFAULT_W, DEFAULT_H];
  const n = normalized.nodes.length;
  const g = normalized.groups?.length || 0;
  const l = normalized.links?.length || 0;
  // Expand logical whiteboard dimensions for rich diagrams so complex maps
  // breathe at full 1:1 legibility (cards auto-fit & center; detail modal pans/zooms).
  if (n > 12 || g >= 6) return [1680, 1020];
  if (tolerateQuirks && (n >= 8 || g >= 3 || l >= 8)) return [1440, 900];
  if (tolerateQuirks && (n >= 5 || g >= 2 || l >= 5)) return [1280, 780];
  return [DEFAULT_W, DEFAULT_H];
}

function composeScene(input, { tolerateQuirks = false, requireSlot = false, onReject } = {}) {
  // Check input budgets before normalization. Truncating a graph can produce
  // a valid-looking drawing with the final step or branch missing.
  if (tolerateQuirks && input.kind === 'diagram') {
    for (const field of ['nodes', 'groups', 'links']) {
      const values = field === 'links' ? input.links ?? input.edges : input[field];
      if (Array.isArray(values) && values.length > diagram.properties[field].maxItems) {
        onReject?.('/' + field + ':maxItems');
        return null;
      }
    }
  }
  const normalized = !tolerateQuirks ? input
    : input.kind === 'series' ? normalizeSeriesInput(input)
      : normalizeDiagramInput(input);
  const schema = normalized.kind === 'series' ? series : diagram;
  const issue = schemaIssue(schema, normalized);
  if (issue) {
    // If only an optional imageSlot failed schema validation on a fresh diagram, retry without it.
    if (tolerateQuirks && !requireSlot && normalized.imageSlot && issue.startsWith('/imageSlot') && !Object.hasOwn(normalized.imageSlot, 'assetId')) {
      const withoutSlot = { ...normalized };
      delete withoutSlot.imageSlot;
      return composeScene(withoutSlot, { onReject });
    }
    onReject?.(issue);
    return null;
  }
  const [W, H] = pickCanvasDimensions(normalized, tolerateQuirks);
  activeW = W;
  activeH = H;
  try {
    const header = units(normalized.title) > (W >= 1200 ? 38 : 26) ? 104 : 78;
    const footer = normalized.takeaway ? (units(normalized.takeaway) > (W >= 1200 ? 52 : 37) ? 98 : 76) : 24;
    const space = { x: 32, y: header + 8, w: W - 64, h: H - header - footer - 16 };
    const elements = [{ kind: 'text', id: 'heading', text: normalized.title, size: 'lg', align: 'left',
      ...rect(34, 8, W - 68, header - 12) }];
    const compose = normalized.kind === 'series' ? composeSeries : composeGraph;
    if (!compose(normalized, space, elements)) return null;
    if (normalized.takeaway) elements.push({ kind: 'callout', id: 'takeaway', text: normalized.takeaway, style: 'highlight',
      tone: 'warning', ...rect(44, H - footer, W - 88, footer - 14) });
    return {
      kind: 'canvas',
      version: 2,
      alt: normalized.alt || normalized.title,
      ...(W !== DEFAULT_W || H !== DEFAULT_H ? { canvasSize: [W, H] } : {}),
      elements,
      ...(normalized.imageSlot ? { imageSlot: normalized.imageSlot } : {}),
    };
  } finally {
    activeW = DEFAULT_W;
    activeH = DEFAULT_H;
  }
}

module.exports = { composeScene, diagram, series, normalizeTone, normalizeShape };
