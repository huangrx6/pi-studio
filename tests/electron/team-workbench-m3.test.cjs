const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  MAX_AUTO_REVIEW_ROUNDS,
  MAX_PEER_MESSAGES_PER_TASK,
  approveDagPlan,
  createStudioTeamExtension,
  createTeamTask,
  dispatchTeamTask,
  getTeamAttentionSnapshot,
  getTeamTask,
  listReviewAnnotations,
  listRoomMessages,
  listRoomTasksWithProgress,
  onTeamStateChanged,
  postEscalation,
  postPeerMessage,
  promoteMessageToTask,
  proposeDagPlan,
  readTeamTaskTranscript,
  replyEscalationMessage,
  saveTeamBot,
  saveTeamSettings,
  sendHumanRoomMessage,
  setAutoReviewerForTest,
  setTeamTaskExecutorForTest,
  steerTeamTask,
  teamCreateRoom,
  teamSetRoomBots,
  triggerRoomChatReplies,
  updateTeamTask,
  waitForTeamExecutionsForTest,
} = require('../../electron/main/domains/team/index.cjs');

function gitSync(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}

function createFixture(t, { withGit = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-team-m3-'));
  const userData = path.join(dir, 'user-data');
  const repo = path.join(dir, 'project-m3');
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
    fs.writeFileSync(path.join(repo, 'app.js'), 'export const value = 1;\n', 'utf8');
    gitSync(repo, ['add', 'app.js']);
    gitSync(repo, ['commit', '-m', 'init']);
  }

  const studio = getStudioDatabase();
  studio.upsertWorkspace({ cwd: repo, name: 'project-m3' });

  t.after(async () => {
    setTeamTaskExecutorForTest(null);
    setAutoReviewerForTest(null);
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

test('builtin:studio-team tools work inside bound team conversations and reject unbound conversations', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const lead = saveTeamBot({ name: '架构师', roleKind: 'lead' });
  const fe = saveTeamBot({ name: '前端专家', roleKind: 'worker' });
  const room = teamCreateRoom(repo, '核心研发频道');
  teamSetRoomBots(repo, room.id, [lead.id, fe.id]);

  const task = createTeamTask(repo, {
    title: '设计结算模块方案',
    description: '先梳理接口，再拆解子任务。',
    acceptanceCriteria: '提供清晰 DAG 计划',
    assigneeBotId: lead.id,
    roomId: room.id,
  });
  updateTeamTask(task.id, { conversationId: 'conv-team-1' });

  const ext = createStudioTeamExtension({
    defineExtension: (def) => def,
    defineTool: (tool) => tool,
  });
  const byName = new Map(ext.tools.map((tool) => [tool.name, tool]));
  assert.equal(ext.tools.length, 6);

  // Unbound conversation must be rejected.
  await assert.rejects(
    () => byName.get('team_read_context').execute({}, { conversationId: 'conv-unbound' }),
    /未绑定多智能体团队任务/,
  );

  // Bound conversation reads context, posts update, messages peer, proposes DAG, submits review notes, and escalates.
  const ctxRes = await byName.get('team_read_context').execute({}, { conversationId: 'conv-team-1' });
  assert.equal(ctxRes.details.task.id, task.id);
  assert.equal(ctxRes.details.bot.id, lead.id);

  const updRes = await byName.get('team_post_update').execute(
    { message: '已完成接口盘点' },
    { conversationId: 'conv-team-1' },
  );
  assert.ok(updRes.details.messageId);

  const peerRes = await byName.get('team_message_peer').execute(
    { targetBotId: '前端专家', message: '结算 DTO 字段为 totalCents' },
    { conversationId: 'conv-team-1' },
  );
  assert.ok(peerRes.details.messageId);

  const dagRes = await byName.get('team_propose_dag').execute(
    {
      summary: '拆分为 2 步并行与串行任务',
      nodes: [
        { key: 'api', title: '定义结算 DTO', assigneeName: '架构师' },
        { key: 'ui', title: '实现前端结算页', assigneeName: '前端专家', dependsOnKeys: ['api'] },
      ],
    },
    { conversationId: 'conv-team-1' },
  );
  assert.equal(dagRes.details.nodeCount, 2);

  const revRes = await byName.get('team_submit_review_notes').execute(
    {
      notes: [
        { filePath: 'src/checkout.ts', startLine: 12, endLine: 15, severity: 'must_fix', body: '缺少零金额边界判断' },
      ],
    },
    { conversationId: 'conv-team-1' },
  );
  assert.equal(revRes.details.count, 1);
  assert.equal(listReviewAnnotations('team_task', task.id).length, 1);

  const escRes = await byName.get('team_ask_human').execute(
    { question: '优惠券是否允许与满减叠加？', options: ['允许叠加', '取最大优惠'] },
    { conversationId: 'conv-team-1' },
  );
  assert.ok(escRes.details.messageId);
  assert.equal(getTeamTask(task.id).status, 'blocked');

  const messages = listRoomMessages(room.id);
  assert.equal(messages.filter((m) => m.messageKind === 'peer_handoff').length, 1);
  assert.equal(messages.filter((m) => m.messageKind === 'plan_approval').length, 1);
  assert.equal(messages.filter((m) => m.messageKind === 'escalation').length, 1);
});

test('waiting tasks keep their dispatch intent and unresolved room decisions', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '实现成员' });
  const room = teamCreateRoom(repo, '审批与排队');
  teamSetRoomBots(repo, room.id, [bot.id]);
  const blocker = createTeamTask(repo, { title: '先确认需求', assigneeBotId: bot.id, roomId: room.id });
  postEscalation({ taskId: blocker.id, roomId: room.id, botId: bot.id, question: '是否继续？' });
  const queued = createTeamTask(repo, {
    title: '再执行变更', assigneeBotId: bot.id, roomId: room.id, dependsOnIds: [blocker.id],
  });
  dispatchTeamTask(queued.id, { extraNote: '原始指令' });
  await assert.rejects(steerTeamTask(queued.id, '覆盖指令'), /排队/);
  await assert.rejects(steerTeamTask(queued.id, '迟到的实时指令', 'finished-run'), /这轮执行已经结束/);
  assert.equal(getTeamTask(queued.id).status, 'queued');
  assert.equal((await readTeamTaskTranscript(queued.id)).canSteer, false);
  await assert.rejects(steerTeamTask(blocker.id, '绕过群聊决定'), /群聊/);
  assert.equal((await readTeamTaskTranscript(blocker.id)).pendingRoomDecision, true);
  assert.equal(getTeamTask(blocker.id).status, 'blocked');
});

