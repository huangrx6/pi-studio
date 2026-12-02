import dagre from '@dagrejs/dagre';
import type { Edge, Node } from '@xyflow/react';
import type { TeamTask } from '../../types/team';

export type TeamDagNodeData = {
  task: TeamTask;
};

export type TeamDagNode = Node<TeamDagNodeData>;

export const TEAM_DAG_NODE = { width: 276, height: 124 };
export const TEAM_DAG_MIN_HEIGHT = 360;
export const TEAM_DAG_MAX_HEIGHT = 640;

const ACTIVE_STATUSES = new Set(['in_progress', 'auto_reviewing', 'queued']);

export function dagEdgeState(sourceStatus: string, targetStatus: string): 'active' | 'done' | 'blocked' | 'pending' {
  if (sourceStatus === 'done' && ACTIVE_STATUSES.has(targetStatus)) return 'active';
  if (sourceStatus === 'done' && targetStatus === 'done') return 'done';
  if (sourceStatus === 'blocked' || targetStatus === 'blocked') return 'blocked';
  return 'pending';
}

export function dagCanvasHeight(graphHeight: number): number {
  const padded = Math.round((graphHeight || 0) + 72);
  return Math.max(TEAM_DAG_MIN_HEIGHT, Math.min(TEAM_DAG_MAX_HEIGHT, padded));
}

export function buildTeamDagGraph(tasks: TeamTask[]): {
  nodes: TeamDagNode[];
  edges: Edge[];
  width: number;
  height: number;
} {
  const list = Array.isArray(tasks) ? tasks.filter((t) => t.status !== 'cancelled') : [];
  if (list.length === 0) {
    return { nodes: [], edges: [], width: 0, height: 0 };
  }

  const graph = new dagre.graphlib.Graph();
  graph.setGraph({
    rankdir: 'LR',
    nodesep: 32,
    ranksep: 92,
    marginx: 24,
    marginy: 24,
  });
  graph.setDefaultEdgeLabel(() => ({}));

  const byId = new Map<string, TeamTask>();
  for (const task of list) {
    byId.set(task.id, task);
    graph.setNode(task.id, { ...TEAM_DAG_NODE });
  }

  const edges: Edge[] = [];
  for (const task of list) {
    for (const depId of task.dependsOnIds || []) {
      const upstream = byId.get(depId);
      if (!upstream || depId === task.id) continue;
      graph.setEdge(depId, task.id, {});
      const state = dagEdgeState(upstream.status, task.status);
      edges.push({
        id: `${depId}->${task.id}`,
        source: depId,
        target: task.id,
        type: 'smoothstep',
        animated: state === 'active',
        className: `team-dag-edge is-${state}`,
      });
    }
  }

  dagre.layout(graph);

  const nodes: TeamDagNode[] = list.map((task) => {
    const pt = graph.node(task.id);
    return {
      id: task.id,
      type: 'teamTask',
      position: {
        x: Math.round((pt?.x ?? 0) - TEAM_DAG_NODE.width / 2),
        y: Math.round((pt?.y ?? 0) - TEAM_DAG_NODE.height / 2),
      },
      draggable: false,
      selectable: true,
      data: { task },
      width: TEAM_DAG_NODE.width,
      height: TEAM_DAG_NODE.height,
    };
  });

  const size = graph.graph();
  return {
    nodes,
    edges,
    width: Math.max(TEAM_DAG_NODE.width + 64, Math.round(size?.width || 0)),
    height: Math.round(size?.height || TEAM_DAG_MIN_HEIGHT),
  };
}
