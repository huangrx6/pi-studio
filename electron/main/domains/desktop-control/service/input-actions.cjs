const { assertDesktopEnabled } = require('./policy.cjs');
const { assertDesktopPermissions } = require('./permissions.cjs');
const { bindPopupClick, popupChanged, bindFrame } = require('./popup-observation.cjs');

const SEARCH_POPUP_WAIT_MS = 1200;

function normalizeCursorForBounds(x, y, bounds, kind = 'click') {
  if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y)) || !bounds) return null;
  const w = Number(bounds.width) || 0;
  const h = Number(bounds.height) || 0;
  if (w <= 1 || h <= 1) return null;
  const nx = Math.round(((Number(x) - (Number(bounds.x) || 0)) / w) * 1000);
  const ny = Math.round(((Number(y) - (Number(bounds.y) || 0)) / h) * 1000);
  return {
    normX: Math.max(0, Math.min(1000, nx)),
    normY: Math.max(0, Math.min(1000, ny)),
    kind,
  };
}

const VIRTUAL_STAGE_FALLBACK_CODES = new Set([
  'virtual_stage_unavailable',
  'stage_window_not_accessible',
  'stage_move_failed',
]);

function isVirtualStageFallbackError(err) {
  return Boolean(err && VIRTUAL_STAGE_FALLBACK_CODES.has(String(err.code || '')));
}

function canUseVirtualStageActions(actions) {
  if (!Array.isArray(actions)) return false;
  return actions.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const kind = String(item.type || item.action || '').trim().toLowerCase();
    if (kind === 'launch' || item.waitFor) return false;
    if (item.ref || item.elementPath || item.path || item.toRef || item.toElementPath || item.toPath) return false;
    return true;
  });
}

function stepEffect(step) {
  if (!step.ok) {
    if (step.type === 'wait' || ['desktop_target_not_found', 'desktop_frame_changed', 'desktop_popup_changed',
      'desktop_target_not_enabled', 'desktop_secure_target', 'desktop_window_required', 'desktop_act_invalid',
      'desktop_input_not_delivered', 'desktop_target_occluded'].includes(step.code)) return 'not_dispatched';
    return 'unknown';
  }
  return ['launch', 'wait'].includes(step.type) || step.valueVerified === true ? 'confirmed' : 'delivered';
}

async function waitForControl(adapter, target, windowId, condition, timeout, deps) {
  const { name, state, value } = condition;
  if (!name || !['visible', 'absent', 'enabled', 'focused', 'value'].includes(state) || (state === 'value' && typeof value !== 'string')) {
    throw Object.assign(new Error('请为等待条件指定控件名称和有效状态。'), { code: 'desktop_act_invalid' });
  }
  const started = performance.now();
  do {
    const snapshot = await adapter.captureSnapshot(target, { windowId, maxNodes: 120 }, deps);
    const candidates = snapshot.nodes.filter(node => !node.secure && (node.name === name || node.description === name));
    if (state === 'absent' && candidates.length === 0 && !snapshot.truncated) return Math.round(performance.now() - started);
    if (candidates.length === 1) {
      const [node] = candidates;
      const matched = state === 'visible' ? node.bounds?.width > 0 && node.bounds?.height > 0
        : state === 'value' ? node.value === value : node[state] === true;
      if (matched) return Math.round(performance.now() - started);
    }
    const remaining = timeout - (performance.now() - started);
    if (remaining <= 0) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(80, remaining)));
  } while (performance.now() - started < timeout);
  throw Object.assign(new Error('等待目标控件状态变化超时，请检查最新窗口。'), { code: 'desktop_wait_timeout' });
}