test('peer messaging enforces anti-loop circuit breaker and escalation reply resumes task', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const botA = saveTeamBot({ name: '后端工程师', defaultIsolation: 'workspace' });
  const botB = saveTeamBot({ name: '前端工程师', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '联调频道');
  const task = createTeamTask(repo, { title: '联调鉴权协议', assigneeBotId: botA.id, roomId: room.id });

  for (let i = 1; i <= MAX_PEER_MESSAGES_PER_TASK; i += 1) {
    const r = postPeerMessage({
      taskId: task.id,
      roomId: room.id,
      fromBotId: botA.id,
      toBotId: botB.id,
      content: `对齐第 ${i} 轮`,
    });
    assert.equal(r.ok, true);
    assert.equal(r.circuitBroken, false);
  }

  // Next message trips circuit breaker.
  const tripped = postPeerMessage({
    taskId: task.id,
    roomId: room.id,
    fromBotId: botA.id,
    toBotId: botB.id,
    content: '第 7 轮继续争论',
  });
  assert.equal(tripped.ok, false);
  assert.equal(tripped.circuitBroken, true);
  assert.ok(tripped.escalation?.id);
  assert.equal(getTeamTask(task.id).status, 'blocked');

  const receivedNotes = [];
  setTeamTaskExecutorForTest(async ({ prompt }) => {
    receivedNotes.push(prompt);
    return { summary: '已按人工拍板完成' };
  });

  const replied = replyEscalationMessage(
    tripped.escalation.id,
    { reply: '统一采用 JWT Bearer Token', resume: true },
    { dispatchTask: dispatchTeamTask },
  );
  assert.equal(replied.escalation.resolved, true);
  await waitForTeamExecutionsForTest();

  assert.equal(receivedNotes.length, 1);
  assert.match(receivedNotes[0], /JWT Bearer Token/);
  assert.equal(getTeamTask(task.id).status, 'in_review');
});

test('a decision received during the original run resumes once after it releases the task', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '执行成员', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '决策频道');
  const task = createTeamTask(repo, { title: '等待决策', assigneeBotId: bot.id, roomId: room.id });
  const prompts = [];
  const original = Promise.withResolvers();
  const asked = Promise.withResolvers();
  setTeamTaskExecutorForTest(async ({ prompt }) => {
    prompts.push(prompt);
    if (prompts.length === 1) {
      asked.resolve(postEscalation({ taskId: task.id, question: '使用哪种规则？' }).message);
      await original.promise;
    }
    return { summary: '执行结束' };
  });

  dispatchTeamTask(task.id);
  const message = await asked.promise;
  try {
    const decision = replyEscalationMessage(message.id, { reply: '使用原始精度' }, { dispatchTask: dispatchTeamTask });
    assert.equal(decision.escalation.payload.resumeState, 'waiting');
    assert.equal(decision.escalation.resolved, false);
    assert.equal(prompts.length, 1);
  } finally {
    original.resolve();
  }
  await waitForTeamExecutionsForTest();

  const messages = listRoomMessages(room.id);
  assert.equal(messages.find((item) => item.id === message.id).resolved, true);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /使用原始精度/);
  assert.equal(messages.filter((item) => item.payload?.replyToMessageId === message.id).length, 1);
  assert.equal(getTeamTask(task.id).status, 'in_review');
});

