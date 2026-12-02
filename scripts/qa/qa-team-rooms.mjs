/** Production renderer and real team SQLite functions. Room data lives in a disposable Studio profile. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import team from '../../electron/main/domains/team/team-project.cjs';
import teamStore from '../../electron/main/domains/team/team-store.cjs';
import teamMailbox from '../../electron/main/domains/team/team-mailbox.cjs';
import teamAttention from '../../electron/main/domains/team/team-attention.cjs';
import { installConversationFixture } from './fixtures/conversation-refinement.mjs';
import { serveProductionRenderer } from './fixtures/production-renderer-server.mjs';
import studio from '../../electron/main/core/studio-db.cjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/screenshots/team-rooms');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(root, '.qa/team-rooms-profile-'));
process.env.PI_STUDIO_USER_DATA = profile;
process.env.PI_STUDIO_DB = path.join(profile, 'studio.sqlite');

function installTeamBridge() {
  window.piApi.teamProject = (cwd) => window.qaTeamProject(cwd);
  window.piApi.teamOverview = (cwd) => window.qaTeamOverview(cwd);
  window.piApi.teamBotResources = (cwd) => window.qaTeamBotResources(cwd);
  window.piApi.teamSaveBot = (input) => window.qaTeamSaveBot(input);
  window.piApi.teamCreateRoom = (cwd, name) => window.qaTeamCreateRoom(cwd, name);
  window.piApi.teamSetRoomBots = (cwd, roomId, botIds) => window.qaTeamSetRoomBots(cwd, roomId, botIds);
  window.piApi.teamRoomMessages = (roomId) => window.qaTeamRoomMessages(roomId);
  window.piApi.teamAttention = (cwd) => window.qaTeamAttention(cwd);
  window.piApi.runtimeServices = async () => ({
    scannedAt: Date.now(), supported: true, services: [], summary: { total: 0, related: 0, agent: 0, workspace: 0, other: 0 },
  });
}

const checks = [];
const errors = [];
let server;
let browser;
let page;
const nav = (name) => page.getByRole('navigation', { name, exact: true });
const button = (name, container = page) => container.getByRole('button', { name, exact: true });
const heading = (name) => page.getByRole('heading', { name, exact: true });
const dialog = (name) => page.getByRole('dialog', { name, exact: true });
const openProject = async (name) => {
  await nav('团队菜单').locator('.workspace-row').filter({ hasText: name }).first().click();
};
const openTeam = async () => {
  await button('团队', nav('主导航')).click();
};

async function createRoom(name, projectName) {
  const emptyBtn = button('新建群聊').first();
  if (await emptyBtn.isVisible().catch(() => false)) {
    await emptyBtn.click();
  } else if (projectName) {
    const row = nav('团队菜单').locator('.workspace-row').filter({ hasText: projectName }).first();
    await row.hover();
    await nav('团队菜单').getByRole('button', { name: `在 ${projectName} 新建群聊`, exact: true }).first().click({ force: true });
  } else {
    await emptyBtn.click();
  }
  const editor = dialog('新建群聊');
  await editor.getByRole('textbox', { name: '群聊名称' }).fill(name);
  await button('创建群聊', editor).click();
  const confirm = page.getByRole('button', { name: '确认创建群聊', exact: true });
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await editor.waitFor({ state: 'detached' });
  await page.getByRole('region', { name, exact: true }).waitFor();
}

async function capture(theme, width, height) {
  await page.setViewportSize({ width, height });
  await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
  await page.waitForTimeout(150);
  const geometry = await page.locator('.tr-stage').evaluate((node) => ({
    contentOverflow: node.scrollWidth - node.clientWidth,
    pageOverflow: document.documentElement.scrollWidth - innerWidth,
  }));
  assert.equal(geometry.contentOverflow, 0);
  assert.equal(geometry.pageOverflow, 0);
  await page.mouse.move(1, 1);
  const file = `rooms-${theme}-${width}.png`;
  await page.screenshot({ path: path.join(output, file), animations: 'disabled' });
  checks.push({ theme, width, height, ...geometry, file });
}

try {
  studio.getStudioDatabase().upsertWorkspace({ cwd: '/qa/workspaces/alpha', name: 'Alpha 项目' });
  studio.getStudioDatabase().upsertWorkspace({ cwd: '/qa/workspaces/beta', name: 'Beta 文档' });
  teamStore.saveTeamBot({ name: '文档编辑', engineId: 'pi-studio' });
  server = await serveProductionRenderer(root);
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  await page.route('**/*', (route) => (new URL(route.request().url()).origin === server.origin
    ? route.continue() : route.abort()));
  page.on('pageerror', (error) => errors.push(String(error)));

  await page.exposeBinding('qaTeamProject', (_, cwd) => team.teamProject(cwd));
  await page.exposeBinding('qaTeamOverview', (_, cwd) => teamStore.teamOverview(cwd));
  await page.exposeBinding('qaTeamBotResources', () => ({
    models: [],
    mcpServers: [],
    skills: [],
    harnesses: [],
    toolProfiles: [],
    permissionProfiles: [],
    tools: [],
    avatars: teamStore.AVATAR_IDS.slice(0, 12),
    subagentProfiles: [],
    engines: [
      {
        id: 'pi-studio',
        name: 'Pi Studio 内置',
        vendor: 'Pi Studio',
        group: 'builtin',
        description: '内置引擎',
        binaries: [],
        protocol: 'durable',
        supportsChat: true,
        supportsTerminal: false,
        supportsResume: true,
        locationSupport: ['local'],
        skillDirs: [],
        mcpInjection: 'native',
        installHint: '',
        reasoningLevels: ['default', 'low', 'medium', 'high'],
        available: true,
        binaryPath: '',
        version: 'builtin',
        error: '',
        checkedAt: Date.now(),
      },
    ],
    hosts: [{ id: 'local', name: '本地 Mac', kind: 'local', status: 'online', host: 'localhost', defaultWorkdir: '' }],
  }));
  await page.exposeBinding('qaTeamSaveBot', (_, input) => teamStore.saveTeamBot(input));
  await page.exposeBinding('qaTeamCreateRoom', (_, cwd, name) => team.teamCreateRoom(cwd, name));
  await page.exposeBinding('qaTeamSetRoomBots', (_, cwd, roomId, botIds) => team.teamSetRoomBots(cwd, roomId, botIds));
  await page.exposeBinding('qaTeamRoomMessages', (_, roomId) => teamMailbox.listRoomMessages(roomId));
  await page.exposeBinding('qaTeamAttention', (_, cwd) => teamAttention.getTeamAttentionSnapshot(cwd));

  await page.addInitScript({ content: `(${installConversationFixture})();(${installTeamBridge})();` });
  await page.goto(server.origin);
  await openTeam();

  await button('AI 成员', nav('团队菜单')).click();
  await button('新建 AI 成员').click();
  const botEditor = dialog('新建 AI 成员');
  await botEditor.getByRole('textbox', { name: '成员名称 *' }).fill('测试工程师');
  await button('创建成员', botEditor).click();
  const confirmBot = page.getByRole('button', { name: '确认创建成员', exact: true });
  await confirmBot.waitFor({ state: 'visible', timeout: 3000 }).then(() => confirmBot.click()).catch(() => {});
  await botEditor.waitFor({ state: 'detached' });

  await openProject('Alpha 项目');
  await heading('暂无群聊').waitFor();
  await createRoom('发布讨论', 'Alpha 项目');
  await page.getByText(/邀请 AI 成员加入频道/).waitFor();
  await button('邀请 AI 成员').click();
  const memberEditor = dialog('管理群聊成员');
  await memberEditor.getByLabel(/文档编辑/).check();
  await memberEditor.getByLabel(/测试工程师/).check();
  await button('保存成员', memberEditor).click();
  const confirmMembers = page.getByRole('button', { name: '确认保存成员', exact: true });
  await confirmMembers.waitFor({ state: 'visible', timeout: 1500 }).then(() => confirmMembers.click()).catch(() => {});
  await memberEditor.waitFor({ state: 'detached' });
  await page.getByText(/测试工程师/).waitFor();
  await capture('dark', 1440, 900);

  // Verify @ mention popover opens on typing '@' and supports keyboard selection.
  const composer = page.locator('.tr-composer-input');
  await composer.click();
  await composer.fill('@');
  const mentionBox = page.getByRole('listbox', { name: '选择群内成员', exact: true });
  await mentionBox.waitFor();
  assert.equal(await mentionBox.getByRole('option').count(), 2);
  await page.screenshot({ path: path.join(output, 'rooms-mention-popover-dark.png'), animations: 'disabled' });
  await composer.press('ArrowDown');
  await composer.press('Enter');
  await mentionBox.waitFor({ state: 'detached' });
  assert.equal(await composer.inputValue(), '@测试工程师 ');
  await composer.fill('');

  await capture('light', 760, 680);
  await page.setViewportSize({ width: 1440, height: 900 });

  await createRoom('需求评审', 'Alpha 项目');

  await openProject('Beta 文档');
  await heading('暂无群聊').waitFor();
  await createRoom('周会', 'Beta 文档');
  await button('邀请 AI 成员').click();
  assert.equal(await memberEditor.getByRole('checkbox').count(), 2);
  await button('取消', memberEditor).click();
  await memberEditor.waitFor({ state: 'detached' });

  studio.closeStudioDatabase();
  await page.reload();
  await openTeam();
  await openProject('Alpha 项目');
  await page.getByRole('region', { name: '发布讨论', exact: true }).waitFor();
  await page.getByText(/文档编辑、测试工程师/).waitFor();
  assert.deepEqual(errors, []);
  await rm(path.join(output, 'failure.png'), { force: true });
  checks.push('real SQLite reopen and renderer reload retained scoped rooms and shared Bot membership');
} catch (error) {
  errors.push(String(error.stack || error));
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ checks, errors }, null, 2));
  await browser?.close();
  await server?.close();
  studio.closeStudioDatabase();
  await rm(profile, { recursive: true, force: true });
}
console.log(JSON.stringify({ checks, output }, null, 2));
