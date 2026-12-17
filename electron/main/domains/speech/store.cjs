'use strict';

/**
 * 语音听写配置、个人/仓库词汇表与本地模型台账读写。
 * 严格遵循作用域边界：全局词表与工作区词表分别存储，合并时仓库覆盖个人。
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { getStudioDatabase } = require('../../core/studio-db.cjs');
const { projectDataDirectory } = require('../../core/studio-paths.cjs');
const { normalizeLanguage } = require('./catalog.cjs');

const VALID_TRIGGER_MODES = new Set(['auto', 'hold', 'toggle']);
const VALID_ENGINES = new Set(['local', 'cloud']);
const VALID_CLEANUP_STYLES = new Set(['minimal', 'structured']);
const VALID_MIRRORS = new Set(['auto', 'official', 'hf-mirror']);
const VALID_SILENCE_TIMEOUTS = new Set([0, 15, 30, 60, 120]);
const VALID_KEEP_LOADED = new Set([0, 5, 15, 30, -1]);

const DEFAULT_SPEECH_SETTINGS = Object.freeze({
  enabled: false,
  triggerMode: 'auto',
  engine: 'cloud',
  localModelId: '',
  cloudProviderId: '',
  cloudModelId: 'gpt-4o-mini-transcribe',
  language: 'auto',
  microphoneDeviceId: 'default',
  silenceTimeoutSec: 60,
  removeFillers: true,
  useRepoNameHint: true,
  aiCleanupEnabled: false,
  aiCleanupModelRef: '',
  aiCleanupStyle: 'minimal',
  useGpu: true,
  keepLoadedMinutes: 15,
  downloadMirror: 'auto',
  updatedAt: 0,
});

function dbHandle(database) {
  return (database || getStudioDatabase()).db;
}

function normalizeWorkspacePath(workspacePath) {
  const raw = typeof workspacePath === 'string' ? workspacePath.trim() : '';
  return raw ? path.resolve(raw) : '';
}

function normalizeMisheardList(input) {
  const items = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,，\n]/u)
      : [];
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const clean = typeof item === 'string' ? item.trim() : '';
    if (!clean || clean.length > 80) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 20) break;
  }
  return result;
}

function projectSettingsRow(row) {
  if (!row) return { ...DEFAULT_SPEECH_SETTINGS };
  return {
    enabled: Boolean(row.enabled),
    triggerMode: VALID_TRIGGER_MODES.has(row.trigger_mode) ? row.trigger_mode : DEFAULT_SPEECH_SETTINGS.triggerMode,
    engine: VALID_ENGINES.has(row.engine) ? row.engine : DEFAULT_SPEECH_SETTINGS.engine,
    localModelId: String(row.local_model_id || ''),
    cloudProviderId: String(row.cloud_provider_id || ''),
    cloudModelId: String(row.cloud_model_id || '') || DEFAULT_SPEECH_SETTINGS.cloudModelId,
    language: normalizeLanguage(row.language),
    microphoneDeviceId: String(row.microphone_device_id || 'default') || 'default',
    silenceTimeoutSec: VALID_SILENCE_TIMEOUTS.has(Number(row.silence_timeout_sec))
      ? Number(row.silence_timeout_sec)
      : DEFAULT_SPEECH_SETTINGS.silenceTimeoutSec,
    removeFillers: Boolean(row.remove_fillers),
    useRepoNameHint: Boolean(row.use_repo_name_hint),
    aiCleanupEnabled: Boolean(row.ai_cleanup_enabled),
    aiCleanupModelRef: String(row.ai_cleanup_model_ref || ''),
    aiCleanupStyle: VALID_CLEANUP_STYLES.has(row.ai_cleanup_style)
      ? row.ai_cleanup_style
      : DEFAULT_SPEECH_SETTINGS.aiCleanupStyle,
    useGpu: Boolean(row.use_gpu),
    keepLoadedMinutes: VALID_KEEP_LOADED.has(Number(row.keep_loaded_minutes))
      ? Number(row.keep_loaded_minutes)
      : DEFAULT_SPEECH_SETTINGS.keepLoadedMinutes,
    downloadMirror: VALID_MIRRORS.has(row.download_mirror)
      ? row.download_mirror
      : DEFAULT_SPEECH_SETTINGS.downloadMirror,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function getSpeechSettings(database) {
  const db = dbHandle(database);
  const row = db.prepare("SELECT * FROM weave_speech_settings WHERE id = 'default'").get();
  return projectSettingsRow(row);
}

function saveSpeechSettings(patch = {}, database) {
  const db = dbHandle(database);
  const current = getSpeechSettings(database);
  const next = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    triggerMode: VALID_TRIGGER_MODES.has(patch.triggerMode) ? patch.triggerMode : current.triggerMode,
    engine: VALID_ENGINES.has(patch.engine) ? patch.engine : current.engine,
    localModelId: typeof patch.localModelId === 'string' ? patch.localModelId.trim() : current.localModelId,
    cloudProviderId: typeof patch.cloudProviderId === 'string' ? patch.cloudProviderId.trim() : current.cloudProviderId,
    cloudModelId: typeof patch.cloudModelId === 'string'
      ? (patch.cloudModelId.trim() || DEFAULT_SPEECH_SETTINGS.cloudModelId)
      : current.cloudModelId,
    language: patch.language !== undefined ? normalizeLanguage(patch.language) : current.language,
    microphoneDeviceId: typeof patch.microphoneDeviceId === 'string'
      ? (patch.microphoneDeviceId.trim() || 'default')
      : current.microphoneDeviceId,
    silenceTimeoutSec: patch.silenceTimeoutSec !== undefined && VALID_SILENCE_TIMEOUTS.has(Number(patch.silenceTimeoutSec))
      ? Number(patch.silenceTimeoutSec)
      : current.silenceTimeoutSec,
    removeFillers: typeof patch.removeFillers === 'boolean' ? patch.removeFillers : current.removeFillers,
    useRepoNameHint: typeof patch.useRepoNameHint === 'boolean' ? patch.useRepoNameHint : current.useRepoNameHint,
    aiCleanupEnabled: typeof patch.aiCleanupEnabled === 'boolean' ? patch.aiCleanupEnabled : current.aiCleanupEnabled,
    aiCleanupModelRef: typeof patch.aiCleanupModelRef === 'string' ? patch.aiCleanupModelRef.trim() : current.aiCleanupModelRef,
    aiCleanupStyle: VALID_CLEANUP_STYLES.has(patch.aiCleanupStyle) ? patch.aiCleanupStyle : current.aiCleanupStyle,
    useGpu: typeof patch.useGpu === 'boolean' ? patch.useGpu : current.useGpu,
    keepLoadedMinutes: patch.keepLoadedMinutes !== undefined && VALID_KEEP_LOADED.has(Number(patch.keepLoadedMinutes))
      ? Number(patch.keepLoadedMinutes)
      : current.keepLoadedMinutes,
    downloadMirror: VALID_MIRRORS.has(patch.downloadMirror) ? patch.downloadMirror : current.downloadMirror,
    updatedAt: Date.now(),
  };

  db.prepare(`
    INSERT INTO weave_speech_settings (
      id, enabled, trigger_mode, engine, local_model_id, cloud_provider_id, cloud_model_id,
      language, microphone_device_id, silence_timeout_sec, remove_fillers, use_repo_name_hint,
      ai_cleanup_enabled, ai_cleanup_model_ref, ai_cleanup_style, use_gpu, keep_loaded_minutes,
      download_mirror, updated_at
    ) VALUES (
      'default', ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?
    )
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      trigger_mode = excluded.trigger_mode,
      engine = excluded.engine,
      local_model_id = excluded.local_model_id,
      cloud_provider_id = excluded.cloud_provider_id,
      cloud_model_id = excluded.cloud_model_id,
      language = excluded.language,
      microphone_device_id = excluded.microphone_device_id,
      silence_timeout_sec = excluded.silence_timeout_sec,
      remove_fillers = excluded.remove_fillers,
      use_repo_name_hint = excluded.use_repo_name_hint,
      ai_cleanup_enabled = excluded.ai_cleanup_enabled,
      ai_cleanup_model_ref = excluded.ai_cleanup_model_ref,
      ai_cleanup_style = excluded.ai_cleanup_style,
      use_gpu = excluded.use_gpu,
      keep_loaded_minutes = excluded.keep_loaded_minutes,
      download_mirror = excluded.download_mirror,
      updated_at = excluded.updated_at
  `).run(
    next.enabled ? 1 : 0,
    next.triggerMode,
    next.engine,
    next.localModelId,
    next.cloudProviderId,
    next.cloudModelId,
    next.language,
    next.microphoneDeviceId,
    next.silenceTimeoutSec,
    next.removeFillers ? 1 : 0,
    next.useRepoNameHint ? 1 : 0,
    next.aiCleanupEnabled ? 1 : 0,
    next.aiCleanupModelRef,
    next.aiCleanupStyle,
    next.useGpu ? 1 : 0,
    next.keepLoadedMinutes,
    next.downloadMirror,
    next.updatedAt,
  );
  return next;
}

function projectVocabularyRow(row) {
  let misheard = [];
  try {
    const parsed = JSON.parse(row.misheard_json || '[]');
    if (Array.isArray(parsed)) misheard = normalizeMisheardList(parsed);
  } catch {
    misheard = [];
  }
  return {
    id: String(row.id),
    scopeType: row.scope_type === 'workspace' ? 'workspace' : 'global',
    workspacePath: String(row.workspace_path || ''),
    term: String(row.term || ''),
    misheard,
    enabled: Boolean(row.enabled),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function listVocabulary({ workspacePath = '' } = {}, database) {
  const db = dbHandle(database);
  const normalizedWorkspace = normalizeWorkspacePath(workspacePath);
  const globalRows = db.prepare(`
    SELECT * FROM weave_speech_vocabulary
    WHERE scope_type = 'global'
    ORDER BY created_at DESC, term ASC
  `).all().map(projectVocabularyRow);

  const workspaceRows = normalizedWorkspace
    ? db.prepare(`
        SELECT * FROM weave_speech_vocabulary
        WHERE scope_type = 'workspace' AND workspace_path = ?
        ORDER BY created_at DESC, term ASC
      `).all(normalizedWorkspace).map(projectVocabularyRow)
    : [];

  return { global: globalRows, workspace: workspaceRows };
}

/** 读取项目共享词表 `.weave/speech-vocabulary.json`（开发模式 `.weave-dev/`，只读、可选）。 */
function readProjectSharedVocabulary(workspacePath) {
  const normalizedWorkspace = normalizeWorkspacePath(workspacePath);
  if (!normalizedWorkspace) return [];
  const file = projectDataDirectory(normalizedWorkspace, 'speech-vocabulary.json');
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
    const results = [];
    for (const item of list) {
      const term = typeof item?.term === 'string' ? item.term.trim() : '';
      if (!term || term.length > 80) continue;
      results.push({
        id: `project-file:${term}`,
        scopeType: 'workspace',
        workspacePath: normalizedWorkspace,
        term,
        misheard: normalizeMisheardList(item?.misheard),
        enabled: item?.enabled !== false,
        createdAt: 0,
        updatedAt: 0,
      });
    }
    return results;
  } catch {
    return [];
  }
}

