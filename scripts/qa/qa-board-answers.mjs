// Exercise the actual board with synthetic public events in an isolated Electron profile.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import prompts from '../../electron/main/core/openui-prompt.cjs';
import { resizeToolHost } from './fixtures/tool-panel.mjs';
import { boardTopics } from './fixtures/board-tabs.mjs';
import { reportExample, metricExample } from './fixtures/board-components.mjs';
import { longCallHistory } from './fixtures/board-progress.mjs';

const out = path.resolve('.qa/board-answers');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'Studio');
await mkdir(workspace);
const errors = [];
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1410, 940, { development: process.argv.includes('--dev') }));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)')
    .run(workspace, 'Studio', now, now);
  const board = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const event = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,?,?,?,?,?,?)');
  function turn(thread, i, question, answer, parent, data = {}) {
    const id = thread + i;
    const from = { parentAnswerEventId: parent ? thread + parent + 'a' : null };
    event.run(id, thread, i * 2, 'user_message', question, JSON.stringify(from), 1, now + 2 * i);
    event.run(id + 'a', thread, i * 2 + 1, 'agent_turn', answer,
      JSON.stringify({ ...from, userEventId: id, ...data }), data.streaming ? 0 : 1, now + 2 * i + 1);
  }
  const question = '让搜索结果优先显示最近编辑的笔记';
  const add = (key, i, name, live = false) => board.run(key, workspace, i, name, name,
    live ? 'running' : 'ready', live ? 'running' : 'answered', 'standalone', now, now);
  const tool = (name, summary, id, status = 'done') => ({ kind: 'tool', id, name, summary, status });
  const steps = [tool('read', 'index.ts', '1'), tool('edit', 'search.ts', '2'), tool('bash', 'pnpm test', '3')];
  const block = prompts.OPENUI_PROMPT.split('## 示例\n')[1];
  add('demo', 1, '笔记搜索与索引');
  turn('demo', 1, '如何组织笔记搜索？', '优先匹配标题。', 0);
  turn('demo', 2, '按创建时间排序呢？', '按创建时间降序。', 1);
  turn('demo', 3, question, '排序规则已更新。\n\n' + block, 1, { steps });
  add('live', 2, '执行进度', true);
  const todos = ['检查排序逻辑', '加入编辑时间', '核对精确匹配', '验证离线模式'];
  turn('live', 1, question, '', 0, { streaming: true, steps: [...steps, tool('bash', 'pnpm run build', '4', 'failed')], todos: todos.map((title, i) =>
    ({ title, status: i < 2 ? 'done' : i === 2 ? 'in_progress' : 'pending' })) });
  add('md', 3, '普通回答');
  turn('md', 1, question, '同等相关度下，最近编辑的笔记优先。\n\n## 排序规则\n- 先匹配标题\n- 再按编辑时间排序\n\n## 例外情况\n没有编辑记录时，保留原有顺序。\n\n## 验证结果\n同名笔记测试通过。离线场景还未验证。\n\n## 相关文件\n- `search.ts` 排序逻辑\n- `index.ts` 索引入口', 0, { steps });
  add('flow', 4, '检索流程');
  turn('flow', 1, '从输入关键词到返回结果会经过哪些步骤？',
    '```openui\nroot = Card([hdr, flow])\nhdr = CardHeader("检索流程")\nflow = Steps([StepsItem("提取关键词", "按空格分隔输入。"), StepsItem("匹配笔记", "查找标题和正文。"), StepsItem("按时间排序", "同分时优先显示最近编辑的笔记。")])\n```', 0);
  add('tools', 5, '无计划执行', true);
  turn('tools', 1, question, '', 0, { streaming: true, steps: [
    tool('read', 'old.ts', '0', 'failed'), ...steps, tool('read', 'index.ts', '4'),
    tool('edit', 'index.ts', '5'), tool('bash', 'pnpm run build', '6', 'running'),
  ] });
  add('changes', 6, '排序对照');
  turn('changes', 1, '调整排序后有什么变化？', '## 修改前\n相关度相同的笔记按创建时间排序。\n\n## 修改后\n相关度相同的笔记按最近编辑时间排序。', 0);
  add('trend', 7, '延迟变化');
  const line = process.argv.includes('--deepseek')
    ? JSON.parse(await readFile(path.resolve('.qa/board-deepseek/trends.json'), 'utf8')).response
    : 'root = Card([CardHeader("延迟变化"), LineChart(["周一","周二","周三"],[Series("优化前",[128,102,120]),Series("优化后",[91,80,83])],"linear","日期","延迟（毫秒）")])';
  turn('trend', 1, '比较三天的延迟变化', '```openui\n' + line + '\n```', 0);
  add('pair', 8, '备份方式');
  const pair = process.argv.includes('--deepseek')
    ? JSON.parse(await readFile(path.resolve('.qa/board-deepseek/compare.json'), 'utf8')).response
    : 'root = Card([CardHeader("备份方式"), PairCompare("手动备份","自动备份",[CompareRow("触发方式","点击","每天"),CompareRow("导出 ZIP","支持","支持")])])';
  turn('pair', 1, '比较两种备份方式', '```openui\n' + pair + '\n```', 0);
  if (process.argv.includes('--deepseek')) {
    add('pipeline', 9, '日志处理');
    const pipeline = JSON.parse(await readFile(path.resolve('.qa/board-deepseek/pipeline.json'), 'utf8')).response;
    turn('pipeline', 1, '说明日志处理流程', '```openui\n' + pipeline + '\n```', 0);
  }
  add('tabs', 10, '能力分类');
  turn('tabs', 1, '你都会什么', '```openui\n' + boardTopics + '\n```', 0);
  add('history', 13, '批量检查记录', true);
  turn('history', 1, '核对本次修改和测试结果', '', 0, { streaming: true, steps: longCallHistory() });
  for (const [key, number, title, sample] of [
    ['verification', 11, '离线验收', reportExample],
    ['metrics', 12, '版本指标', metricExample],
  ]) {
    const response = process.argv.includes('--deepseek')
      ? JSON.parse(await readFile(path.resolve('.qa/board-deepseek', key + '.json'), 'utf8')).response : sample;
    add(key, number, title);
    turn(key, 1, title, '```openui\n' + response + '\n```', 0);
  }
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('pi:team-thread-diff');
    ipcMain.handle('pi:team-thread-diff', (_event, threadId) => {
      const files = threadId === 'demo' ? ['src/index.ts', 'src/search.ts', 'search.test.ts', 'README.md']
        .map((path, i) => ({ path, status: i === 2 ? 'added' : 'modified', added: 2, removed: 0, binary: false })) : [];
      return { threadId, changed: !!files.length, files, totalAdded: files.length * 2, totalRemoved: 0, changedFiles: files.length, patch: '' };
    });
  });
  db.exec('COMMIT');
  db.close();
  const open = async (name, theme) => {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    if (!await page.locator('.spatial-folder-open').count()) {
      await page.keyboard.press('ControlOrMeta+Backslash');
      await page.locator('.spatial-drawer-links').getByText('项目空间', { exact: true }).click();
    }
    await page.locator('.spatial-folder-open').filter({ hasText: 'Studio' }).click();
    await page.locator('.spatial-board-card').filter({ hasText: name }).click();
    await page.locator('.turn-card').first().waitFor();
  };
  const shot = async name => {
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled' });
    const bad = await page.locator('.progress-diagram,.answer-panels,.answer-panel-text,.answer-file-grid,.board-reading,.answer-insight,.answer-insight article').evaluateAll(els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(bad, []);
  };
  await open('能力分类', 'dark');
  const node = page.locator('.turn-card[data-node-id=tabs1]');
  await node.getByRole('tab', { name: '文档与知识' }).click();
  await node.getByText('知识库沉淀').waitFor();
  assert.equal(await page.locator('.board-detail-modal').count(), 0);
  await shot('tabs-node');
  await open('离线验收', 'dark');
  const reportNode = page.locator('.turn-card .answer-checks');
  await reportNode.getByRole('button', { name: /^失败/ }).click();
  await reportNode.getByText(/503/).waitFor();
  assert.equal(await reportNode.locator('article').count(), 1);
  await shot('checks-filtered');
  await reportNode.getByRole('button', { name: /追问/ }).click();
  await page.waitForFunction(() => document.querySelector('.weave-composer-editor')?.textContent?.includes('同步'));
  assert.equal(await page.locator('.turn-card').count(), 1);
  await open('版本指标', 'dark');
  const metricNode = page.locator('.turn-card .answer-metrics');
  await metricNode.getByRole('button', { name: '变化率' }).click();
  await metricNode.getByText('基准为零').waitFor();
  await metricNode.getByText('缺测').waitFor();
  await shot('metrics-node');
  await open('笔记搜索与索引', 'dark');
  const current = page.locator('.turn-card[data-node-id=demo3]');
  await current.locator('.answer-panel').nth(3).waitFor();
  await current.locator('.answer-file-grid').waitFor();
  assert.equal(await page.locator('.turn-card').count(), 3);
  assert.equal(await page.locator('.turn-link').count(), 2);
  assert.equal(await current.locator('.progress-leaves li').count(), 3);
  assert.equal(await current.locator('.answer-panel').count(), 4);
  assert.doesNotMatch(await current.innerText(), /root =|SectionItem|pnpm test/);
  await shot('node');
  assert.equal(await current.locator('.progress-rails').isVisible(), false);
  assert.ok(await current.locator('.turn-content-scroll').evaluate(el => el.scrollHeight <= el.clientHeight + 1));
  await current.locator('.progress-leaves button').first().click();
  await current.locator('.progress-inspect').getByText('index.ts').waitFor();
  await current.locator('.progress-leaves button').first().click();
  await current.locator('.answer-focus').first().click();
  assert.equal(await current.locator('.answer-panel:visible').count(), 1);
  await current.locator('.answer-focus').first().click();
  assert.equal(await current.locator('.answer-panel:visible').count(), 4);
  await current.locator('.answer-file-grid button').filter({ hasText: 'src' }).click();
  await current.locator('.answer-file-grid').getByText('search.ts', { exact: true }).waitFor();
  await current.getByRole('button', { name: '全部文件' }).click();
  assert.equal(await page.locator('.board-detail-modal').count(), 0);
  await current.locator('.turn-heading').click();
  const detail = page.locator('.board-detail-modal');
  await detail.locator('.progress-rails').waitFor();
  await detail.locator('.answer-panel').nth(3).waitFor();
  await detail.locator('.answer-file-grid button').filter({ hasText: 'src' }).click();
  await detail.locator('.answer-file-grid').getByText('index.ts').waitFor();
  await shot('detail');
  await detail.getByRole('button', { name: '全部文件' }).click();
  await detail.locator('.answer-file-grid').getByText('README.md').waitFor();
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await detail.getByRole('button', { name: '退出全屏' }).waitFor();
  await shot('fullscreen');
  await detail.getByRole('button', { name: '退出全屏' }).click();
  await detail.getByRole('tab', { name: '对话原文' }).click();
  await detail.locator('.board-detail-answer').getByText(/排序规则已更新/).first().waitFor();
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'detached' });
  await open('执行进度', 'dark');
  await page.locator('.progress-leaves li[data-state=running]').waitFor();
  assert.equal(await page.locator('.progress-leaves li[data-state=idle]').count(), 1);
  await shot('active');
  const modes = page.locator('.progress-switch');
  await modes.getByText('1 次失败').click();
  await page.locator('.progress-leaves li[data-state=failed]').waitFor();
  await page.locator('.progress-leaves button').first().click();
  await page.locator('.progress-inspect').getByText('index.ts').waitFor();
  assert.doesNotMatch(await page.locator('.progress-diagram').innerText(), /pnpm/);
  await shot('calls');
  await modes.getByText(/任务/).click();
  await page.locator('.progress-leaves li[data-state=running]').waitFor();
  assert.equal(await page.locator('.progress-inspect').count(), 0);
  // Use the real renderer subscription. A late packet must not extinguish the third checkmark.
  const wire = async (seq, complete) => {
    const payload = { streaming: true, boardSeq: seq, steps, todos: todos.map((title, i) => ({
      title, status: i < complete ? 'completed' : i === complete ? 'in_progress' : 'pending',
    })) };
    await app.evaluate(({ BrowserWindow }, payload) => BrowserWindow.getAllWindows()[0].webContents.send(
      'pi:team-state-changed', { kind: 'thread', id: 'live', streaming: true, streamEvent: { id: 'live1a', content: '', payload } },
    ), payload);
  };
  await wire(4, 3);
  await page.locator('.progress-leaves li[data-state=done]').nth(2).waitFor();
  await wire(3, 1);
  await page.waitForTimeout(180);
  assert.equal(await page.locator('.progress-leaves li[data-state=done]').count(), 3);
  await shot('live-transition');
  await wire(5, 4);
  await page.locator('.progress-leaves li[data-state=done]').nth(3).waitFor();
  await open('无计划执行', 'dark');
  await page.locator('.progress-leaves li[data-state=running]').waitFor();
  await shot('tools');
  assert.equal(await page.locator('.progress-leaves li').count(), 5);
  const expandCalls = page.locator('.progress-root button[aria-expanded]');
  await expandCalls.locator('[aria-label="有未显示的失败记录"]').waitFor();
  await expandCalls.click();
  assert.equal(await page.locator('.progress-leaves li').count(), 7);
  await page.locator('.progress-leaves li[data-state=failed] button').click();
  await page.locator('.progress-inspect').getByText('old.ts').waitFor();
  await expandCalls.click();
  assert.equal(await page.locator('.progress-inspect').count(), 0);
  await open('批量检查记录', 'dark');
  await page.locator('.turn-card .turn-heading').click();
  await detail.locator('.progress-root button[aria-expanded]').click();
  const history = detail.locator('.progress-leaves li');
  assert.equal(await history.count(), 48);
  await history.nth(35).getByRole('button').click();
  await detail.locator('.progress-inspect').getByText('test_stage2_members_and_admins.py').waitFor();
  await shot('calls-expanded');
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await detail.getByRole('button', { name: '退出全屏' }).waitFor();
  assert.ok(await history.evaluateAll(nodes => nodes.length === 48 && nodes.every(el => el.offsetHeight <= 30)));
  await shot('calls-expanded-fullscreen');
  await page.keyboard.press('Escape');
  await open('普通回答', 'dark');
  await page.locator('.answer-panel').nth(3).waitFor();
  await shot('markdown');
  await open('延迟变化', 'dark');
  const plot = page.locator('.turn-card .answer-trend-plot');
  const firstDot = plot.locator('circle[class$="-line-chart-dot"]').first();
  await firstDot.waitFor();
  await shot('trend');
  const visible = await page.locator('.turn-content-scroll').boundingBox();
  const values = await page.locator('.turn-card .answer-interval').boundingBox();
  assert.ok(values.y + values.height <= visible.y + visible.height, 'the full comparison should fit in the node');
  // The SDK listens on a transparent overlay over the actual SVG points.
  const dot = await firstDot.boundingBox();
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
  const changes = page.locator('.turn-card .answer-trend-readings b');
  assert.deepEqual((await changes.allTextContents()).sort(), ['−11', '−26']);
  assert.equal(await detail.count(), 0);
  await page.locator('.turn-heading').click();
  const previous = detail.getByRole('button', { name: '上一区间' });
  await previous.click();
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await detail.getByRole('button', { name: '退出全屏' }).waitFor();
  const fullChanges = detail.locator('.answer-trend-readings b');
  assert.deepEqual((await fullChanges.allTextContents()).sort(), ['−11', '−26']);
  await previous.press('ArrowRight');
  assert.deepEqual((await fullChanges.allTextContents()).sort(), ['+18', '+3']);
  await shot('trend-fullscreen');
  await resizeToolHost(app, page, 1060, 740);
  await open('检索流程', 'light');
  await page.locator('.answer-panels[data-layout=steps] .answer-panel').nth(2).waitFor();
  await shot('flow');
  await open('排序对照', 'light');
  await page.locator('.answer-panels[data-layout=compare] .answer-next').waitFor();
  await shot('compare');
  if (process.argv.includes('--deepseek')) {
    await open('日志处理', 'dark');
    const nav = page.locator('.turn-card .answer-path button');
    await nav.nth(2).click();
    await nav.nth(2).press('ArrowRight');
    await page.locator('.turn-card .answer-panel[data-focused]').filter({ hasText: /重复/ }).waitFor();
    await shot('pipeline');
    await page.locator('.turn-card .turn-heading').click();
    await detail.getByRole('button', { name: '全屏', exact: true }).click();
    await detail.getByText('展开全部', { exact: true }).click();
    assert.equal(await detail.locator('.answer-panel:visible').count(), 6);
    await detail.getByText('逐步查看', { exact: true }).click();
    await detail.locator('.answer-path button').last().click();
    await detail.locator('.answer-panel[data-focused]').filter({ hasText: /报表/ }).waitFor();
    await shot('pipeline-fullscreen');
  }
  await open('备份方式', 'dark');
  const cmp = page.locator('.turn-card .answer-compare');
  await cmp.getByRole('button', { name: '交换左右两栏' }).click();
  assert.match(await cmp.locator('thead th').first().innerText(), /自动/);
  await cmp.getByText('隐藏相同项 · 1').click();
  await shot('differences');
  await cmp.locator('tbody button').first().click();
  await page.waitForFunction(() => document.querySelector('.weave-composer-editor')?.textContent?.includes('进一步比较'));
  assert.equal(await page.locator('.turn-card').count(), 1);
  await shot('compare-draft');
  assert.deepEqual(errors, []);
  console.log('Board node, branches, progress with and without tasks, comparison draft, answer panels, changes, detail and steps passed.');
} catch (error) {
  console.error(errors);
  await page?.screenshot({ path: path.join(out, 'failure.png'), scale: 'css' });
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
