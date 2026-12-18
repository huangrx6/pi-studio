/** Exercise the three plan workspaces with an isolated desktop and read-only scheduling fixtures. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { columnInset } from './fixtures/panel-edges.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { openPluginCatalog, resizeToolHost } from './fixtures/tool-panel.mjs';

const output = fileURLToPath(new URL('../../.qa/plans/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'Weave');
await mkdir(workspace);
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ ipcMain }, workspace) => {
    const mock = (key, handler) => {
      ipcMain.removeHandler('pi:plan-' + key);
      ipcMain.handle('pi:plan-' + key, (_, ...params) => handler(...params));
    };
    const now = Date.now();
    const examples = [
      ['产品晨报', '整理昨日产品反馈与关键指标，生成简报。', 'active', 8],
      ['代码质量巡检', '检查合并的改动，归纳可能影响发布的问题。', 'active', 10],
      ['整理项目周报', '汇总本周的变更和未完成事项。', 'active', 14],
      ['同步团队知识库', '归档新文档，更新索引并检查文档中的失效链接。', 'needs_confirmation', 16],
      ['备份工作区', '将项目笔记与配置备份到归档目录。', 'paused', 17],
      ['竞品动态追踪', '收集产品更新，整理重要的功能变化。', 'active', 13],
      ['发布前检查', '核对发布清单。', 'completed', 9],
      ['每日收件箱', '按优先级整理未处理的邮件。', 'active', 12],
    ];
    const plans = examples.map(([name, prompt, status, hour], i) => {
      const next = new Date();
      next.setHours(hour, 0, 0, 0);
      if (+next < now) next.setDate(next.getDate() + 1);
      return { id: 'demo-' + i, name, prompt, status, workspace, projectCwd: i % 2 ? workspace : null,
        schedule: { kind: 'daily', zone: Intl.DateTimeFormat().resolvedOptions().timeZone, time: String(hour).padStart(2,'0') + ':00' },
        retentionCount: 30, retentionDays: 90, retentionMaxMb: 500, workdir: workspace, outputDir: '', modelRef: 'Weave / Flash', readRoots: [], permissionPolicy: { mode: 'safe' },
        nextAt: status === 'active' ? +next : null, activeRunId: null, runStatus: null, misfirePolicy: 'coalesce',
        consecutiveFailures: i === 5 ? 2 : 0, pauseReason: status === 'needs_confirmation' ? '请确认新的权限范围' : '' };
    });
    const runs = Array.from({ length: 16 }, (_, i) => {
      const plan = plans[i % plans.length];
      const startedAt = now - (i * 4 + 1) * 3600000;
      const status = ['succeeded', 'succeeded', 'needs_review', 'failed', 'cancelled', 'succeeded'][i % 6];
      const detail = status === 'failed' ? '无法连接到数据源。' : status === 'needs_review' ? '有一个外部动作需要核对。'
        : status === 'cancelled' ? '已手动停止运行。' : ['已生成简报，汇总了 12 条用户反馈与 3 项待办。','检查完成，未发现阻塞发布的问题。','本周工作已整理完成。'][i % 3];
      return { ...plan, id: 'run-' + i, planId: plan.id, status, startedAt, dueAt: startedAt, queuedAt: startedAt,
        finishedAt: startedAt + 32000 + i * 9100, trigger: i % 3 ? 'scheduled' : 'manual', detail, reportSummary: detail,
        artifacts: i % 3 ? [] : [{ name: '产品晨报.md', kind: 'created', size: 3240, path: '产品晨报.md' }] };
    });
    for (const run of runs) {
      run.workdir = '/Users/demo/Projects/learning-scout';
      run.outputDir = run.workdir + '/reports/plan-9dac691c-8a76-465f-9868-184dd86625df/runs/0a9fd55c-8f6e-4c26-b867-a8ec801aa62c/files';
      run.configSnapshot = { permissionPolicy: run.permissionPolicy };
      if (run.status === 'cancelled') run.policyBlockedCount = 1;
    }
    mock('list', () => plans);
    mock('week', bounds => ({ plans, days: bounds.slice(0,7).map((day, d) => plans.flatMap((plan,i) => {
      if (plan.status !== 'active' || (i + d) % 3 === 0) return [];
      const at = new Date(day).setHours(examples[i][3]);
      return [{ name: plan.name, planId: plan.id, workspace, at, runs: 1, status: at > now ? 'scheduled' : i === 5 ? 'failed' : 'succeeded' }];
    }).sort((a, b) => a.at - b.at)) }));
    mock('history', (cursor, id) => {
      if (id) return { items: runs.filter(run => run.planId === id), cursor: null };
      if (cursor) return { items: runs.slice(-2), cursor: null };
      const last = runs.at(-1);
      return { items: runs, cursor: { at: last.queuedAt, id: last.id } };
    });
    mock('run-details', id => {
      const run = runs.find(item => item.id === id);
      if (run.status === 'cancelled') return { run, report: '', actions: [] };
      return { run, report: '## ' + run.name + '\n\n' + run.detail + '\n\n### 后续跟进\n\n- 复查高优先级问题\n- 更新工作区记录', actions: [] };
    });
  }, workspace);
  const idle = () => page.waitForFunction(() =>
    !document.documentElement.dataset.pageTransition);
  // Layout can jump directly from one valid width to another, but must not cross
  // extra grid breakpoints or dim the list while the detail opens/closes.
  const checkMotion = async action => {
    await idle();
    await page.evaluate(() => {
      const list = document.querySelector('.ps-workspace-shell');
      const widths = new Set();
      let frame, faded = false;
      function sample() {
        widths.add(list.clientWidth);
        if (getComputedStyle(list).opacity !== '1') faded = true;
        frame = requestAnimationFrame(sample);
      }
      sample();
      window.endSampling = () => { cancelAnimationFrame(frame); return { widths: [...widths], faded }; };
    });
    await action();
    await idle();
    const samples = await page.evaluate(() => window.endSampling());
    assert.ok(samples.widths.length <= 2 && !samples.faded, JSON.stringify(samples));
  };
  const shot = async name => {
    await page.mouse.move(0, 0);
    await idle();
    const print = page.locator('.ps-stage .studio-artwork');
    if (name.endsWith('-empty')) {
      assert.ok(await print.evaluate(async node => {
        const image = new Image();
        image.src = getComputedStyle(node).backgroundImage.slice(5, -2);
        await image.decode();
        return image.naturalWidth > 0;
      }));
    }
    const columns = await page.locator('.ps-workspace-shell, .ps-stage, .plan-run-drawer-body, .pdd-body').evaluateAll(nodes =>
      nodes.map(el => [el.clientWidth, parseFloat(getComputedStyle(el).paddingLeft), parseFloat(getComputedStyle(el).paddingRight)]));
    assert.ok(columns.length);
    for (const [width, left, right] of columns) {
      const inset = columnInset(width, 'list');
      assert.ok(Math.abs(left - inset) < 1.1 && Math.abs(right - inset) < 1.1, name + ' width ' + [width, left, right, inset]);
    }
    if (name.startsWith('runs-') && await page.locator('.plan-run-drawer').count()) {
      assert.equal(await page.locator('.plan-run-snapshot[open]').count(), 1);
      await page.locator('.plan-run-snapshot .studio-path').first().waitFor();
    }
    await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled', scale: 'css' });
    const overflow = await page.locator('.ps-workspace-shell, .ps-workspace-body, .pcal-stage, .pdd-panel, .plan-run-drawer-panel, .capability-header').evaluateAll(nodes =>
      nodes.filter(n => n.clientWidth + 1 < n.scrollWidth).map(n => n.className));
    assert.deepEqual(overflow, [], name);
  };
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {
      localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme }));
      const presets = ['briefing', 'code-audit', 'analytics', 'notify', 'backup', 'monitor'];
      localStorage.setItem('pi-studio:plan-icons:v1', JSON.stringify(Object.fromEntries(
        presets.map((id, i) => ['demo-' + i, { kind: 'preset', id }])
      )));
    }, theme);
    await page.reload();
    await openPluginCatalog(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
    for (const [view, title, row, drawer] of [
      ['schedule', '执行日程', '.pcal-spotlight-hero', '.plan-detail-drawer'],
      ['plans', '全部计划', '.plan-ticket-head-hit', '.plan-detail-drawer'],
      ['runs', '运行记录', '.plan-dossier-hit', '.plan-run-drawer'],
    ]) {
      const key = view + '-' + theme;
      await page.locator('.spatial-subnav').getByRole('button', { name: title, exact: true }).click();
      await page.locator(row).first().waitFor();
      if (view === 'plans') {
        const icons = page.locator('.plan-ticket-head-hit .is-preset img');
        assert.equal(await icons.count(), 6);
        await icons.evaluateAll(images => Promise.all(images.map(img => img.decode())));
        await page.getByRole('button', { name: '新建计划', exact: true }).first().click();
        const editor = page.locator('.plan-editor');
        await editor.waitFor();
        const full = editor.getByRole('button', { name: '完整编辑' });
        if (await full.isVisible()) await full.click();
        await editor.getByRole('tab', { name: '内置主题' }).click();
        const picker = editor.locator('.ibp-root');
        const presets = await picker.locator('.ibp-preset-thumb img').evaluateAll(async images => {
          await Promise.all(images.map(img => img.decode()));
          return images.map(img => img.src).sort();
        });
        assert.deepEqual(presets, await icons.evaluateAll(images => images.map(img => img.src).sort()));
        await picker.screenshot({ path: path.join(output, 'presets-' + theme + '.png'), scale: 'css' });
        await editor.getByRole('button', { name: '取消', exact: true }).click();
        await editor.waitFor({ state: 'detached' });
        await idle();
      }
      await shot(key);
      if (view !== 'schedule') {
        const filter = page.locator('.plan-filter-tabs button');
        await filter.filter({ hasText: view === 'plans' ? '已暂停' : '待核对' }).click();
        assert.equal(await page.locator(row).count(), view === 'plans' ? 1 : 3);
        await filter.first().click();
        const search = page.locator('.plan-search input');
        await search.fill('没有这项内容');
        assert.equal(await page.locator(row).count(), 0);
        await page.getByRole('button', {name:'清空搜索'}).click();
      }
      await checkMotion(async () => {
        await page.locator(row).first().click();
        await page.locator(drawer).waitFor();
      });
      await shot(key + '-split');
      await resizeToolHost(app, page, 1090, 760);
      await shot(key + '-narrow');
      if (view === 'schedule') {
        assert.ok(await page.locator('.pcal-week-agenda').isVisible());
        await page.locator('.pcal-mode-seg button').last().click();
        await page.locator('.pcal-hourly-day').waitFor();
        await page.locator('.pcal-mode-seg button').first().click();
      } else {
        const panel = await page.locator(drawer).elementHandle();
        await page.locator(row).nth(1).click();
        assert.ok(await panel.evaluate(node => node.isConnected), view + ' replaced panel');
        await page.locator(row).first().click();
      }
      await resizeToolHost(app, page, 1396, 872);
      await page.getByRole('button', {name:'放大面板'}).last().click();
      await shot(key + '-full');
      await page.getByRole('button', { name: '退出全屏视图' }).last().click();
      await idle();
      if (view === 'runs') {
        await page.locator(row).nth(4).click();
        await page.locator('.plan-run-report-empty').waitFor();
        await shot(key + '-stopped');
      }
      await checkMotion(async () => {
        await page.locator('.studio-panel-actions > button:last-child').click();
        await page.locator(drawer).waitFor({ state: 'detached' });
      });
      if (view === 'runs') {
        const dots = await page.locator('.plan-dossier-hit .plan-state').evaluateAll(els =>
          els.map(el => el.getBoundingClientRect().left));
        assert.ok(Math.max(...dots) - Math.min(...dots) < 1, 'Status markers should share a column');
        const list = await page.locator('.plan-run-log').elementHandle();
        await page.getByRole('button', { name: '下一页', exact: true }).click();
        await page.locator('.plan-run-log[aria-busy=false]').waitFor();
        assert.equal(await page.locator(row).count(), 2);
        await page.getByRole('button', { name: '上一页', exact: true }).click();
        await page.locator('.plan-run-log[aria-busy=false]').waitFor();
        assert.equal(await page.locator(row).count(), 16);
        assert.ok(await list.evaluate(el => el.isConnected), 'Paging should not replace the list');
      }
      if (view === 'plans') {
        await page.locator(row).first().click();
        await page.locator(drawer).getByRole('tab', { name: /运行记录/ }).click();
        await idle();
        await page.locator('.pdd-view-all-btn').click();
        await page.locator('.plan-dossier-hit').first().waitFor();
        await idle();
        assert.equal(await page.locator('.plan-dossier-hit').count(), 2, 'History link must retain the current plan');
        await page.locator('.plan-dossier-hit').first().click();
        await page.locator('.plan-run-drawer').waitFor();
        await idle();
        await page.locator('.spatial-subnav').getByRole('button', {name:'全部计划', exact:true}).click();
        await page.locator('.plan-run-drawer').waitFor({ state: 'detached' });
        await idle();
      }
      console.log(key, 'passed');
    }
  }
  await app.evaluate(({ ipcMain }) => {
    for (const [key, value] of [['list', []], ['week', { plans: [], days: [] }], ['history', { items: [], cursor: null }]]) {
      ipcMain.removeHandler('pi:plan-' + key);
      ipcMain.handle('pi:plan-' + key, () => value);
    }
  });
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await openPluginCatalog(page);
    for (const [view, title] of [['schedule', '执行日程'], ['plans', '全部计划'], ['runs', '运行记录']]) {
      await page.locator('.spatial-subnav').getByRole('button', { name: title, exact: true }).click();
      await page.locator('.ps-stage .feature-empty').waitFor();
      await shot(view + '-' + theme + '-empty');
    }
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
