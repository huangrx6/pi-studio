/** Temporary chat transcripts belong to a separate Pi Durable namespace in the Studio database. */

const os = require('node:os');
const { serializeMessage } = require('../../core/serialize.cjs');
const { databasePath, getStudioDatabase } = require('../../core/studio-db.cjs');
const { getConversationTitleSettings, getTemporaryHarnessProfile } = require('../../core/app-settings.cjs');
const { getWindow } = require('../../core/state.cjs');
const {
  enabledRuntimeModel,
  getStudioModelsRuntime,
  getStudioModelsRuntimeSync,
  modelInfo,
  modelInfoFor,
  runtimeModelFor,
  splitModelRef,
} = require('../models/index.cjs');
const { generateConversationTitleAsync } = require('../conversation/index.cjs');
const { getDurableRuntime, sanitizedShellEnv } = require('../../runtime/durable-runtime.cjs');
const { openDurableStorage } = require('../../runtime/durable-storage.cjs');
const durableView = require('../../runtime/view.cjs');
const { releaseProviderSession } = require('../../runtime/provider-session.cjs');
const { temporarySafeExtensions } = require('../extensions/index.cjs');
const { temporaryRuntimeSelection } = require('../tools/index.cjs');
const {
  composerCapabilityCatalog,
  extractReferencedPluginIds,
  readableCapabilityReferences,
  resolveCapabilityReferences,
} = require('../../runtime/composer-capabilities.cjs');
const { readPluginIcon } = require('../plugins/index.cjs');
const { evaluateTemporaryToolCall, requestPolicyConfirmation } = require('../permissions/index.cjs');
const { createSecretAwareRegistry, redactToolSecrets, resolveToolSecrets } = require('../secrets/index.cjs');
const { CODING_RULES, toolGuidance } = require('../harness/index.cjs');

const chats = new Map();
const pendingTitleGenerations = new Set();
let temporaryRuntime;
let temporaryOpening;

function broadcastTemporaryEvent(payload) {
  try {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('pi:temporary-event', payload);
    }
  } catch {
    // Ignore broadcast failures when running outside a BrowserWindow (e.g. unit tests).
  }
}

function summarizeTemporaryRow(row) {
  if (!row) return null;
  const { durableId, hasImages, ...summary } = row;
  return summary;
}

function buildDefaultInstructions(hasTools) {
  return [
    'You are Pi in a temporary chat inside Weave.',
    hasTools
      ? 'Answer directly in the user language. No workspace files are attached, but read-only user plugin tools are available when helpful.'
      : 'Answer directly in the user language. No workspace is attached and no tools are available.',
    'This conversation and its images are saved in local temporary chat history, separately from workspace conversations.',
  ].join('\n');
}

function buildHarnessInstructions(tools, harnessProfile) {
  if (!harnessProfile) return buildDefaultInstructions(tools.length > 0);
  const sections = harnessProfile.sections || {};
  const overrides = harnessProfile.sectionOverrides || {};
  const parts = [];
  if (sections.preamble !== false) {
    parts.push(
      overrides.preamble?.trim()
      || [
        'You are Pi in a temporary chat inside Weave.',
        tools.length > 0
          ? 'Answer directly in the user language. Use the configured tools and MCP services only when helpful.'
          : 'Answer directly in the user language. No workspace is attached and no tools are available.',
      ].join('\n'),
    );
  }
  if (sections.tools !== false && tools.length > 0) {
    parts.push(overrides.tools?.trim() || toolGuidance({ agent: { tools } }, harnessProfile));
  }
  if (sections.rules !== false) {
    parts.push(overrides.rules?.trim() || CODING_RULES);
  }
  if (sections.addendum !== false) {
    const addendum = overrides.addendum?.trim() || String(harnessProfile.customInstructions || '').trim();
    if (addendum) parts.push(addendum);
  }
  parts.push('This conversation and its images are saved in local temporary chat history, separately from workspace conversations.');
  return parts.filter(Boolean).join('\n\n');
}

