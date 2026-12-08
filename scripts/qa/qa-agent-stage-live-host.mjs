/**
 * Live host for the agent-stage spike: starts an isolated Electron, opens the floating workspace,
 * lets the "Agent" open one page in the background, then stays alive so a human (or desktop
 * automation) can drive the real window. A local HTTP control port exposes probes and helpers.
 *
 * Build first. Run: node scripts/qa/qa-agent-stage-live-host.mjs
 * Control: GET http://127.0.0.1:<port>/{probe|snapshot|ai?n=5|count|tabs?n=4|zoom?f=1.25|slow-nav|shot|quit}
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openToolPanel } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/agent-stage-live/', import.meta.url));
await mkdir(output, { recursive: true });
const fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-stage-live-')));

const page = `<!doctype html><html><head><title>Live Page</title><style>
  body{font-family:sans-serif;margin:40px;background:#f6f7f9}button,input{font-size:16px;padding:8px 12px;margin:8px}
  #box{width:240px;height:120px;background:#dbe7ff;border-radius:12px;margin-top:24px;transition:background .2s}
  #count{font-size:48px;font-weight:700}</style></head>
  <body><h1>Agent stage live</h1><div id="count">0</div><button id="btn">Click me</button>
  <input id="name" placeholder="name"><div id="box"></div>
  <script>let n=0;document.getElementById('btn').onclick=()=>{n++;document.getElementById('count').textContent=n;
  document.getElementById('box').style.background=['#ffd6a5','#c6f6d5','#fbd6e3','#dbe7ff'][n%4];};</script></body></html>`;
const slowPage = page.replace('<title>Live Page</title>', '<title>Slow Page</title>');
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (req.url.startsWith('/slow')) setTimeout(() => res.end(slowPage), 4000); else res.end(page);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const workspace = path.join(fixture, 'workspace');
await mkdir(workspace);
const desktop = await launchTestDesktop(workspace, path.join(fixture, 'profile'), 1180, 800);
const { app } = desktop;
const main = desktop.page;
const tools = await openToolPanel(app, main);
await tools.locator('.tool-picker, .tool-tab').first().waitFor();
const ownerKey = await tools.evaluate(async () => (await window.toolWindowApi.state()).key);

// The Agent opens a page in the background (same path as browser_open). Activation is left to the human.
const tabId = await app.evaluate(async ({ app }, target) => {
  const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
  return (await require('./electron/main/domains/browser/service/commands.cjs').requestOpenBrowserTab(target, { newTab: true })).id;
}, origin + '/');
await tools.locator(`.tool-tab[data-agent-tab='true']`).waitFor();

// The body runs inside the Electron main process with `require`, `webContents` and `arg` in scope.
const mainRequire = (body, arg) => app.evaluate(async ({ app }, { body, arg }) => {
  const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
  const { webContents } = require('electron');
  const fn = new Function('require', 'webContents', 'arg', `return (async () => { ${body} })();`);
  return fn(require, webContents, arg);
}, { body, arg });
const probe = () => mainRequire(`
  const toolWindow = require('./electron/main/services/tool-window/index.cjs');
  const { getBrowserControlState } = require('./electron/main/domains/browser/service/queue.cjs');
  const { listBrowserTabs } = require('./electron/main/domains/browser/service/tabs.cjs');
  const stage = toolWindow.contentStageProbe();
  const control = getBrowserControlState();
  return { stage, control: { paused: control.paused, pausedTabs: control.pausedTabs, activity: control.activity }, tabs: listBrowserTabs().map(t => ({ id: t.id, url: t.url, title: t.title })) };
`);
const guestId = async () => {
  const stagePage = main.context().pages().find(p => p.url().includes('mode=browser-stage'));
  return stagePage ? stagePage.locator('webview').evaluate(v => v.getWebContentsId()) : null;
};
let aiRun = null;
// Loopback + token: this port can drive the isolated test instance, so every request must present the token.
const token = randomBytes(16).toString('hex');
const control = createServer(async (req, res) => {
  const json = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  const url = new URL(req.url, 'http://x');
  if (url.searchParams.get('token') !== token) return json({ error: 'forbidden' }, 403);
  try {
    if (url.pathname === '/probe') return json(await probe());
    if (url.pathname === '/state') return json(await tools.evaluate(() => window.toolWindowApi.state()));
    // QA-only: activate a tab of the current group by id (no arbitrary commands are accepted).
    if (url.pathname === '/activate') {
      const id = String(url.searchParams.get('tab') || '');
      const ok = await tools.evaluate(([key, id]) => window.toolWindowApi.state().then(s => { const g = s.groups.find(x => x.context.key === key); if (!g?.tabs.some(t => t.id === id)) return false; return window.toolWindowApi.command(key, { kind: 'activate', id }).then(() => true); }), [ownerKey, id]);
      await delay(Number(url.searchParams.get('wait')) || 400);
      return json({ ok, stage: (await probe()).stage });
    }
    // QA-only helpers for the blank/first-navigation cases; URLs are restricted to about:blank or the fixture origin.
    if (url.pathname === '/nav-blank') {
      await mainRequire(`const { navigateBrowserTab } = require('./electron/main/domains/browser/service/tabs.cjs'); navigateBrowserTab(arg.tabId, 'about:blank').catch(() => {}); return true;`, { tabId });
      await delay(Number(url.searchParams.get('wait')) || 600);
      return json(await probe());
    }
    if (url.pathname === '/new-agent') {
      const target = url.searchParams.get('url') || 'about:blank';
      if (target !== 'about:blank' && !target.startsWith(origin)) return json({ error: 'url not allowed' }, 400);
      const id = await mainRequire(`const { requestOpenBrowserTab } = require('./electron/main/domains/browser/service/commands.cjs'); return (await requestOpenBrowserTab(arg.url, { newTab: true })).id;`, { url: target });
      return json({ tabId: id });
    }
    if (url.pathname === '/menu') {
      const open = url.searchParams.get('close') !== '1';
      const button = tools.locator('button[aria-label="新建工具标签页"]');
      if (open) await button.click(); else await tools.keyboard.press('Escape');
      await delay(Number(url.searchParams.get('wait')) || 900);
      const freeze = await tools.evaluate(() => { const img = document.querySelector('.tool-agent-stage-freeze'); return { menu: !!document.querySelector('[role="menu"]'), freeze: !!img, natural: img ? img.naturalWidth : 0 }; });
      return json({ ...freeze, stage: (await probe()).stage });
    }
    // QA-only: fire a real toast through the gated hook (PI_STUDIO_QA=1). Fixed message; no code is accepted.
    if (url.pathname === '/toast') {
      const tone = ['error', 'info', 'success', 'warning'].includes(url.searchParams.get('tone')) ? url.searchParams.get('tone') : 'error';
      const duration = Math.min(60_000, Number(url.searchParams.get('ms')) || 8000);
      const fired = await tools.evaluate(([tone, duration]) => { const t = window.__piQaToast; if (!t) return false; t('QA toast · 测试遮挡', tone, duration); return true; }, [tone, duration]);
      return json({ fired });
    }
    // Which webContents actually holds focus right now (main-process truth, not renderer hasFocus).
    if (url.pathname === '/focus') return json(await app.evaluate(({ BrowserWindow, webContents }, mainUrl) => {
      const main = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === mainUrl);
      const tool = main.contentView.children.find(c => c.webContents?.getURL().split('?')[0].endsWith('/tools.html'));
      const stage = main.contentView.children.find(c => c.webContents?.getURL().includes('mode=browser-stage'));
      const focused = webContents.getFocusedWebContents();
      return { winFocused: main.isFocused(), focusedId: focused?.id, tool: { id: tool?.webContents.id, focused: tool?.webContents.isFocused() }, stage: stage ? { id: stage.webContents.id, focused: stage.webContents.isFocused(), guest: stage.webContents.getType() } : null };
    }, main.url()));
    // Translate a DOM selector in the tool renderer into screen / window-normalized coordinates for real clicks.
    if (url.pathname === '/target') {
      const sel = url.searchParams.get('sel');
      const r = await tools.evaluate(sel => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, sx: window.screenX, sy: window.screenY }; }, sel);
      if (!r) return json({ error: 'not found', sel }, 404);
      const wins = await app.evaluate(({ BrowserWindow, BaseWindow }, mainUrl) => {
        const main = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === mainUrl);
        const tool = main.contentView.children.find(c => c.webContents?.getURL().split('?')[0].endsWith('/tools.html'));
        const owner = BaseWindow.getAllWindows().find(w => w.contentView.children.includes(tool));
        return { toolOwner: owner.getBounds(), tool: tool.getBounds(), zoom: tool.webContents.getZoomFactor() };
      }, main.url());
      const cx = wins.toolOwner.x + wins.tool.x + (r.x + r.w / 2) * wins.zoom, cy = wins.toolOwner.y + wins.tool.y + (r.y + r.h / 2) * wins.zoom;
      const win = wins.toolOwner;
      return json({ sel, rect: r, win, tool: wins.tool, zoom: wins.zoom, screen: { x: Math.round(cx), y: Math.round(cy) }, norm: { x: Math.round((cx - win.x) / win.width * 1000), y: Math.round((cy - win.y) / win.height * 1000) } });
    }
    if (url.pathname === '/guest') return json({ guestId: await guestId(), tabId });
    if (url.pathname === '/snapshot') {
      const guest = await guestId();
      return json(await mainRequire(`
        const { captureBrowserSnapshot } = require('./electron/main/domains/browser/service/snapshot.cjs');
        const s = await captureBrowserSnapshot(webContents.fromId(arg.guest), { interactiveOnly: true });
        return { refs: (s.outline || '').match(/\\[e\\d+\\]/g)?.length ?? 0 };`, { guest }));
    }
    if (url.pathname === '/count') {
      const stagePage = main.context().pages().find(p => p.url().includes('mode=browser-stage'));
      return json({ count: await stagePage.locator('webview').evaluate(v => v.executeJavaScript('document.getElementById("count").textContent')) });
    }
    if (url.pathname === '/ai') {
      const n = Math.min(30, Number(url.searchParams.get('n')) || 5);
      const guest = await guestId();
      const runId = Date.now();
      aiRun = { id: runId, done: 0, ok: 0, errors: [] };
      const run = aiRun;
      // Fire and forget: the caller keeps interacting with the window while the Agent works.
      (async () => {
        for (let i = 0; i < n; i++) {
          try {
            await mainRequire(`
              const { captureBrowserSnapshot } = require('./electron/main/domains/browser/service/snapshot.cjs');
              const { clickBrowserRef } = require('./electron/main/domains/browser/service/actions.cjs');
              const s = await captureBrowserSnapshot(webContents.fromId(arg.guest), { interactiveOnly: true });
              const ref = (s.outline.match(/\\[(e\\d+)\\][^\\n]*Click me/) || s.outline.match(/Click me[^\\n]*\\[(e\\d+)\\]/) || [])[1] || (s.outline || '').match(/\\[(e\\d+)\\]/)?.[1]; if (!ref) throw new Error('no ref');
              await clickBrowserRef(arg.tabId, ref); return true;`, { guest, tabId });
            run.ok++;
          } catch (error) { run.errors.push(String(error?.message || error)); }
          run.done++;
          await delay(400);
        }
      })();
      return json({ started: runId, n });
    }
    if (url.pathname === '/ai-status') return json(aiRun);
    if (url.pathname === '/tabs') {
      const n = Math.min(8, Number(url.searchParams.get('n')) || 3);
      await tools.evaluate(async ([key, count]) => { for (let i = 0; i < count; i++) await window.toolWindowApi.command(key, { kind: 'open', request: { kind: 'terminal' } }); }, [ownerKey, n]);
      await delay(800);
      return json(await probe());
    }
    if (url.pathname === '/activate-manual') {
      await tools.evaluate(key => { const api = window.toolWindowApi; return api.state().then(s => { const g = s.groups.find(x => x.context.key === key); const t = g.tabs.find(x => !x.agentOwnerKey); return api.command(key, { kind: 'activate', id: t.id }); }); }, ownerKey);
      await delay(300);
      return json(await probe());
    }
    if (url.pathname === '/zoom') {
      const f = Number(url.searchParams.get('f')) || 1;
      await tools.evaluate(f => document.body.style.zoom === '' && f, 1);
      const id = await app.evaluate(({ BrowserWindow }, mainUrl) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === mainUrl).contentView.children.find(c => c.webContents?.getURL().split('?')[0].endsWith('/tools.html')).webContents.id, main.url());
      await app.evaluate(({ webContents }, [id, f]) => webContents.fromId(id).setZoomFactor(f), [id, f]);
      await delay(300);
      return json(await probe());
    }
    if (url.pathname === '/slow-nav') {
      await mainRequire(`const { navigateBrowserTab } = require('./electron/main/domains/browser/service/tabs.cjs'); navigateBrowserTab(arg.tabId, arg.url).catch(() => {}); return true;`, { tabId, url: origin + '/slow' });
      return json({ navigating: true });
    }
    if (url.pathname === '/shot') {
      const name = url.searchParams.get('name') || `shot-${Date.now()}`;
      await tools.screenshot({ path: path.join(output, name + '.png'), scale: 'css' }).catch(() => {});
      const pixels = await app.evaluate(async ({ desktopCapturer }, mainUrl) => {
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1400, height: 1000 } });
        const main = sources.find(s => s.name?.includes('Pi Studio') || s.name?.includes('Electron') || s.name?.includes('浮动'));
        return main ? { size: main.thumbnail.getSize(), png: main.thumbnail.toPNG().toString('base64').length } : { sources: sources.map(s => s.name) };
      }, main.url()).catch(error => ({ error: String(error?.message || error) }));
      if (pixels.png) {
        const base64 = await app.evaluate(async ({ desktopCapturer }) => { const s = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1400, height: 1000 } }))[0]; return s.thumbnail.toPNG().toString('base64'); });
        await writeFile(path.join(output, name + '-os.png'), Buffer.from(base64, 'base64'));
      }
      return json({ saved: name, os: pixels });
    }
    if (url.pathname === '/quit') { json({ quitting: true }); setTimeout(() => app.close().finally(() => process.exit(0)), 200); return; }
    json({ error: 'unknown' }, 404);
  } catch (error) { json({ error: String(error?.stack || error) }, 500); }
});
await new Promise(resolve => control.listen(0, '127.0.0.1', resolve));
const port = control.address().port;
await writeFile(path.join(output, 'port'), String(port));
await writeFile(path.join(output, 'token'), token);
console.log(JSON.stringify({ ready: true, port, tabId, ownerKey, output }));
process.on('SIGTERM', async () => { await app.close().catch(() => {}); await rm(fixture, { recursive: true, force: true }).catch(() => {}); process.exit(0); });