/** 按优先级合并有效词表：SQLite 仓库词表 > 项目共享文件词表 > 个人全局词表。 */
function effectiveVocabulary(workspacePath = '', database) {
  const { global: globalList, workspace: workspaceList } = listVocabulary({ workspacePath }, database);
  const sharedProjectList = readProjectSharedVocabulary(workspacePath);
  const byTerm = new Map();
  for (const list of [globalList, sharedProjectList, workspaceList]) {
    for (const entry of list) {
      if (!entry.enabled || !entry.term) continue;
      byTerm.set(entry.term.toLowerCase(), entry);
    }
  }
  return Array.from(byTerm.values());
}

function addVocabularyEntry({ scopeType = 'global', workspacePath = '', term = '', misheard = [] } = {}, database) {
  const db = dbHandle(database);
  const cleanTerm = typeof term === 'string' ? term.trim() : '';
  if (!cleanTerm) throw new Error('词语或短语不能为空。');
  if (cleanTerm.length > 80) throw new Error('词语或短语不能超过 80 个字符。');

  const scope = scopeType === 'workspace' ? 'workspace' : 'global';
  const normalizedWorkspace = scope === 'workspace' ? normalizeWorkspacePath(workspacePath) : '';
  if (scope === 'workspace' && !normalizedWorkspace) {
    throw new Error('添加仓库词汇需要先打开一个工作区。');
  }

  const normalizedMisheard = normalizeMisheardList(misheard);
  const now = Date.now();
  const existing = db.prepare(`
    SELECT * FROM weave_speech_vocabulary
    WHERE scope_type = ? AND workspace_path = ? AND lower(term) = lower(?)
  `).get(scope, normalizedWorkspace, cleanTerm);

  if (existing) {
    const mergedMisheard = normalizeMisheardList([
      ...projectVocabularyRow(existing).misheard,
      ...normalizedMisheard,
    ]);
    db.prepare(`
      UPDATE weave_speech_vocabulary
      SET term = ?, misheard_json = ?, enabled = 1, updated_at = ?
      WHERE id = ?
    `).run(cleanTerm, JSON.stringify(mergedMisheard), now, existing.id);
    return projectVocabularyRow(db.prepare('SELECT * FROM weave_speech_vocabulary WHERE id = ?').get(existing.id));
  }

  const id = randomUUID();
  db.prepare(`
    INSERT INTO weave_speech_vocabulary (
      id, scope_type, workspace_path, term, misheard_json, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `).run(id, scope, normalizedWorkspace, cleanTerm, JSON.stringify(normalizedMisheard), now, now);
  return projectVocabularyRow(db.prepare('SELECT * FROM weave_speech_vocabulary WHERE id = ?').get(id));
}

