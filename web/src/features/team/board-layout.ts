export type BoardNode = {
  id: string;
  title: string;
  parents: string[];
  width?: number;
};
export type Box = BoardNode & { x: number; y: number; width: number; height: number };
type Layout = { horizontal: boolean; width: number; height: number; boxes: Box[] };
export type Direction = 'auto' | 'horizontal' | 'vertical';
export type Size = { width: number; height: number };

function rankBoxes(nodes: BoardNode[], heights: Record<string, number>) {
  const waiting = new Map(nodes.map(n => [n.id, n]));
  const assigned = new Map<string, number>();
  const ranks: Box[][] = [];
  while (waiting.size) {
    const ready = [...waiting.values()].filter(n => n.parents.every(id => !waiting.has(id)));
    // An invalid or cyclic dependency must not block rendering other steps.
    if (!ready.length) ready.push(waiting.values().next().value!);
    for (const node of ready) {
      const parents = [...new Set(node.parents.filter(id => assigned.has(id)))];
      const depth = parents.reduce((max, id) => Math.max(max, assigned.get(id)! + 1), 0);
      (ranks[depth] ||= []).push({
        ...node, parents, x: 0, y: 0, width: node.width ?? 264, height: heights[node.id] || 124,
      });
      waiting.delete(node.id);
      assigned.set(node.id, depth);
    }
  }
  return ranks;
}

function place(groups: Box[][], horizontal: boolean): Layout {
  const primary = horizontal ? 'width' : 'height';
  const cross = horizontal ? 'height' : 'width';
  const gap = horizontal ? 76 : 62;
  const totals = groups.map(group => group.reduce((n, box) => n + box[cross] + 24, -24));
  const extent = Math.max(...totals, 0);
  let start = 0;
  const boxes = groups.flatMap((group, i) => {
    let cursor = (extent - totals[i]) / 2;
    const depth = Math.max(...group.map(box => box[primary]));
    const column = group.map(box => {
      const offset = start + (depth - box[primary]) / 2;
      const result = { ...box, x: horizontal ? offset : cursor, y: horizontal ? cursor : offset };
      cursor += box[cross] + 24;
      return result;
    });
    start += depth + gap;
    return column;
  });
  return { horizontal, width: horizontal ? start - gap : extent, height: horizontal ? extent : start - gap, boxes };
}

const inset = { x: 32, y: 28 };
// The outer graph owns card geometry. Diagram coordinates and the height
// reported by a widget only affect the thumbnail inside this frame.
const card = { width: 840, height: 560 };
export const turnInset = { x: 32, y: 80 }; // toolbar and composer
export const MIN_SCALE = .01;
export function fitScale(view: Size, layout: Size, padding = inset) {
  return Math.max(MIN_SCALE, Math.min((view.width - padding.x * 2) / layout.width,
    (view.height - padding.y * 2) / layout.height, 1));
}

// Reserve one gutter between tracks for the bend and arrowhead.
const gutter = 64;

