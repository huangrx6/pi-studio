/** Real SDK + BoardReading with deterministic, offline model output. */
import { createRequire } from 'node:module';
const { parseOpenUI } = createRequire(import.meta.url)('../../electron/main/domains/team/board-openui.cjs');
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { checkProgress } from './fixtures/board-progress.mjs';
import { checkBoardReview } from './fixtures/board-review.mjs';
import { checkComponents, checkInsights, partialSearchExample, searchExample } from './fixtures/board-components.mjs';
import { readDeepSeekResponse } from './fixtures/board-deepseek.mjs';
import { checkTabs } from './fixtures/board-tabs.mjs';
import { chromium } from 'playwright-core';
import { materialFileTheme } from '../icons/material-file-theme.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/openui');
await mkdir(output, { recursive: true });
const server = await createServer({
  root, configFile: false, cacheDir: path.join(output, 'vite'), esbuild: { jsx: 'automatic' },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { include: ['@uiw/react-json-view', '@xyflow/react'], entries: ['scripts/qa/fixtures/board-openui.tsx'] },
  plugins: [materialFileTheme(), {
    name: 'board-openui-qa',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('Content-Type', 'text/html');
        res.end('<!DOCTYPE html><html data-platform="darwin" data-reduced-motion="true" data-theme="light"><link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/scripts/qa/fixtures/board-openui.tsx"></script></html>');
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const errors = [];
  await page.route(/^https?:\/\//, route => {
    const origin = new URL(route.request().url()).origin;
    if (origin === new URL(server.resolvedUrls.local[0]).origin) return route.continue();
    errors.push('External request to ' + origin);
    return route.abort();
  });
  page.on('pageerror', error => { console.error(error.message); errors.push(error.message); });
  page.on('console', line => { if (line.type() === 'error') console.error(line.text().slice(0, 300)); });
  await page.goto(server.resolvedUrls.local[0], { timeout: 60000, waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.show, {}, { timeout: 60000 });
  await checkProgress(page, output, parseOpenUI(searchExample), parseOpenUI(partialSearchExample, { streaming: true }));
  const project = async (input, preview = true, pending = false) => {
    const scene = parseOpenUI(input, { streaming: pending });
    assert.ok(scene);
    await page.evaluate(args => window.show(...args), [scene, preview, pending]);
    await page.locator('.studio-openui').first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(150);
  };
  const shot = async name => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(200);
    const overflow = await page.locator('.studio-openui,.answer-insight,.answer-insight article,.answer-notice,.openui-option-card,.answer-panels,.answer-panel-text,.answer-map,.answer-map-grid,.answer-compare,.answer-path-nav,.answer-path,.answer-table,.answer-interval,.answer-trend-readings > div').evaluateAll(els =>
      els.filter(e => e.clientWidth && e.scrollWidth - e.clientWidth > 2).map(e => e.className));
    assert.deepEqual(overflow, [], name);
    const box = /^(?:deepseek-|verification|metrics|components-)/.test(name) && name !== 'metrics-fullscreen'
      ? await page.locator('.studio-openui').first().boundingBox() : null;
    const clip = box ? { x: 0, y: 0, width: page.viewportSize().width, height: Math.min(page.viewportSize().height, Math.ceil(box.y + box.height + 20)) } : undefined;
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', clip });
  };
  const program = `root = Card([head, paths, follow])
head = CardHeader("请求路由", "只有在线且缓存未命中时才会访问服务。")
paths = BranchMap("请求如何处理？", [BranchItem("离线", "读取本地快照。"), BranchItem("命中缓存", "直接返回内容。"), BranchItem("未命中", "向服务端查询。")])
follow = FollowUpBlock([FollowUpItem("如何更新快照？"), FollowUpItem("服务不可用时如何处理？")])`;
  await page.setViewportSize({ width: 840, height: 620 });
  await project(program.split('follow =')[0], true, true);
  const paths = page.locator('.answer-map-paths');
  await paths.getByText('命中缓存').click();
  await project(program);
  await page.getByText('直接返回内容。').waitFor();
  await paths.getByText('命中缓存').press('ArrowRight');
  await page.getByText('向服务端查询。').waitFor();
  await page.getByText('如何更新快照？').click();
  assert.equal(await page.evaluate(() => window.actions.at(-1)?.prompt), '如何更新快照？');
  await shot('branches');
  const parallel = page.getByRole('button', { name: '并排查看' });
  await parallel.click();
  assert.equal(await page.locator('.answer-map-grid section').count(), 3);
  await shot('branches-together');
  await page.getByRole('button', { name: '单独查看 · 离线' }).click();
  await paths.locator('button[aria-pressed=true]').filter({ hasText: '离线' }).waitFor();
  await page.setViewportSize({ width: 390, height: 760 });
  await shot('narrow');
  await parallel.click();
  await shot('branches-together-narrow');
  const pair = 'root = Card([PairCompare("方案一","方案二",[CompareRow("触发","点击","定时"),CompareRow("导出","ZIP","ZIP"),CompareRow("费用","未提供","未提供")])])';
  const compare = page.locator('.answer-compare');
  await project(pair, true, true);
  assert.ok(await compare.getByRole('button', { name: '追问 · 触发' }).isDisabled());
  await project(pair);
  await shot('compare-narrow');
  await compare.getByText('隐藏相同项 · 1').click();
  assert.deepEqual(await compare.locator('tbody th').allTextContents(), ['触发', '费用']);
  await compare.getByRole('button', { name: '交换左右两栏' }).click();
  assert.deepEqual(await compare.locator('thead th').allTextContents(), ['方案二', '', '方案一']);
  assert.deepEqual(await compare.locator('tbody tr:first-child td').allTextContents(), ['定时', '点击']);
  await compare.getByRole('button', { name: '追问 · 触发' }).click();
  assert.match(await page.evaluate(() => window.actions.at(-1)?.prompt), /触发.*方案二.*方案一/);
  await compare.getByText('显示全部').click();
  assert.equal(await compare.locator('tbody tr').count(), 3);
  await project('root = Card([Steps([StepsItem("读取", "读取记录"), StepsItem("检查", "检查记录"), StepsItem("过滤", "过滤记录"), StepsItem("汇总", "汇总记录"), StepsItem("导出", "导出记录"), StepsItem("归档", "归档记录")])])');
  const stepByStep = page.getByRole('button', { name: '逐步查看' });
  await stepByStep.click();
  const pathSelection = page.locator('.answer-path button[aria-pressed=true]');
  await pathSelection.press('End');
  await page.getByText('归档记录').waitFor();
  await shot('pipeline-narrow');
  await pathSelection.press('Home');
  await pathSelection.press('ArrowRight');
  await page.getByText('检查记录').waitFor();
  await page.getByText('展开全部').click();
  assert.equal(await page.locator('.answer-panel:visible').count(), 6);
  await page.getByText('逐步查看').click();
  await page.getByText('检查记录').waitFor();
  assert.equal(await page.locator('.answer-panel:visible').count(), 1);
  const pathItems = Array.from({ length: 15 }, (_, i) => 'StepsItem("阶段 ' + (i + 1) + '","详情 ' + (i + 1) + '")');
  const sequence = 'root = Card([Steps([' + pathItems.join(',') + '])])';
  await project(sequence, true, true);
  if (await stepByStep.isVisible()) await stepByStep.click();
  await page.getByRole('button', { name: '下一组步骤' }).click();
  await page.getByText('详情 9', { exact: true }).waitFor();
  await shot('pipeline-page');
  await project(sequence);
  await page.getByText('详情 9', { exact: true }).waitFor();
  await pathSelection.press('ArrowLeft');
  await page.getByText('详情 8', { exact: true }).waitFor();
  await page.locator('.answer-path button:focus[aria-pressed=true]').waitFor();
  await pathSelection.press('End');
  await page.getByText('详情 15', { exact: true }).waitFor();
  await page.getByRole('button', { name: '上一组步骤' }).click();
  await page.getByText('详情 8', { exact: true }).waitFor();
  const localSteps = Array.from({ length: 12 }, (_, i) => (i + 1) + '. **处理**：记录 ' + (i + 1)).join('\n');
  await page.evaluate(local => window.show({ alt: '本地排版' }, true, false, false, local), localSteps);
  await page.getByText('记录 1', { exact: true }).waitFor();
  await stepByStep.click();
  await page.getByRole('button', { name: '下一组步骤' }).click();
  await pathSelection.press('End');
  await page.getByText('记录 12', { exact: true }).waitFor();
  await shot('local-steps');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await checkTabs(page, project, shot);
  await checkComponents(page, project, shot);
  await checkInsights(page, project, shot);
  await page.setViewportSize({ width: 980, height: 780 });
  const rows = Array.from({ length: 21 }, (_, i) => 20 - i);
  await project('root = Card([CardHeader("延迟对比"), Table([Col("项目",' + JSON.stringify(rows.map(v => 'item ' + v))
    + '), Col("延迟",' + JSON.stringify(rows) + ',"number")])])');
  const table = page.locator('.answer-table');
  await table.getByText('延迟', { exact: true }).click();
  assert.equal(await table.locator('td').first().textContent(), 'item 0');
  await table.getByRole('button', { name: '下一页' }).click();
  assert.equal(await table.locator('td').first().textContent(), 'item 8');
  await table.locator('input').fill('ITEM 1');
  assert.equal(await table.locator('td').first().textContent(), 'item 1');
  await table.getByText('延迟', { exact: true }).click();
  assert.equal(await table.locator('td').first().textContent(), 'item 19');
  await shot('table');
  await table.locator('input').fill('absent');
  await table.getByText('没有匹配的行').waitFor();
  await project(`root = Card([Tabs([TabItem("plan","设计",[TextContent("两个维度")]),TabItem("test","测试",[TextContent("已覆盖边界")])]),Accordion([AccordionItem("src","查看依据",[TextContent("样本 A")])]),Form("options",Buttons([Button("继续",@ToAssistant("按所选范围分析"))]),[FormControl("目标",Input("scope","填写范围"))])])`);
  await page.getByRole('tab', { name: '测试' }).click();
  await page.getByText('已覆盖边界').waitFor();
  await page.getByText("样本 A").waitFor();
  await page.getByText("查看依据").click();
  await page.getByText("样本 A").waitFor({ state: "hidden" });
  await page.getByText('查看依据').click();
  await page.getByText('样本 A').waitFor();
  await page.getByPlaceholder('填写范围').fill('过去七天');
  await page.getByText('继续', { exact: true }).click();
  const prompt = await page.evaluate(() => window.actions.at(-1)?.prompt);
  assert.match(prompt, /按所选范围分析/);
  assert.equal(prompt, '按所选范围分析\nscope：过去七天');
  await shot('form');
  for (const name of ['LineChart', 'BarChart', 'HorizontalBarChart', 'AreaChart', 'PieChart', 'RadialChart']) {
    const series = ['PieChart', 'RadialChart'].includes(name) ? '[12,7]' : '[Series("数值",[12,7])]';
    await project(`root = Card([${name}(["一","二"],${series})])`);
    const chart = page.locator('.answer-chart').first();
    await chart.getByText('数据', { exact: true }).click();
    assert.deepEqual(await chart.locator('td').allTextContents(), ['一', '12', '二', '7'], name);
    await chart.getByText('图表', { exact: true }).click();
    await chart.locator('svg path').first().waitFor({ state: 'attached' });
  }
  const line = 'root = Card([LineChart(["周一","周二","周三"],[Series("优化前",[128,102,120]), Series("优化后",[91,80,83])],"linear","日期","延迟（毫秒）")])';
  const interval = page.locator('.answer-interval');
  const changes = interval.locator('.answer-trend-readings b');
  await project(line, true, true);
  assert.equal(await interval.count(), 0);
  await project(line);
  assert.deepEqual(await changes.allTextContents(), ['+18', '+3']);
  await interval.getByRole('button', { name: '上一区间' }).click();
  assert.deepEqual(await changes.allTextContents(), ['−26', '−11']);
  await page.getByRole('button', { name: '数据', exact: true }).click();
  await table.getByRole('button', { name: '优化后' }).click();
  assert.equal(await table.locator('td').first().textContent(), '周二');
  await page.getByRole('button', { name: '图表', exact: true }).click();
  assert.deepEqual(await changes.allTextContents(), ['−26', '−11']);
  await page.setViewportSize({ width: 390, height: 810 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await shot('trend-narrow');
  const legend = await page.locator('.answer-trend-plot').getByText('优化后', { exact: true }).first().boundingBox();
  const bounds = await page.locator('.answer-trend-plot').boundingBox();
  assert.ok(legend && legend.y + legend.height <= bounds.y + bounds.height + 1, 'legend should fit inside the plot');
  await page.setViewportSize({ width: 980, height: 780 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  for (const [chart, issue] of [
    ['LineChart(["甲","乙"],[Series("样本",[3,2,1])])', '数量不一致'],
    ['LineChart(["甲","乙"],[Series("样本",[1,2]),Series("样本",[3,4])])', '名称有冲突'],
    ['LineChart(["甲","甲"],[Series("样本",[1,2])])', '横轴标签重复'],
  ]) {
    await project('root = Card([' + chart + '])');
    assert.ok((await page.locator('.answer-chart [role=status]').textContent()).includes(issue));
    assert.equal(await interval.count(), 0);
    assert.ok((await table.locator('td').count()) >= 4);
  }
  await project('root = Card([missing])');
  await page.locator('.reading-answer').getByText('原文', { exact: true }).waitFor();
  await project(program, false);
  const detail = page.locator('.board-detail-modal');
  await detail.locator('.answer-map-paths').getByText('未命中').click();
  await detail.getByText('向服务端查询。').waitFor();
  await detail.getByRole('button', { name: '全屏', exact: true }).click();
  await shot('fullscreen');
  await detail.getByRole('button', { name: '退出全屏' }).click();
  await detail.getByRole('tab', { name: '对话原文' }).click();
  await detail.locator('.board-detail-answer').getByText('原文').waitFor();
  if (process.argv.includes('--deepseek')) {
    await checkInsights(page, project, shot, await readDeepSeekResponse('verification'), await readDeepSeekResponse('metrics'));
    for (const name of ['routing','checks','steps','trends','gaps','compare','pipeline']) {
      const response = await readDeepSeekResponse(name);
      await page.setViewportSize({ width: 860, height: ['trends', 'gaps'].includes(name) ? 1040 : 670 });
      await project(response);
      if (name === 'pipeline') await stepByStep.click();
      await page.locator(({ routing: '.answer-map-paths button', checks: '.answer-panel', steps: '[data-layout=steps]', trends: '.answer-interval', gaps: '.answer-interval', compare: '.answer-compare tbody tr', pipeline: '.answer-path button' })[name]).first().waitFor();
      if (name === 'routing') {
        await paths.locator('button').last().click();
        await parallel.click();
        await shot('deepseek-branches');
        await page.getByRole('button', { name: '单项查看' }).click();
      }
      if (name === 'pipeline') {
        assert.equal(await page.locator('.answer-path button').count(), 6);
        await page.locator('.answer-path button').nth(2).click();
        await page.getByText(/时间戳/).first().waitFor();
      }
      if (name === 'compare') {
        assert.equal(await compare.locator('tbody tr').count(), 4);
        await compare.getByText('隐藏相同项 · 1').click();
        assert.equal(await compare.locator('tbody tr').count(), 3);
        await compare.getByText('显示全部').click();
      }
      if (name === 'trends') {
        const chart = page.locator('.answer-chart').first();
        await chart.locator('svg path').first().waitFor();
        assert.deepEqual((await chart.locator('.answer-trend-readings b').allTextContents()).sort(), ['+18', '+3']);
        await chart.getByText('数据', { exact: true }).click();
        await chart.getByText('128', { exact: true }).waitFor();
        const rows = await chart.locator('tbody tr').evaluateAll(elements =>
          elements.map(row => Array.from(row.cells, cell => cell.textContent)));
        const headers = await chart.locator('th').allTextContents();
        for (const [series, expected] of [['优化前', [128, 102, 120]], ['优化后', [91, 80, 83]]]) {
          const index = headers.findIndex(label => label.includes(series));
          assert.deepEqual(rows.map(row => Number(row[index])), expected, series);
        }
        await chart.getByText('图表', { exact: true }).click();
      }
      if (name === 'gaps') {
        const chart = page.locator('.answer-chart').first();
        const step = chart.getByRole('button', { name: '上一区间' });
        const change = chart.locator('.answer-trend-readings b');
        assert.equal(await change.textContent(), '持平');
        await step.click();
        assert.equal(await change.textContent(), '缺数据');
        await step.press('ArrowLeft');
        assert.equal(await change.textContent(), '缺数据');
        await step.press('Home');
        assert.equal(await change.textContent(), '+2');
        await step.press('End');
        await chart.getByText('数据', { exact: true }).click();
        assert.deepEqual(await chart.locator('td:last-child').allTextContents(), ['-2', '0', '—', '1.5', '1.5']);
        await chart.getByText('图表', { exact: true }).click();
      }
      await shot('deepseek-' + name);
    }
  }
  await checkBoardReview(page, output);
  assert.deepEqual(errors, []);
  console.log('OpenUI passed: streaming, branches, comparisons, paged steps, keyboard, follow-up, sorting, filtering, paging, tabs, forms, notices, code, check reports, metrics, six chart views, narrow, detail, fullscreen, plan review.');
} catch (error) {
  console.error(error);
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  await Promise.all((browser?.contexts() || []).flatMap(ctx => ctx.pages().map(page => page.close())));
  await Promise.all([browser?.close(), server.close()]);
}
