import test from 'node:test';
import assert from 'node:assert/strict';
import { progressStart, progressSteps, summarizeBoardTools } from '../../web/src/features/team/board-progress.ts';
import { layoutArchitectureFlow } from '../../web/src/features/team/board-flow.ts';
import { answerLayout } from '../../web/src/features/team/board-local.ts';
import { orderedRows } from '../../web/src/features/team/board-table.ts';
import { intervalChange, trendShape } from '../../web/src/features/team/board-trend.ts';
import { metricBars, metricDifference } from '../../web/src/features/team/board-metrics.ts';

test('metric comparisons distinguish relative percentages from points and reject missing baselines', () => {
  assert.equal(metricDifference(72, 87, '%', false), '+15 个百分点');
  assert.equal(metricDifference(72, 87, '%', true), '+20.83%');
  assert.equal(metricDifference(860, 510, '毫秒', true), '−40.7%');
  assert.equal(metricDifference(.3, .2, '秒', false), '−0.1 秒');
  assert.equal(metricDifference(0, 3, '次', false), '+3 次');
  assert.equal(metricDifference(0, 3, '次', true), '基准为零');
  assert.equal(metricDifference(-1, 4, '℃', true), '基准为负');
  assert.equal(metricDifference(null, 0, 'MB', false), '缺少数据');
  assert.equal(metricDifference(5, null, 'MB', true), '缺少数据');
  assert.equal(metricDifference(5, 5, '', true), '持平');
  assert.equal(metricDifference(50000, 50001, '', true), '上升不足 0.01%');
});

test('bar pairs share a zero axis across positive, negative and missing readings', () => {
  assert.deepEqual(metricBars(-2, 6), {
    zero: '25%', before: { left: '0%', width: '25%' }, after: { left: '25%', width: '75%' },
  });
  assert.equal(metricBars(-1, -2).zero, '100%');
  assert.equal(metricBars(0, 0).after.width, '0%');
  assert.equal(metricBars(null, 12).after.width, '100%');
  assert.equal(metricBars(-Number.MAX_VALUE, Number.MAX_VALUE).zero, '50%');
});

test('a lower baseline and a rebound in the final interval can coexist', () => {
  const before = [128, 102, 120], after = [91, 80, 83];
  assert.ok(after.every((n, i) => n < before[i]));
  assert.equal(trendShape(before), '先降后升');
  assert.equal(trendShape(after), '先降后升');
  assert.equal(intervalChange(after[0], after[1]), '−11');
  assert.equal(intervalChange(after[1], after[2]), '+3');
  assert.equal(trendShape([5, 7, 3, 4]), '有升有降');
  assert.equal(trendShape([5, 7, 7, 4]), '先升后降');
  assert.equal(trendShape([5, 5, 5]), '全程持平');
  assert.equal(trendShape([5, 5, 3]), '下降或持平');
  assert.equal(trendShape([-2, 0, 1]), '逐项上升');
  assert.equal(trendShape([1, 0, -2]), '逐项下降');
});

test('missing samples never join neighbors and numeric changes preserve zero and sign', () => {
  assert.equal(trendShape([-2, 0, null, 1.5, 1.5]), '数据有缺失');
  assert.equal(trendShape([1]), '');
  assert.equal(intervalChange(null, 1.5), '缺数据');
  assert.equal(intervalChange(0, null), '缺数据');
  assert.equal(intervalChange(-2, 0), '+2');
  assert.equal(intervalChange(0, 0), '持平');
  assert.equal(intervalChange(0.3, 0.2), '−0.1');
  assert.equal(intervalChange(1e-10, 2e-10), '+1e-10');
  assert.equal(intervalChange(NaN, 0), '缺数据');
});

test('answer sections keep full Markdown, intro, nested lists and code together', () => {
  const code = '\n\n```md\n## not a heading\n```';
  const layout = answerLayout('摘要\n\n## 变化\n- 项目\n  - 范围' + code + '\n\n## 限制\n还未验证。');
  assert.equal(layout.intro, '摘要');
  assert.deepEqual(layout.panels, [
    { title: '变化', body: '- 项目\n  - 范围' + code },
    { title: '限制', body: '还未验证。' },
  ]);
});

test('only explicit ordered steps imply a sequence', () => {
  const steps = answerLayout('1. **读取**：索引\n2. **排序**：按时间');
  assert.equal(steps.sequence, true);
  assert.equal(steps.panels[1].body, '按时间');
  const long = Array.from({ length: 12 }, (_, i) => (i + 1) + '. **检查**：文件 ' + i).join('\n');
  assert.equal(answerLayout(long).panels.length, 12);
  assert.equal(answerLayout(long.replace(/^1\./, '3.')), undefined);
  assert.equal(answerLayout('- **读取**：索引\n- **排序**：按时间').sequence, false);
  assert.equal(answerLayout('**修改前**\n\n不排序\n\n**修改后**\n\n排序').panels.length, 2);
});

test('unstructured answers, partial headings and shared definitions use the intact Markdown', () => {
  for (const text of ['完成。', '## 第一项\n已完成\n## 第二项', '1. 普通\n2. 列表',
    '## 一\n[文件][doc]\n## 二\n摘要\n\n[doc]: https://example.org']) {
    assert.equal(answerLayout(text), undefined);
  }
});