test('an empty room never dispatches work to a member from another room', (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '其他房间的成员' });
  const room = teamCreateRoom(repo, '空房间');
  const otherRoom = teamCreateRoom(repo, '另一间群聊');
  teamSetRoomBots(repo, otherRoom.id, [bot.id]);
  const dispatchTask = () => assert.fail('Unexpected dispatch');
  assert.throws(() => sendHumanRoomMessage(room.id, { content: '/task 调研接口' }, { dispatchTask }), /邀请/);
  assert.throws(() => sendHumanRoomMessage(room.id, {
    content: '请调研接口',
    mentionBotIds: [bot.id],
  }), /离开群聊/);
  assert.deepEqual(listRoomMessages(room.id), []);
});

test('proposeDagPlan rejects cycles and approveDagPlan creates tasks, wires dependencies, and auto-dispatches', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '全栈开发', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '迭代规划');
  teamSetRoomBots(repo, room.id, [bot.id]);

  // Cyclic DAG must throw.
  assert.throws(
    () => proposeDagPlan({
      roomId: room.id,
      botId: bot.id,
      summary: '非法环图',
      nodes: [
        { key: 'a', title: '步骤 A', dependsOnKeys: ['b'] },
        { key: 'b', title: '步骤 B', dependsOnKeys: ['a'] },
      ],
    }),
    /循环依赖/,
  );

  const proposal = proposeDagPlan({
    roomId: room.id,
    botId: bot.id,
    summary: '两阶段计划',
    nodes: [
      { key: 'step1', title: '搭建数据表', assigneeBotId: bot.id },
      { key: 'step2', title: '编写接口', assigneeBotId: bot.id, dependsOnKeys: ['step1'] },
    ],
  });

  const executed = [];
  setTeamTaskExecutorForTest(async ({ task }) => {
    executed.push(task.title);
    return { summary: `${task.title} 完成` };
  });

  const approved = approveDagPlan(proposal.id, { autoDispatch: true }, { dispatchTask: dispatchTeamTask });
  assert.equal(approved.message.resolved, true);
  assert.equal(approved.tasks.length, 2);

  await waitForTeamExecutionsForTest();
  // Only root task executed while downstream stays queued waiting for step1=done.
  assert.deepEqual(executed, ['搭建数据表']);
  const step1 = approved.tasks.find((item) => item.title === '搭建数据表');
  const step2 = approved.tasks.find((item) => item.title === '编写接口');
  assert.equal(getTeamTask(step1.id).status, 'in_review');
  assert.equal(getTeamTask(step2.id).status, 'queued');

  // Marking step1 done and pumping via update unlocks step2.
  updateTeamTask(step1.id, { status: 'done' });
  dispatchTeamTask(step2.id);
  await waitForTeamExecutionsForTest();
  assert.deepEqual(executed, ['搭建数据表', '编写接口']);

  // Also test sendHumanRoomMessage (/task) & promoteMessageToTask.
  const sent = sendHumanRoomMessage(
    room.id,
    { content: '/task @全栈开发 补全错误处理文档' },
    { dispatchTask: dispatchTeamTask },
  );
  assert.equal(sent.createdTasks.length, 1);
  await waitForTeamExecutionsForTest();

  const chatMsg = sendHumanRoomMessage(room.id, { content: '记得检查 Safari 兼容样式' }).message;
  const promoted = promoteMessageToTask(chatMsg.id);
  assert.match(promoted.task.title, /Safari/);
});

test('DAG approval rolls back partial creation and repeated approval returns the same receipt', (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const room = teamCreateRoom(repo, '审批验证');
  const proposal = proposeDagPlan({
    roomId: room.id,
    nodes: [
      { key: 'first', title: '第一步' },
      { key: 'second', title: '第二步', dependsOnKeys: ['first'] },
    ],
  });
  const { db } = getStudioDatabase();
  db.exec(`
    CREATE TEMP TRIGGER fail_second_task BEFORE INSERT ON team_board_tasks
    WHEN NEW.title = '第二步' BEGIN SELECT RAISE(ABORT, 'second insert failed'); END
  `);
  assert.throws(() => approveDagPlan(proposal.id), /second insert failed/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM team_board_tasks WHERE room_id = ?').get(room.id).count, 0);
  assert.deepEqual(listRoomMessages(room.id), [proposal]);
  db.exec('DROP TRIGGER fail_second_task');

  const first = approveDagPlan(proposal.id, { autoDispatch: false });
  const retry = approveDagPlan(proposal.id, { autoDispatch: false });
  assert.deepEqual(retry, first);
  assert.deepEqual(first.tasks[1].dependsOnIds, [first.tasks[0].id]);
  assert.equal(listRoomMessages(room.id).length, 2);
});

test('planning tasks require a proposal from their own run and remain paused until approval', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '规划成员', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '规划频道');
  const task = createTeamTask(repo, {
    title: '拆解需求',
    roomId: room.id,
    assigneeBotId: bot.id,
    requirePlanApproval: true,
  });
  setTeamTaskExecutorForTest(async () => ({ summary: '只返回文本' }));
  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getTeamTask(task.id).status, 'blocked');
  assert.match(getTeamTask(task.id).lastError, /未提交审批计划/);

  let proposal;
  setTeamTaskExecutorForTest(async () => {
    const input = {
      roomId: room.id,
      taskId: task.id,
      botId: bot.id,
      nodes: [{ key: 'step', title: '第一步', assigneeBotId: bot.id }],
    };
    proposal = proposeDagPlan(input);
    assert.equal(proposeDagPlan({ ...input, summary: '更新后的计划' }).id, proposal.id);
    return { summary: '已提交计划' };
  });
  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getTeamTask(task.id).status, 'blocked');
  assert.equal(getTeamTask(task.id).reviewVerdict, '');
  assert.equal(getTeamAttentionSnapshot(repo).planApprovals.length, 1);
  assert.equal(getTeamAttentionSnapshot(repo).blockedTasks.length, 0);
  saveTeamSettings({ autoDispatchDag: false });
  const approved = approveDagPlan(proposal.id, {}, { dispatchTask: dispatchTeamTask });
  assert.equal(getTeamTask(task.id).status, 'done');
  assert.equal(approved.tasks[0].parentTaskId, task.id);
  assert.equal(approved.tasks[0].status, 'backlog');
});

