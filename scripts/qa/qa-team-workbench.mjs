/** Visual & interactive QA for the Multi-Agent Team Workbench (Dark + Light, real SQLite & engine discovery). */
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import studio from '../../electron/main/core/studio-db.cjs';
import teamProject from '../../electron/main/domains/team/team-project.cjs';
import teamStore from '../../electron/main/domains/team/team-store.cjs';
import teamMailbox from '../../electron/main/domains/team/team-mailbox.cjs';
import teamAttention from '../../electron/main/domains/team/team-attention.cjs';
import teamEngines from '../../electron/main/domains/team/engines/index.cjs';
import { installConversationFixture } from './fixtures/conversation-refinement.mjs';
import { serveProductionRenderer } from './fixtures/production-renderer-server.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/screenshots/team-workbench');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(root, '.qa/team-workbench-profile-'));
process.env.PI_STUDIO_USER_DATA = profile;
process.env.PI_STUDIO_DB = path.join(profile, 'studio.sqlite');

function installTeamWorkbenchBridge() {
  const bindings = [
    'teamProject',
    'teamOverview',
    'teamBotResources',
    'teamEngines',
    'teamHosts',
    'teamSaveBot',
    'teamDeleteBot',
    'teamListBotTemplates',
    'teamSaveBotTemplate',
    'teamDeleteBotTemplate',
    'teamAttention',
    'teamRoomMessages',
    'teamCreateRoom',
    'teamSetRoomBots',
    'teamListFanoutGroups',
    'teamInspectFanout',
    'teamListTaskRuns',
    'teamInspectTaskDiff',
    'teamWorktreeSetupStatus',
    'reviewListAnnotations',
  ];
  for (const name of bindings) {
    window.piApi[name] = (...args) => window[`__qa_${name}`](...args);
  }
  window.piApi.runtimeServices = async () => ({
    scannedAt: Date.now(), supported: true, services: [], summary: { total: 0, related: 0, agent: 0, workspace: 0, other: 0 },
  });
}

const checks = [];
const errors = [];
let server;
let browser;
let page;

async function setTheme(theme) {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
  }, theme);
  await page.waitForTimeout(180);
}

