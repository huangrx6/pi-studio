#!/usr/bin/env node
/**
 * Sync non-conversation Studio configuration (models, credentials, secrets,
 * MCP servers, skills, plugins, extensions, and settings) from ~/.weave
 * into ~/.weave-dev for local development testing.
 *
 * - Read-only on ~/.weave (never modifies production data).
 * - Creates a timestamped backup of ~/.weave-dev/weave.sqlite first.
 * - Rewrites managed ~/.weave/ paths to ~/.weave-dev/ and copies
 *   managed skills/plugins/extensions directories so dev stays isolated.
 * - Never logs or decrypts credential / secret values.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const home = os.homedir();
const prodRoot = path.resolve(process.env.PI_STUDIO_PROD_DATA || path.join(home, '.weave'));
const devRoot = path.resolve(process.env.PI_STUDIO_DEV_DATA || path.join(home, '.weave-dev'));

const prodDbPath = path.join(prodRoot, 'weave.sqlite');
const devDbPath = path.join(devRoot, 'weave.sqlite');

if (!fs.existsSync(prodDbPath)) {
  console.error(`未找到正式环境数据库：${prodDbPath}`);
  process.exit(1);
}
if (!fs.existsSync(devDbPath)) {
  console.error(`未找到开发环境数据库：${devDbPath}（请先启动一次开发模式初始化数据库）`);
  process.exit(1);
}

// 1. Backup existing dev DB before mutating
const backupDir = path.join(devRoot, 'backups', 'dev-sync');
fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupPath = path.join(backupDir, `weave.pre-sync-${stamp}.sqlite`);
fs.copyFileSync(devDbPath, backupPath);
for (const suf of ['-wal', '-shm']) {
  if (fs.existsSync(devDbPath + suf)) fs.copyFileSync(devDbPath + suf, backupPath + suf);
}

function rewriteManagedPath(value) {
  if (typeof value !== 'string') return value;
  if (!value.includes(prodRoot)) return value;
  return value.split(prodRoot).join(devRoot);
}

function rewriteJsonTreePaths(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteJsonTreePaths(full);
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      try {
        const raw = fs.readFileSync(full, 'utf8');
        if (raw.includes(prodRoot)) {
          fs.writeFileSync(full, rewriteManagedPath(raw), 'utf8');
        }
      } catch {
        // Ignore unreadable state files.
      }
    }
  }
}

// 2. Copy managed resource directories (skills / plugins / extensions / extension state) so dev stays isolated
const copiedDirs = [];
for (const relDir of [
  'skills',
  'plugins',
  'extensions',
  path.join('data', 'extension-state'),
  path.join('data', 'extension-data'),
  path.join('data', 'plugin-data'),
]) {
  const src = path.join(prodRoot, relDir);
  const dst = path.join(devRoot, relDir);
  if (!fs.existsSync(src)) continue;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, force: true });
  if (relDir === path.join('data', 'extension-state')) {
    rewriteJsonTreePaths(dst);
  }
  copiedDirs.push(relDir);
}

const SKIP_SETTINGS_KEYS = new Set([
  'studio.window.bounds',
  'studio.sidebar.expanded',
  'studio.app.logging',
]);

const SYNC_TABLES = [
  'weave_model_providers',
  'weave_model_catalog',
  'weave_credentials',
  'weave_secret_values',
  'weave_mcp_servers',
  'weave_mcp_oauth_states',
  'weave_skill_sources',
  'weave_skill_installations',
  'weave_plugins',
  'weave_extensions',
  'weave_extension_trust',
  'weave_settings',
];

const prodDb = new DatabaseSync(prodDbPath, { readOnly: true });
const devDb = new DatabaseSync(devDbPath);
devDb.exec('PRAGMA busy_timeout = 5000');

const summary = {};
try {
  devDb.exec('BEGIN IMMEDIATE');
  for (const table of SYNC_TABLES) {
    const prodCols = prodDb.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
    const devCols = new Set(devDb.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name));
    const sharedCols = prodCols.filter((c) => devCols.has(c));
    if (sharedCols.length === 0) continue;

    const selectSql = `SELECT ${sharedCols.map((c) => `"${c}"`).join(', ')} FROM "${table}"`;
    const rows = prodDb.prepare(selectSql).all();
    const placeholders = sharedCols.map(() => '?').join(', ');
    const upsertSql = `INSERT OR REPLACE INTO "${table}" (${sharedCols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders})`;
    const insertStmt = devDb.prepare(upsertSql);

    let count = 0;
    for (const row of rows) {
      if (table === 'weave_settings' && SKIP_SETTINGS_KEYS.has(row.key)) continue;
      // Preserve built-in extension rows already initialized for dev repo paths
      if (table === 'weave_extensions' && row.scope === 'builtin') continue;
      const values = sharedCols.map((col) => {
        const val = row[col];
        // Never touch encrypted blobs; rewrite managed paths only on resource tables
        if (table === 'weave_credentials' || table === 'weave_secret_values' || table === 'weave_mcp_oauth_states') {
          return val;
        }
        return rewriteManagedPath(val);
      });
      insertStmt.run(...values);
      count += 1;
    }
    summary[table] = count;
  }
  devDb.exec('COMMIT');
} catch (error) {
  try { devDb.exec('ROLLBACK'); } catch { /* ignore */ }
  throw error;
} finally {
  prodDb.close();
  devDb.close();
}

console.log('已备份开发库到:', backupPath);
if (copiedDirs.length) console.log('已同步托管目录:', copiedDirs.join(', '));
console.log('已同步配置表记录数:');
for (const [table, count] of Object.entries(summary)) {
  if (count > 0) console.log(`  - ${table}: ${count}`);
}