function updateVocabularyEntry({ id, term, misheard, enabled } = {}, database) {
  const db = dbHandle(database);
  const existing = db.prepare('SELECT * FROM weave_speech_vocabulary WHERE id = ?').get(String(id || ''));
  if (!existing) throw new Error('词条不存在。');
  const nextTerm = typeof term === 'string' ? term.trim() : existing.term;
  if (!nextTerm) throw new Error('词语或短语不能为空。');
  if (nextTerm.length > 80) throw new Error('词语或短语不能超过 80 个字符。');
  const nextMisheard = misheard !== undefined
    ? normalizeMisheardList(misheard)
    : projectVocabularyRow(existing).misheard;
  const nextEnabled = typeof enabled === 'boolean' ? enabled : Boolean(existing.enabled);
  const now = Date.now();
  db.prepare(`
    UPDATE weave_speech_vocabulary
    SET term = ?, misheard_json = ?, enabled = ?, updated_at = ?
    WHERE id = ?
  `).run(nextTerm, JSON.stringify(nextMisheard), nextEnabled ? 1 : 0, now, existing.id);
  return projectVocabularyRow(db.prepare('SELECT * FROM weave_speech_vocabulary WHERE id = ?').get(existing.id));
}

function deleteVocabularyEntry(id, database) {
  const db = dbHandle(database);
  const info = db.prepare('DELETE FROM weave_speech_vocabulary WHERE id = ?').run(String(id || ''));
  return info.changes > 0;
}

