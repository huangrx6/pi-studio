/** Check status-bar request counts and visibility in an isolated Electron profile. Build first. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureTestModel, launchTestDesktop, selectTestSession } from './fixtures/isolated-desktop.mjs';
const output = fileURLToPath(new URL('../../.qa/statusbar-budget/', import.meta.url));
await mkdir(output, { recursive: true });
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-statusbar-qa-')));
let app;
try {
  const cwd = path.join(root, 'workspace');
  await mkdir(cwd);
  const desktop = await launchTestDesktop(cwd, path.join(root, 'profile'), 1120, 760);
  app = desktop.app;
  const main = desktop.page;
  await app.evaluate(({ ipcMain }) => {
    globalThis.statusbarQa = { scans: [], releases: [] };
    ipcMain.removeHandler('pi:runtime-services');
    ipcMain.handle('pi:runtime-services', async (_event, input) => {
      globalThis.statusbarQa.scans.push(input);
      if (input.mode === 'refresh') await new Promise(resolve => globalThis.statusbarQa.releases.push(resolve));
      return { services: [], supported: true, scannedAt: Date.now(), warning: '',
        summary: { related: 0, total: 0, agent: 0, workspace: 0, other: 0 } };
    });
  });
  await main.reload();
  await main.locator('.app').waitFor();
  const trigger = main.locator('.runtime-status-trigger');
  await trigger.getByText('0', { exact: true }).waitFor();
  await configureTestModel(main, cwd, 'http://127.0.0.1:9/v1');
  const ids = await main.evaluate(async cwd => {
    const created = await Promise.all(Array.from({ length: 5 }, (_, index) => (
      window.piApi.createConversation({ cwd, title: '状态栏验收 ' + (index + 1) })
    )));
    return created.map(item => item.id);
  }, cwd);
  const readCalls = () => app.evaluate(() => globalThis.statusbarQa.scans);
  const nav = main.getByRole('navigation', { name: '主导航' });
  const plugins = nav.getByRole('button', { name: '插件', exact: true });
  const conversations = nav.getByRole('button', { name: '对话', exact: true });
  await selectTestSession(main, cwd, ids[0]);
  const count = (await readCalls()).length;
  for (const id of ids.slice(1)) {
    await selectTestSession(main, cwd, id);
    if (!await plugins.isVisible()) await nav.getByRole('button', { name: '更多', exact: true }).click();
    await plugins.click();
    assert.ok(await trigger.isVisible());
    assert.equal(await trigger.getByText('0', { exact: true }).count(), 1);
    await conversations.click();
    assert.ok(await trigger.isVisible());
  }
  assert.equal((await readCalls()).length, count);
  console.log('Four menu round trips across five conversations in one workspace produced zero additional scan requests');

  await trigger.click();
  const dialog = main.getByRole('dialog', { name: '运行服务', exact: true });
  const refresh = dialog.getByRole('button', { name: '刷新运行服务', exact: true });
  await refresh.click();
  assert.ok(await trigger.isVisible());
  assert.ok(await main.locator('.tools-window-entry').isVisible());
  assert.equal(await refresh.getAttribute('aria-busy'), 'true');
  assert.equal((await readCalls()).at(-1)?.mode, 'refresh');
  await app.evaluate(() => globalThis.statusbarQa.releases.splice(0).forEach(release => release()));
  await dialog.getByRole('button', { name: '关闭运行服务' }).click();
  await dialog.waitFor({ state: 'detached' });
  await main.locator('.studio-statusbar').screenshot({ path: path.join(output, 'statusbar.png'), scale: 'css', animations: 'disabled' });
  console.log('A held manual refresh kept the rest of the status bar visible; opening details and manual refresh still requested current data.');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