function createTemporaryPermissionsExtension(durable) {
  return durable.defineExtension({
    name: 'studio-temporary-permissions',
    hooks: [
      durable.hook(durable.ToolTask, {
        async beforeTool(call) {
          const secrets = await resolveToolSecrets(call.arguments || {});
          const evaluatedCall = secrets.expanded
            ? { ...call, arguments: secrets.arguments }
            : call;
          const evaluation = await evaluateTemporaryToolCall(evaluatedCall);
          if (evaluation.decision === 'allow' && !secrets.expanded) return;
          if (evaluation.decision === 'deny') {
            return {
              block: secrets.redact(
                `${evaluation.hardProtection?.title || '操作被权限策略拒绝'}：${evaluation.explanation}`,
              ),
            };
          }
          const response = await requestPolicyConfirmation(secrets.redact({
            sessionId: '',
            cwd: evaluation.cwd,
            tool: call.name,
            decision: 'ask',
            explanation: secrets.expanded ? '工具将收到密钥原文，请核对用途和接收方。' : evaluation.explanation,
            risk: evaluation.risk,
            rememberScopes: ['once'],
            title: evaluation.risk?.title || '允许在临时对话中执行这个工具？',
            message: call.name === 'bash'
              ? `执行命令 · ${String(call.arguments?.command || '')}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`
              : call.arguments?.path
                ? `${call.name} → ${String(call.arguments.path)}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`
                : `${call.name}\n\n${JSON.stringify(call.arguments, null, 2).slice(0, 4_000)}${secrets.expanded ? `\n\n使用凭据：${secrets.referenced.join('、')}` : ''}`,
          }));
          if (!response.accepted) return { block: '用户拒绝了这次工具调用。' };
        },
        async afterTool(_call, result) {
          return redactToolSecrets(result);
        },
      }),
    ],
  });
}

function syncExtensionEntries(runtime, entries, permissionExtension) {
  const previous = runtime.installedExtensions || new Map();
  const desiredMap = new Map(entries.map((ext) => [ext.name, ext]));
  if (permissionExtension) desiredMap.set(permissionExtension.name, permissionExtension);
  for (const [name, ext] of previous.entries()) {
    if (desiredMap.has(name) && previous.get(name) === desiredMap.get(name)) continue;
    try { runtime.registry?.uninstall?.(ext); } catch { /* ignore */ }
    previous.delete(name);
  }
  const installed = [];
  for (const ext of desiredMap.values()) {
    try {
      if (previous.get(ext.name) !== ext) {
        runtime.registry.install(ext);
        previous.set(ext.name, ext);
      }
      installed.push(ext);
    } catch {
      // Ignore conflicting or unloaded optional plugin tools in temporary chat.
    }
  }
  runtime.installedExtensions = previous;
  return installed;
}

function safeExtensionSelectionEntries(desired) {
  const tools = [];
  const toolEntries = [];
  for (const entry of desired) {
    const toolsByName = new Map(
      (entry.extension.tools || [])
        .filter((tool) => tool && typeof tool.name === 'string')
        .map((tool) => [tool.name, tool]),
    );
    const entryToolNames = Array.isArray(entry.toolNames) && entry.toolNames.length > 0
      ? entry.toolNames
      : [...toolsByName.keys()];
    for (const toolName of entryToolNames) {
      if (typeof toolName === 'string' && toolName) {
        const tool = toolsByName.get(toolName) || { name: toolName };
        tools.push(tool);
        toolEntries.push({ extension: entry.extension, tool });
      }
    }
  }
  return { tools, toolEntries };
}