// Hierarchical subtree layout (Reingold-Tilford style) for turn branches:
// - Keeps sibling subtrees strictly separated so edges NEVER cross, even when
//   branching off an earlier card after a later sibling already has children.
// - Centers every parent over its children for balanced, readable trees.
export function layoutTurns(nodes: BoardNode[], view: Size, direction: Direction): Layout {
  const cardWidth = Math.min(card.width, Math.max(480, view.width - turnInset.x * 2));
  const cardHeight = cardWidth * card.height / card.width;
  type TreeNode = {
    node: BoardNode;
    parentId?: string;
    depth: number;
    children: TreeNode[];
    lane: number;
  };

  const byId = new Map<string, TreeNode>();
  const ordered: TreeNode[] = nodes.map(node => {
    const item: TreeNode = { node, depth: 0, children: [], lane: 0 };
    byId.set(node.id, item);
    return item;
  });

  // Build cycle-safe forest preserving chronological order among siblings.
  const roots: TreeNode[] = [];
  const isAncestor = (candidate: TreeNode, target: TreeNode) => {
    let cur: TreeNode | undefined = candidate;
    const seen = new Set<TreeNode>();
    while (cur && !seen.has(cur)) {
      if (cur === target) return true;
      seen.add(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return false;
  };
  for (const item of ordered) {
    const rawParent = item.node.parents[0];
    const parent = rawParent ? byId.get(rawParent) : undefined;
    if (parent && !isAncestor(parent, item)) {
      item.parentId = rawParent;
      parent.children.push(item);
    } else {
      roots.push(item);
    }
  }

  // Every leaf occupies one equal-width lane. Center its ancestors between
  // their outermost children, independent of card contents and orientation.
  let nextLane = 0;
  function placeBranch(item: TreeNode, depth: number) {
    item.depth = depth;
    const children = item.children;
    if (!children.length) {
      item.lane = nextLane++;
      return;
    }
    for (const child of children) placeBranch(child, depth + 1);
    item.lane = (children[0].lane + children[children.length - 1].lane) / 2;
  }
  for (const root of roots) placeBranch(root, 0);

  function arrange(horizontal: boolean): Layout {
    const levelSpacing = (horizontal ? cardWidth : cardHeight) + gutter;
    const laneSpacing = horizontal ? cardHeight + 48 : cardWidth + gutter;
    let width = 1, height = 1;
    const boxes: Box[] = ordered.map(item => {
      const x = horizontal ? item.depth * levelSpacing : item.lane * laneSpacing;
      const y = horizontal ? item.lane * laneSpacing : item.depth * levelSpacing;
      width = Math.max(width, x + cardWidth);
      height = Math.max(height, y + cardHeight);
      return {
        ...item.node,
        parents: item.parentId ? [item.parentId] : [],
        width: cardWidth,
        height: cardHeight,
        x,
        y,
      };
    });
    return { horizontal, boxes, width, height };
  }

  if (direction !== 'auto') return arrange(direction === 'horizontal');
  const vertical = arrange(false), horizontal = arrange(true);
  return fitScale(view, horizontal, turnInset) > fitScale(view, vertical, turnInset) ? horizontal : vertical;
}

export function turnEdge(a: Box, b: Box, horizontal: boolean) {
  // A comparison can fan out on either side of a central card.
  // Mirror the primary axis for backwards links to reuse the corner geometry.
  const reverse = horizontal ? b.x < a.x : b.y < a.y;
  const pt = (distance: number, across: number) => {
    const along = reverse ? -distance : distance;
    return [horizontal ? along : across, horizontal ? across : along].map(n => Number(n.toFixed(1))).join(' ');
  };
  const start = reverse ? -(horizontal ? a.x : a.y) : (horizontal ? a.x + a.width : a.y + a.height);
  const from = horizontal ? a.y + a.height / 2 : a.x + a.width / 2;
  const to = horizontal ? b.y + b.height / 2 : b.x + b.width / 2;
  const end = (reverse ? -(horizontal ? b.x + b.width : b.y + b.height) : (horizontal ? b.x : b.y)) - 4;
  const bend = Math.max(start, end - gutter + 4);
  const delta = to - from;
  if (Math.abs(delta) < 1.5) {
    // Straight aligned segment directly into the arrowhead.
    const mid = (start + end) / 2;
    return `M${pt(start, from)} L${pt(bend, from)} C${pt(mid, from)} ${pt(mid, to)} ${pt(end, to)}`;
  }
  // SmoothStep orthogonal elbow with cubic-Bezier rounded corners:
  // guarantees a straight perpendicular lead-in right into the arrowhead at any span.
  const dir = Math.sign(delta);
  const span = Math.max(20, end - bend);
  const rail = bend + span * 0.44;
  const r = Math.min(14, Math.abs(delta) / 2, Math.max(4, (rail - bend) * 0.85), Math.max(4, (end - rail) * 0.6));
  const k = r * 0.552;
  return (
    `M${pt(start, from)}` +
    ` L${pt(rail - r, from)}` +
    ` C${pt(rail - r + k, from)} ${pt(rail, from + dir * (r - k))} ${pt(rail, from + dir * r)}` +
    ` L${pt(rail, to - dir * r)}` +
    ` C${pt(rail, to - dir * (r - k))} ${pt(rail + r - k, to)} ${pt(rail + r, to)}` +
    ` L${pt(end, to)}`
  );
}

export function layoutBoard(nodes: BoardNode[], heights: Record<string, number>, view: Size, direction: Direction): Layout {
  const ranks = rankBoxes(nodes, heights);
  if (direction !== 'auto') return place(ranks, direction === 'horizontal');
  const candidates = [place(ranks, true), place(ranks, false)];
  if (ranks.length === 2 && ranks[0].length === 1 && ranks[1].length >= 3) {
    const middle = Math.ceil(ranks[1].length / 2);
    const map = place([ranks[1].slice(0, middle), ranks[0], ranks[1].slice(middle)], true);
    // The root must be drawn before its edges, even when it sits at the center.
    map.boxes.unshift(...map.boxes.splice(middle, 1));
    candidates.unshift(map);
  }
  return candidates.reduce((a, b) => fitScale(view, b) > fitScale(view, a) ? b : a);
}
