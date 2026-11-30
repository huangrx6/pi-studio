/**
 * 读取工作区中可供终端一键运行的项目脚本（package.json scripts / Makefile targets）。
 * 只读解析文本，不执行任何外部命令，返回 JSON 安全的轻量列表。
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_SCRIPTS = 40;

function detectPackageManager(cwd, pkg) {
  const declared = typeof pkg?.packageManager === 'string' ? pkg.packageManager.trim() : '';
  if (declared.startsWith('pnpm@')) return 'pnpm';
  if (declared.startsWith('yarn@')) return 'yarn';
  if (declared.startsWith('bun@')) return 'bun';
  if (declared.startsWith('npm@')) return 'npm';
  if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(cwd, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(cwd, 'bun.lockb')) || fs.existsSync(path.join(cwd, 'bun.lock'))) return 'bun';
  return 'npm';
}

function packageRunCommand(manager, scriptName) {
  const safe = /^[A-Za-z0-9:._-]+$/.test(scriptName)
    ? scriptName
    : `'${scriptName.replaceAll("'", "'\\''")}'`;
  if (manager === 'yarn') return `yarn ${safe}`;
  if (manager === 'bun') return `bun run ${safe}`;
  if (manager === 'pnpm') return `pnpm run ${safe}`;
  return `npm run ${safe}`;
}

function readPackageScripts(cwd) {
  const pkgPath = path.join(cwd, 'package.json');
  try {
    const stat = fs.statSync(pkgPath);
    if (!stat.isFile() || stat.size > 512 * 1024) return { packageManager: null, scripts: [] };
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (!pkg || typeof pkg.scripts !== 'object' || Array.isArray(pkg.scripts)) {
      return { packageManager: null, scripts: [] };
    }
    const packageManager = detectPackageManager(cwd, pkg);
    const scripts = [];
    for (const [name, body] of Object.entries(pkg.scripts)) {
      if (typeof body !== 'string' || !name.trim()) continue;
      scripts.push({
        name: name.trim(),
        command: packageRunCommand(packageManager, name.trim()),
        detail: body.trim().slice(0, 140),
        source: 'package.json',
      });
      if (scripts.length >= MAX_SCRIPTS) break;
    }
    return { packageManager, scripts };
  } catch {
    return { packageManager: null, scripts: [] };
  }
}

function readMakefileTargets(cwd, limit) {
  if (limit <= 0) return [];
  const makefile = ['Makefile', 'GNUmakefile', 'makefile']
    .map((name) => path.join(cwd, name))
    .find((candidate) => {
      try {
        const stat = fs.statSync(candidate);
        return stat.isFile() && stat.size <= 256 * 1024;
      } catch {
        return false;
      }
    });
  if (!makefile) return [];
  try {
    const content = fs.readFileSync(makefile, 'utf8');
    const seen = new Set();
    const targets = [];
    for (const line of content.split(/\r?\n/)) {
      const match = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,63})\s*:(?!=)/.exec(line);
      if (!match) continue;
      const name = match[1];
      if (name.startsWith('.') || seen.has(name)) continue;
      seen.add(name);
      targets.push({
        name,
        command: `make ${name}`,
        detail: path.basename(makefile),
        source: 'Makefile',
      });
      if (targets.length >= limit) break;
    }
    return targets;
  } catch {
    return [];
  }
}

function readWorkspaceScripts(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) {
    return { cwd: '', packageManager: null, scripts: [] };
  }
  const resolved = path.resolve(cwd);
  try {
    if (!fs.statSync(resolved).isDirectory()) {
      return { cwd: resolved, packageManager: null, scripts: [] };
    }
  } catch {
    return { cwd: resolved, packageManager: null, scripts: [] };
  }
  const pkg = readPackageScripts(resolved);
  const makeTargets = readMakefileTargets(resolved, MAX_SCRIPTS - pkg.scripts.length);
  return {
    cwd: resolved,
    packageManager: pkg.packageManager,
    scripts: [...pkg.scripts, ...makeTargets],
  };
}

module.exports = {
  readWorkspaceScripts,
};