function syncTemporarySafeExtensions(runtime) {
  const desired = temporarySafeExtensions();
  const desiredExtensions = desired.map((entry) => entry.extension);
  const installed = syncExtensionEntries(runtime, desiredExtensions);
  const installedNames = new Set(installed.map((ext) => ext.name));
  const installedDesired = desired.filter((entry) => installedNames.has(entry.extension.name));
  const extensions = installedDesired.map((entry) => entry.extension);
  const { tools, toolEntries } = safeExtensionSelectionEntries(installedDesired);
  const signatureEntries = installedDesired.map((entry) => {
    const entryToolNames = Array.isArray(entry.toolNames) && entry.toolNames.length > 0
      ? entry.toolNames
      : (entry.extension.tools || []).filter((tool) => tool && typeof tool.name === 'string').map((tool) => tool.name);
    return [entry.extension.name, entryToolNames];
  });
  return {
    extensions,
    tools,
    selection: { tools, toolEntries },
    instructions: buildDefaultInstructions(tools.length > 0),
    signature: JSON.stringify(signatureEntries),
  };
}

function resolveMountablePluginIds(candidates = [], db = getStudioDatabase()) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const plugins = typeof db.listPlugins === 'function' ? db.listPlugins() : [];
  const enabledById = new Map(
    plugins.filter((plugin) => plugin?.id && plugin.enabled).map((plugin) => [plugin.id, plugin]),
  );
  if (enabledById.size === 0) return [];
  const extToPlugin = new Map(
    (typeof db.listExtensions === 'function' ? db.listExtensions() : [])
      .filter((ext) => ext?.id && ext?.ownerPluginId)
      .map((ext) => [ext.id, ext.ownerPluginId]),
  );
  const resolved = [];
  const seen = new Set();
  for (const raw of candidates) {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (!token) continue;
    const pluginId = enabledById.has(token) ? token : (extToPlugin.get(token) || '');
    if (!pluginId || !enabledById.has(pluginId) || seen.has(pluginId)) continue;
    seen.add(pluginId);
    resolved.push(pluginId);
  }
  return resolved;
}

function mountedPluginSummaries(pluginIds = [], db = getStudioDatabase()) {
  if (!Array.isArray(pluginIds) || pluginIds.length === 0) return [];
  const plugins = typeof db.listPlugins === 'function' ? db.listPlugins() : [];
  const byId = new Map(plugins.filter((plugin) => plugin?.id).map((plugin) => [plugin.id, plugin]));
  const summaries = [];
  const seen = new Set();
  for (const raw of pluginIds) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    const plugin = byId.get(id);
    if (!plugin || !plugin.enabled) continue;
    seen.add(id);
    const iconDataUrl = readPluginIcon(plugin.installPath, plugin.icon);
    summaries.push({
      id: plugin.id,
      name: plugin.name || plugin.id,
      ...(iconDataUrl && { iconDataUrl }),
    });
  }
  return summaries;
}

function sameStringList(a = [], b = []) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function resolveTemporaryCapabilities(runtime, durableRuntime, mountedPluginIds = []) {
  if (!durableRuntime?.registry) {
    return syncTemporarySafeExtensions(runtime);
  }
  const selection = await temporaryRuntimeSelection({ mountedPluginIds });
  const harnessProfile = getTemporaryHarnessProfile();
  const permissionExt = selection.tools.length > 0
    ? (runtime.permissionExtension ??= createTemporaryPermissionsExtension(runtime.durable))
    : undefined;
  const extensions = selection.extensions.map(extension => {
    if (extension.name !== 'studio-browser-tools') return extension;
    // Temporary Durable IDs belong to a separate store and may collide with project conversation IDs.
    return runtime.browserTools ??= require('../browser/index.cjs').createBrowserTools(runtime.durable, { temporary: true });
  });
  const installedExtensions = syncExtensionEntries(
    runtime,
    extensions,
    permissionExt,
  );
  const browserTools = new Map(runtime.browserTools?.tools?.map(tool => [tool.name, tool]));
  const tools = selection.tools.map(tool => browserTools.get(tool.name) || tool);
  const instructions = buildHarnessInstructions(tools, harnessProfile);
  const signature = JSON.stringify({
    profileId: selection.profile.id,
    mountedPluginIds,
    tools: selection.tools.map((tool) => tool.name),
    extensions: installedExtensions.map((ext) => ext.name),
    instructions,
  });
  return {
    extensions: installedExtensions,
    tools,
    selection,
    instructions,
    signature,
  };
}

