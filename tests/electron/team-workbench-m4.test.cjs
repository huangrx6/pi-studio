const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  consumeDraftAnnotations,
  createFanoutBatch,
  createTeamTask,
  deleteReviewAnnotation,
  dispatchTeamTask,
  getTeamTask,
  inspectFanoutGroup,
  listFanoutGroups,
  listRoomMessages,
  postEscalation,
  proposeDagPlan,
  saveTeamBot,
  saveVisualAnnotation,
  selectFanoutWinner,
  setTeamTaskExecutorForTest,
  stopTeamTask,
  teamCreateRoom,
  waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');
const { createRpcRouter } = require('../../electron/main/domains/remote-control/rpc-router.cjs');

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-m4-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'project-m4');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });

  const prevDb = process.env.PI_STUDIO_DB;
  const prevUserData = process.env.PI_STUDIO_USER_DATA;
  process.env.PI_STUDIO_DB = path.join(userData, 'pi-studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = userData;

  if (withGit) {
    gitSync(repo, ['init', '-b', 'main']);
    gitSync(repo, ['config', 'user.name', 'Test User']);
    gitSync(repo, ['config', 'user.email', 'test@example.com']);
    fs.writeFileSync(path.join(repo, 'algo.js'), 'export const strategy = "baseline";\n', 'utf8');
    gitSync(repo, ['add', 'algo.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'project-m4' });

  t.after(async () => {
    setTeamTaskExecutorForTest(null);
    await waitForTeamExecutionsForTest();
    closeStudioDatabase();
    if (prevDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = prevDb;
    if (prevUserData === undefined) delete process.env.PI_STUDIO_USER_DATA;
    else process.env.PI_STUDIO_USER_DATA = prevUserData;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  return { dir, userData, repo, studio };
}

test('Fan-Out Best-of-N runs parallel isolated variants, compares diffs/metrics, merges winner, and discards losers', async (t) => {
  const { repo } = createFixture(t);
  const botA = saveTeamBot({ name: 'Claude 架构师', engineId: 'claude-code', engineModel: 'claude-opus-4-6', defaultIsolation: 'worktree' });
  const botB = saveTeamBot({ name: 'OpenCode 极速版', engineId: 'opencode', engineModel: 'opencode-go/deepseek-v4.1-flash', defaultIsolation: 'worktree' });
  const room = teamCreateRoom(repo, '方案竞速频道');

  setTeamTaskExecutorForTest(async ({ task, bot, worktreeInfo }) => {
    const impl = bot.id === botA.id ? 'claude-clean' : 'deepseek-fast';
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'algo.js'), `export const strategy = "${impl}";\n`, 'utf8');
    return {
      summary: `${task.fanoutLabel} 实现完成 (${impl})`,
      tokens: bot.id === botA.id ? 2400 : 1200,
      costUsd: bot.id === botA.id ? 0.012 : 0.002,
    };
  });

  const batch = createFanoutBatch(
    repo,
    {
      title: '优化缓存淘汰策略',
      description: '实现更高效的策略',
      roomId: room.id,
      variants: [
        { botId: botA.id, label: '方案 A · Claude' },
        { botId: botB.id, label: '方案 B · DeepSeek' },
      ],
      autoDispatch: true,
    },
    { dispatchTask: dispatchTeamTask },
  );

  assert.equal(batch.tasks.length, 2);
  await waitForTeamExecutionsForTest();

  const groups = listFanoutGroups(repo);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].readyCount, 2);

  const comparison = await inspectFanoutGroup(batch.fanoutGroupId);
  assert.equal(comparison.variants.length, 2);
  assert.equal(comparison.variants[0].diff.changed, true);
  assert.equal(comparison.variants[1].diff.changed, true);
  assert.equal(comparison.variants[0].bot.engineId, 'claude-code');
  assert.equal(comparison.variants[1].bot.engineId, 'opencode');

  // Pick variant B (DeepSeek) as winner -> merges to main and discards variant A's worktree.
  const winnerId = batch.tasks[1].id;
  const loserId = batch.tasks[0].id;
  const res = await selectFanoutWinner(
    batch.fanoutGroupId,
    winnerId,
    { deliverMode: 'merge', discardLosers: true },
    { stopTask: stopTeamTask },
  );

  assert.equal(res.ok, true);
  assert.equal(res.winnerTask.status, 'done');
  assert.deepEqual(res.discardedIds, [loserId]);
  assert.equal(getTeamTask(loserId).status, 'cancelled');
  assert.match(fs.readFileSync(path.join(repo, 'algo.js'), 'utf8'), /deepseek-fast/);
  assert.ok(listRoomMessages(room.id).some((m) => m.messageKind === 'merge_receipt'));
});

test('visual/browser annotations persist managed screenshots safely, package into Markdown prompt, and clean up on delete', (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const task = createTeamTask(repo, { title: '修复弹窗按钮对齐' });

  const annot = saveVisualAnnotation({
    scopeKind: 'team_task',
    scopeId: task.id,
    domSelector: 'button.checkout-submit[data-primary="true"]',
    codeSnippet: '<button class="checkout-submit">提交订单</button>',
    imageDataUrl: TINY_PNG_DATA_URL,
    severity: 'must_fix',
    body: '按钮右侧边距偏小，请与表单输入框右对齐',
  });

  assert.equal(annot.targetKind, 'browser_element');
  assert.ok(annot.attachmentPath.endsWith('.png'));
  assert.equal(fs.existsSync(annot.attachmentPath), true);

  const batch = consumeDraftAnnotations('team_task', task.id);
  assert.equal(batch.count, 1);
  assert.match(batch.prompt, /button\.checkout-submit/);
  assert.match(batch.prompt, /标注截图/);

  const savedPath = annot.attachmentPath;
  deleteReviewAnnotation(annot.id);
  assert.equal(fs.existsSync(savedPath), false);
});

test('remote control RPC exposes team.attention, team.replyEscalation, team.approveDag, and team.stopTask with scope enforcement', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '移动端协作员', engineId: 'pi-studio', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '移动审批频道');
  const task = createTeamTask(repo, { title: '数据库迁移方案', assigneeBotId: bot.id, roomId: room.id });

  const esc = postEscalation({
    taskId: task.id,
    roomId: room.id,
    botId: bot.id,
    question: '是否保留旧列兼容一版？',
    options: ['保留一版', '直接删除'],
  });
  const dagMsg = proposeDagPlan({
    roomId: room.id,
    botId: bot.id,
    summary: '远程审批计划',
    nodes: [{ key: 'n1', title: '执行脚本', assigneeBotId: bot.id }],
  });

  const devices = new Map([
    ['dev-read', { id: 'dev-read', name: 'iPhone ReadOnly', status: 'active', scopes: ['read'] }],
    ['dev-approve', { id: 'dev-approve', name: 'iPhone Owner', status: 'active', scopes: ['read', 'write', 'approve'] }],
  ]);
  const audits = [];
  const router = createRpcRouter({
    store: {
      getDevice: (id) => devices.get(id) || null,
      appendAudit: (event, deviceId, detail) => audits.push({ event, deviceId, detail }),
      getIdempotentResult: () => null,
      saveIdempotentResult: () => {},
      getSettings: () => ({ autoKeepAwake: false }),
    },
    conversations: {},
  });

  // 1. Read-only device can read team.attention, but is denied team.replyEscalation.
  const attRes = await router.handleRequest({
    deviceId: 'dev-read',
    req: { t: 'req', id: '1', method: 'team.attention', params: { cwd: repo } },
  });
  assert.equal(attRes.ok, true);
  assert.equal(attRes.result.counts.needsDecision, 2);
  assert.equal(attRes.result.escalations.length, 1);
  assert.equal(attRes.result.planApprovals.length, 1);

  const deniedRes = await router.handleRequest({
    deviceId: 'dev-read',
    req: {
      t: 'req',
      id: '2',
      method: 'team.replyEscalation',
      params: { messageId: esc.message.id, reply: '保留一版' },
    },
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.error.code, 'scope_denied');

  // 2. Owner device with approve scope can reply escalation, approve DAG, and stop task.
  setTeamTaskExecutorForTest(async () => ({ summary: '移动端批准后已完成' }));
  const replyRes = await router.handleRequest({
    deviceId: 'dev-approve',
    req: {
      t: 'req',
      id: '3',
      method: 'team.replyEscalation',
      params: { messageId: esc.message.id, reply: '保留一版', resume: true },
    },
  });
  assert.equal(replyRes.ok, true);

  const dagRes = await router.handleRequest({
    deviceId: 'dev-approve',
    req: {
      t: 'req',
      id: '4',
      method: 'team.approveDag',
      params: { messageId: dagMsg.id, autoDispatch: false },
    },
  });
  assert.equal(dagRes.ok, true);
  assert.equal(dagRes.result.createdCount, 1);

  const stopRes = await router.handleRequest({
    deviceId: 'dev-approve',
    req: {
      t: 'req',
      id: '5',
      method: 'team.stopTask',
      params: { taskId: task.id },
    },
  });
  assert.equal(stopRes.ok, true);
  await waitForTeamExecutionsForTest();

  assert.ok(audits.some((a) => a.event === 'team.escalation_replied'));
  assert.ok(audits.some((a) => a.event === 'team.dag_approved'));
  assert.ok(audits.some((a) => a.event === 'team.task_stopped'));
});
