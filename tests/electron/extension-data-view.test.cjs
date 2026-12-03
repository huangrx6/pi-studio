const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  ExtensionDataViewService,
  closeAllExtensionDataViewServices,
  closeConversationDataViewServices,
  closeExtensionDataViewServices,
  registerExtensionDataViewService,
} = require('../../electron/main/domains/extensions/extension-data-view.cjs');
const {
  registerExtensionDataViewIpc,
} = require('../../electron/main/domains/conversation/ipc-sessions.cjs');
const {
  EXTENSION_SANDBOX_PREVIEW_URL,
  allowExtensionSubframeNavigation,
  extensionSandboxPreviewContentSecurityPolicy,
  extensionViewContentSecurityPolicy,
  extensionViewUrl,
  isExtensionSandboxPreviewUrl,
  parseExtensionViewUrl,
  normalizeViewEntry,
} = require('../../electron/main/domains/extensions/extension-view.cjs');

const owner = { manifestId: 'metrics', scope: 'builtin' };
const normalizeAction = () => undefined;
const normalizeContentList = (value) => value;

test('plugin view URLs stay confined to the extension ui directory', () => {
  const url = extensionViewUrl('user:demo.plugin', 'ui/index.html');
  assert.equal(url, 'pi-ext://view/user/demo.plugin/index.html');
  assert.deepEqual(parseExtensionViewUrl(url), {
    extensionId: 'user:demo.plugin',
    scope: 'user',
    manifestId: 'demo.plugin',
    relativePath: 'index.html',
  });
  assert.throws(() => normalizeViewEntry('../index.html'), /非法路径段/);
  assert.throws(() => normalizeViewEntry('extension.mjs'), /ui\//);
  assert.throws(() => parseExtensionViewUrl('pi-ext://view/user/demo.plugin/.hidden.json'), /非法段/);
  assert.throws(() => parseExtensionViewUrl('pi-ext://view/user/demo.plugin/../secret.json'), /不完整/);
  assert.equal(isExtensionSandboxPreviewUrl(EXTENSION_SANDBOX_PREVIEW_URL), true);
  assert.equal(isExtensionSandboxPreviewUrl('pi-ext://sandbox/other.html'), false);
  assert.equal(isExtensionSandboxPreviewUrl('pi-ext://sandbox/preview.html?x=1'), false);
  assert.throws(() => parseExtensionViewUrl(EXTENSION_SANDBOX_PREVIEW_URL), /协议不受支持/);
  assert.match(extensionViewContentSecurityPolicy(), /script-src 'self';/);
  assert.match(extensionViewContentSecurityPolicy(), /frame-src pi-ext:\/\/sandbox;/);
  assert.match(extensionSandboxPreviewContentSecurityPolicy(), /default-src 'none'/);
  assert.match(extensionSandboxPreviewContentSecurityPolicy(), /connect-src blob: data:/);
  assert.equal(allowExtensionSubframeNavigation({ currentUrl: '', targetUrl: EXTENSION_SANDBOX_PREVIEW_URL }), true);
  assert.equal(allowExtensionSubframeNavigation({ currentUrl: EXTENSION_SANDBOX_PREVIEW_URL, targetUrl: 'https://example.com' }), false);
  assert.equal(allowExtensionSubframeNavigation({ currentUrl: EXTENSION_SANDBOX_PREVIEW_URL, targetUrl: url }), false);
  assert.equal(allowExtensionSubframeNavigation({ currentUrl: url, targetUrl: EXTENSION_SANDBOX_PREVIEW_URL }), false);
});

function target(id = 1) {
  return {
    id,
    destroyed: false,
    isDestroyed() { return this.destroyed; },
    send(channel, payload) {
      this.events.push({ channel, payload });
    },
    events: [],
  };
}

test('generic plugin view invokes are bound to a live renderer subscription and its context', async () => {
  const service = new ExtensionDataViewService({ normalizeContentList });
  const renderer = target();
  const state = { revision: 0, items: [] };
  let invoked;
  const opened = await service.open({
    owner: { manifestId: 'drawing', scope: 'user' },
    sourceId: 'user:drawing/scene',
    target: renderer,
    sessionId: 'public-session',
    context: { durableSessionId: '7' },
    view: true,
    viewScope: 'session',
  }, {
    read: () => ({ viewData: state }),
    invoke: (context, method, params) => {
      invoked = [context.sessionId, context.durableSessionId, method, params.revision];
      return { ...params, revision: params.revision + 1 };
    },
  });
  assert.equal(opened.snapshot.viewInvocable, true);
  assert.equal(opened.snapshot.viewData.revision, 0);
  await assert.rejects(service.invokeView(opened.subscriptionId, target(2), 'save', state), /无权/);
  await assert.rejects(service.invokeView(opened.subscriptionId, renderer, 'bad method!', state), /方法名无效/);
  assert.equal((await service.invokeView(opened.subscriptionId, renderer, 'save', state)).revision, 1);
  assert.deepEqual(invoked, ['public-session', '7', 'save', 0]);
  await service.close(opened.subscriptionId, renderer);
  await assert.rejects(
    service.invokeView(opened.subscriptionId, renderer, 'save', state),
    (error) => error.code === 'DATA_VIEW_CLOSED' && /失效/.test(error.message),
  );
});

function ipcRendererTarget(id = 1) {
  return Object.assign(new EventEmitter(), {
    id,
    destroyed: false,
    events: [],
    isDestroyed() { return this.destroyed; },
    send(channel, payload) {
      this.events.push({ channel, payload });
    },
  });
}

function metricsExtension(id, permission = true) {
  if (id !== 'builtin:studio-metrics') return undefined;
  return {
    id,
    scope: 'builtin',
    manifest: {
      id: 'studio-metrics',
      permissions: permission ? ['ui.panels', 'ui.data'] : ['ui.panels'],
      contributes: { dataSources: [{ id: 'live' }] },
    },
  };
}

test('opens a live data source, throttles updates and cleans up its provider', async () => {
  const renderer = target();
  let publish;
  let disposed = 0;
  const service = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
    throttleMs: 50,
    clock: () => 1_000,
  });
  const opened = await service.open({
    sourceId: 'builtin:studio-metrics/live',
    extensionId: 'builtin:studio-metrics',
    target: renderer,
    owner,
    normalizeAction,
  }, {
    read: async () => [{ kind: 'metric', id: 'tps', label: 'TPS', value: 12 }],
    subscribe: async (_context, emit) => {
      publish = emit;
      return () => { disposed += 1; };
    },
  });

  assert.equal(opened.snapshot.content[0].value, 12);
  publish([{ kind: 'metric', id: 'tps', label: 'TPS', value: 24 }]);
  publish([{ kind: 'metric', id: 'tps', label: 'TPS', value: 36 }]);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(renderer.events.length, 1);
  assert.equal(renderer.events[0].payload.snapshot.content[0].value, 36);

  await service.close(opened.subscriptionId, renderer);
  assert.equal(disposed, 1);
  assert.equal(service.subscriptions.size, 0);
});

