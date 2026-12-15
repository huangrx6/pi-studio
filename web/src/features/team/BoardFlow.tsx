import { useBoardStyle } from './BoardStyle';
import rough from 'roughjs';
import { Graph, layout, type EdgeLabel, type GraphLabel, type NodeLabel } from '@dagrejs/dagre';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

type EdgeRow = (string | number)[];

const SKETCH_FILLS = [
  'var(--cat-1-soft)',
  'var(--cat-2-soft)',
  'var(--cat-3-soft)',
  'var(--cat-4-soft)',
  'var(--cat-5-soft)',
  'var(--cat-6-soft)',
];
const SKETCH_STROKES = [
  'var(--cat-1)',
  'var(--cat-2)',
  'var(--cat-3)',
  'var(--cat-4)',
  'var(--cat-5)',
  'var(--cat-6)',
];

function roundedRectPath(x: number, y: number, w: number, h: number, radius: number): string {
  const r = Math.min(radius, w / 2, h / 2);
  return `M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`;
}

function smoothCurvePath(points: Array<{ x: number; y: number }> | undefined): string {
  if (!points || points.length < 2) return '';
  if (points.length === 2) return `M${points[0].x} ${points[0].y}L${points[1].x} ${points[1].y}`;
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    d += `Q${points[i].x} ${points[i].y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1];
  d += `L${last.x} ${last.y}`;
  return d;
}

function measure(value: string, limit: number) {
  const chars = Array.from(value);
  let units = 0;
  for (let i = 0; i < chars.length; i++) {
    units += chars[i].charCodeAt(0) > 255 ? 14 : 8;
    if (units > limit) return { text: chars.slice(0, i - 1).join('') + '…', width: limit };
  }
  return { text: value, width: units };
}

function arrange(edges: EdgeRow[], vertical: boolean) {
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({ rankdir: vertical ? 'TB' : 'LR', nodesep: 32, ranksep: 58, marginx: 16, marginy: 16 });
  const labels = [...new Set(edges.flatMap(([a, , b]) => [String(a), String(b)]))];
  const nodes = labels.map(label => measure(label, 168));
  nodes.forEach(({ width }, i) => graph.setNode(String(i), { width: Math.max(width + 36, 98), height: 44 }));
  const links = edges.map((row, i) => {
    const ref = { v: String(labels.indexOf(String(row[0]))), w: String(labels.indexOf(String(row[2]))), name: String(i) };
    const label = measure(String(row[1]), 120);
    graph.setEdge(ref, { labelpos: 'c', width: label.width + 16, height: 22 });
    return { ref, label };
  });
  layout(graph);
  return { graph, labels, nodes, links };
}

export function BoardFlow({ edges }: { edges: EdgeRow[] }) {
  const poster = useBoardStyle()?.style === 'poster';
  const generator = useMemo(() => rough.generator(), []);
  const arrow = 'edge' + useId().replace(/[^a-z0-9]/gi, '');
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const resize = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 540));
    resize.observe(ref.current!);
    return () => resize.disconnect();
  }, []);
  const { graph, nodes, labels, links } = useMemo(() => arrange(edges, narrow), [edges, narrow]);
  const { width = 1, height = 1 } = graph.graph();
  return <div ref={ref} className="oui-flow">
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={edges.map(e => e.join(' ')).join('。')}>
      <defs>
        <marker id={arrow} markerWidth="8" markerHeight="8" refX="7" refY="3.5" orient="auto">
          <path d="M0 0.5L7 3.5L0 6.5" fill="none" stroke="var(--muted)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      {links.map(({ ref, label }, i) => {
        const { points, x, y, width = 0 } = graph.edge(ref);
        return <g key={i}>
          <title>{edges[i].join(' ')}</title>
          <path d={smoothCurvePath(points)} stroke="var(--muted)" fill="none"
            strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" markerEnd={'url(#' + arrow + ')'} />
          {label.text && (
            <g transform={`translate(${x},${y})`}>
              <rect x={-width / 2} y={-10} width={width} height={20} rx="6" fill="var(--surface-canvas)" stroke="var(--divider)" strokeWidth="1" />
              <text dy="4" fontSize="11.5" fill="var(--muted)">{label.text}</text>
            </g>
          )}
        </g>;
      })}
      {nodes.map(({ text }, i) => {
        const { x, y, width } = graph.node(String(i));
        const fill = SKETCH_FILLS[i % SKETCH_FILLS.length];
        const stroke = SKETCH_STROKES[i % SKETCH_STROKES.length];
        return <g key={i} transform={`translate(${x},${y})`}>
          <title>{labels[i]}</title>
          {poster
            ? <path className="oui-flow-node" d={`M${-width / 2} -22h${width - 13}l13 13V22h-${width}Z`} />
            : generator.toPaths(generator.path(roundedRectPath(-width / 2, -22, width, 44, 11), {
              seed: 100 + i,
              stroke,
              strokeWidth: 1.4,
              roughness: 0.65,
              bowing: 0.45,
              fill,
              fillStyle: 'solid',
            })).map((path, n) => <path key={n} d={path.d} stroke={path.stroke} strokeWidth={path.strokeWidth} fill={path.fill} />)}
          <text dy="5" fontSize="13.5" fontWeight="600" fill={poster ? 'var(--poster-light)' : 'var(--wb-ink)'}>{text}</text>
        </g>;
      })}
    </svg>
  </div>;
}
