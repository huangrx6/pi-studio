export type FlowTone = 'neutral' | 'accent' | 'success' | 'warning' | 'error';
export type FlowDirection = 'LR' | 'TB';

export interface FlowNodeInput {
  id: string;
  label: string;
  role?: string;
  group?: string;
  tone?: FlowTone;
}

export interface FlowEdgeInput {
  from: string;
  to: string;
  label?: string;
}

export interface LaidOutFlowNode extends FlowNodeInput {
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  order: number;
}

export interface LaidOutFlowEdge extends FlowEdgeInput {
  id: string;
  path: string;
  labelX: number;
  labelY: number;
}

export interface LaidOutFlowGroup {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowLayoutResult {
  direction: FlowDirection;
  width: number;
  height: number;
  nodes: LaidOutFlowNode[];
  edges: LaidOutFlowEdge[];
  groups: LaidOutFlowGroup[];
}

const NODE_W_LR = 176;
const NODE_W_TB = 192;
const NODE_H_SINGLE = 46;
const NODE_H_WITH_ROLE = 62;
const LAYER_GAP_LR = 68;
const LAYER_GAP_TB = 56;
const SIBLING_GAP_LR = 20;
const SIBLING_GAP_TB = 24;
const PAD_X = 24;
const PAD_Y = 24;
const GROUP_PAD_X = 14;
const GROUP_PAD_TOP = 28;
const GROUP_PAD_BOTTOM = 14;

/**
 * Deterministic layered layout for ArchitectureFlow.
 * Handles DAGs, disconnected graphs, grouped nodes without edges, and cyclic graphs safely.
 */
export function layoutArchitectureFlow(
  rawNodes: FlowNodeInput[],
  rawEdges: FlowEdgeInput[],
  preferredDirection?: FlowDirection,
): FlowLayoutResult {
  const seen = new Set<string>();
  const nodes: FlowNodeInput[] = [];
  for (const node of rawNodes) {
    const id = typeof node.id === 'string' ? node.id.trim() : '';
    const label = typeof node.label === 'string' ? node.label.trim() : '';
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    nodes.push({
      id,
      label,
      role: typeof node.role === 'string' && node.role.trim() ? node.role.trim() : undefined,
      group: typeof node.group === 'string' && node.group.trim() ? node.group.trim() : undefined,
      tone: node.tone || 'neutral',
    });
  }

  if (!nodes.length) {
    return { direction: preferredDirection || 'LR', width: 320, height: 120, nodes: [], edges: [], groups: [] };
  }

  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const edges: FlowEdgeInput[] = [];
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const n of nodes) {
    outgoing.set(n.id, []);
    incoming.set(n.id, []);
  }
  for (const edge of rawEdges) {
    const from = typeof edge.from === 'string' ? edge.from.trim() : '';
    const to = typeof edge.to === 'string' ? edge.to.trim() : '';
    if (!from || !to || from === to || !nodeById.has(from) || !nodeById.has(to)) continue;
    edges.push({
      from,
      to,
      label: typeof edge.label === 'string' && edge.label.trim() ? edge.label.trim() : undefined,
    });
    outgoing.get(from)!.push(to);
    incoming.get(to)!.push(from);
  }

  // Assign layers: if there are edges, run cycle-safe topological longest-path layering;
  // otherwise group by `group` name so grouped architectures still form clean tiers.
  const layerMap = new Map<string, number>();
  if (edges.length > 0) {
    const inDegree = new Map<string, number>();
    for (const n of nodes) inDegree.set(n.id, incoming.get(n.id)!.length);

    const queue: string[] = [];
    for (const n of nodes) {
      if (inDegree.get(n.id) === 0) {
        queue.push(n.id);
        layerMap.set(n.id, 0);
      }
    }

    const processed = new Set<string>();
    const processQueue = () => {
      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (processed.has(curr)) continue;
        processed.add(curr);
        const currLayer = layerMap.get(curr) ?? 0;
        for (const next of outgoing.get(curr) || []) {
          const candidate = currLayer + 1;
          if (!processed.has(next)) {
            layerMap.set(next, Math.max(layerMap.get(next) ?? 0, candidate));
          }
          const deg = (inDegree.get(next) ?? 1) - 1;
          inDegree.set(next, deg);
          if (deg <= 0 && !processed.has(next)) queue.push(next);
        }
      }
    };
    processQueue();