test('independent Auto-Review Squad loops up to MAX_AUTO_REVIEW_ROUNDS and posts review_ready card', async (t) => {
  const { repo } = createFixture(t);
  const devBot = saveTeamBot({ name: '主力开发', roleKind: 'worker', defaultIsolation: 'worktree' });
  const reviewerBot = saveTeamBot({ name: '严苛审阅官', roleKind: 'reviewer' });
  const room = teamCreateRoom(repo, '质量门禁频道');

  const task = createTeamTask(repo, {
    title: '实现支付重试器',
    assigneeBotId: devBot.id,
    reviewerBotId: reviewerBot.id,
    roomId: room.id,
  });

  let devRuns = 0;
  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    devRuns += 1;
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), `export const value = ${devRuns + 1};\n`, 'utf8');
    return { summary: `第 ${devRuns} 轮实现完成`, tokens: 500, costUsd: 0.01 };
  });

  let reviewRounds = 0;
  setAutoReviewerForTest(async () => {
    reviewRounds += 1;
    // Always return a must_fix to verify the MAX_AUTO_REVIEW_ROUNDS cap prevents infinite loops.
    return {
      verdict: 'changes_requested',
      notes: [
        {
          filePath: 'app.js',
          startLine: 1,
          severity: 'must_fix',
          body: `第 ${reviewRounds} 轮仍需补齐退避抖动`,
        },
      ],
    };
  });

  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();

  // Initial run + MAX_AUTO_REVIEW_ROUNDS fix runs.
  assert.equal(devRuns, 1 + MAX_AUTO_REVIEW_ROUNDS);
  assert.equal(reviewRounds, 1 + MAX_AUTO_REVIEW_ROUNDS);

  const finalTask = getTeamTask(task.id);
  assert.equal(finalTask.status, 'in_review');

  const reviewerNotes = listReviewAnnotations('team_task', task.id).filter((a) => a.authorType === 'reviewer_bot');
  assert.ok(reviewerNotes.length >= 1);

  const roomMsgs = listRoomMessages(room.id);
  assert.ok(roomMsgs.some((m) => m.messageKind === 'review_ready' && m.taskId === task.id));
});

test('budget circuit breaker blocks over-budget dispatch and attention snapshot aggregates counts accurately', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '后端开发', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '预算监控频道');

  const budgetedTask = createTeamTask(repo, {
    title: '高耗时索引重构',
    assigneeBotId: bot.id,
    roomId: room.id,
    budgetUsd: 0.05,
  });
  // Simulate already spent $0.06.
  updateTeamTask(budgetedTask.id, { totalCostUsd: 0.06 });

  assert.throws(
    () => dispatchTeamTask(budgetedTask.id),
    /预算上限/,
  );
  await waitForTeamExecutionsForTest();

  const blocked = getTeamTask(budgetedTask.id);
  assert.equal(blocked.status, 'blocked');
  assert.match(blocked.lastError, /预算上限/);

  // Create one more in_review task and one pending DAG plan.
  const reviewTask = createTeamTask(repo, { title: '待验收任务', assigneeBotId: bot.id, roomId: room.id });
  updateTeamTask(reviewTask.id, { status: 'in_review', totalCostUsd: 0.02 });
  proposeDagPlan({
    roomId: room.id,
    botId: bot.id,
    summary: '新特性计划',
    nodes: [{ key: 'k1', title: '子任务 1' }],
  });

  const snapshot = getTeamAttentionSnapshot(repo);
  assert.equal(snapshot.escalations.length, 1);
  assert.equal(snapshot.planApprovals.length, 1);
  assert.equal(snapshot.inReviewTasks.length, 1);
  assert.equal(snapshot.counts.needsDecision, 2);
  assert.equal(snapshot.counts.inReview, 1);
  assert.equal(snapshot.counts.totalBadge, 3);
  assert.equal(snapshot.totalCostUsd, 0.08);
});

