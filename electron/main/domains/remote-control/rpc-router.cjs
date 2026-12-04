/**
 * Remote RPC Router with strict per-request scope enforcement, permanent deny list,
 * and 24-hour (device_id, client_request_id) submission idempotency.
 */

const { REMOTE_ERROR_CODES, sanitizePeerString } = require('@pi-studio/remote-protocol');

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const METHOD_SCOPES = Object.freeze({
  'status.get': 'read',
  'workspace.list': 'read',
  'conversation.list': 'read',
  'conversation.snapshot': 'read',
  'conversation.subscribe': 'read',
  'conversation.unsubscribe': 'read',
  'conversation.submit': 'write',
  'conversation.create': 'write',
  'conversation.interrupt': 'write',
  'conversation.continue': 'write',
  'conversation.setModel': 'write',
  'conversation.setThinking': 'write',
  'models.list': 'read',
  'permission.list': 'read',
  'permission.respond': 'approve',
  'todos.get': 'read',
  'changes.summary': 'read',
  'keepAwake.get': 'control',
  'keepAwake.set': 'control',
  'team.attention': 'read',
  'team.replyEscalation': 'approve',
  'team.approveDag': 'approve',
  'team.stopTask': 'write',
  'device.revokeSelf': 'read',
});

const ALLOWED_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'auto']);

// Keep each conversation.snapshot well below pi-relay's 1 MiB burst limit
// after Noise AEAD overhead and 256-byte bucket padding.
const MAX_SNAPSHOT_TEXT_CHARS = 16_000;
const MAX_SNAPSHOT_TOOL_RESULT_CHARS = 4_000;
const MAX_SNAPSHOT_THINKING_CHARS = 8_000;
const MAX_SNAPSHOT_TOOL_ARG_CHARS = 2_000;
const MAX_SNAPSHOT_INLINE_IMAGE_CHARS = 4_096;
const MAX_SNAPSHOT_TOTAL_BYTES = 360_000;

function truncateSnapshotString(str, maxChars, suffix = '\n…（内容过长已省略，完整内容请在桌面端查看）') {
  if (typeof str !== 'string') return '';
  if (str.length <= maxChars) return str;
  return `${str.slice(0, maxChars)}${suffix}`;
}

function sanitizeToolArgsForRemote(raw) {
  if (raw == null) return undefined;
  if (typeof raw === 'string') {
    return truncateSnapshotString(raw, MAX_SNAPSHOT_TOOL_ARG_CHARS, '…');
  }
  try {
    const serialized = JSON.stringify(raw);
    if (serialized.length <= MAX_SNAPSHOT_TOOL_ARG_CHARS) return raw;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      const compact = {};
      for (const key of ['path', 'filePath', 'command', 'CommandLine', 'query', 'url', 'pattern', 'name']) {
        if (typeof raw[key] === 'string' && raw[key]) {
          compact[key] = truncateSnapshotString(raw[key], 300, '…');
        }
      }
      if (Object.keys(compact).length > 0) return compact;
    }
    return `${serialized.slice(0, MAX_SNAPSHOT_TOOL_ARG_CHARS)}…`;
  } catch {
    return undefined;
  }
}

function sanitizeRemoteMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const role = typeof msg.role === 'string' ? msg.role : '';
  const isToolResult = role === 'toolResult';
  const textLimit = isToolResult ? MAX_SNAPSHOT_TOOL_RESULT_CHARS : MAX_SNAPSHOT_TEXT_CHARS;

  let content;
  if (typeof msg.content === 'string') {
    content = truncateSnapshotString(msg.content, textLimit);
  } else if (Array.isArray(msg.content)) {
    content = [];
    for (const block of msg.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') {
        content.push({
          type: 'text',
          text: truncateSnapshotString(block.text, textLimit),
        });
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        content.push({
          type: 'thinking',
          thinking: truncateSnapshotString(block.thinking, MAX_SNAPSHOT_THINKING_CHARS),
        });
      } else if (block.type === 'toolCall' || block.type === 'tool_use') {
        const cleanBlock = {
          type: block.type,
          id: typeof block.id === 'string' ? block.id : '',
          name: typeof block.name === 'string' ? block.name : 'tool',
        };
        const args = sanitizeToolArgsForRemote(block.arguments ?? block.input);
        if (args !== undefined) cleanBlock.arguments = args;
        content.push(cleanBlock);
      } else if (block.type === 'image') {
        const dataStr = typeof block.data === 'string' ? block.data : '';
        if (dataStr.length > MAX_SNAPSHOT_INLINE_IMAGE_CHARS) {
          content.push({
            type: 'image',
            mimeType: typeof block.mimeType === 'string' ? block.mimeType : 'image/*',
            omitted: true,
            byteLength: dataStr.length,
          });
        } else {
          content.push({
            type: 'image',
            mimeType: typeof block.mimeType === 'string' ? block.mimeType : 'image/*',
            ...(dataStr ? { data: dataStr } : {}),
          });
        }
      }
    }
  } else {
    content = '';
  }

  const clean = {
    ...(msg.id !== undefined ? { id: String(msg.id) } : {}),
    role,
    content,
    ...(typeof msg.timestamp === 'number' ? { timestamp: msg.timestamp } : {}),
  };
  if (typeof msg.model === 'string' && msg.model) clean.model = msg.model;
  if (typeof msg.toolName === 'string' && msg.toolName) clean.toolName = msg.toolName;
  if (typeof msg.toolCallId === 'string' && msg.toolCallId) clean.toolCallId = msg.toolCallId;
  if (msg.isError !== undefined) clean.isError = Boolean(msg.isError);
  if (typeof msg.stopReason === 'string' && msg.stopReason) clean.stopReason = msg.stopReason;
  return clean;
}

function sanitizeRemoteSnapshotMessages(rawMessages, maxTotalBytes = MAX_SNAPSHOT_TOTAL_BYTES) {
  const list = Array.isArray(rawMessages) ? rawMessages : [];
  const keptReversed = [];
  let totalBytes = 0;
  let trimmedOlder = false;

  // Walk newest -> oldest so recent turns are always preserved within the relay budget.
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const clean = sanitizeRemoteMessage(list[i]);
    if (!clean) continue;
    const size = Buffer.byteLength(JSON.stringify(clean), 'utf8') + 2;
    if (keptReversed.length > 0 && totalBytes + size > maxTotalBytes) {
      trimmedOlder = true;
      break;
    }
    keptReversed.push(clean);
    totalBytes += size;
  }

  keptReversed.reverse();
  return { messages: keptReversed, trimmedOlder };
}

// Security Invariant 5: permanently forbidden remote operations.
const FORBIDDEN_METHOD_PREFIXES = [
  'secrets.',
  'vault.',
  'permissions.setMode',
  'mode.',
  'device.updateScope',
  'device.setScope',
  'extensions.install',
  'extensions.trust',
  'terminal.',
];

