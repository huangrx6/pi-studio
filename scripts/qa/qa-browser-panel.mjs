/** Real Electron guest QA. Build first. Targeted modes include --order-pages, --field-discovery, --extract-benchmark, --actions-only and --batch-timeline. */
import { hideToolPanel, openToolPanel } from './fixtures/tool-panel.mjs';
import { configureTestModel, selectTestSession } from './fixtures/isolated-desktop.mjs';
import { runBrowserBatchBenchmark, serveBrowserBatchBenchmark } from './fixtures/browser-batch-benchmark.mjs';
import { verifyBrowserBatchTimeline } from './fixtures/browser-batch-timeline.mjs';
import { runBrowserExtractQa, serveBrowserExtractFixture } from './fixtures/browser-extract.mjs';
import { fieldDiscoveryFrame, runFieldDiscoveryQa, serveFieldDiscoveryFixture } from './fixtures/browser-field-discovery.mjs';
import { runOrderPagesQa, serveOrderPagesFixture } from './fixtures/browser-order-pages.mjs';
import { runOrderBatchesQa, serveOrderBatchesFixture } from './fixtures/browser-order-batches.mjs';
import { runBrowserBackgroundQa, serveBrowserBackgroundFixture } from './fixtures/browser-background.mjs';
import { frameForm, frameNames, verifyFrameActions } from './fixtures/browser-frame-actions.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
const accessibilityOnly = process.argv.includes('--accessibility-only');
const actionsOnly = process.argv.includes('--actions-only');
const batchBenchmark = process.argv.includes('--batch-benchmark');
const batchTimeline = process.argv.includes('--batch-timeline');
const extractBenchmark = process.argv.includes('--extract-benchmark');
const fieldDiscovery = process.argv.includes('--field-discovery');
const orderPages = process.argv.includes('--order-pages');
const orderBatches = process.argv.includes('--order-batches');
const stagePlacement = process.argv.includes('--stage-placement');
const backgroundStage = stagePlacement || process.argv.includes('--background-stage');
const iterations = Number(process.argv.find(arg => arg.startsWith('--iterations='))?.slice('--iterations='.length) ?? 10);
if ((batchBenchmark || extractBenchmark) && (!Number.isInteger(iterations) || iterations < 1 || iterations > 100)) {
  throw new Error('--iterations must be an integer from 1 to 100');
}
const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa', stagePlacement ? 'browser-stage-placement' : backgroundStage ? 'browser-background-stage' : orderBatches ? 'browser-order-batches' : orderPages ? 'browser-order-pages' : fieldDiscovery ? 'browser-field-discovery' : extractBenchmark ? 'browser-extract-benchmark' : batchBenchmark ? 'browser-batch-benchmark'
  : batchTimeline ? 'browser-batch-timeline' : accessibilityOnly ? 'browser-accessibility' : actionsOnly ? 'browser-actions' : 'browser-panel');
