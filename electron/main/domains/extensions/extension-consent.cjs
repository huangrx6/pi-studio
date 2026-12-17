'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

let activeConsent;

// The caller supplies this callback from the Electron main process. No IPC
// payload or persisted renderer acknowledgement can stand in for its result.
function requireExtensionConsent(confirm, details) {
  if (typeof confirm !== 'function' || confirm(details) !== true) {
    throw new Error('未授予扩展信任，操作已取消。');
  }
}

async function requireExtensionConsentAsync(confirm, details) {
  if (typeof confirm !== 'function' || (await confirm(details)) !== true) {
    throw new Error('未授予扩展信任，操作已取消。');
  }
}

function withExtensionConsent(confirm, details, onApproved) {
  if (typeof confirm !== 'function') {
    throw new Error('未授予扩展信任，操作已取消。');
  }
  const decision = confirm(details);
  if (decision && typeof decision.then === 'function') {
    return decision.then(accepted => {
      if (accepted !== true) throw new Error('未授予扩展信任，操作已取消。');
      return onApproved();
    });
  }
  if (decision !== true) {
    throw new Error('未授予扩展信任，操作已取消。');
  }
  return onApproved();
}

function cleanControlChars(value) {
  return String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ');
}

function nativeExtensionConsent(event, action) {
  return details => {
    const { DEV, getWindow } = require('../../core/state.cjs');
    const { BrowserWindow, nativeTheme } = require('electron');
    const { themeBackground, resolveWindowAppearance } = require('../appearance/index.cjs');
    const parent = getWindow();
    if (!parent || parent.isDestroyed() || event.sender !== parent.webContents ||
      !event.senderFrame || event.senderFrame !== parent.webContents.mainFrame) {
      throw new Error('扩展授权只能从 Weave 主窗口发起。');
    }
    if (activeConsent && !activeConsent.isDestroyed()) {
      throw new Error('请先完成已打开的扩展授权确认。');
    }
    const [width, height] = typeof parent.getContentSize === 'function'
      ? parent.getContentSize()
      : [1100, 760];
    const appearance = resolveWindowAppearance(nativeTheme);
    const { theme } = appearance;
    const grant = action === 'settings' ? '信任扩展' : '安装并信任';
    const modalHeight = details.requiresPublisherTrust ? 480 : 436;
    // On macOS, modal sheets strip the native titlebar on beginSheet:; using frame: true with
    // useContentSize: true keeps the sheet frameless while preventing the 32px content-height
    // shrink & bottom-footer clip during sheet presentation.
    const window = new BrowserWindow({
      parent,
      modal: true,
      frame: process.platform === 'darwin',
      useContentSize: true,
      show: false,
      backgroundColor: themeBackground(theme, theme === 'dark'),
      width: Math.min(width, 500),
      height: Math.min(height, modalHeight),
      movable: false,
      resizable: false,
      skipTaskbar: true,
      title: 'Weave · 扩展授权',
      webPreferences: {
        preload: path.join(__dirname, '../../../preload/extension-consent.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        partition: 'studio-extension-consent',
        devTools: false,
        webviewTag: false,
        backgroundThrottling: false,
      },
    });
    activeConsent = window;
    const contents = window.webContents;
    const url = DEV ? 'http://127.0.0.1:5180/extension-consent.html'
      : pathToFileURL(path.join(__dirname, '../../../../dist/renderer/extension-consent.html')).href;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', navigation => navigation.preventDefault());
    contents.on('will-redirect', navigation => navigation.preventDefault());
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

    // Only this window's top frame receives the consent details and can answer it.
    const validConsentFrame = request => request.sender === contents &&
      request.senderFrame === contents.mainFrame &&
      request.senderFrame?.url === url;

    const payload = {
      action: action === 'settings' ? 'settings' : 'install',
      grant,
      name: cleanControlChars(details.name),
      id: cleanControlChars(details.id),
      version: cleanControlChars(details.version),
      scope: details.scope === 'project' ? 'project' : 'user',
      cwd: details.scope === 'project' ? cleanControlChars(details.cwd) : '',
      source: cleanControlChars(details.source),
      contentHash: cleanControlChars(details.contentHash),
      executable: Boolean(details.executable),
      requiresPublisherTrust: Boolean(details.requiresPublisherTrust),
      publisherTrust: details.requiresPublisherTrust
        ? `${cleanControlChars(details.signaturePublisher || details.publisher)} · ${cleanControlChars(details.signatureKeyId)}`
        : '',
      ...appearance,
    };

    return new Promise((resolve, reject) => {
      let decision;
      let shown = false;
      let showing = false;
      let readyToShow = false;
      let contentReady = false;
      let showFallbackTimer;
      let captureGuardTimer;
      let forceDestroyTimer;
      const clearShowFallback = () => {
        if (showFallbackTimer) {
          clearTimeout(showFallbackTimer);
          showFallbackTimer = undefined;
        }
        if (captureGuardTimer) {
          clearTimeout(captureGuardTimer);
          captureGuardTimer = undefined;
        }
      };
      const showWindowOnce = () => {
        if (shown || showing || decision !== undefined || window.isDestroyed()) return;
        clearShowFallback();
        const reveal = () => {
          showing = false;
          if (shown || decision !== undefined || window.isDestroyed()) return;
          shown = true;
          window.show?.();
        };
        if (typeof contents.capturePage !== 'function') {
          reveal();
          return;
        }
        showing = true;
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          if (captureGuardTimer) {
            clearTimeout(captureGuardTimer);
            captureGuardTimer = undefined;
          }
          reveal();
        };
        captureGuardTimer = setTimeout(done, 250);
        captureGuardTimer.unref?.();
        Promise.resolve(contents.capturePage()).then(done, done);
      };
      const scheduleFallbackShow = delayMs => {
        if (shown || decision !== undefined || showFallbackTimer || window.isDestroyed()) return;
        showFallbackTimer = setTimeout(showWindowOnce, delayMs);
        showFallbackTimer.unref?.();
      };
      const closeConsentWindow = () => {
        clearShowFallback();
        if (window.isDestroyed()) return;
        window.hide?.();
        window.close();
        if (!forceDestroyTimer && typeof window.hide === 'function') {
          forceDestroyTimer = setTimeout(() => {
            if (!window.isDestroyed()) window.destroy();
          }, 350);
          forceDestroyTimer.unref?.();
        }
      };
      contents.ipc.handle('pi:extension-consent-read', request => {
        if (!validConsentFrame(request)) throw new Error('扩展授权来源无效。');
        return payload;
      });
      contents.ipc.handle('pi:extension-consent-ready', request => {
        if (!validConsentFrame(request)) throw new Error('扩展授权来源无效。');
        contentReady = true;
        if (readyToShow) showWindowOnce();
        else scheduleFallbackShow(150);
      });
      contents.ipc.handle('pi:extension-consent-respond', (request, accepted) => {
        if (!validConsentFrame(request) || decision !== undefined || typeof accepted !== 'boolean') return;
        decision = accepted;
        closeConsentWindow();
      });
      window.once('closed', () => {
        clearShowFallback();
        if (forceDestroyTimer) clearTimeout(forceDestroyTimer);
        if (activeConsent === window) activeConsent = undefined;
        // Allow macOS to finish unmapping the modal sheet before synchronous extension write starts.
        if (typeof window.hide === 'function') {
          setTimeout(() => resolve(decision === true), 40);
        } else {
          resolve(decision === true);
        }
      });
      window.once('ready-to-show', () => {
        readyToShow = true;
        if (contentReady) showWindowOnce();
        else scheduleFallbackShow(3000);
      });
      contents.once('render-process-gone', () => { if (!window.isDestroyed()) window.destroy(); });
      void window.loadURL(url).catch(error => {
        reject(new Error('无法打开扩展授权窗口。', { cause: error }));
        if (!window.isDestroyed()) window.destroy();
      });
    });
  };
}

module.exports = {
  nativeExtensionConsent,
  requireExtensionConsent,
  requireExtensionConsentAsync,
  withExtensionConsent,
};
