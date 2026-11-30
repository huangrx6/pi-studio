import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pi-studio-market-cache-')));
const profile = path.join(base, 'profile');
const workspace = path.join(base, 'workspace');
const ttl = 5 * 60_000;
let now = Date.now();
let name = 'Cache QA first';
let requests = 0;
let gate;
let resume;
let app;
let page;
const server = createServer(async (req, res) => {
  if (req.url !== '/registry.json') { res.writeHead(404).end(); return; }
  requests++;
  await gate;
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ plugins: [{ id: 'qa.cache', name, publisher: 'QA',
    versions: [{ version: '1.0.0', download: './fixture.zip' }] }] }));
});
async function setTime() {
  await app.evaluate((_electron, value) => { Date.now = () => value; }, now);
  await page.clock.setFixedTime(now);
}
async function start() {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1200, 840));
  await setTime();
}
const nav = () => page.locator('.settings-navigation');
const catalog = () => page.getByRole('region', { name: '插件目录', exact: true });
const card = () => catalog().getByRole('button', { name: '查看插件 ' + name, exact: true });
async function enterMarket() {
  if (!await nav().isVisible()) await page.locator('.sidebar-bottom button[aria-label="设置"]').click();
  await nav().getByRole('button', { name: '插件', exact: true }).click();
  await catalog().waitFor();
}
async function leaveMarket() {
  await nav().getByRole('button', { name: '通用', exact: true }).click();
  await catalog().waitFor({ state: 'detached' });
}
async function disconnect() {
  if (!server.listening) return;
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

try {
  await Promise.all([profile, workspace].map(dir => mkdir(dir)));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  await start();
  await page.evaluate(location => window.piApi.addPluginSource({ type: 'registry', name: 'Cache QA', location }),
    `http://127.0.0.1:${server.address().port}/registry.json`);
  await enterMarket(); await card().waitFor();
  for (let i = 0; i < 3; i++) {
    await leaveMarket(); await enterMarket(); await card().waitFor();
    await page.locator('button[aria-label="刷新目录"]:enabled').waitFor();
  }
  assert.equal(requests, 1);
  console.log('有效期内实际打开市场 4 次，目录源收到 1 个 HTTP 请求。');

  await leaveMarket(); now += ttl + 1; await setTime();
  gate = new Promise(resolve => { resume = resolve; });
  await enterMarket(); await card().waitFor();
  await page.locator('button[aria-label="刷新目录"]:disabled').waitFor();
  name = 'Cache QA updated'; resume(); await card().waitFor();
  assert.equal(requests, 2);
  console.log('缓存过期后仍显示旧卡片，收到第 2 个请求并更新卡片。');

  await app.close(); app = undefined;
  await disconnect();
  now += ttl + 1;
  await start(); await enterMarket(); await card().waitFor();
  await catalog().locator('summary').filter({ hasText: '来源刷新失败，已显示上次的目录' }).click();
  await catalog().getByText(/刷新失败，正在显示上次读取的目录/).waitFor();
  console.log('断开目录源并重启 Electron，市场显示上次更新的卡片和离线回退提示。');
} finally {
  resume?.();
  await app?.close();
  await disconnect();
  await rm(base, { recursive: true, force: true });
}
