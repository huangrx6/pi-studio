/** Exercise shared buttons on isolated settings pages without sending notifications. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/buttons/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app, page;

async function read(button) {
  return button.evaluate(async node => {
    const style = getComputedStyle(node);
    await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    const icon = node.querySelector('svg');
    return {
      color: style.color, background: style.backgroundColor, border: style.borderColor,
      opacity: style.opacity, font: [style.fontSize, style.fontWeight, style.lineHeight, style.fontFamily], gap: style.gap, radius: style.borderRadius,
      height: style.height, width: style.width, transform: style.transform,
      iconMatches: !icon || getComputedStyle(icon).color === style.color,
    };
  });
}

async function exercise(button, capture) {
  await page.mouse.move(4, 4);
  const rest = await read(button);
  await button.hover();
  const hover = await read(button);
  await capture?.('hover');
  await page.mouse.down();
  const press = await read(button);
  await capture?.('pressed');
  await page.mouse.move(4, 4);
  await page.mouse.up();
  assert.deepEqual(await read(button), rest);
  assert.notEqual(rest.background, hover.background);
  assert.notEqual(hover.background, press.background);
  for (const state of [rest, hover, press]) {
    assert.equal(state.iconMatches, true);
    assert.equal(state.opacity, '1');
    assert.equal(state.transform, 'none');
    assert.equal(state.width, rest.width);
    assert.equal(state.height, rest.height);
  }
  await button.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.ok(await button.evaluate(node => node.matches(':focus-visible') && getComputedStyle(node).outlineStyle === 'solid'));
  await capture?.('focus');

  // Check the disabled variant in place without triggering OS settings or test notifications.
  await button.evaluate(node => { node.disabled = true; });
  const disabled = await read(button);
  assert.notEqual(disabled.color, rest.color);
  await capture?.('disabled');
  await button.hover();
  assert.deepEqual(await read(button), disabled);
  await page.mouse.move(4, 4);
  await button.evaluate(node => { node.disabled = false; });
  return [rest, hover, press, disabled].map(({ width, ...state }) => state);
}

try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  const header = page.locator('.settings-content .settings-page-header');
  const reference = {};
  for (const id of ['shortcuts', 'usage', 'notifications', 'browser', 'request-events']) {
    await page.locator('[data-settings-page="' + id + '"]').click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    if (id === 'shortcuts') {
      await page.locator('.shortcut-key').first().click();
      await page.keyboard.press('ControlOrMeta+Shift+Y');
    }
    const buttons = header.locator('.settings-outline, .secondary-button');
    await buttons.first().waitFor({ timeout: 5000 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(mode => { document.documentElement.dataset.theme = mode; }, theme);
      await page.mouse.move(4, 4);
      const capture = async (state = '') => {
        const { x, y, width, height } = await header.boundingBox();
        await page.screenshot({
          path: path.join(output, [id, theme, state].filter(Boolean).join('-') + '.png'), scale: 'css',
          clip: { x: x - 8, y: y - 8, width: width + 16, height: height + 16 },
        });
      };
      await read(buttons.first());
      await capture();
      const states = await exercise(buttons.first(), id === 'notifications' ? capture : undefined);
      reference[theme] ??= states;
      assert.deepEqual(states, reference[theme], id + ' ' + theme);
      for (const button of await buttons.all()) {
        if (!await button.isEnabled()) continue;
        const { width, ...style } = await read(button);
        assert.deepEqual(style, states[0]);
      }
      if (id === 'notifications') {
        const primary = await exercise(header.locator('.settings-save'));
        assert.notEqual(primary[0].background, states[0].background);
        assert.deepEqual(primary[3], states[3]);
      }
      if (id === 'usage') {
        await header.getByText('$ USD', { exact: true }).click();
        await header.getByText('¥ CNY', { exact: true }).press('Enter');
        await header.getByText('$ USD', { exact: true }).waitFor();
      }
      if (id === 'browser') {
        const danger = header.locator('.is-danger');
        await danger.hover();
        assert.notEqual((await read(danger)).color, states[1].color);
        await header.getByRole('button', { name: '管理浏览历史' }).click();
        const dialog = page.locator('.browser-library-dialog');
        const clear = dialog.locator('.browser-library-actions button');
        await clear.waitFor();
        assert.ok(await clear.isDisabled());
        const clearStyle = await read(clear);
        for (const key of ['color', 'background', 'border', 'opacity']) {
          assert.equal(clearStyle[key], states[3][key], 'Disabled dialog button ' + key);
        }
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
      }
      if (id === 'request-events') {
        const box = await buttons.first().boundingBox();
        assert.equal(box.width, box.height);
        await buttons.first().click();
        await page.locator('.req-popover-panel').waitFor();
        await buttons.first().click();
        await page.locator('.req-popover-panel').waitFor({ state: 'hidden' });
      }
      console.log(id, theme, states[0].color, states.slice(0, 3).map(state => state.background));
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const durations = await header.locator('.req-toolbar-pill').first().evaluate(node => getComputedStyle(node).transitionDuration);
  assert.ok(durations.split(',').every(value => parseFloat(value) === 0));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { force: true, recursive: true });
}
