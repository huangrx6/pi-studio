/**
 * Typed accessors for Studio's application-level preferences.
 *
 * Theme, palette, menu-bar visibility, permission mode, and subagent defaults
 * all live in the same SQLite `settings` table as the rest of Studio.
 */

const { getStudioDatabase } = require('./studio-db.cjs');
const { normalizeWindowBounds } = require('./window-bounds.cjs');
const {
  KEYS,
  readSettingWithRecovery,
  resolveWorkspaceScopeKey,
} = require('./settings/store.cjs');
const {
  PERMISSION_MODES,
  getPermissionMode,
  getPermissionPolicyStore,
  savePermissionPolicyStore,
  DEFAULT_PERMISSION_PROFILE_IDS,
  getPermissionProfilesStore,
  getPermissionProfilesSnapshot,
  getPermissionProfileById,
  getTemporaryPermissionPolicy,
  savePermissionProfile,
  selectPermissionProfile,
  resetPermissionProfile,
  deletePermissionProfile,
  canonicalPermissionSessionId,
  setPermissionMode,
  setPermissionPolicy,
  resetPermissionPolicy,
  deletePermissionPoliciesForWorkspace,
} = require('./settings/permissions.cjs');
const {
  HARNESS_SECTIONS,
  HARNESS_SECTION_IDS,
  DEFAULT_HARNESS_SECTIONS,
  DEFAULT_HARNESS_PROFILE,
  TEMPORARY_HARNESS_SECTIONS,
  DEFAULT_TEMPORARY_HARNESS_PROFILE,
  normalizeHarnessSections,
  normalizeToolGuidance,
  normalizeSectionOverrides,
  normalizeHarnessProfile,
  defaultHarnessStore,
  normalizeHarnessStore,
  getHarnessStore,
  getHarnessProfile,
  getHarnessProfileById,
  getTemporaryHarnessProfile,
  getHarnessSettings,
  saveHarnessProfile,
  selectHarnessProfile,
  resetHarnessProfile,
  deleteHarnessProfile,
} = require('./settings/harness.cjs');
const {
  getSubagentConfig,
  setSubagentConfig,
} = require('./settings/subagents.cjs');
const {
  LOG_RETENTION_DAYS,
  LOG_MAX_TOTAL_MB,
  MAX_DEBUG_DURATION_MS,
  DEFAULT_LOGGING_SETTINGS,
  normalizeLoggingSettings,
  getLoggingSettings,
  saveLoggingSettings,
} = require('./settings/logging.cjs');
const {
  RUNTIME_POLICY_DEFAULTS,
  normalizeRuntimePolicy,
  getRuntimePolicy,
  saveRuntimePolicy,
} = require('./settings/runtime-policy.cjs');

const THEMES = new Set(['light', 'dark', 'system']);
const DEFAULT_PALETTE = 'ocean';
const PALETTES = new Set([DEFAULT_PALETTE, 'teal', 'jade', 'gold', 'amber', 'rose', 'berry', 'slate']);
const RADIUS_PRESETS = Object.freeze({
  square: Object.freeze({ tag: 0, control: 0, card: 0, panel: 0, round: 0 }),
  compact: Object.freeze({ tag: 2, control: 4, card: 6, panel: 8, round: 999 }),
  standard: Object.freeze({ tag: 3, control: 6, card: 10, panel: 12, round: 999 }),
  soft: Object.freeze({ tag: 4, control: 8, card: 12, panel: 16, round: 999 }),
  rounded: Object.freeze({ tag: 5, control: 10, card: 16, panel: 20, round: 999 }),
});
const RADIUS_STYLES = new Set(Object.keys(RADIUS_PRESETS));
const DEFAULT_RADIUS_STYLE = 'standard';
const VISUAL_STYLES = new Set(['sculpture', 'pop3d']);
const DEFAULT_VISUAL_STYLE = 'sculpture';

const MAX_EXTENSION_ORDER = 256;
const EXTENSION_ORDER_ID = /^(?:builtin|user|project):[a-z0-9][a-z0-9._-]{1,63}$/;

