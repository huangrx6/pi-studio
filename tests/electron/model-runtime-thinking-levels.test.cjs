const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-runtime-thinking-'));
process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');

const {
  closeStudioDatabase,
  getStudioDatabase,
} = require('../../electron/main/core/studio-db.cjs');
const {
  closeStudioModelsRuntime,
  getStudioModelsRuntime,
  rebuildStudioModels,
} = require('../../electron/main/domains/models/studio-models.cjs');
const { availableModels } = require('../../electron/main/domains/models/models.cjs');

test.after(() => {
  closeStudioModelsRuntime();
  closeStudioDatabase();
  fs.rmSync(temporary, { recursive: true, force: true });
});

test('runtime and model picker projection read the persisted level capability', async () => {
  const db = getStudioDatabase();
  db.upsertProvider({
    id: 'fixture',
    name: 'Fixture',
    baseUrl: 'https://fixture.test/v1',
    api: 'openai-completions',
    enabled: true,
  });
  db.upsertModel({
    providerId: 'fixture',
    modelId: 'reasoner',
    name: 'Reasoner',
    api: 'openai-completions',
    reasoning: true,
    thinkingLevels: ['off', 'low', 'high', 'max'],
    enabled: true,
    source: 'custom',
  });

  const runtime = await getStudioModelsRuntime();
  const runtimeModel = runtime.models.getModel('fixture', 'reasoner');
  assert.deepEqual(runtime.getSupportedThinkingLevels(runtimeModel), [
    'off',
    'low',
    'high',
    'max',
  ]);

  const catalog = await availableModels();
  assert.deepEqual(catalog.models.find((model) => model.id === 'fixture/reasoner').thinkingLevels, [
    'off',
    'low',
    'high',
    'max',
  ]);
  assert.deepEqual(catalog.selection.thinkingLevels, [
    'default',
    'off',
    'low',
    'high',
    'max',
  ]);
});

test('custom opencode-go provider inherits official DeepSeek compat and sends x-opencode-session header', async () => {
  const db = getStudioDatabase();
  db.upsertProvider({
    id: 'opencode-go',
    name: 'OpenCode',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    api: 'openai-completions',
    builtin: false,
    enabled: true,
  });
  db.upsertModel({
    providerId: 'opencode-go',
    modelId: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    api: 'openai-completions',
    reasoning: true,
    thinkingLevels: ['low', 'high', 'max'],
    enabled: true,
    source: 'custom',
  });

  const models = await rebuildStudioModels();
  const model = models.getModel('opencode-go', 'deepseek-v4.1-flash');
  assert.ok(model);
  assert.equal(model.compat?.thinkingFormat, 'deepseek');
  assert.equal(model.compat?.requiresReasoningContentOnAssistantMessages, true);
  assert.equal(model.compat?.maxTokensField, 'max_tokens');
  assert.equal(model.compat?.supportsStrictMode, true);
  assert.ok(model.inputLimits?.images);

  let capturedHeaders = null;
  let capturedBody = null;
  const mockFetch = async (_url, init) => {
    capturedHeaders = Object.fromEntries(new Headers(init?.headers || {}).entries());
    capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
    const sse = [
      'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1,"model":"deepseek-v4.1-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  const stream = models.streamSimple(
    model,
    { messages: [{ role: 'user', content: 'hi', timestamp: Date.now() }] },
    { apiKey: 'test-key', sessionId: 'conv-sticky-session-42', reasoning: 'max', fetch: mockFetch },
  );
  await stream.result();

  assert.equal(capturedHeaders?.['x-opencode-session'], 'conv-sticky-session-42');
  assert.equal(capturedBody?.reasoning_effort, 'max');
  assert.ok('max_tokens' in (capturedBody || {}));
  assert.equal('max_completion_tokens' in (capturedBody || {}), false);
});
