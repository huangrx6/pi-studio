/** Exercise Git display preferences and repository discovery in an isolated desktop. Build first. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/git-settings/', import.meta.url));
await mkdir(output, { recursive: true });
// Keep the empty workspace outside the checkout so Git cannot find a parent repository.
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'weave-git-')));
const workspace = path.join(root, 'learning-scout');
const profile = path.join(root, 'profile');
let app, page;
try {
  await mkdir(workspace);
  await mkdir(profile);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const settings = page.locator('.settings-preference-page.git-settings');
  const preview = settings.locator('.git-diff-preview');
  const button = name => settings.getByRole('button', { name, exact: true });
  const wrap = settings.getByRole('switch', { name: '长行自动换行' });
  async function open(theme) {
    await page.locator('.spatial-shell').waitFor();
    await page.evaluate(theme => {
      const key = 'pi-studio:preferences';
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || '{}'), theme }));
    }, theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.keyboard.press('ControlOrMeta+Backslash');
    await page.locator('.spatial-drawer-links').getByText('系统设置', { exact: true }).click();
    await page.locator('.settings-nav-row[data-settings-page="git"]').click();
    await preview.waitFor();
  }
  async function capture(name) {
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
  }
  await open('dark');
  await button('打开工作区').waitFor();
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, workspace);
  await button('打开工作区').click();
  await page.locator('.project-launcher-primary-strip').click();
  await page.locator('.project-launcher-primary-strip').waitFor({ state: 'hidden' });
  await page.waitForFunction(async cwd => (await window.piApi.state()).workspaces.some(w => w.cwd === cwd), workspace);
  await open('dark');
  await settings.getByText('未检测到 Git 仓库', { exact: true }).waitFor();
  await preview.locator('.diff-columns').waitFor();
  await capture('empty');
  const { x, y: start, width, height } = await settings.boundingBox();
  await page.screenshot({
    path: path.join(output, 'preview.png'), animations: 'disabled',
    clip: { x: x - 20, y: start - 16, width: width + 40, height: height + 16 },
  });
  const y = async () => (await wrap.boundingBox()).y;
  const top = await y();
  await button('单列').click();
  await preview.locator('.diff-unified').waitFor();
  assert.equal(await preview.locator('.diff-line').count(), 6);
  assert.equal(await y(), top);
  await button('左右对照').click();
  await preview.locator('.diff-hscroll-row').waitFor();
  const scrollBar = preview.locator('.diff-hscroll').first();
  await preview.hover();
  await scrollBar.evaluate(node => { node.scrollLeft = 36; });
  await page.waitForFunction(() => document.querySelector('.git-diff-preview .diff-pane').scrollLeft > 0);
  await wrap.click();
  await preview.locator('.diff-paired').waitFor();
  assert.equal(await y(), top);
  assert.ok(await preview.locator('.diff-code').evaluateAll(lines => lines.some(el => el.offsetHeight > 24)));
  await open('light');
  await preview.locator('.diff-paired').waitFor();
  assert.equal(await button('左右对照').getAttribute('aria-pressed'), 'true');
  assert.equal(await wrap.getAttribute('aria-checked'), 'true');
  await settings.getByText('未检测到 Git 仓库', { exact: true }).waitFor();
  await capture('wrapped');

  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
  await writeFile(path.join(workspace, 'editor.ts'), 'export const editor = {};\n');
  await button('刷新 Git 状态').click();
  await settings.locator('.git-repo-overview').waitFor();
  await settings.getByText('main', { exact: true }).first().waitFor();
  await settings.locator('.git-worktree-card').waitFor();
  await settings.getByText('尚无提交记录').waitFor();
  await button('复制仓库路径').waitFor();
  await button('单列').click();
  const saved = page.locator('.pi-toast-message').filter({ hasText: '已保存' }).first();
  await saved.waitFor();
  await saved.waitFor({ state: 'hidden' });
  await capture('repository');
  await settings.getByText('查看变更文件', { exact: true }).click();
  await settings.locator('.git-changes-disclosure-body').getByText('editor.ts', { exact: true }).waitFor();

  await button('自适应').click();
  await settings.evaluate(node => { node.style.maxWidth = '490px'; });
  await preview.locator('.diff-unified').waitFor();
  assert.ok(await settings.evaluate(node => node.scrollWidth <= node.clientWidth));
  await button('左右对照').click();
  await preview.locator('.diff-paired').waitFor();
  assert.ok(await preview.evaluate(node => node.scrollWidth <= node.clientWidth));
  assert.deepEqual(errors, []);
  console.log('Git settings: empty workspace, layouts, wrapping, persisted preferences, refresh and changed files passed');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
