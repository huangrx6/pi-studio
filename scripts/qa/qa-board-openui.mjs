/** Real SDK + BoardReading with deterministic, offline model output. */
import { createRequire } from 'node:module';
const { parseOpenUI } = createRequire(import.meta.url)('../../electron/main/domains/team/board-openui.cjs');
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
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
  const program = `root = Board("首屏加载时间缩短了 42%","图片按需加载后，首屏用时从 2.4 秒降到 1.4 秒。下一步要确认弱网环境下的体验。",[a,b,c,d,e])
a = Metrics([["首屏加载","1.4 秒","优化前 2.4 秒"],["首屏请求","36 次","减少 18 次"],["传输体积","820 KB","优化前 1.6 MB"]])
b = Chart("首屏加载趋势","area",["周一","周二","周三","周四","周五","周六","周日"],[["桌面端",2.4,2.35,2.1,1.7,1.65,1.5,1.4],["移动端",3.5,3.4,3.1,3.2,2.6,2.2,2.1]])
c = Chart("请求分布","pie",["图片","脚本","字体","其他"],[["请求数",18,10,5,3]])
d = Note("样本范围","数据来自同一测试环境，暂未覆盖真实用户的弱网访问。","info")
e = FollowUp(["怎么验证弱网体验？","查看具体的优化步骤"])`;
  const project = async (input, preview = false, pending = false, attachment = false) => {
    const scene = parseOpenUI(input, { final: !pending });
    assert.ok(scene);
    await page.evaluate(args => window.show(...args), [scene, preview, pending, attachment]);
    await page.locator('.oui-intro').getByText(scene.alt, { exact: true }).waitFor({ timeout: 30000 });
  };
  const shot = async name => {
    await page.waitForTimeout(400);
    const extraWidth = await page.locator('.studio-openui').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(extraWidth <= 1, name + ' overflow by ' + extraWidth);
    await page.screenshot({ path: path.join(output, name + '.png') });
  };
  await page.setViewportSize({ width: 1280, height: 1040 });
  await project(program.split('c = Chart')[0], false, true);
  await page.locator('.oui-chart svg').first().waitFor();
  await project(program);
  await page.locator('.oui-chart').nth(1).locator('svg').first().waitFor();
  await shot('overview');
  const style = async (label) => {
    await page.getByRole('button', { name: '图解设置' }).click();
    await page.getByRole('menuitemcheckbox', { name: '仅本地整理' }).waitFor();
    if (label === '竞速海报') await page.screenshot({ path: path.join(output, 'menu.png') });
    await page.getByText(label, { exact: true }).click();
  };
  await style('竞速海报');
  await shot('poster');
  await style('手绘白板');
  const button = name => page.getByRole('button', { name, exact: true });
  const world = page.locator('.wb-world');
  const drag = async (x, y, dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 10 });
    await page.mouse.up();
  };
  const waitForMarks = n => page.waitForFunction(n => window.store.doc?.marks.length === n, n);
  const tap = async (name, x, y, text) => {
    await button(name).click();
    await page.mouse.click(x, y);
    const editor = page.locator('.wb-writing:is(textarea)');
    await editor.fill(text);
    await editor.press('Enter');
  };
  await button('平移（按住空格）').click();
  const start = await world.boundingBox();
  await drag(472, 470, 72, -52);
  const moved = await world.boundingBox();
  assert.ok(Math.abs(moved.x - start.x - 72) < 1 && Math.abs(moved.y - start.y + 52) < 1);
  await button('放大').click();
  assert.equal(await button('恢复初始视图').innerText(), '125%');
  await button('恢复初始视图').click();
  await button('选择').click();
  const grip = page.locator('[data-wb-move=blk-a]');
  const g = await grip.boundingBox();
  await drag(g.x + 8, g.y + 15, 18, -9);
  await page.waitForFunction(() => window.store.doc?.offsets['blk-a']?.[0] === 18);
  await button('撤销').click();
  await button('画笔').click();
  await button('朱红').click();
  await page.mouse.move(537, 320);
  await page.mouse.down();
  for (let i = 0; i <= 30; i++) {
    await page.mouse.move(535 + i * 3.5, 313 + Math.sin(i / 2.2) * 3);
  }
  await page.mouse.up();
  await waitForMarks(1);
  await button('箭头').click();
  await drag(829, 294, -161, 13);
  await waitForMarks(2);
  await tap('文字', 840, 274, '值得追踪！');
  await waitForMarks(3);
  await tap('便签', 909, 559, '补测弱网条件');
  await waitForMarks(4);
  await button('撤销').click();
  await waitForMarks(3);
  await page.keyboard.press('Control+Shift+z');
  await waitForMarks(4);
  const note = page.getByText('补测弱网条件', { exact: true });
  await note.dblclick();
  await page.locator('textarea.wb-writing').fill('补测弱网条件下的加载时间');
  await page.locator('textarea.wb-writing').press('Enter');
  const updated = page.getByText('补测弱网条件下的加载时间', { exact: true });
  const from = await updated.boundingBox();
  await drag(from.x + 28, from.y + 38, -170, 56);
  assert.ok(Math.abs((await updated.boundingBox()).x - from.x + 170) < 1);
  await button('选择').click();
  await shot('annotated');
  await style('竞速海报');
  await updated.waitFor();
  await button('橡皮擦').click();
  await updated.click();
  await waitForMarks(3);
  await button('撤销').click();
  await waitForMarks(4);
  await project(program, true);
  await page.locator('.studio-openui[data-preview]').waitFor();
  await project(program);
  await updated.waitFor();
  await page.locator('.studio-openui[data-style=poster]').waitFor();
  await button('适应窗口').click();
  await shot('all');
  await button('恢复初始视图').click();
  for (const name of ['矩形','荧光笔','椭圆']) {
    await button(name).click();
    await drag(261, 357, 110, 54);
  }
  await waitForMarks(7);
  await button('橡皮擦').click();
  await page.mouse.click(316, 357);
  await waitForMarks(6);
  await button('撤销').click();
  await waitForMarks(7);
  await button('选择').click();
  await page.mouse.dblclick(79, 660);
  await page.locator('textarea.wb-writing').press('Escape');
  await page.locator('.turn-whiteboard').waitFor();
  await project(program, true);
  await page.locator('.studio-openui[data-preview]').waitFor();
  await page.evaluate(() => { window.store.doc = null; window.store.revision = 0; });
  await project(program);
  await style('手绘白板');
  await page.getByRole('tab', { name: '绘图轨迹' }).click();
  await page.getByText('回看本次图解').click();
  await page.locator('.reading-history .oui-chart svg').first().waitFor();
  await page.getByText('回看本次图解').click();
  await page.getByRole('tab', { name: '对话原文' }).click();
  await page.locator('.board-detail-answer').getByText('原文').waitFor();
  await page.getByRole('tab', { name: '图解', exact: true }).click();
  await page.getByText('数据', { exact: true }).first().click();
  await page.getByRole('button', { name: '桌面端' }).click();
  assert.match(await page.locator('tbody tr').first().innerText(), /周日/);
  await page.getByText('图表', { exact: true }).first().click();
  const panTo = async locator => {
    const region = await page.locator('.wb-viewport').boundingBox();
    const target = await locator.boundingBox();
    await page.mouse.move(region.x + 8, region.y + 160);
    await page.mouse.wheel(0, target.y - region.y - region.height * .38);
    await page.waitForTimeout(200);
  };
  await panTo(page.getByText('怎么验证弱网体验？'));
  await page.getByText('怎么验证弱网体验？').click();
  await page.getByRole('button', { name: '恢复初始视图' }).click();
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  await shot('dark');
  await page.setViewportSize({ width: 420, height: 440 });
  await project(program, true);
  await page.locator('.studio-openui[data-preview]').waitFor();
  await shot('preview');
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  const next = `root = Board("优先修复缓存失效","静态资源的缓存键缺少版本号。",[a,b,c,d,e,f,g])
a = Flow("访问链路",[["浏览器","请求","网关"],["网关","命中","缓存"],["网关","回源","源站"]])
b = Findings("审查结果",[["版本缺失","新旧资源共用一个缓存键。","P1","src/cache.ts"],["告警延迟","告警滞后。","P2"]])
c = Compare("发布策略",[["内容哈希","不必清理旧缓存","需要构建支持"],["清空缓存","可快速恢复","回源压力高"]])
d = Steps("实施顺序",[["构建","生成文件名"],["验证","检查缓存键"]])
e = Formula("命中率","H = h/n","命中数除以总请求数。")
f = Code("js","const key = hash(content);")
g = Table("请求数",["来源","次数"],[["命中",25],["回源",11]])`;
  await page.setViewportSize({ width: 420, height: 980 });
  await project(next);
  await page.locator('.oui-flow svg').waitFor();
  await shot('review');
  await page.getByRole('button', { name: 'P1', exact: true }).click();
  assert.equal(await page.locator('.oui-findings > div').count(), 1);
  await panTo(page.locator('.oui-file'));
  await page.locator('.oui-file').click();
  await panTo(page.getByText('选择此方案').first());
  await page.getByText('选择此方案').first().click();
  const actions = await page.evaluate(() => window.actions);
  assert.equal(actions[0].action, 'branch');
  assert.equal(actions[1], 'src/cache.ts');
  assert.equal(actions[2].action, 'choose');
  await page.locator('math').first().waitFor();
  await button('图解设置').click();
  await page.getByRole('menuitem', { name: '重新生成图解' }).click();
  assert.equal(await page.evaluate(() => window.actions.at(-1)), 'regenerate');
  await page.setViewportSize({ width: 1000, height: 900 });
  await project(`root = Board("三种视图","相同系列可按不同方式查看。",[a,b,c])
a = Chart("数量","bar",["周一","周二","周三"],[["次数",1,3,7]])
b = Chart("变化","line",["周一","周二","周三"],[["次数",1,3,7]])
c = Chart("分布","radar",["周一","周二","周三"],[["次数",1,3,7]])`);
  for (const title of ['数量', '变化', '分布']) {
    await page.getByRole('group', { name: title, exact: true }).locator('svg').first().waitFor();
  }
  await page.setViewportSize({ width: 1280, height: 1040 });
  await button('恢复初始视图').click();
  await style('竞速海报');
  await project(`root = Board("图片优化让首屏快了 1 秒","首屏加载由 2.4 秒缩短到 1.4 秒，传输体积下降近一半。",[a,b])
a = Table("优化前后",["指标","调整前","调整后","变化"],[["首屏加载","2.4 秒","1.4 秒","−42%"],["传输体积","1.60 MB","820 KB","−49%"],["请求数","54 次","36 次","−33%"]])
b = FollowUp(["慢速网络下表现如何？","哪些图片适合延迟加载？","下一步先优化哪里？"])`, false, false, true);
  await page.locator('.oui-intro img').waitFor();
  await shot('report');
  await page.evaluate(scene => window.show(scene, false, false, false, '## 缓存优化\n\n资源文件名包含**内容哈希**，更新后浏览器会请求新的网址。'), parseOpenUI(program, { final: true }));
  await page.locator('.wb-page .reading-visual-state').getByText('本轮暂无图解').waitFor();
  assert.doesNotMatch(await page.locator('.wb-page').innerText(), /资源文件名|内容哈希/);
  await tap('文字', 470, 464, '下次验证');
  await waitForMarks(1);
  await style('手绘白板');
  await page.getByText('下次验证').waitFor();
  await page.screenshot({ path: path.join(output, 'local.png') });
  const require = createRequire(import.meta.url);
  const { snapshotScene } = require('../../electron/main/domains/team/board-presentation.cjs');
  const { buildLocalBoardSnapshot } = require('../../electron/main/domains/team/board-evolution.cjs');
  for (const suffix of ['', '\n\n| 类型 | 次数 |\n| --- | --- |\n| 读取 | 8 |\n| 写入 | 2 |\n| 其他 |']) {
    const source = '## 工作原理\n\n**读取** 和 **写入** 是两类操作，不要重复正文。' + suffix;
    const frame = snapshotScene(buildLocalBoardSnapshot({ answerEventId: 'answer', answerText: source, phase: 'live' }));
    await page.evaluate(([scene, text]) => window.show(scene, true, false, false, text, true), [frame, source]);
    await page.locator('[data-kind="MindMap"]').waitFor();
    if (suffix) {
      await page.locator('.oui-preview-bars svg').first().waitFor();
      assert.deepEqual(await page.locator('.oui-preview-bars b').allTextContents(), ['8', '2']);
    }
    assert.doesNotMatch(await page.locator('.board-reading').innerText(), /不要重复正文|其他/);
  }
  await shot('live-visual');
  const snapshot = buildLocalBoardSnapshot({ answerEventId: 'answer', answerText: '浏览器 → 缓存 → 源站\n\n多个请求可以复用同一份响应。' });
  const [flow] = snapshot.order;
  snapshot.blocks[flow].revision = 3;
  snapshot.blocks[flow].highlighted = true;
  await page.evaluate(scene => window.show(scene), snapshotScene(snapshot));
  const flowKey = 'blk-' + flow;
  const focused = page.locator('[data-wb-block="' + flowKey + '"][data-highlighted]');
  await focused.waitFor();
  await focused.hover();
  await focused.locator('.wb-pin').click();
  await page.waitForFunction(id => window.store.doc?.pins?.[id] === 3, flowKey);
  await shot('local-flow');
  const rows = Array.from({ length: 201 }, (_, i) => [201 - i, '记录' + (201 - i)]);
  const branches = [['分支', ...Array.from({ length: 40 }, (_, i) => '子项' + (i + 1))]];
  const code = Array.from({ length: 51 }, (_, i) => 'line_' + i).join('\n');
  await project('root = Board("长内容回归", "完整展示", [intro,c,m])\n' +
    'intro = Table("长表格", ["编号","内容"], ' + JSON.stringify(rows) + ')\n' +
    'c = Code("text",' + JSON.stringify(code) + ')\nm = MindMap("导图","中心",' + JSON.stringify(branches) + ',"radial")');
  assert.equal(await page.locator('[data-wb-block="sys-intro"]').count(), 1);
  assert.equal(await page.locator('[data-wb-block="blk-intro"]').count(), 1);
  const table = page.locator('.oui-table');
  await button('编号').click();
  assert.match(await table.locator('tbody tr').first().innerText(), /记录1$/);
  const clickControl = async name => {
    const target = button(name);
    await panTo(target);
    await target.click();
  };
  await table.evaluate(node => { node.scrollTop = node.scrollHeight; });
  assert.ok(await table.evaluate(node => node.scrollTop > 0));
  await clickControl('下一页');
  assert.equal(await table.evaluate(node => node.scrollTop), 0);
  assert.match(await table.locator('tbody tr').first().innerText(), /记录51$/);
  await clickControl('展开全部 (201)');
  assert.equal(await table.locator('tbody tr').count(), 201);
  await clickControl('分页浏览');
  await clickControl('展开剩余 11 行');
  assert.match(await page.locator('.kit-code-wrap').innerText(), /line_50/);
  await clickControl('收起代码');
  await page.getByText('子项40', { exact: true }).waitFor();
  await panTo(page.getByText('子项40', { exact: true }));
  const lastChild = await page.getByText('子项40', { exact: true }).boundingBox();
  const viewport = await page.locator('.wb-viewport').boundingBox();
  assert.ok(lastChild.y >= viewport.y && lastChild.y + lastChild.height <= viewport.y + viewport.height);
  await shot('all-branches');

  const longLabel = '图中需要保留的完整节点名称'.repeat(6);
  await project('root=Board("流程","标签回归",[a])\na=Flow("完整标签",[[' + JSON.stringify(longLabel) + ',"请求","网关"]])');
  await page.locator('.oui-flow svg text title').first().waitFor({ state: 'attached' });
  assert.ok((await page.locator('.oui-flow svg text title').allTextContents()).includes(longLabel));
  assert.deepEqual(errors, []);
  console.log('OpenUI board passed: streaming, charts, data, filters, files, choices, follow-ups, theme, preview, session styles, local answers, editing, pan, zoom, undo, and restoration.');
} catch (error) {
  console.error(error);
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) await page.screenshot({ path: path.join(output, 'failure.png'), timeout: 2000 }).catch(() => {});
  throw error;
} finally {
  // Close the preview page before stopping Vite so the HMR client cannot reconnect.
  await Promise.all((browser?.contexts() || []).flatMap(ctx => ctx.pages().map(page => page.close())));
  await Promise.all([browser?.close(), server.close()]);
}