test('an initial synchronous provider update is included in the open snapshot', async () => {
  const renderer = target(9);
  const service = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
    throttleMs: 50,
    clock: () => 1_000,
  });
  const opened = await service.open({
    sourceId: 'user:initial/live',
    extensionId: 'user:initial',
    target: renderer,
    owner,
    normalizeAction,
  }, {
    read: async () => [{ kind: 'text', text: 'initial' }],
    subscribe: async (_context, publish) => {
      publish([{ kind: 'text', text: 'synchronous update' }]);
      return () => {};
    },
  });
  assert.equal(opened.snapshot.content[0].text, 'synchronous update');
  await service.close(opened.subscriptionId, renderer);
});

test('a stuck provider cleanup cannot block extension reload or window close', async () => {
  const renderer = target(2);
  const service = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
    cleanupTimeoutMs: 30,
  });
  const opened = await service.open({
    sourceId: 'user:stuck/live',
    extensionId: 'user:stuck',
    target: renderer,
    owner,
    normalizeAction,
  }, {
    read: async () => [],
    subscribe: async () => () => new Promise(() => {}),
  });

  const startedAt = Date.now();
  await service.close(opened.subscriptionId, renderer);
  assert.ok(Date.now() - startedAt < 500);
  assert.equal(service.subscriptions.size, 0);
});

