import { useId, useMemo, useState } from 'react';
import { defineComponent, useIsStreaming, useTriggerAction } from '@openuidev/react-lang';
import { ArrowDownUp, ArrowLeftRight, GitCommitHorizontal, MessageCirclePlus, Network } from 'lucide-react';
import { z } from 'zod/v4';
import { Markdown } from '../../shared/markdown/Markdown';
import { layoutArchitectureFlow, type FlowDirection, type FlowEdgeInput, type FlowNodeInput, type FlowTone } from './board-flow';
import './styles/board-visuals.css';

const toneEnum = z.enum(['neutral', 'success', 'warning', 'error', 'info']);
const flowToneEnum = z.enum(['neutral', 'accent', 'success', 'warning', 'error']);

export const KpiItem = defineComponent({
  name: 'KpiItem',
  props: z.object({
    label: z.string(),
    value: z.union([z.string(), z.number()]),
    unit: z.string().nullish(),
    delta: z.string().nullish(),
    tone: toneEnum.nullish(),
  }),
  description: 'One headline metric tile with value, optional unit, delta badge, and semantic tone.',
  component: () => null,
});

export const KpiStrip = defineComponent({
  name: 'KpiStrip',
  props: z.object({
    items: z.array(KpiItem.ref),
    title: z.string().nullish(),
  }),
  description: 'Compact horizontal strip of 2-4 key metrics or status KPIs.',
  component: ({ props }) => {
    const items = (Array.isArray(props.items) ? props.items : [])
      .flatMap(entry => {
        const item = entry?.props;
        if (!item || typeof item.label !== 'string' || !item.label.trim()) return [];
        if (item.value === undefined || item.value === null || !String(item.value).trim()) return [];
        return [item];
      });
    if (!items.length) return null;
    return (
      <section className="answer-kpi" aria-label={props.title || '关键指标'}>
        {props.title && <h4 className="answer-kpi-title">{props.title}</h4>}
        <div className="answer-kpi-grid">
          {items.map((item, idx) => (
            <article key={idx} className="answer-kpi-tile" data-tone={item.tone || 'neutral'}>
              <div className="answer-kpi-head">
                <span className="answer-kpi-label">{item.label}</span>
                {item.delta && <span className="answer-kpi-delta">{item.delta}</span>}
              </div>
              <div className="answer-kpi-value-row">
                <strong className="answer-kpi-value">{String(item.value)}</strong>
                {item.unit && <span className="answer-kpi-unit">{item.unit}</span>}
              </div>
            </article>
          ))}
        </div>
      </section>
    );
  },
});

export const TimelineItem = defineComponent({
  name: 'TimelineItem',
  props: z.object({
    title: z.string(),
    detail: z.string().nullish(),
    badge: z.string().nullish(),
    tone: toneEnum.nullish(),
  }),
  description: 'One chronological or causal milestone on a vertical timeline.',
  component: () => null,
});

