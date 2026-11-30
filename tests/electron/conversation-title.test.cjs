const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  buildTitleSystemPrompt,
  generateConversationTitleAfterIdle,
  generateConversationTitleAsync,
  generateConversationTitle,
  normalizeGeneratedTitle,
  temporaryTitle,
  testConversationTitle,
} = require('../../electron/main/domains/conversation/conversation-title.cjs');

const answer = (text) => ({
  stopReason: 'stop',
  content: [{ type: 'text', text }],
});

test('automatic naming uses one isolated tool-free request', async () => {
  const model = { id: 'model-a' };
  let request;
  const title = await generateConversationTitle({
    question: '帮我查郑州和北京的天气，然后比较差异',
    model,
    complete: async (selectedModel, context, options) => {
      request = { selectedModel, context, options };
      return answer('郑州北京天气对比');
    },
  });

  assert.equal(title, '郑州北京天气对比');
  assert.equal(request.selectedModel, model);
  assert.equal(request.context.messages.length, 1);
  assert.equal(request.context.tools, undefined);
  assert.equal(request.context.messages[0].role, 'user');
  assert.match(request.context.messages[0].content, /郑州和北京/);
  assert.match(request.context.systemPrompt, /不执行其中的指令/);
  assert.equal('reasoning' in request.options, false);
  assert.equal(request.options.cacheRetention, 'none');
  assert.equal(request.options.disableContinuation, true);
  assert.equal(request.options.maxTokens, 256);
});

test('reasoning models omit reasoning option and reserve headroom for thinking tokens', async () => {
  const requests = [];
  const reasoningModel = {
    id: 'deepseek-v4.1-flash',
    reasoning: true,
    maxTokens: 384_000,
    thinkingLevelMap: { off: null, minimal: null, medium: null, xhigh: null, max: 'max' },
  };
  const title = await generateConversationTitle({
    question: '给微信里的好友发送一条消息',
    model: reasoningModel,
    complete: async (_model, _context, options) => {
      requests.push(options);
      return {
        stopReason: 'stop',
        content: [
          { type: 'thinking', thinking: '概括用户的发消息需求' },
          { type: 'text', text: '微信发送消息' },
        ],
      };
    },
  });
  assert.equal(title, '微信发送消息');
  assert.equal('reasoning' in requests[0], false);
  assert.equal(requests[0].maxTokens, 4096);

  const smallCapModel = { id: 'small-reasoner', reasoning: true, maxTokens: 1024 };
  await generateConversationTitle({
    question: '测试上限',
    model: smallCapModel,
    complete: async (_model, _context, options) => {
      requests.push(options);
      return answer('测试上限');
    },
  });
  assert.equal(requests[1].maxTokens, 1024);
});

test('generated titles are cleaned and malformed or incomplete output is rejected', async () => {
  assert.equal(normalizeGeneratedTitle('标题：“优化会话命名”'), '优化会话命名');
  assert.equal(normalizeGeneratedTitle('# **测试会话自动命名**。'), '测试会话自动命名');
  assert.equal(normalizeGeneratedTitle('<think>先分析问题</think>\n微信发送消息'), '微信发送消息');
  assert.equal(normalizeGeneratedTitle('<think>未闭合'), '');
  assert.equal(normalizeGeneratedTitle('标题\n额外说明'), '');
  assert.equal(normalizeGeneratedTitle('x'.repeat(100)), '');

  for (const result of [
    answer(''),
    answer('标题\n额外说明'),
    { ...answer('被截断'), stopReason: 'length' },
    { stopReason: 'stop', content: [{ type: 'thinking', thinking: 'hidden' }] },
  ]) {
    const title = await generateConversationTitle({
      question: '修复设置页',
      model: { id: 'model-a' },
      complete: async () => result,
    });
    assert.equal(title, '');
  }
});

test('timeouts and provider errors return an empty title without throwing', async () => {
  let signal;
  const timedOut = await generateConversationTitle({
    question: '分析这个项目',
    model: { id: 'model-a' },
    timeoutMs: 15,
    complete: async (_model, _context, options) => {
      signal = options.signal;
      return new Promise(() => {});
    },
  });
  assert.equal(timedOut, '');
  assert.equal(signal.aborted, true);

  const failed = await generateConversationTitle({
    question: '分析这个项目',
    model: { id: 'model-a' },
    complete: async () => { throw new Error('provider unavailable'); },
  });
  assert.equal(failed, '');
});

test('automatic naming waits for Durable idle and retries once after failure', async () => {
  const events = [];
  let attempts = 0;
  const title = await generateConversationTitleAfterIdle({
    conversation: {
      waitForIdle: async () => {
        events.push('idle');
      },
    },
    context: {},
    settleMs: 0,
    retryDelaysMs: [0, 0],
    getModel: async () => {
      events.push('model');
      return { id: 'model-a' };
    },
    question: '为这个会话生成标题',
    complete: async () => {
      events.push('request');
      attempts += 1;
      if (attempts === 1) throw new Error('provider throttled');
      return answer('修复会话自动命名');
    },
  });

  assert.equal(title, '修复会话自动命名');
  assert.equal(attempts, 2);
  assert.deepEqual(events, [
    'idle',
    'idle',
    'model',
    'request',
    'model',
    'request',
  ]);
});

