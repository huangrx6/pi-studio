/**
 * Conversation IPC.
 *
 * This is a domain API over Pi Durable rather than a compatibility adapter for
 * the former AgentSession protocol. Renderer clients receive stable DTOs and
 * can always recover from a fresh snapshot after reconnecting.
 */

const { ipcMain, webContents } = require('electron');
const {
  abortConversation,
  compactConversation,
  composerResources,
  configureConversation,
  continueConversation,
  conversationAction,
  conversationAvailable,
  conversationPage,
  conversationSearch,
  conversationSnapshot,
  conversationTodo,
  conversationTodoHistory,
  conversationTodoHistoryDelete,
  conversationRequestTrace,
  createConversation,
  editConversation,
  listWorkspaces,
  outline,
  refreshRuntimeState,
  stopConversationWatch,
  submitConversation,
  subscribeConversation,
  taskGraph,
} = require('../../runtime/conversations.cjs');
const {
  ExtensionDataViewError,
  availableExtensionRow,
  closeAllExtensionDataViewServices,
  closeExtensionDataViewServices,
  contributionId,
  createExtensionDataViewService,
  executeStudioExtensionCommand,
  extensionDataSource,
  extensionUiSnapshot,
  normalizeContentList,
  registerExtensionDataViewService,
  waitForStudioExtensionsIdle,
} = require('../extensions/index.cjs');
const {
  deleteSubagentChild,
  listSubagentChildren,
  replySubagentSupervisor,
  subagentTranscript,
} = require('../subagents/index.cjs');
const {
  getDurableRuntime,
  reconcileRuntimeForWorkspace,
} = require('../../runtime/durable-runtime.cjs');
const { publishMenuBarEvent } = require('../../services/menu-bar/events.cjs');

const STREAM_UPDATE_COALESCE_MS = 33;

// The terminal Durable event owns the tray transition, even for a slow abort.
const menuBarRuns = new Map();

/** Interrupt one Durable run and keep every presentation surface in sync. */
async function interruptConversation(id) {
  if (typeof id !== 'string' || !id) throw new Error('会话参数无效');
  const run = menuBarRuns.get(id);
  if (run?.interruption) return run.interruption;
  const interruption = abortConversation(id, { waitForCompletion: false });
  if (run) run.interruption = interruption;
  try {
    const result = await interruption;
    if (run && result.wasRunning) run.cancelled = true;
    notifyConversationList();
    return result;
  } finally {
    if (run) run.interruption = undefined;
  }
}

function closeExtensionDataViews(extensionId) {
  return closeExtensionDataViewServices(extensionId);
}

function closeReloadableExtensionDataViews() {
  return closeAllExtensionDataViewServices({ reloading: true });
}

function notifyConversationList() {
  for (const target of webContents.getAllWebContents()) {
    if (!target.isDestroyed() && target.getType?.() !== 'webview') {
      target.send('pi:conversation-list-changed');
    }
  }
}

function notifyConversationTitle({ id, title }) {
  notifyConversationList();
  publishMenuBarEvent({ type: 'title', id, title });
}

/**
 * 每次订阅都会挂一个 destroyed 监听；不登记的话，切换 N 个会话就在同一个
 * webContents 上留 N 个监听器，关窗时还要跑 N 次 stopConversationWatch。
 */
const watchCleanups = new Map();

function watchCleanupKey(sender, id) {
  return `${sender.id}:${id}`;
}

async function releaseConversationResource(sender, key) {
  const resource = watchCleanups.get(key);
  if (!resource) return;
  watchCleanups.delete(key);
  sender.removeListener('destroyed', resource.onDestroyed);
  resource.delivery.dispose();
  // A read in progress may register its watch after the renderer has left.
  if (resource.pending) await resource.pending.catch(() => {});
  await stopConversationWatch(resource.id, resource.owner);
}

function conversationResource(sender, id, key) {
  const existing = watchCleanups.get(key);
  if (existing) return existing;
  const resource = {
    id,
    owner: Symbol('desktop conversation subscription'),
    delivery: createConversationEventDelivery(sender),
    onDestroyed() {
      void releaseConversationResource(sender, key).catch(() => {});
    },
    emit(event) {
      if (watchCleanups.get(key) !== resource) return;
      resource.delivery.publish(event);
      handleConversationLifecycleEvent(event);
    },
    pending: undefined,
  };
  watchCleanups.set(key, resource);
  sender.once('destroyed', resource.onDestroyed);
  return resource;
}

// Deduplicate lifecycle side-effects (menu bar + list refresh) when multiple windows subscribe to one watch.
const handledLifecycleEvents = new WeakSet();

