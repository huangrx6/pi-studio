const { builtinToolContributions } = require('../tools/builtin-tool-contributions.cjs');

module.exports = Object.freeze([
  {
    id: 'studio-team',
    tier: 'system',
    name: 'Studio 多智能体团队协作',
    version: '1.0.0',
    description: '为多智能体团队任务会话提供上下文读取、透明群聊播报、受控 Peer 协作、人工升级求助、DAG 计划提案与自动初审批注工具。',
    runtimeName: 'studio-team',
    runtimeNames: ['studio-team'],
    permissions: ['agent.tools', 'agent.sections'],
    requires: ['builtin:studio-subagents', 'builtin:studio-permissions'],
    contributes: {
      tools: builtinToolContributions([
        'team_read_context',
        'team_post_update',
        'team_message_peer',
        'team_ask_human',
        'team_propose_dag',
        'team_submit_review_notes',
      ]),
    },
  },
]);
