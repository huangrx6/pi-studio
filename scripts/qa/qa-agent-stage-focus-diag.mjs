// Focus-chain diagnostic for the agent stage spike (run after build).
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openToolPanel } from './fixtures/tool-panel.mjs';

const fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-focus-diag-')));
const workspace = path.join(fixture, 'workspace');
await mkdir(workspace);
const desktop = await launchTestDesktop(workspace, path.join(fixture, 'profile'), 1180, 800);
const { app } = desktop;
const main = desktop.page;
try {
  const tools = await openToolPanel(app, main);
  await tools.locator('.tool-picker, .tool-tab').first().waitFor();
  const tabId = await app.evaluate(async ({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return (await require('./electron/main/domains/browser/service/commands.cjs').requestOpenBrowserTab('about:blank', { newTab: true })).id;
  });
  await tools.locator(`.tool-tab[data-agent-tab='true'] button`).first().click();
  await delay(600);
  const stagePage = main.context().pages().find(p => p.url().includes('mode=browser-stage'));
  const guestId = await stagePage.locator('webview').evaluate(v => v.getWebContentsId());
  const snap = label => app.evaluate(({ BrowserWindow, webContents }, [label, guestId]) => {
    const mainWin = BrowserWindow.getAllWindows()[0];
    const toolView = mainWin.contentView.children.find(c => c.webContents?.getURL().split('?')[0].endsWith('/tools.html'));
    const stage = mainWin.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage'));
    const guest = webContents.fromId(guestId);
    const focused = webContents.getFocusedWebContents();
    return { label, winFocused: mainWin.isFocused(), winVisible: mainWin.isVisible(), tool: toolView?.webContents.isFocused(), stage: stage?.webContents.isFocused(), guest: guest.isFocused(), guestType: guest.getType(), focusedId: focused?.id, ids: { tool: toolView?.webContents.id, stage: stage?.webContents.id, guest: guest.id } };
  }, [label, guestId]);
  const results = [];
  results.push(await snap('initial'));
  await app.evaluate(({ webContents }, id) => webContents.fromId(id).focus(), guestId);
  await delay(150);
  results.push(await snap('after guest.focus()'));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  await delay(150);
  results.push(await snap('after window.focus()'));
  await stagePage.locator('webview').focus();
  await delay(150);
  results.push(await snap('after webview element focus'));
  await stagePage.locator('webview').click({ position: { x: 80, y: 40 } });
  await delay(150);
  results.push(await snap('after webview click'));
  await app.evaluate(({ BrowserWindow, webContents }, guestId) => {
    const mainWin = BrowserWindow.getAllWindows()[0];
    const stage = mainWin.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage'));
    stage.webContents.focus();
    webContents.fromId(guestId).focus();
  }, guestId);
  await delay(150);
  results.push(await snap('after stage.focus() then guest.focus()'));
  const listeners = await app.evaluate(({ BrowserWindow, webContents }, guestId) => {
    const mainWin = BrowserWindow.getAllWindows()[0];
    const tool = mainWin.contentView.children.find(c => c.webContents?.getURL().split('?')[0].endsWith('/tools.html'));
    const stage = mainWin.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage'));
    const count = contents => contents ? contents.listenerCount('before-input-event') : null;
    return { toolContents: count(tool?.webContents), stageContents: count(stage?.webContents), guest: count(webContents.fromId(guestId)) };
  }, guestId);
  console.log('LISTENERS ' + JSON.stringify(listeners));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await app.close().catch(() => {});
  await rm(fixture, { recursive: true, force: true }).catch(() => {});
}
