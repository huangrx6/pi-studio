// Run with a built renderer. Only the temporary Studio profile is opened.
// Screenshots contain fixture text. No model traffic or real conversation.
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { architecture, change, handshake } from './fixtures/board-scenes.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const out = path.join(root, '.qa', 'turn-board');
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'Board Lab');
await mkdir(workspace);
let app, page;
try {
  ({app,page} = await launchTestDesktop(workspace, profile, 1440, 950, { development: process.argv.includes('--dev') }));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor({timeout:25000});
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.exec('PRAGMA busy_timeout = 5000');
  const now = Date.now();
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,?,?,?)')
    .run(workspace, 'Board Lab', 0, now, now);
  const add = db.prepare('INSERT INTO weave_team_threads(id,workspace,seq_no,title,description,display_state,internal_substate,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)');
  const event = db.prepare('INSERT INTO weave_team_thread_events(id,thread_id,turn_no,kind,content,payload_json,resolved,created_at) VALUES(?,?,?,?,?,?,1,?)');
  const example = (id, n, title) => add.run(id, workspace, n, title, title, 'ready', 'answered', 'standalone', now, now - n);
  function turn(thread, n, prompt, answer, parent = null, scene) {
    const q = thread + '-q' + n, a = thread + '-a' + n;
    const meta = { parentAnswerEventId: parent };
    event.run(q, thread, n * 2, 'user_message', prompt, JSON.stringify(meta), now + n * 10);
    const boardDrawing = scene && { revisionId: randomUUID(), scene,
      answerHash: createHash('sha256').update(JSON.stringify([thread, a, answer])).digest('hex') };
    event.run(a, thread, n * 2 + 1, 'agent_turn', answer,
      JSON.stringify({ ...meta, userEventId: q, continuation: 'quoteOnly', boardDrawing }), now + n * 10 + 1);
    return a;
  }
  example('preview', 1, '文件预览与缓存');
  const a = turn('preview', 1, '文件预览如何工作？', '渲染进程向主进程请求，校验路径后读取文件。', null, architecture);
  turn('preview', 2, '缓存写入如何校验？', '只在数据格式有效时写入。', a, change);
  turn('preview', 3, '如果文件来自远程，TCP 如何建立连接？', '建立连接需要三次握手。', a, handshake);
  example('sizes', 3, '长图与短图');
  const short = turn('sizes', 1, '文件读取流程', '读取文件。', null, architecture);
  turn('sizes', 2, '分步检查文件读取流程', '从头至尾。', short, {
    version:2, kind:'canvas', alt:'长图检查', canvasSize:[800,2100],
    elements:Array.from({length:14}, (_, i) => ({
      kind:'callout', id:'step'+i, style:'highlight', text:'校验步骤 ' + (i+1),
      x:.04, y:(i+.08)/14, w:.92, h:.06, tone:i%2 ? 'accent' : 'teal',
    })),
  });
  example('history', 2, '历史回答');
  turn('history', 1, '以前的答复还在吗？', [
    '原文仍可查看，也可以从这里继续。',
    '## 缓存位置', '位置 | 保留时间', '---|---', '内存 | 本次会话', '本地 | 手动清理',
    '', '## 更新方式', '- 先核对版本', '- 再读取最新值', '',
    '触发条件 | 操作', '---|---', '已过期 | 重新请求', '未过期 | 直接读取', '',
    '遇到版本冲突时优先使用最新值。',
  ].join('\n'), null, {
    version: 1, archetype: 'illustration', alt: '不再展示的旧图',
    visuals: [{id:'circle', kind:'unitCircle', angleDeg:60, projection:'x'}],
    facts: [{id:'note',kind:'insight',text:'旧图元'}],
  });
  add.run('plan', workspace, 5, '配置读取缓存', '为接口添加本地缓存和过期检查。', 'needs_you', 'awaiting_plan', 'orchestrator', now, now - 5);
  turn('plan', 1, '为接口添加本地缓存和过期检查。', '建议按下列步骤实现。');
  event.run('proposal', 'plan', 3, 'plan_proposal', '待确认', JSON.stringify({nodes:[
    { key:'store', title:'添加缓存层', description:'按请求地址保存响应与过期时间。' },
    { key:'checks', title:'补齐过期测试', description:'检查过期前后两次读取结果。', dependsOnKeys:['store'] },
    { key:'doc', title:'更新示例', description:'补充常见读取策略。' },
  ]}), now + 40);
  db.prepare("UPDATE weave_team_thread_events SET resolved = 0 WHERE id = 'proposal'").run();
  db.close();
  const shot = async name => {
    await page.waitForTimeout(280);
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css' });
  };
  await page.reload({ waitUntil:'domcontentloaded' });
  const click = (scope, name) => scope.getByRole('button', { name, exact:true }).click();
  const open = async title => {
    await page.locator('.launch-screen').waitFor({state:'hidden'});
    if (await page.locator('.spatial-boards-switch').count()) {
      await page.locator('.spatial-boards-switch').click();
      await page.locator('.spatial-drawer-up').click();
    } else {
      await page.locator('.spatial-folder-open').filter({hasText:'Board Lab'}).click();
    }
    await page.locator('.spatial-board-card').filter({hasText:title}).click();
    await page.locator('.turn-card').first().waitFor();
    await page.waitForTimeout(370);
  };
  await open('文件预览与缓存');
  const cards = page.locator('.turn-card');
  assert.equal(await cards.count(),3);
  assert.equal(await page.locator('.turn-link').count(),2);
  assert.equal(await page.getByLabel('上一轮').count(),0);
  await click(page,'整理排版并适应画布');
  await shot('overview');
  for (const [label, direction] of [['横向','horizontal'], ['纵向','vertical'], ['自动',null]]) {
    await click(page, '画板布局');
    await page.getByRole('option',{ name:label, exact:true }).click();
    if (direction) assert.equal(await page.locator('.board-graph').getAttribute('data-direction'), direction);
    await page.locator('.board-world').evaluate(node => Promise.allSettled(node.getAnimations({subtree:true})
      .filter(animation => animation instanceof CSSTransition).map(animation => animation.finished)));
    const bounds = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    for (const [i, a] of bounds.entries()) for (const b of bounds.slice(i + 1)) {
      assert.ok(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
    }
  }
  const first = cards.first();
  const heading = first.locator('.turn-heading');
  const detail = page.locator('.board-detail-modal');
  const runAction = async (name, target=heading) => {
    await target.click({button:'right'});
    await page.getByRole('menuitem',{name}).click();
  };
  const locate = async name => {
    await click(page,'定位画板');
    await page.getByRole('option',{name}).click();
    await page.waitForTimeout(310);
  };
  await locate(/1 · 文件预览/);
  await shot('focus');
  assert.equal(await page.locator('.board-canvas-v2').count(),3);
  assert.equal(await cards.locator('button,.turn-preview,.turn-actions').count(),0);
  await runAction(/引用「校验路径/,first.locator('[data-scene-element="check"]'));
  await page.locator('.turn-origin').getByText('校验路径').waitFor();
  const editor=page.getByLabel('画板追问与指令');
  await editor.fill('解释这个校验。');
  await shot('quote');
  await page.keyboard.press('Escape');
  assert.match(await editor.innerText(),/解释这个校验/);
  await locate(/2 · 缓存写入/);
  assert.equal(await cards.nth(1).getAttribute('data-selected'),'true');
  await runAction('从此节点继续提问',cards.nth(1).locator('.turn-heading'));
  await page.locator('.turn-origin').getByText(/缓存写入/).first().waitFor();
  await page.keyboard.press('Escape');
  await locate(/1 · 文件预览/);
  const beforeRedraw = await page.locator('.board-world').evaluate(el => el.style.transform);
  await page.evaluate(() => window.piApi.teamSaveSettings({ boardModelRef:'local' }));
  await runAction('重新生成当前图解');
  await page.getByRole('dialog',{name:'绘图模型'}).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await first.locator('.board-canvas-v2').count(),1);
  assert.equal(await page.locator('.board-world').evaluate(el => el.style.transform),beforeRedraw);
  await runAction('在对话中查看原文');
  await page.locator('#turn-preview-a1').waitFor();
  await page.getByRole('tab',{name:'画板',exact:true}).click();
  await click(page,'绘图模型');
  await page.getByRole('dialog',{name:'绘图模型'}).waitFor();
  await shot('model');
  await page.keyboard.press('Escape');
  await locate(/1 · 文件预览/);
  await runAction('添加文件与配图');
  await page.getByRole('tab',{name:'画板配图与插画'}).click();
  await page.getByLabel('选择配图').setInputFiles(path.join(root, 'assets/icon.png'));
  await page.getByRole('dialog',{name:'添加文件与配图'}).waitFor({state:'detached'});
  await heading.click();
  await detail.getByRole('tab',{name:'节点原文'}).click();
  await detail.locator('.turn-images img').waitFor();
  await shot('attachment');
  await detail.locator('.turn-image-open').click();
  await detail.locator('.yarl__slide_image').first().evaluate(image => image.decode());
  await click(detail,'关闭图片预览');
  await detail.locator('.turn-image-remove').click();
  await detail.locator('.turn-images').waitFor({state:'detached'});
  await click(detail,'关闭');
  await open('历史回答');
  await first.getByLabel('回答提纲').first().waitFor();
  assert.doesNotMatch(await first.innerText(),/旧图元|原文仍可查看/);
  await heading.click();
  assert.match(await detail.locator('.board-detail-answer').innerText(),/原文仍可查看/);
  assert.equal(await detail.locator('.board-detail-answer table').count(),2);
  assert.match(await detail.locator('.board-detail-answer table').last().innerText(),/重新请求/);
  await shot('history');
  await click(detail,'关闭');
  await runAction('在对话中查看原文');
  await page.locator('#turn-history-a1').waitFor();
  await page.getByRole('tab',{name:'画板',exact:true}).click();
  await open('长图与短图');
  await click(page,'整理排版并适应画布');
  await cards.last().locator('[data-scene-element="step13"]').waitFor();
  await shot('long-thumbnail');
  const sizes = await cards.evaluateAll(nodes => nodes.map(card => [card.offsetWidth, card.offsetHeight]));
  assert.deepEqual(sizes, [[840,560],[840,560]]);
  const bounds = await cards.last().locator('.bcv-world').evaluate(svg => {
    const area = svg.closest('.turn-content').getBoundingClientRect();
    const world = svg.viewBox.baseVal, matrix = svg.getScreenCTM();
    const start = new DOMPoint(world.x,world.y).matrixTransform(matrix);
    const end = new DOMPoint(world.x+world.width,world.y+world.height).matrixTransform(matrix);
    return { margins:[start.x-area.left,area.right-end.x,start.y-area.top,area.bottom-end.y], scale:[matrix.a,matrix.d] };
  });
  const [left,right,top,bottom] = bounds.margins;
  assert.ok(bounds.margins.every(value => value >= -1) && Math.abs(left-right)<1 && Math.abs(top-bottom)<1);
  assert.ok(Math.abs(bounds.scale[0]-bounds.scale[1])<.001);
  await cards.last().locator('.turn-heading').click();
  assert.equal(await detail.locator('.bcv-world').evaluate(svg => svg.viewBox.baseVal.height),2100);
  await click(detail,'关闭');
  await open('配置读取缓存');
  await runAction('查看详情并处理待办');
  await detail.waitFor();
  const steps = page.locator('.decision-step-row');
  assert.equal(await steps.count(), 3);
  const strike = step => step.getByTitle('划掉或恢复步骤').click();
  await strike(steps.first());
  await page.getByRole('alert').filter({hasText:'依赖步骤'}).waitFor();
  assert.ok(await page.getByRole('button',{name:/批准执行/}).isDisabled());
  await strike(steps.first());
  await strike(steps.last());
  await steps.nth(1).getByTitle('添加或修改便签').click();
  await page.getByLabel('步骤便签').fill('也覆盖离线时读取缓存的情况');
  await click(page, '保存便签');
  assert.ok(await page.getByRole('button',{name:'批准执行 2 步'}).isEnabled());
  await shot('blueprint');
  assert.deepEqual(errors, []);
  console.log('Turn board QA passed');
} catch (e) {
  if (page) await page.screenshot({path:path.join(out,'failure.png'), scale:'css'}).catch(()=>{});
  throw e;
} finally {
  await app?.close();
  await rm(profile, {recursive:true,force:true});
}
