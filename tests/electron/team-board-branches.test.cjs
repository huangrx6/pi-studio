const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');

function fixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-board-branch-'));
  const previous = { PI_STUDIO_USER_DATA: process.env.PI_STUDIO_USER_DATA, PI_STUDIO_DB: process.env.PI_STUDIO_DB };
  const filename = path.join(cwd, 'studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = cwd;
  process.env.PI_STUDIO_DB = filename;
  const db = getStudioDatabase();
  db.upsertWorkspace({ cwd });
  const cleanup = async () => {
    closeStudioDatabase();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  };
  return { cwd, db, filename, cleanup };
}

test('native board branching forks the selected settled answer and keeps the old path intact', { timeout: 20000 }, async t => {
  const { cwd, db, filename, cleanup } = fixture();
  const providerId = 'opencode-go';
  const modelId = 'deepseek-v4.1-flash';
  const api = 'openai-completions';
  db.upsertProvider({ id: providerId, name: 'OpenCode Go', baseUrl: 'https://provider.invalid/v1', api, enabled: true });
  db.upsertModel({ providerId, modelId, name: modelId, api, reasoning: true, enabled: true, source: 'custom' });
  const { getStudioModelsRuntime, closeStudioModelsRuntime } = require('../../electron/main/domains/models/studio-models.cjs');
  const { models } = await getStudioModelsRuntime();
  const durable = await import('@earendil-works/pi-durable');
  const { BACKGROUND_CONTEXT: context } = await import('@earendil-works/chord/context');
  const registry = durable.createRegistry();
  registry.install(require('../../electron/main/domains/coding/long-task/index.cjs').createLongTaskExtension(durable));
  const storage = await openDurableStorage(filename, { prefix: 'weave_durable_' });
  const harness = await durable.Harness.open(storage, { models, registry }, context);
  harness.resume();
  const source = require('../../electron/main/runtime/durable-runtime.cjs');
  t.mock.method(source, 'getDurableRuntime', async () => ({ durable, context, storage, harness }));
  t.mock.method(source, 'reconcileRuntimeForWorkspace', async () => {});
  t.mock.method(require('../../electron/main/domains/tools/tool-selection.cjs'), 'runtimeSelection', async () => ({ extensions: [], tools: [] }));
  require('../../electron/main/core/app-settings.cjs').saveConversationTitleSettings({ enabled: false });
  const chat = require('../../electron/main/runtime/conversations.cjs');
  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setSubagentActiveCounterForTest(null);
    await team.shutdownTeamOrchestrator();
    await chat.closeConversationWatches();
    await harness.close(context);
    await storage.close();
    closeStudioModelsRuntime();
    await cleanup();
  });

  const requests = [];
  const fetch = async (url, init) => {
    const { messages } = await new Request(url, init).json();
    requests.push(JSON.stringify(messages));
    const content = ['ANSWER_A', 'SIBLING_B', 'ANSWER_C', 'DESCENDANT_D', 'SIBLING_E'][requests.length - 1];
    const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => (
    stream(model, input, { ...options, apiKey: 'test-key', fetch })
  ));

  // Exercise the real post-completion path separately from the conversation
  // stream. Holding a drawing open must not hold the primary turn open.
  let releaseDrawing;
  const projection = new Promise(resolve => { releaseDrawing = resolve; });
  const drawingRequests = [];
  t.mock.method(models, 'completeSimple', async (_model, input) => {
    drawingRequests.push(JSON.parse(input.messages[0].content));
    return projection;
  });
  assert.equal(team.getTeamSettings().boardModelRef, '');
  assert.equal(team.getTeamSettings().boardAutoDraw, true);

  const { id } = await team.createAndStartThread(cwd, {
    prompt: 'QUESTION_A', isolation: 'workspace', engineId: 'pi-studio',
  });
  async function reply() {
    await team.waitForTeamExecutionsForTest();
    const answer = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn').at(-1);
    assert.equal(answer.payload.continuation, 'exact', answer.content);
    assert.ok(answer.payload.userEventId);
    return { roundId: answer.payload.userEventId, answerEventId: answer.id };
  }
  const a = await reply();
  const waitFor = async condition => {
    for (let i = 0; i < 150 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(condition());
  };
  // Short answers are local. Exercise the old artifact reader separately so
  // native branch isolation still covers a previously saved canvas.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drawingRequests.length, 0);
  const writeLegacy = require('./helpers/board-legacy/board-drawing.cjs').createBoardDrawer({
    complete: (_ref, input) => models.completeSimple(null, input),
  });
  const legacy = writeLegacy(id, { answerEventId: a.answerEventId, mode: 'auto', redraw: false }, { automatic: true });
  await waitFor(() => drawingRequests.length === 1);
  assert.equal(team.getThreadEvent(a.answerEventId).payload.model, providerId + '/' + modelId);
  assert.deepEqual(drawingRequests[0], { question: 'QUESTION_A', answer: 'ANSWER_A', mode: 'auto', allowSkip: true, assets: [] });
  const sample = {
    version: 2, kind: 'canvas', alt: 'BOARD_ONLY',
    elements: [
      { id: 'ask', kind: 'text', x: .05, y: .3, w: .3, h: .2, text: 'QUESTION_A' },
      { id: 'reply', kind: 'text', x: .65, y: .3, w: .3, h: .2, text: 'ANSWER_A' },
      { id: 'link', kind: 'arrow', from: [.35, .4], to: [.65, .4], label: '提问' },
    ],
  };
  releaseDrawing({ content: [{ type: 'text', text: JSON.stringify(sample) }] });
  const drawing = () => team.getThreadEvent(a.answerEventId).payload.boardDrawing;
  await legacy;
  await waitFor(() => !!drawing());
  assert.deepEqual(drawing().scene, sample);
  team.saveTeamSettings({ boardModelRef: 'local' });
  const original = team.getThread(id).durableConversationId;
  team.sendThreadMessage(id, { content: 'QUESTION_B' });
  const b = await reply();
  assert.equal(team.getThreadEvent(b.answerEventId).payload.parentAnswerEventId, a.answerEventId);
  // v52 events can still recover their exact source by Durable request id.
  db.db.prepare("UPDATE weave_team_thread_events SET payload_json = json_remove(payload_json, '$.userEventId', '$.continuation') WHERE id = ?").run(a.answerEventId);
  assert.equal(team.listThreadEvents(id).find(e => e.id === a.answerEventId).payload.continuation, 'exact');
  const branch = { from: a, requestId: 'branch-c', content: 'QUESTION_C', focus: '角度弧线' };
  team.setSubagentActiveCounterForTest(() => 32);
  const message = team.sendThreadMessage(id, branch);
  assert.equal(team.getThread(id).displayState, 'pending');
  assert.throws(() => team.sendThreadMessage(id, { content: 'clobber queued fork' }), /等待/);
  assert.equal(team.sendThreadMessage(id, branch).event.id, message.event.id);
  assert.throws(() => team.sendThreadMessage(id, { ...branch, requestId: 'concurrent' }), /等待/);
  assert.throws(() => team.sendThreadMessage(id, { ...branch, content: 'changed' }), /其他消息/);
  team.setSubagentActiveCounterForTest(null);
  await team.pumpThreadQueue();
  const c = await reply();
  assert.equal(team.getThreadEvent(c.answerEventId).payload.parentAnswerEventId, a.answerEventId);
  const fork = team.getThread(id).durableConversationId;
  assert.notEqual(fork, original);
  assert.equal(db.getConversation(fork).archived, true);
  assert.match(requests[2], /ANSWER_A/);
  assert.match(requests[2], /角度弧线/);
  assert.doesNotMatch(requests[2], /SIBLING_B|QUESTION_B/);
  assert.match(requests[2], /QUESTION_C/);
  const oldSession = await harness.conversation(Number(db.getConversation(original).id), context);
  const oldHistory = JSON.stringify((await oldSession.context(context)).messages);
  assert.match(oldHistory, /SIBLING_B/);
  assert.doesNotMatch(oldHistory, /QUESTION_C/);

  team.sendThreadMessage(id, { content: 'QUESTION_D' });
  const d = await reply();
  assert.equal(team.getThreadEvent(d.answerEventId).payload.parentAnswerEventId, c.answerEventId);
  assert.match(requests[3], /ANSWER_C/);
  assert.doesNotMatch(requests[3], /SIBLING_B|QUESTION_B/);
  assert.equal(team.getThread(id).durableConversationId, fork);
  // An interrupted first attempt must not reuse the current branch on retry.
  const forkCall = t.mock.method(chat, 'forkManagedAnswer', async () => { throw new Error('fork interrupted'); });
  team.sendThreadMessage(id, { from: b, requestId: 'branch-e', content: 'QUESTION_E' });
  await team.waitForTeamExecutionsForTest();
  const failed = team.listThreadEvents(id).at(-1);
  assert.equal(failed.payload.error, true);
  assert.equal(failed.payload.continuation, 'blocked');
  assert.equal(requests.length, 4);
  forkCall.mock.restore();
  team.dispatchThread(id);
  const e = await reply();
  assert.equal(e.roundId, failed.payload.userEventId);
  assert.notEqual(e.answerEventId, failed.id);
  assert.match(requests[4], /SIBLING_B/);
  assert.doesNotMatch(requests[4], /ANSWER_C|DESCENDANT_D|QUESTION_C|QUESTION_D/);
  assert.equal(team.sendThreadMessage(id, branch).event.id, message.event.id);
  assert.equal(team.listThreadEvents(id).filter(e => e.kind === 'user_message').length, 5);
  assert.equal(requests.length, 5);
  assert.equal(drawingRequests.length, 1);
  assert.ok(requests.every(body => !/:::card|:::board/.test(body)), 'No drawing protocol enters execution');
  assert.ok(requests.every(body => !body.includes('BOARD_ONLY')), 'The diagram is never part of the execution context');
});

