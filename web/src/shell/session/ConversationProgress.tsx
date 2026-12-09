import { memo, useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, Target, Users } from 'lucide-react';
import { LongTaskDock } from '../../features/conversation/tasks/LongTaskDock';
import { longTaskPresentation } from '../../features/conversation/tasks/long-task-presentation';
import { TodoDock } from '../../features/conversation/tasks/TodoDock';
import { STATUS_LABEL } from '../../features/subagents/subagent-display';
import { SubagentAvatar } from '../../features/subagents/SubagentAvatar';
import { orderProgressAgents } from '../../features/subagents/subagent-state';
import type { TodoDetails } from '../../types/chat-types';
import type { LongTaskState } from '../../types/durable-types';
import type { SubagentChild } from '../../types/subagent-types';
import '../styles/conversation-progress.css';

type ProgressProps = {
  sessionId?: string;
  goal?: LongTaskState;
  running: boolean;
  goalBusy: boolean;
  onGoalAction: (action: 'long-task-pause' | 'long-task-resume') => void;
  onEditGoal: () => void;
  tasks?: TodoDetails;
  onOpenTasks: () => void;
  agents: SubagentChild[];
  onAgents: () => void;
  onAgent: (child: SubagentChild) => void;
};

const ProgressAgentRow = memo(function ProgressAgentRow({
  child,
  onAgent,
}: {
  child: SubagentChild;
  onAgent: (child: SubagentChild) => void;
}) {
  return <button type="button" className="progress-row progress-agent"
    data-status={child.status} onClick={() => onAgent(child)}>
    <SubagentAvatar id={child.avatarId} /><span title={child.task}>{child.name || child.agent}</span>
    <small>{STATUS_LABEL[child.status]}</small>
  </button>;
});

function ConversationProgressView(props: ProgressProps) {
  const { sessionId, goal, running, tasks, agents } = props;
  const [agentsExpanded, setAgentsExpanded] = useState(false);
  const agentsId = useId();
  const orderedAgents = useMemo(() => orderProgressAgents(agents), [agents]);
  const runningAgents = useMemo(
    () => agents.filter((child) => child.status === 'running' || child.status === 'pending').length,
    [agents],
  );
  const previewLimit = 3;
  const visibleAgents = agentsExpanded ? orderedAgents : orderedAgents.slice(0, previewLimit);

  return <div className="conversation-progress">
    {!sessionId ? <p className="progress-empty-line">选择会话后可查看进展</p> : <div className="progress-grid">
      <section className="progress-goal" aria-label="目标任务">
        {longTaskPresentation(goal, running)
          ? <LongTaskDock key={goal?.goalId || goal?.goal} state={goal} running={running} featured busy={props.goalBusy} onChange={props.onGoalAction} onEditGoal={props.onEditGoal} />
          : <button type="button" className="progress-nav-row" onClick={props.onEditGoal}>
            <Target aria-hidden="true" />
            <span className="progress-nav-label">设置目标</span>
            <span className="progress-nav-hint">为当前会话设定持续推进的目标</span>
            <ChevronRight className="progress-row-chevron" aria-hidden="true" />
          </button>}
      </section>
      <section className="progress-tasks" aria-label="任务列表">
        <TodoDock key={tasks?.planId} details={tasks} onOpenAll={props.onOpenTasks} />
      </section>
      <section className="progress-agents" aria-label="子智能体">
        <button
          type="button"
          className="progress-nav-row"
          aria-label="查看全部子智能体"
          onClick={props.onAgents}
        >
          <Users aria-hidden="true" />
          <span className="progress-nav-label">子智能体</span>
          {agents.length > 0 ? (
            <span className={`progress-count-pill${runningAgents > 0 ? ' is-live' : ''}`}>{agents.length}</span>
          ) : (
            <span className="progress-nav-empty">暂无</span>
          )}
          <ChevronRight className="progress-row-chevron" aria-hidden="true" />
        </button>
        {agents.length > 0 ? <div className="progress-agent-list" id={agentsId} tabIndex={agentsExpanded ? 0 : undefined}>
          {visibleAgents.map(child => <ProgressAgentRow key={child.key} child={child} onAgent={props.onAgent} />)}
        </div> : <p className="progress-wide-empty">暂无子智能体</p>}
        {agents.length > previewLimit && <button type="button" className="progress-text-action progress-agents-more"
          aria-controls={agentsId} aria-expanded={agentsExpanded} onClick={() => setAgentsExpanded(value => !value)}>
          {agentsExpanded ? '收起子智能体' : `其余 ${agents.length - previewLimit} 个`}
          {agentsExpanded ? <ChevronUp /> : <ChevronDown />}
        </button>}
      </section>
    </div>}
  </div>;
}


export const ConversationProgress = memo(ConversationProgressView);
