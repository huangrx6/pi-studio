import { createContext, memo, useContext, useMemo } from 'react';
import { Background, BackgroundVariant, Controls, Handle, Position, ReactFlow } from '@xyflow/react';
import type { Node, NodeProps } from '@xyflow/react';
import { CheckCircle2, GitBranch, Lock, XCircle } from 'lucide-react';
import { TeamBotAvatar } from './TeamBotAvatar';
import type { TeamBot, TeamTask } from '../../types/team';
import { PRIORITY_LABEL, STATUS_LABEL } from './team-display';
import { TeamEngineBadge } from './TeamEngineBadge';
import { buildTeamDagGraph, dagCanvasHeight, type TeamDagNode, type TeamDagNodeData } from './team-dag-layout';
import '@xyflow/react/dist/style.css';

const DagContext = createContext<{
  botById: Map<string, TeamBot>;
  onSelectTask: (task: TeamTask) => void;
}>({
  botById: new Map(),
  onSelectTask: () => {},
});

const TeamDagTaskNode = memo(function TeamDagTaskNode({ data }: NodeProps<Node<TeamDagNodeData>>) {
  const { botById, onSelectTask } = useContext(DagContext);
  const { task } = data;
  const bot = task.assigneeBotId ? botById.get(task.assigneeBotId) : undefined;
  const isLocked = task.blockedByOpenIds.length > 0 && task.status !== 'done';

  return (
    <button
      type="button"
      className={`team-dag-node is-${task.status}`}
      onClick={() => onSelectTask(task)}
    >
      <Handle type="target" position={Position.Left} />
      <div className="team-dag-node-head">
        <span className="team-task-seq">#{task.seqNo}</span>
        <span className={`team-priority-pill is-${task.priority}`}>{PRIORITY_LABEL[task.priority]}</span>
        <span className={`team-status-pill is-${task.status}`}>{STATUS_LABEL[task.status]}</span>
      </div>
      <strong className="team-dag-node-title" title={task.title}>{task.title}</strong>
      <div className="team-dag-node-foot">
        {bot ? (
          <span className="team-assignee-chip">
            <TeamBotAvatar id={bot.avatarId} />
            <span>{bot.name}</span>
            {bot.engineId && bot.engineId !== 'pi-studio' && (
              <TeamEngineBadge engineId={bot.engineId} />
            )}
          </span>
        ) : (
          <span className="team-assignee-empty">未指派</span>
        )}
        <div className="team-dag-node-badges">
          {isLocked && (
            <span className="team-dep-badge" title={`等待 ${task.blockedByOpenIds.length} 个前置依赖`}>
              <Lock size={11} aria-hidden="true" />
              {task.blockedByOpenIds.length}
            </span>
          )}
          {task.branchName && (
            <span className="team-branch-pill" title={task.branchName}>
              <GitBranch size={11} aria-hidden="true" />
            </span>
          )}
          {task.verifyStatus === 'passed' && (
            <CheckCircle2 size={13} className="team-verify-icon is-passed" aria-label="验证通过" />
          )}
          {task.verifyStatus === 'failed' && (
            <XCircle size={13} className="team-verify-icon is-failed" aria-label="验证失败" />
          )}
        </div>
      </div>
      <Handle type="source" position={Position.Right} />
    </button>
  );
});

const nodeTypes = { teamTask: TeamDagTaskNode };

export function TeamDagView({
  tasks,
  bots,
  onSelectTask,
}: {
  tasks: TeamTask[];
  bots: TeamBot[];
  onSelectTask: (task: TeamTask) => void;
}) {
  const botById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  const graph = useMemo(() => buildTeamDagGraph(tasks), [tasks]);

  if (!graph.nodes.length) {
    return (
      <div className="team-empty-card">
        <strong>暂无可展示的任务依赖图</strong>
        <p>在协作看板中创建任务并设置前置依赖，或在群聊中使用 <code>/plan</code> 生成 DAG 草案。</p>
      </div>
    );
  }

  return (
    <section
      className="team-dag-canvas"
      aria-label="团队任务 DAG 依赖拓扑"
      style={{ height: `${dagCanvasHeight(graph.height)}px` }}
    >
      <DagContext.Provider value={{ botById, onSelectTask }}>
        <ReactFlow<TeamDagNode>
          nodes={graph.nodes}
          edges={graph.edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: 0.2, maxZoom: 1.05 }}
          minZoom={0.4}
          maxZoom={1.5}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </DagContext.Provider>
    </section>
  );
}
