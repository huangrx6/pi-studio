// Real team stream, IPC, sandbox and saved artifact in an isolated desktop.
// Only model answers and layout suggestions are simulated.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop, configureTestModel } from './fixtures/isolated-desktop.mjs';

const dir = fileURLToPath(new URL('../../.qa/board-html/', import.meta.url));
await mkdir(dir, { recursive: true });
const profile = await mkdtemp(path.join(dir, 'profile-'));
const cwd = path.join(profile, 'TaskBoard');
await mkdir(cwd);
const localOnly = process.argv.includes('--local');
let app, page;
try {
  ({ app, page } = await launchTestDesktop(cwd, profile, 1440, 940, { development: process.argv.includes('--dev') }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({timeout:25000});
  await configureTestModel(page, cwd, 'http://127.0.0.1:1/v1');
  await app.evaluate(async ({ app }, {cwd,localOnly}) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({cwd, name:'TaskBoard'});
    const team = require('./electron/main/domains/team/index.cjs');
    const { models } = await require('./electron/main/domains/models/index.cjs').getStudioModelsRuntime();
    models.completeSimple = async (_model, input) => {
      const ids = JSON.parse(input.messages[0].content).map(row => row.id);
      return { content:[{ type:'text', text:JSON.stringify({ layout:'focus', ids }) }] };
    };
    team.saveTeamSettings({ boardAutoDraw:!localOnly, boardModelRef:localOnly ? 'local' : 'desktop-qa/check' });
    let ready;
    team.setThreadExecutorForTest(({onTranscriptUpdate, signal}) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('cancelled')), {once:true});
      ready?.();
      globalThis.publishBoardSample = (text, done, withTools) => {
        const tools = [
          {type:'toolCall', id:'read-doc', name:'read', arguments:{path:'README.md'}, status:'completed'},
          {type:'toolCall', id:'read-store', name:'read', arguments:{path:'extension/store.mjs'}, status:done ? 'completed' : 'running'},
        ];
        const transcript = [{ role:'assistant', content:[{type:'text', text}, ...(withTools ? tools : [])] }];
        onTranscriptUpdate(transcript);
        if (done) resolve({status:'completed', transcript});
      };
    }));
    const {id} = await team.createAndStartThread(cwd, {
      title:'分页验证', prompt:'梳理 TaskBoard 的分页流程，核对默认值和边界条件', isolation:'workspace', engineId:'pi-studio',
    });
    globalThis.stopBoardSample = () => team.stopThread(id);
    globalThis.resumeBoardSample = () => new Promise(resolve => {
      ready = resolve;
      const {userEventId} = team.listThreadEvents(id).find(e => e.kind === 'agent_turn').payload;
      team.dispatchThread(id, {userEventId, trigger:'resume'});
    });
  }, {cwd,localOnly});
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.launch-screen').waitFor({state:'hidden'});
  if (!await page.locator('.spatial-folder-open').count()) {
    await page.locator('.spatial-brand-btn').click();
    await page.locator('.spatial-drawer-links').getByRole('button',{name:'项目空间',exact:true}).click();
  }
  await page.locator('.spatial-folder-open').filter({hasText:'TaskBoard'}).click();
  const menu = page.getByRole('menu', {name:'图解设置'});
  const launcher = page.locator('.board-draw-trigger:visible').first();
  const shot = name => page.screenshot({path:path.join(dir, name+(localOnly ? '-local' : '')+'.png'), scale:'css', animations:'disabled'});
  await launcher.click();
  await menu.getByText('仅本地整理').waitFor();
  assert.equal(await page.getByRole('dialog', {name:'图解设置'}).count(), 0);
  await shot('launcher');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.locator('.spatial-board-card').first().click();
  const surface = page.locator('.turn-surface');
  await surface.waitFor();
  const checkSize = async () => {
    assert.deepEqual(await page.locator('.turn-card').evaluate(el => [el.offsetWidth, el.offsetHeight]), [840,560]);
    assert.equal(await surface.locator('button').count(), 0);
  };
  const palette = page.getByRole('toolbar', {name:'画板控制'}).getByRole('button', {name:'图解设置'});
  const selectLayout = async (label, ref) => {
    await palette.click();
    await menu.getByText(label, {exact:true}).click();
    await menu.waitFor({state:'hidden'});
    await page.waitForFunction(async ref => {
      const settings = await window.piApi.teamSettings();
      return settings.boardModelRef === ref && settings.boardAutoDraw === (ref !== 'local');
    }, ref);
  };
  await palette.press('ArrowDown');
  await menu.getByText('仅本地整理').waitFor();
  await shot('dropdown');
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await selectLayout('自动选择','');
  await selectLayout('仅本地整理','local');
  await surface.locator('.turn-heading').click({button:'right'});
  await page.locator('.board-card-menu').getByText('图解设置').click();
  await menu.getByText('仅本地整理').waitFor();
  assert.equal(await menu.locator('[aria-checked="true"]').innerText(), '仅本地整理');
  await page.mouse.click(280,320);
  await menu.waitFor({state:'hidden'});
  if (!localOnly) await selectLayout(/验收模型/,'desktop-qa/check');
  else {
    const partials = [
      '我会先确认当前分支，再从数据层跟到页面，核对分页参数和例外。',
      '已核对项目说明，正在检查 `extension/store.mjs` 里的分页逻辑。',
    ];
    for (const partial of partials) {
      await app.evaluate((_, text) => globalThis.publishBoardSample(text, false, true), partial);
      await surface.locator('.reading-paragraph').filter({hasText:partial.slice(0,6)}).waitFor();
      await app.evaluate(() => globalThis.stopBoardSample());
      await surface.locator('.reading-progress[data-live="false"]').waitFor();
      await app.evaluate(() => globalThis.resumeBoardSample());
    }
    await surface.getByText(/第 3 次执行/).waitFor();
  }
  let stream = '';
  const publish = async (chunk, done = false, withTools = true) => {
    stream += chunk + '\n';
    await app.evaluate((_, args) => globalThis.publishBoardSample(...args), [stream,done,withTools]);
  };
  await checkSize();
  const statement = '默认每页 48 条，缺少测试时不能合并。';
  // Capture every change from source text to the measured sandbox frame.
  await surface.evaluate((node, statement) => {
    let seen = false;
    window.qaMissing = 0;
    const watch = () => {
      const present = node.textContent.includes(statement) || !!node.querySelector('.board-widget[aria-busy="false"] iframe');
      if (seen && !present) window.qaMissing++;
      seen ||= present;
    };
    new MutationObserver(watch).observe(node, { subtree:true, childList:true, characterData:true, attributes:true });
  }, statement);
  await publish(statement, false, localOnly);
  await surface.getByText(statement, {exact:false}).first().waitFor();
  const lefts = await surface.evaluate(node =>
    ['.turn-heading', '.reading-current strong', '.reading-paragraph .markdown p'].map(selector =>
      node.querySelector(selector).getBoundingClientRect().left));
  assert.ok(Math.max(...lefts) - Math.min(...lefts) < 1, 'status and article align with title');
  if (localOnly) {
    await publish('\n`README.md` 记录了工作区和会话如何共享任务。分页细节还要沿数据查询、扩展接口、页面渲染这三层来核对。\n\n我会对照 `extension/store.mjs` 和 `extension/ui/app.js` 检查初次加载、筛选后重置和加载更多的行为。');
    await surface.getByText(/检查初次加载/).first().waitFor();
    await shot('resumed');
  }
  const rows = Array.from({length:85}, (_,i) => '| 用例 '+(i+1)+' | 仅验证分页边界 |');
  await publish('\n| 验收项 | 说明 |\n| --- | --- |\n'+rows.join('\n'));
  await surface.locator('.reading-current').getByText('store.mjs').waitFor();
  assert.equal(await surface.locator('.reading-stats').innerText(), localOnly ? '第 3 次执行 · 累计 6 次工具调用' : '2 次工具调用');
  assert.equal(await surface.locator('.reading-paths, .reading-activities').count(), 0);
  await shot('streaming');
  await checkSize();
  const frame = surface.frameLocator('iframe');
  if (!localOnly) await frame.getByText(statement, {exact:false}).waitFor();
  const original = localOnly ? null : await surface.locator('iframe').first().elementHandle();
  await publish('\n检查完成。', true);
  await surface.locator('.turn-content:not([data-streaming])').waitFor();
  if (!localOnly) await frame.getByText(statement, {exact:false}).waitFor();
  if (original) {
    assert.ok(await original.evaluate(el => el.isConnected), 'a local append should preserve the first formatted paragraph');
    assert.ok(await original.evaluate(el => el.offsetHeight < 50), 'single line layout must not reserve a full card');
    assert.equal(await frame.locator('.w-reading').evaluate(el => el.getBoundingClientRect().left), 0);
  }
  assert.equal(await page.evaluate(()=>window.qaMissing), 0);
  await checkSize();
  await shot('settled');
  await surface.locator('.turn-heading').click();
  const dialog = page.locator('.board-detail-modal');
  if (localOnly) {
    assert.equal(await surface.locator('iframe').count(), 0);
    await dialog.locator('[data-view="diagram"]').getByText(statement,{exact:false}).waitFor();
  } else await dialog.frameLocator('iframe').getByText(statement,{exact:false}).waitFor();
  await dialog.locator('[data-view="diagram"]').getByText('用例 85',{exact:true}).scrollIntoViewIfNeeded();
  await shot('detail');
  await dialog.getByRole('tab',{name:'绘图轨迹'}).click();
  if (!localOnly) await dialog.getByText('已按原文排版').first().waitFor();
  await dialog.getByRole('tab',{name:'对话原文'}).click();
  const source = await dialog.locator('.board-detail-answer').innerText();
  assert.match(source,/检查完成/);
  assert.ok(source.includes(statement));
  assert.ok(source.includes('用例 85'));
  assert.deepEqual(errors, []);
  console.log('HTML board streaming, sizing and history passed');
} catch (error) {
  await page?.screenshot({path:path.join(dir,'failure.png'),scale:'css'}).catch(()=>{});
  throw error;
} finally {
  await app?.close();
  await rm(profile, {recursive:true, force:true});
}
