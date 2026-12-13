import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCostUsd,
  formatDurationMs,
  resolveEngineInstallAction,
  resolveThreadSidebarMetric,
  splitUnifiedPatchByFile,
} from '../../web/src/features/team/team-display.ts';
import {
  buildMergeHunks,
  composeMergedText,
  countUnresolvedHunks,
  hasRawConflictMarkers,
} from '../../web/src/features/team/team-merge-hunks.ts';
import {
  createWebglFocusPool,
  MAX_WEBGL_LEASES,
} from '../../web/src/features/team/team-webgl-pool.ts';

function sampleThread(overrides = {}) {
  return {
    id: 'th-1',
    seqNo: 1,
    workspace: '/repo',
    kind: 'standalone',
    parentThreadId: '',
    title: '实现线程状态机',
    description: '',
    acceptanceCriteria: '',
    displayState: 'pending',
    internalSubstate: 'queued',
    botPresetId: '',
    engineId: 'pi-studio',
    model: '',
    reasoning: 'default',
    permissionMode: 'workspace_auto',
    isolation: 'worktree',
    worktreeId: '',
    branchName: '',
    baseBranch: 'main',
    executionHostId: 'local',
    engineSessionId: '',
    durableConversationId: '',
    inputKeys: [],
    resultEnvelope: null,
    verifyStatus: 'none',
    verifySummary: {},
    reviewVerdict: '',
    addedLines: 0,
    removedLines: 0,
    changedFiles: 0,
    totalTokens: 0,
    totalCostUsd: 0,
    autoRelayCount: 0,
    autoAdvance: true,
    winnerThreadId: '',
    lastError: '',
    createdAt: 1000,
    updatedAt: 1000,
    dependsOnIds: [],
    ...overrides,
  };
}

test('resolveThreadSidebarMetric prioritizes needs_you > running > ready diff > pending > settled', () => {
  assert.deepEqual(
    resolveThreadSidebarMetric(sampleThread({ displayState: 'needs_you', internalSubstate: 'awaiting_permission' })),
    { text: '待授权', tone: 'warning' },
  );
  assert.deepEqual(
    resolveThreadSidebarMetric(sampleThread({ displayState: 'needs_you', internalSubstate: 'awaiting_plan_approval' })),
    { text: '待批方案', tone: 'warning' },
  );
  assert.deepEqual(
    resolveThreadSidebarMetric(sampleThread({ displayState: 'needs_you', internalSubstate: 'failed' })),
    { text: '失败', tone: 'danger' },
  );

  // Orchestrator running shows child progress ratio
  const parent = sampleThread({ kind: 'orchestrator', displayState: 'running', updatedAt: 1000 });
  const children = [
    sampleThread({ id: 'c1', displayState: 'ready' }),
    sampleThread({ id: 'c2', displayState: 'running' }),
    sampleThread({ id: 'c3', displayState: 'settled' }),
  ];
  assert.deepEqual(resolveThreadSidebarMetric(parent, children, 61_000), { text: '2/3', tone: 'accent' });

  // Leaf running shows elapsed duration
  assert.deepEqual(
    resolveThreadSidebarMetric(sampleThread({ displayState: 'running', updatedAt: 1000 }), [], 121_000),
    { text: '2m', tone: 'accent' },
  );

  // Ready with diff shows +add -del
  const readyDiff = resolveThreadSidebarMetric(sampleThread({
    displayState: 'ready',
    addedLines: 45,
    removedLines: 12,
  }));
  assert.equal(readyDiff.tone, 'success');
  assert.deepEqual(readyDiff.diff, { added: 45, removed: 12 });

  // Pending with deps shows 等上游
  assert.deepEqual(
    resolveThreadSidebarMetric(sampleThread({ displayState: 'pending', dependsOnIds: ['th-0'] })),
    { text: '等上游', tone: 'neutral' },
  );

  // Settled merged
  assert.deepEqual(
    resolveThreadSidebarMetric(sampleThread({ displayState: 'settled', internalSubstate: 'merged' })),
    { text: '已合并', tone: 'neutral' },
  );
});

test('splitUnifiedPatchByFile splits standard, spaced, and UTF-8 octal-escaped git diff paths', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git "a/docs/my file.md" "b/docs/my file.md"',
    '--- "a/docs/my file.md"',
    '+++ "b/docs/my file.md"',
    '@@ -1 +1 @@',
    '-x',
    '+y',
  ].join('\n');
  const map = splitUnifiedPatchByFile(patch);
  assert.ok(map['src/a.ts']?.includes('+new'));
  assert.ok(map['docs/my file.md']?.includes('+y'));
});

test('formatDurationMs, formatCostUsd, and resolveEngineInstallAction format accurately', () => {
  assert.equal(formatDurationMs(400), '<1s');
  assert.equal(formatDurationMs(75_000), '1m 15s');
  assert.equal(formatCostUsd(0), '$0.00');
  assert.equal(formatCostUsd(0.0042), '$0.0042');
  assert.equal(formatCostUsd(1.25), '$1.25');

  assert.deepEqual(
    resolveEngineInstallAction({ installCommand: 'npm install -g @anthropic-ai/claude-code', installHint: 'Claude' }),
    { kind: 'command', command: 'npm install -g @anthropic-ai/claude-code', hint: 'Claude' },
  );
  assert.deepEqual(
    resolveEngineInstallAction({ installCommand: '', installHint: '通过桌面端安装' }),
    { kind: 'note', hint: '通过桌面端安装' },
  );
});

test('three-way merge hunks compose clean output and clear conflict markers', () => {
  const ours = 'line1\nours-change\nline3\n';
  const theirs = 'line1\ntheirs-change\nline3\n';
  const { hunks, trailingNewline } = buildMergeHunks(ours, theirs);
  const conflict = hunks.find((h) => h.kind === 'conflict');
  assert.ok(conflict);
  assert.equal(countUnresolvedHunks(hunks, { [conflict.id]: 'pending' }), 1);
  assert.equal(countUnresolvedHunks(hunks, { [conflict.id]: 'theirs' }), 0);

  const merged = composeMergedText(hunks, { [conflict.id]: 'theirs' }, trailingNewline);
  assert.equal(hasRawConflictMarkers(merged), false);
  assert.equal(merged, theirs);
});

test('WebGL LRU focus pool strictly caps active contexts to MAX_WEBGL_LEASES', () => {
  const pool = createWebglFocusPool(MAX_WEBGL_LEASES);
  const released = [];
  pool.acquire('t1', { release: () => released.push('t1') });
  pool.acquire('t2', { release: () => released.push('t2') });
  assert.equal(pool.size(), 2);
  pool.acquire('t3', { release: () => released.push('t3') });
  assert.equal(pool.size(), 2);
  assert.deepEqual(released, ['t1']);
  assert.deepEqual(pool.activeIds(), ['t2', 't3']);
  pool.releaseAll();
  assert.equal(pool.size(), 0);
});
