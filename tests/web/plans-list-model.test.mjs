import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PLAN_STATUS_FILTERS,
  countPlanStatuses,
  filterPlans,
  paginatePlans,
  permissionModeLabel,
  planScopeLabel,
  planStatusLabel,
} from '../../web/src/features/plans/plans-list-model.ts';

function makePlan(overrides = {}) {
  return {
    id: 'plan-1',
    projectCwd: '/Users/dev/app',
    workspace: '/Users/dev/app',
    workdir: '/Users/dev/app',
    outputDir: '',
    readRoots: [],
    name: 'Daily Build Check',
    prompt: 'Run test suite',
    schedule: { kind: 'daily', time: '09:00', zone: 'UTC' },
    misfirePolicy: 'coalesce',
    permissionPolicy: { mode: 'safe' },
    modelRef: '',
    status: 'active',
    nextAt: 1_700_000_000_000,
    consecutiveFailures: 0,
    pauseReason: '',
    retentionCount: 30,
    retentionDays: 90,
    retentionMaxMb: 512,
    activeRunId: null,
    runStatus: null,
    ...overrides,
  };
}

test('countPlanStatuses and filterPlans support status pills, standalone vs project scope, and keyword search', () => {
  const plans = [
    makePlan({ id: 'p1', name: 'Project CI', status: 'active', projectCwd: '/repo/a' }),
    makePlan({ id: 'p2', name: 'AI Digest', status: 'needs_confirmation', projectCwd: null, modelRef: 'anthropic/claude-sonnet' }),
    makePlan({ id: 'p3', name: 'Nightly Backup', status: 'paused', projectCwd: '/repo/b', pauseReason: '连续失败 3 次' }),
    makePlan({ id: 'p4', name: 'One-off Release', status: 'completed', projectCwd: '/repo/a' }),
  ];

  assert.equal(PLAN_STATUS_FILTERS.length, 5);
  assert.deepEqual(countPlanStatuses(plans), {
    all: 4,
    active: 1,
    needs_confirmation: 1,
    paused: 1,
    completed: 1,
  });

  assert.deepEqual(filterPlans(plans, { statusFilter: 'needs_confirmation' }).map((p) => p.id), ['p2']);
  assert.deepEqual(filterPlans(plans, { scopeFilter: 'standalone' }).map((p) => p.id), ['p2']);
  assert.deepEqual(filterPlans(plans, { scopeFilter: '/repo/a' }).map((p) => p.id), ['p1', 'p4']);
  assert.deepEqual(filterPlans(plans, { query: 'claude-sonnet' }).map((p) => p.id), ['p2']);
  assert.deepEqual(filterPlans(plans, { query: '连续失败' }).map((p) => p.id), ['p3']);
  assert.deepEqual(filterPlans(plans, { query: '独立计划' }).map((p) => p.id), ['p2']);
});

test('paginatePlans clamps out-of-range pages and labels cover standalone scope, permission modes, and statuses', () => {
  const items = Array.from({ length: 23 }, (_, i) => ({ id: `p-${i + 1}` }));
  const page1 = paginatePlans(items, 1, 10);
  assert.equal(page1.items.length, 10);
  assert.equal(page1.page, 1);
  assert.equal(page1.totalPages, 3);

  const page3 = paginatePlans(items, 99, 10);
  assert.equal(page3.page, 3);
  assert.equal(page3.items.length, 3);
  assert.equal(page3.items[0].id, 'p-21');

  assert.equal(planScopeLabel({ projectCwd: null, workspace: '/tmp/managed' }, (cwd) => cwd), '独立计划');
  assert.equal(planScopeLabel({ projectCwd: '/repo/a', workspace: '/repo/a' }, () => 'Repo A'), 'Repo A');
  assert.equal(permissionModeLabel('safe'), '安全模式');
  assert.equal(permissionModeLabel('workspace'), '工作区模式');
  assert.equal(permissionModeLabel('custom'), '自定义权限');
  assert.equal(planStatusLabel({ status: 'needs_confirmation', runStatus: null }), '待确认风险');
  assert.equal(planStatusLabel({ status: 'active', runStatus: 'running' }), '运行中');
});
