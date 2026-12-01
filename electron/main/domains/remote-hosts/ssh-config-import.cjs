/**
 * Read-only parser for ~/.ssh/config (macOS / Linux / Windows).
 *
 * Strictly read-only: never writes back or alters the user's SSH config file.
 * Explicitly warns and skips `Include` and `Match` blocks instead of silently
 * swallowing them, and flags `ProxyJump` / `ProxyCommand` entries for Phase 1.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function expandHome(rawPath, homeDir = os.homedir()) {
  if (!rawPath) return '';
  if (rawPath === '~') return homeDir;
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

function unquote(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function stripInlineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) return line.slice(0, i);
  }
  return line;
}

function parseDirective(line) {
  const clean = stripInlineComment(line).trim();
  if (!clean) return null;
  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s*=\s*|\s+)(.+)$/.exec(clean);
  if (!match) return null;
  return {
    key: match[1].toLowerCase(),
    value: match[2].trim(),
  };
}

function isWildcardPattern(pattern) {
  return /[*?!]/.test(pattern);
}

function parseSshConfigText(text, { existingHosts = [], homeDir = os.homedir(), defaultUsername = '' } = {}) {
  const globalWarnings = [];
  const blocks = [];
  let current = null;
  let skippingMatch = false;

  const lines = String(text || '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const directive = parseDirective(lines[index]);
    if (!directive) continue;

    if (directive.key === 'include') {
      globalWarnings.push(`第 ${index + 1} 行：未自动读取外部引用配置「${directive.value}」（Include 规则，如需其中的服务器请手动添加）`);
      continue;
    }

    if (directive.key === 'match') {
      globalWarnings.push(`第 ${index + 1} 行：已跳过条件配置块「${directive.value}」（Match 规则不支持自动导入）`);
      current = null;
      skippingMatch = true;
      continue;
    }

    if (directive.key === 'host') {
      skippingMatch = false;
      const patterns = directive.value.split(/\s+/).map(unquote).filter(Boolean);
      const concrete = patterns.filter((p) => !isWildcardPattern(p));
      if (concrete.length === 0) {
        current = null;
        continue;
      }
      current = {
        aliases: concrete,
        hostName: '',
        port: 22,
        user: '',
        identityFile: '',
        warnings: [],
      };
      blocks.push(current);
      continue;
    }

    if (skippingMatch || !current) continue;

    if (directive.key === 'hostname' && !current.hostName) {
      current.hostName = unquote(directive.value);
    } else if (directive.key === 'port') {
      const parsed = Number(unquote(directive.value));
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) current.port = parsed;
    } else if (directive.key === 'user' && !current.user) {
      current.user = unquote(directive.value);
    } else if (directive.key === 'identityfile' && !current.identityFile) {
      current.identityFile = expandHome(unquote(directive.value), homeDir);
    } else if (directive.key === 'proxyjump') {
      current.warnings.push(`该项配置了中转服务器（ProxyJump：${directive.value}），导入后请在编辑主机中手动选择对应的中转服务器`);
    } else if (directive.key === 'proxycommand') {
      current.warnings.push('该项使用了自定义代理命令（ProxyCommand），当前暂不支持自动代理，建议改为直连或中转服务器');
    }
  }

  const fallbackUser = defaultUsername || (() => {
    try { return os.userInfo().username || 'root'; } catch { return 'root'; }
  })();

  const existingByEndpoint = new Map();
  for (const item of existingHosts) {
    const key = `${String(item.host || '').toLowerCase()}:${Number(item.port || 22)}:${String(item.username || '')}`;
    if (!existingByEndpoint.has(key)) existingByEndpoint.set(key, item);
  }

  const candidates = [];
  const seenAliases = new Set();
  for (const block of blocks) {
    for (const alias of block.aliases) {
      if (seenAliases.has(alias)) continue;
      seenAliases.add(alias);
      const host = block.hostName || alias;
      const username = block.user || fallbackUser;
      const key = `${host.toLowerCase()}:${block.port}:${username}`;
      const dup = existingByEndpoint.get(key);
      candidates.push({
        alias,
        host,
        port: block.port,
        username,
        privateKeyPath: block.identityFile,
        authMethod: block.identityFile ? 'key-file' : 'agent',
        ...(dup ? { duplicateOfId: dup.id, duplicateOfName: dup.name } : {}),
        warnings: [...block.warnings],
      });
    }
  }

  return {
    candidates,
    warnings: globalWarnings,
  };
}

function previewSshConfigImport({ configPath, existingHosts = [], homeDir = os.homedir() } = {}) {
  const target = configPath || path.join(homeDir, '.ssh', 'config');
  if (!fs.existsSync(target)) {
    return {
      configPath: target,
      exists: false,
      candidates: [],
      warnings: [],
    };
  }
  const text = fs.readFileSync(target, 'utf8');
  const parsed = parseSshConfigText(text, { existingHosts, homeDir });
  return {
    configPath: target,
    exists: true,
    candidates: parsed.candidates,
    warnings: parsed.warnings,
  };
}

module.exports = {
  expandHome,
  parseSshConfigText,
  previewSshConfigImport,
};
