/** Exercise title delegation on the real skills grid in a disposable Electron profile. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/tooltips/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'workspace');
let app, page;
try {
  await mkdir(workspace);
  for (const [name, description] of [
    ['diagram-authoring', 'Create technical diagrams from a text description, including architecture, workflows and mind maps.'],
    ['project-notes', '整理工作区中的笔记与参考资料。'],
  ]) {
    const folder = path.join(profile, 'skills', name);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
  }
  ({ app, page } = await launchTestDesktop(workspace, profile, 1320, 820));
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /^切换空间/ }).click();
  await page.getByRole('menuitemradio', { name: '能力中心' }).click();
  await page.getByRole('button', { name: '技能管理', exact: true }).click();
  const skill = page.locator('.installed-skill-open').filter({ hasText: 'diagram-authoring' }).first();
  await skill.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const tip = page.locator('.title-hint:popover-open');
  const paint = () => page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const sample = '/Users/studio/.weave-dev/plugins/studio.excalidraw/skills/diagram-authoring/SKILL.md';
  await skill.evaluate((node, value) => { node.title = value; }, sample);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await skill.hover();
    await tip.waitFor();
    await paint();
    assert.equal(await tip.textContent(), sample);
    assert.equal(await skill.getAttribute('title'), '');
    assert.equal(await tip.locator('b').textContent(), 'SKILL.md');
    const row = await skill.locator('xpath=ancestor::li[1]').boundingBox();
    const box = await tip.boundingBox();
    assert.ok(box.y >= row.y + row.height, 'the tooltip clears the entire card');
    assert.ok(box.x >= row.x && box.x + box.width <= row.x + row.width);
    assert.ok(await tip.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    await page.screenshot({ path: path.join(output, theme + '-detail.png'), clip: {
      x: row.x - 10, y: row.y - 10, width: row.width + 20, height: box.y + box.height - row.y + 24,
    } });
    await page.screenshot({ path: path.join(output, theme + '.png'), scale: 'css' });
    await page.mouse.move(5, 5);
    await tip.waitFor({ state: 'detached' });
    assert.equal(await skill.getAttribute('title'), sample);
  }
  const source = [
    '### 绘图说明',
    '将**技术文档**整理为可编辑的架构图，配置保存在 `diagram.json`。',
    '',
    '- 提取模块与依赖关系',
    '- 标注数据流向和异常分支',
    '- 导出 SVG 或 PNG',
    '',
    '> 可以先预览布局，再调整连线。',
    '',
    '```json', '{"format": "svg", "theme": "auto"}', '```',
    '', '[使用指南](https://example.invalid/) ![示例图](https://example.invalid/image.png)',
    '', '<img src="https://example.invalid/blocked.png">',
    '', '| 名称 | 内容 |', '| --- | --- |', '| 标识符 | ' + 'Z'.repeat(250) + ' |',
    '', '最后一行',
  ].join('\n');
  await skill.evaluate((node, value) => { node.title = value; }, source);
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await skill.hover();
    await tip.locator('h3').waitFor();
    await paint();
    assert.equal(await tip.locator('strong').textContent(), '技术文档');
    assert.equal(await tip.locator('li').count(), 3);
    assert.equal(await tip.locator('a, img, input, button').count(), 0);
    assert.ok(await tip.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight));
    const box = await tip.boundingBox();
    assert.ok(box.height <= 200 && box.width <= 360);
    const row = await skill.locator('xpath=ancestor::li[1]').boundingBox();
    await page.screenshot({ path: path.join(output, theme + '-markdown.png'), clip: {
      x: row.x - 10, y: row.y - 10, width: row.width + 20, height: box.y + box.height - row.y + 24,
    } });
    await page.mouse.move(box.x + box.width / 2, box.y + 18, { steps: 10 });
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, 1600);
    await page.waitForFunction(() => {
      const tip = document.querySelector('.title-hint');
      return tip && tip.scrollTop > 0 && tip.scrollTop + tip.clientHeight >= tip.scrollHeight - 1;
    });
    await page.mouse.move(5, 5);
    await tip.waitFor({ state: 'detached' });
    assert.equal(await skill.getAttribute('title'), source);
  }
  // Native interest invokers should retain their own placement without a second bubble.
  await page.locator('.info-hint:visible').first().hover();
  await page.locator('.button-hint:popover-open').first().waitFor();
  assert.equal(await tip.count(), 0);
  const info = page.locator('.button-hint:popover-open').first();
  await info.locator('.hint-body').evaluate(el => { el.textContent = '长提示换行'.repeat(200); });
  await page.waitForFunction(() => document.querySelector('.button-hint:popover-open[data-scrollable]'));
  await info.hover();
  await page.waitForTimeout(300);
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(() => document.querySelector('.button-hint:popover-open')?.scrollTop > 0);
  await page.mouse.move(5, 5);
  await info.waitFor({ state: 'hidden' });

  const control = page.locator('.studio-sidebar-toggle').first();
  const label = await control.getAttribute('title');
  await control.hover();
  await tip.waitFor();
  await paint();
  assert.equal(await tip.textContent(), label);
  await page.screenshot({ path: path.join(output, 'short.png'), scale: 'css' });
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'detached' });
  await page.mouse.move(5, 5);
  assert.equal(await control.getAttribute('title'), label);
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  // Simulate a live status update near the bottom-right corner of a modal.
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'qa-hint-dialog';
    Object.assign(dialog.style, { margin: '0', inset: 'auto 0 0 auto' });
    const button = document.createElement('button');
    button.title = '处理中';
    button.textContent = '检查';
    dialog.append(button);
    document.body.append(dialog);
    dialog.showModal();
  });
  const button = page.locator('#qa-hint-dialog button');
  await button.hover();
  await tip.waitFor();
  const updated = 'C:\\workspace\\' + 'a'.repeat(100) + '\\file.txt';
  await button.evaluate((node, value) => { node.title = value; }, updated);
  await tip.locator('b').waitFor();
  assert.equal(await tip.textContent(), updated);
  assert.ok(await tip.evaluate(el => el.getBoundingClientRect().right <= innerWidth - 7 && el.scrollWidth <= el.clientWidth));
  const bounds = await tip.boundingBox();
  assert.ok(bounds.y + bounds.height < (await button.boundingBox()).y);
  await page.mouse.move(5, 5);
  await tip.waitFor({ state: 'detached' });
  assert.equal(await button.getAttribute('title'), updated);
  await button.hover();
  await tip.waitFor();
  await button.evaluate(node => { node.title = ''; });
  await tip.waitFor({ state: 'detached' });
  await page.mouse.move(5, 5);
  assert.equal(await button.getAttribute('title'), '');
  // Very large output stays readable without an unbounded Markdown parse.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(780, 520));
  await paint();
  const log = '**日志**\n' + '处理记录'.repeat(5000) + 'END';
  await button.evaluate((node, value) => { node.title = value; }, log);
  await button.hover();
  await tip.waitFor();
  await paint();
  assert.equal(await tip.textContent(), log);
  assert.ok(await tip.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.height <= Math.min(200, innerHeight * 0.32) + 1 && rect.width <= 360
      && el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight;
  }));
  assert.deepEqual(errors, []);
  await rm(path.join(output, 'failure.png'), { force: true });
  console.log('Tooltip checks passed', output);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
