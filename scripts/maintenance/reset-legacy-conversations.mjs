#!/usr/bin/env node
/**
 * Pi Studio Spatial v3 — 一次性清理旧版独立对话与 ~/.weave 遗留缓存脚本
 *
 * 默认以 --dry-run 模式运行，仅打印将清理的表行数和目录体积；
 * 显式传入 --execute 后先自动备份 SQLite，再执行清理。
 *
 * 严格保留：
 * - credentials（安全存储凭据）
 * - model_providers / model_catalog / settings（模型配置与通用设置）
 * - team_bots / team_bot_templates（Bot 预设与模板）
 * - workspaces（项目文件夹列表）
 * - mcp_servers / skills / plugins / remote_hosts / plans（全部能力与基础设施）
 *
 * 用法：
 *   node scripts/maintenance/reset-legacy-conversations.mjs --dry-run
 *   node scripts/maintenance/reset-legacy-conversations.mjs --dev --dry-run
 *   node scripts/maintenance/reset-legacy-conversations.mjs --execute
 *   node scripts/maintenance/reset-legacy-conversations.mjs --data-dir /path/to/dir --execute
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function parseArgs(argv) {
  let execute = false;
  let dev = false;
  let dataDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--execute') execute = true;
    else if (arg === '--dry-run') execute = false;
    else if (arg === '--dev') dev = true;
    else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = path.resolve(argv[i + 1]);
      i += 1;
    }
  }
  if (!dataDir) {
    dataDir = path.join(os.homedir(), dev ? '.weave-dev' : '.weave');
  }
  return { execute, dataDir };
}

function directoryBytes(target) {
  let total = 0;
  if (!fs.existsSync(target)) return 0;
  const stat = fs.lstatSync(target);
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) total += directoryBytes(full);
    else if (entry.isFile()) {
      try { total += fs.statSync(full).size; } catch { /* ignore */ }
    }
  }
  return total;
}

function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function tableExists(db, name) {
  const row = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  return Boolean(row);
}

function safeCount(db, tableName, where = '') {
  if (!tableExists(db, tableName)) return 0;
  const row = db.prepare(`SELECT COUNT(*) AS c FROM ${tableName} ${where}`).get();
  return Number(row?.c || 0);
}

const { execute, dataDir } = parseArgs(process.argv.slice(2));
const dbPath = path.join(dataDir, 'weave.sqlite');

console.log(`[reset-legacy-conversations] mode=${execute ? 'EXECUTE' : 'DRY-RUN'} dataDir=${dataDir}`);

if (!fs.existsSync(dataDir)) {
  console.log('数据目录不存在，无需清理。');
  process.exit(0);
}

const LEGACY_CACHE_DIRS = ['durable', 'runtime-tmp', 'attachments', 'tmp'];
const dirReport = LEGACY_CACHE_DIRS.map((rel) => {
  const full = path.join(dataDir, rel);
  return { rel, full, exists: fs.existsSync(full), bytes: directoryBytes(full) };
});

for (const item of dirReport) {
  if (item.exists) {
    console.log(`  [dir] ${item.rel}: ${formatMb(item.bytes)}`);
  }
}

const LEGACY_TABLES = [
  { name: 'weave_conversations', where: '' },
  { name: 'conversation_todos', where: '' },
  { name: 'weave_conversation_metric_requests', where: '' },
  { name: 'weave_conversation_metric_ledger', where: '' },
  { name: 'weave_conversation_file_cleanup', where: '' },
  { name: 'weave_session_layouts', where: "WHERE owner LIKE 'conv:%' OR owner LIKE 'room:%'" },
];

if (fs.existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath, { readOnly: !execute });
  try {
    console.log(`  [sqlite] ${dbPath}`);
    for (const item of LEGACY_TABLES) {
      const count = safeCount(db, item.name, item.where);
      console.log(`    - ${item.name}${item.where ? ' (filtered)' : ''}: ${count} rows`);
    }

    if (execute) {
      const backupDir = path.join(dataDir, 'backups', 'sqlite');
      fs.mkdirSync(backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupFile = path.join(backupDir, `weave.sqlite.pre-spatial-reset-${stamp}.sqlite`);
      db.prepare('VACUUM INTO ?').run(backupFile);
      console.log(`  [backup] 已创建 SQLite 快照：${backupFile}`);

      db.exec('BEGIN IMMEDIATE');
      try {
        for (const item of LEGACY_TABLES) {
          if (!tableExists(db, item.name)) continue;
          db.exec(`DELETE FROM ${item.name} ${item.where}`);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      db.exec('VACUUM');
      console.log('  [sqlite] 旧对话表记录已清空并完成 VACUUM。');
    }
  } finally {
    db.close();
  }
} else {
  console.log('  [sqlite] weave.sqlite 不存在，跳过数据库清理。');
}

if (execute) {
  for (const item of dirReport) {
    if (!item.exists) continue;
    fs.rmSync(item.full, { recursive: true, force: true });
    console.log(`  [dir] 已清理 ${item.rel}`);
  }
  console.log('清理完成。凭据、模型配置、Bot 预设、工作区、插件、MCP、Skills、远程主机均已完整保留。');
} else {
  console.log('Dry-run 结束。如需实际执行，请附加 --execute 参数。');
}
