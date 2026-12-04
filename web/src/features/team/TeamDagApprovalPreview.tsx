import type { TeamBot, TeamDagProposalNode } from '../../types/team';

export function TeamDagApprovalPreview({
  nodes,
  botById,
}: {
  nodes: TeamDagProposalNode[];
  botById: Map<string, TeamBot>;
}) {
  if (!nodes.length) return null;
  const titleByKey = new Map(nodes.map((node) => [node.key, node.title]));
  return (
    <ul className="team-dag-preview-list">
      {nodes.map((node) => (
        <li key={node.key}>
          <strong>{node.title}</strong>
          <span className="team-role-pill">
            {botById.get(node.assigneeBotId || '')?.name || node.assigneeName || '待指派'}
          </span>
          {Boolean(node.dependsOnKeys?.length) && (
            <small>前置任务 · {node.dependsOnKeys?.map((key) => titleByKey.get(key) || key).join('、')}</small>
          )}
        </li>
      ))}
    </ul>
  );
}