test('bounds unresolved provider reads and subscriptions and aborts their signals', async () => {
  const readService = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
    providerTimeoutMs: 25,
  });
  let readSignal;
  const readStartedAt = Date.now();
  await assert.rejects(readService.open({
    sourceId: 'user:read-hang/live',
    extensionId: 'user:read-hang',
    target: target(3),
    owner,
    normalizeAction,
  }, {
    read: async (context) => {
      readSignal = context.signal;
      return new Promise(() => {});
    },
  }), (error) => error.code === 'DATA_SOURCE_TIMEOUT' && /读取超时/.test(error.message));
  assert.ok(Date.now() - readStartedAt < 500);
  assert.equal(readSignal.aborted, true);
  assert.equal(readService.subscriptions.size, 0);

  const subscribeService = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
    providerTimeoutMs: 25,
  });
  let subscribeSignal;
  const subscribeStartedAt = Date.now();
  await assert.rejects(subscribeService.open({
    sourceId: 'user:subscribe-hang/live',
    extensionId: 'user:subscribe-hang',
    target: target(4),
    owner,
    normalizeAction,
  }, {
    read: async () => [],
    subscribe: async (context) => {
      subscribeSignal = context.signal;
      return new Promise(() => {});
    },
  }), (error) => error.code === 'DATA_SOURCE_TIMEOUT' && /订阅超时/.test(error.message));
  assert.ok(Date.now() - subscribeStartedAt < 500);
  assert.equal(subscribeSignal.aborted, true);
  assert.equal(subscribeService.subscriptions.size, 0);
});

test('invokeView uses a dedicated invoke timeout, supports provider overrides, and aborts on close', async () => {
  const defaultService = new ExtensionDataViewService({ normalizeContentList });
  assert.equal(defaultService.providerTimeoutMs, 5_000);
  assert.equal(defaultService.invokeTimeoutMs, 60_000);

  const timedService = new ExtensionDataViewService({
    normalizeContentList,
    invokeTimeoutMs: 30,
  });
  const renderer = target(6);
  const opened = await timedService.open({
    sourceId: 'user:notes/library-data',
    extensionId: 'user:notes',
    target: renderer,
    owner,
    view: true,
    normalizeAction,
  }, {
    read: async () => ({ viewData: { ok: true } }),
    invokeTimeoutMs: (method) => (method === 'chooseDirectory' ? null : undefined),
    invoke: async (_ctx, method) => {
      if (method === 'chooseDirectory') {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return { picked: true };
      }
      return new Promise(() => {});
    },
  });

  // Interactive methods opting out of fixed wall-clock timeout succeed beyond invokeTimeoutMs.
  assert.deepEqual(
    await timedService.invokeView(opened.subscriptionId, renderer, 'chooseDirectory', {}),
    { picked: true },
  );

  // Regular slow RPCs time out with sourceId and method context.
  await assert.rejects(
    timedService.invokeView(opened.subscriptionId, renderer, 'slowSearch', {}),
    (error) => error.code === 'DATA_SOURCE_TIMEOUT'
      && /user:notes\/library-data · slowSearch/.test(error.message),
  );

  // Closing the view immediately aborts an in-flight long invoke without waiting for timeout.
  const longService = new ExtensionDataViewService({ normalizeContentList, invokeTimeoutMs: 60_000 });
  const longOpened = await longService.open({
    sourceId: 'user:notes/library-data',
    extensionId: 'user:notes',
    target: renderer,
    owner,
    view: true,
    normalizeAction,
  }, {
    read: async () => ({ viewData: { ok: true } }),
    invoke: async () => new Promise(() => {}),
  });
  const inflight = longService.invokeView(longOpened.subscriptionId, renderer, 'chooseDirectory', {});
  const closeStarted = Date.now();
  await longService.close(longOpened.subscriptionId, renderer);
  await assert.rejects(inflight, /已关闭/);
  assert.ok(Date.now() - closeStarted < 500);
  await timedService.closeAll();
});

test('unsubscribes a subscription that resolves after its open deadline', async () => {
  const renderer = target(5);
  let resolveSubscribe;
  let disposed = 0;
  let signal;
  const service = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
    providerTimeoutMs: 25,
    cleanupTimeoutMs: 50,
  });

  await assert.rejects(service.open({
    sourceId: 'user:late-subscribe/live',
    extensionId: 'user:late-subscribe',
    target: renderer,
    owner,
    normalizeAction,
  }, {
    read: async () => [],
    subscribe: async (context) => {
      signal = context.signal;
      return new Promise((resolve) => {
        resolveSubscribe = resolve;
      });
    },
  }), (error) => error.code === 'DATA_SOURCE_TIMEOUT');

  assert.equal(signal.aborted, true);
  resolveSubscribe(() => { disposed += 1; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(disposed, 1);
  assert.equal(service.subscriptions.size, 0);
});