async function temporaryComposerResources() {
  const durableRuntime = await getDurableRuntime().catch(() => null);
  const selection = durableRuntime?.registry
    ? await temporaryRuntimeSelection()
    : safeExtensionSelectionEntries(temporarySafeExtensions());
  return {
    capabilities: composerCapabilityCatalog('', selection, {
      temporary: true,
      includeIcons: true,
      includeMountablePlugins: true,
    }).map((row) => row.option),
  };
}

async function openTemporaryRuntime() {
  if (temporaryRuntime) return temporaryRuntime;
  if (temporaryOpening) return temporaryOpening;
  temporaryOpening = (async () => {
    const durableRuntime = await getDurableRuntime();
    const studioModels = await getStudioModelsRuntime();
    getStudioDatabase();
    const storage = await openDurableStorage(databasePath(), {
      prefix: 'weave_temporary_',
      busyTimeoutMs: 15_000,
    });
    const registry = createSecretAwareRegistry(durableRuntime.durable.createRegistry());
    let envFactory;
    if (durableRuntime.registry) {
      try {
        const durableEnv = await import('@earendil-works/pi-durable/env/node');
        envFactory = ({ cwd }) => new durableEnv.NodeExecutionEnv({
          cwd: cwd || os.tmpdir(),
          shellEnv: sanitizedShellEnv(),
        });
      } catch {
        envFactory = undefined;
      }
    }
    const harness = await durableRuntime.durable.Harness.open(storage, {
      models: () => (getStudioModelsRuntimeSync() || studioModels).models,
      registry,
      identity: {
        userAgent: 'detailed',
        attribution: {
          name: 'Weave Temporary Chat',
          url: 'https://github.com/huangrx6/weave',
          categories: ['desktop-agent'],
        },
      },
      settings: {
        progress: {
          partialIntervalMs: 32,
          outputIntervalMs: 48,
        },
        contextRetentionMs: 30_000,
        documentRetentionMs: 30_000,
        afterFailedRun: 'withdraw',
      },
      ...(envFactory ? { env: envFactory } : {}),
    }, durableRuntime.context).catch(async error => {
      await storage.close().catch(() => {});
      throw error;
    });
    temporaryRuntime = {
      durable: durableRuntime.durable,
      context: durableRuntime.context,
      cleanupSessionResources: durableRuntime.cleanupSessionResources,
      durableRuntime,
      harness,
      registry,
      storage,
    };
    return temporaryRuntime;
  })().finally(() => {
    temporaryOpening = undefined;
  });
  return temporaryOpening;
}

async function closeTemporaryRuntime() {
  if (temporaryOpening) await temporaryOpening.catch(() => {});
  const current = temporaryRuntime;
  temporaryRuntime = undefined;
  if (!current) return;
  await current.harness.close(current.context).catch(() => {});
  await current.storage.close?.(current.context).catch(() => {});
}

async function resolveModel(modelRef, thinkingLevel) {
  const studioModels = await getStudioModelsRuntime();
  const fallback = await modelInfo();
  const ref = splitModelRef(modelRef || fallback.modelRef);
  const model = runtimeModelFor(studioModels.models, ref);
  if (!model) throw new Error('请选择一个已配置的模型');
  // An explicit model switch should resolve that model's own preference instead
  // of carrying the previous conversation's effective thinking level into it.
  const preference = modelRef ? thinkingLevel : (thinkingLevel || fallback.thinkingLevel);
  return {
    model,
    selection: {
      ...modelInfoFor(
        model,
        os.tmpdir(),
        preference,
        ref ? `${ref.provider}/${ref.modelId}` : fallback.modelRef,
        studioModels,
      ),
      source: 'session',
    },
  };
}

