import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTION_STATUS_LABELS,
  RUN_STATUS_FILTERS,
  actionCategoryLabel,
  countRunStatuses,
  filterPlanRuns,
  formatArtifactSize,
  formatRunDuration,
  stripMarkdownPreview,
  summarizeActionCounts,
} from '../../web/src/features/plans/plan-runs-model.ts';

function makeRun(overrides = {}) {
  return {
    id: 'run-1',
    planId: 'plan-1',
    projectCwd: '/Users/dev/project-a',
    workspace: '/Users/dev/project-a',
    workdir: '/Users/dev/project-a',
    outputDir: '',
    name: 'Daily Build Check',
    prompt: 'Run tests',
    trigger: 'scheduled',
    dueAt: 1_700_000_000_000,
    queuedAt: 1_700_000_000_000,
    startedAt: 1_700_000_001_000,
    finishedAt: 1_700_000_076_000,
    status: 'succeeded',
    detail: 'All tests passed.',
    reportSummary: 'All tests passed.',
    configSnapshot: null,
    artifacts: [],
    modelRef: 'anthropic/claude-sonnet',
    runDir: '',
    legacy: false,
    needsReviewLock: false,
    policyBlockedCount: 0,
    sessionId: 'run-1',
    ...overrides,
  };
}

test('countRunStatuses and filterPlanRuns group running/queued, highlight needs_review, and search across name/summary/model/project', () => {
  const runs = [
    makeRun({ id: 'r1', status: 'succeeded', name: 'Daily Build', modelRef: 'anthropic/claude-sonnet' }),
    makeRun({ id: 'r2', status: 'needs_review', name: 'CRM Sync', projectCwd: null, reportSummary: 'External action unknown' }),
    makeRun({ id: 'r3', status: 'running', name: 'Live Digest', finishedAt: null }),
    makeRun({ id: 'r4', status: 'queued', name: 'Queued Job', startedAt: null, finishedAt: null }),
    makeRun({ id: 'r5', status: 'failed', name: 'Broken Check', detail: 'HTTP 503' }),
    makeRun({ id: 'r6', status: 'cancelled', name: 'Stopped Check' }),
  ];

  assert.equal(RUN_STATUS_FILTERS.length, 6);
  const counts = countRunStatuses(runs);
  assert.deepEqual(counts, {
    all: 6,
    needs_review: 1,
    running: 2,
    succeeded: 1,
    failed: 1,
    cancelled: 1,
  });

  assert.deepEqual(filterPlanRuns(runs, { statusFilter: 'running' }).map((r) => r.id), ['r3', 'r4']);
  assert.deepEqual(filterPlanRuns(runs, { statusFilter: 'needs_review' }).map((r) => r.id), ['r2']);
  assert.deepEqual(filterPlanRuns(runs, { query: '独立计划' }).map((r) => r.id), ['r2']);
  assert.deepEqual(filterPlanRuns(runs, { query: 'claude-sonnet' }).map((r) => r.id), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  assert.deepEqual(filterPlanRuns(runs, { query: '503' }).map((r) => r.id), ['r5']);
});

test('formatRunDuration, formatArtifactSize, and action audit helpers produce crisp localized summaries', () => {
  assert.equal(formatRunDuration(null, null, 10_000), '');
  assert.equal(formatRunDuration(10_000, 10_400), '< 1 秒');
  assert.equal(formatRunDuration(10_000, 22_000), '12 秒');
  assert.equal(formatRunDuration(10_000, 145_000), '2 分 15 秒');
  assert.equal(formatRunDuration(0, 3_720_000), '1 小时 2 分');

  assert.equal(formatArtifactSize(512), '512 B');
  assert.equal(formatArtifactSize(4_300), '4.2 KB');
  assert.equal(formatArtifactSize(2 * 1024 * 1024), '2.0 MB');

  assert.equal(ACTION_STATUS_LABELS.unknown, '结果未知');
  assert.equal(actionCategoryLabel('messaging'), '消息发送');
  assert.equal(actionCategoryLabel('unknown'), '未标注工具');

  const summary = summarizeActionCounts([
    { id: '1', runId: 'r', conversationId: 'c', toolCallId: 't1', toolName: 'mcp_a', category: 'messaging', target: 'channel:#ops', summary: '', status: 'blocked', settlementInterrupted: false, createdAt: 1, finishedAt: 1, detail: '' },
    { id: '2', runId: 'r', conversationId: 'c', toolCallId: 't2', toolName: 'mcp_b', category: 'external_write', target: 'domain:example.com', summary: '', status: 'unknown', settlementInterrupted: true, createdAt: 2, finishedAt: 2, detail: '' },
    { id: '3', runId: 'r', conversationId: 'c', toolCallId: 't3', toolName: 'bash', category: 'shell', target: 'path:<workdir>', summary: '', status: 'succeeded', settlementInterrupted: false, createdAt: 3, finishedAt: 3, detail: '' },
  ]);
  assert.deepEqual(summary, { total: 3, unknown: 1, blocked: 1, executed: 1, failed: 0 });
});

test('stripMarkdownPreview removes raw markdown tables, code ticks, and emphasis', () => {
  const raw = '## 结论\n**当前计划运行在 `mode=safe` 白名单下**\n| 尝试 | 报错 |\n| --- | --- |\n| `bash` | 已拦截 |';
  const plain = stripMarkdownPreview(raw);
  assert.doesNotMatch(plain, /\*\*|`|---|\|/);
  assert.match(plain, /结论 当前计划运行在 mode=safe 白名单下/);
});
