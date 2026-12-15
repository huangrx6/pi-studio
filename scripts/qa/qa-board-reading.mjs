// Explicit live QA only. Uses encrypted development provider rows in a disposable profile.
// Never print configuration, tool arguments, internal model traces or request bodies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import electron from 'electron';
import { chromium } from 'playwright-core';

if (!process.argv.includes('--real')) throw new Error('Requires --real and the Weave development server');
const source = path.resolve('../weave-plugins/packages/task-board');
const twice = process.argv.includes('--resume');
const out = path.resolve('.qa/reading', 'run-' + Date.now());
fs.mkdirSync(out, { recursive: true });
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'weave-reading-')));
const profile = path.join(temp,'profile');
const cwd = path.join(temp, 'TaskBoard');
fs.mkdirSync(cwd);
fs.mkdirSync(profile, { mode: 0o700 });
const git = (...args) => execFileSync('git', args, { cwd, encoding:'utf8' }).trim();
if (twice) {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: source, encoding: 'utf8' });
  for (const name of tracked.split('\0').filter(Boolean)) {
    const file = path.join(source, name);
    if (!fs.lstatSync(file).isFile()) continue;
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.copyFileSync(file, path.join(cwd, name));
  }
} else fs.copyFileSync(path.join(source, 'extension/store.mjs'), path.join(cwd, 'store.mjs'));
git('init','-b','main');
git('config','user.name','Weave QA');
git('config','user.email','qa@localhost');
git('add','.');
git('commit','-m','TaskBoard store baseline');
const base = git('rev-parse','HEAD');
console.log(out);
Object.assign(process.env,{PI_WORKSPACE:cwd,PI_STUDIO_DEV:'1',PI_STUDIO_USER_DATA:profile,PI_STUDIO_DB:path.join(profile,'studio.sqlite')});
delete process.env.ELECTRON_RUN_AS_NODE;
const {getStudioDatabase,closeStudioDatabase} = await import('../../electron/main/core/studio-db.cjs');
let proc, app, page;
try {
  const studio=getStudioDatabase(),{db}=studio;
  db.prepare('ATTACH DATABASE ? AS dev').run('file:'+os.homedir()+'/.weave-dev/weave.sqlite?mode=ro');
  const columns=t=>db.prepare('pragma table_info('+t+')').all().map(c=>c.name).join(',');
  const selected="('opencode-go','zhipu')";
  db.exec(`INSERT INTO weave_model_providers SELECT ${columns('weave_model_providers')} FROM dev.weave_model_providers WHERE id IN ${selected};
    INSERT INTO weave_model_catalog SELECT ${columns('weave_model_catalog')} FROM dev.weave_model_catalog WHERE provider_id IN ${selected} AND enabled=1;
    INSERT INTO weave_credentials SELECT ${columns('weave_credentials')} FROM dev.weave_credentials WHERE provider_id IN ${selected} AND json_extract(value,'$.format')='safeStorage-v1';
    INSERT OR REPLACE INTO weave_settings SELECT * FROM dev.weave_settings WHERE key IN ('studio.models.defaultModelRef','studio.models.catalogRevision','studio.permissions.profiles.v1','studio.team.unifiedRolesMigrated.v2');
    INSERT INTO weave_team_bots SELECT ${columns('weave_team_bots')} FROM dev.weave_team_bots WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each((SELECT value FROM dev.weave_settings WHERE key='studio.subagentProfiles.v1')) WHERE json_extract(value,'$.name') in ('Leader','资料分析员','全栈实现','独立审查'));
    INSERT OR REPLACE INTO weave_settings SELECT key,(SELECT json_group_array(json(j.value)) FROM json_each(s.value) j WHERE json_extract(j.value,'$.id') IN (SELECT id FROM weave_team_bots)),updated_at FROM dev.weave_settings s WHERE key='studio.subagentProfiles.v1';
    DETACH DATABASE dev;`);
  studio.upsertWorkspace({cwd,name:'TaskBoard'});
  studio.setSetting('studio.teamSettings.v1',{boardAutoDraw:true,boardModelRef:'opencode-go/deepseek-v4.1-flash',maxAutoRelays:8,maxConcurrentTasks:4,autoCleanupWorktreeOnDelivery:true});
  closeStudioDatabase();
  proc=spawn(electron,['.','--remote-debugging-port=0'],{stdio:['ignore','ignore','pipe']});
  const ws=await new Promise((res,rej)=>{
    proc.stderr.on('data',d=>{const m=String(d).match(/DevTools listening on (ws:\/\/\S+)/);if(m)res(m[1]);});
    proc.once('exit',()=>rej(Error('app exited')));
    setTimeout(()=>rej(Error('app timeout')),20000).unref();
  });
  app=await chromium.connectOverCDP(ws);
  for(let i=0;i<90;i++){page=app.contexts()[0].pages().find(p=>p.url().includes('5180'));if(page)break;await wait(200);}
  assert(page);
  page.on('pageerror', e=>console.warn('renderer',e.message.slice(0,150)));
  page.setDefaultTimeout(60000);
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(()=>!!window.piApi?.teamBotsList);
  const call=(k,...args)=>page.evaluate(([k,args])=>window.piApi[k](...args),[k,args]);
  const shot=async name=>page.screenshot({path:path.join(out,name+'.png')});
  const bots=await call('teamBotsList');
  console.log(bots.map(b=>[b.name,b.engineModel,b.enginePermissionMode]));
  assert.equal(bots.length,4);
  await wait(1600);
  if(!await page.getByText('直接执行',{exact:true}).count()){await page.getByText('TaskBoard',{exact:true}).first().click();await wait(800);}
  const article = process.argv.includes('--article');
  if (twice) {
    const { projectRounds } = await import('../../web/src/features/team/board.ts');
    const { readingParts } = await import('../../web/src/features/team/board-reading.ts');
    const started = Date.now();
    const record = data => {
      const row = { s: Math.round((Date.now() - started) / 100) / 10, ...data };
      fs.appendFileSync(path.join(out, 'history.jsonl'), JSON.stringify(row) + '\n');
      console.log(row);
    };
    const prompt = '只读梳理本项目 TaskBoard 的任务分页。先用一小段文字告知排查顺序，然后依次阅读 README、extension/store.mjs、extension/extension.mjs、extension/ui/app.js，每读完一个文件先用一段话报告该层实际行为再读下一个。最后用纯文本分段独立总结端到端流程，给出默认数字、上限、分列与普通分页的区别及例外，写出文件依据。只读本项目，不联网、不改动、不委派。';
    const t = await call('teamThreadCreate', cwd, { prompt, title:'任务分页端到端核对', botPresetId:bots.find(b=>b.name==='全栈实现').id, isolation:'workspace' });
    const partial = [];
    let last = '', closing = 0, complete = false;
    while (Date.now() - started < 720000) {
      await wait(partial.length < 2 ? 220 : 900);
      const detail = await call('teamThreadGet', t.id);
      const turns = detail.events.filter(e => e.kind === 'agent_turn');
      const event = turns.at(-1);
      if (!event || turns.length === partial.length) continue;
      const rounds = projectRounds(detail.events);
      assert.equal(rounds.length, 1);
      assert.equal(rounds[0].attempts.length, turns.length);
      partial.forEach((text, n) => assert.equal(rounds[0].attempts[n].content, text));
      const tools = event.payload.toolCalls?.length || 0;
      const chars = event.content.length;
      const value = [turns.length, tools, chars, event.resolved].join('/');
      if (last !== value) {
        record({ attempt: turns.length, tools, chars, resolved: event.resolved, state: detail.thread.internalSubstate });
        last = value;
      }
      if (turns.length <= 2 && event.payload.streaming && chars >= 12 && (tools >= partial.length || chars >= 120)) {
        await call('teamThreadStop', t.id, { answerEventId: event.id });
      }
      if (!event.resolved) continue;
      if (event.payload.stopped && partial.length < 2) {
        partial.push(event.content);
        await wait(750);
        await call('teamThreadDispatch', t.id, { userEventId:event.payload.userEventId, trigger:'resume',
          extraNote:'接续上次检查继续剩余步骤，最终总结须完整。' });
        continue;
      }
      assert.equal(partial.length, 2);
      assert(!event.payload.error && chars > 100);
      const edits = turns.flatMap(e => e.payload.readingLog || []);
      assert(edits.length <= 4);
      if (!closing) closing = Date.now();
      if (edits.some(e => e.outcome === 'pending') || Date.now() - closing < 5000) continue;
      const parts = readingParts(rounds[0].attempts.at(-1), rounds[0].source);
      const clean = str => str.replace(/\s+/g, '');
      assert.equal(clean(parts.map(p => p.text).join('')), clean(event.content));
      assert.equal(git('status','--porcelain'),'');
      record({ matched: chars, partial: partial.map(s => s.length), edits: edits.map(e => [e.phase,e.outcome]) });
      fs.writeFileSync(path.join(out, 'original.txt'), turns.map(e=>e.content).join('\n\n---\n\n'));
      complete = true;
      break;
    }
    assert(complete);
  } else if (article) {
    const t = await call('teamThreadCreate',cwd,{prompt:'只读检查 store.mjs，详细解释默认分页和分列分页的区别、页码边界及潜在误用。分为四段，每段约150个汉字，纯文本，列出确切数值和例外条件，不修改、不联网。',title:'分页语义',botPresetId:bots.find(b=>b.name==='全栈实现').id,isolation:'workspace'});
    let result;
    for (let i=0; i<420; i++) {
      await wait(1000);
      const d = await call('teamThreadGet',t.id);
      const e = d.events.find(e=>e.kind==='agent_turn');
      if (!e) continue;
      if(i%5===0)console.log('response',i,e.content.length,e.payload.readingLog?.map(r=>r.outcome));
      if (e.resolved && e.payload.readingLog?.length && !e.payload.readingLog.some(r=>r.outcome==='pending')) {
        result=e; break;
      }
    }
    assert(result);
    const log=result.payload.readingLog;
    console.log(log.map(r=>[r.outcome,r.phase,r.layout,r.scene?.html.length]));
    assert(log.some(r=>r.outcome==='applied' && r.scene?.shellHtml && r.texts.every(t=>result.content.includes(t))));
    assert(log.length<=4);
  } else {
  await page.getByText('直接执行',{exact:true}).first().click();
  await page.getByText('自动交付',{exact:true}).last().click();
  await wait(500);
  await page.getByLabel('新画板任务',{exact:true}).first().click();
  const prompt='请全自动组织团队，先读 store.mjs 核对分页逻辑，安排资料分析员只读梳理边界，再由全栈实现用两个独立工作树并行把默认单页数改为 32 和把非法页大小提示改为「每页任务数无效」，各补一份独立 node:test 回归测试，保留合法上下界，独立审查并解决同一行冲突后在本地合并交付，运行 node --test 验收。全程仅操作本项目，不联网、不推送。';
  await page.keyboard.insertText(prompt);
  await page.getByLabel('开始自动交付',{exact:true}).first().click();
  const started=Date.now();
  let id, interrupted, resumed=false, previous='', stage='', finalAt=0, detail;
  const snapshot = e => ({id:e.id,seq:e.payload.boardSeq,streaming:e.payload.streaming,length:e.content.length,
    tools:e.payload.toolCalls?.length,stopped:e.payload.stopped,model:e.payload.model,layouts:e.payload.readingLog?.map(r=>[r.phase,r.outcome])});
  const record=(tag,obj)=>fs.appendFileSync(path.join(out,'history.jsonl'),JSON.stringify({s:Math.round((Date.now()-started)/100)/10,tag,...obj})+'\n');
  for(let i=0;Date.now()-started<1_080_000;i++){
    await wait(!resumed?200:1500);
    if(!id)id=(await call('teamThreadsList',cwd))[0]?.id;
    if(!id)continue;
    const d=detail=await call('teamThreadGet',id);
    const turns=d.events.filter(e=>e.kind==='agent_turn');
    const a=turns.at(-1);
    const children=await Promise.all(d.children.map(c=>call('teamThreadGet',c.id)));
    const status={status:d.thread.internalSubstate,turns:turns.map(snapshot),records:d.events.filter(e=>e.kind==='child_receipt'||e.kind==='system_notice').map(e=>e.kind),
      children:children.map(c=>[c.thread.seqNo,c.thread.internalSubstate,c.events.filter(e=>e.kind==='agent_turn').map(snapshot)])};
    const next=JSON.stringify(status);
    if(previous!==next){
      const ui=await page.locator('.board-reading[data-preview="true"]').evaluateAll(nodes=>nodes.map(el=>({round:el.dataset.round,width:el.offsetWidth,height:el.parentElement.offsetHeight,brush:!!el.querySelector('.reading-brush'),text:el.innerText.slice(0,1500)})));
      record('frame',{...status,ui});
      previous=next;
      const now=[status.status,turns.length,...status.children.map(c=>c[1]),status.records.length].join('-');
      if(stage!==now){
        console.log(Math.round((Date.now()-started)/1000),now,'cards',ui.length,'tools',a?.payload.toolCalls?.length);
        await shot('frame-'+String(i).padStart(4,'0'));
        if(d.children.length && !d.events.some(e=>e.payload.delivery))await shot('progress');
        stage=now;
      }
    }
    if(!interrupted&&a?.payload.streaming&&(a.payload.toolCalls?.length||a.content.length>40||Date.now()-started>14000)){
      interrupted=a;
      await shot('before-stop');
      await call('teamThreadStop',id,{answerEventId:a.id});
      continue;
    }
    if(interrupted&&!resumed&&a?.resolved&&d.thread.internalSubstate==='stopped'){
      assert.equal(a.id,interrupted.id);
      assert(a.content.includes(interrupted.content));
      assert(a.payload.toolCalls.length>=interrupted.payload.toolCalls.length);
      await wait(650);
      await shot('stopped');
      const card=page.locator('.turn-surface').last();
      await card.click({button:'right'});
      await shot('resume-menu');
      await page.getByRole('menuitem',{name:/继续执行|重试|恢复执行/}).first().click();
      resumed=true;
      continue;
    }
    if(resumed&&turns.length>1){
      assert.equal(a.payload.userEventId,interrupted.payload.userEventId);
      if(!d.children.length&&a.payload.streaming&&a.content&&!fs.existsSync(path.join(out,'resumed.png')))await shot('resumed');
    }
    if(d.thread.internalSubstate==='merged'){
      if(!finalAt)finalAt=Date.now();
      if(Date.now()-finalAt>6000&&!a.payload.readingLog?.some(r=>r.outcome==='pending'))break;
    }
    if(d.thread.internalSubstate==='failed'||d.thread.internalSubstate==='awaiting_plan'&&Date.now()-started>90000){
      console.log('failure',String(d.thread.lastError).slice(0,250),children.map(c=>String(c.thread.lastError).slice(0,120)));
      throw Error('automatic delivery paused');
    }
  }
  assert(resumed);
  assert.equal(detail.thread.internalSubstate,'merged');
  const delivery=detail.events.find(e=>e.payload.delivery)?.payload.delivery;
  const diff=git('diff','--numstat','--no-renames',base,'HEAD').split('\n').map(line=>{const [a,b,name]=line.split('\t');return {name,added:+a,removed:+b};});
  assert.deepEqual(delivery.files,diff);
  assert(git('rev-parse','HEAD').startsWith(delivery.sha));
  assert.equal(git('status','--porcelain'),'');
  const tests=execFileSync(process.execPath,['--test'],{cwd,encoding:'utf8'});
  fs.writeFileSync(path.join(out,'test.log'),tests);
  console.log(delivery, tests.slice(-160));
  await shot('merged');
  const layouts=detail.events.flatMap(e=>e.payload.readingLog || []);
  console.log('edits',layouts.map(r=>[r.phase,r.outcome,r.layout]));
  assert(layouts.length<=4);
  assert.equal(await page.locator('.turn-surface').count(),1);
  await page.locator('.turn-heading').last().click();
  for(const [tab,name] of [['图解','diagram'],['绘图轨迹','history'],['对话原文','original']]){
    await page.getByRole('tab',{name:tab,exact:true}).click();
    await wait(700);await shot(name);
    const body=page.locator('.board-detail-body:visible');
    fs.writeFileSync(path.join(out,name+'.txt'),await body.innerText());
    if(name==='original'){
      for(const e of detail.events.filter(e=>e.kind==='agent_turn'||e.kind==='child_receipt'||e.payload.delivery)){
        assert.equal(await body.locator('[data-original="'+e.id+'"]').count(),1);
      }
    }
    if(name==='diagram'){
      const text=await body.innerText();
      assert(text.includes(delivery.sha));
      for(const file of diff)assert(text.includes(file.name));
      for(const ev of detail.events.filter(e=>e.kind==='child_receipt'||e.payload.delivery)){
        const source=body.locator('[data-source="'+ev.id+'"]');
        const frame=source.locator('iframe');
        await source.scrollIntoViewIfNeeded();await wait(500);
        const normalized=text=>text.replace(/\s+/g,' ').trim();
        const visible = await frame.count() ? await frame.contentFrame().locator('body').innerText() : await source.innerText();
        assert(normalized(visible).includes(normalized(ev.content)), 'visible receipt differs from source '+ev.id);
        assert(!ev.content.includes('```pi-result'));
        record('matched',{event:ev.id,kind:ev.kind,chars:ev.content.length});
      }
      await shot('evidence');
    }
  }
  }
  console.log('QA PASS');
} catch(error) {
  if(page)await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
  throw error;
} finally {
  await app?.close().catch(()=>{});
  proc?.kill('SIGTERM');
  await wait(1200);
  fs.cpSync(cwd,path.join(out,'TaskBoard'),{recursive:true,filter:p=>!p.endsWith('/.pi-studio')});
  fs.rmSync(temp,{recursive:true,force:true});
}