test('external CLI engines support unified isolated branching, custom context subsets, zero-history turns, and explicit quotes', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  const calls = [];
  team.setThreadExecutorForTest(async ({ prompt, task }) => {
    calls.push({ prompt, resetSession: Boolean(task.resetSession), engineSessionId: task.engineSessionId });
    return {
      status: 'completed',
      summary: 'full original reply ' + calls.length,
      engineSessionId: 'cli-sess-' + calls.length,
    };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'original prompt' });
  await team.waitForTeamExecutionsForTest();
  const [question, answer] = team.listThreadEvents(id);
  assert.equal(answer.payload.continuation, 'branch');
  const anchor = { roundId: question.id, answerEventId: answer.id };
  const input = { requestId: 'quote-a', content: 'discuss' };
  assert.throws(() => team.sendThreadMessage(id, { ...input, quoted: { ...anchor, roundId: answer.id } }), /不匹配/);
  assert.throws(() => team.sendThreadMessage(id, { ...input, from: anchor, quoted: anchor }), /选择/);
  const other = team.createThread(cwd, { title: 'different thread' });
  assert.throws(() => team.sendThreadMessage(other.id, { ...input, quoted: anchor }), /当前线程/);
  assert.equal(team.listThreadEvents(id).length, 2);

  // Round 2 on main path
  team.sendThreadMessage(id, { content: 'ARCH_ONLY_QUESTION' });
  await team.waitForTeamExecutionsForTest();
  const second = team.listThreadEvents(id).at(-1);

  // Gate still blocks board-directed messages
  const gate = team.postThreadEscalation(id, { question: 'pick a path' });
  assert.throws(() => team.sendThreadMessage(id, { ...input, quoted: anchor }), /确认/);
  team.updateThreadEvent(gate.id, { resolved: true });

  // Explicit quote still works
  const result = team.sendThreadMessage(id, { ...input, quoted: anchor });
  assert.equal(result.event.payload.parentAnswerEventId, second.id);
  assert.deepEqual(result.event.payload.quoted, anchor);
  await team.waitForTeamExecutionsForTest();
  assert.match(calls[2].prompt, /引用原文[\s\S]*original prompt[\s\S]*full original reply 1/);
  assert.equal(team.listThreadEvents(id).at(-1).payload.userEventId, result.event.id);
  const third = team.listThreadEvents(id).at(-1);

  // Unified isolated branch from Round 1: must reset CLI session and EXCLUDE Round 2 (ARCH_ONLY_QUESTION)
  const branched = team.sendThreadMessage(id, { requestId: 'branch-r1', from: anchor, content: 'branch off round 1' });
  assert.equal(branched.event.payload.parentAnswerEventId, answer.id);
  await team.waitForTeamExecutionsForTest();
  const branchCall = calls.at(-1);
  assert.equal(branchCall.resetSession, true);
  assert.equal(branchCall.engineSessionId, '');
  assert.match(branchCall.prompt, /original prompt[\s\S]*full original reply 1/);
  assert.doesNotMatch(branchCall.prompt, /ARCH_ONLY_QUESTION|full original reply 2/);

  // Custom non-contiguous context: select Round 1 + Round 3, strictly excluding Round 2
  team.sendThreadMessage(id, {
    requestId: 'custom-1-3',
    contextAnswerIds: [answer.id, third.id],
    content: 'combine 1 and 3 only',
  });
  await team.waitForTeamExecutionsForTest();
  const customCall = calls.at(-1);
  assert.equal(customCall.resetSession, true);
  assert.match(customCall.prompt, /original prompt/);
  assert.match(customCall.prompt, /full original reply 3/);
  assert.doesNotMatch(customCall.prompt, /ARCH_ONLY_QUESTION|full original reply 2/);

  // Zero-history pure prompt: contextAnswerIds = [] excludes ALL prior turns AND thread.description
  const zeroMsg = team.sendThreadMessage(id, {
    requestId: 'zero-ctx',
    contextAnswerIds: [],
    content: 'brand new isolated question',
  });
  assert.equal(zeroMsg.event.payload.parentAnswerEventId, null);
  await team.waitForTeamExecutionsForTest();
  const zeroCall = calls.at(-1);
  assert.equal(zeroCall.resetSession, true);
  assert.equal(zeroCall.engineSessionId, '');
  assert.match(zeroCall.prompt, /纯净无历史提问/);
  assert.match(zeroCall.prompt, /brand new isolated question/);
  assert.doesNotMatch(zeroCall.prompt, /original prompt|ARCH_ONLY_QUESTION|full original reply/);

  // Idempotent duplicate request survives DB close/reopen
  closeStudioDatabase();
  assert.equal(team.sendThreadMessage(id, { ...input, quoted: anchor }).event.id, result.event.id);
  assert.equal(calls.length, 6);
});