const CONVERSATION_TITLE_MODEL_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/\S{1,155}$/;
const MAX_CONVERSATION_TITLE_PROMPT = 2_000;
const DEFAULT_CONVERSATION_TITLE_SETTINGS = Object.freeze({
  enabled: true,
  modelRef: '',
  customPrompt: '',
});

function normalizeTheme(value) {
  return THEMES.has(value) ? value : 'light';
}

function normalizePalette(value) {
  return PALETTES.has(value) ? value : DEFAULT_PALETTE;
}

function normalizeMenuBarEnabled(value) {
  return typeof value === 'boolean' ? value : true;
}

function normalizeExtensionOrder(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const output = [];
  for (const item of value) {
    if (output.length >= MAX_EXTENSION_ORDER || typeof item !== 'string') continue;
    const id = item.trim();
    if (!EXTENSION_ORDER_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    output.push(id);
  }
  return output;
}

function normalizeConversationExtensionUiPreferences(value) {
  return {
    version: 1,
    globalOrder: normalizeExtensionOrder(value?.globalOrder),
  };
}

function getConversationExtensionUiPreferences() {
  return readSettingWithRecovery(
    KEYS.conversationExtensionUi,
    {},
    normalizeConversationExtensionUiPreferences,
  );
}

function saveConversationExtensionUiPreferences(input) {
  if (!Array.isArray(input?.globalOrder)) return getConversationExtensionUiPreferences();
  const normalized = normalizeConversationExtensionUiPreferences(input);
  getStudioDatabase().setSetting(KEYS.conversationExtensionUi, normalized);
  return normalized;
}

function normalizeConversationTitleModelRef(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return CONVERSATION_TITLE_MODEL_REF.test(trimmed) ? trimmed : '';
}

function normalizeConversationTitleSettings(value, fallback = DEFAULT_CONVERSATION_TITLE_SETTINGS) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const enabled = typeof source.enabled === 'boolean' ? source.enabled : fallback.enabled;
  const modelRef = typeof source.modelRef === 'string'
    ? normalizeConversationTitleModelRef(source.modelRef)
    : fallback.modelRef;
  const customPrompt = typeof source.customPrompt === 'string'
    ? source.customPrompt.trim().slice(0, MAX_CONVERSATION_TITLE_PROMPT)
    : fallback.customPrompt;
  return { enabled, modelRef, customPrompt };
}

function getConversationTitleSettings() {
  return readSettingWithRecovery(
    KEYS.conversationTitle,
    DEFAULT_CONVERSATION_TITLE_SETTINGS,
    normalizeConversationTitleSettings,
  );
}

function saveConversationTitleSettings(input = {}) {
  const current = getConversationTitleSettings();
  const patch = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const next = normalizeConversationTitleSettings(patch, current);
  getStudioDatabase().setSetting(KEYS.conversationTitle, next);
  return next;
}

function getTheme() {
  return readSettingWithRecovery(KEYS.theme, 'light', normalizeTheme);
}

function getPalette() {
  return readSettingWithRecovery(KEYS.palette, DEFAULT_PALETTE, normalizePalette);
}

function normalizeRadiusStyle(value, fallback = DEFAULT_RADIUS_STYLE) {
  return RADIUS_STYLES.has(value) ? value : fallback;
}

function getRadiusStyle() {
  return readSettingWithRecovery(
    KEYS.radiusStyle,
    DEFAULT_RADIUS_STYLE,
    normalizeRadiusStyle,
  );
}

function getRadiusPreset(style = getRadiusStyle()) {
  return { ...RADIUS_PRESETS[normalizeRadiusStyle(style)] };
}

function normalizeVisualStyle(value, fallback = DEFAULT_VISUAL_STYLE) {
  return VISUAL_STYLES.has(value) ? value : fallback;
}

function getVisualStyle() {
  return readSettingWithRecovery(
    KEYS.visualStyle,
    DEFAULT_VISUAL_STYLE,
    normalizeVisualStyle,
  );
}

function getMenuBarEnabled() {
  return readSettingWithRecovery(
    KEYS.menuBarEnabled,
    true,
    normalizeMenuBarEnabled,
  );
}

/** Last main-window rectangle; null until the user has moved or resized it. */
function getWindowBounds() {
  return readSettingWithRecovery(KEYS.windowBounds, null, normalizeWindowBounds);
}