test('task status and names remain independent of calls, an interrupted task never appears complete', () => {
  const todos = [{ title: '查找入口', status: 'completed' }, { title: '修改界面', status: 'in_progress' }];
  const tools = [{ name: 'read', status: 'done' }];
  const { taskSteps, callSteps } = progressSteps(todos, tools, true);
  assert.deepEqual(taskSteps.map(t => t.state), ['done', 'running']);
  assert.deepEqual(callSteps.map(t => t.state), ['done']);
  assert.equal(progressSteps(todos, tools, false).taskSteps[1].state, 'stopped');
  assert.deepEqual(progressSteps([], [], true), { taskSteps: [], callSteps: [] });
});

test('only group adjacent equal public activities with equal outcomes', () => {
  const read = { name: 'read', status: 'done', file: 'notes.md' };
  const result = progressSteps(undefined, [read, read, { ...read, status: 'failed' }, read], false);
  assert.deepEqual(result.callSteps.map(s => [s.state, s.count]), [['done', 2], ['failed', 1], ['done', 1]]);
  assert.deepEqual(result.callSteps.map(s => s.callIndex), [0, 2, 3]);
  assert.ok(!JSON.stringify(result).includes(read.file));
});

test('board table keeps row identity and missing values last in both directions', () => {
  const columns = [
    { label: '项', data: ['release 2', 'release 12', 'release 10', 'extra'] },
    { label: '时间', type: 'number', data: ['3.2', -4.1, 11] },
  ];
  const original = structuredClone(columns);
  assert.deepEqual(orderedRows(columns, '', { column: 1, descending: false }), [1, 0, 2, 3]);
  assert.deepEqual(orderedRows(columns, '', { column: 1, descending: true }), [2, 0, 1, 3]);
  assert.deepEqual(orderedRows(columns, 'RELEASE', { column: 0, descending: false }), [0, 2, 1]);
  assert.deepEqual(orderedRows(columns, '3.2'), [0]);
  assert.deepEqual(orderedRows(columns, ''), [0, 1, 2, 3]);
  assert.deepEqual(columns, original);
});

test('compact progress keeps the running task and its successor, or focuses an earlier failure', () => {
  const steps = Array.from({ length: 9 }, (_, i) => ({ label: String(i), state: 'done', count: 1 }));
  assert.equal(progressStart([]), 0);
  assert.equal(progressStart(steps), 4);
  steps[1].state = 'failed';
  assert.equal(progressStart(steps), 0);
  steps[6].state = 'running';
  assert.equal(progressStart(steps), 3);
  steps[8].state = 'idle';
  assert.equal(progressStart(steps.slice(6)), 0);
});

test('live duplicate calls stay independent until settlement, including a failed or interrupted retry', () => {
  const read = { name: 'read', status: 'completed' };
  const calls = [read, read, { ...read, status: 'failed' }, { ...read, status: 'running' }];
  const { callSteps } = progressSteps([], calls, true);
  assert.deepEqual(callSteps.map(step => step.state), ['done', 'done', 'failed', 'running']);
  assert.equal(new Set(callSteps.map(step => step.key)).size, 4);
  assert.deepEqual(progressSteps([], calls, false).callSteps.map(step => step.state), ['done', 'failed', 'stopped']);
});

test('live task identity follows the task and a pending task never lights up on settlement', () => {
  const tasks = [
    { id: 7, title: '收集资料', status: 'active', activeForm: '正在收集资料' },
    { id: 8, title: '查看来源', status: 'pending' },
    { id: 9, title: '移除', status: 'deleted' },
  ];
  const { taskSteps } = progressSteps(tasks, [], true);
  assert.equal(taskSteps[0].activeForm, '正在收集资料');
  assert.deepEqual(taskSteps.map(step => step.state), ['running', 'idle']);
  const reversed = progressSteps(tasks.toReversed(), [], false).taskSteps;
  assert.equal(taskSteps[0].key, reversed[1].key);
  assert.deepEqual(reversed.map(step => step.state), ['idle', 'stopped']);
});

test('board tool summary filters todo noise, groups categories, and preserves failures', () => {
  const summary = summarizeBoardTools([
    { name: 'todo', label: '更新任务', status: 'done' },
    { name: 'read', label: '读取文件', status: 'done', file: 'a.ts' },
    { name: 'edit', label: '编辑文件', status: 'done', file: 'b.ts' },
    { name: 'command', label: '运行测试', status: 'failed', file: 'pnpm test' },
  ]);
  assert.equal(summary.totalCalls, 3);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.editCount, 1);
  assert.equal(summary.checkCount, 1);
  assert.equal(summary.readCount, 1);
  assert.equal(summary.failedItems.length, 1);
  assert.match(summary.summaryLine, /修改 1 个文件/);
  assert.match(summary.summaryLine, /执行命令 1 次/);
});

test('architecture flow lays out DAGs, groups, and cyclic feedback edges deterministically', () => {
  const dag = layoutArchitectureFlow(
    [
      { id: 'api', label: 'API 网关', role: '入口', group: '接入层', tone: 'accent' },
      { id: 'auth', label: '鉴权服务', group: '核心层' },
      { id: 'db', label: 'SQL 存储', group: '数据层' },
    ],
    [
      { from: 'api', to: 'auth', label: '校验' },
      { from: 'auth', to: 'db', label: '查询' },
      { from: 'db', to: 'api', label: '回流' },
    ],
    'LR',
  );
  assert.equal(dag.direction, 'LR');
  assert.equal(dag.nodes.length, 3);
  assert.equal(dag.edges.length, 3);
  assert.equal(dag.groups.length, 3);
  const [api, auth, db] = dag.nodes;
  assert.ok(api.x < auth.x && auth.x < db.x);
  assert.ok(dag.width > db.x + db.width);
  assert.ok(dag.edges.every(e => e.path.startsWith('M ')));
});