export const Timeline = defineComponent({
  name: 'Timeline',
  props: z.object({
    title: z.string(),
    items: z.array(TimelineItem.ref),
  }),
  description: 'Vertical timeline for root-cause chains, request lifecycles, or release milestones.',
  component: ({ props }) => {
    const items = (Array.isArray(props.items) ? props.items : [])
      .flatMap(entry => {
        const item = entry?.props;
        if (!item || typeof item.title !== 'string' || !item.title.trim()) return [];
        return [item];
      });
    if (!items.length) return null;
    return (
      <section className="answer-timeline" aria-label={props.title || '时间线'}>
        {props.title && (
          <header className="answer-timeline-head">
            <GitCommitHorizontal size={16} aria-hidden="true" />
            <h4>{props.title}</h4>
          </header>
        )}
        <ol className="answer-timeline-list">
          {items.map((item, idx) => (
            <li key={idx} className="answer-timeline-item" data-tone={item.tone || 'neutral'}>
              <span className="answer-timeline-dot" aria-hidden="true" />
              <div className="answer-timeline-body">
                <div className="answer-timeline-row">
                  <strong>{item.title}</strong>
                  {item.badge && <span className="answer-timeline-badge">{item.badge}</span>}
                </div>
                {typeof item.detail === 'string' && item.detail.trim() && (
                  <div className="answer-timeline-detail">
                    <Markdown>{item.detail}</Markdown>
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      </section>
    );
  },
});

export const FlowNode = defineComponent({
  name: 'FlowNode',
  props: z.object({
    id: z.string(),
    label: z.string(),
    role: z.string().nullish(),
    group: z.string().nullish(),
    tone: flowToneEnum.nullish(),
  }),
  description: 'One node in an ArchitectureFlow diagram.',
  component: () => null,
});

export const FlowEdge = defineComponent({
  name: 'FlowEdge',
  props: z.object({
    from: z.string(),
    to: z.string(),
    label: z.string().nullish(),
  }),
  description: 'One directed relationship between two FlowNode ids.',
  component: () => null,
});

function truncateSvgText(text: string, maxChars: number) {
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

export const ArchitectureFlow = defineComponent({
  name: 'ArchitectureFlow',
  props: z.object({
    title: z.string(),
    nodes: z.array(FlowNode.ref),
    edges: z.array(FlowEdge.ref).nullish(),
    direction: z.enum(['LR', 'TB']).nullish(),
  }),
  description: 'Interactive layered architecture or data-flow diagram with clickable nodes and directed edges.',
  component: ({ props }) => {
    const markerId = useId().replace(/:/g, '');
    const streaming = useIsStreaming();
    const ask = useTriggerAction();
    const [overrideDir, setOverrideDir] = useState<FlowDirection>();
    const [selectedId, setSelectedId] = useState<string | null>(null);

    const nodes = useMemo<FlowNodeInput[]>(() => (
      (Array.isArray(props.nodes) ? props.nodes : [])
        .map(entry => entry?.props)
        .filter((n): n is FlowNodeInput => Boolean(n && typeof n.id === 'string' && n.id.trim() && typeof n.label === 'string' && n.label.trim()))
        .map(n => ({
          id: n.id,
          label: n.label,
          role: typeof n.role === 'string' ? n.role : undefined,
          group: typeof n.group === 'string' ? n.group : undefined,
          tone: (n.tone as FlowTone | undefined) || 'neutral',
        }))
    ), [props.nodes]);

    const edges = useMemo<FlowEdgeInput[]>(() => (
      (Array.isArray(props.edges) ? props.edges : [])
        .map(entry => entry?.props)
        .filter((e): e is FlowEdgeInput => Boolean(e && typeof e.from === 'string' && typeof e.to === 'string'))
        .map(e => ({ from: e.from, to: e.to, label: typeof e.label === 'string' ? e.label : undefined }))
    ), [props.edges]);

    const layout = useMemo(
      () => layoutArchitectureFlow(nodes, edges, overrideDir || props.direction || undefined),
      [nodes, edges, overrideDir, props.direction],
    );

    if (!layout.nodes.length) return null;

    const selectedNode = selectedId ? layout.nodes.find(n => n.id === selectedId) : undefined;
    const connectedNodeIds = new Set<string>();
    const connectedEdgeIds = new Set<string>();
    if (selectedNode) {
      connectedNodeIds.add(selectedNode.id);
      for (const edge of layout.edges) {
        if (edge.from === selectedNode.id || edge.to === selectedNode.id) {
          connectedEdgeIds.add(edge.id);
          connectedNodeIds.add(edge.from);
          connectedNodeIds.add(edge.to);
        }
      }
    }

    const upstream = selectedNode
      ? layout.edges.filter(e => e.to === selectedNode.id).map(e => layout.nodes.find(n => n.id === e.from)?.label).filter(Boolean)
      : [];
    const downstream = selectedNode
      ? layout.edges.filter(e => e.from === selectedNode.id).map(e => layout.nodes.find(n => n.id === e.to)?.label).filter(Boolean)
      : [];

    const nextDir: FlowDirection = layout.direction === 'LR' ? 'TB' : 'LR';

    return (
      <section className="answer-flow" aria-label={props.title || '架构流程图'}>
        <header className="answer-flow-head">
          <h4><Network size={16} aria-hidden="true" />{props.title || '架构关系'}</h4>
          <div className="answer-flow-tools">
            <span className="answer-flow-meta">{layout.nodes.length} 节点{layout.edges.length ? ` · ${layout.edges.length} 连接` : ''}</span>
            <button
              type="button"
              className="answer-flow-dir-btn"
              onClick={() => setOverrideDir(nextDir)}
              title={nextDir === 'TB' ? '切换为纵向分层' : '切换为横向流向'}
            >
              {nextDir === 'TB' ? <ArrowDownUp size={13} aria-hidden="true" /> : <ArrowLeftRight size={13} aria-hidden="true" />}
              <span>{layout.direction === 'LR' ? '横向' : '纵向'}</span>
            </button>
          </div>
        </header>

        <div className="answer-flow-canvas">
          <svg
            className="answer-flow-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            role="img"
            aria-label={props.title || '架构图'}
          >
            <defs>
              <marker
                id={`arrow-${markerId}`}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="answer-flow-arrow" />
              </marker>
              <marker
                id={`arrow-hi-${markerId}`}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="answer-flow-arrow is-active" />
              </marker>
            </defs>

            {layout.groups.map(group => (
              <g key={group.name} className="answer-flow-group">
                <rect x={group.x} y={group.y} width={group.width} height={group.height} rx={10} />
                <text x={group.x + 12} y={group.y + 18}>{group.name}</text>
              </g>
            ))}

            {layout.edges.map(edge => {
              const active = connectedEdgeIds.has(edge.id);
              const dimmed = Boolean(selectedNode) && !active;
              const pillW = edge.label ? Math.min(148, Math.max(40, edge.label.length * 10 + 16)) : 0;
              return (
                <g key={edge.id} className="answer-flow-edge" data-active={active || undefined} data-dim={dimmed || undefined}>
                  <path
                    d={edge.path}
                    fill="none"
                    markerEnd={`url(#${active ? `arrow-hi-${markerId}` : `arrow-${markerId}`})`}
                  />
                  {edge.label && (
                    <g className="answer-flow-edge-label">
                      <rect x={edge.labelX - pillW / 2} y={edge.labelY - 10} width={pillW} height={19} rx={6} />
                      <text x={edge.labelX} y={edge.labelY + 3} textAnchor="middle">
                        {truncateSvgText(edge.label, 14)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {layout.nodes.map(node => {
              const selected = selectedNode?.id === node.id;
              const connected = connectedNodeIds.has(node.id);
              const dimmed = Boolean(selectedNode) && !connected;
              return (
                <g
                  key={node.id}
                  className="answer-flow-node"
                  data-tone={node.tone || 'neutral'}
                  data-selected={selected || undefined}
                  data-dim={dimmed || undefined}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selected}
                  aria-label={node.role ? `${node.label}：${node.role}` : node.label}
                  onClick={() => setSelectedId(prev => (prev === node.id ? null : node.id))}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(prev => (prev === node.id ? null : node.id));
                    }
                  }}
                >
                  <rect className="answer-flow-node-box" x={node.x} y={node.y} width={node.width} height={node.height} rx={10} />
                  <rect className="answer-flow-node-bar" x={node.x + 1} y={node.y + 8} width={3} height={node.height - 16} rx={1.5} />
                  <text className="answer-flow-node-title" x={node.x + 14} y={node.y + (node.role ? 24 : 27)}>
                    {truncateSvgText(node.label, 16)}
                  </text>
                  {node.role && (
                    <text className="answer-flow-node-role" x={node.x + 14} y={node.y + 44}>
                      {truncateSvgText(node.role, 20)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        {selectedNode && (
          <footer className="answer-flow-detail">
            <div className="answer-flow-detail-copy">
              <strong>{selectedNode.label}</strong>
              {selectedNode.group && <span className="answer-flow-tag">{selectedNode.group}</span>}
              {selectedNode.role && <p>{selectedNode.role}</p>}
              {(upstream.length > 0 || downstream.length > 0) && (
                <div className="answer-flow-links">
                  {upstream.length > 0 && <span>上游：{upstream.join('、')}</span>}
                  {downstream.length > 0 && <span>下游：{downstream.join('、')}</span>}
                </div>
              )}
            </div>
            <button
              type="button"
              className="answer-flow-ask"
              disabled={streaming}
              onClick={() => ask(`请详细展开「${selectedNode.label}」模块的实现逻辑与上下游交互细节。`)}
            >
              <MessageCirclePlus size={13} aria-hidden="true" />
              <span>追问此节点</span>
            </button>
          </footer>
        )}
      </section>
    );
  },
});
