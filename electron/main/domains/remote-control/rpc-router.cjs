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
  'device.revokeSelf': 'read',
});

const ALLOWED_THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'auto']);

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
              messages: Array.isArray(page?.messages) ? page.messages : [],
              page: page?.page || { hasOlder: false, hasNewer: false },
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

module.exports = { createRpcRouter };