function createRpcRouter({
  store,
  eventBridge,
  conversations,
  approvalBridge = null,
  listModels = async () => [],
  keepAwake = null,
  getHostStatus,
  onDeviceRevokeSelf,
  onRemoteSubmit = () => {},
  onRemoteApproval = () => {},
}) {
  function errorRes(id, code, message) {
    return { t: 'res', id: String(id || ''), ok: false, error: { code, message } };
  }

  function okRes(id, result) {
    return { t: 'res', id: String(id || ''), ok: true, result };
  }

  async function handleRequest({ deviceId, subscriberId, sendEvent, req }) {
    if (!req || req.t !== 'req' || typeof req.method !== 'string') {
      return errorRes(req?.id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'Invalid RPC request');
    }
    const id = String(req.id || '');
    const method = req.method;
    const params = req.params && typeof req.params === 'object' ? req.params : {};

    // Re-read device scopes fresh from SQLite on every call (Section 10.1).
    const device = store.getDevice(deviceId);
    if (!device || device.status === 'revoked') {
      return errorRes(id, REMOTE_ERROR_CODES.UNAUTHORIZED, 'Device revoked or unknown');
    }

    if (FORBIDDEN_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix))) {
      store.appendAudit('rpc.forbidden', device.id, { method });
      return errorRes(id, REMOTE_ERROR_CODES.SCOPE_DENIED, '该能力禁止通过远程访问');
    }

    const requiredScope = METHOD_SCOPES[method];
    if (!requiredScope) {
      return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, `Unsupported method: ${method}`);
    }
    if (!device.scopes.includes(requiredScope)) {
      store.appendAudit('rpc.scope_denied', device.id, { method, requiredScope });
      return errorRes(id, REMOTE_ERROR_CODES.SCOPE_DENIED, `缺少权限：${requiredScope}`);
    }

    try {
      switch (method) {
        case 'status.get': {
          const host = await getHostStatus();
          return okRes(id, {
            ...host,
            deviceId: device.id,
            scopes: device.scopes,
          });
        }

        case 'workspace.list': {
          const list = await conversations.listWorkspaces();
          return okRes(id, {
            workspaces: (Array.isArray(list) ? list : []).map((ws) => ({
              cwd: ws.cwd,
              name: ws.name,
              sessionCount: Array.isArray(ws.sessions) ? ws.sessions.length : 0,
            })),
          });
        }

        case 'conversation.list': {
          const list = await conversations.listWorkspaces();
          const sessions = [];
          for (const ws of Array.isArray(list) ? list : []) {
            for (const s of Array.isArray(ws.sessions) ? ws.sessions : []) {
              sessions.push({
                id: s.id,
                cwd: ws.cwd,
                workspaceName: ws.name,
                title: s.title,
                running: Boolean(s.running),
                updatedAt: s.updatedAt,
                pinned: Boolean(s.pinned),
              });
            }
          }
          const offset = Math.max(0, Number(params.offset) || 0);
          const limit = Math.max(1, Math.min(100, Number(params.limit) || 50));
          return okRes(id, {
            total: sessions.length,
            items: sessions.slice(offset, offset + limit),
          });
        }

        case 'conversation.snapshot': {
          const convId = String(params.convId || '').trim();
          if (!convId) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId required');
          const [page, snapshot] = await Promise.all([
            conversations.conversationPage(convId, { limit: Math.max(1, Math.min(80, Number(params.limit) || 40)) }),
            conversations.conversationSnapshot(convId),
          ]);
          if (!page && !snapshot) {
            return errorRes(id, REMOTE_ERROR_CODES.NOT_FOUND, 'Conversation not found');
          }
          const { messages: safeMessages, trimmedOlder } = sanitizeRemoteSnapshotMessages(page?.messages);
          const rawPage = page?.page || { hasOlder: false, hasNewer: false };
          const cursor = eventBridge.getEpochCursor(convId);
          return okRes(id, {
            epochId: cursor?.epochId || null,
            rev: cursor?.rev ?? 0,
            state: {
              id: convId,
              title: snapshot?.title || page?.title || '',
              running: Boolean(snapshot?.running ?? page?.running),
              canContinue: Boolean(snapshot?.canContinue),
              continueReason: snapshot?.continueReason,
              messages: safeMessages,
              page: {
                ...rawPage,
                hasOlder: Boolean(rawPage.hasOlder || trimmedOlder),
              },
              longTask: snapshot?.longTask || page?.longTask || null,
            },
          });
        }

        case 'conversation.subscribe': {
          const convId = String(params.convId || '').trim();
          if (!convId) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId required');
          const result = await eventBridge.subscribe({
            convId,
            subscriberId,
            epochId: typeof params.epochId === 'string' ? params.epochId : '',
            fromRev: Number.isInteger(params.fromRev) ? params.fromRev : undefined,
            send: sendEvent,
          });
          // Send replay events right after returning subscribe response via queueMicrotask.
          if (result.replay.length > 0) {
            queueMicrotask(() => {
              for (const evt of result.replay) {
                try { sendEvent(evt); } catch { break; }
              }
            });
          }
          return okRes(id, {
            mode: result.mode,
            epochId: result.epochId,
            latestRev: result.latestRev,
          });
        }

        case 'conversation.unsubscribe': {
          const convId = String(params.convId || '').trim();
          if (convId) eventBridge.unsubscribe({ convId, subscriberId });
          return okRes(id, { ok: true });
        }

        case 'conversation.submit': {
          const convId = String(params.convId || '').trim();
          const clientRequestId = String(params.clientRequestId || '').trim();
          const text = typeof params.text === 'string' ? params.text : '';
          if (!convId || !UUID_V4_RE.test(clientRequestId) || !text.trim()) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId, UUID v4 clientRequestId and non-empty text are required');
          }
          // 24-hour idempotency check per (deviceId, clientRequestId).
          const existing = store.getIdempotentSubmit(device.id, clientRequestId);
          if (existing) {
            return okRes(id, { ...existing, deduplicated: true });
          }

          const cleanDeviceName = sanitizePeerString(device.name) || 'Remote Device';
          const submitRes = await conversations.submitConversation({
            id: convId,
            text,
            requestId: clientRequestId,
            whenBusy: params.whenBusy === 'steer' ? 'steer' : 'followUp',
          });
          const dto = {
            conversationId: submitRes.conversationId || convId,
            requestId: submitRes.requestId || clientRequestId,
            submissionId: submitRes.submissionId || '',
            admitted: Boolean(submitRes.admitted),
            status: submitRes.status || 'queued',
            origin: {
              type: 'remote',
              deviceId: device.id,
              deviceName: cleanDeviceName,
            },
          };
          store.saveIdempotentSubmit(device.id, clientRequestId, convId, dto);
          store.appendAudit('conversation.remote_submit', device.id, { convId: convId.slice(0, 16) });
          onRemoteSubmit({ conversationId: convId, deviceId: device.id, deviceName: cleanDeviceName });
          return okRes(id, dto);
        }

        case 'conversation.create': {
          const cwd = String(params.cwd || '').trim();
          const title = typeof params.title === 'string' && params.title.trim() ? params.title.trim().slice(0, 80) : '新会话';
          if (!cwd) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'cwd required');
          if (typeof conversations.createConversation !== 'function') {
            return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, 'createConversation unavailable');
          }
          const created = await conversations.createConversation({ cwd, title });
          store.appendAudit('conversation.created', device.id, { convId: String(created?.id || '').slice(0, 16) });
          return okRes(id, {
            id: created?.id || '',
            cwd: created?.cwd || cwd,
            title: created?.title || title,
          });
        }

        case 'conversation.interrupt': {
          const convId = String(params.convId || '').trim();
          if (!convId) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId required');
          if (typeof conversations.abortConversation !== 'function') {
            return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, 'abortConversation unavailable');
          }
          await conversations.abortConversation(convId);
          store.appendAudit('conversation.interrupted', device.id, { convId: convId.slice(0, 16) });
          return okRes(id, { ok: true, convId });
        }

        case 'conversation.continue': {
          const convId = String(params.convId || '').trim();
          if (!convId) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId required');
          if (typeof conversations.continueConversation !== 'function') {
            return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, 'continueConversation unavailable');
          }
          const res = await conversations.continueConversation({ id: convId });
          store.appendAudit('conversation.continued', device.id, { convId: convId.slice(0, 16) });
          return okRes(id, res || { ok: true, convId });
        }

        case 'models.list': {
          const cwd = typeof params.cwd === 'string' ? params.cwd : '';
          const rawModels = await listModels(cwd);
          // Strictly sanitize: expose ONLY display/routing metadata, NEVER provider keys or URLs.
          const models = (Array.isArray(rawModels) ? rawModels : []).map((m) => ({
            ref: String(m.ref || m.id || ''),
            name: String(m.name || m.label || m.ref || m.id || ''),
            provider: String(m.provider || ''),
            reasoning: Boolean(m.reasoning),
            thinkingLevels: Array.isArray(m.thinkingLevels) ? m.thinkingLevels.map(String) : ['off', 'low', 'medium', 'high'],
          })).filter((m) => m.ref);
          return okRes(id, { models });
        }

        case 'conversation.setModel': {
          const convId = String(params.convId || '').trim();
          const modelRef = String(params.modelRef || '').trim();
          if (!convId || !modelRef) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId and modelRef required');
          }
          // Section 8.3: validate against models.list
          const rawModels = await listModels(typeof params.cwd === 'string' ? params.cwd : '');
          const allowedRefs = new Set((Array.isArray(rawModels) ? rawModels : []).map((m) => String(m.ref || m.id || '')));
          if (allowedRefs.size > 0 && !allowedRefs.has(modelRef)) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'Requested model is not in allowed models.list');
          }
          if (typeof conversations.configureConversation !== 'function') {
            return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, 'configureConversation unavailable');
          }
          const updated = await conversations.configureConversation({ id: convId, modelRef });
          store.appendAudit('conversation.model_changed', device.id, { convId: convId.slice(0, 16) });
          return okRes(id, { ok: true, convId, modelRef, result: updated || null });
        }

        case 'conversation.setThinking': {
          const convId = String(params.convId || '').trim();
          const thinkingLevel = String(params.thinkingLevel || '').trim();
          if (!convId || !ALLOWED_THINKING_LEVELS.has(thinkingLevel)) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'Valid convId and thinkingLevel required');
          }
          if (typeof conversations.configureConversation !== 'function') {
            return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, 'configureConversation unavailable');
          }
          const updated = await conversations.configureConversation({ id: convId, thinkingLevel });
          store.appendAudit('conversation.thinking_changed', device.id, { convId: convId.slice(0, 16), thinkingLevel });
          return okRes(id, { ok: true, convId, thinkingLevel, result: updated || null });
        }

        case 'todos.get': {
          const convId = String(params.convId || '').trim();
          if (!convId) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId required');
          const todos = typeof conversations.conversationTodo === 'function'
            ? await conversations.conversationTodo(convId)
            : [];
          return okRes(id, { convId, items: Array.isArray(todos) ? todos : (todos?.items || []) });
        }

        case 'changes.summary': {
          const convId = String(params.convId || '').trim();
          if (!convId) return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'convId required');
          const snap = await conversations.conversationSnapshot(convId);
          const turnDiffs = Array.isArray(snap?.turnDiffs) ? snap.turnDiffs : [];
          return okRes(id, { convId, turnDiffs });
        }

        case 'permission.list': {
          const items = approvalBridge ? approvalBridge.listForDevice(device) : [];
          return okRes(id, { items });
        }

        case 'permission.respond': {
          const requestId = String(params.requestId || '').trim();
          const decision = String(params.decision || '').trim();
          if (!requestId || (decision !== 'allow_once' && decision !== 'deny')) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'requestId and decision (allow_once|deny) required');
          }
          if (!approvalBridge) {
            return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, 'Approval bridge unavailable');
          }
          const res = approvalBridge.respondForDevice(device, { requestId, decision });
          if (!res.ok) {
            store.appendAudit('permission.remote_rejected', device.id, { code: res.code });
            return errorRes(id, res.code, res.message);
          }
          store.appendAudit('permission.remote_resolved', device.id, {
            decision,
            category: res.result.category,
          });
          onRemoteApproval({
            deviceId: device.id,
            deviceName: sanitizePeerString(device.name) || 'Remote Device',
            requestId,
            decision,
            category: res.result.category,
          });
          return okRes(id, res.result);
        }

        case 'keepAwake.get': {
          const state = keepAwake ? await keepAwake.get() : { enabled: Boolean(store.getSettings().autoKeepAwake), active: false };
          return okRes(id, state);
        }

        case 'keepAwake.set': {
          if (typeof params.enabled !== 'boolean') {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'boolean enabled required');
          }
          const next = keepAwake
            ? await keepAwake.set(params.enabled)
            : { enabled: store.updateSettings({ autoKeepAwake: params.enabled }).autoKeepAwake, active: false };
          store.appendAudit('keep_awake.updated', device.id, { enabled: params.enabled });
          return okRes(id, next);
        }

        case 'team.attention': {
          const team = require('../team/index.cjs');
          const snap = team.getTeamAttentionSnapshot(typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : undefined);
          return okRes(id, {
            counts: snap.counts,
            totalCostUsd: snap.totalCostUsd,
            escalations: snap.escalations.slice(0, 20).map((item) => ({
              id: item.id,
              roomId: item.roomId,
              roomName: item.roomName,
              taskId: item.taskId,
              content: truncateSnapshotString(item.content, 800),
              options: Array.isArray(item.payload?.options) ? item.payload.options.slice(0, 6) : [],
              createdAt: item.createdAt,
            })),
            planApprovals: snap.planApprovals.slice(0, 20).map((item) => ({
              id: item.id,
              roomId: item.roomId,
              roomName: item.roomName,
              content: truncateSnapshotString(item.content, 800),
              nodeCount: Array.isArray(item.payload?.nodes) ? item.payload.nodes.length : 0,
              createdAt: item.createdAt,
            })),
            inReviewTasks: snap.inReviewTasks.slice(0, 20).map((task) => ({
              id: task.id,
              seqNo: task.seqNo,
              title: task.title,
              branchName: task.branchName,
              verifyStatus: task.verifyStatus,
              totalCostUsd: task.totalCostUsd,
            })),
            activeTasks: snap.activeTasks.slice(0, 20).map((task) => ({
              id: task.id,
              seqNo: task.seqNo,
              title: task.title,
              status: task.status,
            })),
          });
        }

        case 'team.replyEscalation': {
          const messageId = String(params.messageId || '').trim();
          const reply = String(params.reply || '').trim();
          if (!messageId || !reply) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'messageId and reply required');
          }
          const team = require('../team/index.cjs');
          const res = team.replyEscalationMessage(
            messageId,
            { reply, resume: params.resume !== false },
            { dispatchTask: team.dispatchTeamTask },
          );
          team.emitTeamChange({ workspace: res.task?.workspace, kind: 'task', id: res.task?.id || messageId });
          store.appendAudit('team.escalation_replied', device.id, { messageId: messageId.slice(0, 16) });
          return okRes(id, { ok: true, messageId, taskStatus: res.task?.status || '' });
        }

        case 'team.approveDag': {
          const messageId = String(params.messageId || '').trim();
          if (!messageId) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'messageId required');
          }
          const team = require('../team/index.cjs');
          const res = team.approveDagPlan(
            messageId,
            { autoDispatch: typeof params.autoDispatch === 'boolean' ? params.autoDispatch : undefined },
            { dispatchTask: team.dispatchTeamTask },
          );
          team.emitTeamChange({ kind: 'room', id: res.message?.roomId || messageId });
          store.appendAudit('team.dag_approved', device.id, { messageId: messageId.slice(0, 16), count: res.tasks.length });
          return okRes(id, { ok: true, messageId, createdCount: res.tasks.length });
        }

        case 'team.stopTask': {
          const taskId = String(params.taskId || '').trim();
          if (!taskId) {
            return errorRes(id, REMOTE_ERROR_CODES.INVALID_PARAMS, 'taskId required');
          }
          const team = require('../team/index.cjs');
          const task = await team.stopTeamTask(taskId);
          store.appendAudit('team.task_stopped', device.id, { taskId: taskId.slice(0, 16) });
          return okRes(id, { ok: true, taskId, status: task.status });
        }

        case 'device.revokeSelf': {
          store.appendAudit('device.revoke_self', device.id, {});
          setTimeout(() => {
            void onDeviceRevokeSelf(device.id).catch(() => {});
          }, 40).unref?.();
          return okRes(id, { revoked: true });
        }

        default:
          return errorRes(id, REMOTE_ERROR_CODES.UNSUPPORTED_METHOD, `Unsupported method: ${method}`);
      }
    } catch (err) {
      return errorRes(id, REMOTE_ERROR_CODES.INTERNAL, err?.message || 'Internal error');
    }
  }

  return { handleRequest };
}

module.exports = { createRpcRouter, sanitizeRemoteSnapshotMessages };
