'use strict';

// The caller supplies this callback from the Electron main process. No IPC
// payload or persisted renderer acknowledgement can stand in for its result.
function requireExtensionConsent(confirm, details) {
  if (typeof confirm !== 'function' || confirm(details) !== true) {
    throw new Error('未授予扩展信任，操作已取消。');
  }
}

function nativeExtensionConsent(event, action) {
  return details => {
    const { getWindow } = require('../../core/state.cjs');
    const { dialog } = require('electron');
    const window = getWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      !event.senderFrame || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('扩展授权只能从 Pi Studio 主窗口发起。');
    }
    const clean = value => String(value || '').replace(/[\p{Cc}\p{Cf}]/gu, ' ');
    const grant = action === 'settings' ? '信任扩展' : '安装并信任';
    const location = details.scope === 'project' ? `项目 · ${clean(details.cwd)}` : '用户';
    const lines = [
      `扩展：${clean(details.id)} @ ${clean(details.version)}`,
      `安装范围：${location}`,
      `来源：${clean(details.source)}`,
      `内容摘要：${details.contentHash}`,
    ];
    if (details.requiresPublisherTrust) {
      lines.push(`同时信任发布者公钥：${clean(details.signaturePublisher || details.publisher)} · ${clean(details.signatureKeyId)}`);
    }
    if (details.executable) lines.push('此扩展会在 Electron 主进程运行，可访问当前用户有权限访问的本机资源。');
    return dialog.showMessageBoxSync(window, {
      type: 'warning', title: 'Pi Studio · 扩展授权', message: `${grant}「${clean(details.name)}」？`,
      detail: lines.join('\n'), buttons: ['取消', grant], defaultId: 0, cancelId: 0, noLink: true,
    }) === 1;
  };
}

module.exports = { nativeExtensionConsent, requireExtensionConsent };
