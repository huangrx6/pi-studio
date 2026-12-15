// Run after pnpm run build. Only a disposable profile and a loopback fixture
// provider are used. All samples go through real IPC, parsing, caching and UI.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureTestModel, launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { widgets } from './board-widget-samples.mjs';
import * as scenes from './fixtures/board-scenes.mjs';

const dir = fileURLToPath(new URL('../../.qa/board-v2/',import.meta.url));
await mkdir(dir,{recursive:true});
const profile = await mkdtemp(path.join(dir,'profile-'));
const workspace = path.join(profile,'Studio Atlas');
await mkdir(workspace);
const modes = [], imageRequests = [], errors = [];
let app, page, output, png;
const server = createServer(async (request,response) => {
  const body = [];
  for await (const chunk of request) body.push(chunk);
  const input = JSON.parse(Buffer.concat(body).toString('utf8') || '{}');
  if (request.url.endsWith('/images/generations')) {
    imageRequests.push(input);
    response.writeHead(200,{'Content-Type':'application/json'});
    response.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));
  } else if (request.url.endsWith('/chat/completions')) {
    const text = input.messages.at(-1).content;
    modes.push(JSON.parse(typeof text==='string'?text:text[0].text).mode);
    const part = {id:'qa',object:'chat.completion.chunk',created:100,model:'check',
      choices:[{index:0,delta:{role:'assistant',content:JSON.stringify(output)},finish_reason:'stop'}]};
    response.writeHead(200,{'Content-Type':'text/event-stream'});
    response.end('data: '+JSON.stringify(part)+'\n\ndata: [DONE]\n\n');
  } else { response.writeHead(404); response.end(); }
});
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const endpoint = 'http://127.0.0.1:'+server.address().port+'/v1';
  ({app,page}=await launchTestDesktop(workspace,profile,1400,945,{development:process.argv.includes('--dev')}));
  page.on('pageerror', e=>{ console.log('page error',e.message); errors.push(e.message); });
  page.on('console', e=>{if (e.type()==='error') console.log('renderer error', e.text().slice(0,220));});
  await page.locator('.spatial-shell').waitFor({timeout:25000});
  const cases = [
    ['story','西游记的故事脉络','取经路线从长安经五行山、流沙河、火焰山到灵山。','sketch',scenes.story],
    ['person','描绘一下孙悟空','花果山的石猴大闹天宫，后护送唐僧取经，最终受封斗战胜佛。','image',scenes.illustration],
    ['tcp','TCP 三次握手','客户端先发 SYN，服务端发 SYN + ACK，客户端发 ACK。','sketch',scenes.handshake],
    ['layers','文件预览的系统架构','渲染进程向主进程请求，校验路径后读取并仅返回预览。','sketch',scenes.architecture],
    ['code','这次缓存写入改了什么？','调整写入逻辑，校验通过才写入，否则跳过。','sketch',scenes.change],
    ['cos','cos 是什么？','余弦是单位圆上的横坐标。','interactive',widgets.cos],
    ['sort','演示冒泡排序','相邻比较，大的右移。','interactive',widgets.sort],
    ['interest','复利如何变化？','逐年计息。','interactive',widgets.interest],
    ['sparse','照片怎样同步到云端？','相册把照片交给同步服务，同时生成预览和备份原图。','sketch', {
      kind:'diagram', title:'一次同步，两个去处', focus:'同步服务',
      nodes:[{label:'本地相册', icon:'camera', detail:'选中的照片'},
        {label:'同步服务', icon:'cloud', detail:'分发原始文件'},
        {label:'云端备份', icon:'database', detail:'保留完整画质'},
        {label:'预览图', icon:'image', detail:'适合快速浏览'}],
      links:[{from:'本地相册',to:'同步服务',label:'上传'},
        {from:'同步服务',to:'云端备份',label:'保存原图'},
        {from:'同步服务',to:'预览图',label:'缩小尺寸'}],
      takeaway:'预览图用于浏览，下载时仍可取回原图。',
    }],
    ['series','每周净新增订阅','按周依次为 −24、18、32、14、76、49 人。','sketch', {
      kind:'series', title:'第 2 周转正，此后持续净增长', unit:' 人', focus:'第 5 周',
      values:[-24,18,32,14,76,49].map((value,i)=>({value,label:'第 '+(i+1)+' 周'})),
      takeaway:'第 5 周净增 76 人，达到六周内最高值。',
    }],
    ['motion','匀加速运动的位移','从静止开始，加速度 2 m/s²，4 秒时位移 16 米。','sketch',scenes.motion],
  ];
  const db = new DatabaseSync(path.join(profile,'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  const now=Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)')
    .run(workspace,'Studio Atlas',0,now,now);
  const add = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const event=db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,1,?,?,?,1,?)');
  cases.forEach(([id,title,answer],i)=>{
    add.run(id,workspace,i+1,title,title,'ready','answered','standalone',now,now-i);
    event.run(id+'-q',id,'user_message',title,'{}',now+1);
    event.run(id+'-a',id,'agent_turn',answer,JSON.stringify({userEventId:id+'-q',continuation:'quoteOnly',
      ...(id==='code' && {diffStats:{changedFiles:1,totalAdded:3,totalRemoved:1}})}),now+2);
  });
  db.exec('COMMIT');
  db.close();
  await page.reload({waitUntil:'domcontentloaded'});
  const button = (scope,name) => scope.getByRole('button',{name,exact:true});
  const shot = async name=>{
    await page.waitForTimeout(220);
    await page.screenshot({path:path.join(dir,name+'.png'),scale:'css'});
  };
  const appearance = async (theme,style='sketch') => page.evaluate(([theme,style])=>{
    document.documentElement.dataset.theme=theme;
    document.documentElement.dataset.canvasStyle=style;
  },[theme,style]);
  async function open(title) {
    await page.locator('.launch-screen').waitFor({state:'hidden'});
    if (await page.locator('.spatial-boards-switch').count()) {
      await page.locator('.spatial-boards-switch').click();
      await page.locator('.spatial-drawer-up').click();
    } else if (await page.locator('.spatial-folder-open').count()) {
      await page.locator('.spatial-folder-open').filter({hasText:'Studio Atlas'}).click();
    }
    await page.locator('.spatial-board-card').filter({hasText:title}).click();
    await page.locator('.turn-card').first().waitFor();
    await page.waitForTimeout(240);
  }
  const heading = page.locator('.turn-heading');
  const menu = page.getByRole('menu',{name:'画板节点操作'});
  const detail = page.locator('.board-detail-modal');
  const item = name => menu.getByRole('menuitem',{name});
  const openMenu = async (target=heading) => {
    await target.click({button:'right'});
    await menu.waitFor();
  };
  const quote = async id => {
    await openMenu(page.locator('[data-scene-element="'+id+'"]'));
    await item(/引用「/).click();
    await page.locator('.turn-origin').waitFor();
  };
  const render = async (mode,sample)=>{
    output=sample;
    const count = modes.length;
    if (mode==='auto') {
      await page.evaluate(()=>window.piApi.teamBoardDraw('story',{answerEventId:'story-a',mode:'auto',redraw:true}));
    } else {
      await openMenu();
      const control = item({interactive:/交互演示/,image:/插画配图/,sketch:/手绘图解/}[mode]);
      if (await control.isDisabled()) await item('重新生成当前图解').click();
      else await control.click();
    }
    if (mode==='interactive') await page.locator('.board-widget[aria-busy="false"] iframe').waitFor();
    else await page.locator('.turn-surface[aria-busy="false"] .board-canvas-v2').waitFor();
    await page.waitForTimeout(240);
    assert.equal(modes.length,count+1);
    assert.equal(modes.at(-1),mode);
    const extent=await page.locator('.turn-card').boundingBox(), view=await page.locator('.board-viewport').boundingBox();
    assert.ok(extent.x>=view.x-2 && extent.x+extent.width<=view.x+view.width+2,'Card fits the width of the main canvas');
    assert.ok(Math.abs(extent.width / extent.height - 1.5) < .001, 'Every rendering mode keeps the same card proportions');
    const preview=await page.locator('.turn-content').boundingBox();
    const media=await page.locator(mode==='interactive' ? '.turn-content iframe' : '.turn-content .bcv-world').boundingBox();
    assert.ok(media.width>0 && media.height>0 && media.x>=preview.x-1 && media.y>=preview.y-1 &&
      media.x+media.width<=preview.x+preview.width+1 && media.y+media.height<=preview.y+preview.height+1,
      'The thumbnail fits the available space below the title');
    assert.equal(await page.locator('.turn-surface button').count(),0);
  };
  await open(cases[0][1]);
  await page.evaluate(()=>window.piApi.teamSaveSettings({boardModelRef:'local'}));
  await openMenu();
  await item('生成手绘图解').click();
  await page.getByRole('dialog',{name:'绘图模型'}).waitFor();
  await page.keyboard.press('Escape');
  await configureTestModel(page,workspace,endpoint);
  await page.evaluate(()=>window.piApi.teamSaveSettings({boardModelRef:''}));
  for (const [id,title,,mode,sample] of cases) {
    console.log('checking',id);
    if (id!=='story') await open(title);
    await render(id==='story'?'auto':mode,sample);
    if (id==='sparse') {
      assert.equal(await page.locator('.bcv-symbol').count(), 4);
      assert.equal(await page.locator('.bcv-symbol[data-emphasis="true"]').count(), 1);
      assert.equal(await page.locator('.bcv-link-caption').count(), 3);
      await page.locator('[data-scene-element="node_1"]').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('[data-scene-element="node_1"]').getAttribute('aria-pressed'),'true');
      await quote('node_1');
      assert.match(await page.locator('.turn-origin').innerText(),/同步服务/);
      await page.keyboard.press('Escape');

    }
    if (id==='series') {
      const bars = page.locator('.bcv-world [data-fill]');
      assert.equal(await bars.count(),6);
      assert.equal(await page.locator('.bcv-world [data-fill="solid"]').count(),1);
      const baseline = await page.locator('[data-scene-element="baseline"]').boundingBox();
      const first = await bars.first().boundingBox(), last = await bars.last().boundingBox();
      assert.ok(first.y > last.y && Math.abs(first.y - (last.y + last.height)) < 1);
      assert.ok(Math.abs(first.height / last.height - 24 / 49) < .005);
      assert.ok(baseline.y <= first.y && first.y <= baseline.y + baseline.height);
    }
    if (id==='motion') {
      await page.locator('.bcv-formula math').waitFor();
      assert.equal(await page.locator('.bcv-table tbody tr').count(),4);
      assert.equal(await page.locator('.bcv-table td').last().innerText(),'16');
    }
    if (id==='person') {
      assert.equal(imageRequests.length,0);
      await openMenu();
      await button(menu,'一键生成插画').click();
      await menu.locator('.board-slot').getByText(/请在/).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(imageRequests.length,0);
    }
    if (mode==='interactive') {
      await heading.click();
      await detail.locator('.board-widget[aria-busy="false"] iframe').waitFor();
    }
    const frame = detail.frameLocator('.board-widget iframe');
    // Translate the child frame's local coordinates through the board zoom.
    const press = async selector => {
      const iframe = await detail.locator('.board-widget iframe').boundingBox();
      const pos = await frame.locator(selector).evaluate(button => {
        const b = button.getBoundingClientRect();
        return {x:(b.x+b.width/2)/innerWidth,y:(b.y+b.height/2)/innerHeight};
      });
      await page.mouse.click(iframe.x+pos.x*iframe.width,iframe.y+pos.y*iframe.height);
      await page.waitForTimeout(80);
    };
    let previousTheme;
    for(const theme of ['light','dark']) {
      await appearance(theme);
      if(mode==='interactive') {
        const body = frame.locator('body');
        await body.evaluate((node,theme)=>new Promise((resolve,reject)=>{
          const check=()=>getComputedStyle(node).getPropertyValue('--text').trim();
          if(check() && check()!==theme) return resolve();
          const timer=setInterval(()=>{if(check() && check()!==theme){clearInterval(timer);resolve();}},20);
          setTimeout(()=>{clearInterval(timer);reject(new Error('theme sync failed'));},2000);
        }),previousTheme);
        previousTheme=await body.evaluate(node=>getComputedStyle(node).getPropertyValue('--text').trim());
        assert.equal(await body.evaluate(()=>typeof window.piApi),'undefined');
        assert.equal(await detail.locator('.board-widget iframe').getAttribute('sandbox'),'allow-scripts');
        if(id==='cos') {
          await frame.locator('#angle').focus();
          await page.keyboard.press('End');
          assert.match(await frame.locator('#value').innerText(),/1\.000/);
        } else if (id==='sort') {
          await press('#step');
          assert.match(await frame.locator('#order').innerText(),/3 7 5 2 9 4 6/);
        } else {
          await frame.locator('#rate').fill('10');
          assert.match(await frame.locator('#balance').innerText(),/25,937/);
        }
        if(id!=='sort') await press('#reset');
      }
      await shot(id+'-'+theme);
      if(id==='sort') await press('#reset');
      if(id==='cos') assert.match(await frame.locator('#value').innerText(),/0\.500/);
    }
    if (mode==='interactive') await button(detail,'关闭').click();
    await appearance('light');
    if (id==='series') {
      await render('sketch', {...sample, mark:'line'});
      assert.equal(await page.locator('.bcv-world [data-captioned]').count(), 6);
      assert.equal(await page.locator('.bcv-world [data-fill]').count(),0);
      await shot('series-line');
    }
    if (id==='story') {
      await appearance('light','minimal');
      await shot('story-minimal');
      await appearance('light');
      await quote('point');
      assert.match(await page.locator('.turn-origin').innerText(),/彼此信任/);
      await page.keyboard.press('Escape');
    }
  }
  // After a failed widget, the preceding static composition remains available.
  await open(cases[0][1]);
  output={version:1,kind:'widget',alt:'运行失败',html:'<p>加载</p><script>throw Error("fixture")</script>'};
  await openMenu();
  await item('生成交互演示').click();
  await page.locator('.turn-surface[aria-busy="false"] .board-canvas-v2').waitFor();
  await heading.click();
  await detail.locator('.board-widget-error').waitFor();
  await detail.locator('.board-canvas-v2').waitFor();
  await button(detail,'关闭').click();
  await openMenu();
  const requestsBeforeSwitch = modes.length;
  await item('切换到手绘图解').click();
  await page.locator('.turn-surface .board-canvas-v2').waitFor();
  assert.equal(modes.length,requestsBeforeSwitch);
  await render('sketch',scenes.story);
  const { illustrationPng } = await import('./fixtures/board-illustration.mjs');
  png=await illustrationPng(page);
  await page.evaluate(async ({endpoint,workspace})=>{
    await window.piApi.addProvider({providerId:'qa-art',name:'插画测试',api:'openai-completions',baseUrl:endpoint,
      cwd:workspace,apiKey:'local-test-only',mediaModels:{image:['artist'],speech:[]}});
  },{endpoint,workspace});
  await open(cases[1][1]);
  await openMenu();
  await item('绘图设置').click();
  const toggle = page.getByRole('switch',{name:'自动生图'});
  await page.waitForFunction(()=>document.querySelector('[aria-label="自动生图"]:enabled'));
  assert.equal(await toggle.getAttribute('aria-checked'),'false');
  await shot('settings');
  await page.keyboard.press('Escape');
  await openMenu();
  await menu.locator('.board-slot summary').click();
  assert.match(await page.getByLabel('插画提示词').inputValue(), /16:9/);
  await page.getByLabel('插画提示词').fill('水墨绘本 · 花果山石猴');
  await button(page,'一键生成插画').click();
  await page.locator('.board-canvas-v2[data-illustrated=true]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(imageRequests.length,1);
  assert.equal(imageRequests[0].prompt,'水墨绘本 · 花果山石猴');
  await shot('illustrated-light');
  await appearance('dark');
  await shot('illustrated-dark');
  await appearance('light');
  await heading.click();
  await detail.getByRole('tab',{name:'节点原文'}).click();
  await detail.locator('.turn-image-open').click();
  await button(detail,'关闭图片预览').click();
  await detail.locator('.turn-image-remove').click();
  await detail.locator('.turn-image-open').waitFor({state:'detached'});
  await page.keyboard.press('Escape');
  await openMenu();
  await item('绘图设置').click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="自动生图"]:enabled'));
  await toggle.click();
  await button(page.getByRole('dialog'),'保存').click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  await render('image',scenes.illustration);
  await page.locator('.board-canvas-v2[data-illustrated=true]').waitFor();
  assert.equal(imageRequests.length,2);
  assert.match(imageRequests[1].prompt,/16:9/);
  await page.reload({waitUntil:'domcontentloaded'});
  await open(cases[1][1]);
  await page.locator('.board-canvas-v2[data-illustrated=true]').waitFor();
  assert.equal(imageRequests.length,2);
  assert.deepEqual(errors,[]);
  console.log('Board v2 QA passed',modes,imageRequests.length);
} catch (e) {
  if(page)await page.screenshot({path:path.join(dir,'failure.png'),scale:'css'}).catch(()=>{});
  throw e;
} finally {
  await app?.close();
  server.closeAllConnections();
  server.close();
  await rm(profile,{recursive:true,force:true,maxRetries:4});
}
