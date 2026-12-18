import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa/theme-switch');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app;
try {
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, profile, 1360, 846);
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('.spatial-shell').waitFor();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await page.locator('.spatial-drawer-links').getByText('系统设置', { exact: true }).click();
  await page.locator('.settings-nav-row').filter({ hasText: '外观' }).click();
  const select = name => page.getByRole('button', { name, exact: true }).click();
  const idle = theme => page.waitForFunction(target =>
    document.documentElement.dataset.theme === target && !document.querySelector(':active-view-transition'), theme);
  await select('浅色');
  await idle('light');
  const settle = () => page.locator('.theme-mode-picker').evaluate(async picker => {
    await Promise.allSettled(picker.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  await settle();

  async function checkSwitch(name, theme, switchTheme, animated = true) {
    // Arm before the click so a one-frame flash cannot escape the check.
    const recording = await page.evaluateHandle(target => {
      const selectors = [
        '.studio-sidebar', '.settings-nav-row.is-active',
        '.theme-choice[aria-pressed="true"]', '.theme-choice[aria-pressed="false"]',
        '.general-palette-option.is-selected', '.appearance-font-control .pi-select-trigger',
      ];
      for (const selector of selectors) {
        if (!document.querySelector(selector)) throw new Error('Missing theme sample ' + selector);
      }
      const samples = [];
      function sample(now) {
        if (document.documentElement.dataset.theme === target) {
          const colors = Object.fromEntries(selectors.map(selector => {
            const style = getComputedStyle(document.querySelector(selector));
            return [selector, [style.backgroundColor, style.color, style.borderTopColor]];
          }));
          const fade = document.getAnimations().find(a => a.animationName === 'weave-theme-fade');
          samples.push({ now, colors, progress: fade?.effect.getComputedTiming().progress });
          if (now - samples[0].now >= 360) return;
        }
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
      return samples;
    }, theme);
    await switchTheme();
    await page.waitForFunction(samples => samples.length > 1 && samples.at(-1).now - samples[0].now >= 360, recording);
    const frames = await recording.jsonValue();
    await recording.dispose();
    await writeFile(path.join(output, name + '.json'), JSON.stringify(frames, null, 2));
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
    const settled = frames.at(-1).colors;
    for (const frame of frames) assert.deepEqual(frame.colors, settled, name + ' at ' + (frame.now - frames[0].now) + 'ms');
    const progress = frames.map(f => f.progress).filter(value => typeof value === 'number');
    assert.equal(progress.some(value => value > 0 && value < 1), animated, name + ' crossfade');
    assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
    console.log(name, frames.length, 'frames with consistent colors,', progress.length, 'fade samples');
    return settled;
  }

  const dark = await checkSwitch('dark', 'dark', () => select('深色'));
  const light = await checkSwitch('light', 'light', () => select('浅色'));
  assert.notDeepEqual(dark, light);
  await page.emulateMedia({ colorScheme: 'light' });
  await select('跟随系统');
  await settle();
  assert.deepEqual(await checkSwitch('system-dark', 'dark', () => page.emulateMedia({ colorScheme: 'dark' })), dark);
  assert.deepEqual(await checkSwitch('system-light', 'light', () => page.emulateMedia({ colorScheme: 'light' })), light);

  await page.evaluate(async () => {
    const [light, dark] = document.querySelectorAll('.theme-choice');
    for (const button of [dark, light, dark, light]) {
      button.click();
      await new Promise(requestAnimationFrame);
    }
  });
  await idle('light');
  assert.equal(await page.locator('.theme-choice[aria-pressed=true]').innerText(), '浅色');

  // Reverse mid-fade. The existing animation should turn around at its current position.
  // Click from the same frame so a slow round trip to Playwright cannot miss the reversal.
  const reversed = await page.evaluate(async () => {
    const [light, dark] = document.querySelectorAll('.theme-choice');
    dark.click();
    const deadline = performance.now() + 2000;
    let fade;
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      if (!fade) {
        fade = document.getAnimations().find(a => a.animationName === 'weave-theme-fade' && a.currentTime >= 80);
        if (fade) light.click();
      } else if (fade.playbackRate < 0) return true;
    }
    return false;
  });
  assert.ok(reversed, 'theme change should reverse the same in-flight fade');
  await idle('light');
  const choice = page.getByRole('button', { name: '深色', exact: true });
  await page.mouse.move(0, 0);
  await settle();
  const background = () => choice.evaluate(button => getComputedStyle(button).backgroundColor);
  const resting = await background();
  await choice.hover();
  await settle();
  assert.notEqual(await background(), resting);
  assert.notEqual(await choice.evaluate(button => getComputedStyle(button).transitionDuration), '0s');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await checkSwitch('reduced', 'dark', () => select('深色'), false);
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