async function temporaryModel(payload = {}) {
  return (await resolveModel(payload.modelRef, payload.thinkingLevel)).selection;
}

function validateInput(payload) {
  if (typeof payload?.id !== 'string' || !/^[\w-]{1,100}$/.test(payload.id)) {
    throw new Error('临时聊天标识无效');
  }
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const images = payload.images ?? [];
  if (!Array.isArray(images) || images.length > 8) throw new Error('最多上传 8 张图片');
  if (text.length > 100_000) throw new Error('消息过长，请缩短后发送');
  let total = 0;
  for (const image of images) {
    if (
      !image
      || !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mimeType)
      || typeof image.data !== 'string'
      || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data)
    ) {
      throw new Error('图片格式无效');
    }
    total += image.data.length;
    if (!image.data || image.data.length > 14_000_000 || total > 40_000_000) {
      throw new Error('图片过大，请压缩后重试');
    }
  }
  if (!text && !images.length) throw new Error('请输入消息或添加图片');
  return {
    text,
    images: images.map((image) => ({
      type: 'image',
      data: image.data,
      mimeType: image.mimeType,
    })),
  };
}

function content(input) {
  return [
    ...(input.text ? [{ type: 'text', text: input.text }] : []),
    ...input.images,
  ];
}

function entryMessages(record) {
  if (!['pi.user', 'studio.user', 'pi.assistant', 'pi.tool-result'].includes(record.kind)) return [];
  const displayText = record.data && typeof record.data === 'object' && typeof record.data.displayText === 'string'
    ? record.data.displayText
    : null;
  return (record.model || [])
    .map((raw) => {
      const message = serializeMessage(raw);
      if (!message) return null;
      if (message.role === 'user' && displayText !== null) {
        const images = Array.isArray(message.content)
          ? message.content.filter((block) => block?.type === 'image')
          : [];
        return {
          ...message,
          content: [
            ...(displayText ? [{ type: 'text', text: displayText }] : []),
            ...images,
          ],
        };
      }
      return message;
    })
    .filter(Boolean);
}

function temporaryHistory(options = {}) {
  return getStudioDatabase().listTemporaryChats({
    includeArchived: Boolean(options?.includeArchived),
  });
}

function renameTemporaryChat(id, title) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('无效的临时对话 ID');
  const trimmed = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!trimmed) throw new Error('会话标题不能为空');
  const updated = getStudioDatabase().updateTemporaryChat(id, {
    title: trimmed,
    titleSource: 'manual',
  });
  if (!updated) throw new Error('未找到这段临时对话');
  broadcastTemporaryEvent({ id, type: 'title', title: updated.title });
  return summarizeTemporaryRow(updated);
}

function setTemporaryChatArchived(id, archived) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('无效的临时对话 ID');
  const updated = getStudioDatabase().updateTemporaryChat(id, {
    archived: Boolean(archived),
  });
  if (!updated) throw new Error('未找到这段临时对话');
  broadcastTemporaryEvent({ id, type: 'archived', archived: Boolean(updated.archived) });
  return summarizeTemporaryRow(updated);
}

async function deleteTemporaryChat(owner, id) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('无效的临时对话 ID');
  const live = chats.get(id);
  if (live) {
    await closeTemporary(live.owner ?? owner, id);
  }
  const removed = getStudioDatabase().deleteTemporaryChat(id);
  if (removed) {
    try {
      require('../../services/tool-window/index.cjs').forgetToolWindowOwners(['temporary:' + id]);
    } catch { /* ignore */ }
    broadcastTemporaryEvent({ id, type: 'deleted' });
  }
  return { ok: true, deleted: Boolean(removed) };
}