test('deleting a board round cascade-deletes its downstream subtree and preserves thread usage statistics', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  let count = 0;
  team.setThreadExecutorForTest(async () => ({
    status: 'completed',
    summary: 'reply-' + (++count),
    tokens: 500,
    costUsd: 0.01,
  }));
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'q1' });
  await team.waitForTeamExecutionsForTest();
  const a1 = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');

  team.sendThreadMessage(id, { content: 'q2' });
  await team.waitForTeamExecutionsForTest();
  const eventsAfter2 = team.listThreadEvents(id);
  const q2 = eventsAfter2.filter(e => e.kind === 'user_message').at(-1);
  const a2 = eventsAfter2.filter(e => e.kind === 'agent_turn').at(-1);

  team.sendThreadMessage(id, { content: 'q3' });
  await team.waitForTeamExecutionsForTest();
  const eventsAfter3 = team.listThreadEvents(id);
  const q3 = eventsAfter3.filter(e => e.kind === 'user_message').at(-1);
  const a3Before = eventsAfter3.filter(e => e.kind === 'agent_turn').at(-1);
  assert.equal(a3Before.payload.parentAnswerEventId, a2.id);

  const threadBefore = team.getThread(id);
  assert.equal(threadBefore.totalTokens, 1500);
  assert.equal(threadBefore.totalCostUsd, 0.03);

  // Delete middle round (q2 + a2) -> cascade-deletes descendant q3 + a3 as well!
  const deleted = team.deleteThreadRound(id, { roundId: q2.id, answerEventId: a2.id });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deletedCount, 2);
  assert.equal(deleted.descendantCount, 1);
  assert.ok(deleted.deletedEventIds.includes(q2.id));
  assert.ok(deleted.deletedEventIds.includes(a2.id));
  assert.ok(deleted.deletedEventIds.includes(q3.id));
  assert.ok(deleted.deletedEventIds.includes(a3Before.id));

  // Only ancestor round (q1 + a1) remains, and usage totals are 100% preserved!
  const remaining = team.listThreadEvents(id);
  assert.equal(remaining.some(e => [q2.id, a2.id, q3.id, a3Before.id].includes(e.id)), false);
  assert.equal(remaining.some(e => e.id === a1.id), true);
  const threadAfter = team.getThread(id);
  assert.equal(threadAfter.totalTokens, 1500);
  assert.equal(threadAfter.totalCostUsd, 0.03);
});

