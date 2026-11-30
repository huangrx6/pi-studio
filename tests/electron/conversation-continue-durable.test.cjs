const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

test('Pi Durable 流式中断与 continue 续跑保持上下文干净且不重复用户消息', async () => {
  const durable = await import('@earendil-works/pi-durable');
  const piAi = await import('@earendil-works/pi-ai');
  const {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
    fauxThinking,
  } = await import('@earendil-works/pi-ai/providers/faux');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const { deriveContinueState } = require('../../electron/main/runtime/conversations.cjs');

  const faux = fauxProvider({
    tokensPerSecond: 30,
    models: [{ id: 'faux-1', reasoning: true }],
  });
  const seenContexts = [];
  let resolveSecondPrompt;
  const firstPromptStarted = new Promise((resolve) => {
    resolveSecondPrompt = resolve;
  });

  faux.setResponses([
    () => {
      resolveSecondPrompt();
      return fauxAssistantMessage([
        fauxThinking('第一段思考内容会在中断前写出足够多的 token 用于触发 partial 落盘保存。'),
        fauxText('第一段尚未写完的回答内容……'),
      ]);
    },
    (context) => {
      seenContexts.push(context);
      return fauxAssistantMessage([
        fauxThinking('继续后重新推理'),
        fauxText('这是中断后继续生成的完整回答。'),
      ]);
    },
  ]);

  const models = piAi.createModels();
  models.setProvider(faux.provider);
  const registry = durable.createRegistry();
  const harness = await durable.Harness.open(
    new durable.MemoryStorage(),
    {
      registry,
      models,
      settings: { progress: { partialIntervalMs: 10 } },
    },
    BACKGROUND_CONTEXT,
  );

  try {
    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          model: { provider: faux.provider.id, modelId: 'faux-1' },
          thinkingLevel: 'medium',
        },
      },
      BACKGROUND_CONTEXT,
    );

    const watch = await conversation.watch(BACKGROUND_CONTEXT);
    let resolvePartial;
    const partialCommitted = new Promise((resolve) => {
      resolvePartial = resolve;
    });
    watch.start((call) => {
      if (call.kind !== 'value') return;
      const gen = call.value?.docs?.['pi.live']?.generation?.message;
      if (gen?.content?.some((block) => block.type === 'thinking' && block.thinking.length > 0)) {
        resolvePartial();
      }
    });

    const first = await conversation.submit({
      type: 'input',
      requestId: 'req-1',
      entry: { kind: 'studio.user', data: { displayText: '测试中断恢复' } },
      content: '测试中断恢复',
    }, BACKGROUND_CONTEXT);

    await firstPromptStarted;
    await partialCommitted;
    await watch.stop();
    await conversation.abort(BACKGROUND_CONTEXT);
    const firstSettled = await first.wait(BACKGROUND_CONTEXT);
    assert.equal(firstSettled.status, 'unanswered');
    assert.equal(firstSettled.reason, 'aborted');

    const interruptedContext = await conversation.context(BACKGROUND_CONTEXT);
    assert.deepEqual(
      deriveContinueState(interruptedContext, { runFailure: { reason: 'aborted' } }, false),
      { canContinue: true, continueReason: 'aborted' },
    );
    // 无 liveSnapshot（例如重启/进程崩溃后恢复）也必须派生出 aborted
    assert.deepEqual(
      deriveContinueState(interruptedContext, undefined, false),
      { canContinue: true, continueReason: 'aborted' },
    );
    assert.equal(interruptedContext.messages.at(-1)?.role, 'user');
    assert.equal(
      interruptedContext.entries.some((entry) => (
        entry.kind === 'pi.assistant' && entry.model?.[0]?.stopReason === 'aborted'
      )),
      true,
    );

    const continued = await conversation.submit({
      type: 'continue',
      requestId: 'req-continue-1',
    }, BACKGROUND_CONTEXT);
    const settled = await continued.wait(BACKGROUND_CONTEXT);
    assert.equal(settled.status, 'done');

    assert.equal(seenContexts.length, 1);
    const sentMessages = seenContexts[0].messages;
    assert.equal(sentMessages.filter((message) => message.role === 'user').length, 1);
    assert.equal(
      sentMessages.some((message) => message.role === 'assistant' && message.stopReason === 'aborted'),
      false,
    );

    const completedContext = await conversation.context(BACKGROUND_CONTEXT);
    assert.deepEqual(
      deriveContinueState(completedContext, undefined, false),
      { canContinue: false, continueReason: undefined },
    );
    assert.equal(completedContext.messages.at(-1)?.role, 'assistant');
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test('工具调用中途被中断时 toolCall 与 toolResult 严格成对且不产生孤立 tool_result', async () => {
  const durable = await import('@earendil-works/pi-durable');
  const { orderToolResults } = await import(
    pathToFileURL(path.resolve(__dirname, '../../node_modules/@earendil-works/pi-durable/dist/harness/context.js')).href
  );
  const piAi = await import('@earendil-works/pi-ai');
  const {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
    fauxToolCall,
  } = await import('@earendil-works/pi-ai/providers/faux');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const { deriveContinueState } = require('../../electron/main/runtime/conversations.cjs');

  let resolveSecondToolRunning;
  const secondToolRunning = new Promise((resolve) => {
    resolveSecondToolRunning = resolve;
  });

  const fastTool = durable.defineTool({
    name: 'fast_lookup',
    description: 'Fast tool returning immediately',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({
      output: [{ type: 'text', text: 'fast-done' }],
    }),
  });

  const slowTool = durable.defineTool({
    name: 'slow_scan',
    description: 'Slow tool waiting until aborted',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async (_args, _api, context) => {
      resolveSecondToolRunning();
      await new Promise((resolve) => {
        if (context.abortSignal?.aborted) {
          resolve();
          return;
        }
        context.abortSignal?.addEventListener('abort', resolve, { once: true });
      });
      return {
        isError: true,
        output: [{ type: 'text', text: 'aborted' }],
      };
    },
  });

  const registry = durable.createRegistry();
  registry.install(durable.defineExtension({
    name: 'continue-test-tools',
    tools: [fastTool, slowTool],
  }));

  const faux = fauxProvider({
    models: [{ id: 'faux-tools' }],
  });
  const seenContexts = [];
  faux.setResponses([
    fauxAssistantMessage([
      fauxToolCall('fast_lookup', {}, { id: 'call-1' }),
      fauxToolCall('slow_scan', {}, { id: 'call-2' }),
    ], { stopReason: 'toolUse' }),
    (context) => {
      seenContexts.push(context);
      return fauxAssistantMessage([fauxText('已结合工具结果继续完成。')]);
    },
  ]);

  const models = piAi.createModels();
  models.setProvider(faux.provider);
  const harness = await durable.Harness.open(
    new durable.MemoryStorage(),
    { registry, models },
    BACKGROUND_CONTEXT,
  );

  try {
    const conversation = await harness.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: {
          model: { provider: faux.provider.id, modelId: 'faux-tools' },
          tools: [fastTool, slowTool],
        },
      },
      BACKGROUND_CONTEXT,
    );

    const watch = await conversation.watch(BACKGROUND_CONTEXT);
    let resolveFirstToolDone;
    const firstToolDone = new Promise((resolve) => {
      resolveFirstToolDone = resolve;
    });
    watch.start((call) => {
      if (call.kind !== 'value') return;
      const tools = call.value?.docs?.['pi.live']?.tools;
      if (Array.isArray(tools) && tools.some((slot) => slot.callId === 'call-1' && slot.status === 'done')) {
        resolveFirstToolDone();
      }
    });

    const first = await conversation.submit({
      type: 'input',
      requestId: 'req-tools-1',
      entry: { kind: 'studio.user', data: { displayText: '执行两个工具' } },
      content: '执行两个工具',
    }, BACKGROUND_CONTEXT);

    await Promise.all([firstToolDone, secondToolRunning]);
    await watch.stop();
    await conversation.abort(BACKGROUND_CONTEXT);
    const firstSettled = await first.wait(BACKGROUND_CONTEXT);
    assert.equal(firstSettled.status, 'unanswered');
    assert.equal(firstSettled.reason, 'aborted');

    const ctxAfterAbort = await conversation.context(BACKGROUND_CONTEXT);
    assert.deepEqual(
      deriveContinueState(ctxAfterAbort, { runFailure: { reason: 'aborted' } }, false),
      { canContinue: true, continueReason: 'aborted' },
    );
    // 模拟重启恢复后没有 liveSnapshot 时，依靠 pi.tool-result 的 diagnostics.code 仍能识别 aborted
    assert.deepEqual(
      deriveContinueState(ctxAfterAbort, undefined, false),
      { canContinue: true, continueReason: 'aborted' },
    );

    const assistantToolIndex = ctxAfterAbort.messages.findIndex(
      (message) => message.role === 'assistant' && message.stopReason === 'toolUse',
    );
    assert.ok(assistantToolIndex >= 0, '保留发起工具调用的 assistant 消息');
    const tailResults = ctxAfterAbort.messages.slice(assistantToolIndex + 1);
    assert.equal(tailResults.length, 2);
    assert.deepEqual(
      tailResults.map((message) => ({
        role: message.role,
        toolCallId: message.toolCallId,
        isError: message.isError,
      })),
      [
        { role: 'toolResult', toolCallId: 'call-1', isError: false },
        { role: 'toolResult', toolCallId: 'call-2', isError: true },
      ],
    );
    assert.equal(
      tailResults[0].content.some((block) => block.type === 'text' && block.text.includes('fast-done')),
      true,
      '已完成的工具结果必须完整保留',
    );

    const continued = await conversation.submit({
      type: 'continue',
      requestId: 'req-tools-continue',
    }, BACKGROUND_CONTEXT);
    const settled = await continued.wait(BACKGROUND_CONTEXT);
    assert.equal(settled.status, 'done');

    assert.equal(seenContexts.length, 1);
    const modelInput = seenContexts[0].messages;
    const callIds = new Set();
    let sawFastDoneInModelInput = false;
    for (const message of modelInput) {
      if (message.role === 'assistant') {
        for (const block of message.content) {
          if (block.type === 'toolCall') callIds.add(block.id);
        }
      } else if (message.role === 'toolResult') {
        assert.equal(callIds.has(message.toolCallId), true, '不能出现孤立 toolResult');
        if (message.toolCallId === 'call-1' && !message.isError) {
          sawFastDoneInModelInput = message.content.some(
            (block) => block.type === 'text' && block.text.includes('fast-done'),
          );
        }
      }
    }
    assert.equal(sawFastDoneInModelInput, true, '续跑传给模型的上下文必须保留前面已完成的工具结果');

    // 额外守卫：orderToolResults 仅丢弃无配对 toolCall 的孤立 toolResult，保留有效已完成结果
    const ordered = orderToolResults([
      { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 1 },
      {
        role: 'toolResult',
        toolCallId: 'orphan-before',
        toolName: 'fast_lookup',
        content: [{ type: 'text', text: 'orphan-1' }],
        isError: true,
        timestamp: 2,
      },
      {
        role: 'assistant',
        stopReason: 'toolUse',
        content: [{ type: 'toolCall', id: 'valid-call', name: 'fast_lookup', arguments: {} }],
        timestamp: 3,
      },
      {
        role: 'toolResult',
        toolCallId: 'valid-call',
        toolName: 'fast_lookup',
        content: [{ type: 'text', text: 'kept-valid-result' }],
        isError: false,
        timestamp: 4,
      },
      {
        role: 'toolResult',
        toolCallId: 'orphan-after',
        toolName: 'slow_scan',
        content: [{ type: 'text', text: 'orphan-2' }],
        isError: true,
        timestamp: 5,
      },
    ]);
    const keptResults = ordered.filter((message) => message.role === 'toolResult');
    assert.equal(keptResults.length, 1);
    assert.equal(keptResults[0].toolCallId, 'valid-call');
    assert.equal(keptResults[0].content[0].text, 'kept-valid-result');
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
});