test('group chat messages trigger async bot replies for both plain messages and space-containing @mentions', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const opencodeBot = saveTeamBot({
    name: 'OpenCode 全栈工程师',
    roleKind: 'worker',
    engineId: 'opencode',
    engineModel: 'opencode-go/deepseek-v4.1-flash',
  });
  const reviewerBot = saveTeamBot({
    name: 'Pi Studio 架构审阅官',
    roleKind: 'reviewer',
    engineId: 'pi-studio',
  });
  const room = teamCreateRoom(repo, '1');
  teamSetRoomBots(repo, room.id, [opencodeBot.id, reviewerBot.id]);

  const seenCalls = [];
  setTeamTaskExecutorForTest(async ({ bot, prompt, onTranscriptUpdate }) => {
    seenCalls.push({ botId: bot.id, botName: bot.name, prompt });
    if (typeof onTranscriptUpdate === 'function') {
      onTranscriptUpdate([
        { role: 'assistant', content: [{ type: 'text', text: '正在整理回复…' }] },
      ]);
    }
    return {
      status: 'completed',
      summary: '短摘要',
      tokens: 42,
      costUsd: 0.001,
      transcript: [
        { role: 'user', content: [{ type: 'text', text: prompt }] },
        { role: 'assistant', content: [{ type: 'text', text: `你好！我是 ${bot.name}，已收到你的群聊消息。` }] },
      ],
    };
  });

  // 1) Plain message without @mention routes to the first joined room member.
  sendHumanRoomMessage(
    room.id,
    { content: '你好' },
    { dispatchTask: dispatchTeamTask, triggerChatReplies: triggerRoomChatReplies },
  );
  await waitForTeamExecutionsForTest();

  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].botId, opencodeBot.id);

  // 2) Explicit @mention with space targets the exact mentioned member.
  sendHumanRoomMessage(
    room.id,
    { content: '@Pi Studio 架构审阅官 帮我看一下接口边界' },
    { dispatchTask: dispatchTeamTask, triggerChatReplies: triggerRoomChatReplies },
  );
  await waitForTeamExecutionsForTest();

  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[1].botId, reviewerBot.id);

  const msgs = listRoomMessages(room.id);
  const botReplies = msgs.filter((m) => m.senderType === 'bot');
  assert.equal(botReplies.length, 2);
  assert.equal(botReplies[0].payload.streaming, false);
  assert.match(botReplies[0].content, /OpenCode 全栈工程师/);
  assert.equal(botReplies[1].payload.streaming, false);
  assert.match(botReplies[1].content, /Pi Studio 架构审阅官/);
});

test('native task transcript includes the current generation until Durable publishes the completed message', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const task = createTeamTask(repo, { title: '实时输出' });
  updateTeamTask(task.id, { conversationId: 'test-live-generation' });
  const messages = [{ role: 'user', content: [{ type: 'text', text: '开始' }] }];
  const generation = { role: 'assistant', content: [{ type: 'thinking', thinking: '核对' }] };
  const page = t.mock.method(require('../../electron/main/runtime/conversations.cjs'), 'conversationPage',
    async () => ({ running: true, messages, generation }));
  assert.deepEqual((await readTeamTaskTranscript(task.id)).messages, [...messages, generation]);
  page.mock.mockImplementation(async () => ({ running: false, messages: [...messages, generation] }));
  assert.deepEqual((await readTeamTaskTranscript(task.id)).messages, [...messages, generation]);
});

