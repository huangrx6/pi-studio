import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCostUsd,
  formatDurationMs,
  groupBoardTasks,
  groupRoomRuns,
  resolveEngineInstallAction,
  runStageOfStatus,
  splitUnifiedPatchByFile,
} from '../../web/src/features/team/team-display.ts';
import {
  applyRoomComposerTrigger,
  detectRoomComposerTrigger,
  filterRoomMentionBots,
} from '../../web/src/features/team/team-room-mentions.ts';
import {
  buildMergeHunks,
  composeMergedText,
  countUnresolvedHunks,
  hasRawConflictMarkers,
} from '../../web/src/features/team/team-merge-hunks.ts';
import { getTaskProgress } from '../../web/src/features/team/team-task-workbench-state.ts';

function sampleTask(overrides = {}) {
  return {
    id: 't-1',
    seqNo: 1,
    workspace: '/repo',
    roomId: '',
    parentTaskId: '',
    fanoutGroupId: '',
    fanoutLabel: '',
    title: '实现看板状态机',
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

test('task workbench distinguishes prerequisites, human decisions, and acceptance', () => {
  assert.equal(getTaskProgress(sampleTask(), false, false).title, '待指派');
  assert.equal(getTaskProgress(sampleTask({ status: 'queued' }), true, false).title, '等待调度');
  const waiting = getTaskProgress(sampleTask({ status: 'queued', blockedByOpenIds: ['t-2'] }), true, false);
  assert.equal(waiting.title, '等待前置任务');
  assert.equal(waiting.tab, 'live');
  assert.equal(getTaskProgress(sampleTask({ status: 'blocked' }), true, true).title, '等待人工决定');
  assert.equal(getTaskProgress(sampleTask({ status: 'in_review' }), true, false).tab, 'diff');
});

test('groupBoardTasks hides empty planning column and groups active sub-states together', () => {
  const tasks = [
    sampleTask({ id: '1', seqNo: 1, status: 'backlog' }),
    sampleTask({ id: '2', seqNo: 2, status: 'in_progress' }),
    sampleTask({ id: '3', seqNo: 3, status: 'blocked' }),
    sampleTask({ id: '4', seqNo: 4, status: 'in_review' }),
    sampleTask({ id: '5', seqNo: 5, status: 'cancelled' }),
  ];
  const cols = groupBoardTasks(tasks);
  assert.deepEqual(cols.map((c) => c.id), ['backlog', 'active', 'in_review', 'done']);
  assert.equal(cols.find((c) => c.id === 'active')?.tasks.length, 2);

  const withPlanning = groupBoardTasks([...tasks, sampleTask({ id: '6', seqNo: 6, status: 'planning' })]);
  assert.deepEqual(withPlanning.map((c) => c.id), ['backlog', 'planning', 'active', 'in_review', 'done']);
});

test('groupRoomRuns maps 10 internal statuses into 5 concise user-facing Run stages', () => {
  assert.equal(runStageOfStatus('blocked'), 'needs_you');
  assert.equal(runStageOfStatus('changes_requested'), 'needs_you');
  assert.equal(runStageOfStatus('in_progress'), 'running');
  assert.equal(runStageOfStatus('auto_reviewing'), 'running');
  assert.equal(runStageOfStatus('planning'), 'running');
  assert.equal(runStageOfStatus('in_review'), 'in_review');
  assert.equal(runStageOfStatus('backlog'), 'pending');
  assert.equal(runStageOfStatus('queued'), 'pending');
  assert.equal(runStageOfStatus('done'), 'done');
  assert.equal(runStageOfStatus('cancelled'), null);

  const grouped = groupRoomRuns([
    sampleTask({ id: '1', seqNo: 1, status: 'done' }),
    sampleTask({ id: '2', seqNo: 2, status: 'blocked' }),
    sampleTask({ id: '3', seqNo: 3, status: 'in_progress' }),
    sampleTask({ id: '4', seqNo: 4, status: 'in_review' }),
    sampleTask({ id: '5', seqNo: 5, status: 'queued' }),
    sampleTask({ id: '6', seqNo: 6, status: 'cancelled' }),
  ]);
  assert.deepEqual(grouped.map((g) => g.stage), ['needs_you', 'running', 'in_review', 'pending', 'done']);
  assert.deepEqual(grouped.map((g) => g.label), ['需要你', '运行中', '待验收', '待处理', '已完成']);
});

test('groupBoardTasks filters by search query, bot, and priority', () => {
  const tasks = [
    sampleTask({ id: '1', seqNo: 11, title: '支付重构', priority: 'urgent', assigneeBotId: 'bot-a' }),
    sampleTask({ id: '2', seqNo: 12, title: '文档更新', priority: 'low', assigneeBotId: 'bot-b' }),
  ];
  const byQuery = groupBoardTasks(tasks, { query: '#11' });
  assert.equal(byQuery[0].tasks.length, 1);
  assert.equal(byQuery[0].tasks[0].id, '1');

  const byBot = groupBoardTasks(tasks, { botId: 'bot-b' });
  assert.equal(byBot[0].tasks.length, 1);
  assert.equal(byBot[0].tasks[0].id, '2');
});

test('splitUnifiedPatchByFile splits multi-file git diff patches cleanly', () => {
  const patch = [
    'diff --git a/a.ts b/a.ts',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/dir/b.ts b/dir/b.ts',
    '--- /dev/null',
    '+++ b/dir/b.ts',
    '@@ -0,0 +1 @@',
    '+hello',
  ].join('\n');
  const map = splitUnifiedPatchByFile(patch);
  assert.deepEqual(Object.keys(map).sort(), ['a.ts', 'dir/b.ts']);
  assert.match(map['a.ts'], /\+new/);
  assert.match(map['dir/b.ts'], /\+hello/);
});

test('splitUnifiedPatchByFile handles quoted paths with spaces and octal-escaped UTF-8', () => {
  const patch = [
    'diff --git "a/my file.ts" "b/my file.ts"',
    '--- "a/my file.ts"',
    '+++ "b/my file.ts"',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git "a/\\346\\226\\207.ts" "b/\\346\\226\\207.ts"',
    '--- /dev/null',
    '+++ "b/\\346\\226\\207.ts"',
    '@@ -0,0 +1 @@',
    '+hello',
  ].join('\n');
  const map = splitUnifiedPatchByFile(patch);
  assert.deepEqual(Object.keys(map).sort(), ['my file.ts', '文.ts']);
  assert.match(map['my file.ts'], /\+new/);
  assert.match(map['文.ts'], /\+hello/);
});

test('splitUnifiedPatchByFile returns empty object for empty or headerless input', () => {
  assert.deepEqual(splitUnifiedPatchByFile(''), {});
  assert.deepEqual(splitUnifiedPatchByFile('not a diff'), {});
});

test('formatDurationMs and formatCostUsd format cleanly', () => {
  assert.equal(formatDurationMs(400), '<1s');
  assert.equal(formatDurationMs(65_000), '1m 5s');
  assert.equal(formatCostUsd(0), '$0.00');
  assert.equal(formatCostUsd(0.0025), '$0.0025');
  assert.equal(formatCostUsd(1.423), '$1.42');
});

test('room composer @ mention and / command triggers handle spaces in bot names and close after completion', () => {
  const names = ['OpenCode 全栈工程师', 'Pi Studio 架构审阅官'];
  const bare = detectRoomComposerTrigger('@', 1, names);
  assert.deepEqual(bare, { kind: 'mention', start: 0, end: 1, query: '' });

  const partial = detectRoomComposerTrigger('请 @OpenCode 全', 13, names);
  assert.deepEqual(partial, { kind: 'mention', start: 2, end: 13, query: 'OpenCode 全' });

  const applied = applyRoomComposerTrigger('请 @OpenCode 全', partial, '@OpenCode 全栈工程师');
  assert.equal(applied.nextText, '请 @OpenCode 全栈工程师 ');
  assert.equal(detectRoomComposerTrigger(applied.nextText, applied.nextCursor, names), null);

  const following = `${applied.nextText}帮我看下接口`;
  assert.equal(detectRoomComposerTrigger(following, following.length, names), null);

  const slash = detectRoomComposerTrigger('/pl', 3, names);
  assert.deepEqual(slash, { kind: 'command', start: 0, end: 3, query: 'pl' });

  const filtered = filterRoomMentionBots([
    { id: '1', name: 'Pi Studio 架构审阅官', title: '架构师', engineId: 'pi-studio', roleKind: 'reviewer' },
    { id: '2', name: 'OpenCode 全栈工程师', title: '全栈', engineId: 'opencode', roleKind: 'worker' },
  ], 'open');
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, '2');
});

test('merge hunk engine aligns equal/conflict blocks and composes live merged output from user picks', () => {
  const ours = 'line 1\nconst a = 1;\nline 3\nconst b = "left";\nline 5\n';
  const theirs = 'line 1\nconst a = 2;\nline 3\nconst b = "right";\nline 5\n';
  const { hunks, trailingNewline } = buildMergeHunks(ours, theirs);
  const conflicts = hunks.filter((h) => h.kind === 'conflict');
  assert.equal(conflicts.length, 2);
  assert.equal(countUnresolvedHunks(hunks, {}), 2);

  // Pick left for hunk 1, both (left then right) for hunk 2.
  const choices = {
    [conflicts[0].id]: 'ours',
    [conflicts[1].id]: 'both_lt',
  };
  assert.equal(countUnresolvedHunks(hunks, choices), 0);
  const merged = composeMergedText(hunks, choices, trailingNewline);
  assert.equal(hasRawConflictMarkers(merged), false);
  assert.equal(merged, 'line 1\nconst a = 1;\nline 3\nconst b = "left";\nconst b = "right";\nline 5\n');
});

test('resolveEngineInstallAction distinguishes runnable shell commands from descriptive install notes', () => {
  assert.deepEqual(
    resolveEngineInstallAction({
      installHint: '通过 Antigravity 官方安装包安装 agy CLI',
      installCommand: '',
    }),
    { kind: 'note', hint: '通过 Antigravity 官方安装包安装 agy CLI' },
  );

  assert.deepEqual(
    resolveEngineInstallAction({
      installHint: 'curl -fsSL https://opencode.ai/install | bash 或 npm install -g opencode-ai',
      installCommand: 'curl -fsSL https://opencode.ai/install | bash',
    }),
    {
      kind: 'command',
      command: 'curl -fsSL https://opencode.ai/install | bash',
      hint: 'curl -fsSL https://opencode.ai/install | bash 或 npm install -g opencode-ai',
    },
  );

  // Legacy payloads without installCommand still avoid exposing Chinese prose as a copyable command.
  assert.deepEqual(
    resolveEngineInstallAction({ installHint: '通过 AWS Kiro 官方脚本安装 kiro-cli' }),
    { kind: 'note', hint: '通过 AWS Kiro 官方脚本安装 kiro-cli' },
  );
  assert.deepEqual(
    resolveEngineInstallAction({ installHint: 'npm install -g @openai/codex' }),
    { kind: 'command', command: 'npm install -g @openai/codex', hint: 'npm install -g @openai/codex' },
  );
  assert.deepEqual(resolveEngineInstallAction({ installHint: '', installCommand: '' }), { kind: 'none' });
});