test('SQLite 持久化跨实例重启后仍可派生 aborted 并无缝 continue 续跑', async (t) => {
  const durable = await import('@earendil-works/pi-durable');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const piAi = await import('@earendil-works/pi-ai');
  const {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
    fauxThinking,
  } = await import('@earendil-works/pi-ai/providers/faux');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const { deriveContinueState } = require('../../electron/main/runtime/conversations.cjs');
  const durableView = require('../../electron/main/runtime/view.cjs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-sqlite-restart-'));
  const dbPath = path.join(tmpDir, 'durable.sqlite');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ── 实例 1：写入提问并在思考流式中断后销毁整个运行时 ──
  let conversationId;
  {
    const faux1 = fauxProvider({
      tokensPerSecond: 30,
      models: [{ id: 'faux-sqlite', reasoning: true }],
    });
    let resolveStarted;
    const started = new Promise((resolve) => {
      resolveStarted = resolve;
    });
    faux1.setResponses([
      () => {
        resolveStarted();
        return fauxAssistantMessage([
          fauxThinking('在重启前写出部分思考内容以触发 partial 落盘保存。'),
          fauxText('重启前未完成的回复……'),
        ]);
      },
    ]);
    const models1 = piAi.createModels();
    models1.setProvider(faux1.provider);
    const storage1 = await openNodeSqliteStorage(dbPath);
    const harness1 = await durable.Harness.open(
      storage1,
      {
        registry: durable.createRegistry(),
        models: models1,
        settings: { progress: { partialIntervalMs: 10 } },
      },
      BACKGROUND_CONTEXT,
    );

    try {
      const conv1 = await harness1.createConversation(
        {
          ownership: { kind: 'ownerless' },
          agent: {
            model: { provider: faux1.provider.id, modelId: 'faux-sqlite' },
            thinkingLevel: 'medium',
          },
        },
        BACKGROUND_CONTEXT,
      );
      conversationId = conv1.id;

      const watch1 = await conv1.watch(BACKGROUND_CONTEXT);
      let resolvePartial;
      const partialReady = new Promise((resolve) => {
        resolvePartial = resolve;
      });
      watch1.start((call) => {
        if (call.kind !== 'value') return;
        const gen = call.value?.docs?.['pi.live']?.generation?.message;
        if (gen?.content?.some((block) => block.type === 'thinking' && block.thinking.length > 0)) {
          resolvePartial();
        }
      });

      const first = await conv1.submit({
        type: 'input',
        requestId: 'sqlite-req-1',
        entry: { kind: 'studio.user', data: { displayText: '重启前的问题' } },
        content: '重启前的问题',
      }, BACKGROUND_CONTEXT);

      await started;
      await partialReady;
      await watch1.stop();
      await conv1.abort(BACKGROUND_CONTEXT);
      const firstSettled = await first.wait(BACKGROUND_CONTEXT);
      assert.equal(firstSettled.status, 'unanswered');
      assert.equal(firstSettled.reason, 'aborted');
    } finally {
      await harness1.close(BACKGROUND_CONTEXT);
      await storage1.close?.(BACKGROUND_CONTEXT);
    }
  }

  // ── 实例 2：在同一 SQLite 文件重新打开全新 Harness 与 Storage ──
  const faux2 = fauxProvider({
    models: [{ id: 'faux-sqlite', reasoning: true }],
  });
  const seenAfterRestart = [];
  faux2.setResponses([
    (context) => {
      seenAfterRestart.push(context);
      return fauxAssistantMessage([fauxText('应用重启后重新生成成功。')]);
    },
  ]);
  const models2 = piAi.createModels();
  models2.setProvider(faux2.provider);
  const storage2 = await openNodeSqliteStorage(dbPath);
  const harness2 = await durable.Harness.open(
    storage2,
    { registry: durable.createRegistry(), models: models2 },
    BACKGROUND_CONTEXT,
  );

  try {
    const conv2 = await harness2.conversation(conversationId, BACKGROUND_CONTEXT);
    assert.ok(conv2, '重新打开后应能找回同一 Durable 会话');
    const watch2 = await conv2.watch(BACKGROUND_CONTEXT);
    const live2 = durableView.liveFromView(watch2.value);
    await watch2.stop();

    const ctx2 = await conv2.context(BACKGROUND_CONTEXT);
    assert.equal(Boolean(live2.run), false);
    assert.deepEqual(
      deriveContinueState(ctx2, live2, false),
      { canContinue: true, continueReason: 'aborted' },
    );
    assert.deepEqual(
      deriveContinueState(ctx2, undefined, false),
      { canContinue: true, continueReason: 'aborted' },
    );

    const continued = await conv2.submit({
      type: 'continue',
      requestId: 'sqlite-continue-after-restart',
    }, BACKGROUND_CONTEXT);
    const settled = await continued.wait(BACKGROUND_CONTEXT);
    assert.equal(settled.status, 'done');

    assert.equal(seenAfterRestart.length, 1);
    assert.equal(
      seenAfterRestart[0].messages.filter((message) => message.role === 'user').length,
      1,
    );
    assert.equal(
      seenAfterRestart[0].messages.some((message) => message.role === 'assistant' && message.stopReason === 'aborted'),
      false,
    );

    const doneCtx = await conv2.context(BACKGROUND_CONTEXT);
    assert.deepEqual(
      deriveContinueState(doneCtx, undefined, false),
      { canContinue: false, continueReason: undefined },
    );
  } finally {
    await harness2.close(BACKGROUND_CONTEXT);
    await storage2.close?.(BACKGROUND_CONTEXT);
  }
});

