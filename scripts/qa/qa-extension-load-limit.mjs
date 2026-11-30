import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(repo, '.qa', 'extension-load-limit');
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, 'test-'));
const workspace = path.join(root, 'workspace');
const sources = [];
let app;
try {
  await mkdir(workspace);
  for (let number = 1; number <= 129; number++) {
    const suffix = String(number).padStart(3, '0');
    const name = number === 129 ? '129 星图笔记' : suffix + ' 验收扩展';
    const id = 'qa.limit-' + suffix;
    const dir = path.join(root, 'sources', id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'pi-studio.extension.json'), JSON.stringify({
      format: 1, id, name, version: '1.0.0', publisher: 'Studio QA', permissions: [], contributes: {},
    }));
    sources.push(dir);
  }

  const desktop = await launchTestDesktop(workspace, path.join(root, 'profile'), 1240, 850);
  app = desktop.app;
  const { page } = desktop;
  await page.evaluate(() => window.piApi.waitForStartup());
  // Use the installer for the first 128 packages without refreshing the UI between each one.
  await app.evaluate(async ({ dialog }, { repo, sources }) => {
    const require = process.getBuiltinModule('module').createRequire(repo + '/package.json');
    const installs = require('./electron/main/domains/extensions/studio-extensions.cjs').extensionDistributionService();
    for (const source of sources.slice(0, 128)) {
      const preview = await installs.prepare(source, { scope: 'user' });
      await installs.installPrepared(preview.token, { scope: 'user', trusted: true });
    }
    // The real settings dialog uses this path in place of the OS directory picker.
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [sources[128]] });
  }, { repo, sources });
  await page.evaluate(cwd => window.piApi.reloadExtensions(cwd), workspace);
  await page.locator('.sidebar-bottom button[aria-label="设置"]').click();
  await page.locator('.settings-navigation').getByRole('button', { name: '插件', exact: true }).click();
  await page.getByRole('tab', { name: '扩展', exact: true }).click();
  const library = page.getByRole('region', { name: '已安装扩展' });
  const notice = library.getByRole('complementary', { name: '扩展加载上限' });
  await library.getByRole('heading', { name: '已安装扩展 128' }).waitFor();
  assert.equal(await notice.count(), 0);

  await page.getByRole('button', { name: '安装扩展', exact: true }).click();
  const install = page.getByRole('dialog');
  await install.getByRole('button', { name: '选择扩展开发目录' }).click();
  await install.getByRole('button', { name: '校验并预览' }).click();
  await install.getByRole('button', { name: '安装 v1.0.0' }).click();
  await library.getByRole('heading', { name: '已安装扩展 129' }).waitFor();
  await notice.getByText('已达到 128 个扩展的加载上限，1 个未加载', { exact: true }).waitFor();
  assert.deepEqual(await notice.getByRole('listitem').allTextContents(), ['129 星图笔记 user:qa.limit-129']);
  const snapshot = await page.evaluate(cwd => window.piApi.settings(cwd), workspace);
  const available = snapshot.extensions.filter(row => row.id.startsWith('user:qa.limit-') && row.available);
  assert.equal(available.length, 128);
  assert.ok(!available.some(row => row.id === 'user:qa.limit-129'));
  await notice.screenshot({ path: path.join(output, 'notice.png') });
  console.log('128 extensions available. The 129th installation is visible in Settings as “129 星图笔记”, with one extension over the limit.');
} finally {
  try { await app?.close(); } finally { await rm(root, { recursive: true, force: true }); }
}