function handleConversationLifecycleEvent(event) {
  if (
    !event
    || (event.type !== 'run.started'
      && event.type !== 'run.completed'
      && event.type !== 'run.failed'
      && event.type !== 'stream.closed')
  ) {
    return;
  }
  if (handledLifecycleEvents.has(event)) return;
  handledLifecycleEvents.add(event);
  if (event.type === 'run.started') {
    notifyConversationList();
    const id = event.conversationId;
    const run = {};
    menuBarRuns.set(id, run);
    run.start = conversationSnapshot(id).then((snapshot) => {
      if (snapshot && menuBarRuns.get(id) === run) {
        publishMenuBarEvent({
          type: 'started',
          id,
          title: snapshot.title,
          cwd: snapshot.cwd,
          requestId: snapshot.requestId,
        });
      }
    }).catch(() => {}).finally(() => { run.start = undefined; });
  } else if (
    (event.type === 'run.completed' || event.type === 'run.failed')
    && !event.payload?.running
  ) {
    const id = event.conversationId;
    const run = menuBarRuns.get(id);
    if (run && !run.finished) {
      run.finished = true;
      const finish = () => {
        if (menuBarRuns.get(id) !== run) return;
        menuBarRuns.delete(id);
        const cancelled = run.cancelled || event.payload?.reason === 'aborted';
        const status = cancelled ? 'cancelled' : event.type === 'run.completed' ? 'done' : 'error';
        publishMenuBarEvent({ type: 'finished', id, status });
      };
      // A short run can finish while its title or its stop acknowledgement is still in flight.
      if (run.start || run.interruption) void Promise.allSettled([run.start, run.interruption]).then(finish);
      else finish();
    }
    notifyConversationList();
  } else if (event.type === 'stream.closed') {
    menuBarRuns.delete(event.conversationId);
  }
}

function createConversationEventDelivery(sender) {
  let pending;
  let timer;

  function send(event) {
    if (sender.isDestroyed?.()) return;
    try {
      sender.send?.('pi:conversation-event', event);
    } catch (error) {
      console.warn('[pi-studio] conversation IPC delivery failed', error);
    }
  }

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    const event = pending;
    pending = undefined;
    return event;
  }

  function startWindow() {
    timer = setTimeout(() => {
      const event = clear();
      if (event) {
        startWindow();
        send(event);
      }
    }, STREAM_UPDATE_COALESCE_MS);
    timer.unref?.();
  }

  return {
    publish(event) {
      if (event.type !== 'assistant.updated') {
        // Every ordered event is a boundary, including messages appended
        // before Durable publishes the corresponding tool or run transition.
        const previous = clear();
        if (previous) send(previous);
        send(event);
      } else if (timer) {
        pending = event;
      } else {
        startWindow();
        send(event);
      }
    },
    dispose: clear,
  };
}

