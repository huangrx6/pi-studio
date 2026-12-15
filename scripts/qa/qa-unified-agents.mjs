// Run against a disposable Studio database and a loopback model only.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureTestModel, launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/agent-review/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'desktop-'));
const workspace = path.join(profile, 'project');
await mkdir(workspace);
const requests = [];
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = JSON.parse(Buffer.concat(parts).toString());
  if (JSON.stringify(body.messages).includes('QA-EXECUTOR')) requests.push(body);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [delta, finish_reason] of [[{ role: 'assistant', content: '本地验收完成' }, null], [{}, 'stop']]) {
    res.write('data: ' + JSON.stringify({ id: 'qa', model: 'check', object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000), choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
  }
  res.end('data: [DONE]\n\n');
});
let app, page;
const errors = [];
const shot = async name => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
};
try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  ({ app, page } = await launchTestDesktop(workspace, profile, 1360, 920, { development: process.argv.includes('--dev') }));
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await configureTestModel(page, workspace, 'http://127.0.0.1:' + server.address().port + '/v1');
  const menu = async name => {
    await page.locator('.spatial-brand-btn').click();
    await page.locator('.spatial-drawer-links').getByRole('button', { name, exact: true }).click();
  };
  await menu('系统设置');
  await page.locator('.spatial-settings-nav [data-settings-page="subagents"]').click();
  await page.locator('.role-settings-links').waitFor();
  await shot('settings');
  await page.getByRole('button', { name: '前往管理智能体' }).click();
  const section = name => page.locator('.spatial-subnav').getByRole('button', { name, exact: true }).click();
  await section('模板库');
  const library = page.locator('.tm-workspace[data-section="templates"]');
  await library.locator('.tm-char-card').last().waitFor();
  await page.waitForFunction(() => {
    const area = document.querySelector('.tm-workspace[data-section="templates"]');
    return area && area.scrollHeight > area.clientHeight;
  });
  await page.waitForTimeout(350);
  const bounds = await library.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 200);
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(() => {
    const area = document.querySelector('.tm-workspace[data-section="templates"]');
    return area.scrollTop > 0 && area.querySelector('.tm-char-card:last-child').getBoundingClientRect().bottom <= area.getBoundingClientRect().bottom;
  }, undefined, { timeout: 3000 });
  await shot('template-scroll');
  await section('智能体预设');
  await page.getByRole('button', { name: '新建智能体' }).click();
  const editor = page.locator('.subagent-form-dialog');
  await editor.getByPlaceholder('例如，代码审阅').fill('验收专员');
  await editor.getByPlaceholder('描述适合交给这个角色的任务').fill('验证配置是否生效');
  await editor.getByPlaceholder('说明工作方式和期望的输出').fill('QA-ROLE-INSTRUCTION');
  await shot('editor');
  const picker = editor.getByRole('radiogroup', { name: '内置头像' });
  await editor.locator('.role-avatar-trigger').click();
  assert.equal(await picker.getByRole('radio').count(), 36);
  await picker.locator('img').evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await shot('avatar-picker');
  await picker.getByRole('radio').nth(6).click();
  await picker.waitFor({ state: 'hidden', timeout: 3000 });
  const advanced = editor.locator('.tm-bot-advanced');
  await advanced.scrollIntoViewIfNeeded();
  await shot('execution-closed');
  assert.ok(await advanced.evaluate(el => el.offsetHeight - el.querySelector('summary').offsetHeight <= 2));
  await editor.locator('.tm-bot-advanced-trigger').click();
  await editor.locator('.tm-engine-picker-grid').scrollIntoViewIfNeeded();
  await shot('binding');
  await editor.getByRole('button', { name: '保存', exact: true }).click();
  await editor.waitFor({ state: 'hidden' });
  await page.getByText('验收专员', { exact: true }).first().waitFor();
  await shot('library');
  const [bot, role] = await page.evaluate(async () => {
    const api = window.piApi;
    return [await api.teamBotsList(), await api.subagentProfiles()].map(rows => rows.find(row => row.name === '验收专员'));
  });
  assert.ok(role?.id);
  assert.equal(role.avatarId, 'weave-07');
  assert.equal(bot.id, role.id);
  assert.equal(bot.hasExecutionBinding, false);
  await page.getByText(role.name, { exact: true }).first().hover();
  await page.getByRole('button', { name: '将 ' + role.name + ' 保存为模板' }).click();
  await page.getByRole('button', { name: '完整编辑' }).click();
  const grid = page.getByRole('radiogroup', { name: '选择模板默认头像' });
  await grid.scrollIntoViewIfNeeded();
  assert.equal(await grid.getByRole('radio').count(), 36);
  assert.equal(await grid.getByRole('radio', { checked: true }).count(), 1);
  await shot('template');
  await page.getByRole('button', { name: '保存模板', exact: true }).click();
  await grid.waitFor({ state: 'hidden' });
  const templates = await page.evaluate(() => window.piApi.teamListBotTemplates());
  assert.ok(templates.some(item => item.avatarId === role.avatarId && item.name.includes(role.name)));
  const editBinding = async () => {
    await page.getByText(role.name, { exact: true }).first().hover();
    await page.getByRole('button', { name: '编辑 ' + role.name, exact: true }).click();
    await editor.locator('.tm-bot-advanced-trigger').click();
  };
  const saveBinding = async () => {
    await editor.getByRole('button', { name: '保存', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    return page.evaluate(async id => (await window.piApi.teamBotsList()).find(item => item.id === id), role.id);
  };
  await editBinding();
  await editor.locator('.tm-engine-option').filter({ hasText: 'Codex' }).click();
  const cli = await saveBinding();
  assert.equal(cli.engineId, 'codex');
  assert.equal(cli.instructions, role.instructions);
  await editBinding();
  await editor.getByRole('button', { name: '恢复默认', exact: true }).click();
  const reset = await saveBinding();
  assert.equal(reset.hasExecutionBinding, false);
  assert.equal(reset.engineId, 'pi-studio');
  const thread = await page.evaluate(async ({ cwd, role }) => {
    const api = window.piApi;
    await api.teamSaveBot({ ...role, model: 'desktop-qa/check', runtimeOverrides: { allowedTools: ['read'] },
      mcpServers: [], skills: [], hasExecutionBinding: false });
    return api.teamThreadCreate(cwd, { title: '本地智能体验收', prompt: 'QA-EXECUTOR 只需回答完成',
      botPresetId: role.id, isolation: 'workspace' });
  }, { cwd: workspace, role: reset });
  assert.equal(thread.model, 'desktop-qa/check');
  const deadline = Date.now() + 20_000;
  let result;
  do {
    await page.waitForTimeout(100);
    result = await page.evaluate(id => window.piApi.teamThreadGet(id), thread.id);
    if (result.thread.lastError || result.events.some(event => event.kind === 'agent_turn'
      && !event.payload?.streaming && event.content)) break;
  } while (Date.now() < deadline);
  assert.ok(!result.thread.lastError, result.thread.lastError);
  assert.ok(requests.length, JSON.stringify({ state: result.thread.displayState,
    events: result.events.map(e => [e.kind, e.content?.slice(-300)]) }));
  const request = requests[0];
  assert.match(JSON.stringify(request.messages), /QA-ROLE-INSTRUCTION/);
  assert.deepEqual(request.tools.map(tool => tool.function.name), ['read']);
  assert.ok(result.events.some(event => event.kind === 'agent_turn' && event.content.includes('本地验收完成')));
  // Reuse the Durable session after a role edit, and inspect what the
  // provider actually receives at the next request boundary.
  const before = requests.length;
  await page.evaluate(async ({ id, threadId }) => {
    const api = window.piApi;
    const current = (await api.teamBotsList()).find(row => row.id === id);
    await api.teamSaveBot({ ...current, instructions: 'QA-UPDATED-INSTRUCTION',
      runtimeOverrides: { allowedTools: ['grep'] } });
    await api.teamThreadSend(threadId, { content: 'QA-EXECUTOR 再次回答完成' });
  }, { id: role.id, threadId: thread.id });
  const nextDeadline = Date.now() + 20_000;
  do {
    await page.waitForTimeout(100);
    result = await page.evaluate(id => window.piApi.teamThreadGet(id), thread.id);
    if (result.thread.lastError || (requests.length > before && result.thread.displayState === 'ready')) break;
  } while (Date.now() < nextDeadline);
  assert.ok(!result.thread.lastError, result.thread.lastError);
  assert.ok(requests.length > before);
  assert.match(JSON.stringify(requests.at(-1).messages), /QA-UPDATED-INSTRUCTION/);
  assert.deepEqual(requests.at(-1).tools.map(tool => tool.function.name), ['grep']);
  assert.equal(result.thread.displayState, 'ready');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await menu('项目空间');
  await page.locator('.spatial-folder-open').first().click();
  await page.getByRole('button', { name: '选择执行者' }).click();
  await page.locator('.thread-picker nav button').filter({ hasText: role.name }).waitFor();
  await shot('picker');
  await page.keyboard.press('Escape');
  const prompt = page.getByRole('textbox', { name: '新画板任务' });
  await prompt.click();
  await page.keyboard.insertText('#');
  await page.locator('.composer-picker').getByText(role.name, { exact: true }).waitFor();
  await shot('mention');
  await page.evaluate(async id => {
    const api = window.piApi;
    const current = (await api.teamBotsList()).find(row => row.id === id);
    await api.teamDeleteBot(id, current.revision);
  }, role.id);
  await page.locator('.composer-picker').getByText(role.name, { exact: true }).waitFor({ state: 'hidden' });
  assert.ok(!(await page.evaluate(() => window.piApi.subagentProfiles())).some(item => item.id === role.id));
  assert.deepEqual(errors, []);
  console.log('Unified agent editor, catalog, execution model, instructions and tool restrictions passed.');
} catch (error) {
  if (page) await shot('failure').catch(() => {});
  console.error(errors);
  throw error;
} finally {
  try { await app?.close(); } finally {
    server.closeAllConnections();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
}
