/**
 * Persisted preferences and placement for the Floating Workspace.
 * Stored in Studio SQLite so main process (window bounds, terminal cwd, quit gate)
 * and renderer (launcher placement, settings UI) share one source of truth.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getStudioDatabase } = require('../../core/studio-db.cjs');

const PREFERENCES_KEY = 'studio.floatingWorkspace.preferences';
const PLACEMENT_KEY = 'studio.floatingWorkspace.placement';
const DETACHED_BOUNDS_KEY = 'studio.floatingWorkspace.detachedBounds';
const SCOPE_DEFAULT_MIGRATION_KEY = 'studio.floatingWorkspace.scopeDefaultV2Migrated';

const LAUNCHER_POSITIONS = new Set(['statusbar', 'floating', 'both', 'hidden']);
const TERMINAL_CWD_POLICIES = new Set(['workspace-first', 'always-default']);
const EMPTY_PANEL_ACTIONS = new Set(['picker', 'terminal', 'browser']);
const WINDOW_MODES = new Set(['embedded', 'detached']);
const SIZE_PRESETS = new Set(['compact', 'standard', 'large', 'maximized']);
const SCOPE_MODES = new Set(['per-session', 'global']);
const QUIT_POLICIES = new Set(['ask', 'keep', 'clear']);

const DEFAULT_FLOATING_WORKSPACE_PREFERENCES = Object.freeze({
  /** Master switch: show floating workspace launchers and allow opening the panel. */
  enabled: true,
  /** Where the quick-toggle button appears: statusbar, floating pill, both, or shortcut-only. */
  launcherPosition: 'statusbar',
  /** Default starting directory for global / fallback terminals (supports `~`). */
  defaultTerminalCwd: '~',
  /** Whether project sessions prefer the active workspace cwd or always start in defaultTerminalCwd. */
  terminalCwdPolicy: 'workspace-first',
  /** What opens when toggling an empty panel with no tabs yet. */
  emptyPanelAction: 'picker',
  defaultWindowMode: 'embedded',
  /** Default panel size preset when not manually resized. */
  defaultSizePreset: 'standard',
  /** Remember dragged position and custom dimensions across app restarts. */
  rememberPlacement: true,
  /** Whether tool panel tabs stay unified globally (default) or isolate per conversation. */
  scopeMode: 'global',
  /** Automatically collapse the floating panel when a modal dialog opens. */
  autoHideOnDialog: true,
  /** Behavior on app quit when running terminals or SSH tunnels exist. */
  quitPolicy: 'ask',
});

/** @type {Set<(preferences: object) => void>} */
const listeners = new Set();

function normalizeBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

function normalizeChoice(value, allowed, fallback) {
  const next = String(value || '').trim().toLowerCase();
  return allowed.has(next) ? next : fallback;
}

function normalizeTerminalCwdInput(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '~';
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) return raw;
  if (path.isAbsolute(raw)) return path.normalize(raw);
  return '~';
}

function normalizeFloatingWorkspacePreferences(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    enabled: normalizeBoolean(source.enabled, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.enabled),
    launcherPosition: normalizeChoice(source.launcherPosition, LAUNCHER_POSITIONS, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.launcherPosition),
    defaultTerminalCwd: normalizeTerminalCwdInput(
      source.defaultTerminalCwd !== undefined ? source.defaultTerminalCwd : DEFAULT_FLOATING_WORKSPACE_PREFERENCES.defaultTerminalCwd,
    ),
    terminalCwdPolicy: normalizeChoice(source.terminalCwdPolicy, TERMINAL_CWD_POLICIES, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.terminalCwdPolicy),
    emptyPanelAction: normalizeChoice(source.emptyPanelAction, EMPTY_PANEL_ACTIONS, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.emptyPanelAction),
    defaultWindowMode: normalizeChoice(source.defaultWindowMode, WINDOW_MODES, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.defaultWindowMode),
    defaultSizePreset: normalizeChoice(source.defaultSizePreset, SIZE_PRESETS, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.defaultSizePreset),
    rememberPlacement: normalizeBoolean(source.rememberPlacement, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.rememberPlacement),
    scopeMode: normalizeChoice(source.scopeMode, SCOPE_MODES, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.scopeMode),
    autoHideOnDialog: normalizeBoolean(source.autoHideOnDialog, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.autoHideOnDialog),
    quitPolicy: normalizeChoice(source.quitPolicy, QUIT_POLICIES, DEFAULT_FLOATING_WORKSPACE_PREFERENCES.quitPolicy),
  };
}

function expandHomePath(rawPath) {
  const text = String(rawPath || '').trim();
  if (!text || text === '~') return os.homedir();
  if (text.startsWith('~/') || text.startsWith('~\\')) {
    return path.join(os.homedir(), text.slice(2));
  }
  return text;
}

