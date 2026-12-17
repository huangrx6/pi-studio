// Explicit, paid model check. Only synthetic inputs and an isolated workspace.
// The provider and encrypted credential stay in SQLite. Only Weave decrypts them.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import electron from 'electron';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

if (!process.argv.includes('--real')) throw new Error('Explicit --real and Weave development server required');
const model = 'opencode-go/deepseek-v4.1-flash';
const output = path.resolve('.qa/board-deepseek');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const cwd = path.join(profile, 'Atlas');
await mkdir(cwd);
await writeFile(path.join(cwd, 'checks.txt'), '离线读取快照已通过。在线缓存命中已通过。未命中后的超时重试没有测试。');
await writeFile(path.join(cwd, 'routing.txt'), '离线时只读快照。在线时先检查本地缓存，命中则直接返回，未命中才访问服务。');
Object.assign(process.env, { PI_STUDIO_DEV: '1', PI_STUDIO_USER_DATA: profile,
  PI_STUDIO_DB: path.join(profile, 'studio.sqlite'), PI_WORKSPACE: cwd });
delete process.env.ELECTRON_RUN_AS_NODE;
const { getStudioDatabase, closeStudioDatabase } = await import('../../electron/main/core/studio-db.cjs');
let app, proc, page;
try {
  const studio = getStudioDatabase();
  const { db } = studio;
  db.prepare('ATTACH DATABASE ? AS dev').run('file:' + path.join(os.homedir(), '.weave-dev/weave.sqlite') + '?mode=ro');
  function copy(table, where) {
    const columns = db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name).join(',');
    return db.prepare('INSERT OR REPLACE INTO ' + table + ' SELECT ' + columns + ' FROM dev.' + table + ' WHERE ' + where).run().changes;
  }
  assert.equal(copy('weave_model_providers', "id='opencode-go' AND enabled=1"), 1);
  assert.equal(copy('weave_model_catalog', "provider_id='opencode-go' AND model_id='deepseek-v4.1-flash' AND enabled=1"), 1);
  assert.ok(copy('weave_credentials', "provider_id='opencode-go' AND json_extract(value,'$.format')='safeStorage-v1'"));
  copy('weave_secret_values', "name='OPENCODE_GO_API_KEY' AND json_extract(value,'$.format')='safeStorage-v1'");
  db.exec('DETACH DATABASE dev');
  studio.upsertWorkspace({ cwd, name: 'Atlas' });
  studio.setSetting('studio.models.defaultModelRef', model);
  studio.setSetting('studio.teamSettings.v1', { boardAutoDraw: true, boardModelRef: model });
  closeStudioDatabase();
  // Playwright's Electron loader forces a mock keychain. Launch the development
  // binary normally and connect only to its ephemeral loopback port.
  proc = spawn(electron, ['.', '--remote-debugging-port=0'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((resolve, reject) => {
    proc.stderr.on('data', d => {
      const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/.exec(String(d));
      if (match) resolve(match[1]);
    });
    proc.once('exit', () => reject(Error('Desktop exited')));
    setTimeout(() => reject(Error('Desktop timeout')), 20000).unref();
  });
  app = await chromium.connectOverCDP(ws);

  for (let i = 0; i < 100 && !page; i++) {
    page = app.contexts()[0].pages().find(p => p.url().includes(':5180'));
    if (!page) await wait(200);
  }
  assert.ok(page);
  page.setDefaultTimeout(20000);
  await page.locator('.spatial-shell').waitFor();
  const call = (method, ...args) => page.evaluate(([key, args]) => window.piApi[key](...args), [method, args]);
  assert.equal((await call('teamSettings')).boardModelRef, model);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const shot = async name => {
    await page.mouse.move(0, 0);
    await wait(350);
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  const cases = [
    ['verification', '离线验收', '将以下验收记录图解成可按状态筛选的验证报告。离线读取通过，成功返回上次快照。同步失败，服务器返回 503。断网重试未测试。导出验证因缺少样本文件受阻。四项逐一列出依据。'],
    ['metrics', '版本指标', '请图解比较旧版和新版的四项数值指标，让我可以切换差值和变化率。首屏耗时从 860 毫秒到 510 毫秒，缓存命中率从 72% 到 87%，重试次数从 0 次到 3 次，峰值内存旧版没有测，新版 96 MB。'],
    ['routing', '缓存分流', '请只用读取文件工具读工作区的 routing.txt，按条件分支图解三个结果，标明何时会访问服务，并提供两条可点击追问。用 BranchMap 和 FollowUpBlock。'],
    ['trends', '延迟趋势', '用折线图解释优化前后三天的延迟（毫秒），附一张能按列排序的精确数据表。周一、周二、周三优化前为 128、102、120，优化后为 91、80、83。'],
    ['gaps', '缺测与持平', '用一张折线图展示一周中前五天的气温，判断气温是否持续上升。周一为 -2°C，周二为 0°C，周三未测，周四与周五均为 1.5°C。保留这五个日期。'],
    ['checks', '发布检查', '把以下发布记录整理为四个并列可读的主题，说明改动、例外、验证和相关文件。搜索按相关度排序，同分看编辑时间，标题精确匹配优先。离线时不排序。单测 18 项已通过，未做弱网验证。search.ts 定义排序规则，search.test.ts 是测试。'],
    ['steps', '导入流程', '请图解日志导入的三个顺序步骤，读取 CSV、校验时间戳、按天汇总。每步一句说明。'],
    ['pipeline', '日志处理', '请图解一个日志处理流程。依次为读取文件、解析记录、校验时间戳、去除重复、按天汇总、导出报表。按这六个步骤讲清每一步的作用。没有实际执行。'],
    ['compare', '备份方案', '请并排比较两种备份方案，逐项展示这四个维度。手动备份需点击触发，保存在本机，保留最近 5 份；自动备份每天触发，保存在云端，保留最近 30 份。两者都支持导出 ZIP。无需另外给建议。'],
    ['execution', '缓存检查', '请用 todo 工具跟踪 3 项任务并逐项更新状态，先读取 routing.txt 了解路由规则，再单独读取 checks.txt 检查测试覆盖，最后总结差距。每做完一项再进入下一项，最后用图解给出结论、已覆盖路径、未测风险和下一步。只使用 todo 和 read 工具。'],
    ['plain', '简短问答', '只回答一句话，1+2 是多少？'],
  ];
  for (const [id, title, text] of cases) {
    if (process.argv.includes('--only') && !process.argv.includes(id)) continue;
    const thread = await call('teamThreadCreate', cwd, { model, title, engineId: 'pi-studio',
      isolation: 'workspace', prompt: text + ' 不联网、不修改文件、不委派。' });
    assert.equal(thread.model, model);
    const start = Date.now();
    let turn, streamed = false;
    const phases = [];
    if (id === 'execution') {
      await page.evaluate(() => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme: 'dark' })));
      await page.reload();
      await page.locator('.spatial-shell').waitFor();
      await page.locator('.launch-screen').waitFor({ state: 'hidden' });
      if (!await page.locator('.spatial-folder-open').count()) {
        await page.keyboard.press('ControlOrMeta+Backslash');
        await page.locator('.spatial-drawer-links').getByText('项目空间', { exact: true }).click();
      }
      await page.locator('.spatial-folder-open').filter({ hasText: 'Atlas' }).click();
      await page.locator('.spatial-board-card').filter({ hasText: title }).first().click();
      await page.locator('.turn-card').first().waitFor();
    }
    while (Date.now() - start < 150000) {
      await wait(350);
      const detail = await call('teamThreadGet', thread.id);
      turn = detail.events.filter(e => e.kind === 'agent_turn').at(-1);
      if (turn?.payload.boardPresentation?.outcome === 'pending') streamed = true;
      if (id === 'execution') {
        // Only the synthetic todo in this disposable conversation, once per call.
        const todo = page.locator('.confirm-native-dialog').filter({
          has: page.locator('.confirm-text').filter({ hasText: /^todo\s+\{/ }),
        }).filter({ hasText: '仅本次' });
        if (await todo.isVisible()) {
          await todo.getByRole('button', { name: '允许', exact: true }).click();
          await wait(250);
        }
        const states = await page.locator('.turn-card .progress-leaves li').evaluateAll(els => els.map(el => el.dataset.state).join(','));
        if (states && phases.at(-1) !== states) {
          phases.push(states);
          console.log('Execution view', states);
          await page.screenshot({ path: path.join(output, 'execution-' + phases.length + '.png'), scale: 'css' });
        }
      }
      if (turn?.resolved || detail.thread.internalSubstate === 'awaiting_permission') break;
    }
    assert.ok(turn?.resolved, id + ' did not finish');
    assert.ok(!turn.payload.error && turn.content, id + ' failed');
    const scene = turn.payload.boardPresentation?.scene;
    const names = [...new Set([...String(scene?.response || '').matchAll(/\b([A-Z]\w+)\(/g)].map(m => m[1]))];
    console.log(id, model, { streamed, seconds: Math.round((Date.now() - start) / 1000), names });
    if (id === 'plain') assert.equal(scene, undefined);
    else {
      assert.equal(scene?.kind, 'openui', id);
      await writeFile(path.join(output, id + '.json'), JSON.stringify(scene));
    }
    if (id === 'execution') {
      await page.locator('.turn-card .studio-openui[aria-busy=false]').waitFor();
      await shot('execution-result');
      const title = page.locator('.turn-card .answer-heading').first();
      if (await title.count()) {
        const rect = await title.boundingBox();
        const view = await page.locator('.turn-card .turn-content-scroll').first().boundingBox();
        assert.ok(rect && view && rect.y >= view.y - 1 && rect.y + rect.height <= view.y + view.height,
          'after live follow, the final headline should be visible inside the node');
      }
      console.log('Observed progress snapshots', phases.length, 'tasks', turn.payload.todos?.length, 'tools', turn.payload.toolCalls?.length);
      assert.ok(phases.length, 'No progress was visible');
    }
    if (id === 'routing') {
      await page.evaluate(() => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme: 'dark' })));
      await page.reload();
      await page.locator('.spatial-shell').waitFor();
      await page.locator('.launch-screen').waitFor({ state: 'hidden' });
      if (!await page.locator('.spatial-folder-open').count()) {
        await page.keyboard.press('ControlOrMeta+Backslash');
        await page.locator('.spatial-drawer-links').getByText('项目空间', { exact: true }).click();
      }
      await page.locator('.spatial-folder-open').filter({ hasText: 'Atlas' }).click();
      await page.locator('.spatial-board-card').first().click();
      const card = page.locator('.turn-card').first();
      const paths = card.locator('.answer-map-paths button');
      await paths.last().click();
      assert.equal(await paths.last().getAttribute('aria-pressed'), 'true');
      await shot('node');
      await page.locator('.board-controls [aria-label="图解设置"]').click();
      const menu = page.locator('.board-draw-menu');
      await menu.getByText(/DeepSeek/).first().waitFor();
      assert.match(await menu.locator('[aria-checked=true]').innerText(), /DeepSeek/);
      assert.doesNotMatch(await menu.innerText(), /手绘白板|竞速海报|样式/);
      await shot('menu');
      await page.keyboard.press('Escape');
      await card.locator('.turn-heading').click();
      const modal = page.locator('.board-detail-modal');
      await modal.locator('.answer-map-paths button').nth(1).click();
      await modal.getByRole('button', { name: '全屏', exact: true }).click();
      await shot('fullscreen');
      const link = modal.locator('.answer-follow button').first();
      const label = await link.innerText();
      await link.click();
      await modal.waitFor({ state: 'detached' });
      await page.waitForFunction(label => document.querySelector('.weave-composer-editor')?.textContent?.includes(label), label);
      assert.equal(await page.locator('.turn-card').count(), 1);
      await shot('draft');
      const scope = { conversationId: 'thread:' + thread.id, sourceKind: 'diagram' };
      assert.equal((await call('usageRequestEvents', scope)).items.length, 0, 'inline OpenUI is not a separate model call');
      const manual = await call('teamBoardDraw', thread.id, { answerEventId: turn.id });
      assert.ok(manual.ok, [manual.reason, manual.detail].join(" "));
      const updated = (await call('teamThreadGet', thread.id)).events.find(e => e.id === turn.id);
      const edit = updated.payload.readingLog.at(-1);
      assert.equal(edit.model, model);
      assert.equal(edit.outcome, 'applied');
      assert.equal(updated.content, turn.content);
      await shot('redraw');
      const logged = (await call('usageRequestEvents', scope)).items;
      assert.equal(logged.length, 1);
      const [redraw] = logged;
      assert.equal(redraw.outcome, 'done');
      assert.equal(redraw.providerId + '/' + redraw.modelId, model);
      assert.ok(redraw.inputTokens + redraw.cacheReadTokens > 0 && redraw.outputTokens > 0);
      assert.equal(redraw.hasTrace, false);
      const global = await call('usageRequestEvents', { sourceKind: 'diagram' });
      assert.equal(global.items[0]?.requestId, redraw.requestId);
      const perTurn = await call('usageTurnRequests', { conversationId: redraw.conversationPublicId,
        boardEventId: turn.id, fromAt: 1, toAt: 2 });
      assert.deepEqual(perTurn.items.map(item => item.requestId), [redraw.requestId]);
      await card.locator('.turn-heading').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '调用记录' }).click();
      const drawer = page.locator('.t2-turn-requests-drawer');
      await drawer.getByText(/画板图解/).first().waitFor();
      const tab = drawer.getByRole('tab', { name: /画板图解/ });
      if (await tab.count()) await tab.click();
      await drawer.locator('.req-tech-facts').getByText('画板图解', { exact: true }).waitFor({ state: 'attached' });
      await shot('redraw-requests');
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: '更多线程操作' }).click();
      await page.locator('.t2-overflow-popover').getByText('调用记录', { exact: true }).click();
      await page.locator('.req-thread-source-tag').filter({ hasText: '画板图解' }).first().waitFor();
      await shot('redraw-thread');
      await page.getByRole('button', { name: '在系统设置中打开完整调用记录' }).click();
      await page.getByRole('button', { name: '更多筛选条件' }).click();
      await page.getByRole('button', { name: '按来源筛选' }).click();
      await page.getByRole('option', { name: '画板图解' }).click();
      await page.getByRole('button', { name: '更多筛选条件' }).click();
      await page.waitForFunction(() => {
        const rows = document.querySelectorAll('.request-events-list [role=listitem]');
        return rows.length === 1 && rows[0].textContent.includes('画板图解');
      });
      await shot('redraw-global');
      console.log('Verified redraw in global, thread and turn records', {
        input: redraw.inputTokens, cacheRead: redraw.cacheReadTokens, output: redraw.outputTokens,
      });
      console.log('Verified model menu, branch clicks, fullscreen, follow-up draft and manual redraw');
    }
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  closeStudioDatabase();
  await app?.close();
  if (proc && proc.exitCode == null && proc.signalCode == null) {
    proc.kill('SIGTERM');
    await Promise.race([new Promise(r => proc.once('exit', r)), wait(2500)]);
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
