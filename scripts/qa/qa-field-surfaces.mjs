/** Check the built renderer in an isolated desktop. All vault rows are synthetic. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/field-surfaces/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'workspace');
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1360, 840));
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('pi:secrets-list');
    ipcMain.handle('pi:secrets-list', () => ['STUDIO', 'DESIGN', 'SEARCH', 'DOCS', 'BUILD', 'DEMO'].map(id => ({
      name: id + '_API_KEY', updatedAt: Date.UTC(2026, 11, 17), uses: [{ kind: 'provider', id: id.toLowerCase() }],
    })));
  });
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  // Exercise the model search and pricing filters that only appear in larger catalogs.
  await page.evaluate(async cwd => {
    const api = window.piApi, models = [];
    for (const providerId of ['studio', 'design']) {
      await api.addProvider({ cwd, providerId, name: providerId, api: 'openai-completions',
        baseUrl: 'https://qa.invalid/v1', apiKey: 'local-test-only' });
      for (const modelId of providerId === 'studio' ? ['flash', 'pro', 'mini', 'vision', 'code', 'max'] : ['lite']) {
        await api.addCustomModel({ cwd, providerId, modelId, name: providerId + ' ' + modelId, contextWindow: 128000, maxTokens: 8192 });
        models.push(providerId + '/' + modelId);
      }
    }
    await api.setEnabledModels({ cwd, models });
    await api.setDefaultModel(models[0], cwd);
  }, workspace);
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('[data-settings-page=secrets]').click();
  const search = page.locator('.secret-vault-search');
  await search.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const inspect = locator => locator.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
    const style = getComputedStyle(el);
    return { bg: style.backgroundColor, border: style.borderTopColor, focus: style.getPropertyValue('--focus-color').trim() };
  });
  const capture = async (locator, name, height) => {
    const box = await locator.boundingBox();
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', clip: {
      x: box.x - 16, y: box.y - 16, width: box.width + 32, height: (height || box.height) + 32,
    } });
  };
  const checkStates = async (field, resting, hover, captureIdle) => {
    const idle = await inspect(field);
    assert.equal(idle.bg, resting);
    await captureIdle();
    await field.hover();
    const hovered = await inspect(field);
    assert.equal(hovered.bg, hover);
    assert.notEqual(hovered.border, idle.border);
    await field.click();
    const focused = await inspect(field);
    assert.equal(focused.bg, resting);
    assert.equal(focused.border, await field.evaluate(el => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--focus-color)';
      el.parentElement.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }));
    console.log({ idle, hovered, focused });
  };
  for (const theme of ['dark', 'light']) {
    const dark = theme === 'dark';
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.mouse.move(4, 4);
    await search.blur();
    const card = page.locator('.secret-vault-page .settings-preference-card').first();
    const panel = await inspect(card);
    assert.equal(panel.bg, dark ? 'rgb(33, 33, 33)' : 'rgb(247, 247, 245)');
    assert.equal(panel.border, dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(55, 53, 47, 0.08)');
    await checkStates(search, dark ? 'rgb(36, 36, 36)' : 'rgb(247, 247, 245)', dark ? 'rgb(41, 41, 41)' : 'rgb(241, 241, 238)',
      () => capture(page.locator('.secret-vault-page'), theme + '-panel', 265));
    await capture(page.locator('.secret-vault-page'), theme + '-focus', 265);
    await page.getByRole('button', { name: '新增密钥', exact: true }).click();
    const dialog = page.locator('dialog.settings-dialog:modal');
    const input = dialog.locator('.secret-vault-form input').first();
    await input.waitFor();
    await page.mouse.move(4, 4);
    await input.blur();
    await inspect(dialog);
    await checkStates(input, dark ? 'rgb(52, 52, 52)' : 'rgb(247, 247, 245)', dark ? 'rgb(58, 58, 58)' : 'rgb(241, 241, 238)',
      () => capture(dialog, theme + '-dialog'));
    await dialog.getByRole('button', { name: '关闭弹框' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const cardBg = theme === 'dark' ? 'rgb(33, 33, 33)' : 'rgb(247, 247, 245)';
    const fieldBg = theme === 'dark' ? 'rgb(41, 41, 41)' : 'rgb(255, 255, 255)';
    const transparent = 'rgba(0, 0, 0, 0)';
    const visit = async id => {
      await page.locator('[data-settings-page="' + id + '"]').click();
      await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
      await page.mouse.move(4, 4);
    };
    await visit('models');
    for (const [tab, toolbar, name] of [
      ['已启用', '.model-stage-toolbar', 'models'],
      ['价格总览', '.model-pricing-toolbar', 'prices'],
    ]) {
      await page.locator('.model-workbench-bar').getByText(tab, { exact: false }).first().click();
      const bar = page.locator(toolbar);
      await bar.locator('input').waitFor();
      const card = page.locator('.model-stage');
      assert.equal((await inspect(card)).bg, cardBg);
      assert.equal((await inspect(bar)).bg, transparent);
      assert.equal((await inspect(bar.locator('input'))).bg, fieldBg);
      if (name === 'prices') assert.equal((await inspect(bar.locator('.pi-select-trigger'))).bg, fieldBg);
      await capture(page.locator('.model-settings'), theme + '-' + name, name === 'prices' ? 520 : 645);
      if (name === 'prices') {
        await card.locator('.model-pricing-edit-btn').first().click();
        const editor = card.locator('.model-pricing-inline-editor');
        const mode = editor.locator('.pi-select-trigger').first();
        await mode.waitFor();
        await page.mouse.move(4, 4);
        assert.equal((await inspect(mode)).bg, theme === 'dark' ? 'rgba(255, 255, 255, 0.04)' : fieldBg);
        await capture(editor, theme + '-price-editor');
      }
    }
    await visit('usage');
    const filter = page.locator('.usage-project-filter');
    assert.equal((await inspect(filter)).bg, transparent);
    assert.equal((await inspect(filter.locator('.pi-select-trigger'))).bg, theme === 'dark' ? 'rgb(36, 36, 36)' : 'rgb(247, 247, 245)');
    await visit('request-events');
    const box = page.locator('.request-events-search');
    const inner = box.locator('input');
    assert.equal((await inspect(box)).bg, (await inspect(page.locator('.request-events-filters .pi-select-trigger').first())).bg);
    await inner.hover();
    assert.equal((await inspect(inner)).bg, transparent);
    await inner.click();
    assert.equal((await inspect(inner)).bg, transparent);
  }
  await rm(path.join(output, 'failure.png'), { force: true });
  console.log('Field surfaces checked', output);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