test('queued steering retains every user event on its single answer and never steals the running answer', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const release = Promise.withResolvers();
  const prompts = [];
  t.after(async () => {
    release.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });
  team.setThreadExecutorForTest(async ({ prompt }) => {
    prompts.push(prompt);
    await release.promise;
    return { status: 'completed', summary: 'response' };
  });
  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'first' });
  const [initial, running] = team.listThreadEvents(id);
  const one = team.sendThreadMessage(id, { content: 'steer A' });
  const two = team.sendThreadMessage(id, { content: 'steer B' });
  release.resolve();
  await team.waitForTeamExecutionsForTest();
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /steer A|steer B/);
  assert.match(prompts[1], /steer A[\s\S]*steer B/);
  const [a, b] = team.listThreadEvents(id).filter(event => event.kind === 'agent_turn');
  assert.equal(a.id, running.id);
  assert.equal(a.payload.userEventId, initial.id);
  assert.deepEqual(b.payload.userEventIds, [one.event.id, two.event.id]);
  assert.equal(b.payload.userEventId, two.event.id);
  assert.equal(b.payload.parentAnswerEventId, a.id);
});

test('independent board branches run concurrently and stopping one branch never stops its sibling', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const gates = new Map();
  const seenPrompts = [];
  t.after(async () => {
    for (const g of gates.values()) g.resolve();
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });

  team.setThreadExecutorForTest(async ({ prompt, signal }) => {
    seenPrompts.push(prompt);
    const label = prompt.includes('BRANCH_X') ? 'X' : prompt.includes('BRANCH_Y') ? 'Y' : 'ROOT';
    if (label === 'ROOT') {
      return { status: 'completed', summary: 'ROOT_REPLY', tokens: 100, costUsd: 0.001 };
    }
    const gate = Promise.withResolvers();
    gates.set(label, gate);
    const onAbort = () => gate.resolve();
    signal.addEventListener('abort', onAbort, { once: true });
    await gate.promise;
    signal.removeEventListener('abort', onAbort);
    if (signal.aborted) {
      return { status: 'stopped', summary: '' };
    }
    return { status: 'completed', summary: `DONE_${label}`, tokens: 200, costUsd: 0.002 };
  });

  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: 'ROOT_Q' });
  await team.waitForTeamExecutionsForTest();
  const rootQ = team.listThreadEvents(id).find(e => e.kind === 'user_message');
  const rootA = team.listThreadEvents(id).find(e => e.kind === 'agent_turn');

  // Launch Branch X from rootA while nothing is running.
  team.sendThreadMessage(id, {
    content: 'BRANCH_X',
    from: { roundId: rootQ.id, answerEventId: rootA.id },
    requestId: 'req-x',
  });
  // Immediately launch independent Branch Y (zero-context) while Branch X is STILL running!
  team.sendThreadMessage(id, {
    content: 'BRANCH_Y',
    contextAnswerIds: [],
    requestId: 'req-y',
  });

  for (let i = 0; i < 60 && (!gates.has('X') || !gates.has('Y')); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(gates.has('X') && gates.has('Y'), 'both independent branches should execute concurrently');

  const turnsDuring = team.listThreadEvents(id).filter(e => e.kind === 'agent_turn');
  const turnX = turnsDuring.find(e => e.payload.parentAnswerEventId === rootA.id && e.payload.streaming);
  const turnY = turnsDuring.find(e => e.payload.parentAnswerEventId === null && e.payload.streaming);
  assert.ok(turnX && turnY && turnX.id !== turnY.id);

  // Stop ONLY Branch X; Branch Y must stay running!
  await team.stopThread(id, { answerEventId: turnX.id });
  assert.equal(team.getThreadEvent(turnX.id).payload.stopped, true);
  assert.equal(team.getThreadEvent(turnY.id).payload.streaming, true);
  assert.equal(team.getThread(id).displayState, 'running');

  // Let Branch Y finish cleanly.
  gates.get('Y').resolve();
  await team.waitForTeamExecutionsForTest();

  const settledY = team.getThreadEvent(turnY.id);
  assert.equal(settledY.content, 'DONE_Y');
  assert.equal(settledY.payload.stopped, false);
  assert.equal(settledY.payload.hasAnswer, true);
  assert.equal(team.getThread(id).displayState, 'ready');
});