// Single actions and batches must use the same permission monitor, observed
// window targets and preview lifecycle as the service that created them.
function createInputActions({
  deps, platform, permissionDeps, observeDeps, getAdapter, preferences, ensureAppAllowed,
  resolveAppTarget, matchRunningByQuery, matchStaticMappingTargets, knownWindowTargets, chooseWindow,
  lifecycle, stageCaptureResult, publishPreview, showControlBadge, captureActionResult, recordActivity, launch,
}) {
  function runKeyboardAction(kind, target, options, actionDeps = observeDeps) {
    const monitor = permissionDeps.keyboardMonitor;
    if (!monitor) return getAdapter()[kind](target, options, actionDeps);
    const run = () => getAdapter()[kind](target, options, { ...actionDeps, assertKeyboardAllowed: monitor.assertAllowed });
    return monitor.run(run, canUseAccessibleField(kind, options));
  }

  function canUseAccessibleField(kind, item) {
    return platform === 'darwin' && kind === 'type' && item.submit !== true && Boolean(item.ref || item.elementPath);
  }

  async function click(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('click', permissionDeps);
    const adapter = getAdapter();
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '在该应用窗口内执行点击。' });
      if (query.windowId == null) {
        const error = new Error('点击需要明确的 windowId。请先用 desktop_windows 获取窗口。');
        error.code = 'desktop_window_required';
        throw error;
      }
      const latest = lifecycle.current()?.popupObservation;
      const action = bindPopupClick(bindFrame({
        type: query.button === 'right' ? 'right_click' : (query.double ? 'double_click' : 'click'),
        popupWindowId: query.popupWindowId,
        ref: query.ref,
        elementPath: query.elementPath || query.nodePath || query.targetPath,
        x: query.x, y: query.y, rx: query.rx, ry: query.ry,
        normX: query.normX, normY: query.normY,
        imageWidth: query.imageWidth, imageHeight: query.imageHeight,
        frameId: query.frameId,
        button: query.button, double: query.double, clickCount: query.clickCount,
      }, latest, target, query.windowId, query.frameId ? await adapter.assertWindowOwnership(target, query.windowId, observeDeps) : null),
      latest, target, query.windowId);
      if (platform === 'darwin' && typeof observeDeps.stageAct === 'function' && !action.ref && !action.elementPath) {
        try {
          const stageRes = await observeDeps.stageAct({
            windowId: Number(query.windowId),
            appName: target.name,
            bundleId: target.bundleId,
            appPath: target.path,
            actions: [action],
            observedBounds: action.observedBounds,
            pid: action.observedPid,
            captureAfter: true,
            settleMs: 120,
            maxEdge: 960,
            restoreFocus: true,
          });
          if (stageRes.failedStep) {
            const err = new Error(stageRes.failedStep.error || '点击失败。');
            err.code = stageRes.failedStep.code || 'desktop_click_failed';
            throw err;
          }
          const step = (stageRes.steps && stageRes.steps[0]) || {};
          const previewShot = stageRes.screenshot?.data ? {
            mimeType: String(stageRes.screenshot.mimeType || 'image/png'),
            data: String(stageRes.screenshot.data),
            panels: stageRes.screenshot.panels || [],
            overlayCount: Number(stageRes.screenshot.overlayCount || 0),
            imageWidth: Number(stageRes.screenshot.imageWidth) || null,
            imageHeight: Number(stageRes.screenshot.imageHeight) || null,
            capturedAt: Date.now(),
          } : undefined;
          const result = {
            ok: true,
            staged: stageRes.staged === true,
            appName: String(target.name || ''),
            bundleId: String(target.bundleId || ''),
            windowId: Number(query.windowId),
            title: '',
            bounds: stageRes.bounds || null,
            x: step.x ?? null,
            y: step.y ?? null,
            button: query.button === 'right' ? 'right' : 'left',
            clickCount: query.double ? 2 : (Number(query.clickCount) || 1),
            ref: '',
            path: '',
            role: '',
            name: '',
            mode: stageRes.staged ? 'virtual_stage' : 'background',
            method: step.method || (stageRes.staged ? 'virtual_stage' : 'background'),
          };
          publishPreview({
            sessionId: query.sessionId,
            appName: result.appName,
            bundleId: result.bundleId,
            windowId: result.windowId,
            action: '点击',
            status: 'active',
            staged: stageRes.staged === true,
            overlayCount: previewShot?.overlayCount,
            bounds: result.bounds,
            cursor: normalizeCursorForBounds(result.x, result.y, result.bounds, 'click'),
            screenshot: previewShot,
            imageWidth: previewShot?.imageWidth,
            imageHeight: previewShot?.imageHeight,
          });
          recordActivity({
            tool: 'desktop_click',
            ok: true,
            appName: result.appName,
            bundleId: result.bundleId,
            windowId: result.windowId,
            detail: `click @${result.x},${result.y} ${result.mode}`,
          }, db || deps.db);
          return result;
        } catch (stageErr) {
          if (!isVirtualStageFallbackError(stageErr)) throw stageErr;
        }
      }
      if (action.popupWindowId != null && platform !== 'win32') throw popupChanged();
      const result = await adapter.click(target, {
        ...action,
        windowId: query.windowId,
        ref: query.ref,
        path: query.elementPath || query.nodePath || query.targetPath,
      }, { ...observeDeps, sessionId: query.sessionId });
      if (result.bounds && result.method !== 'AXPress') showControlBadge(result.bounds);
      publishPreview({
        sessionId: query.sessionId,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        action: '点击',
        status: 'active',
        bounds: result.bounds || null,
        cursor: normalizeCursorForBounds(result.x, result.y, result.bounds, 'click'),
      });
      recordActivity({
        tool: 'desktop_click',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        detail: result.ref
          ? `click ${result.ref} @${result.x},${result.y}`
          : `click @${result.x},${result.y}`,
      }, db || deps.db);
      return result;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_click',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_click_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function type(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions(canUseAccessibleField('type', query) ? 'snapshot' : 'type', permissionDeps);
    const adapter = getAdapter();
    const observeSearch = query.searchField === true && query.submit !== true;
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '向该应用窗口输入文本。' });
      if (query.windowId == null) {
        const error = new Error('输入需要明确的 windowId。请先用 desktop_windows 获取窗口。');
        error.code = 'desktop_window_required';
        throw error;
      }
      if (platform === 'darwin'
        && typeof observeDeps.stageAct === 'function'
        && !query.ref && !query.elementPath && !query.nodePath && !query.targetPath) {
        try {
          const action = {
            type: 'type',
            text: query.text,
            x: query.x,
            y: query.y,
            rx: query.rx,
            ry: query.ry,
            normX: query.normX,
            normY: query.normY,
            imageWidth: query.imageWidth,
            imageHeight: query.imageHeight,
            clear: query.clear === true,
            submit: query.submit === true,
          };
          const stageRes = await observeDeps.stageAct({
            windowId: Number(query.windowId),
            appName: target.name,
            bundleId: target.bundleId,
            appPath: target.path,
            actions: [action],
            searchField: observeSearch,
            captureAfter: observeSearch,
            settleMs: 0,
            popupWaitMs: observeSearch ? SEARCH_POPUP_WAIT_MS : 0,
            restoreFocus: true,
          });
          if (stageRes.failedStep) {
            const err = new Error(stageRes.failedStep.error || '输入失败。');
            err.code = stageRes.failedStep.code || 'desktop_type_failed';
            throw err;
          }
          const step = (stageRes.steps && stageRes.steps[0]) || {};
          const result = {
            ok: true,
            staged: stageRes.staged === true,
            appName: String(target.name || ''),
            bundleId: String(target.bundleId || ''),
            windowId: Number(query.windowId),
            title: '',
            bounds: stageRes.bounds || null,
            chars: Number(step.chars || String(query.text || '').length),
            method: step.method || 'virtual_stage_unicode',
            submitted: Boolean(query.submit === true),
            valueVerified: false,
            ref: '',
            path: '',
            role: '',
            name: '',
            mode: stageRes.staged ? 'virtual_stage' : 'focused',
            ...stageCaptureResult(stageRes, target, Number(query.windowId), stageRes.bounds),
          };
          publishPreview({
            sessionId: query.sessionId,
            appName: result.appName,
            bundleId: result.bundleId,
            windowId: result.windowId,
            action: '输入',
            status: result.screenshotError ? 'error' : 'active',
            staged: result.staged,
            bounds: result.bounds,
            screenshot: result.screenshot,
            errorMessage: result.screenshotError?.message,
            overlayCount: result.screenshot?.overlayCount,
            imageWidth: result.screenshot?.imageWidth,
            imageHeight: result.screenshot?.imageHeight,
          });
          recordActivity({
            tool: 'desktop_type',
            ok: true,
            appName: result.appName,
            bundleId: result.bundleId,
            windowId: result.windowId,
            detail: `type ${result.chars || 0} chars ${result.mode}`,
          }, db || deps.db);
          return result;
        } catch (stageErr) {
          if (!isVirtualStageFallbackError(stageErr)) throw stageErr;
        }
      }
      const result = await runKeyboardAction('type', target, {
        windowId: query.windowId,
        text: query.text,
        ref: query.ref,
        elementPath: query.elementPath || query.nodePath || query.targetPath,
        path: query.elementPath || query.nodePath || query.targetPath,
        x: query.x,
        y: query.y,
        rx: query.rx,
        ry: query.ry,
        normX: query.normX,
        normY: query.normY,
        imageWidth: query.imageWidth,
        imageHeight: query.imageHeight,
        clear: query.clear === true,
        submit: query.submit === true,
      }, { ...observeDeps, sessionId: query.sessionId });
      const capture = observeSearch ? await captureActionResult(adapter, target, result.windowId, 0, SEARCH_POPUP_WAIT_MS) : {};
      if (result.bounds && result.method !== 'AXValue') showControlBadge(result.bounds);
      recordActivity({
        tool: 'desktop_type',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        // Never log the typed text—only length + targeting metadata.
        detail: result.ref
          ? `type ${result.chars || 0} chars → ${result.ref}`
          : `type ${result.chars || 0} chars`,
      }, db || deps.db);
      return { ...result, ...capture };
    } catch (cause) {
      recordActivity({
        tool: 'desktop_type',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_type_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function scroll(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('scroll', permissionDeps);
    const adapter = getAdapter();
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '在该应用窗口内滚动页面。' });
      if (query.windowId == null) {
        const error = new Error('滚动需要明确的 windowId。请先用 desktop_windows 获取窗口。');
        error.code = 'desktop_window_required';
        throw error;
      }
      const result = await adapter.scroll(target, {
        windowId: query.windowId,
        direction: query.direction,
        amount: query.amount,
        dx: query.dx,
        dy: query.dy,
        ref: query.ref,
        path: query.elementPath || query.nodePath || query.targetPath,
        elementPath: query.elementPath || query.nodePath || query.targetPath,
        x: query.x,
        y: query.y,
        rx: query.rx,
        ry: query.ry,
        normX: query.normX,
        normY: query.normY,
      }, { ...observeDeps, sessionId: query.sessionId });
      if (result.bounds) showControlBadge(result.bounds);
      recordActivity({
        tool: 'desktop_scroll',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        detail: result.ref
          ? `scroll ${result.direction || ''} ${result.amount || 0} → ${result.ref}`
          : `scroll ${result.direction || ''} ${result.amount || 0} @${result.x},${result.y}`,
      }, db || deps.db);
      return result;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_scroll',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_scroll_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function drag(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('drag', permissionDeps);
    const adapter = getAdapter();
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '在该应用窗口内拖拽元素。' });
      if (query.windowId == null) {
        const error = new Error('拖拽需要明确的 windowId。请先用 desktop_windows 获取窗口。');
        error.code = 'desktop_window_required';
        throw error;
      }
      const result = await adapter.drag(target, {
        windowId: query.windowId,
        ref: query.ref || query.fromRef,
        elementPath: query.elementPath || query.fromElementPath || query.fromPath,
        path: query.elementPath || query.fromElementPath || query.fromPath,
        x: query.x != null ? query.x : query.fromX,
        y: query.y != null ? query.y : query.fromY,
        rx: query.rx != null ? query.rx : query.fromRx,
        ry: query.ry != null ? query.ry : query.fromRy,
        normX: query.normX != null ? query.normX : query.fromNormX,
        normY: query.normY != null ? query.normY : query.fromNormY,
        toRef: query.toRef || query.endRef,
        toElementPath: query.toElementPath || query.toPath || query.endElementPath || query.endPath,
        toPath: query.toElementPath || query.toPath || query.endElementPath || query.endPath,
        toX: query.toX != null ? query.toX : query.endX,
        toY: query.toY != null ? query.toY : query.endY,
        toRx: query.toRx != null ? query.toRx : query.endRx,
        toRy: query.toRy != null ? query.toRy : query.endRy,
        toNormX: query.toNormX != null ? query.toNormX : query.endNormX,
        toNormY: query.toNormY != null ? query.toNormY : query.endNormY,
        steps: query.steps,
      }, { ...observeDeps, sessionId: query.sessionId });
      if (result.bounds) showControlBadge(result.bounds);
      recordActivity({
        tool: 'desktop_drag',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        detail: result.fromRef || result.toRef
          ? `drag ${result.fromRef || 'pt'}→${result.toRef || 'pt'} ${result.dx},${result.dy}`
          : `drag @${result.fromX},${result.fromY}→${result.toX},${result.toY}`,
      }, db || deps.db);
      return result;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_drag',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_drag_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function hotkey(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('hotkey', permissionDeps);
    const adapter = getAdapter();
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '向该应用窗口发送快捷键。' });
      if (query.windowId == null) {
        const error = new Error('快捷键需要明确的 windowId。请先用 desktop_windows 获取窗口。');
        error.code = 'desktop_window_required';
        throw error;
      }
      if (platform === 'darwin' && typeof observeDeps.stageAct === 'function') {
        try {
          const stageRes = await observeDeps.stageAct({
            windowId: Number(query.windowId),
            appName: target.name,
            bundleId: target.bundleId,
            appPath: target.path,
            actions: [{
              type: 'hotkey',
              key: query.key || query.keys,
              modifiers: query.modifiers || query.mods,
            }],
            captureAfter: true,
            settleMs: 120,
            maxEdge: 960,
            restoreFocus: true,
          });
          if (stageRes.failedStep) {
            const err = new Error(stageRes.failedStep.error || '快捷键执行失败。');
            err.code = stageRes.failedStep.code || 'desktop_hotkey_failed';
            throw err;
          }
          const step = (stageRes.steps && stageRes.steps[0]) || {};
          const previewShot = stageRes.screenshot?.data ? {
            mimeType: String(stageRes.screenshot.mimeType || 'image/png'),
            data: String(stageRes.screenshot.data),
            panels: stageRes.screenshot.panels || [],
            overlayCount: Number(stageRes.screenshot.overlayCount || 0),
            imageWidth: Number(stageRes.screenshot.imageWidth) || null,
            imageHeight: Number(stageRes.screenshot.imageHeight) || null,
            capturedAt: Date.now(),
          } : undefined;
          const result = {
            ok: true,
            staged: true,
            appName: String(target.name || ''),
            bundleId: String(target.bundleId || ''),
            windowId: Number(query.windowId),
            title: '',
            bounds: stageRes.bounds || null,
            key: String(query.key || ''),
            chord: String(step.chord || query.key || ''),
            method: 'virtual_stage',
          };
          publishPreview({
            sessionId: query.sessionId,
            appName: result.appName,
            bundleId: result.bundleId,
            windowId: result.windowId,
            action: '快捷键',
            status: 'active',
            staged: true,
            overlayCount: previewShot?.overlayCount,
            bounds: result.bounds,
            screenshot: previewShot,
            imageWidth: previewShot?.imageWidth,
            imageHeight: previewShot?.imageHeight,
          });
          recordActivity({
            tool: 'desktop_hotkey',
            ok: true,
            appName: result.appName,
            bundleId: result.bundleId,
            windowId: result.windowId,
            detail: `hotkey ${result.chord || result.key || ''} staged`.trim(),
          }, db || deps.db);
          return result;
        } catch (stageErr) {
          if (!isVirtualStageFallbackError(stageErr)) throw stageErr;
        }
      }
      const result = await runKeyboardAction('hotkey', target, {
        windowId: query.windowId,
        key: query.key,
        keys: query.keys,
        modifiers: query.modifiers || query.mods,
        mods: query.mods || query.modifiers,
      });
      if (result.bounds) showControlBadge(result.bounds);
      recordActivity({
        tool: 'desktop_hotkey',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        detail: `hotkey ${result.chord || result.key || ''}`.trim(),
      }, db || deps.db);
      return result;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_hotkey',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_hotkey_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  /**
   * Codex-style batched Computer Use executor:
   * runs a short sequence of micro-actions (launch / click / double_click / type /
   * hotkey / scroll / drag / wait) in one turn, keeps the target-window control
   * badge visible, halts cleanly on mid-batch errors, and automatically returns
   * a fresh shadowless window screenshot so the model never wastes turns on
   * manual screenshot calls.
   */
  async function act(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('click', permissionDeps);
    const adapter = getAdapter();
    const rawActions = Array.isArray(query.actions) ? query.actions : [];
    if (rawActions.length > 16) {
      const error = new Error('单次批处理动作最多 16 步。');
      error.code = 'desktop_act_too_many';
      throw error;
    }

    if (permissionDeps.keyboardMonitor?.status === 'denied' && rawActions.some((item) => {
      const kind = String(item?.type || item?.action || '').trim().toLowerCase();
      return kind === 'hotkey' || (kind === 'type' && !canUseAccessibleField(kind, { ...item, elementPath: item.elementPath || item.path }));
    })) {
      permissionDeps.keyboardMonitor.assertAllowed();
    }
    const wantScreenshot = query.screenshot !== false;
    const lastAction = rawActions.at(-1);
    const endsWithWait = String(lastAction?.type || lastAction?.action || '').trim().toLowerCase() === 'wait';
    const popupWaitMs = wantScreenshot && query.searchField === true && query.settleMs == null && !endsWithWait ? SEARCH_POPUP_WAIT_MS : 0;
    const requestedSettleMs = Number(query.settleMs ?? (popupWaitMs || endsWithWait ? 0 : 260));
    const settleMs = Number.isFinite(requestedSettleMs) ? Math.min(Math.max(requestedSettleMs, 0), 3000) : 260;
    const sessionId = String(query.sessionId || '');
    const actionDeps = { ...observeDeps, sessionId };

    let target = null;
    let windowId = query.windowId != null ? Number(query.windowId) : null;
    let currentBounds = null;
    let currentWindow;
    const steps = [];
    let failedStep = null;

    try {
      const running = await adapter.listRunningApps(observeDeps);
      let wantedName = String(query.appName || query.name || '').trim();
      let wantedBundle = String(query.bundleId || '').trim();
      let wantedPath = String(query.path || '').trim();
      if (!wantedName && !wantedBundle && !wantedPath && windowId != null) {
        const remembered = knownWindowTargets.get(windowId);
        if (remembered) {
          wantedName = remembered.name;
          wantedBundle = remembered.bundleId;
          wantedPath = remembered.path;
        }
      }
      if (!wantedName && !wantedBundle && !wantedPath) {
        const error = new Error('desktop_act 需要提供 appName、bundleId 或 path。');
        error.code = 'desktop_invalid_app';
        throw error;
      }

      // Match running app first (including English bundle basename); if not found, resolve from static mappings.
      const runningMatch = matchRunningByQuery(running, { wantedName, wantedBundle, wantedPath })[0];
      if (runningMatch) {
        target = runningMatch;
      } else {
        const { matchedRunning, mapped } = await matchStaticMappingTargets(running, { wantedName, wantedBundle, wantedPath });
        if (matchedRunning[0]) {
          target = matchedRunning[0];
        } else {
          target = mapped
            ? {
              name: mapped.displayName || mapped.name,
              displayName: mapped.displayName || mapped.name,
              bundleId: mapped.bundleId,
              path: mapped.path,
            }
            : {
              name: wantedName || wantedBundle || wantedPath,
              bundleId: wantedBundle,
              path: wantedPath,
            };
        }
      }

      // Single approval check for the whole batch (shows inline Codex-style card if needed).
      await ensureAppAllowed(target, {
        sessionId,
        db,
        actionLabel: `允许智能体在当前对话中操作「${target.name}」窗口。`,
      });

      const hasExplicitLaunch = rawActions.some((a) => String(a?.type || '').toLowerCase() === 'launch');
      if (windowId == null) {
        const wins = await adapter.listWindowsForApp(target, observeDeps).catch(() => []);
        const visible = chooseWindow(wins, platform);
        if (visible) {
          currentWindow = visible;
          windowId = visible.windowId;
          currentBounds = visible.bounds || null;
        } else if (!hasExplicitLaunch && query.autoLaunch !== false) {
          const launched = await launch({
            appName: target.name,
            bundleId: target.bundleId,
            path: target.path,
            sessionId,
            waitMs: 5000,
          }, db);
          windowId = launched.windowId;
          currentBounds = launched.bounds || null;
          steps.push({ index: 0, type: 'launch', ok: true, windowId, auto: true });
        }
      } else {
        currentWindow = await adapter.assertWindowOwnership(target, windowId, observeDeps);
        currentBounds = currentWindow.bounds || null;
      }

      const latest = lifecycle.current()?.popupObservation;
      const boundActions = rawActions.map(action => bindPopupClick(bindFrame(action, latest, target, windowId, currentWindow), latest, target, windowId));
      const visualAction = boundActions.find(action => action?.observedBounds);
      const hasPopupClick = boundActions.some(action => action?.popupWindowId != null);
      if (hasPopupClick && boundActions.length !== 1) {
        throw Object.assign(new Error('请单独点击截图中的弹窗，然后读取新的窗口画面。'), { code: 'desktop_act_invalid' });
      }
      if (platform === 'darwin'
        && windowId != null
        && typeof observeDeps.stageAct === 'function'
        && rawActions.some(item => String(item?.type || item?.action || '').trim().toLowerCase() !== 'wait')
        && canUseVirtualStageActions(rawActions)) {
        try {
          const stageRes = await observeDeps.stageAct({
            windowId,
            appName: target.name,
            bundleId: target.bundleId,
            appPath: target.path,
            actions: boundActions,
            observedBounds: visualAction?.observedBounds,
            pid: visualAction?.observedPid,
            searchField: query.searchField === true,
            captureAfter: wantScreenshot,
            settleMs,
            popupWaitMs,
            includePopups: true,
            maxEdge: 1440,
            restoreFocus: true,
          });
          const stageSteps = Array.isArray(stageRes.steps) ? stageRes.steps : [];
          const stageFailed = stageRes.failedStep || null;
          const stageBounds = stageRes.bounds || currentBounds;
          const stageCapture = stageCaptureResult(stageRes, target, windowId, stageBounds);
          const stageOk = !stageFailed && stageRes.ok !== false;
          const stageLastPoint = [...stageSteps].reverse().find((step) => step.ok && step.x != null && step.y != null);
          const stageLast = [...stageSteps].reverse().find((step) => step.ok) || stageSteps[stageSteps.length - 1];
          const stageStepLabels = {
            launch: '启动应用',
            click: '点击',
            double_click: '双击',
            right_click: '右键',
            type: '输入',
            hotkey: '快捷键',
            scroll: '滚动',
            drag: '拖拽',
            wait: '等待',
          };
          publishPreview({
            sessionId,
            appName: target.name || '',
            bundleId: target.bundleId || '',
            windowId,
            title: '',
            action: stageStepLabels[stageLast?.type] || '后台操作',
            status: stageFailed ? 'error' : 'active',
            staged: stageRes.staged === true,
            errorMessage: stageFailed?.error || stageCapture.screenshotError?.message,
            overlayCount: stageCapture.screenshot?.overlayCount,
            bounds: stageBounds,
            cursor: stageLastPoint
              ? normalizeCursorForBounds(stageLastPoint.x, stageLastPoint.y, stageBounds, stageLastPoint.type === 'scroll' ? 'scroll' : 'click')
              : null,
            screenshot: stageCapture.screenshot,
            imageWidth: stageCapture.screenshot?.imageWidth,
            imageHeight: stageCapture.screenshot?.imageHeight,
          });
          const detailParts = [`${stageSteps.filter((s) => s.ok).length}/${rawActions.length} steps`, stageRes.staged ? 'staged' : 'background'];
          if (stageCapture.screenshot) detailParts.push('+shot');
          if (stageCapture.screenshotError) detailParts.push('截图失败');
          recordActivity({
            tool: 'desktop_act',
            ok: stageOk,
            appName: target.name || '',
            bundleId: target.bundleId || '',
            windowId,
            code: stageFailed?.code || stageCapture.screenshotError?.code || '',
            detail: detailParts.join(' '),
          }, db || deps.db);
          return {
            ok: stageOk,
            staged: stageRes.staged === true,
            appName: target.name || '',
            bundleId: target.bundleId || '',
            windowId,
            bounds: stageBounds,
            steps: [...steps, ...stageSteps].map(step => ({ ...step, effect: stepEffect(step) })),
            ...(stageFailed ? { failedStep: stageFailed } : {}),
            ...stageCapture,
          };
        } catch (stageErr) {
          if (!isVirtualStageFallbackError(stageErr)) throw stageErr;
          // Virtual stage unavailable or refused by this window: fall through cleanly to standard path.
        }
      }

      if (hasPopupClick && platform !== 'win32') throw popupChanged();

      for (let i = 0; i < rawActions.length; i += 1) {
        const item = boundActions[i] && typeof boundActions[i] === 'object' ? boundActions[i] : {};
        const kind = String(item.type || item.action || '').trim().toLowerCase();
        try {
          if (kind === 'launch') {
            if (query.windowId != null) {
              // A launch step cannot replace an explicitly bound window with a sibling.
              await adapter.assertWindowOwnership(target, windowId, observeDeps);
              steps.push({ index: i + 1, type: 'launch', ok: true, windowId, alreadyRunning: true });
              continue;
            }
            const launched = await launch({
              appName: target.name,
              bundleId: target.bundleId,
              path: target.path,
              sessionId,
              waitMs: item.waitMs != null ? item.waitMs : 5000,
            }, db);
            windowId = launched.windowId;
            currentBounds = launched.bounds || currentBounds;
            steps.push({ index: i + 1, type: 'launch', ok: true, windowId, alreadyRunning: launched.alreadyRunning });
          } else if (kind === 'wait') {
            const ms = Math.min(Math.max(Number(item.ms) || 300, 30), 5000);
            if (item.waitFor) {
              if (windowId == null) throw Object.assign(new Error('等待控件需要明确的窗口。'), { code: 'desktop_window_required' });
              const elapsed = await waitForControl(adapter, target, windowId, item.waitFor, ms, actionDeps);
              steps.push({ index: i + 1, type: 'wait', ok: true, ms: elapsed });
            } else {
              await new Promise((resolve) => setTimeout(resolve, ms));
              steps.push({ index: i + 1, type: 'wait', ok: true, ms });
            }
          } else {
            if (windowId == null) {
              const error = new Error(`应用「${target.name}」当前没有可见窗口，无法执行 ${kind || '操作'}。`);
              error.code = 'desktop_window_required';
              throw error;
            }
            if (kind === 'click' || kind === 'double_click' || kind === 'right_click') {
              const res = await adapter.click(target, {
                windowId,
                popupWindowId: item.popupWindowId,
                popupBounds: item.popupBounds,
                observedBounds: item.observedBounds,
                observedPid: item.observedPid,
                ref: item.ref,
                path: item.elementPath || item.path,
                x: item.x,
                y: item.y,
                rx: item.rx,
                ry: item.ry,
                normX: item.normX,
                normY: item.normY,
                imageWidth: item.imageWidth,
                imageHeight: item.imageHeight,
                button: kind === 'right_click' ? 'right' : item.button,
                double: kind === 'double_click' || item.double === true,
                clickCount: item.clickCount,
              }, actionDeps);
              if (res.bounds) currentBounds = res.bounds;
              steps.push({ index: i + 1, type: kind, ok: true, x: res.x, y: res.y, ref: res.ref || '', ...(res.method ? { method: res.method } : {}) });
            } else if (kind === 'type') {
              const res = await runKeyboardAction('type', target, {
                windowId,
                text: item.text,
                ref: item.ref,
                elementPath: item.elementPath || item.path,
                path: item.elementPath || item.path,
                x: item.x,
                y: item.y,
                rx: item.rx,
                ry: item.ry,
                normX: item.normX,
                normY: item.normY,
                imageWidth: item.imageWidth,
                imageHeight: item.imageHeight,
                clear: item.clear === true,
                submit: item.submit === true,
              }, actionDeps);
              if (res.bounds) currentBounds = res.bounds;
              steps.push({
                index: i + 1, type: 'type', ok: true, chars: res.chars || 0, submitted: Boolean(res.submitted),
                ...(res.method ? { method: res.method } : {}),
                ...(typeof res.valueVerified === 'boolean' ? { valueVerified: res.valueVerified } : {}),
              });
            } else if (kind === 'hotkey') {
              const res = await runKeyboardAction('hotkey', target, {
                windowId,
                key: item.key,
                keys: item.keys,
                modifiers: item.modifiers || item.mods,
                mods: item.mods || item.modifiers,
              });
              if (res.bounds) currentBounds = res.bounds;
              steps.push({ index: i + 1, type: 'hotkey', ok: true, chord: res.chord || res.key || '' });
            } else if (kind === 'scroll') {
              const res = await adapter.scroll(target, {
                windowId,
                direction: item.direction,
                amount: item.amount,
                dx: item.dx,
                dy: item.dy,
                ref: item.ref,
                path: item.elementPath || item.path,
                elementPath: item.elementPath || item.path,
                x: item.x,
                y: item.y,
                rx: item.rx,
                ry: item.ry,
                normX: item.normX,
                normY: item.normY,
              }, actionDeps);
              if (res.bounds) currentBounds = res.bounds;
              steps.push({ index: i + 1, type: 'scroll', ok: true, direction: res.direction || '', amount: res.amount || 0 });
            } else if (kind === 'drag') {
              const res = await adapter.drag(target, {
                windowId,
                ref: item.ref || item.fromRef,
                elementPath: item.elementPath || item.fromPath,
                path: item.elementPath || item.fromPath,
                x: item.x != null ? item.x : item.fromX,
                y: item.y != null ? item.y : item.fromY,
                rx: item.rx != null ? item.rx : item.fromRx,
                ry: item.ry != null ? item.ry : item.fromRy,
                normX: item.normX != null ? item.normX : item.fromNormX,
                normY: item.normY != null ? item.normY : item.fromNormY,
                toRef: item.toRef,
                toElementPath: item.toElementPath || item.toPath,
                toPath: item.toElementPath || item.toPath,
                toX: item.toX,
                toY: item.toY,
                toRx: item.toRx,
                toRy: item.toRy,
                toNormX: item.toNormX,
                toNormY: item.toNormY,
                steps: item.steps,
              }, actionDeps);
              if (res.bounds) currentBounds = res.bounds;
              steps.push({ index: i + 1, type: 'drag', ok: true, fromX: res.fromX, fromY: res.fromY, toX: res.toX, toY: res.toY });
            } else {
              const error = new Error(`不支持的动作类型：${kind || '(empty)'}`);
              error.code = 'desktop_act_invalid';
              throw error;
            }
          }
          if (currentBounds && !['launch', 'wait'].includes(kind) && !['AXPress', 'AXValue'].includes(steps.at(-1)?.method)) showControlBadge(currentBounds);
          // Natural micro-pacing between chained UI actions so animations/focus settle.
          const next = rawActions[i + 1];
          const observedByNext = String(next?.type || next?.action || '').toLowerCase() === 'wait';
          if (next && !observedByNext && !['wait', 'launch'].includes(kind) && steps.at(-1)?.valueVerified !== true && steps.at(-1)?.method !== 'AXPress') {
            await new Promise((resolve) => setTimeout(resolve, 90));
          }
        } catch (stepErr) {
          failedStep = {
            index: i + 1,
            type: kind,
            code: stepErr?.cause?.code === 'desktop_action_outcome_unknown'
              ? stepErr.cause.code : String(stepErr?.code || 'desktop_act_step_failed'),
            error: stepErr && stepErr.message ? String(stepErr.message) : String(stepErr),
          };
          steps.push({ index: i + 1, type: kind, ok: false, code: failedStep.code, error: failedStep.error });
          break;
        }
      }

      const semanticBatch = steps.length > 0 && steps.every(step => step.method === 'AXPress' || step.valueVerified === true);
      const capture = wantScreenshot && windowId != null
        ? await captureActionResult(adapter, target, windowId,
          rawActions.length > 0 && !failedStep && !(semanticBatch && query.settleMs == null) ? settleMs : 0, failedStep ? 0 : popupWaitMs)
        : {};
      if (capture.screenshot?.bounds) {
        currentBounds = capture.screenshot.bounds;
      }

      const ok = !failedStep;
      const lastPointStep = [...steps].reverse().find((step) => step.ok && step.x != null && step.y != null);
      const lastStep = [...steps].reverse().find((step) => step.ok) || steps[steps.length - 1];
      const stepLabels = {
        launch: '启动应用',
        click: '点击',
        double_click: '双击',
        right_click: '右键',
        type: '输入',
        hotkey: '快捷键',
        scroll: '滚动',
        drag: '拖拽',
        wait: '等待',
      };
      if (windowId != null) {
        publishPreview({
          sessionId,
          appName: target.name || '',
          bundleId: target.bundleId || '',
          windowId,
          title: capture.screenshot?.title || '',
          action: stepLabels[lastStep?.type] || '执行操作',
          status: failedStep ? 'error' : 'active',
          errorMessage: failedStep?.error || capture.screenshotError?.message,
          overlayCount: capture.screenshot?.overlayCount,
          bounds: currentBounds,
          cursor: lastPointStep
            ? normalizeCursorForBounds(lastPointStep.x, lastPointStep.y, currentBounds, lastPointStep.type === 'scroll' ? 'scroll' : 'click')
            : null,
          screenshot: capture.screenshot,
          imageWidth: capture.screenshot?.imageWidth,
          imageHeight: capture.screenshot?.imageHeight,
        });
      }
      const activityDetail = [`${steps.filter((step) => step.ok).length}/${rawActions.length || steps.length} steps`];
      if (capture.screenshot) activityDetail.push('+shot');
      if (capture.screenshotError) activityDetail.push('截图失败');
      recordActivity({
        tool: 'desktop_act',
        ok,
        appName: target.name || '',
        bundleId: target.bundleId || '',
        windowId,
        code: failedStep?.code || capture.screenshotError?.code || '',
        detail: activityDetail.join(' '),
      }, db || deps.db);

      return {
        ok,
        appName: target.name || '',
        bundleId: target.bundleId || '',
        windowId,
        bounds: currentBounds,
        steps: steps.map(step => ({ ...step, effect: stepEffect(step) })),
        ...(failedStep ? { failedStep } : {}),
        ...capture,
      };
    } catch (cause) {
      recordActivity({
        tool: 'desktop_act',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId,
        code: cause && cause.code ? cause.code : 'desktop_act_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  return { click, type, scroll, drag, hotkey, act };
}

module.exports = { createInputActions };
