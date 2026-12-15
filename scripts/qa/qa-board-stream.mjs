// Exercise real stream parsing, the Electron event subscription, and persisted
// drawing history in a disposable profile. No inference or image service.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { widgets } from './board-widget-samples.mjs';
import { createLiveBoardPlugin } from '../../tests/electron/helpers/board-legacy/board-live-middleware.cjs';

const dir = fileURLToPath(new URL('../../.qa/board-stream/', import.meta.url));
await mkdir(dir, { recursive: true });
const profile = await mkdtemp(path.join(dir, 'profile-'));
const workspace = path.join(profile, 'Studio Atlas');
await mkdir(workspace);
const question = '梳理一下本项目的架构';
const plugin = createLiveBoardPlugin();
const errors = [];
let app, page, db;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1440, 950, { development: process.argv.includes('--dev') }));
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)')
    .run(workspace, 'Studio Atlas', 0, now, now);
  db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('sample', workspace, 1, question, question, 'running', 'running', 'standalone', now, now);
  const event = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,1,?,?,?,?,?)');
  event.run('question','sample','user_message',question,'{}',1,now+1);
  event.run('answer','sample','agent_turn','',JSON.stringify({userEventId:'question', streaming:true}),0,now+2);
  db.exec('COMMIT');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.launch-screen').waitFor({state:'hidden'});
  if (!(await page.locator('.spatial-folder-open').count())) {
    await page.locator('.spatial-brand-btn').click();
    await page.locator('.spatial-drawer-links').getByRole('button',{name:'桌面',exact:true}).click();
  }
  await page.locator('.spatial-folder-open').filter({hasText:'Studio Atlas'}).click();
  await page.locator('.spatial-board-card').filter({hasText:question}).click();
  const surface = page.locator('.turn-surface');
  const pen = surface.locator('.turn-drawing-pen');
  const shot = async name => {
    await page.waitForTimeout(300);
    await page.screenshot({path:path.join(dir, name+'.png'), scale:'css'});
  };
  await pen.waitFor();
  const cardSize = () => page.locator('.turn-card').evaluate(card => [card.offsetWidth, card.offsetHeight]);
  const initialSize = await cardSize();
  assert.deepEqual(initialSize, [840, 560]);
  const clean = async () => {
    assert.deepEqual(await cardSize(), initialSize, 'streaming must not resize the turn');
    assert.deepEqual(await surface.evaluate(el => Array.from(el.children, node => node.className)), ['turn-header', 'turn-content']);
    assert.equal(await surface.locator('button,.turn-images,.turn-live-feed,.turn-preview,.board-files').count(), 0);
    assert.equal(await surface.locator('.turn-heading').innerText(), question);
  };
  await clean();
  await shot('waiting');
  let stream = '';
  const publish = async (...items) => {
    for (const item of items) stream += (typeof item === 'string' ? item : ':::board '+JSON.stringify(item)) + '\n';
    const { text, payloadPatch } = plugin.onStreamText(stream);
    const payload = {userEventId:'question',streaming:true,...payloadPatch};
    db.prepare("UPDATE weave_team_thread_events SET content=?,payload_json=? WHERE id='answer'").run(text,JSON.stringify(payload));
    await app.evaluate(({ BrowserWindow }, streamEvent) => {
      BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed', {kind:'thread',id:'sample',streaming:true,streamEvent});
    },{id:'answer',content:text,payload});
    return text;
  };
  await publish('## 项目定位\nPi Studio 是本地优先的桌面工作台。');
  await surface.getByLabel('回答提纲').first().waitFor();
  await clean();
  await publish(
    {op:'init',title:'从界面到任务执行',layout:'rows',groups:[{id:'ui',label:'界面层'},{id:'main',label:'主进程'},{id:'runtime',label:'执行与存储',tone:'violet'}]},
    {op:'node',id:'a',group:'ui',label:'工作台',detail:'组织项目、会话和画板',icon:'browser'},
    {op:'node',id:'b',group:'ui',label:'预加载桥',detail:'只暴露具名方法',icon:'lock'},
    {op:'link',from:'a',to:'b',label:'请求'},
  );
  await surface.locator('[data-kind="box"]').nth(1).waitFor();
  const first = await pen.boundingBox();
  await publish('## 请求路径\n界面通过预加载桥调用主进程的领域服务。',
    {op:'node',id:'c',group:'main',label:'领域服务',detail:'校验请求并调用对应能力',icon:'layers',emphasis:true},
    {op:'link',from:'b',to:'c',label:'具名通道'});
  await surface.locator('[data-kind="box"]').nth(2).waitFor();
  await shot('streaming');
  await clean();
  assert.ok(Math.abs(first.y - (await pen.boundingBox()).y) > 20);
  const heading = surface.locator('.turn-heading');
  const dialog = page.locator('.board-detail-modal');
  await heading.click();
  await dialog.getByLabel('放大图解').click();
  const scale = dialog.locator('.board-diagram-hud-scale');
  const readingZoom = await scale.innerText();
  const answer = await publish('## 执行与存储\n任务由 Pi Durable 执行，Studio 只保存应用投影。',
    {op:'node',id:'d',group:'runtime',label:'Pi Durable',detail:'运行任务与管理会话',icon:'brain'},
    {op:'node',id:'e',group:'runtime',label:'SQLite',detail:'存储视图与偏好设置',icon:'database'},
    {op:'link',from:'c',to:'d',label:'执行'},
    {op:'link',from:'d',to:'e',label:'投影'},
    {op:'takeaway',text:'界面通过受控接口发起请求，执行事实由 Pi Durable 管理。'});
  await surface.locator('[data-kind="box"]').nth(4).waitFor();
  await dialog.locator('[data-kind="box"]').nth(4).waitFor();
  assert.equal(await scale.innerText(), readingZoom, 'new elements preserve manual zoom');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  await clean();
  await shot('stream-end');
  assert.ok(await pen.evaluate(el => el.getBoundingClientRect().top > 0 && el.getBoundingClientRect().bottom < innerHeight));
  const result = plugin.onFinalize(answer, {threadId:'sample', answerEventId:'answer', model:'示例模型', durationMs:18400});
  assert.ok(result.handledAutoDraw);
  const drawing = result.payloadPatch.boardDrawing;
  drawing.scenesByMode.interactive = {
    revisionId:randomUUID(), scene:widgets.cos,
    trace: {model:'示例模型',mode:'interactive',durationMs:6200,completedAt:now,status:'done',thinkingChars:0,textChars:100},
  };
  db.prepare("UPDATE weave_team_thread_events SET content=?, payload_json=?, resolved=1 WHERE id='answer'")
    .run(result.text,JSON.stringify({userEventId:'question',streaming:false,boardDrawing:drawing}));
  db.exec("UPDATE weave_team_threads SET display_state='ready',internal_substate='answered' WHERE id='sample'");
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.send('pi:team-state-changed',{kind:'thread',id:'sample'}));
  await pen.waitFor({state:'detached'});
  await clean();
  assert.equal(await surface.locator('[data-kind="box"]').count(), 5);
  const box = await surface.boundingBox();
  const dock = await page.getByLabel('画板追问与指令').boundingBox();
  assert.ok(box.y + box.height < dock.y, 'the conclusion clears the floating composer');
  await shot('card');
  await heading.click({button:'right'});
  const menu = page.getByRole('menu',{name:'画板节点操作'});
  await menu.getByText('手绘图解',{exact:false}).waitFor();
  await shot('menu');
  await menu.getByText('查看节点详情').click();
  assert.deepEqual(await dialog.getByRole('tab').allTextContents(),['图解','绘图轨迹','节点原文']);
  await dialog.getByLabel('绘图历史').waitFor();
  await shot('detail');
  await dialog.getByRole('tab',{name:'绘图轨迹'}).click();
  await dialog.getByText('绘图输出原文').waitFor();
  assert.match(await dialog.locator('.drawing-transcript pre').textContent(), /:::board/);
  await shot('trace');
  await dialog.getByRole('tab',{name:'节点原文'}).click();
  const source = await dialog.locator('.board-detail-answer').innerText();
  assert.match(source,/任务由 Pi Durable 执行/);
  assert.doesNotMatch(source,/:::board/);
  await shot('source');
  await dialog.getByRole('tab',{name:'图解',exact:true}).click();
  await dialog.getByLabel('绘图历史').click();
  await dialog.getByRole('option',{name:/交互演示/}).click();
  await dialog.locator('.board-widget[aria-busy=false] iframe').waitFor();
  await shot('history');
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal(await surface.locator('[data-kind="box"]').count(), 5);
  await surface.focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'detached'});
  await surface.locator('.bcv-world').dblclick({position:{x:24,y:30}});
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  const before = await surface.boundingBox();
  await page.mouse.move(before.x+70,before.y+90);
  await page.mouse.down();
  await page.mouse.move(before.x+70,before.y+20,{steps:8});
  await page.mouse.up();
  assert.ok((await surface.boundingBox()).y < before.y-55, 'drag the thumbnail to read long drawings');
  assert.deepEqual(errors,[]);
  console.log('Board stream QA passed');
} catch (error) {
  await page?.screenshot({path:path.join(dir,'failure.png'),scale:'css'}).catch(()=>{});
  throw error;
} finally {
  db?.close();
  await app?.close();
  await rm(profile,{recursive:true,force:true});
}