function listLocalModelRows(database) {
  const db = dbHandle(database);
  const rows = db.prepare('SELECT * FROM weave_speech_local_models').all();
  const map = new Map();
  for (const row of rows) {
    map.set(String(row.model_id), {
      modelId: String(row.model_id),
      version: String(row.version || '1'),
      installDir: String(row.install_dir || ''),
      sizeBytes: Number(row.size_bytes) || 0,
      sha256: String(row.sha256 || ''),
      status: String(row.status || 'ready'),
      downloadedAt: Number(row.downloaded_at) || 0,
      lastUsedAt: Number(row.last_used_at) || 0,
    });
  }
  return map;
}

function upsertLocalModelRow({
  modelId,
  version = '1',
  installDir = '',
  sizeBytes = 0,
  sha256 = '',
  status = 'ready',
} = {}, database) {
  const db = dbHandle(database);
  const now = Date.now();
  db.prepare(`
    INSERT INTO weave_speech_local_models (
      model_id, version, install_dir, size_bytes, sha256, status, downloaded_at, last_used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(model_id) DO UPDATE SET
      version = excluded.version,
      install_dir = excluded.install_dir,
      size_bytes = excluded.size_bytes,
      sha256 = excluded.sha256,
      status = excluded.status,
      downloaded_at = excluded.downloaded_at,
      last_used_at = excluded.last_used_at
  `).run(String(modelId), String(version), String(installDir), Number(sizeBytes) || 0, String(sha256), String(status), now, now);
  return listLocalModelRows(database).get(String(modelId));
}

