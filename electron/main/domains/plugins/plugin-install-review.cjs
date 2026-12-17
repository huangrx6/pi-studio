const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow, nativeTheme } = require('electron');
const { DEV, getWindow } = require('../../core/state.cjs');
const { themeBackground, resolveWindowAppearance } = require('../appearance/index.cjs');

let activeReview;

function assertPluginInstallSender(event) {
  const parent = getWindow();
  if (!parent || parent.isDestroyed() || event.sender !== parent.webContents ||
      !event.senderFrame || event.senderFrame !== parent.webContents.mainFrame) {
    throw new Error('插件安装只能从 Weave 主窗口发起。');
  }
  return parent;
}

function confirmPluginInstall(event, review) {
  const parent = assertPluginInstallSender(event);
  if (activeReview) throw new Error('请先完成已打开的插件安装预览。');
  const [width, height] = parent.getContentSize();
  const appearance = resolveWindowAppearance(nativeTheme);
  const { theme } = appearance;
  // On macOS, AppKit modal sheets always strip the titlebar when presented via beginSheet:.
  // Creating a frameless modal window causes AppKit to subtract the 32px titlebar height from
  // contentSize right on show(), clipping the bottom footer mid-animation before a late reflow.
  // Keeping frame: true + useContentSize: true on macOS preserves a frameless sheet with an
  // invariant content viewport from first paint through sheet presentation.
  const window = new BrowserWindow({
    parent, modal: true, frame: process.platform === 'darwin', useContentSize: true, show: false,
    backgroundColor: themeBackground(theme, theme === 'dark'),
    width: Math.min(width, 660), height: Math.min(height, 560),
    movable: false, resizable: false, skipTaskbar: true,
    title: 'Weave · 插件安装预览',
    webPreferences: {
      preload: path.join(__dirname, '../../../preload/plugin-review.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      partition: 'studio-plugin-review', devTools: false, webviewTag: false,
      backgroundThrottling: false,
    },
  });
  activeReview = window;
  const contents = window.webContents;
  const url = DEV ? 'http://127.0.0.1:5180/plugin-review.html'
    : pathToFileURL(path.join(__dirname, '../../../../dist/renderer/plugin-review.html')).href;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', navigation => navigation.preventDefault());
  contents.on('will-redirect', navigation => navigation.preventDefault());
  contents.session.setPermissionCheckHandler(() => false);
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  // Only this window's top frame receives the preview and can answer it.
  const validReviewFrame = request => request.sender === contents && request.senderFrame === contents.mainFrame &&
    request.senderFrame?.url === url;
  const plain = value => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ');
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
      // Force Chromium to rasterize and flush the full hidden viewport (including bottom tiles)
      // before mapping the macOS modal sheet, preventing bottom-strip partial paint / flash.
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
    const closeReviewWindow = () => {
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
    contents.ipc.handle('pi:plugin-review-read', request => {
      if (!validReviewFrame(request)) throw new Error('插件安装预览来源无效。');
      return {
        preview: {
          ...review.preview, name: plain(review.preview.name), publisher: plain(review.preview.publisher),
          source: plain(review.preview.source), description: plain(review.preview.description),
        },
        execution: { ...review.execution, name: plain(review.execution.name) },
        ...appearance,
      };
    });
    contents.ipc.handle('pi:plugin-review-ready', request => {
      if (!validReviewFrame(request)) throw new Error('插件安装预览来源无效。');
      contentReady = true;
      if (readyToShow) showWindowOnce();
      else scheduleFallbackShow(150);
    });
    contents.ipc.handle('pi:plugin-review-respond', (request, accepted) => {
      if (!validReviewFrame(request) || decision !== undefined || typeof accepted !== 'boolean') return;
      decision = accepted;
      closeReviewWindow();
    });
    window.once('closed', () => {
      clearShowFallback();
      if (forceDestroyTimer) clearTimeout(forceDestroyTimer);
      activeReview = undefined;
      // Allow macOS to finish unmapping the modal sheet before synchronous plugin file copy starts.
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
      reject(new Error('无法打开插件安装预览。', { cause: error }));
      if (!window.isDestroyed()) window.destroy();
    });
  });
}

module.exports = { assertPluginInstallSender, confirmPluginInstall };
