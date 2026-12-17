import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { recordSpatialMotion } from './spatial-motion.mjs';

const output = path.resolve('.qa/rail-motion');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
const other = path.join(profile, 'other');
let app;
try {
  await mkdir(workspace);
  await mkdir(other);
  const desktop = await launchTestDesktop(workspace, profile, 1152, 760);
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), workspace, other);
  const stopMotion = process.env.PI_RECORD_RAIL && await recordSpatialMotion(page, output);
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await page.locator('.spatial-drawer-links').getByText('系统设置', { exact: true }).click();
  const rail = page.locator('.studio-sidebar:visible');
  const trigger = rail.locator('.studio-sidebar-module');
  const toggle = rail.locator('.studio-sidebar-toggle');
  const menu = page.locator('.studio-sidebar-menu');
  const shot = async name => {
    await page.waitForTimeout(320);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  };
  async function verifyMenu(closed) {
    if (stopMotion) await page.waitForTimeout(400);
    await trigger.click();
    await menu.waitFor();
    await shot(closed ? 'menu-collapsed' : 'menu-expanded');
    assert.equal(await menu.locator('.studio-sidebar-menu-item').count(), 4);
    assert.equal(await menu.locator('.studio-sidebar-menu-item[aria-checked=true]:focus').textContent(), '系统设置');
    if (stopMotion) await page.waitForTimeout(420);
    await page.keyboard.press('Home');
    await page.keyboard.press('End');
    assert.equal(await menu.locator('button:focus').textContent(), '系统设置');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true);
    if (stopMotion) await page.waitForTimeout(300);
  }
  async function trace(name) {
    await page.mouse.move(750, 400);
    const frames = await rail.evaluate(async root => {
      const rect = sel => root.querySelector(sel).getBoundingClientRect();
      const samples = [];
      const list = root.querySelector('.settings-navigation-pages, .spatial-subnav');
      const heading = list?.querySelector('.nav-section-label, h2');
      const label = root.querySelector('.settings-nav-row span, .spatial-subnav button span, .spatial-scratch-new span, .t2-thread-tabs span');
      const sample = () => {
        const module = rect('.studio-sidebar-module-icon');
        const button = rect('.studio-sidebar-toggle svg');
        const first = rect('.settings-nav-row svg, .spatial-subnav button svg, .spatial-scratch-new svg, .t2-thread-tabs svg');
        const active = root.querySelector('[aria-current=page]')?.getBoundingClientRect();
        const headingStyle = heading && getComputedStyle(heading);
        samples.push({ time: performance.now(), width: root.getBoundingClientRect().width,
          overflow: list && list.scrollWidth - list.clientWidth,
          scrollbar: list && list.offsetHeight - list.clientHeight,
          headingText: heading ? Number(headingStyle.opacity) : 0,
          headingBleed: heading && headingStyle.overflowY === 'visible' && Number(headingStyle.opacity) > 0
            && heading.scrollHeight > heading.clientHeight,
          text: Number(getComputedStyle(label).opacity),
          searchText: root.querySelector('.settings-search input') && Number(getComputedStyle(root.querySelector('.settings-search input')).opacity),
          activeY: active?.y, search: root.querySelector('.settings-search svg')?.getBoundingClientRect().x,
          x: module.x, y: module.y, first: first.x, toggleX: button.x, toggleY: button.y,
          opacity: Number(getComputedStyle(root.querySelector('.studio-sidebar-module-label')).opacity) });
      };
      sample();
      root.querySelector('.studio-sidebar-toggle').click();
      do {
        await new Promise(requestAnimationFrame);
        sample();
      } while (performance.now() - samples[0].time < 440);
      return samples;
    });
    await writeFile(path.join(output, name + '.json'), JSON.stringify(frames));
    const end = frames.at(-1);
    const closed = end.width === 48;
    console.log(name, frames[0].width, end.width, new Set(frames.map(f => f.width)).size, 'widths');
    assert.ok(closed !== (frames[0].width === 48));
    assert.ok(frames.every(f => Math.abs(f.x - f.first) <= 1.5), 'module must follow the nav icons');
    assert.ok(frames.every(f => !f.search || Math.abs(f.x - f.search) <= 1.5), 'search must follow the nav icons');
    assert.ok(frames.every(f => Math.abs(f.toggleY - end.toggleY) < 1), 'toggle must not jump vertically');
    assert.ok(frames.every(f => !f.scrollbar && !f.overflow), 'the list must never produce horizontal overflow');
    assert.ok(frames.every(f => !f.headingBleed), 'headings must not bleed into the row below');
    // An opacity below half a channel step rounds to transparent at 8 bits.
    assert.ok(frames.every(f => f.width >= 164 || Math.max(f.opacity, f.text, f.headingText, f.searchText) < 0.5 / 255),
      'no partial labels in the icon rail');
    assert.ok(frames.every((f, i) => !i || (closed ? f.text <= frames[i-1].text : f.text >= frames[i-1].text)),
      'text never flashes during a one-way transition');
    if (name === 'settings-end-open') {
      assert.ok(frames.every(f => f.activeY <= end.activeY + 8), 'last option must not jump back into view at the end');
      const list = await rail.locator('.settings-navigation-pages').boundingBox();
      const last = await rail.locator('.settings-nav-row.is-active').boundingBox();
      assert.ok(list.y + list.height - last.y - last.height >= 7, 'selection stays clear of the faded edge');
    }
    assert.ok(frames.some(f => f.opacity > 0 && f.opacity < 1));
    assert.equal(end.opacity, closed ? 0 : 1);
    assert.ok(closed ? Math.abs(end.x - end.toggleX) < 1 : Math.abs(end.y - end.toggleY) < 1);
    await shot(name);
  }
  await rail.locator('.settings-nav-row').first().waitFor();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await shot('expanded');
  if (stopMotion) console.log('Start of sidebar recording', Date.now());
  await verifyMenu(false);
  await trace('settings-closed');
  await verifyMenu(true);
  await trace('settings-open');
  if (stopMotion) await stopMotion();
  await toggle.click();
  await page.waitForTimeout(95);
  await toggle.evaluate(el => el.click());
  await page.waitForTimeout(400);
  assert.equal((await rail.boundingBox()).width, 272);
  await toggle.click();
  await page.waitForTimeout(320);
  await rail.getByRole('button', { name: '搜索设置' }).click();
  const search = page.getByRole('searchbox', { name: '搜索设置' });
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  await page.keyboard.type('model');
  await page.waitForTimeout(330);
  assert.equal(await search.inputValue(), 'model');
  await page.keyboard.press('Escape');
  assert.equal(await search.inputValue(), '');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await toggle.click();
  assert.equal((await rail.boundingBox()).width, 48);
  await rail.getByRole('button', { name: '搜索设置' }).click();
  assert.equal(await page.getByRole('searchbox', { name: '搜索设置' }).evaluate(el => el === document.activeElement), true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'true'; });
  await toggle.click();
  assert.equal((await rail.boundingBox()).width, 48);
  await toggle.click();
  assert.equal((await rail.boundingBox()).width, 272);
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
  const grip = rail.locator('.studio-sidebar-grip');
  await grip.focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(360);
  assert.equal((await rail.boundingBox()).width, 208);
  await trace('settings-min-closed');
  await trace('settings-min-open');
  const handle = await grip.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 36);
  await page.mouse.down();
  await page.mouse.move(handle.x + 200, handle.y + 36, { steps: 6 });
  await page.mouse.up();
  assert.equal((await rail.boundingBox()).width, 380);
  await trace('settings-max-closed');
  await trace('settings-max-open');
  await grip.dblclick();
  await page.waitForTimeout(360);
  assert.equal((await rail.boundingBox()).width, 272);
  await rail.locator('.settings-nav-row').last().click();
  await page.waitForTimeout(360);
  await trace('settings-end-closed');
  await trace('settings-end-open');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html')).setContentSize(900, 640));
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  for (const [label, name] of [['能力中心', 'capabilities'], ['临时对话', 'scratch'], ['项目空间', 'thread']]) {
    await trigger.click();
    await menu.getByRole('menuitemradio', { name }).click();
    if (name === 'thread') {
      await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
      await page.locator('.spatial-board-card').filter({ hasText: '检查工作区磁盘占用' }).click();
    }
    await page.locator('.studio-sidebar[data-rail=' + name + ']:visible').waitFor();
    await page.waitForTimeout(550);
    await trace(name + '-toggle');
    await trace(name + '-back');
  }
  // Switch through the popover menu, including a return to the most recent thread.
  // Both the sidebar and its focus target should survive the entire round trip.
  assert.equal((await rail.boundingBox()).width, 272);
  const sharedRail = await rail.elementHandle();
  const sharedTrigger = await trigger.elementHandle();
  await grip.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('.studio-sidebar').getBoundingClientRect().width === 288);
  const switchModule = async (label, name, width) => {
    const start = await trigger.boundingBox();
    await trigger.click();
    await menu.waitFor();
    if (label === '最近会话') {
      await shot('recent-' + width);
      await menu.locator('.studio-sidebar-menu-recent').click();
    } else {
      await menu.getByRole('menuitemradio', { name: label }).click();
    }
    await page.locator('.studio-sidebar[data-rail=' + name + ']').waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await menu.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.studio-sidebar').count(), 1);
    assert.equal(await sharedRail.evaluate(el => el.isConnected), true);
    assert.equal(await sharedTrigger.evaluate(el => el.isConnected), true);
    assert.deepEqual(await trigger.boundingBox(), start);
    assert.equal((await rail.boundingBox()).width, width);
  };
  await switchModule('临时对话', 'scratch', 288);
  await switchModule('能力中心', 'capabilities', 288);
  await switchModule('系统设置', 'settings', 288);
  await switchModule('最近会话', 'thread', 288);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await toggle.click();
  await switchModule('系统设置', 'settings', 48);
  await switchModule('最近会话', 'thread', 48);
  await toggle.click();
  assert.equal((await rail.boundingBox()).width, 288);
  console.log('Shared rail, footer and custom width stayed in place across modules');
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
