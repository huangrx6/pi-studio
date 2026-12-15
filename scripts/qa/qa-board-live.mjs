// Exercise the real assistant transcript → IPC → board card path without a model request.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop, configureTestModel } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/board-live/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'BoardLive');
await mkdir(cwd);
let app, page;
try {
  ({ app, page } = await launchTestDesktop(cwd, profile, 1440, 940));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({timeout: 25000});
  await configureTestModel(page, cwd, 'http://127.0.0.1:1/v1');
  await app.evaluate(async ({ app }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ cwd, name: 'BoardLive' });
    const team = require('./electron/main/domains/team/index.cjs');
    team.saveTeamSettings({ boardAutoDraw: false, boardModelRef: 'local' });
    team.setThreadExecutorForTest(({ onTranscriptUpdate }) => new Promise(resolve => {
      globalThis.publishFrame = (text, done) => {
        const transcript = [{ role: 'assistant', content: [
          { type: 'thinking', thinking: 'PRIVATE_REASONING' }, { type: 'text', text },
        ] }];
        onTranscriptUpdate(transcript);
        if (done) resolve({ status: 'completed', transcript });
      };
    }));
    await team.createAndStartThread(cwd, {
      title: '请求处理流程', prompt: '请求如何处理？', isolation: 'workspace', engineId: 'pi-studio',
    });
  }, cwd);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.locator('.spatial-brand-btn').click();
    await page.locator('.spatial-drawer-links').getByRole('button', { name: /项目空间|桌面/ }).first().click();
  }
  await page.locator('.spatial-folder-open').filter({hasText: 'BoardLive'}).click();
  await page.locator('.spatial-board-card').first().click();
  const surface = page.locator('.turn-surface').first();
  await surface.waitFor();
  let answer = '';
  const publish = async (part, done = false) => {
    answer += part;
    await app.evaluate((_, args) => globalThis.publishFrame(...args), [answer, done]);
  };
  await publish('这是仅在对话中展示的原始说明。');
  await surface.getByText('正在提取关系和数据').waitFor();
  await publish('\n\n浏览器 → 网关 → 服务');
  await surface.locator('[data-kind="Flow"] svg').first().waitFor();
  const flow = await surface.locator('[data-kind="Flow"]').elementHandle();
  await publish('\n\n| 类型 | 次数 |\n| --- | --- |\n| 查询 | 52 |\n| 更新 | 33 |\n| 删除 |');
  await surface.locator('.oui-preview-bars svg').first().waitFor();
  assert.deepEqual(await surface.locator('.oui-preview-bars b').allTextContents(), ['52', '33']);
  assert.ok(await flow.evaluate(node => node.isConnected));
  assert.doesNotMatch(await surface.innerText(), /原始说明|PRIVATE_REASONING|删除/);
  await page.screenshot({ path: path.join(output, 'live.png'), scale: 'css' });
  await publish(' 4 |', true);
  await surface.locator('.turn-content:not([data-streaming])').waitFor();
  await surface.locator('[data-kind="Chart"]').waitFor();
  await surface.locator('.turn-heading').click();
  const dialog = page.locator('.board-detail-modal');
  await dialog.locator('[data-kind="Flow"]').waitFor();
  assert.doesNotMatch(await dialog.innerText(), /原始说明|PRIVATE_REASONING/);
  await dialog.getByRole('tab', { name: '对话原文' }).click();
  await dialog.locator('.board-detail-answer').getByText(/原始说明/).first().waitFor();
  assert.deepEqual(errors, []);
  console.log('Live board passed: public progress, Flow, Chart, stable frame, settled board and original.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, {recursive: true, force: true});
}