test('threads auto-name from first substantive message, trim huge prompts, and upgrade greeting titles', async t => {
  const { cwd, db, cleanup } = fixture();
  const providerId = 'opencode-go';
  const modelId = 'deepseek-v4.1-flash';
  const api = 'openai-completions';
  db.upsertProvider({ id: providerId, name: 'OpenCode Go', baseUrl: 'https://provider.invalid/v1', api, enabled: true });
  db.upsertModel({ providerId, modelId, name: modelId, api, reasoning: false, enabled: true, source: 'custom' });
  require('../../electron/main/core/app-settings.cjs').saveConversationTitleSettings({
    enabled: true,
    modelRef: `${providerId}/${modelId}`,
  });

  const { getStudioModelsRuntime, closeStudioModelsRuntime } = require('../../electron/main/domains/models/studio-models.cjs');
  const { models } = await getStudioModelsRuntime();
  const titlePrompts = [];
  t.mock.method(models, 'completeSimple', async (_model, input) => {
    const q = String(input.messages?.[0]?.content || '');
    titlePrompts.push(q);
    if (q.includes('整体架构')) {
      return { content: [{ type: 'text', text: '梳理项目整体架构' }] };
    }
    return { content: [{ type: 'text', text: '优化画板长文本与权限审批' }] };
  });

  const team = require('../../electron/main/domains/team/index.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    closeStudioModelsRuntime();
    await cleanup();
  });
  team.setThreadExecutorForTest(async () => ({ status: 'completed', summary: 'ok' }));

  const waitFor = async (cond) => {
    for (let i = 0; i < 80 && !cond(); i += 1) await new Promise(r => setTimeout(r, 15));
    assert.ok(cond());
  };

  // Case 1: Huge first prompt immediately gets concise <= 24 char temporary title, then AI intent title.
  const longPrompt = '帮我系统性地梳理并优化画板长文本展示体验，以及待处理侧边栏在很多选项和超长标题时的弹窗交互设计细节，要求不截断关键信息';
  const t1 = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: longPrompt });
  assert.ok([...t1.title].length <= 24, `expected temporary title <= 24 chars, got: ${t1.title}`);
  await waitFor(() => team.getThread(t1.id)?.title === '优化画板长文本与权限审批');

  // Case 2: Greeting first ("你好啊") -> stays as greeting without wasteful naming, then upgrades on first real question.
  const countBeforeGreeting = titlePrompts.length;
  const t2 = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: '你好啊' });
  await team.waitForTeamExecutionsForTest();
  assert.equal(titlePrompts.length, countBeforeGreeting);
  assert.equal(team.getThread(t2.id).title, '你好啊');

  team.sendThreadMessage(t2.id, { content: '本项目的整体架构帮我看一下' });
  await waitFor(() => team.getThread(t2.id)?.title === '梳理项目整体架构');
  await team.waitForTeamExecutionsForTest();
});

