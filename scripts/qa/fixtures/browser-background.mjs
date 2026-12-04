import assert from 'node:assert/strict';
import { hideToolPanel, openToolPanel } from './tool-panel.mjs';

export function serveBrowserBackgroundFixture(url, response) {
  if (!url?.startsWith('/background-stage/')) return false;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
    <title>Browser workspace ${url.split('/').at(-1)}</title>
    <button id="probe">Run check</button>
    <input id="entry" aria-label="Test input">
    <p id="status" role="status">waiting</p>
    <script>
      window.evidence = { clicks: 0, trusted: false, enter: 0 };
      document.querySelector('#probe').addEventListener('click', async event => {
        evidence.clicks++;
        evidence.trusted = event.isTrusted;
        if (location.pathname.endsWith('/placement')) {
          await new Promise(resolve => document.addEventListener('qa-confirm', resolve, { once: true }));
        }
        requestAnimationFrame(() => { document.querySelector('#status').textContent = 'checked'; });
      });
      document.querySelector('#entry').addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.isTrusted) evidence.enter++;
      });
    </script>`);
  return true;
}

export async function runBrowserBackgroundQa({ app, main, owner, workspace, origin, result, tool, selectSession, placementOnly }) {
  const href = path => `${origin}/background-stage/${path}`;
  const setup = patch => main.evaluate(value => window.piApi.floatingWorkspaceSetSettings(value), patch);
  const isVisible = () => main.evaluate(() => window.piApi.toolWindowVisible());
  const other = await main.evaluate(async cwd => (await window.piApi.createConversation({ cwd, title: '浏览器前台验收' })).id, workspace);
  await selectSession(owner);
  await setup({ defaultWindowMode: 'embedded', scopeMode: 'per-session' });
  await main.waitForFunction(() => document.visibilityState === 'visible');

  const fixture = await app.evaluate(async ({ BrowserWindow }, mainUrl) => {
    const studio = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === mainUrl);
    if (studio.listenerCount('ready-to-show')) await process.getBuiltinModule('events').once(studio, 'ready-to-show', { signal: AbortSignal.timeout(10_000) });
    if (!studio.isVisible()) await process.getBuiltinModule('events').once(studio, 'show', { signal: AbortSignal.timeout(10_000) });
    const other = new BrowserWindow({ width: 380, height: 200, show: false });
    await other.loadURL('data:text/html,<input id="user" value="user work">');
    other.show();
    other.focus();
    await other.webContents.executeJavaScript('document.querySelector("input").focus()');
    const activity = { focus: 0, show: 0, restore: 0 };
    for (const event of Object.keys(activity)) studio.on(event, () => activity[event]++);
    activity.otherBlur = 0;
    other.on('blur', () => activity.otherBlur++);
    globalThis.backgroundQa = { studio, other, activity };
    return other.id;
  }, main.url());
  const focusState = () => app.evaluate(async ({ BaseWindow }) => {
    const { studio, other, activity } = globalThis.backgroundQa;
    return { id: BaseWindow.getFocusedWindow()?.id, mainFocused: studio.isFocused(), activity: { ...activity },
      inputFocused: await other.webContents.executeJavaScript('document.activeElement.id === "user"'),
      inputIntact: await other.webContents.executeJavaScript('document.querySelector("input").value === "user work"') };
  });
  const focusOther = () => app.evaluate(async () => {
    const { other } = globalThis.backgroundQa;
    if (other.isFocused()) return;
    const focused = process.getBuiltinModule('events').once(other, 'focus', { signal: AbortSignal.timeout(5000) });
    other.focus();
    await focused;
  });
  const guestState = webContentsId => app.evaluate(({ webContents }, id) => webContents.fromId(id)?.executeJavaScript(`({
    ...window.evidence, width: innerWidth, height: innerHeight, value: document.querySelector('#entry').value
  })`), webContentsId);
  const toolState = () => app.evaluate(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return require('./electron/main/services/tool-window/index.cjs').toolContents()?.executeJavaScript('window.toolWindowApi.state()');
  });
  const stageView = () => app.evaluate(async ({ BaseWindow }) => {
    const window = BaseWindow.getAllWindows().find(win => win.getTitle() === 'AI 浏览器 · Pi Studio');
    const view = window?.contentView.children[0];
    return { visible: Boolean(window?.isVisible()), guestId: await view?.webContents.executeJavaScript(
      'document.querySelector("webview")?.getWebContentsId() ?? null',
    ) };
  });
  const closeStage = () => app.evaluate(({ BaseWindow }) => {
    BaseWindow.getAllWindows().find(win => win.getTitle() === 'AI 浏览器 · Pi Studio')?.close();
  });
  const run = (name, args) => tool(owner, name, args);
  const ref = (snapshot, name) => {
    const id = Object.keys(snapshot.refs).find(key => snapshot.refs[key].name === name);
    assert.ok(id, `Missing ${name}`);
    return id;
  };

  async function checkBackground() {
    await focusOther();
    const before = await focusState();
    const expectSameWindow = async label => assert.deepEqual(await focusState(), before, label);
    assert.equal(before.id, fixture);
    assert.ok(before.inputFocused && before.inputIntact);
    assert.equal(await isVisible(), false);
    const first = (await run('browser_open', { url: href('agent') })).tab;
    await expectSameWindow('background open changed native focus');
    assert.ok(first.active && first.webContentsId);
    const snapshot = await run('browser_snapshot', { interactiveOnly: true, viewportOnly: true });
    const button = ref(snapshot, 'Run check');
    const entry = ref(snapshot, 'Test input');
    await run('browser_batch', { steps: [{ action: 'click', ref: button, expect: { textIncludes: 'checked' } }], snapshot: false });
    await expectSameWindow('background batch changed native focus');
    await run('browser_type', { ref: entry, text: 'agent entry', snapshot: false });
    await expectSameWindow('background type changed native focus');
    await run('browser_press', { ref: entry, key: 'Enter', snapshot: false });
    await expectSameWindow('background key changed native focus');
    const image = await run('browser_screenshot', {});
    await expectSameWindow('background screenshot changed native focus');
    assert.ok(image.width > 0 && image.height > 0, JSON.stringify(image).slice(0, 1500));
    const observed = await guestState(first.webContentsId);
    assert.ok(observed.width >= 400 && observed.height >= 240, JSON.stringify(observed));
    assert.deepEqual([observed.clicks, observed.trusted, observed.enter, observed.value], [1, true, 1, 'agent entry']);
    assert.equal(await isVisible(), false);
    assert.deepEqual(await focusState(), before);
    result.checks.push('Agent opens, clicks, types, presses and screenshots an unshown workspace while the unrelated window and its text field keep focus');

    const panel = await openToolPanel(app, main, () => main.evaluate(() => window.piApi.toggleToolWindow()));
    const agentTab = panel.getByRole('button', { name: 'AI 浏览器 · Browser workspace agent', exact: true });
    await agentTab.waitFor();
    await agentTab.click();
    assert.deepEqual(await stageView(), { visible: true, guestId: first.webContentsId });
    await closeStage();
    const selectedGuest = () => panel.locator('.tool-group:visible .tool-content:visible webview').evaluate(view => view.getWebContentsId());
    assert.equal((await guestState(first.webContentsId)).value, 'agent entry');
    await main.evaluate(url => window.piApi.openToolWindow({ kind: 'browser', url }), href('manual'));
    const address = panel.getByRole('textbox', { name: '浏览器地址', exact: true });
    await panel.waitForFunction(expected => {
      const view = document.querySelector('.tool-group:not([hidden]) .tool-content:not([hidden]) webview');
      try { return view?.getURL() === expected && !view.isLoading(); } catch { return false; }
    }, href('manual'));
    await address.fill('user is typing');
    const manualGuest = await selectedGuest();
    const selectedBefore = (await toolState()).groups.find(group => group.tabs.some(tab => tab.agentOwnerKey)).active;
    const otherAgent = (await run('browser_open', { url: href('second') })).tab;
    const focus = await run('browser_tabs', { action: 'focus', tabId: first.id });
    assert.equal(focus.tab.active, true);
    assert.deepEqual(focus.tabs.filter(tab => tab.active).map(tab => tab.id), [first.id]);
    assert.notEqual(otherAgent.id, selectedBefore);
    assert.equal((await toolState()).groups.find(group => group.tabs.some(tab => tab.agentOwnerKey)).active, selectedBefore);
    assert.equal(await selectedGuest(), manualGuest);
    assert.equal(await address.inputValue(), 'user is typing');
    assert.equal(await address.evaluate(input => document.activeElement === input), true);
    await run('browser_navigate', { tabId: otherAgent.id, url: href('navigated') });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background navigation changed address focus');
    const parked = await run('browser_snapshot', { tabId: otherAgent.id, interactiveOnly: true, viewportOnly: true });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background snapshot changed address focus');
    await run('browser_click', { tabId: otherAgent.id, ref: ref(parked, 'Run check'), snapshot: false });
    assert.equal((await guestState(otherAgent.webContentsId)).clicks, 1);
    assert.equal(await selectedGuest(), manualGuest);
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background click changed address focus');
    await run('browser_type', { tabId: otherAgent.id, ref: ref(parked, 'Test input'), text: 'background text', snapshot: false });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background type changed address focus');
    await run('browser_press', { tabId: otherAgent.id, ref: ref(parked, 'Test input'), key: 'Enter', snapshot: false });
    assert.equal(await address.evaluate(input => document.activeElement === input), true, 'background key changed address focus');
    result.checks.push('Manual viewing reuses the live Guest, and background open, logical focus, navigation and click preserve the user’s browser tab and address input');

    await hideToolPanel(main, panel);
    await selectSession(other);
    const foreign = await tool(other, 'browser_tabs', {});
    assert.equal(foreign.tabs.length, 0);
    await assert.rejects(tool(other, 'browser_snapshot', { tabId: first.id }), /找不到浏览器标签/);
    const secondSession = (await tool(other, 'browser_open', { url: href('agent') })).tab;
    assert.notEqual(secondSession.id, first.id);
    const oldGroup = await run('browser_snapshot', { interactiveOnly: true, viewportOnly: true });
    await run('browser_click', { ref: ref(oldGroup, 'Run check'), snapshot: false });
    assert.equal((await guestState(first.webContentsId)).clicks, 2);
    assert.equal((await guestState(secondSession.webContentsId)).clicks, 0);
    assert.equal(await isVisible(), false);
    result.checks.push('Switching conversations preserves the old Guest and its viewport while each Agent targets only its own tabs');

    await setup({ scopeMode: 'global' });
    const globalOwner = (await run('browser_open', { url: href('global') })).tab;
    const globalOther = (await tool(other, 'browser_open', { url: href('global') })).tab;
    assert.notEqual(globalOwner.id, globalOther.id);
    assert.equal((await run('browser_tabs', {})).tabs.some(tab => tab.id === globalOther.id), false);
    assert.equal(await isVisible(), false);
    result.checks.push('A shared workbench layout still keeps Agent browser tabs separated by conversation');

    await setup({ scopeMode: 'per-session' });
    await selectSession(owner);
    await openToolPanel(app, main, () => main.evaluate(() => window.piApi.toggleToolWindow()));
    await agentTab.click();
    assert.deepEqual(await stageView(), { visible: true, guestId: first.webContentsId });
    await closeStage();
    await main.evaluate(() => window.piApi.hideToolWindow());
    assert.equal(await isVisible(), false);
    await focusOther();
    const beforeDetached = await focusState();
    assert.equal(beforeDetached.id, fixture);
    const detached = await run('browser_snapshot', { tabId: first.id, interactiveOnly: true, viewportOnly: true });
    await run('browser_click', { tabId: first.id, ref: ref(detached, 'Run check'), snapshot: false });
    assert.equal((await guestState(first.webContentsId)).clicks, 3);
    assert.equal(await isVisible(), false);
    assert.deepEqual(await stageView(), { visible: false, guestId: first.webContentsId });
    assert.deepEqual(await focusState(), beforeDetached);
    result.checks.push('Closing the Agent’s live viewer hides it, and further actions keep the viewer hidden with its original Guest');
  }

  async function checkPlacement() {
    const panel = await openToolPanel(app, main, () =>
      main.evaluate(url => window.piApi.openToolWindow({ kind: 'browser', url }), href('manual-placement')));
    const selectedGuest = () => panel.locator('.tool-group:visible .tool-content:visible webview').evaluate(view => view.getWebContentsId());
    await panel.waitForFunction(url => {
      try { return document.querySelector('.tool-group:not([hidden]) .tool-content:not([hidden]) webview')?.getURL() === url; } catch { return false; }
    }, href('manual-placement'));
    const manualGuest = await selectedGuest();
    const moving = (await run('browser_open', { url: href('placement') })).tab;
    const movingTab = panel.getByRole('button', { name: 'AI 浏览器 · Browser workspace placement', exact: true });
    await movingTab.click();
    // Stage renderers share the same trusted URL. Match the guest, including when other sessions are live.
    let movingPage;
    for (const page of main.context().pages()) {
      if (page.url().includes('mode=browser-stage') &&
          await page.evaluate(() => document.querySelector('webview')?.getWebContentsId()).catch(() => null) === moving.webContentsId) {
        movingPage = page;
        break;
      }
    }
    assert.ok(movingPage, 'expected the live stage page');
    const dock = movingPage.getByRole('button', { name: '移回浮动工作区', exact: true });
    const pop = movingPage.getByRole('button', { name: '弹出为独立窗口', exact: true });
    const placement = () => app.evaluate(({ BaseWindow, webContents }, guestId) => {
      const guest = webContents.fromId(guestId);
      const stage = guest.hostWebContents;
      const parents = BaseWindow.getAllWindows().filter(win => win.contentView.children.some(view => view.webContents === stage));
      return { id: stage.id, containers: parents.map(win => win.id), visible: parents.every(win => win.isVisible()) };
    }, moving.webContentsId);
    const windowHome = await placement();
    assert.equal(windowHome.containers.length, 1);
    const mainId = await app.evaluate(() => globalThis.backgroundQa.studio.id);
    const panelHome = { ...windowHome, containers: [mainId] };
    assert.notDeepEqual(windowHome, panelHome);

    const controls = await run('browser_snapshot', { tabId: moving.id, interactiveOnly: true });
    await run('browser_type', { tabId: moving.id, ref: ref(controls, 'Test input'), text: 'unsaved draft', snapshot: false });
    const inGuest = script => app.evaluate(({ webContents }, { id, script }) =>
      webContents.fromId(id).executeJavaScript(script), { id: moving.webContentsId, script });
    const documentStamp = await inGuest('performance.timeOrigin');
    await focusOther();
    const whileMoving = await focusState();
    assert.equal(whileMoving.id, fixture);
    assert.ok(whileMoving.inputFocused && whileMoving.inputIntact);
    const started = inGuest(`window.evidence.clicks ? window.evidence.trusted :
      new Promise(resolve => document.addEventListener('click', event => resolve(event.isTrusted), { once: true }))`);
    const batch = run('browser_batch', { tabId: moving.id, steps: [
      { action: 'click', ref: ref(controls, 'Run check'), expect: { textIncludes: 'checked', timeoutMs: 12000 } },
      { action: 'press', ref: ref(controls, 'Test input'), key: 'Enter' },
    ], snapshot: false });
    // Dispatch the toolbar control without giving Playwright an opportunity to activate its native window.
    const switchUsing = async (button, next, expected) => {
      await button.evaluate(el => el.click());
      await next.waitFor();
      assert.deepEqual(await placement(), expected);
      assert.deepEqual(await focusState(), whileMoving);
    };
    try {
      const earlyCompletion = batch.then(() => { throw new Error('Batch ended before the test confirmed the click'); });
      assert.equal(await Promise.race([started, earlyCompletion]), true);
      await switchUsing(dock, pop, panelHome);
      await switchUsing(pop, dock, windowHome);
      await switchUsing(dock, pop, panelHome);
    } finally {
      await inGuest("document.dispatchEvent(new Event('qa-confirm'))");
      assert.equal((await batch).ok, true);
    }
    assert.deepEqual(await focusState(), whileMoving);
    const finished = await guestState(moving.webContentsId);
    assert.deepEqual([finished.value, finished.clicks, finished.enter], ['unsaved draft', 1, 1]);
    assert.equal(await inGuest('performance.timeOrigin'), documentStamp);
    assert.equal(result.requests.filter(url => url === '/background-stage/placement').length, 1);
    const image = await run('browser_screenshot', { tabId: moving.id });
    assert.ok(image.width > 0 && image.height > 0);
    assert.deepEqual(await focusState(), whileMoving);
    result.checks.push('Repeated dock and pop-out preserve both native view identities, one document load, its unsaved input and an in-flight batch with one trusted click');
    result.checks.push('Both moves, the subsequent Agent keypress and a screenshot of the docked guest preserve the unrelated native window, text field and blur count');

    await movingPage.getByRole('button', { name: '返回工具标签' }).click();
    assert.equal(await selectedGuest(), manualGuest);
    assert.equal((await placement()).containers.length, 0);
    await movingTab.click();
    await pop.waitFor();
    assert.deepEqual(await placement(), panelHome);
    await movingPage.getByRole('button', { name: '收起工具面板' }).click();
    assert.equal(await isVisible(), false);
    assert.deepEqual((await placement()).containers, []);
    await assert.rejects(tool(other, 'browser_snapshot', { tabId: moving.id }), /找不到浏览器标签/);
    await main.evaluate(() => window.piApi.toggleToolWindow());
    await pop.click();
    await dock.waitFor();
    assert.deepEqual(await placement(), windowHome);
    assert.equal((await guestState(moving.webContentsId)).value, 'unsaved draft');
    result.checks.push('Returning to manual tabs, reselecting the docked AI tab, collapsing and reopening retain the original manual and Agent guests and owner checks');

    await main.evaluate(() => window.piApi.hideToolWindow());
    await app.evaluate(() => {
      const { studio } = globalThis.backgroundQa;
      studio.focus();
      studio.webContents.focus();
    });
    await main.evaluate(() => {
      const input = document.createElement('input');
      input.id = 'qa-local-draft';
      input.value = 'workbench draft';
      input.dataset.blurs = '0';
      input.onblur = () => input.dataset.blurs = String(Number(input.dataset.blurs) + 1);
      document.body.append(input);
      input.focus();
    });
    const editorFocus = () => main.evaluate(() => [document.hasFocus(), document.activeElement?.id,
      document.querySelector('#qa-local-draft').dataset.blurs]);
    const activeEditor = [true, 'qa-local-draft', '0'];
    assert.deepEqual(await editorFocus(), activeEditor);
    await dock.evaluate(el => el.click());
    await pop.waitFor();
    assert.deepEqual(await placement(), panelHome);
    assert.deepEqual(await editorFocus(), activeEditor, 'docking into a collapsed panel moved the editor focus');
    await run('browser_click', { tabId: moving.id, ref: ref(controls, 'Run check'), snapshot: false });
    await run('browser_type', { tabId: moving.id, ref: ref(controls, 'Test input'), text: 'still live', snapshot: false });
    assert.deepEqual(await editorFocus(), activeEditor, 'native Agent input moved focus within the workbench window');
    await pop.evaluate(el => el.click());
    await dock.waitFor();
    assert.deepEqual(await editorFocus(), activeEditor, 'popping out displaced the editor');
    result.checks.push('Docking into a collapsed panel, acting in its guest and popping out preserve the focused input in the same main window');

    await main.evaluate(() => window.piApi.hideToolWindow());
    await setup({ defaultWindowMode: 'detached' });
    await focusOther();
    const beforeFloating = await focusState();
    assert.equal(beforeFloating.id, fixture);
    await dock.evaluate(el => el.click());
    await pop.waitFor();
    const floatingId = await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().find(win => win.getTitle() === '浮动工作区 · Pi Studio')?.id);
    assert.ok(floatingId);
    assert.deepEqual(await placement(), { ...windowHome, containers: [floatingId] });
    await pop.evaluate(el => el.click());
    await dock.waitFor();
    assert.deepEqual(await placement(), windowHome);
    assert.deepEqual(await focusState(), beforeFloating);
    assert.equal(await inGuest('performance.timeOrigin'), documentStamp);
    result.checks.push('The detached workbench can also host and release the same stage without activating either destination window');
  }

  try {
    if (!placementOnly) await checkBackground();
    await checkPlacement();
  } finally {
    await app.evaluate(() => {
      globalThis.backgroundQa?.other.destroy();
      delete globalThis.backgroundQa;
    }).catch(() => {});
  }
}
