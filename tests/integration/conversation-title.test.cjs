const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { openDurableStorage } = require('../../electron/main/runtime/durable-storage.cjs');
const { temporaryTitle, testConversationTitle } = require('../../electron/main/domains/conversation/conversation-title.cjs');

test('OpenCode Go session routing works for first-question titles, fallback recovery and previews', { timeout: 15_000 }, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-title-'));
  const filename = path.join(cwd, 'studio.sqlite');
  process.env.PI_STUDIO_USER_DATA = cwd;
  process.env.PI_STUDIO_DB = filename;
  const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const db = getStudioDatabase();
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
  const { saveConversationTitleSettings } = require('../../electron/main/core/app-settings.cjs');
  const chat = require('../../electron/main/runtime/conversations.cjs');
  const mainReply = Promise.withResolvers();
  t.after(async () => {
    mainReply.resolve();
    await chat.closeConversationWatches();
    await harness.close(context);
    await storage.close();
    closeStudioModelsRuntime();
    closeStudioDatabase();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  const title = '登录页弱网白屏排查';
  const firstQuestion = '请帮我排查登录页面在弱网环境下偶尔出现长时间白屏的原因';
  const titleRequests = [];
  const titleStarted = Promise.withResolvers();
  let mainSessionId;
  const fetch = async (url, init) => {
    const request = new Request(url, init);
    const sessionId = request.headers.get('x-opencode-session');
    const { messages } = await request.json();
    const userText = messages.at(-1).content;
    const naming = typeof userText === 'string' && userText.startsWith('{"question":');
    if (naming) {
      titleRequests.push({ question: JSON.parse(userText).question, sessionId });
      titleStarted.resolve(sessionId);
    } else {
      mainSessionId = sessionId;
      await mainReply.promise;
    }
    if (!sessionId) return Response.json({ error: { message: 'MissingSessionID' } }, { status: 400 });
    const chunk = { choices: [{ index: 0, delta: { content: naming ? title : '收到' }, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  // Use the real pi-ai adapter for both the main answer and the title.
  const stream = models.streamSimple.bind(models);
  t.mock.method(models, 'streamSimple', (model, input, options) => (
    stream(model, input, { ...options, apiKey: 'test-key', fetch })
  ));

  const { id } = await chat.createConversation({ cwd });
  const named = Promise.withResolvers();
  assert.ok((await chat.submitConversation({ id, text: firstQuestion }, { onTitleUpdated: named.resolve })).admitted);
  assert.ok(await titleStarted.promise, 'title request must carry x-opencode-session');
  assert.deepEqual(await named.promise, { id, title });
  assert.equal(db.getConversation(id).titleSource, 'auto-generated');
  mainReply.resolve();
  await harness.waitForIdle(context);
  assert.ok(mainSessionId);
  assert.equal(titleRequests[0].sessionId, mainSessionId);
  await chat.submitConversation({ id, text: '这是另外一个问题' });
  await harness.waitForIdle(context);
  assert.equal(titleRequests.length, 1);

  const { updatedAt } = db.getConversation(id);
  for (const titleSource of ['auto-fallback', 'auto-pending']) {
    db.updateConversation(id, { title: temporaryTitle(firstQuestion), titleSource, updatedAt });
    const repaired = Promise.withResolvers();
    await chat.subscribeConversation(id, 1, async () => {}, repaired.resolve);
    assert.deepEqual(await repaired.promise, { id, title });
    assert.equal(db.getConversation(id).updatedAt, updatedAt);
    assert.equal(db.getConversation(id).titleSource, 'auto-generated');
    await chat.stopConversationWatch(id, 1);
  }
  assert.deepEqual(titleRequests.map(request => request.question), Array(3).fill(firstQuestion));
  assert.ok(titleRequests.every(request => request.sessionId === mainSessionId));

  saveConversationTitleSettings({ enabled: false });
  const disabled = await chat.createConversation({ cwd });
  await chat.submitConversation({ id: disabled.id, text: firstQuestion });
  await harness.waitForIdle(context);
  assert.equal(db.getConversation(disabled.id).title, temporaryTitle(firstQuestion));
  assert.equal(db.getConversation(disabled.id).titleSource, 'auto');
  await chat.subscribeConversation(disabled.id, 1, async () => {});
  assert.equal(titleRequests.length, 3);

  const preview = await testConversationTitle({
    model: models.getModel(providerId, modelId),
    complete: models.completeSimple.bind(models),
  });
  assert.deepEqual(preview, { ok: true, title });
  assert.match(titleRequests[3].sessionId, /^[0-9a-f-]{36}$/i);
  assert.notEqual(titleRequests[3].sessionId, titleRequests[0].sessionId);
});
