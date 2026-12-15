/**
 * Public desktop-control service API for capabilities and IPC.
 * Supports macOS (`darwin`) and Windows (`win32`) through `./platform/`.
 */
const { installedAppMappings, applicationIcon } = require('../../workspace/index.cjs');
const {
  getDesktopControlPreferences,
  setDesktopControlPreferences,
  addAlwaysAllowApp,
  removeAlwaysAllowApp,
  addSessionAllowApp,
  clearSessionAllowApps,
  decideDesktopAccess,
  assertDesktopEnabled,
  selfIdentity,
  isBlockedApp,
  normalizeAllowEntry,
} = require('./policy.cjs');
const {
  createKeyboardPermissionMonitor,
  getDesktopPermissionStatus,
  assertDesktopPermissions,
  openDesktopPermissionSettings,
} = require('./permissions.cjs');
const {
  listDesktopActivity,
  appendDesktopActivity,
  clearDesktopActivity,
} = require('./activity.cjs');
const {
  assertSupportedDesktopPlatform,
  win32Adapter,
} = require('./platform/index.cjs');
const { defaultHelperClient } = require('./helper-client.cjs');
const { createDesktopStageLifecycle } = require('./stage-lifecycle.cjs');
const { randomUUID } = require('node:crypto');
const { popupObservation, sameBounds } = require('./popup-observation.cjs');
const { createInputActions } = require('./input-actions.cjs');
const { defaultRunner } = require('./observe.cjs');
const { getWindow } = require('../../../core/state.cjs');
const { getStudioDatabase } = require('../../../core/studio-db.cjs');
const { requestPolicyConfirmation } = require('../../permissions/index.cjs');
const {
  showWindowControlBadge,
  hideWindowControlBadge,
  destroyWindowControlBadge,
} = require('./overlay.cjs');

/** Public tool names exposed by the desktop-control capability (for status/agent UX). */
const DESKTOP_CONTROL_TOOLS = Object.freeze([
  'desktop_status',
  'desktop_apps',
  'desktop_windows',
  'desktop_launch',
  'desktop_act',
  'desktop_snapshot',
  'desktop_screenshot',
  'desktop_click',
  'desktop_type',
  'desktop_scroll',
  'desktop_drag',
  'desktop_hotkey',
]);

const DESKTOP_CONTROL_ACTIONS = Object.freeze([
  'observe',
  'launch',
  'act',
  'click',
  'type',
  'scroll',
  'drag',
  'hotkey',
]);

const PREVIEW_REUSE_MS = 500;

function recordActivity(input, db) {
  try {
    appendDesktopActivity(input, db);
  } catch {
    /* activity log must never break observation */
  }
}

function resolvePublicSessionId(rawId, db) {
  const id = String(rawId || '').trim();
  if (!id) return '';
  try {
    const row = getStudioDatabase(db).getConversation(id);
    if (row && row.publicId) return String(row.publicId);
  } catch {
    /* ignore when Studio DB is unavailable in isolated unit tests */
  }
  return id;
}

function previewPanels(shot) {
  return (shot?.panels || []).map(({ windowId, imageWidth, imageHeight, mimeType, data }) => ({
    windowId, imageWidth, imageHeight, imageDataUrl: `data:${mimeType};base64,${data}`,
  }));
}

function emitDesktopPreview(payload = {}) {
  try {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
    const dataUrl = payload.imageDataUrl || (payload.screenshot?.data
      ? `data:${payload.screenshot.mimeType || 'image/png'};base64,${payload.screenshot.data}`
      : undefined);
    const resolvedSessionId = resolvePublicSessionId(payload.sessionId, payload.db);
    win.webContents.send('pi:desktop-control-preview', {
      sessionId: resolvedSessionId,
      ...(payload.runId ? { runId: String(payload.runId) } : {}),
      appName: String(payload.appName || ''),
      bundleId: String(payload.bundleId || ''),
      windowId: Number(payload.windowId || 0),
      title: String(payload.title || ''),
      action: String(payload.action || '实时预览'),
      status: payload.status || 'active',
      ...(typeof payload.staged === 'boolean' ? { staged: payload.staged } : {}),
      ...(payload.errorMessage ? { errorMessage: String(payload.errorMessage) } : {}),
      ...(payload.overlayCount != null ? { overlayCount: Number(payload.overlayCount) } : {}),
      bounds: payload.bounds || null,
      cursor: payload.cursor || null,
      ...(dataUrl ? { imageDataUrl: dataUrl, panels: previewPanels(payload.screenshot) } : {}),
      ...(payload.imageWidth ? { imageWidth: Number(payload.imageWidth) } : {}),
      ...(payload.imageHeight ? { imageHeight: Number(payload.imageHeight) } : {}),
      updatedAt: payload.screenshot?.capturedAt || Date.now(),
    });
  } catch {
    /* preview broadcasting must never interrupt desktop actions */
  }
}

function pickDominantWindow(candidates) {
  if (candidates.length <= 1) return candidates[0] || null;
  // If one titled primary window clearly dominates small hidden/helper panels,
  // prefer it automatically instead of failing with ambiguity.
  const ranked = candidates
    .map((win) => {
      const w = Number(win?.bounds?.width || 0);
      const h = Number(win?.bounds?.height || 0);
      return { win, w, h, area: w * h, titled: Boolean(String(win?.title || '').trim()) };
    })
    .sort((a, b) => b.area - a.area);
  const top = ranked[0];
  const runnerUp = ranked[1];
  if (top && runnerUp && top.titled && top.w >= 600 && top.h >= 400 && runnerUp.area > 0 && top.area >= runnerUp.area * 2.5) {
    return top.win;
  }
  return null;
}

function chooseWindow(windows, platform, disambiguate = platform === 'darwin', { allowMinimized = false } = {}) {
  if (!disambiguate) return windows.find(win => win.visible !== false && !win.minimized) || windows[0];
  const open = windows.filter(win => !win.minimized);
  const main = open.filter(win => win.main === true);
  if (main.length === 1) return main[0];
  const visible = open.filter(win => win.visible !== false);
  if (visible.length) {
    const picked = pickDominantWindow(visible);
    if (picked) return picked;
    const ids = visible.map(win => win.windowId).join(', ');
    const error = new Error(`此应用有多个候选窗口（${ids}）。请读取候选窗口，确认目标后指定 windowId。`);
    error.code = 'desktop_window_ambiguous';
    throw error;
  }
  if (allowMinimized && windows.some(win => win.minimized)) {
    const allMain = windows.filter(win => win.main === true);
    if (allMain.length === 1) return allMain[0];
    const dominantAll = pickDominantWindow(windows);
    if (dominantAll) return dominantAll;
  }
  const candidates = open.length ? open : (allowMinimized ? windows : []);
  if (candidates.length <= 1) return candidates[0];
  const dominant = pickDominantWindow(candidates);
  if (dominant) return dominant;
  const ids = candidates.map(win => win.windowId).join(', ');
  const error = new Error(`此应用有多个候选窗口（${ids}）。请读取候选窗口，确认目标后指定 windowId。`);
  error.code = 'desktop_window_ambiguous';
  throw error;
}