    // Break cycles deterministically for any remaining nodes
    while (processed.size < nodes.length) {
      const remaining = nodes.find(n => !processed.has(n.id));
      if (!remaining) break;
      const maxPrev = (incoming.get(remaining.id) || [])
        .filter(id => processed.has(id))
        .reduce((acc, id) => Math.max(acc, (layerMap.get(id) ?? 0) + 1), 0);
      layerMap.set(remaining.id, maxPrev);
      queue.push(remaining.id);
      processQueue();
    }
  } else {
    const groupOrder = new Map<string, number>();
    for (const n of nodes) {
      const key = n.group || '__default__';
      if (!groupOrder.has(key)) groupOrder.set(key, groupOrder.size);
      layerMap.set(n.id, groupOrder.get(key)!);
    }
  }

  // Group nodes by layer, preserving input order (with same-group neighbors adjacent)
  const layers = new Map<number, FlowNodeInput[]>();
  for (const n of nodes) {
    const layer = layerMap.get(n.id) ?? 0;
    const list = layers.get(layer) || [];
    list.push(n);
    layers.set(layer, list);
  }
  const sortedLayerKeys = [...layers.keys()].sort((a, b) => a - b);
  const layerCount = sortedLayerKeys.length;
  const maxPerLayer = Math.max(...sortedLayerKeys.map(k => layers.get(k)!.length));

  const direction: FlowDirection = preferredDirection
    || (layerCount <= 4 && maxPerLayer <= 4 ? 'LR' : 'TB');

  const hasGroups = nodes.some(n => Boolean(n.group));
  const extraTop = hasGroups ? 18 : 0;
  const nodeWidth = direction === 'LR' ? NODE_W_LR : NODE_W_TB;

  const nodeHeight = (n: FlowNodeInput) => (n.role ? NODE_H_WITH_ROLE : NODE_H_SINGLE);

  const positioned = new Map<string, LaidOutFlowNode>();

  if (direction === 'LR') {
    // Compute max height across all layers so shorter layers center nicely
    const layerHeights = sortedLayerKeys.map(k => {
      const items = layers.get(k)!;
      return items.reduce((sum, n, idx) => sum + nodeHeight(n) + (idx > 0 ? SIBLING_GAP_LR : 0), 0);
    });
    const maxColHeight = Math.max(...layerHeights, NODE_H_WITH_ROLE);

    sortedLayerKeys.forEach((layerKey, colIdx) => {
      const items = layers.get(layerKey)!;
      const colHeight = layerHeights[colIdx];
      let cursorY = PAD_Y + extraTop + Math.round((maxColHeight - colHeight) / 2);
      const x = PAD_X + colIdx * (nodeWidth + LAYER_GAP_LR);
      items.forEach((n, order) => {
        const h = nodeHeight(n);
        positioned.set(n.id, { ...n, x, y: cursorY, width: nodeWidth, height: h, layer: colIdx, order });
        cursorY += h + SIBLING_GAP_LR;
      });
    });
  } else {
    const layerWidths = sortedLayerKeys.map(k => {
      const items = layers.get(k)!;
      return items.length * nodeWidth + Math.max(0, items.length - 1) * SIBLING_GAP_TB;
    });
    const maxRowWidth = Math.max(...layerWidths, nodeWidth);
    let cursorY = PAD_Y + extraTop;

    sortedLayerKeys.forEach((layerKey, rowIdx) => {
      const items = layers.get(layerKey)!;
      const rowWidth = layerWidths[rowIdx];
      const startX = PAD_X + Math.round((maxRowWidth - rowWidth) / 2);
      const rowHeight = Math.max(...items.map(nodeHeight));
      items.forEach((n, order) => {
        const h = nodeHeight(n);
        const x = startX + order * (nodeWidth + SIBLING_GAP_TB);
        const y = cursorY + Math.round((rowHeight - h) / 2);
        positioned.set(n.id, { ...n, x, y, width: nodeWidth, height: h, layer: rowIdx, order });
      });
      cursorY += rowHeight + LAYER_GAP_TB;
    });
  }

  const laidOutNodes = nodes.map(n => positioned.get(n.id)!);

  // Build group bounding boxes when >= 2 nodes share a group, or when multiple distinct groups exist
  const groupBuckets = new Map<string, LaidOutFlowNode[]>();
  for (const n of laidOutNodes) {
    if (!n.group) continue;
    const list = groupBuckets.get(n.group) || [];
    list.push(n);
    groupBuckets.set(n.group, list);
  }
  const groups: LaidOutFlowGroup[] = [];
  if (groupBuckets.size > 0) {
    for (const [name, members] of groupBuckets.entries()) {
      const minX = Math.min(...members.map(m => m.x)) - GROUP_PAD_X;
      const minY = Math.min(...members.map(m => m.y)) - GROUP_PAD_TOP;
      const maxX = Math.max(...members.map(m => m.x + m.width)) + GROUP_PAD_X;
      const maxY = Math.max(...members.map(m => m.y + m.height)) + GROUP_PAD_BOTTOM;
      groups.push({ name, x: minX, y: minY, width: maxX - minX, height: maxY - minY });
    }
  }

  // Shift coordinates if any group box extends above/left of padding
  const minAllX = Math.min(...laidOutNodes.map(n => n.x), ...groups.map(g => g.x));
  const minAllY = Math.min(...laidOutNodes.map(n => n.y), ...groups.map(g => g.y));
  const shiftX = minAllX < PAD_X ? PAD_X - minAllX : 0;
  const shiftY = minAllY < PAD_Y ? PAD_Y - minAllY : 0;
  if (shiftX || shiftY) {
    for (const n of laidOutNodes) {
      n.x += shiftX;
      n.y += shiftY;
    }
    for (const g of groups) {
      g.x += shiftX;
      g.y += shiftY;
    }
  }

  // Build smooth Bezier edges
  const laidOutEdges: LaidOutFlowEdge[] = edges.map((edge, idx) => {
    const src = positioned.get(edge.from)!;
    const dst = positioned.get(edge.to)!;
    const isBackward = direction === 'LR' ? dst.x <= src.x : dst.y <= src.y;

    let sx: number;
    let sy: number;
    let tx: number;
    let ty: number;
    let path: string;
    let labelX: number;
    let labelY: number;

    if (direction === 'LR') {
      if (!isBackward) {
        sx = src.x + src.width;
        sy = src.y + src.height / 2;
        tx = dst.x;
        ty = dst.y + dst.height / 2;
        const dx = Math.max(28, (tx - sx) * 0.48);
        path = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`;
        labelX = (sx + tx) / 2;
        labelY = (sy + ty) / 2 - 8;
      } else {
        // Arc gently underneath for backward/feedback edges
        sx = src.x + src.width / 2;
        sy = src.y + src.height;
        tx = dst.x + dst.width / 2;
        ty = dst.y + dst.height;
        const arch = Math.max(src.y + src.height, dst.y + dst.height) + 34;
        path = `M ${sx} ${sy} C ${sx} ${arch}, ${tx} ${arch}, ${tx} ${ty}`;
        labelX = (sx + tx) / 2;
        labelY = arch - 4;
      }
    } else if (!isBackward) {
      sx = src.x + src.width / 2;
      sy = src.y + src.height;
      tx = dst.x + dst.width / 2;
      ty = dst.y;
      const dy = Math.max(24, (ty - sy) * 0.5);
      path = `M ${sx} ${sy} C ${sx} ${sy + dy}, ${tx} ${ty - dy}, ${tx} ${ty}`;
      labelX = (sx + tx) / 2;
      labelY = (sy + ty) / 2;
    } else {
      sx = src.x + src.width;
      sy = src.y + src.height / 2;
      tx = dst.x + dst.width;
      ty = dst.y + dst.height / 2;
      const archX = Math.max(src.x + src.width, dst.x + dst.width) + 38;
      path = `M ${sx} ${sy} C ${archX} ${sy}, ${archX} ${ty}, ${tx} ${ty}`;
      labelX = archX - 6;
      labelY = (sy + ty) / 2;
    }

    return {
      ...edge,
      id: `${edge.from}->${edge.to}#${idx}`,
      path,
      labelX,
      labelY,
    };
  });

  const maxX = Math.max(
    ...laidOutNodes.map(n => n.x + n.width),
    ...groups.map(g => g.x + g.width),
    ...laidOutEdges.map(e => e.labelX + 40),
  );
  const maxY = Math.max(
    ...laidOutNodes.map(n => n.y + n.height),
    ...groups.map(g => g.y + g.height),
    ...laidOutEdges.map(e => e.labelY + 18),
  );

  return {
    direction,
    width: Math.ceil(maxX + PAD_X),
    height: Math.ceil(maxY + PAD_Y),
    nodes: laidOutNodes,
    edges: laidOutEdges,
    groups,
  };
}