function setWindowBounds(bounds) {
  const normalized = normalizeWindowBounds(bounds);
  if (!normalized) return;
  getStudioDatabase().setSetting(KEYS.windowBounds, normalized);
}

function getExtensionRegistryUrl() {
  return readSettingWithRecovery(
    KEYS.extensionRegistryUrl,
    '',
    (value) => {
      if (typeof value !== 'string' || !value.trim()) return '';
      try {
        return normalizeExtensionRegistryUrl(value);
      } catch {
        return '';
      }
    },
  );
}

function normalizeExtensionRegistryUrl(value) {
  const input = typeof value === 'string' ? value.trim() : '';
  if (!input) return '';
  if (input.length > 2_048) throw new Error('Registry URL 过长');
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Registry URL 无效');
  }
  if (parsed.protocol !== 'https:' && !(
    parsed.protocol === 'http:'
    && ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)
  )) {
    throw new Error('Registry URL 必须使用 HTTPS；仅本机 localhost 可使用 HTTP');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Registry URL 不能包含用户名或密码');
  }
  parsed.hash = '';
  return parsed.toString();
}

function setExtensionRegistryUrl(value) {
  const normalized = normalizeExtensionRegistryUrl(value);
  getStudioDatabase().setSetting(KEYS.extensionRegistryUrl, normalized);
  return normalized;
}

module.exports = {
  canonicalPermissionSessionId,
  DEFAULT_CONVERSATION_TITLE_SETTINGS,
  DEFAULT_HARNESS_PROFILE,
  DEFAULT_HARNESS_SECTIONS,
  DEFAULT_LOGGING_SETTINGS,
  DEFAULT_PERMISSION_PROFILE_IDS,
  DEFAULT_TEMPORARY_HARNESS_PROFILE,
  HARNESS_SECTION_IDS,
  HARNESS_SECTIONS,
  KEYS,
  LOG_MAX_TOTAL_MB,
  LOG_RETENTION_DAYS,
  MAX_DEBUG_DURATION_MS,
  PALETTES,
  RADIUS_PRESETS,
  RADIUS_STYLES,
  DEFAULT_VISUAL_STYLE,
  VISUAL_STYLES,
  PERMISSION_MODES,
  RUNTIME_POLICY_DEFAULTS,
  TEMPORARY_HARNESS_SECTIONS,
  THEMES,
  defaultHarnessStore,
  deletePermissionPoliciesForWorkspace,
  deletePermissionProfile,
  deleteHarnessProfile,
  getHarnessProfile,
  getHarnessProfileById,
  getHarnessSettings,
  getHarnessStore,
  resolveWorkspaceScopeKey,
  getPermissionProfileById,
  getPermissionProfilesSnapshot,
  getPermissionProfilesStore,
  getTemporaryHarnessProfile,
  getTemporaryPermissionPolicy,
  getConversationExtensionUiPreferences,
  getConversationTitleSettings,
  getExtensionRegistryUrl,
  getLoggingSettings,
  getMenuBarEnabled,
  getPalette,
  getWindowBounds,
  getRadiusPreset,
  getRadiusStyle,
  getVisualStyle,
  getPermissionMode,
  getPermissionPolicyStore,
  getRuntimePolicy,
  getSubagentConfig,
  getTheme,
  normalizeConversationTitleSettings,
  normalizeHarnessProfile,
  normalizeHarnessSections,
  normalizeHarnessStore,
  normalizeLoggingSettings,
  normalizeRuntimePolicy,
  normalizeRadiusStyle,
  normalizeVisualStyle,
  normalizeSectionOverrides,
  normalizeToolGuidance,
  resetHarnessProfile,
  resetPermissionProfile,
  saveHarnessProfile,
  saveLoggingSettings,
  savePermissionPolicyStore,
  savePermissionProfile,
  saveRuntimePolicy,
  saveConversationExtensionUiPreferences,
  saveConversationTitleSettings,
  selectHarnessProfile,
  selectPermissionProfile,
  setPermissionMode,
  setPermissionPolicy,
  setWindowBounds,
  setExtensionRegistryUrl,
  resetPermissionPolicy,
  setSubagentConfig,
};