test('closes every subscription for a destroyed renderer or extension', async () => {
  const first = target(10);
  const second = target(20);
  let disposed = 0;
  const service = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
  });
  const provider = {
    read: async () => [],
    subscribe: async () => () => { disposed += 1; },
  };
  await service.open({
    sourceId: 'builtin:studio-metrics/live',
    extensionId: 'builtin:studio-metrics',
    target: first,
    owner,
    normalizeAction,
  }, provider);
  await service.open({
    sourceId: 'user:other/data',
    extensionId: 'user:other',
    target: second,
    owner,
    normalizeAction,
  }, provider);

  await service.closeForRenderer(first);
  assert.equal(service.subscriptions.size, 1);
  await service.closeExtension('user:other');
  assert.equal(service.subscriptions.size, 0);
  assert.equal(disposed, 2);
});

test('only active built-in device providers can retain their subscriptions across a workspace reload', async () => {
  const service = new ExtensionDataViewService({ normalizeContentList });
  let enabled = true;
  const provider = { read: () => [], retainOnReload: () => enabled };
  for (const scope of ['builtin', 'user', 'project']) {
    await service.open({ target: target(), sourceId: scope + ':power/control', owner: { manifestId: 'power', scope } }, provider);
  }
  await service.closeAll({ reloading: true });
  assert.deepEqual([...service.subscriptions.values()].map(sub => sub.owner.scope), ['builtin']);
  enabled = false;
  await service.closeAll({ reloading: true });
  assert.equal(service.subscriptions.size, 0);
  enabled = true;
  await service.open({ target: target(), sourceId: 'builtin:power/control', owner: { manifestId: 'power', scope: 'builtin' } }, provider);
  await service.closeAll();
  assert.equal(service.subscriptions.size, 0);
});

test('registered services close subscriptions for one extension or all extensions', async () => {
  const first = target(41);
  const second = target(42);
  const disposed = [];
  const firstService = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
  });
  const secondService = new ExtensionDataViewService({
    normalizeContentList,
    emit: (surface, channel, payload) => surface.send(channel, payload),
  });
  const unregisterFirst = registerExtensionDataViewService(firstService);
  const unregisterSecond = registerExtensionDataViewService(secondService);

  try {
    await firstService.open({
      sourceId: 'user:first/live',
      extensionId: 'user:first',
      target: first,
      owner,
      normalizeAction,
    }, {
      read: async () => [],
      subscribe: async () => () => { disposed.push('user:first'); },
    });
    await secondService.open({
      sourceId: 'user:second/live',
      extensionId: 'user:second',
      target: second,
      owner,
      normalizeAction,
    }, {
      read: async () => [],
      subscribe: async () => () => { disposed.push('user:second'); },
    });

    await closeExtensionDataViewServices('user:first');
    assert.equal(firstService.subscriptions.size, 0);
    assert.equal(secondService.subscriptions.size, 1);
    assert.deepEqual(disposed, ['user:first']);

    await closeAllExtensionDataViewServices();
    assert.equal(secondService.subscriptions.size, 0);
    assert.deepEqual(disposed, ['user:first', 'user:second']);
  } finally {
    await Promise.all([firstService.closeAll(), secondService.closeAll()]);
    unregisterFirst();
    unregisterSecond();
  }
});

test('deleting a conversation cancels queued view invokes for that conversation alone', async () => {
  const service = new ExtensionDataViewService({ normalizeContentList });
  const unregister = registerExtensionDataViewService(service);
  const renderer = target();
  const payload = { revision: 0, scene: { elements: [] } };
  let writes = 0;
  const provider = {
    read: () => ({ viewData: payload }),
    invoke: () => { writes += 1; return payload; },
  };
  const open = (sessionId, durableSessionId) => service.open({
    owner, target: renderer, sourceId: 'user:drawing/scene', view: true, viewScope: 'session', sessionId, context: { durableSessionId },
  }, provider);
  try {
    const removed = await open('old-public-id', '17');
    const retained = await open('other-public-id', '18');
    const writing = service.invokeView(removed.subscriptionId, renderer, 'save', payload);
    await closeConversationDataViewServices([17]);
    await assert.rejects(writing, /已关闭/);
    assert.equal(writes, 0);
    await service.invokeView(retained.subscriptionId, renderer, 'save', payload);
    assert.equal(writes, 1);
  } finally {
    await service.closeAll();
    unregister();
  }
});