function resolveTerminalStartCwd(workspaceCwd, prefs = getFloatingWorkspacePreferences()) {
  const configured = expandHomePath(prefs?.defaultTerminalCwd || '~');
  const validConfigured = isDirectory(configured) ? configured : os.homedir();
  const ws = typeof workspaceCwd === 'string' ? workspaceCwd.trim() : '';
  if (prefs?.terminalCwdPolicy === 'always-default') {
    return validConfigured;
  }
  if (ws && isDirectory(ws)) return ws;
  return validConfigured;
}

function isDirectory(value) {
  try { return fs.statSync(value, { throwIfNoEntry: false })?.isDirectory() === true; }
  catch { return false; }
}

function getFloatingWorkspacePreferences(db = getStudioDatabase()) {
  try {
    const normalized = db.getSettingWithRecovery(PREFERENCES_KEY, null, (value) => normalizeFloatingWorkspacePreferences(value));
    if (typeof db.getSetting === 'function' && !db.getSetting(SCOPE_DEFAULT_MIGRATION_KEY)) {
      db.setSetting(SCOPE_DEFAULT_MIGRATION_KEY, 1);
      if (normalized.scopeMode === 'per-session') {
        const migrated = { ...normalized, scopeMode: 'global' };
        db.setSetting(PREFERENCES_KEY, migrated);
        return migrated;
      }
    }
    return normalized;
  } catch {
    return { ...DEFAULT_FLOATING_WORKSPACE_PREFERENCES };
  }
}

function setFloatingWorkspacePreferences(patch, db = getStudioDatabase()) {
  if (Object.hasOwn(patch ?? {}, 'defaultTerminalCwd')) {
    const raw = String(patch.defaultTerminalCwd ?? '').trim() || '~';
    const normalized = normalizeTerminalCwdInput(raw);
    if (normalized === '~' && raw !== '~') throw new Error('请输入以 ~ 开头的主目录路径或绝对路径');
    if (!isDirectory(expandHomePath(normalized))) throw new Error('此终端目录不存在或无法访问，请选择一个文件夹');
  }
  if (Object.hasOwn(patch ?? {}, 'scopeMode') && typeof db.setSetting === 'function') {
    db.setSetting(SCOPE_DEFAULT_MIGRATION_KEY, 1);
  }
  const current = getFloatingWorkspacePreferences(db);
  const next = normalizeFloatingWorkspacePreferences({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
  });
  db.setSetting(PREFERENCES_KEY, next);
  for (const listener of listeners) {
    try { listener(next); } catch { /* ignore subscriber errors */ }
  }
  return next;
}

function subscribeFloatingWorkspacePreferences(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function normalizePlacement(input) {
  const source = input && typeof input === 'object' ? input : {};
  const offsetX = Number.isFinite(source.offsetX) ? source.offsetX : 0;
  const offsetY = Number.isFinite(source.offsetY) ? source.offsetY : 0;
  const width = Number.isFinite(source.width) && source.width > 0 ? source.width : undefined;
  const height = Number.isFinite(source.height) && source.height > 0 ? source.height : undefined;
  return {
    offsetX,
    offsetY,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

function loadSavedToolPlacement(db = getStudioDatabase()) {
  try {
    return db.getSettingWithRecovery(PLACEMENT_KEY, null, (value) => normalizePlacement(value));
  } catch {
    return { offsetX: 0, offsetY: 0 };
  }
}

function saveToolPlacement(next, db = getStudioDatabase()) {
  const normalized = normalizePlacement(next);
  try {
    db.setSetting(PLACEMENT_KEY, normalized);
  } catch {
    // Ignore storage errors during shutdown.
  }
  return normalized;
}

function clearSavedToolPlacement(db = getStudioDatabase()) {
  return saveToolPlacement({ offsetX: 0, offsetY: 0 }, db);
}

function loadDetachedToolBounds(db = getStudioDatabase()) {
  try {
    return db.getSettingWithRecovery(DETACHED_BOUNDS_KEY, null, value => (
      value && ['x', 'y', 'width', 'height'].every(key => Number.isInteger(value[key])) && value.width > 0 && value.height > 0
        ? { x: value.x, y: value.y, width: value.width, height: value.height }
        : null
    ));
  } catch { return null; }
}

function saveDetachedToolBounds(bounds, db = getStudioDatabase()) {
  try { db.setSetting(DETACHED_BOUNDS_KEY, bounds); } catch { /* Window placement is best effort. */ }
}

module.exports = {
  DEFAULT_FLOATING_WORKSPACE_PREFERENCES,
  PLACEMENT_KEY,
  PREFERENCES_KEY,
  clearSavedToolPlacement,
  expandHomePath,
  getFloatingWorkspacePreferences,
  loadSavedToolPlacement,
  loadDetachedToolBounds,
  normalizeFloatingWorkspacePreferences,
  resolveTerminalStartCwd,
  saveToolPlacement,
  saveDetachedToolBounds,
  setFloatingWorkspacePreferences,
  subscribeFloatingWorkspacePreferences,
};
