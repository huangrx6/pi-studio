const { builtinToolContributions } = require('../tools/index.cjs');

module.exports = Object.freeze([
  {
    id: 'studio-team',
    tier: 'system',
    name: 'Studio 多智能体团队协作',
    version: '1.0.0',
    description: '提供线程上下文、共享黑板、点对点协作、人工求助、计划提案与审阅批注工具。',
    runtimeName: 'studio-team',
    runtimeNames: ['studio-team'],
    permissions: ['agent.tools', 'agent.sections'],
    requires: ['builtin:studio-subagents', 'builtin:studio-permissions'],
    contributes: {
      tools: builtinToolContributions([
        'team_read_context',
        'team_publish_result',
        'team_read_blackboard',
        'team_ask_human',
        'team_ask_peer',
        'team_propose_plan',
        'team_submit_review_notes',
      ]),
    },
  },
]);
