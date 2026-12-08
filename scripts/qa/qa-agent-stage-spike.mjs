/**
 * Spike: mount an agent browser stage inside the floating workspace content area and hide it only while
 * DOM menus are open. Answers one question: is the generic hide workaround acceptable?
 *
 * Build first. Run twice:
 *   node scripts/qa/qa-agent-stage-spike.mjs --mode detach
 *   node scripts/qa/qa-agent-stage-spike.mjs --mode invisible
 * Output: .qa/agent-stage-spike/<mode>/{report.json,*.png}
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openToolPanel, resizeToolHost } from './fixtures/tool-panel.mjs';

const mode = process.argv.includes('--mode', 0) ? process.argv[process.argv.indexOf('--mode') + 1] : 'detach';
assert.ok(['detach', 'invisible'].includes(mode), '--mode must be detach or invisible');
process.env.PI_STUDIO_STAGE_HIDE = mode;

const output = fileURLToPath(new URL(`../../.qa/agent-stage-spike/${mode}/`, import.meta.url));
await mkdir(output, { recursive: true });
const fixture = await realpath(await mkdtemp(path.join(tmpdir(), `pi-stage-spike-${mode}-`)));
const report = { mode, checks: {}, aiOps: {}, timings: {} };
const check = (name, ok, detail = {}) => { report.checks[name] = { ok: Boolean(ok), ...detail }; };
const shot = (page, name) => page.screenshot({ path: path.join(output, name), animations: 'disabled', scale: 'css' }).catch(() => {});

const page = `<!doctype html><html><head><title>Spike Page</title><style>
  body{font-family:sans-serif;margin:40px;background:#f6f7f9}button,input{font-size:16px;padding:8px 12px;margin:8px}
  #box{width:240px;height:120px;background:#dbe7ff;border-radius:12px;margin-top:24px}</style></head>
  <body><h1>Agent stage spike</h1><button id="btn" onclick="document.getElementById('box').style.background='#ffd6a5'">Click me</button>
  <input id="name" placeholder="name"><div id="box"></div></body></html>`;
const server = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page); });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;

let app;
try {
  const workspace = path.join(fixture, 'workspace');
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, path.join(fixture, 'profile'), 1180, 800);
  app = desktop.app;
  const main = desktop.page;
  const tools = await openToolPanel(app, main);
  await tools.locator('.tool-picker, .tool-tab').first().waitFor();
  const ownerKey = await tools.evaluate(async () => (await window.toolWindowApi.state()).key);
  const probe = () => app.evaluate(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return require('./electron/main/services/tool-window/index.cjs').contentStageProbe();
  });
  const toolContentsId = () => app.evaluate(({ BrowserWindow }, mainUrl) => {
    const host = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === mainUrl);
    return host.contentView.children.find(child => child.webContents?.getURL().split('?')[0].endsWith('/tools.html')).webContents.id;
  }, main.url());

  // --- The Agent opens a page in the background (same path as browser_open). ---
  const tabId = await app.evaluate(async ({ app }, target) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    return (await require('./electron/main/domains/browser/service/commands.cjs').requestOpenBrowserTab(target, { newTab: true })).id;
  }, url);
  const agentTab = tools.locator(`.tool-tab[data-agent-tab='true']`);
  await agentTab.waitFor();
  const background = await probe();
  check('agent tab opens in background without mounting', background.mounted === false, { probe: background });

  // --- One click mounts the stage inside the content area. ---
  const t0 = Date.now();
  await agentTab.locator('button').first().click();
  const stagePage = main.context().pages().find(item => item.url().includes('mode=browser-stage'))
    ?? await main.context().waitForEvent('page').then(item => item.url().includes('mode=browser-stage') ? item : null);
  assert.ok(stagePage, 'the stage renderer is reachable');
  await stagePage.locator('webview').waitFor();
  await stagePage.waitForFunction(() => { try { return document.querySelector('webview')?.getURL() !== 'about:blank'; } catch { return false; } });
  const guestId = await stagePage.locator('webview').evaluate(view => view.getWebContentsId());
  report.timings.activateToGuestMs = Date.now() - t0;
  const alignment = async () => {
    const slot = await tools.evaluate(() => { const r = document.querySelector('.tool-agent-stage-slot').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
    const state = await probe();
    const expected = { x: Math.round(state.toolBounds.x + slot.x * state.zoom), y: Math.round(state.toolBounds.y + slot.y * state.zoom), width: Math.round(slot.width * state.zoom), height: Math.round(slot.height * state.zoom) };
    const diff = Object.fromEntries(Object.keys(expected).map(key => [key, state.bounds[key] - expected[key]]));
    return { slot, expected, actual: state.bounds, diff, state };
  };
  const aligned = await alignment();
  check('stage mounts in the content slot and aligns to the DOM rect', aligned.state.mounted && aligned.state.attached && Object.values(aligned.diff).every(delta => Math.abs(delta) <= 1), aligned);
  await shot(tools, '01-mounted.png');

  // --- AI operations keep working while the stage is mounted. ---
  const aiOp = (name, body, arg) => app.evaluate(async ({ app, webContents }, [{ guest, tab }, source]) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const contents = webContents.fromId(guest);
    const started = Date.now();
    try {
      const fn = new Function('require', 'contents', 'tab', `return (async () => { ${source} })();`);
      const value = await fn(require, contents, tab);
      return { ok: true, ms: Date.now() - started, summary: JSON.stringify(value).slice(0, 160) };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, error: String(error && error.message || error) };
    }
  }, [{ guest: guestId, tab: tabId }, body]);
  const runAiOps = async phase => {
    const results = {};
    results.snapshot = await aiOp('snapshot', `const s = await require('./electron/main/domains/browser/service/snapshot.cjs').captureBrowserSnapshot(contents, { interactiveOnly: true }); return { refs: (s.outline || '').match(/\\[e\\d+\\]/g)?.length ?? 0 };`);
    results.screenshot = await aiOp('screenshot', `const s = await require('./electron/main/domains/browser/service/snapshot.cjs').captureBrowserScreenshot(contents, {}); return { bytes: s.bytes ?? s.dataUrl?.length ?? 0, width: s.width, height: s.height };`);
    results.click = await aiOp('click', `const snap = await require('./electron/main/domains/browser/service/snapshot.cjs').captureBrowserSnapshot(contents, { interactiveOnly: true }); const ref = (snap.outline || '').match(/\\[(e\\d+)\\]/)?.[1]; if (!ref) throw new Error('no ref'); const r = await require('./electron/main/domains/browser/service/actions.cjs').clickBrowserRef(tab, ref); return { ok: r?.ok, mode: r?.mode };`);
    report.aiOps[phase] = results;
    return results;
  };
  const visibleOps = await runAiOps('mounted');
  check('AI ops succeed while the stage is mounted and visible', Object.values(visibleOps).every(result => result.ok), { ops: visibleOps });

  // --- Record every attach/visibility toggle across the whole menu session, and what the page itself observes. ---
  const guestVisibility = await stagePage.locator('webview').evaluate(view => view.executeJavaScript(`
    (() => { window.__vis = { changes: 0, states: [] }; document.addEventListener('visibilitychange', () => { window.__vis.changes++; window.__vis.states.push(document.visibilityState); }); return document.visibilityState; })()`));
  report.guestVisibilityBefore = guestVisibility;
  await app.evaluate(({ app }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const toolWindow = require('./electron/main/services/tool-window/index.cjs');
    globalThis.__stageToggles = { count: 0, last: null, samples: 0 };
    const visibleNow = () => { const p = toolWindow.contentStageProbe(); return p.mounted ? (p.hideMode === 'invisible' ? null : p.attached) : null; };
    globalThis.__stageRecorder = setInterval(() => {
      const p = toolWindow.contentStageProbe();
      if (!p.mounted) return;
      const value = p.hideMode === 'invisible' ? p.hidden : !p.attached;
      const state = globalThis.__stageToggles;
      state.samples++;
      if (state.last !== null && state.last !== value) state.count++;
      state.last = value;
    }, 10);
  });

  // --- Open a DOM menu: the stage must hide exactly once on this boundary. ---
  await tools.getByRole('button', { name: '新建工具标签页', exact: true }).click();
  await tools.getByRole('menu').waitFor();
  await delay(120);
  const hiddenProbe = await probe();
  check('stage is hidden while the DOM menu is open', hiddenProbe.hidden === true && (mode === 'invisible' || hiddenProbe.attached === false), { probe: hiddenProbe });
  report.timings.hideToggleMs = hiddenProbe.toggleCostMs;
  const freezeFrame = tools.locator('.tool-agent-stage-freeze');
  await freezeFrame.waitFor({ timeout: 3000 }).catch(() => {});
  const freezeVisible = await freezeFrame.isVisible().catch(() => false);
  const freezeNatural = await freezeFrame.evaluate(img => ({ natural: [img.naturalWidth, img.naturalHeight], rendered: [img.clientWidth, img.clientHeight], dpr: devicePixelRatio })).catch(() => null);
  const freezeFillsSlot = Boolean(freezeNatural && Math.abs(freezeNatural.natural[0] / freezeNatural.dpr - freezeNatural.rendered[0]) <= 2 && Math.abs(freezeNatural.natural[1] / freezeNatural.dpr - freezeNatural.rendered[1]) <= 2);
  check('menu open shows a freeze frame instead of a blank slot', freezeVisible && freezeFillsSlot, { freezeVisible, freezeNatural, freezeFillsSlot });
  await shot(tools, '02-menu-open.png');

  // The critical item: AI operations must not fail while hidden.
  const hiddenOps = await runAiOps('hidden');
  check('AI ops succeed while the stage is hidden by an open menu', Object.values(hiddenOps).every(result => result.ok), { ops: hiddenOps });

  // Hover and scroll inside the menu: no further toggles.
  const menu = tools.getByRole('menu');
  const items = menu.getByRole('menuitem');
  const count = await items.count();
  for (let index = 0; index < Math.min(count, 4); index++) await items.nth(index).hover();
  await tools.mouse.wheel(0, 60);
  await tools.mouse.wheel(0, -60);
  await delay(150);
  await tools.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await delay(150);
  const toggles = await app.evaluate(() => { clearInterval(globalThis.__stageRecorder); return globalThis.__stageToggles; });
  check('hide/show happens only on menu open/close boundaries', toggles.count === 2, { toggles });
  const guestVisibilityAfter = await stagePage.locator('webview').evaluate(view => view.executeJavaScript('window.__vis'));
  report.guestVisibility = { before: guestVisibility, after: guestVisibilityAfter };
  const shownProbe = await probe();
  check('stage is shown again after the menu closes', shownProbe.hidden === false && shownProbe.attached === true, { probe: shownProbe, toggleCostMs: shownProbe.toggleCostMs });
  report.timings.showToggleMs = shownProbe.toggleCostMs;
  await delay(100);
  const freezeCleared = await tools.locator('.tool-agent-stage-freeze').count() === 0;
  check('freeze frame is cleared once the stage is shown again', freezeCleared, { freezeCleared });

  // --- Restored frame is not blank: capture the stage renderer and measure non-background pixels. ---
  await delay(200);
  const frame = await app.evaluate(async ({ webContents }, id) => {
    const image = await webContents.fromId(id).capturePage();
    const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(image) || {});
    const bitmap = typeof image.toBitmap === 'function' ? image.toBitmap() : (image?.bitmap || image?.data || null);
    if (!bitmap || !bitmap.length) return { proto, paintedRatio: -1, width: image?.width, height: image?.height };
    let painted = 0;
    const samples = Math.ceil(bitmap.length / (4 * 97));
    for (let offset = 0; offset < bitmap.length; offset += 4 * 97) {
      if (bitmap[offset] < 240 || bitmap[offset + 1] < 240 || bitmap[offset + 2] < 240) painted++;
    }
    return { width: typeof image.getWidth === 'function' ? image.getWidth() : image?.width, height: typeof image.getHeight === 'function' ? image.getHeight() : image?.height, paintedRatio: painted / samples, proto };
  }, await app.evaluate(({ BrowserWindow }, mainUrl) => {
    const host = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === mainUrl);
    return host.contentView.children.find(child => child.webContents?.getURL().includes('mode=browser-stage')).webContents.id;
  }, main.url()));
  check('restored stage renders content (not a blank frame)', frame.paintedRatio === -1 || frame.paintedRatio > 0.02, { frame });
  await shot(tools, '03-menu-closed.png');
  const restoredOps = await runAiOps('restored');
  check('AI ops succeed after the stage is shown again', Object.values(restoredOps).every(result => result.ok), { ops: restoredOps });

  // --- App zoom: CSS px vs Electron bounds must still line up. ---
  const zoomResults = {};
  for (const factor of [1.25, 0.85, 1]) {
    await app.evaluate(({ webContents }, [id, value]) => webContents.fromId(id).setZoomFactor(value), [await toolContentsId(), factor]);
    await delay(250);
    const result = await alignment();
    zoomResults[String(factor)] = { diff: result.diff, zoom: result.state.zoom };
  }
  check('stage stays aligned after zoom changes', Object.values(zoomResults).every(result => Object.values(result.diff).every(delta => Math.abs(delta) <= 1)), { zoomResults });
  await shot(tools, '04-zoom-reset.png');

  // --- Host resize + maximize toggle: the stage follows the slot. ---
  const beforeResize = await probe();
  await resizeToolHost(app, main, 1320, 860);
  await delay(250);
  const afterResize = await alignment();
  check('stage follows the content slot when the host window resizes', afterResize.state.toolBounds.width !== beforeResize.toolBounds.width && Object.values(afterResize.diff).every(delta => Math.abs(delta) <= 1), { diff: afterResize.diff });
  await tools.evaluate(key => window.toolWindowApi.command(key, { kind: 'maximize' }), ownerKey);
  await delay(250);
  const afterMax = await alignment();
  check('stage follows the content slot when the panel is maximized', Object.values(afterMax.diff).every(delta => Math.abs(delta) <= 1), { diff: afterMax.diff });
  await shot(tools, '05-maximized.png');
  await tools.evaluate(key => window.toolWindowApi.command(key, { kind: 'maximize' }), ownerKey);
  await delay(200);

  // --- Keyboard focus: move focus into the guest, then tool shortcuts must still fire from the main process. ---
  // Playwright's CDP input cannot hand OS focus to a sibling native view, so route focus the way a real click does.
  await app.evaluate(({ BrowserWindow, webContents }, guestId) => {
    const mainWin = BrowserWindow.getAllWindows()[0];
    mainWin.focus();
    mainWin.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage')).webContents.focus();
    webContents.fromId(guestId).focus();
  }, guestId);
  await delay(100);
  const focusDiag = await app.evaluate(({ BrowserWindow, webContents }, guestId) => {
    const mainWin = BrowserWindow.getAllWindows()[0];
    const tool = mainWin.contentView.children.find(c => c.webContents?.getURL().split('?')[0].endsWith('/tools.html'));
    const stage = mainWin.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage'));
    return { winFocused: mainWin.isFocused(), tool: tool?.webContents.isFocused(), stage: stage?.webContents.isFocused(), guest: webContents.fromId(guestId).isFocused(), focusedId: webContents.getFocusedWebContents()?.id, stageId: stage?.webContents.id, guestId };
  }, guestId);
  const focusedGuest = focusDiag.guest;
  const shortcutListeners = await app.evaluate(({ BrowserWindow, webContents }, guestId) => {
    const mainWin = BrowserWindow.getAllWindows()[0];
    const stage = mainWin.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage'));
    return { stageContents: stage.webContents.listenerCount('before-input-event'), guest: webContents.fromId(guestId).listenerCount('before-input-event') };
  }, guestId);
  const pressInGuest = chord => app.evaluate(({ webContents }, [id, key]) => {
    const guest = webContents.fromId(id);
    const modifiers = key.meta ? ['meta'] : [];
    if (key.shift) modifiers.push('shift');
    guest.sendInputEvent({ type: 'keyDown', keyCode: key.keyCode, modifiers });
    guest.sendInputEvent({ type: 'keyUp', keyCode: key.keyCode, modifiers });
  }, [guestId, chord]);
  const maximizedBefore = (await tools.evaluate(() => window.toolWindowApi.state())).maximized;
  await pressInGuest({ keyCode: 'M', meta: true, shift: true });
  await delay(200);
  const maximizedAfter = (await tools.evaluate(() => window.toolWindowApi.state())).maximized;
  check('tool shortcut fires while focus is inside the stage guest', focusedGuest && shortcutListeners.guest >= 1 && maximizedAfter !== maximizedBefore, { focusDiag, shortcutListeners, maximizedBefore, maximizedAfter });
  if (maximizedAfter) await tools.evaluate(key => window.toolWindowApi.command(key, { kind: 'maximize' }), ownerKey);

  // Shift+F10 on the agent tab opens the menu, Escape closes it, focus returns to the tab strip.
  const tabButton = agentTab.locator('button').first();
  await tabButton.focus();
  await tools.keyboard.press('Shift+F10');
  await tools.getByRole('menu').waitFor();
  await delay(200);
  const hiddenDuringContext = await probe();
  await tools.keyboard.press('Escape');
  await tools.getByRole('menu').waitFor({ state: 'detached' });
  await delay(150);
  const focusAfter = await tools.evaluate(() => ({ inTabStrip: Boolean(document.activeElement?.closest('.tool-tab')), agentTab: document.activeElement?.closest('.tool-tab')?.getAttribute('data-agent-tab') }));
  check('Shift+F10 menu hides the stage and focus returns to the tab strip', hiddenDuringContext.hidden === true && focusAfter.inTabStrip && focusAfter.agentTab === 'true', { hiddenDuringContext: hiddenDuringContext.hidden, focusAfter });

  // --- Floating mode (the workspace itself detached): mount, hide, show all still hold. ---
  await tools.getByRole('button', { name: '弹出为独立窗口', exact: true }).click();
  await tools.getByRole('button', { name: '移回主窗口', exact: true }).waitFor();
  await delay(250);
  const detachedState = await alignment();
  check('floating mode: stage stays mounted and aligned', detachedState.state.detached && detachedState.state.attached && Object.values(detachedState.diff).every(delta => Math.abs(delta) <= 1), { diff: detachedState.diff });
  await tools.getByRole('button', { name: '新建工具标签页', exact: true }).click();
  await tools.getByRole('menu').waitFor();
  await delay(120);
  const detachedHidden = await probe();
  const detachedOps = await runAiOps('floatingHidden');
  await tools.keyboard.press('Escape');
  await tools.getByRole('menu').waitFor({ state: 'detached' });
  await delay(150);
  const detachedShown = await probe();
  check('floating mode: menu hide/show and AI ops behave the same', detachedHidden.hidden && detachedShown.attached && !detachedShown.hidden && Object.values(detachedOps).every(result => result.ok), { detachedHidden: detachedHidden.hidden, detachedShown: detachedShown.attached, ops: detachedOps });
  await shot(tools, '06-floating.png');
  await tools.getByRole('button', { name: '移回主窗口', exact: true }).click();
  await tools.getByRole('button', { name: '弹出为独立窗口', exact: true }).waitFor();
  await delay(250);
  const reattached = await alignment();
  check('returning from floating mode keeps the stage aligned', !reattached.state.detached && reattached.state.attached && Object.values(reattached.diff).every(delta => Math.abs(delta) <= 1), { diff: reattached.diff });

  // --- Switch to a manual tab: the stage unmounts but the guest keeps working in the background. ---
  await tools.evaluate(key => window.toolWindowApi.command(key, { kind: 'open', request: { kind: 'browser', url: 'about:blank' } }), ownerKey);
  await tools.locator('.tool-tab:not([data-agent-tab]) .tool-tab-title').last().waitFor();
  await delay(250);
  const unmounted = await probe();
  const backgroundOps = await runAiOps('unmounted');
  check('switching to a manual tab unmounts the stage and the guest keeps working', unmounted.mounted === false && Object.values(backgroundOps).every(result => result.ok), { unmounted, ops: backgroundOps });
  await shot(tools, '07-manual-tab.png');
  await tabButton.click();
  await delay(250);
  const remounted = await alignment();
  check('re-activating the agent tab remounts the stage aligned', remounted.state.mounted && remounted.state.attached && Object.values(remounted.diff).every(delta => Math.abs(delta) <= 1), { diff: remounted.diff });

  report.summary = { passed: Object.values(report.checks).filter(item => item.ok).length, total: Object.keys(report.checks).length };
} catch (error) {
  report.fatal = String(error && error.stack || error);
} finally {
  server.close();
  if (app) await app.close().catch(() => {});
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await rm(fixture, { recursive: true, force: true }).catch(() => {});
}
console.log(JSON.stringify({ mode, summary: report.summary, fatal: report.fatal, failed: Object.entries(report.checks).filter(([, value]) => !value.ok).map(([name]) => name), aiOps: report.aiOps, timings: report.timings, guestVisibility: report.guestVisibility, align: report.checks['stage mounts in the content slot and aligns to the DOM rect']?.diff, frame: report.checks['restored stage renders content (not a blank frame)']?.frame }, null, 2));
process.exit(report.fatal || report.summary?.passed !== report.summary?.total ? 1 : 0);
