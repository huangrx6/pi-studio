/** Exercise the visible radius options in an isolated, built desktop app. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';
import { RADIUS_PRESETS } from '../../web/src/shared/lib/preferences.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/radius');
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
  const group = page.getByRole('group', { name: '圆角风格', exact: true });
  async function openAppearance() {
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    if (!await page.locator('.studio-sidebar[data-rail=settings]').isVisible()) {
      await page.getByRole('button', { name: '切换空间' }).click();
      await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    }
    await page.locator('[data-settings-page=appearance]').click();
    await group.waitFor();
  }
  await openAppearance();
  assert.equal(await group.getByRole('button', { pressed: true }).innerText(), '标准');
  assert.deepEqual(await group.getByRole('button').allTextContents(), ['紧凑', '标准', '柔和', '圆润']);
  for (const [label, key] of [['紧凑', 'compact'], ['标准', 'standard'], ['柔和', 'soft'], ['圆润', 'rounded']]) {
    await group.getByRole('button', { name: label, exact: true }).click();
    await page.waitForFunction(id => JSON.parse(localStorage.getItem('pi-studio:preferences')).radiusStyle === id, key);
    assert.equal(await group.getByRole('button', { pressed: true }).innerText(), label);
    const actual = await group.evaluate((node, roles) => {
      const style = getComputedStyle(document.documentElement);
      return Object.fromEntries(roles.map(role => [role, parseFloat(style.getPropertyValue('--radius-' + role))]));
    }, Object.keys(RADIUS_PRESETS[key]));
    assert.deepEqual(actual, RADIUS_PRESETS[key]);
    assert.ok(await group.evaluate(node => [...node.querySelectorAll('button')].every(button => button.scrollWidth <= button.clientWidth)));
  }
  await page.reload();
  await openAppearance();
  assert.equal(await group.getByRole('button', { pressed: true }).innerText(), '圆润');
  assert.equal(await group.evaluate(node => getComputedStyle(node).borderTopLeftRadius), '10px');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(350);
  await group.locator('xpath=../..').screenshot({ path: path.join(output, 'rounded.png'), animations: 'disabled' });
  console.log('All four radius presets and reload passed.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