function createDesktopControlService(deps = {}) {
  const platform = deps.platform || process.platform;
  const helperClient = deps.helperClient || defaultHelperClient;
  const useHelperRunner = platform === 'darwin' && !deps.runner;
  const hasCustomActionInjectors = Boolean(
    deps.click || deps.type || deps.scroll || deps.drag || deps.hotkey,
  );
  const observeDeps = {
    runner: deps.runner || (useHelperRunner ? (cmd, args, opts) => helperClient.exec(cmd, args, opts) : undefined),
    accessibility: useHelperRunner && !deps.listWindows && typeof helperClient.accessibility === 'function'
      ? (op, target, options) => helperClient.accessibility(op, target, options) : undefined,
    localRunner: deps.localRunner || deps.runner || defaultRunner,
    captureWindow: deps.captureWindow || (useHelperRunner && typeof helperClient.captureWindow === 'function' ? (opts) => helperClient.captureWindow(opts) : undefined),
    stageWindow: deps.stageWindow || (useHelperRunner && typeof helperClient.stageWindow === 'function' ? (opts) => helperClient.stageWindow(opts) : undefined),
    stageRelease: deps.stageRelease || (useHelperRunner && typeof helperClient.stageRelease === 'function' ? (opts) => helperClient.stageRelease(opts) : undefined),
    stageAct: deps.stageAct || (useHelperRunner && !hasCustomActionInjectors && typeof helperClient.stageAct === 'function' ? (opts) => helperClient.stageAct(opts) : undefined),
    stageStatus: deps.stageStatus || (useHelperRunner && typeof helperClient.stageStatus === 'function' ? () => helperClient.stageStatus() : undefined),
    platform: deps.platform,
    win32Bridge: deps.win32Bridge,
    listRunningApps: deps.listRunningApps,
    listWindows: deps.listWindows,
    captureSnapshot: deps.captureSnapshot,
    captureScreenshot: deps.captureScreenshot,
    click: deps.click,
    resolveNode: deps.resolveNode,
    getWindowFrame: deps.getWindowFrame,
    type: deps.type,
    getFocusedNode: deps.getFocusedNode,
    scroll: deps.scroll,
    drag: deps.drag,
    hotkey: deps.hotkey,
    launchApp: deps.launchApp,
  };
  let badgeRunId;
  const recentModelFrames = new Map();
  const pendingModelCaptures = new Map();
  const pendingPreviews = new Map();
  const lifecycle = createDesktopStageLifecycle({
    release: observeDeps.stageRelease,
    onClose(sessionId, runId) {
      if (badgeRunId === runId) {
        hideWindowControlBadge();
        badgeRunId = undefined;
      }
      emitDesktopPreview({ sessionId, runId, status: 'closed' });
    },
  });
  for (const method of ['stageAct', 'stageWindow']) {
    const native = observeDeps[method];
    if (native) observeDeps[method] = opts => {
      const work = () => lifecycle.stage(native, opts);
      if (method !== 'stageAct' || opts.captureAfter === false) return work();
      return trackModelCapture({ name: opts.appName, bundleId: opts.bundleId, path: opts.appPath }, opts.windowId, work);
    };
  }
  if (observeDeps.stageRelease) observeDeps.stageRelease = lifecycle.releaseExplicitly;
  function rememberModelScreenshot(target, windowId, shot) {
    const run = lifecycle.current();
    if (!run || run.closed) return;
    const key = previewKey(run.sessionId, target, windowId);
    if (!shot?.data) {
      run.popupObservation = undefined;
      recentModelFrames.delete(key);
      return;
    }
    shot.frameId = randomUUID();
    shot.capturedAt = Date.now();
    run.popupObservation = popupObservation(target, windowId, shot);
    recentModelFrames.delete(key);
    recentModelFrames.set(key, { at: shot.capturedAt, bounds: shot.bounds, pid: shot.ownerPid });
    if (recentModelFrames.size > 32) recentModelFrames.delete(recentModelFrames.keys().next().value);
  }

  function previewKey(sessionId, target, windowId) {
    return JSON.stringify([String(sessionId || ''), target.bundleId || target.path || target.name, Number(windowId)]);
  }

  async function trackModelCapture(target, windowId, capture) {
    const run = lifecycle.current();
    if (!run) return capture();
    const key = previewKey(run.sessionId, target, windowId);
    pendingModelCaptures.set(key, (pendingModelCaptures.get(key) || 0) + 1);
    try { return await capture(); }
    finally {
      const count = pendingModelCaptures.get(key) - 1;
      if (count) pendingModelCaptures.set(key, count);
      else pendingModelCaptures.delete(key);
    }
  }

  function stageCaptureResult(result, target, windowId, bounds) {
    const shot = result.screenshot;
    if (!shot?.data) {
      if (!result.screenshotError) return {};
      rememberModelScreenshot(target, windowId, null);
      return { screenshotError: result.screenshotError };
    }
    const screenshot = {
      appName: target.name || '', bundleId: target.bundleId || '', path: target.path || '', windowId,
      bounds: shot.bounds || bounds || null, mimeType: shot.mimeType || 'image/png', data: shot.data,
      ownerPid: result.ownerPid,
      bytes: Number(shot.bytes || 0), scaled: Boolean(shot.scaled), overlayCount: Number(shot.overlayCount || 0),
      panels: shot.panels || [], popupRegions: shot.popupRegions || [],
      accessibilityOptions: shot.accessibilityOptions || [],
      captureMode: shot.captureMode || 'sck_display_composite',
      ...(shot.searchObservation ? { searchObservation: shot.searchObservation } : {}),
      imageWidth: Number(shot.imageWidth) || null, imageHeight: Number(shot.imageHeight) || null,
    };
    rememberModelScreenshot(target, windowId, screenshot);
    return { screenshot };
  }
  function publishPreview(payload) {
    const run = lifecycle.current();
    if (!run?.closed) emitDesktopPreview({ ...payload, runId: run?.id });
  }
  const permissionDeps = {
    keyboardMonitor: platform === 'darwin' ? createKeyboardPermissionMonitor() : null,
    helperClient,
    win32Bridge: deps.win32Bridge,
    shell: deps.shell,
    platform: deps.platform,
  };

  function getAdapter() {
    return assertSupportedDesktopPlatform(platform);
  }

  function permissionStatus(options = {}) {
    const refresh = options?.refresh === true || options?.restartHelper === true;
    if (refresh && permissionDeps.keyboardMonitor) {
      // Pending actions from the old helper keep their own monitor.
      permissionDeps.keyboardMonitor = createKeyboardPermissionMonitor();
    }
    return getDesktopPermissionStatus({ ...permissionDeps, refresh });
  }

  function showControlBadge(bounds) {
    const run = lifecycle.current();
    if (!bounds || run?.closed) return;
    badgeRunId = run?.id;
    try {
      if (typeof deps.showOverlay === 'function') {
        deps.showOverlay({ bounds, platform });
      } else {
        showWindowControlBadge({ bounds, platform });
      }
    } catch {
      /* overlay must never break desktop actions */
    }
  }

  /**
   * Enforce app allowlist + hard-blocks. When an unblocked app is not yet
   * allowed and we are inside an interactive chat session, surface an inline
   * Codex-style Computer Use approval card (`始终允许` / `允许此对话` / `拒绝`)
   * instead of failing out to Settings.
   */
  async function ensureAppAllowed(target, { sessionId = '', db, actionLabel = '' } = {}) {
    const dbRef = db || deps.db;
    const prefs = preferences(dbRef);
    const verdict = decideDesktopAccess(target, { preferences: prefs, db: dbRef, sessionId });
    if (verdict.decision === 'allow') return verdict;
    if (verdict.decision === 'deny') {
      const error = new Error(verdict.reason);
      error.code = verdict.code;
      error.decision = verdict.decision;
      throw error;
    }

    const canPrompt = typeof deps.requestApproval === 'function'
      || (Boolean(sessionId) && Boolean(getWindow() && !getWindow().isDestroyed()));
    if (!canPrompt) {
      const error = new Error(verdict.reason);
      error.code = verdict.code;
      error.decision = verdict.decision;
      throw error;
    }

    const appLabel = String(target?.displayName || target?.name || target?.bundleId || '该应用').trim();
    const requester = typeof deps.requestApproval === 'function'
      ? deps.requestApproval
      : requestPolicyConfirmation;
    const response = await requester({
      sessionId: sessionId || 'desktop-control',
      tool: 'desktop_control_app',
      decision: 'ask',
      title: `允许使用 ${appLabel}？`,
      message: `Computer Use → ${appLabel}${target?.bundleId ? ` (${target.bundleId})` : ''}`,
      explanation: actionLabel || `允许智能体在当前对话中观察并操作「${appLabel}」的窗口。`,
      rememberScopes: ['session', 'always'],
      risk: {
        level: 'medium',
        title: '电脑操控应用授权',
      },
    });

    if (!response || !response.accepted) {
      const error = new Error(`用户拒绝了使用应用「${appLabel}」。`);
      error.code = 'desktop_approval_denied';
      error.decision = 'deny';
      throw error;
    }

    if (response.remember === 'always') {
      addAlwaysAllowApp(enrichAllowInput(target), dbRef);
    } else if (sessionId) {
      addSessionAllowApp(sessionId, target);
    }
    return {
      decision: 'allow',
      reason: response.remember === 'always' ? '用户已选择始终允许。' : '用户已允许此对话使用该应用。',
      code: 'desktop_allowed',
    };
  }

  function preferences(db) {
    return getDesktopControlPreferences(db || deps.db);
  }

  async function status(db) {
    const prefs = preferences(db);
    const permission = await getDesktopPermissionStatus(permissionDeps);
    const alwaysAllow = (prefs.alwaysAllow || []).map((entry) => {
      let icon;
      try {
        if (entry.path) {
          if (typeof deps.applicationIcon === 'function') {
            icon = deps.applicationIcon(entry.path);
          } else if (platform === 'darwin') {
            icon = applicationIcon(entry.path);
          }
        }
      } catch {
        icon = undefined;
      }
      return icon ? { ...entry, icon } : { ...entry };
    });
    return {
      enabled: prefs.enabled,
      allowAnyApp: prefs.allowAnyApp,
      alwaysAllowCount: alwaysAllow.length,
      alwaysAllow,
      permission,
      self: selfIdentity(),
      platform: permission.platform,
      supported: permission.supported,
      ready: prefs.enabled && permission.ready,
      actions: DESKTOP_CONTROL_ACTIONS.slice(),
      tools: DESKTOP_CONTROL_TOOLS.slice(),
      activity: listDesktopActivity(30, db || deps.db),
    };
  }

  async function readStaticMappings(options = {}) {
    const adapter = getAdapter();
    const raw = typeof deps.listInstalledApps === 'function'
      ? await deps.listInstalledApps(options)
      : await adapter.listInstalledAppMappings({ refresh: options.refresh === true }, observeDeps);
    return (Array.isArray(raw) ? raw : []).map((app) => ({
      name: String(app.name || '').trim(),
      displayName: String(app.displayName || app.name || '').trim(),
      bundleId: String(app.bundleId || '').trim(),
      executableName: String(app.executableName || app.name || '').trim(),
      path: String(app.path || '').trim(),
    })).filter((app) => app.name || app.bundleId || app.path);
  }

  async function listAppMappings(options = {}, db) {
    getAdapter();
    const prefs = preferences(db);
    const items = await readStaticMappings(options);
    return items.map((app) => {
      const entry = normalizeAllowEntry({
        name: app.displayName || app.name,
        path: app.path,
        bundleId: app.bundleId,
      });
      const verdict = decideDesktopAccess({
        name: app.displayName || app.name,
        bundleId: app.bundleId,
        path: app.path,
      }, { preferences: prefs, db: db || deps.db });
      return {
        id: entry?.id || `path:${app.path || app.name}`,
        name: app.name,
        displayName: app.displayName || app.name,
        bundleId: app.bundleId,
        executableName: app.executableName || app.name,
        path: app.path,
        blocked: verdict.code === 'desktop_blocked' || isBlockedApp(app),
        allowed: verdict.decision === 'allow',
        decision: verdict.decision,
      };
    });
  }

  function enrichAllowInput(input) {
    if (!input || typeof input !== 'object') return input;
    if (input.bundleId) return input;
    try {
      let mappings = [];
      if (platform === 'darwin') {
        mappings = installedAppMappings();
      } else if (platform === 'win32') {
        mappings = win32Adapter.getCachedAppMappings();
      }
      const wantPath = String(input.path || '').trim().toLowerCase();
      const wantName = String(input.name || '').trim().toLowerCase();
      const hit = mappings.find((m) => (
        (wantPath && String(m.path || '').toLowerCase() === wantPath)
        || (wantName && (
          String(m.displayName || '').toLowerCase() === wantName
          || String(m.name || '').toLowerCase() === wantName
        ))
      ));
      if (hit) {
        return {
          ...input,
          name: input.name || hit.displayName || hit.name,
          bundleId: hit.bundleId || '',
          path: input.path || hit.path,
        };
      }
    } catch {
      /* ignore enrichment failure */
    }
    return input;
  }

  async function listInstalledApps(options = {}) {
    const adapter = getAdapter();
    try {
      const apps = await readStaticMappings(options);
      let running = [];
      try {
        running = await adapter.listRunningApps(observeDeps);
      } catch {
        running = [];
      }
      const runningKeys = new Set();
      for (const app of running) {
        const bundle = String(app.bundleId || '').toLowerCase();
        const name = String(app.name || '').toLowerCase();
        const appPath = String(app.path || '').toLowerCase();
        if (bundle) runningKeys.add(`bundle:${bundle}`);
        if (name) runningKeys.add(`name:${name}`);
        if (appPath) runningKeys.add(`path:${appPath}`);
      }

      const mapped = apps.map((app) => {
        const displayName = app.displayName || app.name;
        const entry = normalizeAllowEntry({
          name: displayName,
          path: app.path,
          bundleId: app.bundleId || '',
        });
        let icon;
        try {
          if (typeof deps.applicationIcon === 'function') {
            icon = deps.applicationIcon(app.path);
          } else if (platform === 'darwin' && app.path) {
            icon = applicationIcon(app.path);
          }
        } catch {
          icon = undefined;
        }
        const bundle = String(entry?.bundleId || '').toLowerCase();
        const name = String(displayName || '').toLowerCase();
        const englishName = String(app.name || '').toLowerCase();
        const appPath = String(entry?.path || '').toLowerCase();
        const runningNow = Boolean(
          (bundle && runningKeys.has(`bundle:${bundle}`))
          || (appPath && runningKeys.has(`path:${appPath}`))
          || (!bundle && name && runningKeys.has(`name:${name}`))
          || (!bundle && englishName && runningKeys.has(`name:${englishName}`)),
        );
        return {
          ...entry,
          displayName,
          englishName: app.name,
          executableName: app.executableName || app.name,
          blocked: isBlockedApp(entry) || isBlockedApp({ name: app.name, bundleId: app.bundleId, path: app.path }),
          icon: icon || undefined,
          running: runningNow,
        };
      }).filter(Boolean);

      mapped.sort((a, b) => {
        if (Boolean(a.running) !== Boolean(b.running)) return a.running ? -1 : 1;
        return String(a.displayName || a.name || '').localeCompare(String(b.displayName || b.name || ''), 'zh-Hans');
      });
      return mapped;
    } catch (cause) {
      if (cause && cause.code) throw cause;
      const error = new Error(`无法读取本机应用列表：${cause && cause.message ? cause.message : cause}`);
      error.code = 'desktop_list_installed_failed';
      error.cause = cause;
      throw error;
    }
  }

  async function listApps(db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    const adapter = getAdapter();
    // Running-app inventory uses NSWorkspace (macOS) / EnumWindows (Windows) without Accessibility.
    const prefs = preferences(db);
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const rows = running.map((app) => {
        const verdict = decideDesktopAccess(app, { preferences: prefs, db: db || deps.db });
        return {
          name: app.name,
          bundleId: app.bundleId || '',
          path: app.path || '',
          allowed: verdict.decision === 'allow',
          decision: verdict.decision,
          needsApproval: verdict.decision === 'needs_approval',
          blocked: verdict.code === 'desktop_blocked',
          reason: verdict.reason,
          code: verdict.code,
          running: true,
        };
      });
      recordActivity({
        tool: 'desktop_apps',
        ok: true,
        detail: `${rows.length} apps`,
      }, db || deps.db);
      return rows;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_apps',
        ok: false,
        code: cause && cause.code ? cause.code : 'desktop_list_apps_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  const knownWindowTargets = new Map();
  function rememberWindowTarget(windowId, target) {
    const id = Number(windowId);
    if (!Number.isInteger(id) || id <= 0 || !target) return;
    const entry = {
      name: String(target.name || target.displayName || '').trim(),
      bundleId: String(target.bundleId || '').trim(),
      path: String(target.path || '').trim(),
    };
    if (!entry.name && !entry.bundleId && !entry.path) return;
    knownWindowTargets.delete(id);
    knownWindowTargets.set(id, entry);
    if (knownWindowTargets.size > 64) {
      knownWindowTargets.delete(knownWindowTargets.keys().next().value);
    }
  }

  function bundleBaseName(appPath) {
    const raw = String(appPath || '').trim();
    if (!raw) return '';
    const last = raw.split(/[\\/]/).filter(Boolean).pop() || '';
    return last.replace(/\.(app|exe)$/i, '').trim().toLowerCase();
  }

  function matchRunningByQuery(running = [], { wantedName = '', wantedBundle = '', wantedPath = '' } = {}) {
    const lowerBundle = wantedBundle.toLowerCase();
    const lowerPath = wantedPath.toLowerCase();
    const lowerName = wantedName.toLowerCase();
    return running.filter((app) => {
      if (lowerBundle && String(app.bundleId || '').toLowerCase() === lowerBundle) return true;
      if (lowerPath && String(app.path || '').toLowerCase() === lowerPath) return true;
      if (lowerName) {
        if (String(app.name || '').toLowerCase() === lowerName) return true;
        if (bundleBaseName(app.path) === lowerName) return true;
      }
      return false;
    });
  }

  async function matchStaticMappingTargets(running = [], { wantedName = '', wantedBundle = '', wantedPath = '' } = {}) {
    const lowerBundle = wantedBundle.toLowerCase();
    const lowerPath = wantedPath.toLowerCase();
    const lowerName = wantedName.toLowerCase();
    if (!lowerBundle && !lowerPath && !lowerName) return { matchedRunning: [], mapped: null };
    let mappings = [];
    try { mappings = await readStaticMappings(); } catch { mappings = []; }
    const mapped = mappings.find((m) => (
      (lowerBundle && String(m.bundleId || '').toLowerCase() === lowerBundle)
      || (lowerPath && String(m.path || '').toLowerCase() === lowerPath)
      || (lowerName && (
        String(m.displayName || '').toLowerCase() === lowerName
        || String(m.name || '').toLowerCase() === lowerName
        || String(m.executableName || '').toLowerCase() === lowerName
      ))
    )) || null;
    if (!mapped) return { matchedRunning: [], mapped: null };
    const matchedRunning = matchRunningByQuery(running, {
      wantedBundle: String(mapped.bundleId || '').trim(),
      wantedPath: String(mapped.path || '').trim(),
      wantedName: String(mapped.displayName || mapped.name || '').trim(),
    });
    return { matchedRunning, mapped };
  }

  async function listWindows(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('windows', permissionDeps);
    const adapter = getAdapter();
    const prefs = preferences(db);
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const wantedName = String(query.appName || query.name || '').trim();
      const wantedBundle = String(query.bundleId || '').trim();

      let targets = (!wantedName && !wantedBundle)
        ? running
        : matchRunningByQuery(running, { wantedName, wantedBundle });
      if (!targets.length && (wantedName || wantedBundle)) {
        const { matchedRunning } = await matchStaticMappingTargets(running, { wantedName, wantedBundle });
        targets = matchedRunning;
      }

      const windows = [];
      const skipped = [];
      const allowedTargets = [];
      for (const app of targets) {
        const verdict = decideDesktopAccess(app, { preferences: prefs, db: db || deps.db, sessionId: query.sessionId });
        if (verdict.decision !== 'allow') {
          skipped.push({
            name: app.name,
            bundleId: app.bundleId || '',
            decision: verdict.decision,
            needsApproval: verdict.decision === 'needs_approval',
            reason: verdict.reason,
            code: verdict.code,
          });
          continue;
        }
        allowedTargets.push(app);
      }
      const listed = await adapter.listWindowsForApps(allowedTargets, observeDeps);
      for (const win of listed) {
        windows.push(win);
        rememberWindowTarget(win.windowId, {
          name: win.appName,
          bundleId: win.bundleId,
          path: win.path,
        });
      }
      recordActivity({
        tool: 'desktop_windows',
        ok: true,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        detail: `${windows.length} windows / ${skipped.length} skipped`,
      }, db || deps.db);
      return { windows, skipped };
    } catch (cause) {
      recordActivity({
        tool: 'desktop_windows',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        code: cause && cause.code ? cause.code : 'desktop_list_windows_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function resolveAppTarget(query = {}, running = []) {
    let wantedName = String(query.appName || query.name || '').trim();
    let wantedBundle = String(query.bundleId || '').trim();
    let wantedPath = String(query.path || '').trim();
    if (!wantedName && !wantedBundle && !wantedPath && query.windowId != null) {
      const remembered = knownWindowTargets.get(Number(query.windowId));
      if (remembered) {
        wantedName = remembered.name;
        wantedBundle = remembered.bundleId;
        wantedPath = remembered.path;
      }
    }
    if (!wantedName && !wantedBundle && !wantedPath) {
      const error = new Error('请提供 appName、bundleId 或 path。');
      error.code = 'desktop_invalid_app';
      throw error;
    }
    const direct = matchRunningByQuery(running, { wantedName, wantedBundle, wantedPath })[0];
    if (direct) return direct;
    const { matchedRunning, mapped } = await matchStaticMappingTargets(running, { wantedName, wantedBundle, wantedPath });
    if (matchedRunning[0]) return matchedRunning[0];
    if (mapped) {
      return {
        name: mapped.displayName || mapped.name || wantedName,
        bundleId: mapped.bundleId || wantedBundle,
        path: mapped.path || wantedPath,
      };
    }
    return {
      name: wantedName || wantedBundle || wantedPath,
      bundleId: wantedBundle,
      path: wantedPath,
    };
  }

  async function snapshot(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('snapshot', permissionDeps);
    const adapter = getAdapter();
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '读取该应用窗口的无障碍结构。' });
      const ownedWindow = query.windowId == null ? undefined : await adapter.assertWindowOwnership(target, query.windowId, observeDeps);
      const result = await adapter.captureSnapshot(target, {
        windowId: query.windowId,
        maxNodes: query.maxNodes,
        maxChars: query.maxChars,
      }, { ...observeDeps, ownedWindow, sessionId: query.sessionId });
      const run = lifecycle.current();
      if (run && result.windowId != null) {
        const key = previewKey(run.sessionId, target, result.windowId);
        run.axSnapshots ||= new Map();
        const previous = run.axSnapshots.get(key);
        const observationId = randomUUID();
        const nodes = new Map(result.nodes.map(node => [node.ref, JSON.stringify(node)]));
        run.axSnapshots.delete(key);
        run.axSnapshots.set(key, { observationId, nodes, truncated: result.truncated });
        if (run.axSnapshots.size > 4) run.axSnapshots.delete(run.axSnapshots.keys().next().value);
        result.observationId = observationId;
        if (query.since && previous?.observationId === query.since && !previous.truncated && !result.truncated) {
          result.nodes = result.nodes.filter(node => previous.nodes.get(node.ref) !== nodes.get(node.ref));
          result.removedRefs = [...previous.nodes.keys()].filter(ref => !nodes.has(ref));
          result.baseObservationId = query.since;
        }
      }
      recordActivity({
        tool: 'desktop_snapshot',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: result.title || '',
        detail: `${result.nodeCount || 0} nodes`,
      }, db || deps.db);
      return result;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_snapshot',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_snapshot_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function screenshot(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('screenshot', permissionDeps);
    const adapter = getAdapter();
    try {
      const running = await adapter.listRunningApps(observeDeps);
      const target = await resolveAppTarget(query, running);
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: '截取该应用窗口的画面。' });
      if (query.windowId == null) {
        const error = new Error('截图需要明确的 windowId，不会进行全屏截图。请先用 desktop_windows 获取窗口。');
        error.code = 'desktop_window_required';
        throw error;
      }
      const owned = await adapter.assertWindowOwnership(target, query.windowId, observeDeps);
      if (owned.minimized || (platform !== 'darwin' && owned.visible === false)) {
        const error = new Error(
          `窗口 ${query.windowId} 当前不可见或已最小化，无法截图。请先恢复窗口，或换一个可见窗口。`,
        );
        error.code = 'desktop_window_not_visible';
        throw error;
      }
      const result = await trackModelCapture(target, query.windowId,
        () => adapter.captureScreenshot(target, { windowId: query.windowId }, { ...observeDeps, ownedWindow: owned }));
      recordActivity({
        tool: 'desktop_screenshot',
        ok: true,
        appName: result.appName || target.name || '',
        bundleId: result.bundleId || target.bundleId || '',
        windowId: result.windowId,
        title: owned.title || '',
        detail: result.scaled ? `png ${result.bytes || 0}B scaled` : `png ${result.bytes || 0}B`,
      }, db || deps.db);
      const payload = {
        ...result,
        bounds: result.bounds || owned.bounds || null,
        ownerPid: owned.pid,
      };
      rememberModelScreenshot(target, query.windowId, payload);
      publishPreview({
        sessionId: query.sessionId,
        appName: payload.appName || target.name || '',
        bundleId: payload.bundleId || target.bundleId || '',
        windowId: payload.windowId,
        title: owned.title || payload.title || '',
        action: '截取窗口',
        status: 'active',
        overlayCount: payload.overlayCount,
        bounds: payload.bounds,
        screenshot: payload,
        imageWidth: payload.imageWidth,
        imageHeight: payload.imageHeight,
      });
      return payload;
    } catch (cause) {
      recordActivity({
        tool: 'desktop_screenshot',
        ok: false,
        appName: query.appName || '',
        bundleId: query.bundleId || '',
        windowId: query.windowId,
        code: cause && cause.code ? cause.code : 'desktop_screenshot_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  async function captureActionResult(adapter, target, windowId, settleMs = 0, popupWaitMs = 0) {
    try {
      await assertDesktopPermissions('screenshot', permissionDeps);
      const screenshot = await trackModelCapture(target, windowId, async () => {
        if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
        return adapter.captureScreenshot(target, { windowId, popupWaitMs }, observeDeps);
      });
      if (!screenshot?.data) throw new Error('截图未返回图像。');
      rememberModelScreenshot(target, windowId, screenshot);
      return { screenshot };
    } catch (cause) {
      rememberModelScreenshot(target, windowId, null);
      return { screenshotError: { code: String(cause?.code || 'desktop_screenshot_failed'), message: String(cause?.message || '无法获取窗口画面。') } };
    }
  }

  async function launch(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    const adapter = getAdapter();
    const wantedName = String(query.appName || query.name || '').trim();
    const wantedBundle = String(query.bundleId || '').trim();
    const wantedPath = String(query.path || '').trim();
    const requestedWaitMs = Number(query.waitMs ?? 5000);
    const waitMs = Number.isFinite(requestedWaitMs) ? Math.min(Math.max(requestedWaitMs, 0), 15000) : 5000;
    if (!wantedName && !wantedBundle && !wantedPath) {
      const error = new Error('启动应用需要提供 appName、bundleId 或 path。');
      error.code = 'desktop_invalid_app';
      throw error;
    }

    try {
      const mappings = await readStaticMappings();
      const lowerName = wantedName.toLowerCase();
      const lowerBundle = wantedBundle.toLowerCase();
      const lowerPath = wantedPath.toLowerCase();
      const matched = mappings.find((m) => (
        (lowerBundle && m.bundleId.toLowerCase() === lowerBundle)
        || (lowerPath && m.path.toLowerCase() === lowerPath)
        || (lowerName && (
          m.displayName.toLowerCase() === lowerName
          || m.name.toLowerCase() === lowerName
          || m.executableName.toLowerCase() === lowerName
        ))
      ));
      const target = matched
        ? {
          name: matched.displayName || matched.name,
          displayName: matched.displayName || matched.name,
          englishName: matched.name,
          bundleId: matched.bundleId,
          path: matched.path,
        }
        : {
          name: wantedName || wantedBundle || wantedPath,
          displayName: wantedName || wantedBundle || wantedPath,
          englishName: wantedName || '',
          bundleId: wantedBundle,
          path: wantedPath,
        };

      if (!matched && !wantedPath && !wantedBundle) {
        const error = new Error(`在本机已安装应用中找不到「${wantedName}」。请先确认应用名称，或在设置 → 电脑操控 → 应用映射中核对名称。`);
        error.code = 'desktop_app_not_found';
        throw error;
      }

      // Enforce exact same allowlist & hard-block policy (with inline approval card in chat).
      await ensureAppAllowed(target, { sessionId: query.sessionId, db, actionLabel: `打开并观察「${target.name}」的窗口。` });

      let existingWindows = [];
      try {
        existingWindows = await adapter.listWindowsForApp(target, observeDeps);
      } catch {
        existingWindows = [];
      }
      const existingWindow = platform === 'darwin'
        ? chooseWindow(existingWindows, platform, true, { allowMinimized: true })
        : existingWindows.find(win => win.visible !== false && !win.minimized);
      const launchDeps = { ...observeDeps, bringToFront: query.bringToFront === true };
      if (existingWindow) {
        let staged = false;
        let resolvedBounds = existingWindow.bounds || null;
        if (platform === 'darwin' && launchDeps.bringToFront) {
          if (typeof observeDeps.stageRelease === 'function') {
            await observeDeps.stageRelease({
              windowId: existingWindow.windowId,
              focus: true,
              teardownIfEmpty: true,
            }).catch(() => {});
          }
          await adapter.launchApp(target, launchDeps);
        } else if (platform === 'darwin' && typeof observeDeps.stageWindow === 'function' && query.stage !== false) {
          try {
            const stageRes = await observeDeps.stageWindow({
              windowId: existingWindow.windowId,
              appName: target.name,
              bundleId: target.bundleId,
              appPath: target.path,
            });
            if (stageRes && stageRes.ok && stageRes.staged) {
              staged = true;
              if (stageRes.windowBounds) resolvedBounds = stageRes.windowBounds;
            }
          } catch {
            /* best effort: keep existing window as-is */
          }
        }
        // If the only chosen window was minimized and could not be un-minimized via
        // Virtual Stage, fall through to launchApp instead of returning a broken capture.
        if (!existingWindow.minimized || staged || launchDeps.bringToFront) {
          const capture = query.screenshot === true
            ? await captureActionResult(adapter, target, existingWindow.windowId) : {};
          if (capture.screenshot?.bounds) resolvedBounds = capture.screenshot.bounds;
          recordActivity({
            tool: 'desktop_launch',
            ok: true,
            appName: target.name,
            bundleId: target.bundleId,
            windowId: existingWindow.windowId,
            title: existingWindow.title || '',
            code: capture.screenshotError?.code || '',
            detail: capture.screenshotError
              ? (staged ? 'already running · staged · 截图失败' : 'already running · 截图失败')
              : (staged ? 'already running · staged' : 'already running'),
          }, db || deps.db);
          if (capture.screenshot || existingWindow) {
            publishPreview({
              sessionId: query.sessionId,
              appName: target.name,
              bundleId: target.bundleId,
              windowId: existingWindow.windowId,
              title: existingWindow.title || '',
              action: launchDeps.bringToFront ? '切到前台' : (staged ? '后台已就绪' : '连接窗口'),
              status: capture.screenshotError ? 'error' : 'active',
              ...(staged ? { staged: true } : (launchDeps.bringToFront ? { staged: false } : {})),
              errorMessage: capture.screenshotError?.message,
              overlayCount: capture.screenshot?.overlayCount,
              bounds: resolvedBounds,
              screenshot: capture.screenshot,
              imageWidth: capture.screenshot?.imageWidth,
              imageHeight: capture.screenshot?.imageHeight,
            });
          }
          rememberWindowTarget(existingWindow.windowId, target);
          return {
            ok: true,
            alreadyRunning: true,
            ...(staged ? { staged: true } : {}),
            appName: target.name,
            displayName: target.displayName,
            bundleId: target.bundleId,
            path: target.path,
            windowId: existingWindow.windowId,
            bounds: resolvedBounds,
            windows: existingWindows,
            ...capture,
          };
        }
      }

      await adapter.launchApp(target, launchDeps);

      let windows = [];
      const deadline = Date.now() + waitMs;
      while (Date.now() <= deadline) {
        try {
          windows = await adapter.listWindowsForApp(target, observeDeps);
          if (windows.some((win) => win.visible !== false && !win.minimized)) break;
        } catch {
          /* wait for process to finish launching */
        }
        if (Date.now() + 250 > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      const primary = chooseWindow(windows, platform);
      let primaryStaged = false;
      let primaryBounds = primary ? (primary.bounds || null) : null;
      if (primary && platform === 'darwin' && !launchDeps.bringToFront && typeof observeDeps.stageWindow === 'function' && query.stage !== false) {
        try {
          const stageRes = await observeDeps.stageWindow({
            windowId: primary.windowId,
            appName: target.name,
            bundleId: target.bundleId,
            appPath: target.path,
          });
          if (stageRes && stageRes.ok && stageRes.staged) {
            primaryStaged = true;
            if (stageRes.windowBounds) primaryBounds = stageRes.windowBounds;
          }
        } catch {
          /* best effort: keep launched window as-is */
        }
      }
      const capture = query.screenshot === true && primary && (platform === 'darwin' || primary.visible !== false) && !primary.minimized
        ? await captureActionResult(adapter, target, primary.windowId) : {};
      if (capture.screenshot?.bounds) primaryBounds = capture.screenshot.bounds;
      recordActivity({
        tool: 'desktop_launch',
        ok: true,
        appName: target.name,
        bundleId: target.bundleId,
        windowId: primary ? primary.windowId : null,
        title: primary ? primary.title || '' : '',
        code: capture.screenshotError?.code || '',
        detail: primary ? `launched #${primary.windowId}${primaryStaged ? ' · staged' : ''}${capture.screenshotError ? ' · 截图失败' : ''}` : 'launched (no visible window yet)',
      }, db || deps.db);
      if (primary) {
        publishPreview({
          sessionId: query.sessionId,
          appName: target.name,
          bundleId: target.bundleId,
          windowId: primary.windowId,
          title: primary.title || '',
          action: primaryStaged ? '后台已就绪' : '启动应用',
          status: capture.screenshotError ? 'error' : 'active',
          ...(primaryStaged ? { staged: true } : {}),
          errorMessage: capture.screenshotError?.message,
          overlayCount: capture.screenshot?.overlayCount,
          bounds: primaryBounds,
          screenshot: capture.screenshot,
          imageWidth: capture.screenshot?.imageWidth,
          imageHeight: capture.screenshot?.imageHeight,
        });
      }
      if (primary) rememberWindowTarget(primary.windowId, target);
      return {
        ok: true,
        alreadyRunning: false,
        ...(primaryStaged ? { staged: true } : {}),
        appName: target.name,
        displayName: target.displayName,
        bundleId: target.bundleId,
        path: target.path,
        windowId: primary ? primary.windowId : null,
        bounds: primaryBounds,
        windows,
        ...capture,
      };
    } catch (cause) {
      recordActivity({
        tool: 'desktop_launch',
        ok: false,
        appName: wantedName,
        bundleId: wantedBundle,
        code: cause && cause.code ? cause.code : 'desktop_launch_failed',
        detail: cause && cause.message ? String(cause.message) : String(cause),
      }, db || deps.db);
      throw cause;
    }
  }

  const { click, type, scroll, drag, hotkey, act } = createInputActions({
    deps, platform, permissionDeps, observeDeps, getAdapter, preferences, ensureAppAllowed,
    resolveAppTarget, matchRunningByQuery, matchStaticMappingTargets, knownWindowTargets, chooseWindow,
    lifecycle, stageCaptureResult, publishPreview, showControlBadge, captureActionResult, recordActivity, launch,
  });

  /**
   * Lightweight live preview frame for the in-chat PiP thumbnail.
   * Never prompts for approval or writes to the activity log; only captures
   * windows of apps already approved in this session or Always Allow.
   */
  async function previewCapture(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    await assertDesktopPermissions('screenshot', permissionDeps);
    const adapter = getAdapter();
    const running = await adapter.listRunningApps(observeDeps);
    const target = await resolveAppTarget(query, running);
    const decision = decideDesktopAccess(target, {
      sessionId: query.sessionId,
      preferences: preferences(db),
    });
    if (decision.decision !== 'allow') {
      const error = new Error(decision.reason || '该应用未在当前会话授权列表中。');
      error.code = 'desktop_app_not_allowed';
      throw error;
    }
    const windowId = Number(query.windowId || 0);
    if (!windowId) {
      const error = new Error('缺少 windowId。');
      error.code = 'desktop_window_required';
      throw error;
    }
    const owned = await adapter.assertWindowOwnership(target, windowId, observeDeps);
    if (owned.minimized) {
      const error = new Error(`窗口 ${windowId} 已最小化。`);
      error.code = 'desktop_window_not_visible';
      throw error;
    }
    const key = previewKey(query.sessionId, target, windowId);
    const recent = recentModelFrames.get(key);
    if (query.ifUpdatedAfter > 0 && pendingModelCaptures.has(key)) {
      return { ok: true, unchanged: true, windowId, updatedAt: query.ifUpdatedAfter };
    }
    if (recent && query.ifUpdatedAfter === recent.at && Date.now() - recent.at < PREVIEW_REUSE_MS &&
        (recent.pid == null || recent.pid === owned.pid) && sameBounds(recent.bounds, owned.bounds)) {
      return { ok: true, unchanged: true, windowId, updatedAt: recent.at };
    }
    const captureOptions = {
      windowId,
      maxEdge: Number(query.maxEdge) || 640,
      format: 'png',
      includePopups: true,
    };
    const captureKey = JSON.stringify([key, captureOptions.maxEdge, owned.pid, owned.bounds]);
    let capture = pendingPreviews.get(captureKey);
    if (!capture) {
      capture = adapter.captureScreenshot(target, captureOptions, { ...observeDeps, ownedWindow: owned });
      pendingPreviews.set(captureKey, capture);
    }
    let shot;
    try { shot = await capture; }
    finally { if (pendingPreviews.get(captureKey) === capture) pendingPreviews.delete(captureKey); }
    return {
      ok: true,
      sessionId: String(query.sessionId || ''),
      appName: shot.appName || target.name || '',
      bundleId: shot.bundleId || target.bundleId || '',
      windowId: shot.windowId,
      title: owned.title || shot.title || '',
      bounds: shot.bounds || owned.bounds || null,
      overlayCount: shot.overlayCount || 0,
      panels: previewPanels(shot),
      imageDataUrl: `data:${shot.mimeType || 'image/png'};base64,${shot.data}`,
      imageWidth: shot.imageWidth || null,
      imageHeight: shot.imageHeight || null,
      updatedAt: Date.now(),
    };
  }

  /**
   * Bring an already-allowed desktop app to front from the in-chat PiP preview card.
   * If the window is currently staged on the macOS Virtual Stage, releases it back to its
   * original physical display coordinates before focusing.
   */
  async function focusWindow(query = {}, db) {
    assertDesktopEnabled({ db: db || deps.db, preferences: preferences(db) });
    const adapter = getAdapter();
    const running = await adapter.listRunningApps(observeDeps);
    const target = await resolveAppTarget(query, running);
    const decision = decideDesktopAccess(target, {
      sessionId: query.sessionId,
      preferences: preferences(db),
    });
    if (decision.decision !== 'allow') {
      const error = new Error(decision.reason || '该应用未在当前会话授权列表中。');
      error.code = 'desktop_app_not_allowed';
      throw error;
    }
    let released = false;
    const windowId = Number(query.windowId || 0);
    if (platform === 'darwin' && windowId > 0 && typeof observeDeps.stageRelease === 'function') {
      try {
        const rel = await observeDeps.stageRelease({
          windowId,
          focus: query.focus !== false,
          teardownIfEmpty: true,
        });
        released = Boolean(rel && rel.released);
      } catch {
        /* fall through to standard focus */
      }
    }
    if (query.focus !== false) {
      await adapter.launchApp(target, { ...observeDeps, bringToFront: true });
    }
    if (windowId > 0) {
      publishPreview({
        sessionId: query.sessionId,
        appName: target.name || '',
        bundleId: target.bundleId || '',
        windowId,
        action: released ? '已移回主屏' : '已切到前台',
        status: 'idle',
        staged: false,
      });
    }
    return { ok: true, released, appName: target.name || '', bundleId: target.bundleId || '' };
  }

  return {
    withRun: lifecycle.withRun,
    status,
    preferences,
    setPreferences: (patch, db) => setDesktopControlPreferences(patch, db || deps.db),
    addAlwaysAllow: (input, db) => addAlwaysAllowApp(enrichAllowInput(input), db || deps.db),
    removeAlwaysAllow: (input, db) => removeAlwaysAllowApp(input, db || deps.db),
    permissionStatus,
    openPermissionSettings: (kind) => openDesktopPermissionSettings(kind, permissionDeps),
    stopHelper: () => {
      destroyWindowControlBadge();
      if (platform === 'win32') {
        if (deps.win32Bridge && typeof deps.win32Bridge.stop === 'function') return deps.win32Bridge.stop();
        return win32Adapter.stopHelper();
      }
      return helperClient && typeof helperClient.stop === 'function' ? helperClient.stop() : Promise.resolve();
    },
    hideOverlay: () => hideWindowControlBadge(),
    clearSessionAllow: (sessionId) => clearSessionAllowApps(sessionId),
    listActivity: (limit, db) => listDesktopActivity(limit, db || deps.db),
    clearActivity: (db) => clearDesktopActivity(db || deps.db),
    listAppMappings,
    listInstalledApps,
    listApps,
    listWindows,
    launch,
    act,
    snapshot,
    screenshot,
    click,
    type,
    scroll,
    drag,
    hotkey,
    previewCapture,
    focusWindow,
  };
}

const defaultService = createDesktopControlService();

module.exports = {
  createDesktopControlService,
  withDesktopControlRun: (...args) => defaultService.withRun(...args),
  DESKTOP_CONTROL_TOOLS,
  DESKTOP_CONTROL_ACTIONS,
  getDesktopControlStatus: (...args) => defaultService.status(...args),
  getDesktopControlPreferences: (...args) => defaultService.preferences(...args),
  setDesktopControlPreferences: (...args) => defaultService.setPreferences(...args),
  addDesktopAlwaysAllowApp: (...args) => defaultService.addAlwaysAllow(...args),
  removeDesktopAlwaysAllowApp: (...args) => defaultService.removeAlwaysAllow(...args),
  clearDesktopSessionAllow: (...args) => defaultService.clearSessionAllow(...args),
  getDesktopPermissionStatus: (...args) => defaultService.permissionStatus(...args),
  openDesktopPermissionSettings: (...args) => defaultService.openPermissionSettings(...args),
  stopDesktopControlHelper: () => defaultService.stopHelper(),
  hideDesktopControlOverlay: () => defaultService.hideOverlay(),
  listDesktopActivity: (...args) => defaultService.listActivity(...args),
  clearDesktopActivity: (...args) => defaultService.clearActivity(...args),
  listDesktopAppMappings: (...args) => defaultService.listAppMappings(...args),
  listDesktopInstalledApps: (...args) => defaultService.listInstalledApps(...args),
  listDesktopApps: (...args) => defaultService.listApps(...args),
  listDesktopWindows: (...args) => defaultService.listWindows(...args),
  launchAllowedDesktopApp: (...args) => defaultService.launch(...args),
  actAllowedDesktop: (...args) => defaultService.act(...args),
  captureAllowedDesktopSnapshot: (...args) => defaultService.snapshot(...args),
  captureAllowedDesktopScreenshot: (...args) => defaultService.screenshot(...args),
  clickAllowedDesktop: (...args) => defaultService.click(...args),
  typeAllowedDesktop: (...args) => defaultService.type(...args),
  scrollAllowedDesktop: (...args) => defaultService.scroll(...args),
  dragAllowedDesktop: (...args) => defaultService.drag(...args),
  hotkeyAllowedDesktop: (...args) => defaultService.hotkey(...args),
  captureDesktopPreviewFrame: (...args) => defaultService.previewCapture(...args),
  focusAllowedDesktopWindow: (...args) => defaultService.focusWindow(...args),
};
