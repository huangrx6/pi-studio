/** Check the computed icon styles in the built desktop app, including active and hovered rows. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/icons');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const env = { ...process.env, PI_STUDIO_USER_DATA: profile, PI_STUDIO_DB: path.join(profile, 'studio.sqlite'), CODEX_HOME: path.join(profile, 'codex') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.PI_STUDIO_DEV;
let app;
try {
  app = await _electron.launch({ args: [root], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [rail, label, rows] of [
    ['capabilities', '能力中心', '.spatial-subnav section > button'],
    ['settings', '系统设置', '.settings-nav-row'],
  ]) {
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: label }).click();
    const sidebar = page.locator(`.studio-sidebar[data-rail="${rail}"]`);
    const buttons = sidebar.locator(rows);
    await buttons.first().waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    if (rail === 'settings') {
      await page.locator('.settings-page-header h1').waitFor();
      assert.equal(await sidebar.locator('[aria-current=page] svg.lucide').count(), 1);
      assert.equal(await page.locator('.settings-page-header-icon').count(), 0);
    }
    for (const theme of ['dark', 'light']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await buttons.nth(1).hover();
      await page.waitForTimeout(320);
      const failures = await buttons.evaluateAll(nodes => nodes.filter(button => {
        const svg = button.querySelector(':scope > svg.lucide');
        if (!svg) return true;
        const style = getComputedStyle(svg);
        return style.fill !== 'none' || style.stroke !== style.color || style.strokeLinecap !== 'round'
          || style.strokeLinejoin !== 'round' || parseFloat(style.strokeWidth) !== Number(style.getPropertyValue('--icon-stroke'))
          || style.width !== style.height || style.width !== style.getPropertyValue('--icon-md').trim();
      }).map(button => button.textContent));
      assert.deepEqual(failures, []);
      console.log(theme, label, await buttons.count(), 'outline icons');
      const shot = name => sidebar.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
      await shot(rail + '-' + theme);
      if (rail === 'settings') {
        await buttons.last().scrollIntoViewIfNeeded();
        await shot(rail + '-end-' + theme);
        await buttons.first().evaluate(button => button.closest('.settings-navigation-pages').scrollTop = 0);
      }
    }
  }
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
