/**
 * Guest-tab Chrome DevTools Protocol access (L4).
 *
 * Uses Electron webContents.debugger. Default off; requires cdpEnabled plus
 * an explicit site policy allow for action_class=cdp.
 */
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');
const { assertBrowserCdpAllowed, isBrowserCdpEnabled } = require('./settings.cjs');
const { withTimeout } = require('../../../core/abortable.cjs');

const DEFAULT_CDP_TIMEOUT_MS = 15_000;

/** @type {Map<string, { attached: boolean }>} */
const attachedByTab = new Map();
/** @type {Map<string, { colorScheme: string, reducedMotion: string, cssKey: string }>} */
const emulatedMediaByTab = new Map();
const scopedDebuggers = new WeakMap();

const VALID_COLOR_SCHEMES = new Set(['light', 'dark', 'no-preference', '']);
const VALID_REDUCED_MOTIONS = new Set(['reduce', 'no-preference', '']);

function isDebuggerAttached(contents) {
  try {
    return Boolean(contents?.debugger?.isAttached?.());
  } catch {
    return false;
  }
}

function detachDebugger(contents, tabId) {
  try {
    if (contents && !contents.isDestroyed() && isDebuggerAttached(contents)) {
      contents.debugger.detach();
    }
  } catch {
    // Best effort.
  }
  if (tabId) {
    attachedByTab.delete(String(tabId));
    emulatedMediaByTab.delete(String(tabId));
  }
}

function attachDebugger(contents, tabId) {
  if (!contents || contents.isDestroyed()) throw new Error('标签页面不可用');
  if (!isDebuggerAttached(contents)) {
    contents.debugger.attach('1.3');
  }
  attachedByTab.set(String(tabId), { attached: true });
  return contents;
}

async function sendCdpCommand(contents, method, params = {}, options = {}) {
  if (!contents || contents.isDestroyed()) throw new Error('标签页面不可用');
  if (!isDebuggerAttached(contents)) {
    contents.debugger.attach('1.3');
  }
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_CDP_TIMEOUT_MS;
  return withTimeout(
    contents.debugger.sendCommand(method, params || {}),
    timeoutMs,
    `CDP 调用 ${method} 超时`,
    options.signal,
  );
}

/**
 * Narrow, non-L4 media feature emulation (prefers-color-scheme / prefers-reduced-motion)
 * for visual testing in the Studio workbench browser. Only allows strict allowlisted
 * Emulation.setEmulatedMedia values and never exposes arbitrary CDP methods.
 */
async function setTabMediaEmulation(contents, tabId, options = {}) {
  if (!contents || contents.isDestroyed()) throw new Error('标签页面不可用');
  const key = String(tabId || contents.id || '');
  const prev = emulatedMediaByTab.get(key) || { colorScheme: '', reducedMotion: '', cssKey: '' };
  const nextColorScheme = options.colorScheme !== undefined
    ? String(options.colorScheme || '').trim().toLowerCase()
    : prev.colorScheme;
  const nextReducedMotion = options.reducedMotion !== undefined
    ? String(options.reducedMotion || '').trim().toLowerCase()
    : prev.reducedMotion;
  if (!VALID_COLOR_SCHEMES.has(nextColorScheme)) {
    throw new Error(`不支持的 colorScheme：${options.colorScheme}（支持 light / dark / no-preference / reset）`);
  }
  if (!VALID_REDUCED_MOTIONS.has(nextReducedMotion)) {
    throw new Error(`不支持的 reducedMotion：${options.reducedMotion}（支持 reduce / no-preference / reset）`);
  }

  const hasActiveMedia = Boolean(nextColorScheme || nextReducedMotion);
  const features = [];
  if (nextColorScheme) features.push({ name: 'prefers-color-scheme', value: nextColorScheme });
  if (nextReducedMotion) features.push({ name: 'prefers-reduced-motion', value: nextReducedMotion });

  if (prev.cssKey && typeof contents.removeInsertedCSS === 'function') {
    try {
      await contents.removeInsertedCSS(prev.cssKey);
    } catch {
      // Page may have navigated since insertion.
    }
  }

  let cssKey = '';
  if (hasActiveMedia) {
    if (!isDebuggerAttached(contents)) {
      contents.debugger.attach('1.3');
    }
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features });
    if ((nextColorScheme === 'light' || nextColorScheme === 'dark') && typeof contents.insertCSS === 'function') {
      try {
        cssKey = await contents.insertCSS(`:root { color-scheme: ${nextColorScheme} !important; }`) || '';
      } catch {
        cssKey = '';
      }
    }
    if (!emulatedMediaByTab.has(key) && typeof contents.once === 'function') {
      contents.once('destroyed', () => {
        emulatedMediaByTab.delete(key);
        attachedByTab.delete(key);
      });
    }
    emulatedMediaByTab.set(key, {
      colorScheme: nextColorScheme,
      reducedMotion: nextReducedMotion,
      cssKey,
    });
  } else {
    if (isDebuggerAttached(contents)) {
      try {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] });
      } catch {
        // Ignore if debugger detached mid-navigation.
      }
      if (!attachedByTab.has(key)) {
        const lease = scopedDebuggers.get(contents);
        if (lease && emulatedMediaByTab.has(key)) {
          lease.owned = true;
        } else if (!lease) {
          try {
            contents.debugger.detach();
          } catch {
            // Best effort.
          }
        }
      }
    }
    emulatedMediaByTab.delete(key);
  }

  return {
    colorScheme: nextColorScheme || null,
    reducedMotion: nextReducedMotion || null,
  };
}

