/** Verify team actions, view tabs and streaming badges in the built Electron renderer. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/team-controls/', import.meta.url));
const fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'studio-team-controls-')));
const workspace = path.join(fixture, 'project');

function luminance(rgb) {
  const [r, g, b] = rgb.match(/[\d.]+/g).map(channel => {
    const value = Number(channel) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

let app;
try {
  await mkdir(output, { recursive: true });
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, path.join(fixture, 'profile'), 1440, 900);
  app = desktop.app;
  const page = desktop.page;
  await page.locator('.app').waitFor();
  await app.evaluate(({ app }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ cwd, name: '样式验证' });
    const team = require('./electron/main/domains/team/index.cjs');
    const bot = team.saveTeamBot({ name: '验证员', roleKind: 'reviewer', engineId: 'claude-code' });
    const room = team.teamCreateRoom(cwd, '验证群聊');
    team.teamSetRoomBots(cwd, room.id, [bot.id]);
    team.postRoomMessage(room.id, {
      senderType: 'bot', senderBotId: bot.id, content: '正在检查结果…',
      payload: { streaming: true, startedAt: Date.now() },
    });
  }, workspace);
  await page.reload();
  await page.locator('[data-sidebar-section="team"]').click();

  for (const theme of ['dark', 'light']) {
    await page.evaluate(scheme => { document.documentElement.dataset.theme = scheme; }, theme);
    for (const menu of ['协作看板', 'AI 成员', '模板库']) {
      await page.getByRole('button', { name: menu, exact: true }).first().click();
      await page.getByRole('heading', { name: menu, exact: true }).waitFor();
      const action = page.locator('.tm-workspace-actions > .primary-button');
      const colors = await action.evaluate(button => {
        const style = getComputedStyle(button);
        const ctx = document.createElement('canvas').getContext('2d');
        const normalize = value => { ctx.fillStyle = value; return ctx.fillStyle; };
        return ['backgroundColor', 'color'].map((property, i) => [
          normalize(style[property]), normalize(style.getPropertyValue(i ? '--bg' : '--text').trim()),
        ]);
      });
      for (const [actual, expected] of colors) assert.equal(actual, expected, theme + ' / ' + menu);
      await action.hover();
      const hover = await action.evaluate(async button => {
        await Promise.all(button.getAnimations().map(animation => animation.finished));
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.fillStyle = getComputedStyle(button).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data);
      });
      assert.ok(Math.max(...hover.slice(0, 3)) - Math.min(...hover.slice(0, 3)) <= 4);
      assert.equal(hover[3], 255);
      await page.mouse.move(0, 0);
      if (menu !== '协作看板') continue;
      const tabs = page.getByRole('tablist', { name: '切换任务视图' });
      const background = await tabs.evaluate(el => getComputedStyle(el).backgroundColor);
      assert.match(background, /^rgb\(/, 'Tab track must fully cover the header artwork');
      const textColor = await tabs.locator('[aria-selected="false"]').first().evaluate(el => getComputedStyle(el).color);
      const [darker, lighter] = [background, textColor].map(luminance).sort((a, b) => a - b);
      const contrast = (lighter + 0.05) / (darker + 0.05);
      assert.ok(contrast >= 4.5, theme + ' tab text contrast');
      console.log(theme, 'tab contrast', contrast.toFixed(2));
      for (const label of ['DAG 拓扑', '方案竞速', '看板']) {
        const tab = tabs.getByRole('tab', { name: label });
        await tab.click();
        assert.equal(await tab.getAttribute('aria-selected'), 'true');
      }
      await page.mouse.move(0, 0);
      await page.screenshot({ path: path.join(output, theme + '-board.png'), scale: 'css' });
    }

    const tree = page.locator('.team-sidebar-projects');
    const room = tree.getByRole('button', { name: '验证群聊', exact: true });
    if (!await room.isVisible()) await tree.getByRole('button', { name: '样式验证', exact: true }).click();
    await room.click();
    const head = page.locator('.tr-turn.is-streaming .tr-bot-head');
    await head.waitFor();
    const badges = await head.locator('.tm-engine-pill, .tr-stream-pill, .tr-stop-btn').evaluateAll(items =>
      items.map(item => {
        const rect = item.getBoundingClientRect();
        return [rect.top, rect.height, getComputedStyle(item).lineHeight, getComputedStyle(item).paddingInline];
      }));
    assert.equal(badges.length, 3);
    assert.deepEqual(badges[1], badges[0]);
    assert.deepEqual(badges[2], badges[0]);
    assert.ok(badges[0][1] >= 24);
    await head.screenshot({ path: path.join(output, theme + '-badges.png'), scale: 'css' });
    console.log(theme, 'badge geometry', badges[0]);
  }
} finally {
  try { await app?.close(); } finally { await rm(fixture, { recursive: true, force: true }); }
}
