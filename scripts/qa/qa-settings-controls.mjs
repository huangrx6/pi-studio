/** Exercise row hit targets, speech choices and notification settings without calling external services. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/settings-controls/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 980));
  await page.setViewportSize({ width: 1396, height: 2100 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.spatial-shell').waitFor({ timeout: 30000 });
  const speech = await page.evaluate(workspacePath => window.piApi.speechState({ workspacePath }), workspace);
  await app.evaluate(({ ipcMain }, state) => {
    const set = (channel, handler) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_, payload) => handler(payload));
    };
    state.settings.engine = 'cloud';
    state.settings.cloudProviderId = 'demo';
    state.cloudProviders = [{ id: 'demo', name: '示例来源', ready: true }];
    set('pi:speech-state', () => state);
    set('pi:speech-save-settings', ({ patch }) => {
      Object.assign(state.settings, patch);
      return state;
    });
    set('pi:speech-cloud-test', ({ modelId }) => ({ ok: true, message: modelId + ' 测试成功', latencyMs: 5 }));
    const settings = { defaultEngineId: 'pi-studio', engines: {} };
    set('pi:team-settings', () => settings);
    set('pi:team-save-settings', patch => {
      Object.assign(settings.engines, patch.engines);
      return settings;
    });
    set('pi:team-engines', () => [
      ['pi-studio', 'Weave 内置'], ['codex', 'Codex CLI'], ['antigravity-cli', 'Antigravity CLI'],
      ['opencode', 'OpenCode'], ['pi-cli', 'Pi CLI'], ['gemini', 'Gemini CLI'],
    ].map(([id, name]) => ({ id, name, available: id !== 'gemini', version: '1.2.0',
      protocol: 'stream-json', binaryPath: '/opt/tools/' + id, installCommand: 'example install ' + id })));
    set('pi:team-probe-engine', () => ({ ok: true, authStatus: 'ready', durationMs: 42, authDetail: '就绪' }));
  }, speech);
  const navigate = async (id, selector) => {
    await page.locator('[data-settings-page="' + id + '"]').click();
    await page.locator(selector).first().waitFor();
  };
  const content = page.locator('.settings-page-frame');
  const capture = async name => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(260);
    await content.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
    const overflow = await content.evaluate(root => [...root.querySelectorAll('.preference-row, .speech-field-actions, .engines-deck-row, .speech-model-row, .nf-settings .settings-page-header, .speech-vocab-form')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], name);
    const narrow = await content.evaluate(el => {
      const prev = el.style.width;
      el.style.width = '480px';
      const overflow = el.scrollWidth - el.clientWidth;
      el.style.width = prev;
      return overflow;
    });
    assert.ok(narrow <= 1, name + ' overflows by ' + narrow);
  };
  const button = name => content.getByRole('button', { name, exact: true });
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    await navigate('notifications', '.nf-settings .settings-page-header');
    await capture('notifications-' + theme);
    const machines = content.locator('.nf-machines-trigger');
    await machines.click({ position: { x: 120, y: 16 } });
    await content.locator('.nf-machines-list').waitFor();
    await machines.click();

    await navigate('agents', '.engines-disclosure');
    await capture('engines-' + theme);
    const row = content.locator('.engines-deck-row').filter({ hasText: 'Codex CLI' });
    const disclosure = row.locator('.engines-disclosure');
    const expanded = async expected => assert.equal(await disclosure.getAttribute('aria-expanded'), String(expected));
    await row.click();
    await expanded(true);
    const args = content.getByPlaceholder(/--profile/);
    await args.fill('--profile demo');
    await row.getByRole('switch').click();
    await page.waitForFunction(() => document.querySelector('.engines-deck-row:has(.engines-disclosure) .switch')?.getAttribute('aria-checked') === 'false');
    await expanded(true);
    assert.equal(await args.inputValue(), '--profile demo');
    await row.getByRole('switch').click();
    await row.click({ position: { x: 30, y: 24 } });
    await expanded(false);
    await button('检测 Codex CLI').click();
    await row.getByText(/就绪.*42ms/).waitFor();
    await expanded(false);
    await disclosure.press('Enter');
    await expanded(true);
    assert.equal(await args.inputValue(), '--profile demo');
    await capture('config-' + theme);
    await disclosure.press('Space');
    await expanded(false);
    await content.locator('.engines-more').click({ position: { x: 100, y: 15 } });
    await content.locator('.team-engine-install-cmd').waitFor();

    await navigate('speech', '.speech-field-actions');
    await capture('speech-' + theme);
    const pairs = await content.locator('.speech-field-actions').evaluateAll(nodes => nodes.map(node =>
      [...node.children].map(el => [el.offsetWidth, el.offsetHeight])));
    assert.equal(pairs.length, 3);
    assert.ok(pairs.every(pair => pair[0][1] === pair[1][1] && JSON.stringify(pair) === JSON.stringify(pairs[0])), JSON.stringify(pairs));
    await button('转写模型').click();
    await page.getByRole('option', { name: '自定义模型', exact: true }).click();
    const custom = content.getByLabel('自定义转写模型 ID');
    await custom.fill('discard-me');
    await custom.press('Escape');
    await custom.waitFor({ state: 'detached' });
    await button('转写模型').click();
    await page.getByRole('option', { name: '自定义模型', exact: true }).click();
    await custom.fill('demo-asr');
    await custom.press('Enter');
    await content.getByRole('status').filter({ hasText: 'demo-asr 测试成功' }).waitFor();
    assert.equal(await custom.inputValue(), 'demo-asr');
    await button('转写模型').click();
    await page.getByRole('option', { name: /gpt-4o-mini-transcribe/ }).click();
    await custom.waitFor({ state: 'detached' });
    await button('本地').click();
    await content.locator('.speech-model-table').waitFor();
    await capture('local-' + theme);
    await button('云端').click();
    await button('转写模型').waitFor();
  }
  console.log('Settings controls passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