function registerExtensionDataViewIpc(options = {}) {
  const ipc = options.ipcMain || ipcMain;
  const resolveRuntime = options.resolveRuntime || (async (cwd) => (
    cwd
      ? reconcileRuntimeForWorkspace(cwd)
      : getDurableRuntime()
  ));
  const readAvailableExtension = options.availableExtensionRow || availableExtensionRow;
  const readDataSource = options.extensionDataSource || extensionDataSource;
  const waitForExtensions = options.waitForStudioExtensionsIdle || waitForStudioExtensionsIdle;
  const readConversationSnapshot = options.conversationSnapshot || conversationSnapshot;
  const createService = options.createExtensionDataViewService
    || createExtensionDataViewService;
  const cleanupTargets = new WeakSet();
  let service = options.extensionDataViewService;

  const dataViewService = () => {
    if (!service) {
      service = createService({
        normalizeContentList: (value, owner) => (
          normalizeContentList(value, owner, () => undefined, 64)
        ),
      });
    }
    registerExtensionDataViewService(service);
    return service;
  };

  const cleanWhenDestroyed = (target) => {
    if (!target || typeof target.once !== 'function' || cleanupTargets.has(target)) return;
    cleanupTargets.add(target);
    target.once('destroyed', () => {
      void dataViewService().closeForRenderer(target).catch((error) => {
        console.error('[pi-studio] failed to close extension data view', error);
      });
    });
  };

  ipc.handle('pi:extension-data-view-open', async (event, payload = {}) => {
    const sourceId = typeof payload?.sourceId === 'string'
      ? payload.sourceId.slice(0, 220)
      : '';
    const cwd = typeof payload?.cwd === 'string' ? payload.cwd.slice(0, 4_096) : '';
    const sessionId = typeof payload?.sessionId === 'string'
      ? payload.sessionId.slice(0, 100)
      : '';
    const requestedModelRef = typeof payload?.modelRef === 'string'
      && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/\S{1,155}$/.test(payload.modelRef.trim())
      ? payload.modelRef.trim()
      : '';
    if (!sourceId) {
      throw new ExtensionDataViewError('INVALID_DATA_VIEW', '实时数据源 ID 不能为空');
    }

    cleanWhenDestroyed(event.sender);
    const runtime = await resolveRuntime(cwd);
    await waitForExtensions();
    const row = readAvailableExtension(sourceId.split('/', 1)[0]);
    if (!row?.manifest?.contributes?.dataSources?.some(source => contributionId(row, row.scope, source.id) === sourceId)) {
      throw new ExtensionDataViewError('DATA_SOURCE_FORBIDDEN', '实时数据源不存在或所属扩展不可用');
    }
    if (!(row.manifest?.permissions || []).includes('ui.data')) {
      throw new ExtensionDataViewError('DATA_SOURCE_FORBIDDEN', '扩展未声明 ui.data 权限');
    }
    const provider = readDataSource(sourceId)
      || (row.scope === 'builtin'
        ? runtime?.extensionDataSources?.[sourceId]
        : undefined);
    if (!provider || typeof provider.read !== 'function') {
      throw new ExtensionDataViewError('DATA_SOURCE_UNAVAILABLE', '实时数据源当前不可用');
    }
    const panels = row.manifest?.contributes?.panels || [];
    const viewPanel = panels.find(panel => panel.view?.sourceId === sourceId);
    const view = Boolean(viewPanel);
    const viewScope = viewPanel?.view?.scope || 'session';
    let context;
    if (sessionId && !(view && viewScope === 'global')) {
      try {
        const conversation = await readConversationSnapshot(sessionId);
        if (conversation?.model) {
          context = {
            durableSessionId: conversation.durableSessionId,
            sessionTitle: conversation.title,
            model: {
              ...conversation.model,
              ...(requestedModelRef ? { modelRef: requestedModelRef } : {}),
            },
          };
        } else if (conversation?.durableSessionId) {
          context = { durableSessionId: conversation.durableSessionId, sessionTitle: conversation.title };
        }
      } catch {
        // A newly created conversation may not have a Durable handle yet.
      }
    }
    if (!context && requestedModelRef) {
      context = { model: { modelRef: requestedModelRef } };
    }
    if (view && viewScope === 'session' && context?.durableSessionId && !conversationAvailable(context.durableSessionId)) {
      throw new ExtensionDataViewError('DATA_VIEW_CANCELLED', '会话不存在或正在删除');
    }

    return dataViewService().open({
      sourceId,
      extensionId: row.id,
      target: event.sender,
      cwd,
      sessionId,
      context,
      view,
      viewScope,
      viewParams: payload.viewParams,
      owner: {
        manifestId: row.manifest.id,
        scope: row.scope,
      },
      normalizeAction: () => undefined,
    }, provider);
  });

  ipc.handle('pi:extension-data-view-close', async (event, subscriptionId) => {
    if (typeof subscriptionId !== 'string' || !subscriptionId) {
      return { closed: false };
    }
    return dataViewService().close(subscriptionId, event.sender);
  });
  ipc.handle('pi:extension-view-invoke', (event, payload = {}) => (
    dataViewService().invokeView(payload?.subscriptionId, event.sender, payload?.method, payload?.params)
  ));
}

