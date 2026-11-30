import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startChecklistModel } from './fixtures/checklist-model.mjs';
import { configureTestModel, launchTestDesktop, selectTestSession } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa', 'menu-bar-stop');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'workspace');
await mkdir(workspace);
const model = await startChecklistModel();
let app;
try {
  const desktop = await launchTestDesktop(workspace, profile, 1180, 860);
  app = desktop.app;
  const page = desktop.page;
  await page.evaluate(() => window.piApi.waitForStartup());
  await configureTestModel(page, workspace, model.baseUrl);
  const id = await page.evaluate(async cwd => {
    await window.piApi.setMenuBarVisible(true);
    const conversation = await window.piApi.createConversation({ cwd, title: '菜单栏停止验收' });
    window.endings = [];
    window.piApi.onConversationEvent(event => {
      if (event.conversationId === conversation.id && ['run.completed', 'run.failed'].includes(event.type)) {
        window.endings.push([event.type, event.payload.reason || null]);
      }
    });
    return conversation.id;
  }, workspace);
  await selectTestSession(page, workspace, id);
  await page.locator('.composer-editor').fill('QA-STOP');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await model.wait('QA-STOP');

  // Count the native presentation calls without sounding the speaker or posting OS banners.
  await app.evaluate(async ({ BrowserWindow, Notification, shell }, root) => {
    const require = process.getBuiltinModule('module').createRequire(root + '/package.json');
    const { ChildProcess } = require('node:child_process');
    globalThis.presentation = { sounds: 0, notifications: 0 };
    const spawn = ChildProcess.prototype.spawn;
    ChildProcess.prototype.spawn = function (options) {
      if (options.file === '/usr/bin/afplay') {
        globalThis.presentation.sounds++;
        return spawn.call(this, { ...options, file: '/usr/bin/true', args: ['/usr/bin/true'] });
      }
      return spawn.call(this, options);
    };
    shell.beep = () => { globalThis.presentation.sounds++; };
    Notification.isSupported = () => true;
    Notification.prototype.show = () => { globalThis.presentation.notifications++; };
    const main = BrowserWindow.getAllWindows().find(win => !win.webContents.getURL().includes('/menubar/'));
    main.hide();
    await require('./electron/main/services/menu-bar/index.cjs').showMenuBarPopover();
  }, root);
  const tray = app.windows().find(win => win.url().includes('/menubar/'));
  const sessionRow = tray.locator('[data-row-id="' + id + '"]');
  await sessionRow.getByRole('button', { name: /停止本轮运行/ }).click();
  await sessionRow.locator('small[data-status="cancelled"]').waitFor();
  await page.waitForFunction(() => window.endings.length > 0, undefined, { polling: 50 });
  const cancelled = await page.evaluate(async id => {
    const { messages } = await window.piApi.conversationPage({ id });
    return {
      events: window.endings.slice(),
      systemMessages: messages.filter(message => message.role === 'system').length,
      interruptionMarkers: document.querySelectorAll('.assistant-interrupted').length,
    };
  }, id);
  const silent = await app.evaluate(() => globalThis.presentation);
  console.log('Stopped from menu bar', cancelled, silent);
  assert.deepEqual(cancelled.events, [['run.failed', 'aborted']]);
  assert.equal(cancelled.systemMessages, 0);
  assert.ok(cancelled.interruptionMarkers <= 1);
  assert.deepEqual(silent, { sounds: 0, notifications: 0 });

  // A later successful run in the same hidden window must still announce completion once.
  await page.evaluate(id => window.piApi.conversationSubmit({ id, text: 'QA-DONE', requestId: 'qa-menu-done' }), id);
  await model.wait('QA-DONE');
  await sessionRow.locator('.session-stop').waitFor();
  await model.reply('QA-DONE', 'done');
  await sessionRow.locator('small[data-status="success"]').waitFor();
  const allEndings = await page.evaluate(() => window.endings);
  const presented = await app.evaluate(() => globalThis.presentation);
  console.log('After normal completion', allEndings, presented);
  assert.deepEqual(allEndings, [['run.failed', 'aborted'], ['run.completed', null]]);
  assert.deepEqual(presented, { sounds: 1, notifications: 1 });
} finally {
  await model.close();
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
