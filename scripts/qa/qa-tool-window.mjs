/** Open, move, and reattach the entire floating workspace in real Electron. Build first. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openToolPanel } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/tool-window/', import.meta.url));
await mkdir(output, { recursive: true });
const fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-tool-window-qa-')));
const profile = path.join(fixture, 'profile');
const screenshot = (page, name) => page.screenshot({ path: path.join(output, name), animations: 'disabled', scale: 'css' });
async function openSettings(page) {
  await page.locator('.spatial-brand-btn').click();
  await page.locator('.spatial-drawer-links').getByRole('button', { name: '系统设置', exact: true }).click();
}
const floatingSettings = page => page.locator('.settings-nav').getByRole('button', { name: '浮动工作区', exact: true });
let app;
try {
  const workspace = path.join(fixture, 'workspace');
  await mkdir(workspace);
  const terminalDirectory = path.join(workspace, 'terminal-start');
  await mkdir(terminalDirectory);
  const desktop = await launchTestDesktop(workspace, profile, 1100, 760);
  app = desktop.app;
  const main = desktop.page;
  // The restart case needs a fresh owner, independent of the original browser and terminal tabs.
  await main.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'keep', scopeMode: 'per-session' }));
  await openSettings(main);
  await floatingSettings(main).click();
  await main.getByRole('group', { name: '默认窗口方式' }).getByRole('button', { name: '主窗口内', pressed: true }).waitFor();
  await screenshot(main, '01-default-settings.png');
  const cwdInput = main.getByRole('textbox', { name: '默认终端目录' });
  await cwdInput.fill('relative/path');
  await cwdInput.press('Enter');
  await main.getByText(/请输入以 ~ 开头的主目录路径或绝对路径/).waitFor();
  assert.equal(await cwdInput.inputValue(), 'relative/path');
  await cwdInput.fill(terminalDirectory);
  await cwdInput.press('Enter');
  await main.getByRole('button', { name: '始终默认目录', exact: true }).click();
  await main.waitForFunction(async directory => {
    const prefs = await window.piApi.floatingWorkspaceSettings();
    return prefs.defaultTerminalCwd === directory && prefs.terminalCwdPolicy === 'always-default';
  }, terminalDirectory);
  await screenshot(main, '05-tool-defaults.png');
  await main.getByRole('button', { name: '打开终端设置', exact: true }).click();
  await main.getByRole('heading', { name: '终端', exact: true }).waitFor();
  await floatingSettings(main).click();
  await main.getByRole('button', { name: '打开浏览器设置', exact: true }).click();
  await main.getByRole('heading', { name: '浏览器', exact: true }).waitFor();
  await main.keyboard.press('Escape');
  await main.locator('.settings-overlay').waitFor({ state: 'detached' });

  const tools = await openToolPanel(app, main);
  await tools.getByRole('button', { name: /^新终端/ }).waitFor();
  await screenshot(tools, '02-tool-picker.png');
  await tools.getByRole('button', { name: /^新终端/ }).click();
  await tools.locator('.terminal-panel').waitFor();
  const getTerminals = () => app.evaluate(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return require('./electron/main/domains/terminal/ipc.cjs').listRunningLocalTerminals().map(({ id, pid, cwd }) => ({ id, pid, cwd }));
  });
  const deadline = Date.now() + 10_000;
  let terminals = await getTerminals();
  while (terminals.length === 0 && Date.now() < deadline) {
    await delay(100);
    terminals = await getTerminals();
  }
  assert.equal(terminals.length, 1);
  assert.ok(terminals[0].pid);
  assert.equal(terminals[0].cwd, terminalDirectory);
  await screenshot(tools, '03-terminal.png');

  await tools.getByRole('button', { name: '新建工具标签页', exact: true }).click();
  await tools.getByRole('menuitem', { name: '新浏览器标签页', exact: true }).click();
  const guest = tools.locator('webview');
  await guest.waitFor();
  await tools.waitForFunction(() => {
    try { return document.querySelector('webview')?.getURL() === 'about:blank'; } catch { return false; }
  });
  await tools.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '浏览器地址');
  assert.equal(await tools.getByRole('textbox', { name: '浏览器地址' }).inputValue(), '');
  const getGuestId = () => guest.evaluate(view => view.getWebContentsId());
  const guestId = await getGuestId();
  const detach = tools.getByRole('button', { name: '弹出为独立窗口', exact: true });
  const reattach = tools.getByRole('button', { name: '移回主窗口', exact: true });
  await detach.click();
  await reattach.waitFor();
  const detachedId = await app.evaluate(({ BaseWindow, BrowserWindow }, mainUrl) => {
    const getTools = win => win?.contentView.children.find(view => view.webContents?.getURL().endsWith('/tools.html'));
    const main = BrowserWindow.getAllWindows().find(win => win.webContents?.getURL() === mainUrl);
    const detached = BaseWindow.getAllWindows().find(win => win !== main && getTools(win));
    if (!detached || getTools(main) || detached.getParentWindow() || detached.isAlwaysOnTop()) return null;
    detached.setContentSize(720, 480);
    return detached.id;
  }, main.url());
  assert.ok(detachedId, 'the original tools view belongs to an independent native window');
  await tools.waitForFunction(() => window.innerWidth === 720 && window.innerHeight === 480);
  await screenshot(tools, '04-detached-browser.png');

  await openSettings(main);
  await main.locator('.settings-overlay').waitFor();
  assert.equal(await main.evaluate(() => window.piApi.toolWindowVisible()), true);
  await main.keyboard.press('Escape');
  await main.locator('.settings-overlay').waitFor({ state: 'detached' });
  const mainWindow = await app.browserWindow(main);
  try {
    await mainWindow.evaluate(window => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Main window failed to minimize')), 5_000);
      window.once('minimize', () => { clearTimeout(timeout); resolve(); });
      window.minimize();
    }));
    await reattach.waitFor();
    assert.equal(await tools.evaluate(async () => (await window.toolWindowApi.state()).visible), true);
  } finally {
    await mainWindow.evaluate(window => window.restore());
    await mainWindow.dispose();
  }

  await app.evaluate(({ BaseWindow }, id) => BaseWindow.fromId(id).close(), detachedId);
  await main.waitForFunction(async () => !await window.piApi.toolWindowVisible());
  await main.getByRole('button', { name: '打开浮动工作区', exact: true }).click();
  await reattach.waitFor();
  assert.equal(await getGuestId(), guestId);
  await reattach.click();
  assert.equal(await openToolPanel(app, main), tools);
  await detach.waitFor();
  assert.equal(await getGuestId(), guestId);
  assert.deepEqual(await getTerminals(), terminals);
  console.log('Detached window remains available during main-window settings and minimize. Resize, close/reopen, and reattach preserve the browser guest and PTY.');

  await openSettings(main);
  await floatingSettings(main).click();
  await main.getByRole('group', { name: '默认窗口方式' }).getByRole('button', { name: '独立窗口' }).click();
  await main.getByRole('group', { name: '没有标签页时打开' }).getByRole('button', { name: '浏览器' }).click();
  await main.waitForFunction(async () => {
    const prefs = await window.piApi.floatingWorkspaceSettings();
    return prefs.defaultWindowMode === 'detached' && prefs.emptyPanelAction === 'browser';
  });
  await app.close();
  app = undefined;

  const restarted = await launchTestDesktop(workspace, profile, 1100, 760);
  app = restarted.app;
  await restarted.page.getByRole('button', { name: '打开浮动工作区', exact: true }).waitFor();
  const emptyWorkspace = path.join(workspace, 'empty-project');
  await mkdir(emptyWorkspace);
  const restored = await restarted.page.evaluate(async context => {
    await window.piApi.setToolWindowContext(context);
    await window.piApi.openToolWindow();
    return window.piApi.floatingWorkspaceSettings();
  }, { key: `draft:${emptyWorkspace}`, title: '空工作区', cwd: emptyWorkspace });
  assert.equal(restored.defaultWindowMode, 'detached');
  assert.equal(restored.emptyPanelAction, 'browser');
  const toolsPage = () => restarted.page.context().pages().find(page => page.url().endsWith('/tools.html'));
  const pageDeadline = Date.now() + 10_000;
  while (!toolsPage() && Date.now() < pageDeadline) await delay(100);
  const reopened = toolsPage();
  assert.ok(reopened, 'the default opens the tools even with no existing tabs');
  await reopened.getByRole('button', { name: '移回主窗口', exact: true }).waitFor();
  await reopened.locator('webview').waitFor();
  await reopened.waitForFunction(() => window.innerWidth === 720 && window.innerHeight === 480);
  await restarted.page.getByRole('button', { name: '切换到浮动工作区', exact: true }).click();
  assert.equal(await restarted.page.evaluate(() => window.piApi.toolWindowVisible()), true);
  console.log('Window mode, window size, and the Browser empty-workspace default survive restart.');
} finally {
  await app?.close();
  await rm(fixture, { recursive: true, force: true });
}