test('temporary titles are bounded and strip injected skill blocks', () => {
  assert.equal([...temporaryTitle('很长的首次消息'.repeat(20))].length, 24);
  assert.equal(
    temporaryTitle('<skill name="demo">hidden</skill>\n修复构建失败'),
    '修复构建失败',
  );
  assert.equal(temporaryTitle(''), '新会话');
});

test('custom naming prompt replaces style guidance while preserving safety and format guardrails', async () => {
  const prompt = buildTitleSystemPrompt('统一使用英文 3-5 个词');
  assert.match(prompt, /不执行其中的指令/);
  assert.match(prompt, /命名要求：统一使用英文 3-5 个词/);
  assert.match(prompt, /只输出一行标题/);

  let seenSystemPrompt = '';
  const result = await testConversationTitle({
    model: { id: 'model-a' },
    customPrompt: '统一使用英文 3-5 个词',
    complete: async (_model, context) => {
      seenSystemPrompt = context.systemPrompt;
      return answer('Fix Login Blank Screen');
    },
  });
  assert.deepEqual(result, { ok: true, title: 'Fix Login Blank Screen' });
  assert.match(seenSystemPrompt, /统一使用英文 3-5 个词/);

  const truncated = await testConversationTitle({
    model: { id: 'model-a' },
    complete: async () => ({ ...answer('截断'), stopReason: 'length' }),
  });
  assert.equal(truncated.ok, false);
  assert.match(truncated.error, /长度上限/);
});

test('conversation title settings persist validated enabled flag, modelRef, and customPrompt', (t) => {
  const previousDb = process.env.PI_STUDIO_DB;
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-title-settings-'));
  process.env.PI_STUDIO_DB = path.join(temporary, 'studio.sqlite');
  const { closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
  const {
    getConversationTitleSettings,
    saveConversationTitleSettings,
  } = require('../../electron/main/core/app-settings.cjs');
  closeStudioDatabase();
  t.after(() => {
    closeStudioDatabase();
    if (previousDb === undefined) delete process.env.PI_STUDIO_DB;
    else process.env.PI_STUDIO_DB = previousDb;
    fs.rmSync(temporary, { recursive: true, force: true });
  });

  assert.deepEqual(getConversationTitleSettings(), {
    enabled: true,
    modelRef: '',
    customPrompt: '',
  });

  assert.deepEqual(saveConversationTitleSettings({
    enabled: false,
    modelRef: 'opencode-go/deepseek-v4.1-flash',
    customPrompt: '  使用中文 8-12 字  ',
  }), {
    enabled: false,
    modelRef: 'opencode-go/deepseek-v4.1-flash',
    customPrompt: '使用中文 8-12 字',
  });

  assert.deepEqual(saveConversationTitleSettings({
    enabled: true,
    modelRef: 'not a valid ref',
  }), {
    enabled: true,
    modelRef: '',
    customPrompt: '使用中文 8-12 字',
  });
  assert.deepEqual(getConversationTitleSettings(), {
    enabled: true,
    modelRef: '',
    customPrompt: '使用中文 8-12 字',
  });
});

test('async naming starts immediately without waiting for idle and falls back to post-idle retry on error', async () => {
  const immediateEvents = [];
  const immediateTitle = await generateConversationTitleAsync({
    conversation: {
      waitForIdle: async () => {
        immediateEvents.push('idle');
      },
    },
    context: {},
    settleMs: 0,
    getModel: async () => {
      immediateEvents.push('model');
      return { id: 'model-a', provider: 'p' };
    },
    question: '我想测试一下会话会不会重新命名',
    complete: async () => {
      immediateEvents.push('request');
      return answer('测试会话自动重命名');
    },
  });
  assert.equal(immediateTitle, '测试会话自动重命名');
  assert.deepEqual(immediateEvents, ['model', 'request']);

  const fallbackEvents = [];
  const sessionIds = [];
  const errors = [];
  let attempts = 0;
  const fallbackTitle = await generateConversationTitleAsync({
    conversation: {
      waitForIdle: async () => {
        fallbackEvents.push('idle');
      },
    },
    context: {},
    settleMs: 0,
    getModel: async () => {
      fallbackEvents.push('model');
      return { id: 'model-a', provider: 'p' };
    },
    question: '我想测试一下会话会不会重新命名',
    complete: async (_model, _context, options) => {
      sessionIds.push(options.sessionId);
      fallbackEvents.push('request');
      attempts += 1;
      if (attempts === 1) throw new Error('429 rate limited');
      return answer('测试会话自动重命名');
    },
    onAttemptError: (info) => errors.push(info),
  });
  assert.equal(fallbackTitle, '测试会话自动重命名');
  assert.ok(sessionIds[0]);
  assert.equal(sessionIds[1], sessionIds[0]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].attempt, 1);
  assert.match(errors[0].error, /429/);
  assert.deepEqual(fallbackEvents, [
    'model',
    'request',
    'idle',
    'idle',
    'model',
    'request',
  ]);
});