test('room and dispatched task retain the last streamed correction when their engine times out', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const bot = saveTeamBot({ name: '流式验证员', engineId: 'codex', defaultIsolation: 'workspace' });
  const room = teamCreateRoom(repo, '流式超时');
  teamSetRoomBots(repo, room.id, [bot.id]);
  const send = (content) => sendHumanRoomMessage(room.id, { content }, { triggerChatReplies: triggerRoomChatReplies });
  setTeamTaskExecutorForTest(async () => ({ status: 'completed', engineSessionId: 'cached-session', summary: 'ready' }));
  send('准备');
  await waitForTeamExecutionsForTest();
  let attempts = 0;
  const live = [];
  const liveTask = [];
  const off = onTeamStateChanged((event) => {
    if (!event.streaming) return;
    if (event.kind === 'room') live.push(listRoomMessages(room.id).at(-1).content);
    if (event.kind === 'task') liveTask.push(listRoomTasksWithProgress(room.id).find((row) => row.id === event.id)?.preview);
  });
  t.after(off);
  setTeamTaskExecutorForTest(async ({ task, onTranscriptUpdate }) => {
    attempts++;
    if (task.ephemeral) assert.equal(task.engineSessionId, 'cached-session');
    for (const text of ['甲', '乙']) {
      onTranscriptUpdate([{ role: 'assistant', content: [
        { type: 'thinking', thinking: '准备读取' }, { type: 'thinking', thinking: 'opaque', redacted: true },
        { type: 'toolCall', id: 'r', name: 'Read', status: 'completed', output: '42' }, { type: 'text', text },
      ] }]);
    }
    throw new Error('请求超时');
  });
  send('开始');
  await waitForTeamExecutionsForTest();
  assert.equal(attempts, 1);
  const reply = listRoomMessages(room.id).at(-1);
  assert.equal(reply.content, '乙');
  assert.equal(reply.payload.thinking, '准备读取');
  assert.equal(reply.payload.toolCalls[0].output, '42');
  assert.match(reply.payload.errorMessage, /请求超时/);
  assert.equal(reply.payload.streaming, false);
  assert.deepEqual(live, ['甲', '乙']);
  live.length = 0;
  liveTask.length = 0;
  const task = createTeamTask(repo, { title: '流式验证', assigneeBotId: bot.id, roomId: room.id });
  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  assert.deepEqual(live, ['甲', '乙']);
  assert.deepEqual(liveTask, ['甲', '乙']);
  assert.equal(getTeamTask(task.id).status, 'blocked');
  const { messages } = await readTeamTaskTranscript(task.id);
  assert.equal(messages.at(-2).content.at(-1).text, '乙');
  assert.match(messages.at(-1).content[0].text, /请求超时/);
  const taskReply = listRoomMessages(room.id).at(-1);
  assert.equal(taskReply.content, '乙');
  assert.match(taskReply.payload.errorMessage, /请求超时/);
  assert.equal(taskReply.payload.streaming, false);
});

test('room chat persists thinking/toolCalls, reuses per-room engineSessionId, supports controlled bot relay, and supports room rename/delete', async (t) => {
  const { repo } = createFixture(t, { withGit: false });
  const {
    teamDeleteRoom,
    teamProject,
    teamRenameRoom,
  } = require('../../electron/main/domains/team/index.cjs');

  const botA = saveTeamBot({ name: 'OpenCode 工程师', roleKind: 'worker', engineId: 'opencode' });
  const botB = saveTeamBot({ name: 'Pi 审阅官', roleKind: 'reviewer', engineId: 'pi-studio' });
  const room = teamCreateRoom(repo, '初始频道');
  teamSetRoomBots(repo, room.id, [botA.id, botB.id]);

  // Rename room.
  const renamed = teamRenameRoom(repo, room.id, '架构讨论频道');
  assert.equal(renamed.name, '架构讨论频道');
  assert.equal(teamProject(repo).rooms.find((r) => r.id === room.id)?.name, '架构讨论频道');

  const sessionIdsSeenByBotA = [];
  let relayCount = 0;
  setTeamTaskExecutorForTest(async ({ task, bot, onTranscriptUpdate }) => {
    if (bot.id === botA.id) {
      sessionIdsSeenByBotA.push(task.engineSessionId || '');
    }
    if (typeof onTranscriptUpdate === 'function') {
      onTranscriptUpdate([
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '先核对接口边界与单测范围' },
            { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { filePath: 'src/app.js' } },
          ],
        },
      ]);
    }
    relayCount += 1;
    // First turn from Bot A @mentions Bot B to verify controlled 1-hop relay; Bot B replies without infinite loop.
    const replyText = bot.id === botA.id && relayCount === 1
      ? '我建议拆分为两个独立模块，@Pi 审阅官 你觉得边界如何？'
      : '方案合理，边界清晰。';
    return {
      status: 'completed',
      engineSessionId: bot.id === botA.id ? 'ses_opencode_room_1' : 'team-chat-pi-1',
      summary: replyText,
      tokens: 88,
      costUsd: 0.002,
      transcript: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '先核对接口边界与单测范围' },
            { type: 'toolCall', id: 'tc-1', name: 'read', arguments: { filePath: 'src/app.js' } },
            { type: 'text', text: replyText },
          ],
        },
      ],
    };
  });

  // Turn 1: Bot A replies and @mentions Bot B -> triggers controlled relay to Bot B.
  sendHumanRoomMessage(
    room.id,
    { content: '@OpenCode 工程师 评估一下重构方案' },
    { dispatchTask: dispatchTeamTask, triggerChatReplies: triggerRoomChatReplies },
  );
  await waitForTeamExecutionsForTest();

  const afterTurn1 = listRoomMessages(room.id).filter((m) => m.senderType === 'bot');
  assert.equal(afterTurn1.length, 2);
  assert.equal(afterTurn1[0].senderBotId, botA.id);
  assert.equal(afterTurn1[0].payload.thinking, '先核对接口边界与单测范围');
  assert.equal(afterTurn1[0].payload.toolCalls.length, 1);
  assert.equal(afterTurn1[0].payload.toolCalls[0].summary, 'src/app.js');
  assert.equal(afterTurn1[0].payload.engineSessionId, 'ses_opencode_room_1');
  assert.equal(afterTurn1[1].senderBotId, botB.id);

  // Turn 2: Ask Bot A again -> must reuse persisted `ses_opencode_room_1`.
  sendHumanRoomMessage(
    room.id,
    { content: '@OpenCode 工程师 继续补充测试计划' },
    { dispatchTask: dispatchTeamTask, triggerChatReplies: triggerRoomChatReplies },
  );
  await waitForTeamExecutionsForTest();
  assert.deepEqual(sessionIdsSeenByBotA, ['', 'ses_opencode_room_1']);

  // Delete room cleans messages & room record while keeping board tasks intact.
  const linkedTask = createTeamTask(repo, { title: '保留的看板任务', roomId: room.id, assigneeBotId: botA.id });
  const delRes = teamDeleteRoom(repo, room.id);
  assert.equal(delRes.ok, true);
  assert.equal(teamProject(repo).rooms.some((r) => r.id === room.id), false);
  assert.equal(getTeamTask(linkedTask.id)?.title, '保留的看板任务');
  assert.equal(getTeamTask(linkedTask.id)?.roomId, '');
});