function touchLocalModelUsed(modelId, database) {
  const db = dbHandle(database);
  db.prepare('UPDATE weave_speech_local_models SET last_used_at = ? WHERE model_id = ?').run(Date.now(), String(modelId || ''));
}

function deleteLocalModelRow(modelId, database) {
  const db = dbHandle(database);
  const info = db.prepare('DELETE FROM weave_speech_local_models WHERE model_id = ?').run(String(modelId || ''));
  return info.changes > 0;
}

/** 导出当前工作区词表到 `.weave/speech-vocabulary.json`（开发模式 `.weave-dev/`），方便团队随仓库共享。 */
function exportWorkspaceVocabularyToProject(workspacePath, database) {
  const normalizedWorkspace = normalizeWorkspacePath(workspacePath);
  if (!normalizedWorkspace) throw new Error('导出项目词表需要先打开一个工作区。');
  const { workspace } = listVocabulary({ workspacePath: normalizedWorkspace }, database);
  const targetDir = projectDataDirectory(normalizedWorkspace);
  const targetFile = path.join(targetDir, 'speech-vocabulary.json');
  fs.mkdirSync(targetDir, { recursive: true });
  const payload = {
    version: 1,
    entries: workspace.map((entry) => ({
      term: entry.term,
      misheard: entry.misheard,
      enabled: entry.enabled,
    })),
  };
  fs.writeFileSync(targetFile, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { filePath: targetFile, count: payload.entries.length };
}

/** 扫描当前工作区 package.json 与源码子目录，推荐高频代码术语供一键加入词表。 */
function suggestWorkspaceTerms(workspacePath, database) {
  const normalizedWorkspace = normalizeWorkspacePath(workspacePath);
  if (!normalizedWorkspace) return [];
  const existing = new Set(effectiveVocabulary(normalizedWorkspace, database).map((item) => item.term.toLowerCase()));
  const suggestions = [];
  const seen = new Set();
  const add = (candidate) => {
    const clean = typeof candidate === 'string' ? candidate.trim() : '';
    if (!clean || clean.length < 3 || clean.length > 48) return;
    if (/^(?:src|lib|app|dist|build|test|tests|docs|node_modules|public|assets|styles|scripts|types|utils|index)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key) || existing.has(key)) return;
    seen.add(key);
    suggestions.push(clean);
  };

  add(path.basename(normalizedWorkspace));
  try {
    const pkgPath = path.join(normalizedWorkspace, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg.name === 'string') add(pkg.name.replace(/^@[^/]+\//, ''));
      for (const dep of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) {
        const short = dep.startsWith('@') ? dep.split('/')[1] : dep;
        if (short && !/^(?:react|vite|typescript|eslint|prettier|types)$/i.test(short)) add(short);
        if (suggestions.length >= 16) break;
      }
    }
  } catch { /* ignore */ }

  for (const rel of ['electron/main/domains', 'web/src/features', 'src/features', 'packages']) {
    const dir = path.join(normalizedWorkspace, rel);
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith('.')) add(entry.name);
        if (suggestions.length >= 24) break;
      }
    } catch { /* ignore */ }
  }
  return suggestions.slice(0, 12);
}

module.exports = {
  DEFAULT_SPEECH_SETTINGS,
  addVocabularyEntry,
  deleteLocalModelRow,
  deleteVocabularyEntry,
  effectiveVocabulary,
  exportWorkspaceVocabularyToProject,
  getSpeechSettings,
  listLocalModelRows,
  listVocabulary,
  normalizeMisheardList,
  saveSpeechSettings,
  suggestWorkspaceTerms,
  touchLocalModelUsed,
  updateVocabularyEntry,
  upsertLocalModelRow,
};