test('rejects invalid live content and cleans up the partial subscription', async () => {
  const renderer = target();
  let disposed = 0;
  const service = new ExtensionDataViewService({
    normalizeContentList: (value) => {
      if (value[0]?.kind === 'html') throw new Error('unsafe content');
      return value;
    },
    emit: (surface, channel, payload) => surface.send(channel, payload),
  });
  await assert.rejects(service.open({
    sourceId: 'user:unsafe/live',
    extensionId: 'user:unsafe',
    target: renderer,
    owner,
    normalizeAction,
  }, {
    read: async () => [{ kind: 'html' }],
    subscribe: async () => () => { disposed += 1; },
  }), /unsafe content/);
  assert.equal(service.subscriptions.size, 0);
});

test('IPC validates ui.data, opens the runtime provider and closes on renderer destruction', async () => {
  const handlers = new Map();
  const renderer = ipcRendererTarget(31);
  let disposed = 0;
  const provider = {
    read: async () => [{ kind: 'text', text: 'live metrics' }],
    subscribe: async () => () => { disposed += 1; },
  };
  const runtime = {
    extensionDataSources: {
      'builtin:studio-metrics/live': provider,
    },
  };
  registerExtensionDataViewIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
    },
    resolveRuntime: async () => runtime,
    availableExtensionRow: metricsExtension,
  });

  const opened = await handlers.get('pi:extension-data-view-open')({
    sender: renderer,
  }, {
    sourceId: 'builtin:studio-metrics/live',
    sessionId: '7',
  });
  assert.equal(opened.snapshot.content[0].text, 'live metrics');
  assert.equal(opened.snapshot.sourceId, 'builtin:studio-metrics/live');
  for (const sourceId of ['builtin:studio-metrics/unknown', 'builtin:other/live']) {
    await assert.rejects(handlers.get('pi:extension-data-view-open')({ sender: renderer }, { sourceId }),
      error => error.code === 'DATA_SOURCE_FORBIDDEN');
  }

  renderer.destroyed = true;
  renderer.emit('destroyed');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(disposed, 1);
  assert.deepEqual(
    await handlers.get('pi:extension-data-view-close')({
      sender: renderer,
    }, opened.subscriptionId),
    { closed: false },
  );
});

test('IPC forwards the current model and session context into live data providers', async () => {
  const handlers = new Map();
  const renderer = ipcRendererTarget(34);
  let providerContext;
  const provider = {
    async read(context) {
      providerContext = context;
      return [{ kind: 'text', text: context.model?.modelRef || 'no model' }];
    },
    subscribe: async () => () => {},
  };
  registerExtensionDataViewIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
    },
    resolveRuntime: async () => ({
      extensionDataSources: {
        'builtin:studio-metrics/live': provider,
      },
    }),
    availableExtensionRow: metricsExtension,
    conversationSnapshot: async () => ({
      id: 'session-context',
      durableSessionId: '42',
      model: {
        modelRef: 'durable/model',
        thinkingLevel: 'high',
      },
    }),
  });

  const opened = await handlers.get('pi:extension-data-view-open')({
    sender: renderer,
  }, {
    sourceId: 'builtin:studio-metrics/live',
    sessionId: 'session-context',
    modelRef: 'openrouter/current-model',
  });
  assert.equal(providerContext.sessionId, 'session-context');
  assert.equal(providerContext.durableSessionId, '42');
  assert.equal(providerContext.model.modelRef, 'openrouter/current-model');
  assert.equal(providerContext.model.thinkingLevel, 'high');
  assert.equal(opened.snapshot.content[0].text, 'openrouter/current-model');
  await handlers.get('pi:extension-data-view-close')({
    sender: renderer,
  }, opened.subscriptionId);
});