async function generatePendingTemporaryTitle(id, conversation, runtime, firstQuestion) {
  const question = String(firstQuestion || '').trim();
  if (!question || pendingTitleGenerations.has(id)) return;
  pendingTitleGenerations.add(id);
  try {
    const db = getStudioDatabase();
    const row = db.getTemporaryChat(id);
    if (!row || !['auto-pending', 'auto-fallback'].includes(row.titleSource)) return;
    if (!getConversationTitleSettings().enabled) return;
    if (row.titleSource === 'auto-fallback') {
      db.updateTemporaryChat(id, { titleSource: 'auto-pending' });
    }
    const title = await generateConversationTitleAsync({
      conversation,
      context: runtime.context,
      question,
      sessionId: `temporary:${id}`,
      customPrompt: () => getConversationTitleSettings().customPrompt,
      getModel: async () => {
        const settings = getConversationTitleSettings();
        if (!settings.enabled) return undefined;
        const { models } = await getStudioModelsRuntime();
        if (settings.modelRef) {
          const preferred = enabledRuntimeModel(models, settings.modelRef);
          if (preferred) return preferred;
        }
        const agent = await conversation.agent(runtime.context);
        return runtimeModelFor(models, agent.model);
      },
      complete: async (model, context, options) => {
        const { models } = await getStudioModelsRuntime();
        return models.completeSimple(model, context, options);
      },
      onAttemptError: ({ attempt, model, error }) => {
        console.warn('[pi-studio] 临时对话自动命名失败:', {
          temporaryId: id, attempt, model: `${model.provider}/${model.id}`, error,
        });
      },
    }).catch(() => '');
    const latest = db.getTemporaryChat(id);
    if (!latest || latest.titleSource !== 'auto-pending') return;
    const enabled = getConversationTitleSettings().enabled;
    if (!title || !enabled) {
      db.updateTemporaryChat(id, { titleSource: enabled ? 'auto-fallback' : 'auto' });
      return;
    }
    db.updateTemporaryChat(id, { title, titleSource: 'auto-generated' });
    broadcastTemporaryEvent({ id, type: 'title', title });
  } catch {
    // Optional title generation must never interrupt a temporary chat.
  } finally {
    pendingTitleGenerations.delete(id);
  }
}

async function temporaryRead(id) {
  if (typeof id !== 'string') return null;
  const saved = getStudioDatabase().getTemporaryChat(id);
  if (!saved) return null;
  const { durableId, hasImages, ...summary } = saved;
  const runtime = await openTemporaryRuntime();
  const conversation = await runtime.harness.conversation(durableId, runtime.context);
  if (!conversation) throw new Error('未找到这段临时对话的本地记录');
  const messages = [];
  let cursor;
  do {
    const page = await conversation.entries({ order: 'ascending' }, 100, cursor, runtime.context);
    for (const record of page.items) messages.push(...entryMessages(record));
    cursor = page.next;
  } while (cursor);
  return {
    ...summary,
    mountedPlugins: mountedPluginSummaries(saved.mountedPlugins),
    messages,
  };
}

function setTemporaryMountedPlugins(id, pluginIds = []) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('无效的临时对话标识');
  const db = getStudioDatabase();
  const normalized = resolveMountablePluginIds(pluginIds, db);
  if (db.getTemporaryChat(id)) {
    db.updateTemporaryChat(id, { mountedPlugins: normalized });
  }
  const summaries = mountedPluginSummaries(normalized, db);
  broadcastTemporaryEvent({ id, type: 'plugins', mountedPlugins: summaries });
  return { mountedPlugins: summaries };
}