function registerConversationIpc() {
  ipcMain.handle('pi:conversation-list', async () => {
    await refreshRuntimeState();
    return listWorkspaces();
  });

  ipcMain.handle('pi:conversation-create', async (_event, input) => {
    const created = await createConversation(input || {});
    notifyConversationList();
    return created;
  });

  ipcMain.handle('pi:conversation-page', async (_event, { id, limit, turnLimit, cursor, before, after, around } = {}) => (
    conversationPage(id, { limit, turnLimit, cursor, before, after, around })
  ));
  ipcMain.handle('pi:conversation-outline', async (_event, id) => outline(id));
  ipcMain.handle('pi:conversation-search', async (_event, { id, query, limit } = {}) => (
    conversationSearch(id, query, { limit })
  ));
  ipcMain.handle('pi:conversation-request-trace', async (_event, { id, requestId } = {}) => (
    conversationRequestTrace(id, requestId)
  ));
  ipcMain.handle('pi:conversation-todo-history', (_event, options) => conversationTodoHistory(options));
  ipcMain.handle('pi:conversation-todo-history-delete', (_event, options) => conversationTodoHistoryDelete(options));
  ipcMain.handle('pi:conversation-todo', async (_event, id) => conversationTodo(id));
  ipcMain.handle('pi:conversation-snapshot', async (_event, id) => conversationSnapshot(id));

  ipcMain.handle('pi:conversation-subscribe', (event, id) => {
    const sender = event.sender;
    const key = watchCleanupKey(sender, id);
    const resource = conversationResource(sender, id, key);
    resource.pending ??= subscribeConversation(id, resource.owner, resource.emit, notifyConversationTitle)
      .then(snapshot => {
        if (!snapshot) throw new Error('会话不存在');
        return snapshot;
      })
      .catch(error => {
        if (watchCleanups.get(key) === resource) {
          void releaseConversationResource(sender, key).catch(() => {});
        }
        throw error;
      })
      .finally(() => { resource.pending = undefined; });
    return resource.pending;
  });

  ipcMain.handle('pi:conversation-unsubscribe', async (event, id) => {
    await releaseConversationResource(event.sender, watchCleanupKey(event.sender, id));
    return { ok: true };
  });

  ipcMain.handle('pi:conversation-submit', async (_event, input) => {
    const result = await submitConversation(input || {}, {
      onTitleUpdated: notifyConversationTitle,
    });
    try {
      notifyConversationList();
    } catch {
      result.postCommitError ||= '消息已提交，但会话列表暂时无法刷新。';
    }
    return result;
  });

  ipcMain.handle('pi:conversation-edit', async (_event, input) => {
    const result = await editConversation(input || {}, {
      onTitleUpdated: notifyConversationTitle,
    });
    try {
      notifyConversationList();
    } catch {
      // Durable has already admitted the replacement branch. A sidebar
      // refresh failure must not make the renderer treat the resend as lost.
      result.postCommitError ||= '消息已重新发送，但会话列表暂时无法刷新。';
    }
    return result;
  });

  ipcMain.handle('pi:conversation-continue', async (_event, input) => {
    const result = await continueConversation(input || {});
    try {
      notifyConversationList();
    } catch {
      result.postCommitError ||= '已发起继续，但会话列表暂时无法刷新。';
    }
    return result;
  });

  ipcMain.handle('pi:conversation-configure', async (_event, input) => configureConversation(input || {}));
  ipcMain.handle('pi:conversation-compact', async (_event, { id, instructions } = {}) => {
    if (typeof id !== 'string' || !id) throw new Error('会话参数无效');
    const result = await compactConversation(id, instructions);
    notifyConversationList();
    return result;
  });
  ipcMain.handle('pi:conversation-interrupt', async (_event, { id } = {}) => {
    return interruptConversation(id);
  });
  ipcMain.handle('pi:conversation-action', async (_event, input) => {
    const apply = () => conversationAction(input || {});
    const result = input?.kind === 'workspace' && input.action === 'remove'
      ? await require('../plans/index.cjs').planScheduler().removingWorkspace(input.id, apply)
      : await apply();
    notifyConversationList();
    return result;
  });
  ipcMain.handle('pi:conversation-task-graph', async (_event, id) => taskGraph(id));
  ipcMain.handle('pi:conversation-resources', async (_event, input) => composerResources(input || {}));
  ipcMain.handle('pi:conversation-subagents', async (_event, id) => listSubagentChildren(id));
  ipcMain.handle('pi:conversation-subagent-transcript', async (_event, payload = {}) => (
    subagentTranscript(payload.sessionId, payload.childKey, payload)
  ));
  ipcMain.handle('pi:conversation-subagent-delete', async (_event, payload = {}) => {
    const result = await deleteSubagentChild(payload.sessionId, payload.childKey);
    notifyConversationList();
    return result;
  });
  ipcMain.handle('pi:conversation-subagent-reply', async (_event, payload = {}) => {
    const result = await replySubagentSupervisor(
      payload.sessionId,
      payload.childKey,
      payload.requestId,
      payload.message,
    );
    notifyConversationList();
    return result;
  });

  ipcMain.handle('pi:extensions-ui', async (_event, cwd) => {
    if (typeof cwd === 'string' && cwd) await reconcileRuntimeForWorkspace(cwd);
    else await waitForStudioExtensionsIdle();
    return extensionUiSnapshot();
  });
  ipcMain.handle('pi:extensions-command', async (_event, payload = {}) => (
    executeStudioExtensionCommand(payload)
  ));
  registerExtensionDataViewIpc();
}

module.exports = {
  closeReloadableExtensionDataViews,
  closeExtensionDataViews,
  interruptConversation,
  registerConversationIpc,
  registerExtensionDataViewIpc,
};
