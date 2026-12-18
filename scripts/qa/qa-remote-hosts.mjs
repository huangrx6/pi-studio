/** Local-only desktop fixtures for the four remote workspaces. No SSH operations. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { columnInset, checkPanelEdges } from './fixtures/panel-edges.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog, resizeToolHost } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/hosts/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'Weave');
await mkdir(workspace);
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = empty => app.evaluate(({ ipcMain }, empty) => {
    const mock = (name, handler) => {
      const key = 'pi:remote-' + name;
      ipcMain.removeHandler(key);
      ipcMain.handle(key, (_, arg) => handler(arg));
    };
    const hosts = (empty ? [] : ['构建服务', '设计预览', '数据仓库', '开发环境', '归档服务', '边缘节点']).map((name, i) => ({
      id: 'host-' + i, name, groupName: i < 3 ? '工作室' : '个人项目', tags: ['Linux', i % 2 ? 'Node' : 'Python'],
      host: ['build','design','data','dev','storage','edge'][i] + '.example.test', port: 22, username: 'studio', kind: 'ssh',
      lastStatus: i === 4 ? 'unknown' : 'reachable', lastLatencyMs: i === 4 ? null : 12 + 5 * i, customProbeCommands: [],
      capabilities: { cpuCores: i % 2 ? 8 : 4, memoryGb: i % 2 ? 16 : 8, osPretty: 'Ubuntu 24.04', platform: 'linux', arch: 'x86_64' },
      defaultWorkdir: '/srv/projects', authMethod: 'agent', riskTier: ['dev','staging','prod'][i % 3],
    }));
    const files = (empty ? [] : ['网站源码','发布产物','服务日志','设计素材','组件库','仪表盘','备份目录','同步脚本']).map((name, i) => {
      const host = hosts[Math.floor(i / 3)];
      return { name, id: 'dir-' + i, hostName: host.name, hostId: host.id, hostEndpoint: host.host,
        remotePath: ['/srv/projects/website','/opt/releases','/var/log/nginx','/home/studio/assets','/srv/design/components','/home/studio/dashboard','/var/lib/backup','/opt/' + 'daily/'.repeat(18) + 'scripts'][i] };
    });
    const tunnels = (empty ? [] : ['开发预览','监控面板','组件预览','数据库','文档站点']).map((name, i) => ({
      id: 'port-' + i, name, hostId: hosts[i >> 1].id, hostName: hosts[i >> 1].name, localHost: '127.0.0.1', localPort: 8001+i,
      remoteHost: 'localhost', remotePort: [3000,9090,6006,5432,8080][i], activeConnections: i < 2 ? 1 : 0, status: i % 3 === 2 ? 'stopped' : 'running',
    }));
    const jobs = (empty ? [] : ['网站构建','生成组件预览','同步归档','更新搜索索引','导出资源']).map((taskTitle,i) => ({
      taskTitle, requestKey: 'job-' + i, hostId: hosts[i].id, hostName: hosts[i].name, driver: 'custom', workdir: '/srv/projects',
      state: ['running','accepted','exited','stopped','failed'][i], commandSummary: ['pnpm run build','pnpm run preview','scripts/archive.sh','scripts/index.sh','pnpm run export'][i],
      exitCodeHint: i === 2 ? 0 : null, agentPid: i < 2 ? 1380 + i : null,
    }));
    mock('hosts-list', () => ({ hosts, platform: process.platform }));
    for (const [name, items] of [['workspaces',files],['tunnels',tunnels],['placements',jobs]]) {
      mock(name + '-list', id => items.filter(item => !id || item.hostId === id));
    }
    mock('placement-logs', () => ({ ok: true, source: 'log-files', truncated: false,
      stdout: 'vite building for production…\n✓ 1024 modules transformed.\nrendering chunks…', stderr: '' }));
    mock('workspace-list-dir', ({workspaceId}) => ({ ok: true, path: '', entries: ['src', 'assets', workspaceId + '.md', 'slow.md', 'latest.md'].map((name,i) =>
      ({name, path: name, kind: i < 2 ? 'directory' : 'file', size: 120, mtimeMs: Date.now()})) }));
    mock('workspace-read-file', async ({ path }) => {
      if (path === 'slow.md') await new Promise(resolve => setTimeout(resolve, 600));
      return { ok: true, path, content: path, size: path.length, sha256: 'fixture', isBinary: false };
    });
  }, empty);
  const idle = () => page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const shot = async name => {
    await page.mouse.move(0, 0);
    await idle();
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
    const columns = await page.locator('.rh-workspace-shell, .rh-stage .stage-content, .remote-drawer-body').evaluateAll(nodes =>
      nodes.filter(n => n.clientWidth).map(el => [el.clientWidth, parseFloat(getComputedStyle(el).paddingLeft), parseFloat(getComputedStyle(el).paddingRight)]));
    assert.ok(columns.length);
    for (const [width,left,right] of columns) {
      const inset = columnInset(width, 'list');
      assert.ok(Math.abs(left-inset)<1.1 && Math.abs(right-inset)<1.1, name + ' ' + [width,left,right,inset]);
    }
    const overflow = await page.locator('.rh-workspace-body,.rh-stage,.rh-canvas-scroll,.remote-drawer-body,.remote-ide-header,.rh-notch-card,.rh-topo-stage,.rh-job-card,.rh-folder').evaluateAll(nodes =>
      nodes.filter(n => n.clientWidth + 1 < n.scrollWidth).map(n => n.className));
    assert.deepEqual(overflow, [], name);
    console.log(name);
  };
  for (const empty of [false,true]) {
    await fixture(empty);
    for (const theme of ['light','dark']) {
      await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
      await page.reload();
      await openPluginCatalog(page);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
      for (const [id, title, selector] of [['hosts','主机管理','.rh-notch-hit'],['files','远程文件','.rh-folder-hit'],['ports','端口映射','.rh-topo-node'],['jobs','后台任务','.rh-job-card']]) {
        const key = id + '-' + theme;
        await page.locator('.spatial-subnav').getByRole('button',{name:title,exact:true}).click();
        const rows = page.locator(selector);
        if (empty) {
          await page.locator('.rh-stage .feature-empty').waitFor();
          await shot(key + '-empty');
          continue;
        }
        await rows.first().waitFor();
        await shot(key);
        await resizeToolHost(app, page, 1000, 740);
        await shot(key + '-compact');
        await resizeToolHost(app, page, 1396, 872);
        if (id === 'ports') {
          const labels = page.locator('.rh-topo-head > span');
          assert.equal(await labels.count(), 2);
          assert.ok(await labels.last().evaluate(el =>
            el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right < 32));
          continue;
        }
        if (id === 'jobs') {
          const filters = page.getByRole('group', {name:'按任务状态筛选'});
          await filters.getByText('已结束').click();
          assert.equal(await rows.count(), 3);
          await filters.getByText('待确认').click();
          await page.locator('.rh-job-empty').waitFor();
          await filters.getByText('进行中').click();
          assert.equal(await rows.count(), 2);
          assert.equal(await page.locator('.remote-inbox-row').count(), 0);
          await rows.first().getByText('补充指令').click();
          const input = page.getByRole('textbox', {name:'补充指令'});
          await input.fill('构建完成后请汇总产物。');
          await rows.nth(1).getByText('补充指令').click();
          assert.equal(await input.inputValue(), '');
          await rows.first().getByText('补充指令').click();
          assert.equal(await input.inputValue(), '构建完成后请汇总产物。');
          await rows.first().getByText('日志', {exact:true}).click();
          await page.locator('.remote-placement-log-pre').waitFor();
          await shot(key + '-log');
          continue;
        }
        if (id === 'files') {
          await page.getByRole('button', {name:'网站源码 更多操作'}).click();
          await page.getByText('编辑文件夹', {exact:true}).waitFor();
          await page.keyboard.press('Escape');
        }
        await rows.first().click();
        const panel = page.locator('.pi-side-drawer');
        await panel.waitFor();
        await shot(key + '-split');
        await checkPanelEdges(panel, false);
        const original = await panel.elementHandle();
        if (id === 'files') {
          await panel.getByRole('button',{name:'新建文件',exact:true}).first().click();
          const input = page.locator('.remote-ide-newfile input');
          await input.fill('draft.md');
          await input.press('Enter');
          await page.locator('.remote-ide-dirty-dot').waitFor();
          await rows.nth(1).click();
          await page.getByRole('button',{name:'继续编辑',exact:true}).click();
          assert.ok(await page.locator('.remote-ide-dirty-dot').isVisible());
          await rows.nth(1).click();
          await page.getByRole('button',{name:'放弃修改',exact:true}).click();
          await page.getByText('dir-1.md', {exact:true}).waitFor();
          assert.equal(await page.locator('.remote-ide-dirty-dot').count(), 0);
        }
        if (id === 'hosts') await rows.nth(1).click();
        await page.locator(selector + '[aria-current=true]').waitFor();

        assert.ok(await original.evaluate(n => n.isConnected));
        await resizeToolHost(app, page, 1090, 760);
        await shot(key + '-narrow');
        await resizeToolHost(app, page, 1396, 872);
        await page.getByRole('button', {name:'放大面板'}).last().click();
        await shot(key + '-full');
        if (id === 'files') {
          const file = name => panel.locator('.file-row').getByText(name, { exact: true });
          await file('dir-1.md').click();
          const editor = await panel.locator('.studio-source-editor').elementHandle();
          await file('slow.md').click();
          await panel.locator('.remote-ide-editor-pane[aria-busy=true]').waitFor();
          assert.ok(await editor.evaluate(el => el.isConnected), 'keep the previous editor while reading');
          await file('latest.md').click();
          await panel.locator('.remote-ide-tab-file').getByText('latest.md').waitFor();
          await page.waitForTimeout(650);
          assert.match(await panel.locator('.remote-ide-tab-file').innerText(), /latest\.md/);
          const color = selector => page.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor);
          assert.equal(await color('.remote-ide-explorer'), await color('.remote-ide-editor-pane'));
        }
        await checkPanelEdges(panel, true);
        await page.getByRole('button', {name:'退出全屏视图'}).last().click();
        await idle();
        await page.locator('.studio-panel-actions > button:last-child').click();
        await panel.waitFor({state:'detached'});
        await idle();
        if (id === 'hosts') {
          await page.locator('.rh-workspace-shell .primary-button').first().click();
          assert.ok(await page.locator('details[open] .rh-cover-picker').isVisible());
          const picker = page.locator('.rh-cover-picker');
          await picker.scrollIntoViewIfNeeded();
          await picker.locator('img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
          assert.equal(await picker.locator('img').count(), 5);
          await shot('covers-' + theme);
          await page.keyboard.press('Escape');
          await picker.waitFor({state:'detached'});
        }
      }
    }
  }
  // Dense lists must still fit the minimum source column, even behind a shared inspector.
  await fixture(false);
  await app.evaluate(({ ipcMain }) => {
    for (const kind of ['hosts','workspaces','tunnels','placements']) {
      const key = 'pi:remote-' + kind + '-list';
      ipcMain.removeHandler(key);
      const items = Array.from({ length: 60 }, (_, i) => ({
        id: kind + i, name: '开发环境 ' + (i + 1) + ' · ' + '测试'.repeat(32),
        hostId: 'hosts' + (i % 7), hostName: '主机 ' + (i % 7), username: 'studio', host: 'example.test', port: 22,
        remotePath: '/srv/' + 'app/'.repeat(40) + i, tags: ['preview'], capabilities: {}, riskTier: 'dev', lastStatus: 'unknown',
        localHost: '127.0.0.1', remoteHost: 'localhost', localPort: 9000+i, remotePort: 8080, status: 'stopped',
        requestKey: 'job-' + i, taskTitle: '构建 ' + i + ' ' + 'app-'.repeat(22), state: 'exited', driver: 'custom',
        workdir: '/opt/' + 'long-path-'.repeat(12), commandSummary: 'pnpm build', exitCodeHint: 0,
      }));
      ipcMain.handle(key, () => kind === 'hosts' ? { hosts: items, platform: process.platform } : items);
    }
  });
  await page.reload();
  await openPluginCatalog(page);
  const chrome = await page.evaluate(() => innerWidth - document.querySelector('.spatial-stage').clientWidth);
  await resizeToolHost(app, page, chrome + 780, 800);
  for (const [view, title, selector] of [['hosts','主机管理','.rh-notch-card'],['files','远程文件','.rh-folder'],['ports','端口映射','.rh-topo-left article'],['jobs','后台任务','.rh-job-card']]) {
    await page.locator('.spatial-subnav').getByRole('button',{name:title,exact:true}).click();
    await page.locator(selector).first().waitFor();
    await idle();
    assert.equal(await page.locator(selector).count(), 60);
    await page.locator('.spatial-inbox-btn').first().click();
    await idle();
    const separator = page.getByRole('separator', { name: '调整详情宽度' });
    await separator.press('ArrowLeft');
    await separator.press('ArrowLeft');
    await shot(view + '-dense');
    assert.equal(await page.locator('.rh-workspace-shell').evaluate(e => e.clientWidth), 390);
    await page.locator(selector).last().scrollIntoViewIfNeeded();
    await page.locator('.studio-panel-actions > button:last-child').click();
    await page.locator('.studio-panel-frame').waitFor({state:'detached'});
    await idle();
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