async function watchConversation(entry) {
  const watch = await entry.conversation.watch(entry.runtime.context);
  entry.stream = watch;
  let previous = durableView.liveFromView(watch.value);
  const entryIds = durableView.seedEntryIds(watch.value.entries);
  watch.start(async (call) => {
    if (call.kind !== 'value') return;
    const live = durableView.liveFromView(call.value);
    for (const record of durableView.appendedEntries(entryIds, call.value.entries)) {
      for (const message of entryMessages(record)) entry.send({ type: 'message', message });
    }
    const streamed = live.generation?.message;
    if (streamed && streamed !== previous.generation?.message) {
      const message = serializeMessage(streamed);
      if (message) entry.send({ type: 'message', message: { ...message, streaming: true } });
    }
    if (live.runFailure && live.runFailure !== previous.runFailure) {
      entry.send({
        type: 'error',
        message: live.runFailure.detail || live.runFailure.reason || '临时回复未完成',
      });
    }
    previous = live;
  });
}

async function submitTemporary(entry, payload, input) {
  const { model, selection } = await resolveModel(payload.modelRef, payload.thinkingLevel);
  const acceptsImages = Array.isArray(model.input) && model.input.includes('image');
  if (input.images.length && !acceptsImages) {
    throw new Error('当前模型不支持图片，请切换到支持图片的模型');
  }
  const db = getStudioDatabase();
  const saved = db.getTemporaryChat(payload.id);
  if (saved?.hasImages && !acceptsImages) {
    throw new Error('当前模型不支持图片，请切换到支持图片的模型');
  }
  if (entry.cancelled) throw new Error('消息发送已取消');
  const runtime = await openTemporaryRuntime();
  const mergedMountedPlugins = resolveMountablePluginIds([
    ...(saved?.mountedPlugins || []),
    ...(Array.isArray(payload.mountedPlugins) ? payload.mountedPlugins : []),
    ...extractReferencedPluginIds(input.text),
  ], db);
  const safeTools = await resolveTemporaryCapabilities(runtime, runtime.durableRuntime, mergedMountedPlugins);
  const capabilities = resolveCapabilityReferences(
    input.text,
    () => composerCapabilityCatalog('', safeTools.selection, { temporary: true }),
  );
  const displayText = capabilities.display;
  const readable = readableCapabilityReferences(displayText);
  const promptText = [readable, capabilities.context].filter(Boolean).join('\n\n');
  const agent = {
    model: { provider: model.provider, modelId: model.id },
    thinkingLevel: selection.effectiveThinkingLevel,
    ...(safeTools.signature !== entry.extensionSignature ? {
      extensions: safeTools.extensions,
      tools: safeTools.tools,
      instructions: safeTools.instructions,
    } : {}),
  };
  if (entry.cancelled) throw new Error('消息发送已取消');
  entry.runtime = runtime;
  if (saved || entry.conversation) {
    entry.conversation ??= await runtime.harness.conversation(saved.durableId, runtime.context);
    if (!entry.conversation) throw new Error('未找到这段临时对话的本地记录');
    await entry.conversation.configure(agent, runtime.context);
  } else {
    entry.conversation = await runtime.harness.createConversation({
      ownership: { kind: 'ownerless' },
      agent: { ...agent, cwd: os.tmpdir() },
    }, runtime.context);
  }
  entry.extensionSignature = safeTools.signature;
  if (!entry.stream) await watchConversation(entry);
  if (entry.cancelled) throw new Error('消息发送已取消');

  const hasImages = input.images.length > 0;
  // Save the public-id mapping before admitting work. A crash while the model is
  // running can then always be reopened through the temporary history index.
  if (!saved) {
    db.createTemporaryChat({
      id: payload.id,
      durableId: entry.conversation.id,
      title: Array.from(readable.replace(/\s+/g, ' ') || '图片对话').slice(0, 60).join(''),
      titleSource: getConversationTitleSettings().enabled ? 'auto-pending' : 'auto',
      modelRef: selection.modelRef,
      thinkingLevel: selection.thinkingLevel,
      hasImages,
      mountedPlugins: mergedMountedPlugins,
    });
  } else if (!sameStringList(saved.mountedPlugins || [], mergedMountedPlugins)) {
    db.updateTemporaryChat(payload.id, { mountedPlugins: mergedMountedPlugins });
  }
  if (mergedMountedPlugins.length > 0 || !sameStringList(saved?.mountedPlugins || [], mergedMountedPlugins)) {
    broadcastTemporaryEvent({
      id: payload.id,
      type: 'plugins',
      mountedPlugins: mountedPluginSummaries(mergedMountedPlugins, db),
    });
  }
  const requestId = crypto.randomUUID();
  let submission;
  try {
    submission = await entry.conversation.submit({
      type: 'input',
      content: content({ text: promptText, images: input.images }),
      requestId,
      ...(capabilities.context ? {
        entry: {
          kind: 'studio.user',
          data: { displayText },
        },
      } : {}),
    }, runtime.context);
  } catch (error) {
    // On an ambiguous storage failure keep the mapping. Remove it only when
    // Durable confirms the first input was never committed.
    if (!saved) {
      const admitted = await runtime.storage.submissionByRequest(entry.conversation.id, requestId, runtime.context)
        .catch(() => true);
      if (!admitted) {
        db.removeTemporaryChatIndex(payload.id, entry.conversation.id);
        require('../../services/tool-window/index.cjs').forgetToolWindowOwners(['temporary:' + payload.id]);
      }
    }
    throw error;
  }
  db.touchTemporaryChat(payload.id, selection.modelRef, selection.thinkingLevel, hasImages);
  if (!saved && readable) {
    void generatePendingTemporaryTitle(payload.id, entry.conversation, runtime, readable);
  }
  if (entry.cancelled) await entry.conversation.abort(runtime.context);
  const settled = await submission.wait(runtime.context);
  if (settled.status === 'unanswered' && !entry.cancelled) {
    throw new Error(settled.reason || '临时回复未完成');
  }
}

