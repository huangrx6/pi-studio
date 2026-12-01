/**
 * 工具权限确认。
 *
 * Durable 工具 Hook 在执行可能修改工作区的工具前请求确认。桌面端把请求
 * 转发给渲染进程，显示统一样式的风险确认卡片，再把用户的选择回传给 Hook。
 *
 * 同一时间只允许一个确认框：扩展连续触发时排队，关闭窗口未响应按拒绝处理。
 */

const { randomUUID } = require('node:crypto');
const { getWindow } = require('../../core/state.cjs');
const { publishMenuBarEvent } = require('../../services/menu-bar/events.cjs');

/** 用户长时间不处理时按拒绝处理，避免工具调用永久挂起。 */
const CONFIRM_TIMEOUT_MS = 10 * 60 * 1000;

const queue = [];
let active = null;
let registered = false;
const listeners = new Set();

function serializeConfirmation(req) {
  if (!req) return null;
  return {
    id: req.id,
    sessionId: req.sessionId || '',
    cwd: req.cwd || '',
    tool: req.tool || null,
    decision: req.decision || null,
    explanation: req.explanation || '',
    risk: req.risk || null,
    rememberScopes: Array.isArray(req.rememberScopes) ? [...req.rememberScopes] : [],
    title: req.title || '',
    message: req.message || '',
  };
}

function emitConfirmationEvent(event) {
  for (const listener of listeners) {
    try { listener(event); } catch { /* isolate subscriber */ }
  }
}

function subscribeConfirmations(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function listPendingConfirmations() {
  const items = [];
  if (active) items.push(serializeConfirmation(active));
  for (const req of queue) items.push(serializeConfirmation(req));
  return items;
}

/**
 * Atomic first-decision-wins resolver usable by non-desktop sources (e.g. Remote Control).
 * Remote callers can only choose allow_once (`accepted: true`) or deny (`accepted: false`);
 * `remember` is intentionally ignored for remote decisions.
 */
function resolveConfirmation(id, { accepted, source = 'remote' } = {}) {
  if (typeof id !== 'string' || !id) return { resolved: false };
  if (!active || active.id !== id) return { resolved: false };
  const ok = settle(id, {
    accepted: Boolean(accepted),
    remember: undefined,
    source,
    dismissDesktop: source !== 'desktop',
  });
  return { resolved: ok };
}

/** 注册渲染进程的响应通道；由 ipc 层在启动时调用一次。 */
function registerConfirmationIpc(ipcMain) {
  if (registered) return;
  registered = true;
  ipcMain.on('pi:confirm-response', (_event, payload) => {
    if (!payload || typeof payload.id !== 'string') return;
    settle(payload.id, {
      accepted: Boolean(payload.accepted),
      remember: ['session', 'workspace', 'always'].includes(payload.remember)
        ? payload.remember
        : undefined,
      source: 'desktop',
    });
  });
}

/**
 * 请求一次带风险上下文的确认，并返回用户是否希望记住此决定。
 * `remember` 只表示用户选择的范围，实际规则仍由权限引擎收窄后写入。
 */
function requestPolicyConfirmation({
  sessionId,
  cwd,
  tool,
  decision,
  explanation,
  risk,
  rememberScopes,
  title,
  message,
}, signal, options = {}) {
  if (signal?.aborted) return Promise.resolve({ accepted: false });
  const timeoutMs = Number.isFinite(options?.timeoutMs) && options.timeoutMs > 0
    ? Math.min(options.timeoutMs, CONFIRM_TIMEOUT_MS)
    : CONFIRM_TIMEOUT_MS;
  return new Promise((resolve) => {
    const request = {
      id: randomUUID(),
      sessionId,
      cwd,
      tool,
      decision,
      explanation,
      risk,
      rememberScopes,
      title,
      message,
      timeoutMs,
      resolve(result) {
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };
    function onAbort() {
      if (active === request) { settle(request.id, { accepted: false, cancelled: true }); return; }
      const index = queue.indexOf(request);
      if (index >= 0) queue.splice(index, 1);
      request.resolve({ accepted: false });
    }
    queue.push(request);
    signal?.addEventListener('abort', onAbort, { once: true });
    pump();
  });
}

/** 显示队首请求；窗口不存在时直接拒绝全部等待项。 */
function pump() {
  if (active || queue.length === 0) return;
  const win = getWindow();
  if (!win || win.isDestroyed()) {
    while (queue.length > 0) queue.shift().resolve({ accepted: false });
    return;
  }

  active = queue.shift();
  active.win = win;
  const id = active.id;
  active.timer = setTimeout(() => settle(id, { accepted: false, timedOut: true }), active.timeoutMs || CONFIRM_TIMEOUT_MS);
  active.onClosed = () => settle(active.id, { accepted: false, windowClosed: true });
  win.once('closed', active.onClosed);
  if (active.sessionId) {
    publishMenuBarEvent({
      type: 'attention',
      id: active.sessionId,
      kind: 'approval',
      label: active.title || '等待授权',
    });
  }
  const serialized = serializeConfirmation(active);
  win.webContents.send('pi:confirm-request', serialized);
  emitConfirmationEvent({ type: 'requested', confirmation: serialized });
}

/** 结束当前请求并继续下一个；stale 响应（旧 id）直接忽略。 */
function settle(id, result) {
  if (!active || active.id !== id) return false;
  const current = active;
  active = null;
  clearTimeout(current.timer);
  try { current.win.removeListener('closed', current.onClosed); } catch { /* 窗口已销毁 */ }
  if ((result?.cancelled || result?.timedOut || result?.dismissDesktop) && !current.win.isDestroyed() && !current.win.webContents.isDestroyed()) {
    current.win.webContents.send('pi:confirm-dismissed', id);
  }
  if (current.sessionId) publishMenuBarEvent({ type: 'attention-cleared', id: current.sessionId });
  emitConfirmationEvent({
    type: 'resolved',
    id: current.id,
    sessionId: current.sessionId || '',
    accepted: Boolean(result?.accepted),
    source: result?.source || (result?.timedOut ? 'timeout' : result?.cancelled ? 'cancelled' : 'desktop'),
  });
  current.resolve(result);
  pump();
  return true;
}

module.exports = {
  registerConfirmationIpc,
  requestPolicyConfirmation,
  listPendingConfirmations,
  resolveConfirmation,
  subscribeConfirmations,
};