test('IPC rejects data sources whose extension lacks ui.data', async () => {
  const handlers = new Map();
  registerExtensionDataViewIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
    },
    resolveRuntime: async () => ({
      extensionDataSources: {
        'builtin:studio-metrics/live': {
          read: async () => [],
        },
      },
    }),
    availableExtensionRow: id => metricsExtension(id, false),
  });

  await assert.rejects(
    handlers.get('pi:extension-data-view-open')({
      sender: ipcRendererTarget(32),
    }, {
      sourceId: 'builtin:studio-metrics/live',
    }),
    (error) => error.code === 'DATA_SOURCE_FORBIDDEN' && /ui\.data/.test(error.message),
  );
});

test('IPC prefers the host provider over a colliding runtime fallback', async () => {
  const handlers = new Map();
  const renderer = ipcRendererTarget(33);
  const runtime = {
    extensionDataSources: {
      'builtin:studio-metrics/live': {
        read: async () => [{ kind: 'text', text: 'runtime fallback' }],
      },
    },
  };
  registerExtensionDataViewIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
    },
    resolveRuntime: async () => runtime,
    availableExtensionRow: metricsExtension,
    extensionDataSource: (sourceId) => (
      sourceId === 'builtin:studio-metrics/live'
        ? {
          read: async () => [{ kind: 'text', text: 'host provider' }],
        }
        : undefined
    ),
  });

  const opened = await handlers.get('pi:extension-data-view-open')({
    sender: renderer,
  }, {
    sourceId: 'builtin:studio-metrics/live',
    sessionId: '8',
  });
  assert.equal(opened.snapshot.content[0].text, 'host provider');
  await handlers.get('pi:extension-data-view-close')({
    sender: renderer,
  }, opened.subscriptionId);
});

test('IPC open waits for in-flight extension reloads instead of failing with DATA_SOURCE_FORBIDDEN', async () => {
  const handlers = new Map();
  const renderer = ipcRendererTarget(36);
  let ready = false;
  let releaseReload;
  const pendingReload = new Promise((resolve) => {
    releaseReload = () => {
      ready = true;
      resolve();
    };
  });

  registerExtensionDataViewIpc({
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler);
      },
    },
    resolveRuntime: async () => ({}),
    waitForStudioExtensionsIdle: () => pendingReload,
    availableExtensionRow: (id) => (ready ? metricsExtension(id) : undefined),
    extensionDataSource: (sourceId) => (
      ready && sourceId === 'builtin:studio-metrics/live'
        ? { read: async () => [{ kind: 'text', text: 'reloaded ok' }] }
        : undefined
    ),
  });

  const openPromise = handlers.get('pi:extension-data-view-open')({
    sender: renderer,
  }, {
    sourceId: 'builtin:studio-metrics/live',
  });
  setTimeout(releaseReload, 15);
  const opened = await openPromise;
  assert.equal(opened.snapshot.content[0].text, 'reloaded ok');
  await handlers.get('pi:extension-data-view-close')({
    sender: renderer,
  }, opened.subscriptionId);
});

test('invokeView distinguishes closed subscriptions (DATA_VIEW_CLOSED) from unauthorized windows (DATA_SOURCE_FORBIDDEN)', async () => {
  const service = new ExtensionDataViewService({ normalizeContentList });
  const ownerRenderer = target(41);
  const otherRenderer = target(42);
  const opened = await service.open({
    sourceId: 'user:notes/library-data',
    extensionId: 'user:notes',
    target: ownerRenderer,
    owner,
    view: true,
    normalizeAction,
  }, {
    read: async () => ({ viewData: { ready: true } }),
    invoke: async (_ctx, method) => ({ ok: true, method }),
  });

  // Cross-window invoke on a live subscription remains forbidden.
  await assert.rejects(
    service.invokeView(opened.subscriptionId, otherRenderer, 'writeDraft', {}),
    (error) => error.code === 'DATA_SOURCE_FORBIDDEN',
  );

  // Closing the subscription (e.g. during reload) surfaces DATA_VIEW_CLOSED instead of DATA_SOURCE_FORBIDDEN.
  await service.closeAll({ reloading: true });
  await assert.rejects(
    service.invokeView(opened.subscriptionId, ownerRenderer, 'writeDraft', {}),
    (error) => error.code === 'DATA_VIEW_CLOSED',
  );
  await assert.rejects(
    service.invokeView('missing-subscription-id', ownerRenderer, 'writeDraft', {}),
    (error) => error.code === 'DATA_VIEW_CLOSED',
  );
});