function getTabMediaEmulation(tabId) {
  const entry = emulatedMediaByTab.get(String(tabId || ''));
  if (!entry) return { colorScheme: null, reducedMotion: null };
  return {
    colorScheme: entry.colorScheme || null,
    reducedMotion: entry.reducedMotion || null,
  };
}

/**
 * Lease the debugger for a scoped internal operation. Release it after the
 * last operation unless L4 access or media emulation still owns the connection.
 */
async function withScopedCdp(contents, tabId, work) {
  if (!contents || contents.isDestroyed()) throw new Error('标签页面不可用');
  const key = String(tabId || contents.id || '');
  let lease = scopedDebuggers.get(contents);
  if (!lease) {
    lease = { users: 0, owned: !isDebuggerAttached(contents) };
    if (lease.owned) contents.debugger.attach('1.3');
    scopedDebuggers.set(contents, lease);
  }
  lease.users += 1;
  try {
    return await work(contents.debugger);
  } finally {
    lease.users -= 1;
    if (lease.users === 0) {
      scopedDebuggers.delete(contents);
      if (lease.owned && !attachedByTab.has(key) && !emulatedMediaByTab.has(key)) {
        try {
          if (!contents.isDestroyed() && isDebuggerAttached(contents)) contents.debugger.detach();
        } catch {
          // Best effort.
        }
      }
    }
  }
}

