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
      document.querySelector('#probe').addEventListener('click', event => {
        evidence.clicks++;
        evidence.trusted = event.isTrusted;
        requestAnimationFrame(() => { document.querySelector('#status').textContent = 'checked'; });
      });
      document.querySelector('#entry').addEventListener('keydown', event => {
        if (event.key === 'Enter' && event.isTrusted) evidence.enter++;
      });
    </script>`);
  return true;
}

export async function runBrowserBackgroundQa({ app, main, owner, workspace, origin, result, tool, selectSession }) {
  const href = path => `${origin}/background-stage/${path}`;
  const setup = patch => main.evaluate(value => window.piApi.floatingWorkspaceSetSettings(value), patch);
  const isVisible = () => main.evaluate(() => window.piApi.toolWindowVisible());
  const other = await main.evaluate(async cwd => (await window.piApi.createConversation({ cwd, title: '浏览器前台验收' })).id, workspace);
  await selectSession(owner);
  await setup({ defaultWindowMode: 'embedded', scopeMode: 'per-session' });
  await main.waitForFunction(() => document.visibilityState === 'visible');

  const fixture = await app.evaluate(async ({ BrowserWindow }, mainUrl) => {
    const studio = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === mainUrl);
    if (!studio.isVisible()) await process.getBuiltinModule('events').once(studio, 'show', { signal: AbortSignal.timeout(10_000) });
    const other = new BrowserWindow({ width: 380, height: 200, show: false });
    await other.loadURL('data:text/html,<input id="user" value="user work">');
    other.show();
    other.focus();
    await other.webContents.executeJavaScript('document.querySelector("input").focus()');
    const activity = { focus: 0, show: 0, restore: 0 };
    for (const event of Object.keys(activity)) studio.on(event, () => activity[event]++);
    globalThis.backgroundQa = { studio, other, activity };
    return other.id;
  }, main.url());
  const focusState = () => app.evaluate(async ({ BaseWindow }) => {
    const { studio, other, activity } = globalThis.backgroundQa;
    return { id: BaseWindow.getFocusedWindow()?.id, mainFocused: studio.isFocused(), activity: { ...activity },
      input: await other.webContents.executeJavaScript('document.activeElement.id + ":" + document.querySelector("input").value') };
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

  try {
    const before = await focusState();
    const expectSameWindow = async label => assert.deepEqual(await focusState(), before, label);
    assert.equal(before.id, fixture);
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
    await app.evaluate(() => globalThis.backgroundQa.other.focus());
    const beforeDetached = await focusState();
    assert.equal(beforeDetached.id, fixture);
    const detached = await run('browser_snapshot', { tabId: first.id, interactiveOnly: true, viewportOnly: true });
    await run('browser_click', { tabId: first.id, ref: ref(detached, 'Run check'), snapshot: false });
    assert.equal((await guestState(first.webContentsId)).clicks, 3);
    assert.equal(await isVisible(), false);
    assert.deepEqual(await stageView(), { visible: false, guestId: first.webContentsId });
    assert.deepEqual(await focusState(), beforeDetached);
    result.checks.push('Closing the Agent’s live viewer hides it, and further actions keep the viewer hidden with its original Guest');
  } finally {
    await app.evaluate(() => {
      globalThis.backgroundQa?.other.destroy();
      delete globalThis.backgroundQa;
    }).catch(() => {});
  }
}
