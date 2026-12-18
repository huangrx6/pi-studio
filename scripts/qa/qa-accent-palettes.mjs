/** Check the built renderer with each saved palette, including real hover styles. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { PALETTE_PRESETS } from '../../web/src/shared/lib/preferences.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/palette');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const env = { ...process.env, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile, 'studio.sqlite'), CODEX_HOME: path.join(profile, 'codex') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;

function contrast(node) {
  // Let Chromium resolve color-mix() and round to painted sRGB channels.
  const ctx = document.createElement('canvas').getContext('2d');
  const luminance = color => {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, byte => {
      const x = byte / 255;
      return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
    });
    return r * .2126 + g * .7152 + b * .0722;
  };
  const style = getComputedStyle(node);
  const a = luminance(style.color);
  const b = luminance(style.backgroundColor);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

let app;
try {
  app = await _electron.launch({ args: [root], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('[data-settings-page=appearance]').click();
  const card = page.locator('.settings-preference-card').filter({ has: page.locator('.theme-mode-picker') });
  const palette = card.getByRole('radiogroup', { name: '强调色' });
  await palette.waitFor();
  const checkLayout = async () => assert.ok(await palette.evaluate(grid => grid.scrollWidth <= grid.clientWidth
    && [...grid.children].every(item => item.scrollWidth <= item.clientWidth)
    && grid.getBoundingClientRect().right <= innerWidth));
  const shot = (name, target = card) => target.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
  const checkSegments = async () => {
    for (const label of ['圆角风格', '阅读字号预设']) {
      const group = page.getByRole('group', { name: label, exact: true });
      const sizes = await group.locator('button').evaluateAll(buttons => buttons.map(button =>
        [button.offsetWidth, button.offsetHeight, button.scrollWidth <= button.clientWidth, button.offsetTop]));
      console.log(label, sizes);
      assert.equal(sizes.length, label === '圆角风格' ? 4 : 3);
      assert.ok(sizes.every(([w, h, fits]) => fits && Math.abs(w - 2 * h) <= 1));
      assert.ok(sizes.every(size => size[3] === sizes[0][3]), label + " should fit on one row");
      const active = await group.locator('[aria-pressed=true]').boundingBox();
      const thumb = await group.locator('.settings-segments-thumb').boundingBox();
      assert.ok(['x', 'y', 'width', 'height'].every(key => Math.abs(active[key] - thumb[key]) < 1));
    }
  };
  const white = 'rgb(255, 255, 255)';

  // This page has no submit action. Use a temporary sample of the shared primary button.
  const addSample = () => card.locator('header').evaluate(header => {
    const button = document.createElement('button');
    button.className = 'primary-button';
    button.type = 'button';
    button.id = 'qa-action';
    button.textContent = '保存设置';
    header.append(button);
  });
  const primary = page.locator('#qa-action');
  // Use Chromium's hover state so another foreground window cannot cancel the measurement.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  for (const [theme, caption] of [['light', '浅色'], ['dark', '深色']]) {
    await card.getByRole('button', { name: caption, exact: true }).click();
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    for (const { id, label } of PALETTE_PRESETS) {
      await palette.getByText(label, { exact: true }).click();
      await page.waitForFunction(id => document.documentElement.dataset.palette === id, id);
      await page.mouse.move(1, 1);
      await page.waitForTimeout(300);
      await checkLayout();
      const selected = palette.locator('.is-selected');
      assert.equal(await selected.innerText(), label);
      const text = await selected.evaluate(contrast);
      const mark = card.locator('[aria-pressed=true] .theme-choice-check');
      const check = await mark.evaluate(contrast);
      assert.equal(await mark.locator('svg').evaluate(node => getComputedStyle(node).color), white);
      await addSample();
      const normal = await primary.evaluate(contrast);
      const { root: doc } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#qa-action' });
      await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
      await page.waitForTimeout(250);
      const hover = await primary.evaluate(contrast);
      console.log(theme, id, { text, check, normal, hover });
      assert.ok(check >= 3);
      assert.ok(Math.min(text, normal, hover) >= 4.5);
      assert.notEqual(normal, hover);
      await primary.evaluate(node => node.remove());
    }
    await palette.getByText(theme === 'dark' ? '极光紫' : '电光蓝', { exact: true }).click();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(320);
    await shot(theme);
    await checkSegments();
    await page.locator('[data-settings-page=general]').click();
    const general = page.getByRole('group', { name: '会话进展浮卡默认状态' });
    await general.waitFor();
    await page.waitForTimeout(300);
    await shot(theme + '-general', page.locator('.settings-preference-card').filter({ has: general }));
    await page.locator('[data-settings-page=notifications]').click();
    const send = page.getByRole('button', { name: '发送测试通知', exact: true });
    await send.waitFor();
    await page.mouse.move(1, 1);
    await page.waitForTimeout(350);
    assert.ok(await send.evaluate(contrast) >= 4.5);
    assert.equal(await send.evaluate(node => getComputedStyle(node).color), white);
    assert.equal(await send.locator('svg').evaluate(node => getComputedStyle(node).color), white);
    const switches = page.locator('.settings-content .switch.is-on > span');
    await switches.first().waitFor();
    assert.ok(await switches.evaluateAll((nodes, color) => nodes.every(node => getComputedStyle(node).backgroundColor === color), white));
    await shot(theme + '-actions', page.locator('.nf-settings .settings-page-header'));
    await shot(theme + '-switches', page.locator('.settings-preference-card').filter({ has: page.locator('.switch.is-on') }).first());
    await page.locator('[data-settings-page=appearance]').click();
    await palette.waitFor();
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html')).setContentSize(780, 720));
  await page.waitForTimeout(400);
  await checkLayout();
  await checkSegments();
  await shot('narrow');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
