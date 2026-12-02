import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TEAM_DAG_MAX_HEIGHT,
  TEAM_DAG_MIN_HEIGHT,
  buildTeamDagGraph,
  dagCanvasHeight,
  dagEdgeState,
} from '../../web/src/features/team/team-dag-layout.ts';

function sampleTask(overrides = {}) {
  return {
    id: 't-1',
    seqNo: 1,
    workspace: '/repo',
    roomId: '',
    parentTaskId: '',
    fanoutGroupId: '',
    fanoutLabel: '',
    title: '核心任务',
    description: '',
    acceptanceCriteria: '',
    planMarkdown: '',
    requirePlanApproval: false,
    priority: 'medium',
    status: 'backlog',
    assigneeBotId: 'bot-1',
    reviewerBotId: '',
    conversationId: '',
    worktreeId: '',
    branchName: '',
    baseBranch: '',
    verifyStatus: 'none',
    verifySummary: {},
    reviewVerdict: '',
    totalTokens: 0,
    totalCostUsd: 0,
    lastError: '',
    sortOrder: 1,
    createdAt: 1,
    updatedAt: 1,
    dependsOnIds: [],
    blockedByOpenIds: [],
    latestRun: null,
    worktreeStatus: '',
    ...overrides,
  };
}

test('buildTeamDagGraph returns empty graph when tasks are empty or all cancelled', () => {
  assert.deepEqual(buildTeamDagGraph([]), { nodes: [], edges: [], width: 0, height: 0 });
  assert.deepEqual(
    buildTeamDagGraph([sampleTask({ id: 'c1', status: 'cancelled' })]),
    { nodes: [], edges: [], width: 0, height: 0 },
  );
});

test('buildTeamDagGraph lays out upstream tasks to the left of downstream dependents with status edges', () => {
  const tasks = [
    sampleTask({ id: 'api', seqNo: 1, title: '定义契约', status: 'done' }),
    sampleTask({ id: 'ui', seqNo: 2, title: '前端联调', status: 'in_progress', dependsOnIds: ['api'] }),
    sampleTask({ id: 'qa', seqNo: 3, title: '集成验收', status: 'blocked', dependsOnIds: ['ui', 'missing-id', 'qa'] }),
  ];

  const graph = buildTeamDagGraph(tasks);
  assert.equal(graph.nodes.length, 3);
  assert.equal(graph.edges.length, 2);

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.ok(byId.get('api').position.x < byId.get('ui').position.x);
  assert.ok(byId.get('ui').position.x < byId.get('qa').position.x);

  const edgeApiUi = graph.edges.find((e) => e.id === 'api->ui');
  const edgeUiQa = graph.edges.find((e) => e.id === 'ui->qa');
  assert.equal(edgeApiUi.animated, true);
  assert.equal(edgeApiUi.className, 'team-dag-edge is-active');
  assert.equal(edgeUiQa.animated, false);
  assert.equal(edgeUiQa.className, 'team-dag-edge is-blocked');
});

test('dagEdgeState and dagCanvasHeight enforce bounds and state semantics', () => {
  assert.equal(dagEdgeState('done', 'in_progress'), 'active');
  assert.equal(dagEdgeState('done', 'done'), 'done');
  assert.equal(dagEdgeState('blocked', 'queued'), 'blocked');
  assert.equal(dagEdgeState('backlog', 'backlog'), 'pending');

  assert.equal(dagCanvasHeight(0), TEAM_DAG_MIN_HEIGHT);
  assert.equal(dagCanvasHeight(9999), TEAM_DAG_MAX_HEIGHT);
});