async function temporaryPrompt(owner, payload, send) {
  const input = validateInput(payload);
  const id = payload.id;
  const entry = chats.get(id) || {};
  if (entry.pending || entry.closing) {
    throw new Error('请等待当前回复完成，或先停止回复');
  }
  entry.owner = owner;
  entry.send = send;
  entry.cancelled = false;
  chats.set(id, entry);
  entry.pending = submitTemporary(entry, payload, input);
  try {
    await entry.pending;
  } finally {
    entry.pending = undefined;
    if (!entry.conversation && !entry.closing) chats.delete(id);
    send({ type: 'done' });
  }
}

async function stopTemporary(owner, id) {
  const entry = chats.get(id);
  if (entry?.owner !== owner) return;
  entry.cancelled = true;
  await entry.conversation?.abort(entry.runtime.context).catch(() => {});
}

async function closeTemporary(owner, id) {
  const entry = chats.get(id);
  if (entry?.owner !== owner) return;
  entry.closing ??= (async () => {
    await stopTemporary(owner, id);
    await entry.pending?.catch(() => {});
    await entry.stream?.stop().catch(() => {});
    if (entry.conversation) await releaseProviderSession(entry.runtime, entry.conversation.id);
    chats.delete(id);
  })();
  await entry.closing;
}

async function closeOwner(owner) {
  await Promise.all([...chats].filter(([, entry]) => entry.owner === owner)
    .map(([id]) => closeTemporary(owner, id)));
}

async function shutdownTemporaryChats() {
  await Promise.all([...chats].map(([id, entry]) => closeTemporary(entry.owner, id)));
  await closeTemporaryRuntime();
}

module.exports = {
  closeOwner,
  closeTemporary,
  deleteTemporaryChat,
  renameTemporaryChat,
  setTemporaryChatArchived,
  setTemporaryMountedPlugins,
  shutdownTemporaryChats,
  stopTemporary,
  temporaryComposerResources,
  temporaryHistory,
  temporaryRead,
  temporaryModel,
  temporaryPrompt,
  validateInput,
};
