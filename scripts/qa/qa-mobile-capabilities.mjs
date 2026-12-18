/** Isolated Electron fixtures. Never issue a real pairing code or change real device permissions. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { columnInset, checkPanelEdges } from './fixtures/panel-edges.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog, resizeToolHost } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/mobile/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
await mkdir(workspace);
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const nav = name => page.locator('.spatial-subnav').getByRole('button', {name, exact:true}).click();
  const click = name => page.getByRole('button', {name, exact:true}).last().click();
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const resize = (w,h) => resizeToolHost(app,page,w,h);
  const panel = page.locator('.pi-side-drawer');
  const close = async () => {
    await page.locator('.studio-panel-actions > button:last-child').click();
    await panel.waitFor({state:'detached'});
    await idle();
  };
  const shot = async name => {
    await page.locator('.pi-toast-close').evaluateAll(buttons => buttons.forEach(btn => btn.click()));
    await page.locator('.pi-toast-close').first().waitFor({state:'hidden'});
    await page.mouse.move(0,0);
    await idle();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.querySelectorAll('.rc-pair-visual img')].map(img=>img.decode()));
    });
    await page.screenshot({ path: path.join(output, name+'.png'), animations:'disabled', scale:'css' });
    const bounds = await page.locator('.mobile-canvas .stage-content,.rc-device-settings,.extension-display-order')
      .evaluateAll(nodes=>nodes.filter(n=>n.clientWidth).map(n=>[n.className, n.clientWidth, n.scrollWidth,
        parseFloat(getComputedStyle(n).paddingLeft), parseFloat(getComputedStyle(n).paddingRight)]));
    for(const [key,w,scroll,l,r] of bounds) {
      const inset=columnInset(w,key.includes('rc-device-settings')?'form':'list');
      assert.ok(scroll<=w+1 && Math.abs(l-inset)<1.2 && Math.abs(r-inset)<1.2, JSON.stringify({name,key,w,scroll,l,r,inset}));
    }
    console.log(name);
  };
  const fixtures = count => app.evaluate(({ipcMain}, count) => {
    const mock = (name, handler) => {
      const key = 'pi:'+name;
      ipcMain.removeHandler(key);
      ipcMain.handle(key, (_, arg) => handler(arg));
    };
    const remote = (name, handler) => mock('remote-control-'+name,handler);
    const names=['小林的 iPhone','工作室平板','Pixel 9','网页端 · Safari','测试用 Android 平板'];
    let devices=Array.from({length:count},(_,i)=>({
      id:'demo-00'+i,name:names[i]||'办公室测试设备 '+i+' 长名称'.repeat(16),
      platform:['ios','ipad','android','web','android-tablet'][i%5],
      scopes:[['read','write','approve'],['read','write','control'],['read']][i%3],
      online:i<2,status:i===4?'pending_first_connect':'active',allowWorkspaceEditApprove:false,
      lastSeenAt:i===4?null:Date.now()-i*i*180000,
    }));
    let config={enabled:false,relayOrigin:'',autoKeepAwake:true,hostName:'工作室电脑'};
    const state=()=>({config,hostFingerprint:'72BC-0AA1-C931-43FF-B1A2-981C',hostName:config.hostName,
      status:config.enabled?'online':'disabled',onlineDeviceCount:Math.min(2,devices.length)});
    remote('state',state);
    remote('list-devices',()=>devices);
    remote('test-relay',()=>({ok:true,rttMs:12}));
    remote('set-config',patch=>{config={...config,...patch};return state();});
    remote('start-pairing',({scopes})=>({
      pairingId:'demo',expiresAt:Date.now()+285000,manualCode:scopes.join(' ')==='read approve'?'DEMO-ONLY-NOT-A-PAIRING-CODE':'wrong scopes',
      hostFingerprint:state().hostFingerprint,qrUrl:'https://example.invalid/demo',
    }));
    remote('cancel-pairing',()=>true);
    remote('update-device',({id,patch})=>Object.assign(devices.find(d=>d.id===id),patch));
    remote('revoke-device',id=>{devices=devices.filter(d=>d.id!==id);return true;});
    const items=['PPT 工坊','防止电脑休眠','任务看板'].map((extensionName,i)=>({
      id:'panel'+i,extensionId:'mock'+i,slot:'session.header',extensionName,sourceOrder:i,
    }));
    let prefs={globalOrder:[]};
    mock('extensions-ui',()=>({items,errors:[],apiVersion:1,syncedAt:Date.now()}));
    mock('conversation-extension-ui-preferences',()=>prefs);
    mock('save-conversation-extension-ui-preferences',next=>{prefs=next;return prefs;});
  },count);
  for (const theme of ['light','dark']) {
    await fixtures(5);
    await page.evaluate(theme=>localStorage.setItem('pi-studio:preferences',JSON.stringify({theme})),theme);
    await page.reload();
    await openPluginCatalog(page);
    await nav('扫码配对');
    await page.locator('.rc-setup-panel').waitFor();
    await shot('setup-'+theme);
    await page.getByPlaceholder(/https:\/\/relay/).fill('https://relay.example.test');
    await click('测试连接');
    await page.getByText(/连通正常/).waitFor();
    await click('启用并继续');
    await page.locator('.rc-perm-trigger').waitFor();
    await shot('pair-'+theme);
    await page.locator('.rc-perm-trigger').click();
    const pop = page.getByRole('dialog',{name:'配对初始权限'});
    await pop.getByText('仅监看',{exact:true}).click();
    await pop.getByRole('switch').click();
    await page.waitForFunction(() => {
      const sw = document.querySelector('.rc-perm-popover .rc-pill-switch[aria-checked=true]');
      return sw && sw.firstElementChild.getBoundingClientRect().left > sw.getBoundingClientRect().left + 12;
    });
    await shot('permissions-'+theme);
    await page.keyboard.press('Escape');
    await click('生成配对码');
    await page.getByRole('timer').waitFor();
    assert.match(await page.locator('.rc-key-strip code').innerText(),/^DEMO/);
    await shot('code-'+theme);
    await resize(850,744);
    await shot('code-narrow-'+theme);
    await click('取消');
    await resize(1396,872);
    await nav('设备管理');
    const rows=page.locator('.rc-device-row');
    await rows.first().waitFor();
    await shot('devices-'+theme);
    await rows.first().click();
    await panel.waitFor();
    await shot('details-'+theme);
    await checkPanelEdges(panel,false);
    const original=await panel.elementHandle();
    await rows.nth(1).click();
    await panel.getByText('工作室平板',{exact:true}).waitFor();
    assert.ok(await original.evaluate(el=>el.isConnected));
    await panel.getByText('仅监看',{exact:true}).click();
    await rows.nth(1).getByText('仅监看').waitFor();
    await panel.getByRole('switch',{name:'远程审批'}).click();
    await panel.getByRole('switch',{name:'工作区文件写入'}).click();
    await click('重命名设备');
    await panel.getByRole('textbox').fill('旅行平板');
    await click('保存名称');
    await rows.nth(1).getByText('旅行平板').waitFor();
    await click('放大面板');
    await shot('details-full-'+theme);
    await checkPanelEdges(panel,true);
    await click('退出全屏视图');
    await click('撤销设备授权');
    await click('确认撤销');
    await panel.waitFor({state:'detached'});
    assert.equal(await rows.count(),4);
    await page.getByRole('searchbox',{name:'搜索设备'}).fill('Pixel');
    assert.equal(await rows.count(),1);
    await nav('扩展管理');
    await click('对话显示顺序');
    await panel.waitFor();
    await shot('order-'+theme);
    await click('下移 PPT 工坊');
    await panel.locator('li').first().getByText('防止电脑休眠').waitFor();
    await click('放大面板');
    await shot('order-full-'+theme);
    await checkPanelEdges(panel,true);
    await click('退出全屏视图');
    await idle();
    await close();
    await click('对话显示顺序');
    await panel.locator('li').first().getByText('防止电脑休眠').waitFor();
    await close();
    await fixtures(0);
    await nav('设备管理');
    await page.locator('.mobile-canvas .feature-empty').waitFor();
    await shot('empty-'+theme);
  }
  await fixtures(60);
  await page.reload();
  await openPluginCatalog(page);
  await nav('设备管理');
  await page.locator('.rc-device-row').nth(7).click();
  await panel.waitFor();
  await resize(1090,760);
  await shot('dense-dark');
  assert.equal(await page.locator('.rc-device-row').count(),60);
  assert.deepEqual(errors,[]);
} catch(error) {
  await page?.screenshot({path:path.join(output,'failure.png'),scale:'css'}).catch(()=>{});
  throw error;
} finally {
  await app?.close();
  await rm(profile,{recursive:true,force:true});
}
