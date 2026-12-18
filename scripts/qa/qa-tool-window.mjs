/** Open, move, and reattach the entire floating workspace in real Electron. Build first. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { hideToolPanel, openToolPanel } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/tool-window/', import.meta.url));
await mkdir(output, { recursive: true });
const fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-tool-window-qa-')));
const profile = path.join(fixture, 'profile');
const screenshot = (page, name) => page.screenshot({ path: path.join(output, name), animations: 'disabled', scale: 'css' });
async function openSettings(page) {
  await page.locator('.spatial-shell').waitFor();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await page.locator('.spatial-drawer-links').getByRole('button', { name: '系统设置', exact: true }).click();
}
const floatingSettings = page => page.locator('.settings-nav-row').filter({ hasText: '工具面板' });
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
  assert.equal(await main.locator('.fw-shortcut-chip').count(), 4);
  assert.equal(await main.getByText('主窗口内默认尺寸', { exact: true }).count(), 0);
  await main.getByText('记住独立窗口位置与尺寸', { exact: true }).waitFor();
  await screenshot(main, '01-default-settings.png');
  await main.locator('.fw-shortcut-btn').click();
  const binding = main.locator('[data-shortcut-id="openTerminal"]');
  await binding.click();
  await main.keyboard.press('ControlOrMeta+Shift+U');
  await main.locator('[data-shortcut-id="openTerminal"].is-custom').waitFor();
  assert.equal(await main.evaluate(() => window.piApi.toolWindowVisible()), false);
  await main.keyboard.press('ControlOrMeta+Alt+Backslash');
  await main.waitForFunction(() => window.piApi.toolWindowVisible());
  await main.evaluate(() => window.piApi.hideToolWindow());
  await floatingSettings(main).click();
  assert.match(await main.locator('.fw-shortcut-chip').filter({ hasText: '打开终端' }).innerText(), /U/);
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

  // The project gallery has no thread status bar. Use the registered toggle shortcut.
  const tools = await openToolPanel(app, main, () => main.keyboard.press('ControlOrMeta+Alt+Backslash'));
  await tools.getByRole('button', { name: /^新终端/ }).waitFor();
  await tools.locator('.tool-sidebar').waitFor();
  assert.equal(await tools.locator('.tool-window-controls button').count(), 2);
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
  await tools.emulateMedia({ reducedMotion: 'no-preference' });
  await tools.evaluate(() => {
    window.toolTransitions = [];
    document.addEventListener('animationstart', event => {
      if (event.animationName === 'tool-content-enter') window.toolTransitions.push(event.pseudoElement);
    });
  });
  const switchTab = async (action, target, animated = true) => {
    await tools.waitForFunction(() => !document.querySelector(':active-view-transition'));
    await tools.evaluate(() => { window.toolTransitions.length = 0; });
    await action();
    await target.waitFor({ state: 'visible' });
    await tools.waitForFunction(() => !document.querySelector(':active-view-transition'));
    assert.deepEqual(await tools.evaluate(() => window.toolTransitions),
      animated ? ['::view-transition-new(tool-content)'] : []);
  };
  const terminal = tools.locator('.terminal-panel');
  const rail = label => () => tools.locator('.tool-rail-btn').filter({ hasText: label }).click();
  await switchTab(() => tools.keyboard.press('ControlOrMeta+Shift+U'), terminal);
  await switchTab(rail('浏览器'), guest);
  await switchTab(rail('终端'), terminal);
  await switchTab(rail('浏览器'), guest);
  assert.equal(await tools.locator('.spatial-header').count(), 0);
  await tools.evaluate(() => {
    const frame = document.querySelector('.tool-window-frame');
    const body = document.querySelector('.tool-stage-body');
    window.panelFades = [];
    window.panelSizes = [];
    frame.addEventListener('transitionrun', event => {
      if (event.target === frame && event.propertyName === 'opacity') window.panelFades.push(frame.hasAttribute('data-open'));
    });
    window.panelResize = new ResizeObserver(() => window.panelSizes.push([body.clientWidth, body.clientHeight]));
    window.panelResize.observe(body);
  });
  await hideToolPanel(main, tools);
  await main.evaluate(() => window.piApi.toggleToolWindow());
  await tools.waitForFunction(() => {
    const frame = document.querySelector('.tool-window-frame[data-open]');
    return frame && getComputedStyle(frame).opacity === '1';
  });
  const { fades, sizes } = await tools.evaluate(() => {
    window.panelResize.disconnect();
    return { fades: window.panelFades, sizes: window.panelSizes };
  });
  assert.deepEqual(fades, [false, true]);
  assert.equal(sizes.length, 1, 'the content keeps the same layout throughout both fades');
  assert.equal(await getGuestId(), guestId);
  assert.deepEqual(await getTerminals(), terminals);
  console.log('Panel fades out and back in at a fixed content size', sizes[0]);
  await tools.emulateMedia({ reducedMotion: 'reduce' });
  await hideToolPanel(main, tools);
  await main.evaluate(() => window.piApi.toggleToolWindow());
  await tools.locator('.tool-window-frame[data-open]').waitFor();
  assert.deepEqual(await tools.evaluate(() => window.panelFades), fades, 'reduced motion skips both fades');
  await tools.emulateMedia({ reducedMotion: 'no-preference' });
  const detach = tools.getByRole('button', { name: '弹出为独立窗口', exact: true });
  const reattach = tools.getByRole('button', { name: '移回主窗口', exact: true });
  await detach.click();
  await reattach.waitFor();
  const detachedId = await app.evaluate(({ BaseWindow, BrowserWindow }, mainUrl) => {
    const getTools = win => win?.contentView.children.find(view => view.webContents?.getURL().endsWith('/tools.html'));
    const main = BrowserWindow.getAllWindows().find(win => win.webContents?.getURL() === mainUrl);
    const detached = BaseWindow.getAllWindows().find(win => win !== main && getTools(win));
    if (!detached || getTools(main) || detached.getParentWindow() || detached.isAlwaysOnTop()) return null;
    if (process.platform === 'darwin') {
      if (detached.getBounds().height !== detached.getContentBounds().height) throw new Error('Duplicate native title bar');
      if (detached.getWindowButtonPosition()?.y !== main.getWindowButtonPosition()?.y) throw new Error('Misaligned traffic lights');
    }
    detached.setContentSize(720, 480);
    return detached.id;
  }, main.url());
  assert.ok(detachedId, 'the original tools view belongs to an independent native window');
  await tools.waitForFunction(() => window.innerWidth === 720 && window.innerHeight === 480);
  await switchTab(rail('终端'), terminal);
  await switchTab(rail('浏览器'), guest);
  await tools.emulateMedia({ reducedMotion: 'reduce' });
  await switchTab(rail('终端'), terminal, false);
  await switchTab(rail('浏览器'), guest, false);
  await tools.emulateMedia({ reducedMotion: 'no-preference' });
  await screenshot(tools, '04-detached-browser.png');
  if (process.platform === 'darwin') {
    const brand = tools.locator('.spatial-header .spatial-brand');
    assert.equal(await brand.innerText(), 'eave');
    const bounds = await brand.boundingBox();
    const header = await tools.locator('.spatial-header').boundingBox();
    assert.ok(bounds.x > 0 && bounds.y >= header.y && bounds.y + bounds.height <= header.y + header.height);
    assert.equal(await tools.locator('.tool-sidebar').evaluate(nav => innerHeight - nav.getBoundingClientRect().bottom), 6);
  }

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
  await main.keyboard.press('ControlOrMeta+Alt+Backslash');
  await reattach.waitFor();
  assert.equal(await getGuestId(), guestId);
  await reattach.click();
  assert.equal(await openToolPanel(app, main), tools);
  await detach.waitFor();
  assert.equal(await tools.locator('.spatial-header').count(), 0);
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
  await restarted.page.locator('.spatial-shell').waitFor();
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
  await restarted.page.evaluate(() => window.piApi.openToolWindow());
  assert.equal(await restarted.page.evaluate(() => window.piApi.toolWindowVisible()), true);
  console.log('Window mode, window size, and the Browser empty-workspace default survive restart.');
} finally {
  await app?.close();
  await rm(fixture, { recursive: true, force: true });
}