await mkdir(output, { recursive: true });
const profile = mkdtempSync(path.join(tmpdir(), 'pi-studio-browser-qa-'));
const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'pi-studio-browser-workspace-')));
const env = { ...process.env, PI_WORKSPACE: workspace, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile, 'studio.sqlite') }; delete env.ELECTRON_RUN_AS_NODE; delete env.PI_STUDIO_DEV;
const result = { checks: [], errors: [], requests: [], assets: (await readFile(path.join(root, 'dist/renderer/index.html'), 'utf8')).match(/assets\/[^"']+\.(?:js|css)/g) };
let heldResponse;
const frameServer = createServer((request, response) => {
  if (orderBatches && serveOrderBatchesFixture(request.url, response)) return;
  if (orderPages) {
    (result.frameRequests ??= []).push({ host: request.headers.host, url: request.url });
    if (serveOrderPagesFixture(request.url, response, sameProcessOrigin)) return;
  }
  if (fieldDiscovery && request.url.startsWith('/discover-fields')) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fieldDiscoveryFrame);
    return;
  }
  const title = request.url.startsWith('/same') ? 'Same-process frame' : 'Out-of-process frame';
  const status = request.url.endsWith('/next') ? 'Replacement frame loaded' : `${title} private text`;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><title>${title}</title>
    <button onclick="document.querySelector('#status').textContent = '${title} clicked'"><span>${title} action</span></button>
    <p id="status" role="status">${status}</p>
    ${frameForm}`);
});
await new Promise(resolve => frameServer.listen(0, '127.0.0.1', resolve));
const sameProcessOrigin = `http://127.0.0.1:${frameServer.address().port}`;
const crossSiteOrigin = `http://localhost:${frameServer.address().port}`;
const server = createServer((request, response) => {
  result.requests.push(request.url);
  if (backgroundStage && serveBrowserBackgroundFixture(request.url, response)) return;
  if (batchBenchmark && serveBrowserBatchBenchmark(request.url, response)) return;
  if (extractBenchmark && serveBrowserExtractFixture(request.url, response, crossSiteOrigin)) return;
  if (fieldDiscovery && serveFieldDiscoveryFixture(request.url, response, crossSiteOrigin)) return;
  if (orderPages && serveOrderPagesFixture(request.url, response, crossSiteOrigin)) return;
  if (orderBatches && serveOrderBatchesFixture(request.url, response, crossSiteOrigin)) return;
  if (request.url === '/slow') { heldResponse = response; return; }
  if (request.url === '/missing-fixture.json') { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (request.url === '/native-frames') {
    response.end(`<!doctype html><title>Native AX frame fixture</title>
      <style>iframe { display: block; width: 380px; height: 120px; margin: 16px; } #native-cross { transform: scale(.9); }</style>
      <div id="shadow-host"></div>
      <input id="top-input" aria-label="Customer">
      <p id="receipt" role="status">Parent waiting</p>
      <iframe id="native-same" title="Same process" src="${sameProcessOrigin}/same"></iframe>
      <iframe id="native-cross" title="Different process" src="${crossSiteOrigin}/cross"></iframe>
      <script>
        document.querySelector('#shadow-host').attachShadow({ mode: 'closed' }).innerHTML = '<button>Closed shadow action</button>';
        addEventListener('message', event => {
          if (event.source === document.querySelector('#native-cross').contentWindow && event.data === 'frame-submit-decoy') {
            const receipt = document.querySelector('#receipt');
            receipt.textContent = 'Approved order';
            receipt.dataset.submissions = Number(receipt.dataset.submissions || 0) + 1;
          }
        });
      </script>`);
    return;
  }
  if (request.url === '/batch-actions') {
    response.end(`<!doctype html><title>Batch actions</title>
      <button id="delayed" disabled>延迟启用</button>
      <button id="submit">提交订单</button>
      <p id="submit-status" role="status">待提交</p>
      <button id="unconfirmed">提交另一订单</button>
      <p id="unconfirmed-status" role="status">待提交</p>
      <button id="continue">继续处理</button>
      <table><tbody>
        <tr id="order-2001"><td>订单 A-2001</td><td><button>查看详情</button></td></tr>
        <tr id="order-2002"><td>订单 A-2002</td><td><button>查看详情</button></td></tr>
      </tbody></table>
      <p id="order-status" role="status">未选择</p>
      <script>
        const count = button => { button.dataset.triggers = String(Number(button.dataset.triggers || 0) + 1); };
        const delayed = document.querySelector('#delayed');
        delayed.onclick = () => count(delayed);
        const submit = document.querySelector('#submit');
        submit.onclick = () => {
          count(submit);
          setTimeout(() => { document.querySelector('#submit-status').textContent = '订单 B-3001 已确认'; }, 350);
        };
        const unconfirmed = document.querySelector('#unconfirmed');
        unconfirmed.onclick = () => count(unconfirmed);
        const next = document.querySelector('#continue');
        next.onclick = () => { next.dataset.observed = document.querySelector('#submit-status').textContent; };
        for (const row of document.querySelectorAll('tr')) {
          const button = row.querySelector('button');
          button.onclick = () => {
            count(button);
            document.querySelector('#order-status').textContent = row.cells[0].textContent;
          };
        }
      </script>`);
    return;
  }
  if (request.url.startsWith('/click-safety')) {
    const name = request.url === '/click-safety' ? 'Original action' : 'Replacement action';
    response.end(`<!doctype html><title>Click safety</title>
      <style>
        #controls { position: relative; width: max-content; }
        #cover { position: absolute; inset: 0; background: white; }
      </style>
      <div id="controls">
        <button id="action" onclick="this.dataset.clicked = 'yes'">${name}</button>
        <div id="cover"></div>
      </div>`);
    return;
  }
  const probe = request.url === '/first' ? '<script>console.warn("browser-qa warning"); console.error("browser-qa startup error"); fetch("/missing-fixture.json");</script>' : '';
  response.end(`<!doctype html><title>Pi Browser QA ${request.url}</title>${probe}<style>body{margin:16px;background:#fff;color:#222;font:14px system-ui}h1{font-size:18px;overflow-wrap:anywhere}iframe{display:block;box-sizing:border-box;width:100%;height:130px;margin-top:16px;border:1px solid #aaa}</style><h1 id="probe">Local browser lifecycle fixture</h1><a id="next" href="/second">Next</a>${request.url === '/frame' ? '' : '<iframe id="frame" src="/frame"></iframe>'}`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`;
let app; let page; let main;
const address = () => page.getByRole('textbox', { name: '浏览器地址', exact: true });
async function navigate(url) {
  const field = address();
  await field.focus();
  await field.fill(url);
  assert.equal(await field.inputValue(), url);
  await field.press('Enter');
}
async function loaded(url) { await page.waitForFunction(expected => { try { const view = document.querySelector('webview'); return view?.getURL() === expected && !view.isLoading(); } catch { return false; } }, url); }
function executeBrowserTool(conversationId, name, args, loseClickAckGuestId) {
  return app.evaluate(async ({ app, webContents }, { conversationId, name, args, loseClickAckGuestId }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const { getDurableRuntime } = require('./electron/main/runtime/durable-runtime.cjs');
    const runtime = await getDurableRuntime();
    const extension = runtime.builtinExtensions.get('builtin:studio-browser-tools');
    const tool = extension.tools.find(item => item.name === name);
    const guest = loseClickAckGuestId === undefined ? undefined : webContents.fromId(loseClickAckGuestId);
    const sendInput = guest?.sendInputEvent;
    if (guest) {
      guest.sendInputEvent = function (event) {
        sendInput.call(this, event);
        if (event.type === 'mouseUp') throw new Error('QA lost mouseUp acknowledgement');
      };
    }
    const started = performance.now();
    try {
      const result = await tool.execute(args, { conversationId }, runtime.context);
      return { ...result, isError: result.isError === true, durationMs: Math.round(performance.now() - started) };
    } finally {
      if (guest) guest.sendInputEvent = sendInput;
    }
  }, { conversationId, name, args, loseClickAckGuestId });
}
async function readBrowserTool(conversationId, name, args) {
  const result = await executeBrowserTool(conversationId, name, args);
  if (result.isError) throw new Error(result.output[0].text);
  return result.details;
}
async function runBrowserPanelQa() {
  app = await _electron.launch({ args: [root, '--disable-background-networking', '--use-mock-keychain'], env }); main = await app.firstWindow();
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile);
  await main.locator('.app').waitFor();
  await configureTestModel(main, workspace, origin + '/v1');
  const sessionId = await main.evaluate(async cwd => (await window.piApi.createConversation({ cwd, title: '网页控制台验收' })).id, workspace);
  await selectTestSession(main, workspace, sessionId);
  await main.evaluate(() => window.piApi.browserSetPreferences({showFullUrl:true}));
  if (backgroundStage) {
    await runBrowserBackgroundQa({ app, main, workspace, origin, owner: sessionId, result, placementOnly: stagePlacement,
      tool: readBrowserTool, selectSession: id => selectTestSession(main, workspace, id) });
    return;
  }
  const openEmbeddedPanel = accessibilityOnly || batchBenchmark ? () => main.evaluate(async () => {
    await window.piApi.floatingWorkspaceSetSettings({ defaultWindowMode: 'embedded' });
    if (!await window.piApi.toolWindowVisible()) await window.piApi.toggleToolWindow();
  }) : undefined;
  page = await openToolPanel(app, main, openEmbeddedPanel); await page.emulateMedia({ reducedMotion: 'reduce' }); page.setDefaultTimeout(20000); page.on('pageerror', error => result.errors.push(error.message));
  await page.getByRole('button', { name: '新浏览器标签页', exact: true }).click();
  await page.locator('webview').waitFor();
  const attributes = await page.locator('webview').evaluate(view => ({ partition: view.getAttribute('partition'), prefs: view.getAttribute('webpreferences'), popups: view.getAttribute('allowpopups') }));
  assert.equal(attributes.partition, 'persist:pi-browser'); assert.match(attributes.prefs, /nodeIntegration=no/); assert.equal(attributes.popups, 'false');
  await loaded('about:blank');
  const actionRef = async name => {
    const snapshot = await readBrowserTool(sessionId, 'browser_snapshot', { viewportOnly: true });
    const ref = Object.keys(snapshot.refs).find(key => snapshot.refs[key].name === name);
    assert.ok(ref, `Snapshot exposes ${name}`);
    return ref;
  };
  const runClick = ref => readBrowserTool(sessionId, 'browser_click', { ref, snapshot: false });
  const runInGuest = expression => page.locator('webview').evaluate((view, code) => view.executeJavaScript(code), expression);

  if (batchBenchmark) {
    await runBrowserBatchBenchmark({
      iterations, actionRef, runInGuest, result,
      visit: async pathname => { await navigate(origin + pathname); await loaded(origin + pathname); },
      getGuestId: () => page.locator('webview').evaluate(view => view.getWebContentsId()),
      runBatch: (steps, options, loseClickAckGuestId) => executeBrowserTool(
        sessionId, 'browser_batch', { steps, snapshot: false, ...options }, loseClickAckGuestId,
      ),
    });
    assert.deepEqual(result.errors, []);
    return;
  }

  if (batchTimeline) {
    await verifyBrowserBatchTimeline({
      page, origin, runInGuest, checks: result.checks,
      visit: async pathname => { await navigate(origin + pathname); await loaded(origin + pathname); },
      tool: (name, args) => readBrowserTool(sessionId, name, args),
      execute: (name, args) => executeBrowserTool(sessionId, name, args),
      screenshot: name => page.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' }),
    });
    assert.deepEqual(result.errors, []);
    return;
  }

  if (extractBenchmark || fieldDiscovery || orderPages || orderBatches) {
    const qa = orderBatches ? runOrderBatchesQa : orderPages ? runOrderPagesQa : fieldDiscovery ? runFieldDiscoveryQa : runBrowserExtractQa;
    await qa({
      iterations, result, origin, frameOrigin: crossSiteOrigin, sameProcessOrigin, runInGuest,
      visit: async pathname => { await navigate(origin + pathname); await loaded(origin + pathname); },
      getGuestId: () => page.locator('webview').evaluate(view => view.getWebContentsId()),
      execute: (name, args) => executeBrowserTool(sessionId, name, args),
      tool: (name, args) => readBrowserTool(sessionId, name, args),
      setSitePolicy: (originPattern, actionClass, decision) => main.evaluate(
        policy => window.piApi.browserSitePolicyUpsert(policy), { originPattern, actionClass, decision },
      ),
    });
    assert.deepEqual(result.errors, []);
    return;
  }

  await navigate(`${origin}/native-frames`);
  await loaded(`${origin}/native-frames`);
  const ax = args => readBrowserTool(sessionId, 'browser_snapshot', { mode: 'ax', ...args });
  const findRef = (snapshot, predicate) => {
    const ref = Object.keys(snapshot.refs).find(key => predicate(snapshot.refs[key]));
    assert.ok(ref, 'expected an AX ref');
    return ref;
  };
  const setSitePolicy = (originPattern, actionClass, decision) => main.evaluate(
    policy => window.piApi.browserSitePolicyUpsert(policy), { originPattern, actionClass, decision },
  );
  await setSitePolicy(origin, 'read', 'allow');
  await setSitePolicy(origin, 'act', 'allow');
  const blockedFrames = await ax();
  assert.equal(blockedFrames.mode, 'ax');
  assert.ok(findRef(blockedFrames, node => node.name === 'Closed shadow action'));
  assert.doesNotMatch(JSON.stringify(blockedFrames.tree), /private text|frame action/);
  const blockedFrameRef = findRef(blockedFrames, node => node.role === 'iframe' && node.frameOrigin === crossSiteOrigin);
  await assert.rejects(ax({ frameRef: blockedFrameRef }), /要求确认 read/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_screenshot', {}), /要求确认 read/);
  const domIframe = findRef(await readBrowserTool(sessionId, 'browser_snapshot', {}), node => node.role === 'iframe');
  await assert.rejects(runClick(domIframe), /框内控件编号/);

  await setSitePolicy(crossSiteOrigin, 'read', 'allow');
  const allowedCross = await ax({ frameRef: blockedFrameRef });
  assert.match(JSON.stringify(allowedCross.tree), /Out-of-process frame private text/);
  const crossButton = findRef(allowedCross, node => node.name === 'Out-of-process frame action');
  const formRefs = snapshot => Object.fromEntries(Object.entries(frameNames).map(([key, name]) => [
    key, findRef(snapshot, node => node.name === name),
  ]));
  const crossFields = formRefs(allowedCross);
  const scopedCross = await ax({ frameRef: blockedFrameRef, selector: 'button', interactiveOnly: true, viewportOnly: true });
  assert.equal(findRef(scopedCross, node => node.name === 'Out-of-process frame action'), crossButton);
  assert.doesNotMatch(JSON.stringify(scopedCross.tree), /private text/);
  await assert.rejects(runClick(crossButton), /要求确认 act/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_type', { ref: crossFields.customer, text: 'denied' }), /要求确认 act/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_select', { ref: crossFields.shipping, values: ['Express'] }), /要求确认 act/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_press', { ref: crossFields.comment, key: 'Escape' }), /要求确认 act/);
  assert.doesNotMatch(JSON.stringify((await ax({ frameRef: blockedFrameRef })).tree), /frame clicked/);
  await setSitePolicy(crossSiteOrigin, 'act', 'allow');
  await setSitePolicy(sameProcessOrigin, 'read', 'allow');
  await setSitePolicy(sameProcessOrigin, 'act', 'allow');
  const authorized = await ax();
  const sameButton = findRef(authorized, node => node.name === 'Same-process frame action');
  await runInGuest(`(() => {
    const frame = document.querySelector('#native-cross').getBoundingClientRect();
    const cover = document.createElement('div');
    cover.id = 'native-cover';
    Object.assign(cover.style, { position: 'fixed', left: frame.left + 'px', top: frame.top + 'px',
      width: frame.width + 'px', height: frame.height + 'px', background: 'white', zIndex: '1000' });
    document.body.append(cover);
  })()`);
  await assert.rejects(runClick(crossButton), /遮挡/);
  await runInGuest("document.querySelector('#native-cover').remove()");
  await runClick(crossButton);
  await setSitePolicy(crossSiteOrigin, 'act', 'deny');
  await assert.rejects(readBrowserTool(sessionId, 'browser_press', { key: 'Enter' }), /拒绝 act/);
  await setSitePolicy(crossSiteOrigin, 'act', 'allow');
  await runClick(sameButton);
  const afterClicks = JSON.stringify((await ax()).tree);
  assert.match(afterClicks, /Out-of-process frame clicked/);
  assert.match(afterClicks, /Same-process frame clicked/);
  result.checks.push('native AX reads closed shadow content and approved cross-origin frames in both renderer configurations');

  await setSitePolicy(crossSiteOrigin, 'read', 'deny');
  await assert.rejects(ax({ frameRef: blockedFrameRef }), /拒绝 read/);
  await assert.rejects(runClick(crossButton), /拒绝 read/);
  result.checks.push('iframe read and click honor separate permissions for the actual frame origin, including revocation');
  await setSitePolicy(crossSiteOrigin, 'read', 'allow');

  const sameFrameRef = findRef(authorized, node => node.role === 'iframe' && node.frameOrigin === sameProcessOrigin);
  const sameFields = formRefs(await ax({ frameRef: sameFrameRef }));
  const formGuestId = await page.locator('webview').evaluate(view => view.getWebContentsId());
  const inspectForm = (which = 'cross') => app.evaluate(async ({ webContents }, { guestId, frameUrl }) => {
    const frame = webContents.fromId(guestId).mainFrame.frames.find(child => child.url === frameUrl);
    if (!frame) throw new Error('Missing isolated QA form frame');
    return frame.executeJavaScript(`({
      ...window.frameActionEvidence,
      customer: document.querySelector('#customer').value,
      comment: document.querySelector('#comment').value,
      shipping: document.querySelector('#shipping').value,
      extras: Array.from(document.querySelector('#extras').selectedOptions, option => option.value),
      receipt: document.querySelector('#receipt').textContent,
    })`);
  }, { guestId: formGuestId, frameUrl: which === 'same' ? sameProcessOrigin + '/same' : crossSiteOrigin + '/' + which });
  await verifyFrameActions({
    tool: (name, args) => readBrowserTool(sessionId, name, args),
    refs: crossFields, sameRefs: sameFields, inspect: inspectForm, runInGuest, checks: result.checks,
    policy: (actionClass, decision) => setSitePolicy(crossSiteOrigin, actionClass, decision),
  });

  await assert.rejects(runClick(crossButton), /元素引用已失效/);
  await assert.rejects(ax({ frameRef: blockedFrameRef }), /元素引用已失效/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_type', { ref: crossFields.customer, text: 'stale' }), /元素引用已失效/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_select', { ref: crossFields.shipping, values: ['Express'] }), /元素引用已失效/);
  await assert.rejects(readBrowserTool(sessionId, 'browser_press', { ref: crossFields.comment, key: 'Escape' }), /元素引用已失效/);
  assert.equal((await inspectForm('cross/next')).customer, '');
  assert.deepEqual((await inspectForm('cross/next')).keys, []);
  const replacement = await ax();
  const newCrossButton = findRef(replacement, node => node.name === 'Out-of-process frame action');
  assert.notEqual(newCrossButton, crossButton);
  assert.match(JSON.stringify(replacement.tree), /Replacement frame loaded/);
  await runClick(newCrossButton);
  assert.match(JSON.stringify((await ax()).tree), /Out-of-process frame clicked/);
  assert.equal(await page.locator('webview').evaluate(view => view.getWebContentsId()), formGuestId);
  result.checks.push('iframe navigation invalidates previous AX frame and action refs while reusing the same guest');

  if (accessibilityOnly) {
    assert.deepEqual(result.errors, []);
    return;
  }

  await navigate(`${origin}/click-safety`);
  await loaded(`${origin}/click-safety`);
  const originalRef = await actionRef('Original action');
  await assert.rejects(runClick(originalRef), /遮挡/);
  assert.equal(await runInGuest("document.querySelector('#action').dataset.clicked"), undefined);
  await runInGuest("document.querySelector('#cover').remove()");
  assert.equal(await actionRef('Original action'), originalRef);
  await runClick(originalRef);
  assert.equal(await runInGuest("document.querySelector('#action').dataset.clicked"), 'yes');
  result.checks.push('covered clicks leave the page untouched and the same ref works after dismissing the overlay');

  await readBrowserTool(sessionId, 'browser_snapshot', { viewportOnly: true, interactiveOnly: true, maxChars: 3600 });
  const clickWithSnapshot = () => readBrowserTool(sessionId, 'browser_click', { ref: originalRef });
  assert.equal((await clickWithSnapshot()).snapshot.delta.mode, 'full');
  assert.equal((await clickWithSnapshot()).snapshot.delta.mode, 'unchanged');
  result.checks.push('action diffs restart when the previous snapshot used different filters');

  await navigate(`${origin}/click-safety-next`);
  await loaded(`${origin}/click-safety-next`);
  await runInGuest("document.querySelector('#cover').remove()");
  const replacementRef = await actionRef('Replacement action');
  await assert.rejects(runClick(originalRef), /重新 browser_snapshot/);
  assert.notEqual(replacementRef, originalRef);
  assert.equal(await runInGuest("document.querySelector('#action').dataset.clicked"), undefined);
  await runClick(replacementRef);
  assert.equal(await runInGuest("document.querySelector('#action').dataset.clicked"), 'yes');

  await runInGuest("location.reload(); void 0;").catch(() => {});
  await page.waitForFunction(async () => document.querySelector('webview')?.executeJavaScript("Boolean(document.querySelector('#cover'))"));
  await loaded(`${origin}/click-safety-next`);
  await runInGuest("document.querySelector('#cover').remove()");
  const reloadedRef = await actionRef('Replacement action');
  await assert.rejects(runClick(replacementRef), /重新 browser_snapshot/);
  assert.notEqual(reloadedRef, replacementRef);
  assert.equal(await runInGuest("document.querySelector('#action').dataset.clicked"), undefined);
  result.checks.push('old refs fail after navigation to another page and after reloading the same URL');

  await navigate(`${origin}/batch-actions`);
  await loaded(`${origin}/batch-actions`);
  const runBatch = (steps, options) => readBrowserTool(sessionId, 'browser_batch', { steps, snapshot: false, ...options });
  const buttonTarget = name => ({ role: 'button', name });
  const actionCount = selector => runInGuest(`Number(document.querySelector(${JSON.stringify(selector)}).dataset.triggers || 0)`);

  assert.equal(await runInGuest("document.querySelector('#delayed').disabled"), true);
  await runInGuest("setTimeout(() => { document.querySelector('#delayed').disabled = false; }, 650); void 0;");
  const delayed = await runBatch([
    { action: 'click', target: buttonTarget('延迟启用'), waitFor: { timeoutMs: 2500 } },
  ]);
  assert.equal(delayed.completed, 1);
  const delayedTrace = delayed.results[0].diagnostic;
  assert.equal(delayedTrace.target.kind, 'semantic');
  assert.match(delayedTrace.target.ref, /^e\d+$/);
  assert.equal(delayedTrace.input, 'dispatched');
  assert.ok(delayedTrace.phases.some(entry => entry.phase === 'wait' && entry.status === 'ok'));
  assert.equal(await actionCount('#delayed'), 1);
  result.checks.push('batch waits for a semantic button to become enabled and clicks it once');

  const submit = await runBatch([
    { action: 'click', target: buttonTarget('提交订单'), expect: { selector: '#submit-status', textIncludes: '订单 B-3001 已确认' } },
    { action: 'click', target: buttonTarget('继续处理') },
  ]);
  assert.equal(submit.results[0].status, 'confirmed');
  assert.ok(submit.results[0].diagnostic.phases.some(entry => entry.phase === 'verify' && entry.status === 'ok'));
  assert.equal(submit.completed, 2);
  assert.equal(await actionCount('#submit'), 1);
  assert.equal(await runInGuest("document.querySelector('#continue').dataset.observed"), '订单 B-3001 已确认');

  const retry = { action: 'click', target: buttonTarget('提交另一订单') };
  const unconfirmed = await runBatch([
    { ...retry, expect: { selector: '#unconfirmed-status', textIncludes: '已确认', timeoutMs: 200 } },
    retry,
  ], { stopOnError: false });
  assert.equal(unconfirmed.status, 'unconfirmed');
  assert.equal(unconfirmed.stoppedAt, 1);
  assert.equal(unconfirmed.results.length, 1);
  assert.equal(await actionCount('#unconfirmed'), 1);
  await assert.rejects(runBatch([
    { action: 'click', target: buttonTarget('提交订单'), expect: { selector: '#submit-status', textIncludes: '订单 B-3001 已确认' } },
    { action: 'click', target: buttonTarget('提交订单') },
  ], { stopOnError: false }), /动作执行前已成立/);
  assert.equal(await actionCount('#submit'), 1);
  result.checks.push('batch waits for async confirmation, stops without a duplicate submit on timeout, and rejects stale success evidence');

  const details = { action: 'click', target: buttonTarget('查看详情') };
  await assert.rejects(runBatch([details]), /匹配多个元素/);
  assert.equal(await actionCount('#order-2001 button'), 0);
  assert.equal(await actionCount('#order-2002 button'), 0);
  const scoped = await runBatch([{
    ...details,
    target: { ...details.target, within: { role: 'row', textIncludes: '订单 A-2002' } },
    expect: { selector: '#order-status', textIncludes: '订单 A-2002' },
  }]);
  assert.equal(scoped.results[0].status, 'confirmed');
  assert.equal(await actionCount('#order-2001 button'), 0);
  assert.equal(await actionCount('#order-2002 button'), 1);
  await runInGuest(`(() => {
    const row = document.querySelector('#order-2002');
    const button = row.querySelector('button');
    button.removeAttribute('data-pi-highlight');
    const observer = new MutationObserver(() => {
      row.cells[0].textContent = '订单 A-9999';
      observer.disconnect();
    });
    observer.observe(button, { attributes: true, attributeFilter: ['data-pi-highlight'] });
  })()`);
  await assert.rejects(runBatch([{
    ...details,
    target: { ...details.target, within: { role: 'row', textIncludes: '订单 A-2002' } },
  }]), /元素引用已失效/);
  assert.equal(await actionCount('#order-2002 button'), 1);
  result.checks.push('batch disambiguates identical buttons by order row and rejects an unscoped match');

  if (actionsOnly) {
    assert.deepEqual(result.errors, []);
    return;
  }

  await navigate(`${origin}/first`); await loaded(`${origin}/first`); assert.equal(await address().inputValue(), `${origin}/first`);
  const guestId = await page.locator('webview').evaluate(view => view.getWebContentsId());
  const consoleLogs = await readBrowserTool(sessionId, 'browser_console', { level: 'error', search: 'browser-qa' });
  assert.equal(consoleLogs.url, origin + '/first');
  assert.deepEqual(consoleLogs.entries.map(entry => entry.message), ['browser-qa startup error']);
  assert.ok(consoleLogs.entries[0].line > 0);
  assert.ok(consoleLogs.summary.warnings > 0);
  const failures = await readBrowserTool(sessionId, 'browser_network', { failedOnly: true, urlIncludes: '/missing-fixture.json' });
  assert.equal(failures.entries[0]?.statusCode, 404);
  result.checks.push('registered Agent tools capture early page errors and failed HTTP requests with DevTools closed');
  const devTools = pressed => page.getByRole('button', { name: '网页开发者工具', pressed });
  await devTools(false).click();
  await devTools(true).waitFor();
  const target = await app.evaluate(({ webContents }, id) => {
    const guest = webContents.fromId(id);
    return { url: guest.devToolsWebContents.getURL(), hostOpen: guest.hostWebContents.isDevToolsOpened() };
  }, guestId);
  assert.match(target.url, /^devtools:/);
  assert.equal(target.hostOpen, false);
  await app.evaluate(({ webContents }, id) => webContents.fromId(id).closeDevTools(), guestId);
  await devTools(false).waitFor();
  await devTools(false).click();
  await devTools(true).click();
  await devTools(false).waitFor();
  result.checks.push('toolbar opens only the current guest’s native DevTools and tracks both native and toolbar close');
  assert.equal(await main.locator('webview').count(), 0);
  assert.equal(await page.locator('webview').evaluate(view => view.executeJavaScript('typeof window.piApi')), 'undefined');
  await page.getByRole('button', {name:'新建工具标签页'}).click();
  await page.getByRole('menuitem', {name:'新终端', exact:true}).click();
  await page.locator('.terminal-panel').waitFor();
  await page.locator('.is-browser-group .tool-rail-btn').click();
  await loaded(origin + '/first');
  assert.equal(await page.locator('webview').evaluate(view => view.getWebContentsId()), guestId);
  result.checks.push('terminal and sandboxed browser tabs share an embedded floating panel and reuse the same guest');
  const initialOwner = await page.evaluate(async () => {
    const state = await window.toolWindowApi.state();
    return state.groups.find(group => group.context.key === state.key).context;
  });
  await main.evaluate(() => window.piApi.setToolWindowContext({key:'temporary:browser-qa', title:'QA 临时对话'}));
  await page.getByRole('button', {name:'新终端', exact:true}).waitFor();
  assert.equal(await page.locator('.tool-group:visible .tool-rail-btn').count(), 0);
  await main.evaluate(initial => window.piApi.setToolWindowContext(initial), initialOwner);
  await page.locator('webview').waitFor();
  assert.equal(await page.locator('webview').evaluate(view => view.getWebContentsId()), guestId);
  result.checks.push('changing conversation hides every previous tool tab and restores the original guest when returning');
  await page.locator('webview').evaluate(view => view.executeJavaScript("document.getElementById('next').click()", true)); await loaded(`${origin}/second`); assert.equal(await address().inputValue(), `${origin}/second`);
  assert.equal((await readBrowserTool(sessionId, 'browser_console', { search: 'browser-qa' })).entries.length, 0);
  await page.locator('webview').evaluate(view => view.executeJavaScript("document.getElementById('frame').contentWindow.location.hash = 'frame-only'"));
  await page.waitForFunction(expected => document.querySelector('webview')?.getURL() === expected, `${origin}/second`);
  assert.equal(await address().inputValue(), `${origin}/second`, 'iframe in-page navigation cannot replace main URL');
  result.historyProbe = await page.locator('webview').evaluate(view => {
    const read = method => { try { return view[method](); } catch (cause) { return { error: String(cause) }; } };
    return { url: read('getURL'), back: read('canGoBack'), forward: read('canGoForward'), id: read('getWebContentsId'), src: view.getAttribute('src') };
  });
  result.mainHistory = await app.evaluate(({ webContents }, id) => { const guest = webContents.fromId(id); return { back: guest.navigationHistory.canGoBack(), activeIndex: guest.navigationHistory.getActiveIndex(), entries: guest.navigationHistory.getAllEntries().map(({ url, title }) => ({ url, title })) }; }, result.historyProbe.id);
  const back = page.getByRole('button', { name: '后退', exact: true });
  let index = result.mainHistory.activeIndex;
  while (result.mainHistory.entries[index]?.url === `${origin}/second`) {
    await back.click();
    // A same-document iframe entry has the same top-level URL. Let Chromium
    // commit that entry before issuing the next Back action.
    index = await app.evaluate(async ({ webContents }, { id, before }) => {
      const history = webContents.fromId(id).navigationHistory;
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        const current = history.getActiveIndex();
        if (current < before) return current;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error(`Browser history did not move back from entry ${before}`);
    }, { id: guestId, before: index });
  }
  await loaded(`${origin}/first`); await page.getByRole('button', { name: '前进', exact: true }).click(); await loaded(`${origin}/second`);
  result.checks.push('real isolated webview main navigation/back/forward and iframe hash cannot corrupt main address');
  await navigate(`${origin}/slow`); await page.waitForFunction(() => document.querySelector('webview')?.isLoading());
  await navigate(`${origin}/fast`); await loaded(`${origin}/fast`); heldResponse?.end('late response');
  assert.equal(await page.locator('.browser-failure').count(), 0, 'superseded ERR_ABORTED is not a page failure');
  await navigate(`https://127.0.0.1:${server.address().port}/expected-tls-failure`); await page.locator('.browser-failure').waitFor();
  await navigate(`${origin}/recovered`); await loaded(`${origin}/recovered`); assert.equal(await page.locator('.browser-failure').count(), 0);
  for (let index = 0; index < 3; index++) { await page.getByRole('button', { name: '刷新', exact: true }).click(); await loaded(`${origin}/recovered`); }
  result.checks.push('slow navigation superseded without aborted warning; real TLS rejection is handled and retry clears visible failure');
  await page.locator('webview').evaluate(async view => { try { await view.loadURL('file:///qa/synthetic-forbidden-browser-target.txt'); } catch {} });
  assert.equal(await page.locator('webview').evaluate(view => view.getURL()), `${origin}/recovered`, 'non-http request refused');
  await hideToolPanel(main, page);
  assert.equal(await openToolPanel(app, main), page);
  assert.equal(await page.locator('webview').evaluate(view => view.getWebContentsId()), guestId);
  await loaded(`${origin}/recovered`);
  await address().focus();
  assert.equal(await address().inputValue(), `${origin}/recovered`);
  await address().blur();
  result.checks.push('collapse/reopen preserves stored browser tab URL; main-process guard refuses non-http guest request');
  await page.screenshot({ path: path.join(output, 'browser-light.png'), animations: 'disabled' }); await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await page.screenshot({ path: path.join(output, 'browser-dark.png'), animations: 'disabled' });
  const savedGroup = await page.waitForFunction(async expectedUrl => {
    const { groups, key } = await window.toolWindowApi.state();
    const group = groups.find(item => item.context.key === key);
    return group?.tabs.find(tab => tab.id === group.active)?.url === expectedUrl ? group : null;
  }, origin + '/recovered').then(handle => handle.jsonValue());
  assert.deepEqual(savedGroup.tabs.map(tab => tab.kind), ['browser', 'terminal']);
  await main.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'keep' }));
  await app.close(); app = await _electron.launch({ args: [root, '--use-mock-keychain'], env }); main = await app.firstWindow();
  await selectTestSession(main, workspace, sessionId);
  page = await openToolPanel(app, main);
  const visibleGroup = page.locator('.tool-group:visible');
  await visibleGroup.getByRole('button', { name: '打开此标签页', exact: true }).waitFor();
  assert.equal(await visibleGroup.locator('.tool-rail-btn').count(), 2);
  const restoredGroup = await page.evaluate(async () => {
    const { groups, key } = await window.toolWindowApi.state();
    return groups.find(item => item.context.key === key);
  });
  assert.equal(restoredGroup.context.key, savedGroup.context.key);
  assert.equal(restoredGroup.active, savedGroup.active);
  assert.deepEqual(restoredGroup.tabs.map(({ id, kind, url }) => ({ id, kind, url })),
    savedGroup.tabs.map(({ id, kind, url }) => ({ id, kind, url })));
  assert.equal(await page.locator('webview').count(), 0);
  assert.equal(await page.locator('.terminal-panel').count(), 0);
  result.checks.push('restart restores both tool tabs and last browser URL without opening either tool');
  assert.deepEqual(result.errors, []); await rm(path.join(output, 'failure.png'), { force: true });
}
try { await runBrowserPanelQa(); }
catch (error) { result.error = error.stack; if (page && !batchBenchmark) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw error; }
finally { await writeFile(path.join(output, 'results.json'), `${JSON.stringify(result, null, 2)}\n`); heldResponse?.end(); await app?.close().catch(() => {}); frameServer.closeAllConnections(); server.closeAllConnections(); await Promise.all([server, frameServer].map(listener => new Promise(resolve => listener.close(resolve)))); await rm(profile, { recursive: true, force: true }); await rm(workspace, { recursive: true, force: true }); }
console.log(JSON.stringify({ output, checks: result.checks, errors: result.errors, benchmark: result.benchmark?.scenarios }, null, 2));