test('late editor response cannot replace a correction or send execution traces', { timeout: 15000 }, async t => {
  const { cwd, db, cleanup } = fixture();
  const providerId = 'opencode-go';
  const modelId = 'deepseek-v4.1-flash';
  const api = 'openai-completions';
  db.upsertProvider({ id: providerId, name: 'OpenCode Go', baseUrl: 'https://provider.invalid/v1', api, enabled: true });
  db.upsertModel({ providerId, modelId, name: modelId, api, enabled: true, source: 'custom' });
  const { getStudioModelsRuntime, closeStudioModelsRuntime } = require('../../electron/main/domains/models/studio-models.cjs');
  const { models } = await getStudioModelsRuntime();
  const team = require('../../electron/main/domains/team/index.cjs');
  const store = require('../../electron/main/domains/team/team-thread-store.cjs');
  const { observeReading, generateReadingDiagramNow, cancelReading } = require('../../electron/main/domains/team/board-observer.cjs');
  const { readBoardDrawings, teamBoardUpdateCardState } = require('../../electron/main/domains/team/board-drawing.cjs');
  t.after(async () => { await closeStudioModelsRuntime(); await cleanup(); });
  team.saveTeamSettings({ boardAutoDraw: true, boardModelRef: providerId + '/' + modelId });
  const thread = team.createThread(cwd, { title: '官方 OpenUI', isolation: 'workspace' });
  const prompt = store.appendThreadEvent(thread.id, { kind: 'user_message', content: '两种方案对比', resolved: true });
  const answer = store.appendThreadEvent(thread.id, {
    kind: 'agent_turn',
    content: '两种方案可选。',
    resolved: true,
    payload: { readingVersion: 1, userEventId: prompt.id, hasAnswer: true, thinking: '不得转交' },
  });

  // 1. Automatic observeReading is a no-op (no extra model call).
  let calls = 0;
  const official = 'root = Card([hdr, tbl])\nhdr = CardHeader("两种方案", "官方预制组件")\ntbl = Table([Col("方案", ["A", "B"])])';
  const inputs = [];
  t.mock.method(models, 'streamSimple', (_m, input) => {
    calls++;
    inputs.push(input);
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', delta: official };
      },
      result: async () => ({ content: [{ type: 'text', text: official }] }),
    };
  });
  observeReading(thread.id, answer.id, 'final', () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);

  // 2. Manual redraw streams official OpenUI Lang and persists validated scene.
  const res = await generateReadingDiagramNow(thread.id, answer.id, () => {});
  assert.equal(res.ok, true);
  assert.equal(calls, 1);
  assert.match(inputs[0].systemPrompt, /OpenUI Lang/);
  assert.doesNotMatch(inputs[0].messages[0].content, /不得转交/);
  const projected = () => readBoardDrawings([store.getThreadEvent(answer.id)])[0].payload;
  assert.equal(projected().readingLog[0].scene.alt, '两种方案');
  assert.ok(!projected().readingLog[0].openui);

  teamBoardUpdateCardState(thread.id, { answerEventId: answer.id, patch: { chosen: { value: 'A', label: 'A' } } });
  assert.equal(projected().boardDrawing.cardState.chosen.value, 'A');

  // 3. Stalled stream respects timeout and records timeout outcome.
  models.streamSimple.mock.mockImplementation(() => ({
    async *[Symbol.asyncIterator]() { await new Promise(() => {}); },
    result: () => new Promise(() => {}),
  }));
  const timeoutRes = await generateReadingDiagramNow(thread.id, answer.id, () => {}, { timeoutMs: 30 });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.reason, 'timeout');
  assert.equal(store.getThreadEvent(answer.id).payload.readingLog.at(-1).outcome, 'timeout');

  // 4. Explicit cancel records cancelled outcome.
  models.streamSimple.mock.mockImplementation(() => ({
    async *[Symbol.asyncIterator]() { cancelReading(thread.id, answer.id); },
    result: () => new Promise(() => {}),
  }));
  const cancelRes = await generateReadingDiagramNow(thread.id, answer.id, () => {});
  assert.equal(cancelRes.reason, 'cancelled');
  assert.equal(store.getThreadEvent(answer.id).payload.readingLog.at(-1).outcome, 'cancelled');

  // 5. Local-only setting blocks manual redraw.
  team.saveTeamSettings({ boardModelRef: 'local' });
  assert.equal((await generateReadingDiagramNow(thread.id, answer.id, () => {})).reason, 'local');
});