test('triggerTaskAutoReview runs real JSON review parser and deliverTaskWorktree auto-stashes dirty main workspace safely', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const {
    deliverTaskWorktree,
    triggerTaskAutoReview,
  } = require('../../electron/main/domains/team/index.cjs');

  const worker = saveTeamBot({ name: '执行成员', roleKind: 'worker', defaultIsolation: 'worktree' });
  const reviewer = saveTeamBot({ name: '架构审阅官', roleKind: 'reviewer', defaultIsolation: 'worktree' });
  const room = teamCreateRoom(repo, '交付测试频道');
  teamSetRoomBots(repo, room.id, [worker.id, reviewer.id]);

  const task = createTeamTask(repo, {
    title: '新增工具函数',
    assigneeBotId: worker.id,
    roomId: room.id,
  });

  setTeamTaskExecutorForTest(async ({ bot, worktreeInfo }) => {
    if (bot.id === worker.id) {
      fs.writeFileSync(path.join(worktreeInfo.cwd, 'helper.js'), 'export const double = (x) => x * 2;\n', 'utf8');
      return { status: 'completed', summary: '已新增 helper.js', tokens: 120, costUsd: 0.001 };
    }
    assert.notEqual(worktreeInfo.cwd, repo);
    assert.match(fs.readFileSync(path.join(worktreeInfo.cwd, 'helper.js'), 'utf8'), /double/);
    // Simulate real Reviewer Bot outputting fenced JSON review result.
    return {
      status: 'completed',
      summary: '```json\n{"verdict":"approved","summary":"逻辑简洁清晰，无阻塞问题。","notes":[{"filePath":"helper.js","startLine":1,"severity":"suggestion","body":"可补充 JSDoc 注释"}]}\n```',
      tokens: 90,
      costUsd: 0.001,
    };
  });

  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getTeamTask(task.id)?.status, 'in_review');

  // Manual one-click AI auto-review (no customAutoReviewer test stub -> exercises real runAutoReviewWithEngine + JSON parser).
  const reviewRes = await triggerTaskAutoReview(task.id, { autoFix: true });
  assert.equal(reviewRes.ok, true);
  assert.equal(reviewRes.verdict, 'approved');
  assert.equal(reviewRes.notesCount, 1);
  assert.equal(reviewRes.reviewerBotName, '架构审阅官');
  assert.equal(getTeamTask(task.id)?.reviewVerdict, 'approved');

  // Unrelated dirty/untracked files on main stay completely untouched on disk (never stashed or committed).
  fs.writeFileSync(path.join(repo, 'local-wip.txt'), 'untracked work in progress\n', 'utf8');
  const delivered = await deliverTaskWorktree(task.id, { mode: 'merge' });
  assert.equal(delivered.ok, true);
  assert.equal(delivered.autoStashed, false);
  assert.equal(fs.existsSync(path.join(repo, 'helper.js')), true);
  assert.equal(fs.readFileSync(path.join(repo, 'local-wip.txt'), 'utf8'), 'untracked work in progress\n');
  assert.match(gitSync(repo, ['status', '--porcelain']), /\?\? local-wip\.txt/);
  const messages = listRoomMessages(room.id).filter((m) => m.taskId === task.id);
  assert.ok(messages.some((m) => m.messageKind === 'review_ready' && m.resolved));
  assert.ok(messages.some((m) => m.messageKind === 'merge_receipt' && m.payload.mode === 'merge'));
});