test('SQLite 进程在 running 中途硬崩溃留下的残缺状态不会被误判为 canContinue', async (t) => {
  const durable = await import('@earendil-works/pi-durable');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const piAi = await import('@earendil-works/pi-ai');
  const {
    fauxAssistantMessage,
    fauxProvider,
    fauxText,
  } = await import('@earendil-works/pi-ai/providers/faux');
  const { BACKGROUND_CONTEXT } = await import('@earendil-works/chord/context');
  const { deriveContinueState } = require('../../electron/main/runtime/conversations.cjs');
  const durableView = require('../../electron/main/runtime/view.cjs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-studio-sqlite-crash-'));
  const liveDbPath = path.join(tmpDir, 'live.sqlite');
  const crashCopyPath = path.join(tmpDir, 'crashed.sqlite');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const faux = fauxProvider({
    models: [{ id: 'faux-crash' }],
  });
  let releasePending;
  const pendingModel = new Promise((resolve) => {
    releasePending = resolve;
  });
  faux.setResponses([
    async (_context, options) => {
      await new Promise((resolve) => {
        pendingModel.then(resolve);
        options?.signal?.addEventListener('abort', resolve, { once: true });
      });
      return fauxAssistantMessage([fauxText('aborted')], { stopReason: 'aborted' });
    },
  ]);

  const models = piAi.createModels();
  models.setProvider(faux.provider);
  const storage1 = await openNodeSqliteStorage(liveDbPath);
  const harness1 = await durable.Harness.open(
    storage1,
    { registry: durable.createRegistry(), models },
    BACKGROUND_CONTEXT,
  );

  let conversationId;
  try {
    const conv1 = await harness1.createConversation(
      {
        ownership: { kind: 'ownerless' },
        agent: { model: { provider: faux.provider.id, modelId: 'faux-crash' } },
      },
      BACKGROUND_CONTEXT,
    );
    conversationId = conv1.id;

    const watch1 = await conv1.watch(BACKGROUND_CONTEXT);
    let resolveRunCommitted;
    const runCommitted = new Promise((resolve) => {
      resolveRunCommitted = resolve;
    });
    if (watch1.value?.docs?.['pi.live']?.run) resolveRunCommitted();
    watch1.start((call) => {
      if (call.kind === 'value' && call.value?.docs?.['pi.live']?.run) {
        resolveRunCommitted();
      }
    });

    await conv1.submit({
      type: 'input',
      requestId: 'crash-req-1',
      entry: { kind: 'studio.user', data: { displayText: '运行中途崩溃' } },
      content: '运行中途崩溃',
    }, BACKGROUND_CONTEXT);

    await runCommitted;
    await watch1.stop();

    // 在 running 未收尾时直接拍下 SQLite（含 -wal/-shm）快照，模拟 SIGKILL 硬崩溃现场
    for (const suffix of ['', '-wal', '-shm']) {
      const src = `${liveDbPath}${suffix}`;
      if (fs.existsSync(src)) fs.copyFileSync(src, `${crashCopyPath}${suffix}`);
    }
  } finally {
    releasePending();
    await harness1.close(BACKGROUND_CONTEXT);
    await storage1.close?.(BACKGROUND_CONTEXT);
  }

  // 以只读模式检查崩溃现场：run 仍在运行中，deriveContinueState 绝不能误判为 canContinue
  const storageCrash = await openNodeSqliteStorage(crashCopyPath);
  const harnessCrash = await durable.Harness.open(
    storageCrash,
    { registry: durable.createRegistry(), models, readOnly: true },
    BACKGROUND_CONTEXT,
  );
  try {
    const convCrash = await harnessCrash.conversation(conversationId, BACKGROUND_CONTEXT);
    const watchCrash = await convCrash.watch(BACKGROUND_CONTEXT);
    const liveCrash = durableView.liveFromView(watchCrash.value);
    await watchCrash.stop();

    const ctxCrash = await convCrash.context(BACKGROUND_CONTEXT);
    const isRunning = Boolean(liveCrash.run);
    assert.equal(isRunning, true, '崩溃快照里 pi.live.run 仍应处于运行态');
    assert.deepEqual(
      deriveContinueState(ctxCrash, liveCrash, isRunning),
      { canContinue: false, continueReason: undefined },
    );
  } finally {
    await harnessCrash.close(BACKGROUND_CONTEXT);
    await storageCrash.close?.(BACKGROUND_CONTEXT);
  }
});