/** Own a short-lived session on this guest. Flattened child sessions cover frames in other renderers. */
async function withFrameCdp(contents, tabId, { includeIframes = true, frameTreeTimeoutMs }, work) {
  return withScopedCdp(contents, tabId, async (debuggerClient) => {
    const { targetInfo } = await debuggerClient.sendCommand('Target.getTargetInfo');
    const { sessionId: rootSession } = await debuggerClient.sendCommand('Target.attachToTarget', {
      targetId: targetInfo.targetId,
      flatten: true,
    });
    const sessions = new Map([[rootSession, null]]);
    const onMessage = (_event, method, params, session) => {
      if (!sessions.has(session)) return;
      if (method === 'Target.attachedToTarget' && params.targetInfo.type === 'iframe') {
        sessions.set(params.sessionId, { session, frameId: params.targetInfo.parentFrameId, targetId: params.targetInfo.targetId });
      }
      if (method === 'Target.detachedFromTarget') sessions.delete(params.sessionId);
    };
    const send = (session, method, args = {}) => debuggerClient.sendCommand(method, args, session);
    async function sendFrameDiscovery(session, method, args) {
      if (!frameTreeTimeoutMs || session === rootSession) return send(session, method, args);
      // A child renderer can disappear while Chromium is still holding its session open.
      let timer;
      try {
        return await Promise.race([
          send(session, method, args),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('iframe 的渲染进程正在切换')), frameTreeTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    const frames = new Map();
    let root;
    function addTree(tree, session, parentId) {
      if (frames.size >= 100) return;
      const { id, loaderId, securityOrigin, url } = tree.frame;
      const frame = { id, loaderId, securityOrigin, url, session, parentId };
      frames.set(id, frame);
      if (session === rootSession && !root) root = frame;
      if (includeIframes) {
        for (const child of tree.childFrames || []) addTree(child, session, id);
      }
    }
    debuggerClient.on('message', onMessage);
    try {
      // Map iteration also visits sessions attached while walking an ancestor session.
      for (const [session, parent] of sessions) {
        if (frames.size >= 100) break;
        try {
          if (includeIframes) {
            await sendFrameDiscovery(session, 'Target.setAutoAttach', {
              autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }],
            });
          }
          const { frameTree } = await sendFrameDiscovery(session, 'Page.getFrameTree');
          addTree(frameTree, session, parent?.frameId || frameTree.frame.parentId || '');
        } catch (error) {
          if (!parent || sessions.has(session)) throw error;
        }
      }
      return await work({ root, rootSession, frames, sessions, send });
    } finally {
      debuggerClient.removeListener('message', onMessage);
      await debuggerClient.sendCommand('Target.detachFromTarget', { sessionId: rootSession }).catch(() => {});
    }
  });
}

/**
 * Read matched author CSS rules, pseudo-elements, and @keyframes for an element
 * via read-only CDP CSS.getMatchedStylesForNode (works even on cross-origin stylesheets).
 */
async function getMatchedStylesCdp(contents, tabId, selector) {
  const sel = String(selector || '').trim();
  if (!sel) return null;
  try {
    return await withScopedCdp(contents, tabId, async (dbg) => {
      await dbg.sendCommand('DOM.enable').catch(() => {});
      await dbg.sendCommand('CSS.enable').catch(() => {});
      const doc = await dbg.sendCommand('DOM.getDocument', { depth: 1, pierce: true });
      const rootNodeId = doc?.root?.nodeId;
      if (!rootNodeId) return null;
      const hit = await dbg.sendCommand('DOM.querySelector', { nodeId: rootNodeId, selector: sel });
      const nodeId = hit?.nodeId;
      if (!nodeId) return null;
      const matched = await dbg.sendCommand('CSS.getMatchedStylesForNode', { nodeId });
      const formatProps = (style) => {
        const list = Array.isArray(style?.cssProperties) ? style.cssProperties : [];
        return list
          .filter((p) => p && p.name && p.value && !p.disabled && p.parsedOk !== false)
          .slice(0, 40)
          .map((p) => ({ name: p.name, value: p.value, ...(p.important ? { important: true } : {}) }));
      };
      const authorRules = (matched?.matchedCSSRules || [])
        .filter((entry) => entry?.rule?.origin === 'regular')
        .slice(-14)
        .reverse()
        .map((entry) => ({
          selector: entry.rule?.selectorList?.text || '',
          media: Array.isArray(entry.rule?.media)
            ? entry.rule.media.map((m) => m.text).filter(Boolean).slice(0, 3)
            : [],
          properties: formatProps(entry.rule?.style),
        }))
        .filter((r) => r.properties.length > 0);
      const pseudoElements = (matched?.pseudoElements || [])
        .map((pe) => ({
          pseudoType: pe.pseudoType,
          rules: (pe.matches || [])
            .filter((entry) => entry?.rule?.origin === 'regular')
            .slice(-4)
            .map((entry) => ({
              selector: entry.rule?.selectorList?.text || '',
              properties: formatProps(entry.rule?.style),
            }))
            .filter((r) => r.properties.length > 0),
        }))
        .filter((pe) => pe.rules.length > 0);
      const keyframes = (matched?.cssKeyframesRules || [])
        .slice(0, 8)
        .map((kf) => ({
          name: kf.animationName?.text || '',
          steps: (kf.keyframes || []).slice(0, 10).map((step) => ({
            offset: step.keyText?.text || '',
            properties: formatProps(step.style),
          })),
        }))
        .filter((kf) => kf.name);
      return {
        inlineStyle: formatProps(matched?.inlineStyle),
        matchedRules: authorRules,
        pseudoElements,
        keyframes,
      };
    });
  } catch {
    return null;
  }
}

/**
 * Capture a bounded full-page JPEG screenshot via CDP Page.captureScreenshot
 * with captureBeyondViewport (inspired by chrome-devtools-mcp screenshot.ts).
 */
async function captureFullPageScreenshotCdp(contents, tabId, options = {}) {
  const maxWidth = Math.min(1440, Math.max(320, Number(options.maxWidth) || 1440));
  const maxHeight = Math.min(8000, Math.max(400, Number(options.maxHeight) || 6400));
  const quality = Math.min(90, Math.max(50, Number(options.quality) || 76));
  const dims = await withTimeout(
    contents.executeJavaScript(`(() => ({
      width: Math.max(1, Math.round(Math.max(document.documentElement?.scrollWidth || 0, document.body?.scrollWidth || 0, window.innerWidth || 1))),
      height: Math.max(1, Math.round(Math.max(document.documentElement?.scrollHeight || 0, document.body?.scrollHeight || 0, window.innerHeight || 1))),
      viewportWidth: Math.max(1, Math.round(window.innerWidth || 1)),
      dpr: window.devicePixelRatio || 1,
    }))()`, true),
    10_000,
    '读取页面尺寸超时，页面可能正忙或无响应',
    options.signal,
  );
  const targetWidth = Math.max(1, Math.min(dims.viewportWidth || dims.width, dims.width));
  const clippedHeight = Math.min(maxHeight, dims.height);
  const scale = Math.min(1, maxWidth / Math.max(1, targetWidth));
  const shot = await withScopedCdp(contents, tabId, (dbg) => withTimeout(
    dbg.sendCommand('Page.captureScreenshot', {
      format: 'jpeg',
      quality,
      captureBeyondViewport: true,
      fromSurface: true,
      clip: {
        x: 0,
        y: 0,
        width: targetWidth,
        height: clippedHeight,
        scale,
      },
    }),
    15_000,
    '全页截图超时，请稍后重试或缩小截图范围',
    options.signal,
  ));
  if (!shot?.data) throw new Error('全页截图返回空数据');
  return {
    mimeType: 'image/jpeg',
    data: shot.data,
    width: Math.max(1, Math.round(targetWidth * scale)),
    height: Math.max(1, Math.round(clippedHeight * scale)),
    fullPage: true,
    truncatedHeight: dims.height > maxHeight,
    pageHeight: dims.height,
  };
}

/**
 * Fallback viewport/element screenshot via CDP Page.captureScreenshot when
 * Electron's `webContents.capturePage()` stalls on an occluded/background tab.
 */
async function captureViewportScreenshotCdp(contents, tabId, options = {}) {
  const quality = Math.min(90, Math.max(50, Number(options.quality) || 76));
  const rect = options.rect;
  const params = {
    format: 'jpeg',
    quality,
    fromSurface: true,
    ...(rect ? {
      clip: {
        x: Math.max(0, Math.round(Number(rect.x) || 0)),
        y: Math.max(0, Math.round(Number(rect.y) || 0)),
        width: Math.max(1, Math.round(Number(rect.width) || 1)),
        height: Math.max(1, Math.round(Number(rect.height) || 1)),
        scale: 1,
      },
    } : {}),
  };
  const shot = await withScopedCdp(contents, tabId, (dbg) => withTimeout(
    dbg.sendCommand('Page.captureScreenshot', params),
    10_000,
    '页面截图超时，请确认浏览器标签页正在响应',
    options.signal,
  ));
  if (!shot?.data) throw new Error('CDP 页面截图返回空数据');
  return {
    mimeType: 'image/jpeg',
    data: shot.data,
    width: rect ? Math.max(1, Math.round(rect.width)) : 0,
    height: rect ? Math.max(1, Math.round(rect.height)) : 0,
    fullPage: false,
  };
}

/**
 * Send a CDP method to a guest tab after dual gates.
 */
async function sendBrowserCdp(tabId, method, params = {}) {
  const name = String(method || '').trim();
  if (!name) throw new Error('需要 CDP method');
  if (name.length > 200) throw new Error('CDP method 过长');
  const blocked = /^(Browser\.|Target\.close|Target\.createTarget|Target\.attachToBrowserTarget)/i;
  if (blocked.test(name)) {
    const error = new Error(`出于安全考虑，不允许 CDP 方法：${name}`);
    error.code = 'cdp_method_blocked';
    throw error;
  }
  if (!isBrowserCdpEnabled()) {
    const error = new Error('完整 CDP 访问默认关闭。请在设置 → 浏览器 → 开发者模式中开启。');
    error.code = 'cdp_disabled';
    throw error;
  }
  const entry = resolveBrowserTab(tabId);
  assertBrowserCdpAllowed(entry.url);
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('标签尚未就绪（缺少 webContentsId）');
  attachDebugger(contents, entry.id);
  let result;
  try {
    result = await sendCdpCommand(contents, name, params && typeof params === 'object' ? params : {});
  } catch (cause) {
    const message = cause && cause.message ? String(cause.message) : String(cause || 'CDP 调用失败');
    const error = new Error(message);
    error.code = 'cdp_command_failed';
    throw error;
  }
  let preview = result;
  try {
    const encoded = JSON.stringify(result);
    if (typeof encoded === 'string' && encoded.length > 50_000) {
      preview = { truncated: true, size: encoded.length, note: '结果过大，已省略正文' };
    }
  } catch {
    preview = { ok: true, note: '结果不可 JSON 序列化' };
  }
  return {
    ok: true,
    tabId: entry.id,
    url: entry.url,
    method: name,
    result: preview,
  };
}

function detachBrowserCdp(tabId) {
  const entry = resolveBrowserTab(tabId);
  const contents = getTabWebContents(entry);
  detachDebugger(contents, entry.id);
  return { ok: true, tabId: entry.id };
}

function listBrowserCdpSessions() {
  return [...attachedByTab.entries()].map(([tabId, state]) => ({ tabId, attached: Boolean(state.attached) }));
}

module.exports = {
  captureFullPageScreenshotCdp,
  captureViewportScreenshotCdp,
  detachBrowserCdp,
  getMatchedStylesCdp,
  getTabMediaEmulation,
  listBrowserCdpSessions,
  sendBrowserCdp,
  setTabMediaEmulation,
  withFrameCdp,
};