async function capture(name, theme) {
  await setTheme(theme);
  await page.mouse.move(1, 1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.equal(overflow, 0, `${name} (${theme}) has horizontal overflow: ${overflow}px`);
  const file = `${name}-${theme}.png`;
  await page.screenshot({ path: path.join(output, file), animations: 'disabled' });
  checks.push({ name, theme, overflow, file });
}

try {
  const alphaCwd = '/qa/workspaces/alpha';
  const betaCwd = '/qa/workspaces/beta';
  studio.getStudioDatabase().upsertWorkspace({ cwd: alphaCwd, name: 'Alpha 核心引擎' });
  studio.getStudioDatabase().upsertWorkspace({ cwd: betaCwd, name: 'Beta 桌面壳层' });

  const discoveredEngines = await teamEngines.discoverLocalEngines({ forceRefresh: true });
  const hosts = [
    { id: 'local', name: '本地 Mac', kind: 'local', status: 'online', host: 'localhost', defaultWorkdir: '' },
    { id: 'ssh-gpu', name: 'GPU 集群 (dev-01)', kind: 'remote_ssh', status: 'online', host: '10.12.0.88', defaultWorkdir: '/srv/work' },
  ];

  const avatarGroups = JSON.parse(await readFile(path.join(root, 'assets/settings/team-avatars.json'), 'utf8'));
  const avatarIds = Object.keys(Object.assign({}, ...Object.values(avatarGroups)));

  const leadBot = teamStore.saveTeamBot({
    name: '架构主控',
    title: 'DAG 拆解与技术裁决',
    avatarId: avatarIds[0],
    roleKind: 'lead',
    engineId: 'claude-code',
    engineModel: 'claude-opus-4-6',
    engineReasoning: 'high',
    enginePermissionMode: 'workspace_auto',
    capabilityMode: 'cli_native',
    description: '负责需求拆解、依赖拓扑编排与高风险变更审阅。',
  });
  const opencodeBot = teamStore.saveTeamBot({
    name: '全栈快攻',
    title: 'OpenCode 并行实现',
    avatarId: avatarIds[1],
    roleKind: 'worker',
    engineId: 'opencode',
    engineModel: 'opencode-go/deepseek-v4.1-flash',
    engineReasoning: 'medium',
    enginePermissionMode: 'full_auto',
    capabilityMode: 'overlay_studio',
    description: '在独立 Git Worktree 中快速完成前后端实现与自动化验证。',
  });
  const codexBot = teamStore.saveTeamBot({
    name: '算法与单测',
    title: 'Codex 深度重构',
    avatarId: avatarIds[2],
    roleKind: 'worker',
    engineId: 'codex',
    engineModel: 'gpt-5.3-codex',
    engineReasoning: 'high',
    executionHostId: 'ssh-gpu',
    capabilityMode: 'cli_native',
    description: '擅长复杂边界修复与高覆盖率测试编写。',
  });
  const reviewerBot = teamStore.saveTeamBot({
    name: '独立审阅官',
    title: 'Pi Studio 内置审阅',
    avatarId: avatarIds[3],
    roleKind: 'reviewer',
    engineId: 'pi-studio',
    model: '',
    description: '以干净上下文审查所有 PR Diff、类型与安全边界。',
  });

  const room = teamProject.teamCreateRoom(alphaCwd, '核心研发频道');
  teamProject.teamSetRoomBots(alphaCwd, room.id, [leadBot.id, opencodeBot.id, codexBot.id, reviewerBot.id]);
  const emptyRoom = teamProject.teamCreateRoom(alphaCwd, '新品探索');
  teamProject.teamSetRoomBots(alphaCwd, emptyRoom.id, [opencodeBot.id, reviewerBot.id]);

  const t1 = teamStore.createTeamTask(alphaCwd, {
    title: '实现异构 CLI Worktree Skill 软链投影与自动清理',
    description: '确保 Skill 软链通过 .git/info/exclude 完全隐身且不污染 git status。',
    priority: 'urgent',
    status: 'in_review',
    assigneeBotId: opencodeBot.id,
    reviewerBotId: reviewerBot.id,
    roomId: room.id,
  });
  teamStore.updateTeamTask(t1.id, {
    branchName: 'team/task-1-skill-overlay',
    verifyStatus: 'passed',
    totalTokens: 13317,
    totalCostUsd: 0.0025,
  });

  const t2 = teamStore.createTeamTask(alphaCwd, {
    title: '重构远程 SSH 主机连接池心跳探测与断线重连',
    priority: 'high',
    status: 'in_progress',
    assigneeBotId: codexBot.id,
    roomId: room.id,
  });
  teamStore.updateTeamTask(t2.id, { branchName: 'team/task-2-ssh-pool', totalTokens: 8420, totalCostUsd: 0.018 });

  const t3 = teamStore.createTeamTask(alphaCwd, {
    title: '补全 ACP JSON-RPC 权限审批流超时保护',
    priority: 'medium',
    status: 'backlog',
    assigneeBotId: leadBot.id,
    roomId: room.id,
    dependsOnIds: [t1.id],
  });

  const fanoutGroupId = 'fanout-demo-1';
  const f1 = teamStore.createTeamTask(alphaCwd, {
    title: '优化 Markdown 表格虚拟滚动渲染帧率',
    priority: 'high',
    status: 'in_review',
    assigneeBotId: opencodeBot.id,
    roomId: room.id,
  });
  teamStore.updateTeamTask(f1.id, {
    fanoutGroupId,
    fanoutLabel: 'OpenCode · DeepSeek V4.1 Flash',
    branchName: 'team/fanout-1-opencode',
    verifyStatus: 'passed',
    totalTokens: 11200,
    totalCostUsd: 0.0021,
  });
  const f2 = teamStore.createTeamTask(alphaCwd, {
    title: '优化 Markdown 表格虚拟滚动渲染帧率',
    priority: 'high',
    status: 'in_review',
    assigneeBotId: codexBot.id,
    roomId: room.id,
  });
  teamStore.updateTeamTask(f2.id, {
    fanoutGroupId,
    fanoutLabel: 'Codex · GPT-5.3 Codex',
    branchName: 'team/fanout-1-codex',
    verifyStatus: 'passed',
    totalTokens: 19840,
    totalCostUsd: 0.042,
  });

  teamMailbox.proposeDagPlan({
    roomId: room.id,
    botId: leadBot.id,
    summary: '已将「插件市场缓存预热与增量索引」拆分为 3 个并行阶段，审批后自动派发：',
    nodes: [
      { key: 'schema', title: '扩展 SQLite 索引元数据表', assigneeBotId: codexBot.id, assigneeName: codexBot.name },
      { key: 'worker', title: '实现增量同步后台调度器', assigneeBotId: opencodeBot.id, assigneeName: opencodeBot.name, dependsOnKeys: ['schema'] },
      { key: 'review', title: '独立回归与性能基准验证', assigneeBotId: reviewerBot.id, assigneeName: reviewerBot.name, dependsOnKeys: ['worker'] },
    ],
  });
  teamMailbox.postEscalation({
    roomId: room.id,
    taskId: t2.id,
    botId: codexBot.id,
    question: '远程 SSH 主机超时后，建议优先自动切回本地 Worktree 执行，还是暂停任务等待网络恢复？',
    options: ['暂停任务等待 SSH 恢复', '自动降级到本机 Worktree 执行'],
  });
  teamMailbox.postPeerMessage({
    roomId: room.id,
    fromBotId: opencodeBot.id,
    toBotId: reviewerBot.id,
    content: 'Worktree Skill 软链投影已完成自测，diff 仅包含目标实现文件，请独立审阅。',
  });

  server = await serveProductionRenderer(root);
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  await page.route('**/*', (route) => (
    new URL(route.request().url()).origin === server.origin ? route.continue() : route.abort()
  ));
  page.on('pageerror', (err) => errors.push(String(err)));

  await page.exposeBinding('__qa_teamProject', (_, cwd) => teamProject.teamProject(cwd));
  await page.exposeBinding('__qa_teamOverview', (_, cwd) => teamStore.teamOverview(cwd));
  await page.exposeBinding('__qa_teamBotResources', () => ({
    models: [
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', thinkingLevels: ['default', 'low', 'high'] },
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', thinkingLevels: ['default', 'medium', 'high'] },
    ],
    mcpServers: ['github', 'postgres-readonly'],
    skills: [{ id: 's1', name: 'frontend-design' }, { id: 's2', name: 'security-audit' }],
    harnesses: [{ id: 'default', name: '标准研发 Harness' }],
    toolProfiles: [{ id: 'default', name: '完整代码工具集' }],
    permissionProfiles: [{ id: 'default', name: '标准工作区权限' }],
    tools: [],
    avatars: avatarIds.slice(0, 18),
    subagentProfiles: [],
    engines: discoveredEngines,
    hosts,
  }));
  await page.exposeBinding('__qa_teamEngines', () => discoveredEngines);
  await page.exposeBinding('__qa_teamHosts', () => hosts);
  await page.exposeBinding('__qa_teamSaveBot', (_, input) => teamStore.saveTeamBot(input));
  await page.exposeBinding('__qa_teamDeleteBot', (_, id) => teamStore.deleteTeamBot(id));
  await page.exposeBinding('__qa_teamAttention', (_, cwd) => teamAttention.getTeamAttentionSnapshot(cwd));
  await page.exposeBinding('__qa_teamRoomMessages', (_, roomId) => teamMailbox.listRoomMessages(roomId));
  await page.exposeBinding('__qa_teamCreateRoom', (_, cwd, name) => teamProject.teamCreateRoom(cwd, name));
  await page.exposeBinding('__qa_teamSetRoomBots', (_, cwd, roomId, botIds) => teamProject.teamSetRoomBots(cwd, roomId, botIds));
  await page.exposeBinding('__qa_teamListFanoutGroups', () => [
    {
      fanoutGroupId,
      title: '优化 Markdown 表格虚拟滚动渲染帧率',
      workspace: alphaCwd,
      roomId: room.id,
      createdAt: Date.now(),
      totalVariants: 2,
      activeCount: 0,
      readyCount: 2,
      winnerTaskId: '',
      tasks: [teamStore.getTeamTask(f1.id), teamStore.getTeamTask(f2.id)],
    },
  ]);
  await page.exposeBinding('__qa_teamInspectFanout', () => ({
    fanoutGroupId,
    title: '优化 Markdown 表格虚拟滚动渲染帧率',
    workspace: alphaCwd,
    roomId: room.id,
    winnerTaskId: '',
    variants: [
      {
        task: { ...teamStore.getTeamTask(f1.id), fanoutGroupId, fanoutLabel: 'OpenCode · DeepSeek V4.1 Flash' },
        bot: { id: opencodeBot.id, name: opencodeBot.name, avatarId: opencodeBot.avatarId, engineId: opencodeBot.engineId, engineModel: opencodeBot.engineModel },
        diff: {
          taskId: f1.id, worktreeId: 'wt-1', branchName: 'team/fanout-1-opencode', baseBranch: 'main',
          status: 'active', changed: true, changedFiles: 2, totalAdded: 64, totalRemoved: 18, files: [],
          patch: 'diff --git a/src/table.tsx b/src/table.tsx\n@@ -12,6 +12,24 @@\n+const visibleRows = useVirtualRows(rows, viewportHeight);\n',
        },
        metrics: { verifyStatus: 'passed', changedFiles: 2, totalAdded: 64, totalRemoved: 18, tokens: 11200, costUsd: 0.0021, durationMs: 14200, summary: '采用固定行高虚拟窗口 + IntersectionObserver，60fps 稳定渲染 5000 行。' },
      },
      {
        task: { ...teamStore.getTeamTask(f2.id), fanoutGroupId, fanoutLabel: 'Codex · GPT-5.3 Codex' },
        bot: { id: codexBot.id, name: codexBot.name, avatarId: codexBot.avatarId, engineId: codexBot.engineId, engineModel: codexBot.engineModel },
        diff: {
          taskId: f2.id, worktreeId: 'wt-2', branchName: 'team/fanout-1-codex', baseBranch: 'main',
          status: 'active', changed: true, changedFiles: 3, totalAdded: 118, totalRemoved: 31, files: [],
          patch: 'diff --git a/src/table.tsx b/src/table.tsx\n@@ -12,6 +12,30 @@\n+const measureCache = new Map<number, number>();\n',
        },
        metrics: { verifyStatus: 'passed', changedFiles: 3, totalAdded: 118, totalRemoved: 31, tokens: 19840, costUsd: 0.042, durationMs: 26800, summary: '支持动态行高缓存测量与列宽拖拽，同时补全 8 条单测。' },
      },
    ],
  }));
  await page.exposeBinding('__qa_teamListTaskRuns', () => [
    {
      id: 'run-demo-1',
      taskId: t1.id,
      runNo: 1,
      trigger: 'dispatch',
      botId: opencodeBot.id,
      engineId: opencodeBot.engineId,
      conversationId: '',
      status: 'completed',
      baseTree: 'HEAD',
      endTree: 'HEAD',
      addedLines: 42,
      removedLines: 9,
      changedFiles: 2,
      tokens: 13317,
      costUsd: 0.0025,
      durationMs: 12400,
      summary: '已完成 Worktree 软链投影与 .git/info/exclude 隐藏，并通过全量测试。',
      error: '',
      verifyResult: {},
      startedAt: Date.now() - 20_000,
      finishedAt: Date.now() - 7_600,
    },
  ]);
  await page.exposeBinding('__qa_teamInspectTaskDiff', (_, taskId) => ({
    taskId,
    worktreeId: 'wt-1',
    branchName: 'team/task-1-skill-overlay',
    baseBranch: 'main',
    status: 'active',
    changed: true,
    changedFiles: 2,
    totalAdded: 42,
    totalRemoved: 9,
    files: [
      { path: 'electron/main/domains/team/engines/capability-overlay.cjs', status: 'modified', added: 28, removed: 6, binary: false },
      { path: 'tests/electron/team-engines.test.cjs', status: 'modified', added: 14, removed: 3, binary: false },
    ],
    patch: [
      'diff --git a/electron/main/domains/team/engines/capability-overlay.cjs b/electron/main/domains/team/engines/capability-overlay.cjs',
      '--- a/electron/main/domains/team/engines/capability-overlay.cjs',
      '+++ b/electron/main/domains/team/engines/capability-overlay.cjs',
      '@@ -42,6 +42,10 @@ function ensureExcludeEntries(worktreePath, entries) {',
      '   const current = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, "utf8") : "";',
      '+  const markerStart = "# >>> pi-studio-overlay";',
      '+  const markerEnd = "# <<< pi-studio-overlay";',
      '+  const block = [markerStart, ...entries, markerEnd].join("\\n");',
      '   fs.writeFileSync(excludeFile, `${current.trimEnd()}\\n${block}\\n`, "utf8");',
      ' }',
      'diff --git a/tests/electron/team-engines.test.cjs b/tests/electron/team-engines.test.cjs',
      '--- a/tests/electron/team-engines.test.cjs',
      '+++ b/tests/electron/team-engines.test.cjs',
      '@@ -88,4 +88,8 @@ test("capability overlay projects Worktree skill symlinks invisibly", () => {',
      '+  const status = execFileSync("git", ["status", "--short"], { cwd: worktreePath, encoding: "utf8" });',
      '+  assert.equal(status.trim(), "");',
      ' });',
    ].join('\n'),
  }));
  teamStore.saveTeamBotTemplate({
    name: 'OpenCode 全栈模板',
    title: '端到端开发与单测闭环',
    category: 'engineering',
    avatarId: 'bot-mint-cube',
    roleKind: 'worker',
    engineId: 'opencode',
    engineModel: 'opencode-go/deepseek-v4.1-flash',
    enginePermissionMode: 'full_auto',
    defaultIsolation: 'worktree',
    tags: ['OpenCode', 'Worktree 隔离'],
    description: '从已有成员沉淀的全栈研发蓝图，可直接一键复用创建新成员。',
    instructions: '先查清上下文再改代码，完成后补齐自动测试并汇报结果。',
  });

  await page.exposeBinding('__qa_teamListBotTemplates', () => teamStore.listTeamBotTemplates());
  await page.exposeBinding('__qa_teamSaveBotTemplate', (_, input) => teamStore.saveTeamBotTemplate(input));
  await page.exposeBinding('__qa_teamDeleteBotTemplate', (_, id) => teamStore.deleteTeamBotTemplate(id));
  await page.exposeBinding('__qa_teamWorktreeSetupStatus', () => ({
    exists: true,
    trusted: true,
    hasCommands: true,
    contentHash: 'abc123',
    config: { copyFiles: ['.env.local'], setupCommand: 'pnpm install --offline', verifyCommand: 'pnpm test', devCommand: 'pnpm dev', teardownCommand: '' },
    parseError: '',
  }));
  await page.exposeBinding('__qa_reviewListAnnotations', () => [
    {
      id: 'ann-demo-1',
      scopeKind: 'team_task',
      scopeId: t1.id,
      targetKind: 'diff_line',
      filePath: 'electron/main/domains/team/engines/capability-overlay.cjs',
      side: 'right',
      startLine: 45,
      endLine: 47,
      codeSnippet: 'const block = [markerStart, ...entries, markerEnd].join("\\n");',
      domSelector: '',
      attachmentPath: '',
      authorType: 'human',
      authorId: 'user',
      severity: 'suggestion',
      body: '建议在写入前去重已存在的同区块 marker，防止重入时产生重复段落。',
      status: 'draft',
      roundNo: 1,
      createdAt: Date.now() - 5000,
      updatedAt: Date.now() - 5000,
    },
  ]);

  await page.addInitScript({ content: `(${installConversationFixture})();(${installTeamWorkbenchBridge})();` });
  await page.goto(server.origin);

  const nav = (name) => page.getByRole('navigation', { name, exact: true });
  await nav('主导航').getByRole('button', { name: '团队', exact: true }).click();
  await page.getByRole('heading', { name: '指挥台', exact: true }).waitFor();
  await capture('01-inbox', 'dark');
  await capture('01-inbox', 'light');

  await nav('团队菜单').getByRole('button', { name: '协作看板', exact: true }).click();
  await page.getByRole('heading', { name: '协作看板', exact: true }).waitFor();
  await capture('02-board-kanban', 'dark');
  await capture('02-board-kanban', 'light');

  await page.getByRole('tab', { name: '方案竞速', exact: true }).click();
  await page.getByText('OpenCode · DeepSeek V4.1 Flash').waitFor();
  await capture('03-board-fanout', 'dark');
  await capture('03-board-fanout', 'light');

  await page.getByRole('tab', { name: 'DAG 拓扑', exact: true }).click();
  await page.locator('.team-dag-canvas').waitFor();
  await page.waitForTimeout(300);
  await capture('07-board-dag', 'dark');
  await capture('07-board-dag', 'light');

  await page.getByRole('tab', { name: '看板', exact: true }).click();
  await page.getByText('实现异构 CLI Worktree Skill 软链投影与自动清理').click();
  await page.getByRole('dialog', { name: /任务 #1 详情/ }).waitFor();
  await capture('08-task-drawer', 'dark');
  await capture('08-task-drawer', 'light');
  await page.getByRole('tab', { name: '概览与配置', exact: true }).click();
  await capture('08b-task-drawer-overview', 'dark');
  await capture('08b-task-drawer-overview', 'light');

  await page.getByRole('button', { name: '沉浸式审阅台', exact: true }).click();
  await page.getByRole('region', { name: /任务 #1 沉浸式审阅台/ }).waitFor();
  await capture('09-task-workbench', 'dark');
  await capture('09-task-workbench', 'light');
  await page.getByRole('button', { name: '返回看板', exact: true }).click();

  await nav('团队菜单').getByRole('button', { name: 'AI 成员', exact: true }).click();
  await page.getByRole('heading', { name: 'AI 成员', exact: true }).waitFor();
  await capture('04-members', 'dark');
  await capture('04-members', 'light');

  await page.locator('.tm-char-card').first().click();
  await page.getByRole('dialog', { name: /AI 成员详情/ }).waitFor();
  await capture('04b-member-drawer', 'dark');
  await capture('04b-member-drawer', 'light');
  await page.getByRole('button', { name: '关闭详情抽屉', exact: true }).click();

  await page.getByRole('button', { name: '新建 AI 成员', exact: true }).click();
  const botModal = page.getByRole('dialog', { name: '新建 AI 成员', exact: true });
  await botModal.waitFor();
  await capture('05-bot-editor', 'dark');
  await botModal.locator('.team-avatar-grid').scrollIntoViewIfNeeded();
  await capture('05b-bot-avatars', 'dark');
  await page.getByRole('button', { name: '取消', exact: true }).click();

  await nav('团队菜单').getByRole('button', { name: '模板库', exact: true }).click();
  await page.getByRole('heading', { name: '模板库', exact: true }).waitFor();
  await capture('06-templates', 'dark');
  await capture('06-templates', 'light');

  await page.locator('.tm-char-card').first().click();
  await page.getByRole('dialog', { name: /模板详情/ }).waitFor();
  await capture('06b-template-drawer', 'dark');
  await capture('06b-template-drawer', 'light');
  await page.getByRole('button', { name: '关闭模板详情', exact: true }).click();

  await nav('团队菜单').locator('.workspace-row').first().click();
  const roomRow = nav('团队菜单').getByRole('button', { name: '核心研发频道', exact: true });
  if (await roomRow.isVisible().catch(() => false)) {
    await roomRow.click();
  }
  await page.getByRole('region', { name: '核心研发频道', exact: true }).waitFor();
  await capture('10-project-room', 'dark');
  await capture('10-project-room', 'light');

  await nav('团队菜单').locator('.workspace-row').nth(1).click();
  await page.getByRole('heading', { name: '暂无群聊', exact: true }).waitFor();
  await capture('10b-empty-room', 'dark');
  await capture('10b-empty-room', 'light');

  assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('\n')}`);
} finally {
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ checks, errors }, null, 2));
  await browser?.close();
  await server?.close();
  studio.closeStudioDatabase();
  await rm(profile, { recursive: true, force: true });
}
console.log(JSON.stringify({ ok: true, count: checks.length, output }, null, 2));