test('an inconclusive reviewer reply stays visible through manual acceptance without an AI approval', async (t) => {
  const { repo } = createFixture(t);
  const { deliverTaskWorktree } = require('../../electron/main/domains/team/index.cjs');
  const room = teamCreateRoom(repo, '验收');
  const worker = saveTeamBot({ name: '实现', defaultIsolation: 'worktree' });
  const reviewer = saveTeamBot({ name: '验证', roleKind: 'reviewer' });
  const task = createTeamTask(repo, { title: '修改数值', assigneeBotId: worker.id, reviewerBotId: reviewer.id, roomId: room.id });
  setTeamTaskExecutorForTest(async ({ bot, worktreeInfo }) => {
    if (bot.id === worker.id) fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const value = 2;\n');
    return { status: 'completed', summary: '未能核对文件，本轮无法出具结论。' };
  });
  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  assert.equal(getTeamTask(task.id).status, 'in_review');
  assert.equal(getTeamTask(task.id).reviewVerdict, '');
  assert.match(getTeamTask(task.id).lastError, /自动审查未完成/);
  await deliverTaskWorktree(task.id, { mode: 'apply' });
  await deliverTaskWorktree(task.id, { mode: 'apply' });
  assert.equal(getTeamTask(task.id).status, 'done');
  assert.equal(getTeamTask(task.id).reviewVerdict, '');
  const receipts = listRoomMessages(room.id).filter((m) => m.messageKind === 'merge_receipt');
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].payload.changedFiles, 1);
});

test('stopping an active manual review returns to human acceptance with no AI verdict', async (t) => {
  const { repo } = createFixture(t);
  const { stopTeamTask, triggerTaskAutoReview } = require('../../electron/main/domains/team/index.cjs');
  const worker = saveTeamBot({ name: '执行', defaultIsolation: 'worktree' });
  const reviewer = saveTeamBot({ name: '审阅', roleKind: 'reviewer' });
  saveTeamSettings({ autoReviewOnComplete: false });
  const task = createTeamTask(repo, { title: '修改数值', assigneeBotId: worker.id });
  let signalReviewStarted;
  const reviewStarted = new Promise((resolve) => { signalReviewStarted = resolve; });
  setTeamTaskExecutorForTest(async ({ bot, worktreeInfo, signal }) => {
    if (bot.id === worker.id) {
      fs.writeFileSync(path.join(worktreeInfo.cwd, 'app.js'), 'export const value = 2;\n');
      return { status: 'completed', summary: '完成修改' };
    }
    signalReviewStarted();
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();
  const review = triggerTaskAutoReview(task.id, { reviewerBotId: reviewer.id });
  await reviewStarted;
  await stopTeamTask(task.id);
  const result = await review;
  assert.equal(result.ok, false);
  assert.equal(result.verdict, '');
  assert.match(result.summary, /已取消/);
  assert.equal(result.task.reviewVerdict, '');
  assert.equal(result.task.status, 'in_review');
});

test('inspectTaskMergeConflicts reads 3-way add/add conflicts in memory and deliverTaskWorktree commits user resolvedFiles cleanly', async (t) => {
  const { repo } = createFixture(t, { withGit: true });
  const {
    deliverTaskWorktree,
    inspectTaskMergeConflicts,
  } = require('../../electron/main/domains/team/index.cjs');

  const worker = saveTeamBot({ name: '执行成员', roleKind: 'worker', defaultIsolation: 'worktree' });
  const task = createTeamTask(repo, { title: '新增共享模块', assigneeBotId: worker.id });

  setTeamTaskExecutorForTest(async ({ worktreeInfo }) => {
    fs.writeFileSync(path.join(worktreeInfo.cwd, 'shared.js'), 'export const fromTask = 2;\n', 'utf8');
    return { status: 'completed', summary: '已新增 shared.js', tokens: 60, costUsd: 0.001 };
  });

  dispatchTeamTask(task.id);
  await waitForTeamExecutionsForTest();

  // Meanwhile, main branch independently adds the same file -> triggers add/add conflict!
  fs.writeFileSync(path.join(repo, 'shared.js'), 'export const fromMain = 1;\n', 'utf8');
  gitSync(repo, ['add', 'shared.js']);
  gitSync(repo, ['commit', '-m', 'main adds shared.js']);

  // Inspect conflicts purely in Git object store (zero working tree dirtiness).
  const report = await inspectTaskMergeConflicts(task.id);
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].filePath, 'shared.js');
  assert.equal(report.conflicts[0].kind, 'add/add');
  assert.match(report.conflicts[0].oursContent, /fromMain = 1/);
  assert.match(report.conflicts[0].theirsContent, /fromTask = 2/);
  assert.equal(gitSync(repo, ['status', '--porcelain']), '');

  // Standard merge without resolvedFiles rejects with concise Chinese message.
  await assert.rejects(
    () => deliverTaskWorktree(task.id, { mode: 'merge' }),
    /合并存在冲突（1 个文件：shared\.js）/,
  );

  // Delivering with user's manually merged content succeeds cleanly!
  const manualMerged = 'export const fromMain = 1;\nexport const fromTask = 2;\n';
  const resolved = await deliverTaskWorktree(task.id, {
    mode: 'merge',
    resolvedFiles: { 'shared.js': manualMerged },
  });
  assert.equal(resolved.ok, true);
  assert.equal(fs.readFileSync(path.join(repo, 'shared.js'), 'utf8'), manualMerged);
  assert.equal(getTeamTask(task.id)?.status, 'done');
});