test('stopped and failed nodes remain citable in context and replay their execution scene snapshot', async t => {
  const { cwd, cleanup } = fixture();
  const team = require('../../electron/main/domains/team/index.cjs');
  const store = require('../../electron/main/domains/team/team-thread-store.cjs');
  t.after(async () => {
    team.setThreadExecutorForTest(null);
    await team.shutdownTeamOrchestrator();
    await cleanup();
  });

  const prompts = [];
  let attempt = 0;
  team.setThreadExecutorForTest(async ({ prompt }) => {
    prompts.push(prompt);
    attempt += 1;
    if (attempt === 1) {
      return {
        status: 'stopped',
        summary: '',
        transcript: [
          {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'Need to patch visibility.py and run pytest next.' },
              { type: 'toolCall', id: 'tc1', name: 'edit', arguments: { path: 'services/access/visibility.py' }, status: 'completed' },
              { type: 'toolCall', id: 'tc2', name: 'bash', arguments: { command: 'pytest -q tests/test_visibility.py' }, status: 'failed', output: 'AssertionError: tenant mismatch' },
            ],
          },
          { role: 'toolResult', toolCallId: 'tc1', toolName: 'edit', content: [{ type: 'text', text: 'edited' }] },
          { role: 'toolResult', toolCallId: 'tc2', toolName: 'bash', isError: true, content: [{ type: 'text', text: 'AssertionError: tenant mismatch' }] },
        ],
      };
    }
    return { status: 'completed', summary: '基于现场定位到 tenant mismatch 根因。' };
  });

  const { id } = await team.createAndStartThread(cwd, { engineId: 'codex', isolation: 'workspace', prompt: '请修复可见范围并跑测试' });
  await team.waitForTeamExecutionsForTest();
  const [q1, stoppedTurn] = store.listThreadEvents(id);
  assert.equal(stoppedTurn.payload.stopped, true);
  assert.equal(stoppedTurn.payload.hasAnswer, false);

  // Follow-up citing the stopped turn via both `from` and explicit `contextAnswerIds` must succeed.
  team.sendThreadMessage(id, {
    requestId: 'followup-stopped-1',
    from: { roundId: q1.id, answerEventId: stoppedTurn.id },
    contextAnswerIds: [stoppedTurn.id],
    content: '刚刚停在哪个测试失败上了？',
  });
  await team.waitForTeamExecutionsForTest();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /节点状态：已手动停止/);
  assert.match(prompts[1], /visibility\.py/);
  assert.match(prompts[1], /AssertionError: tenant mismatch/);
  assert.match(prompts[1], /刚刚停在哪个测试失败上了/);
});
