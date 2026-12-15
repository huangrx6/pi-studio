/**
 * 导入一致性检查。
 *
 * 重构主进程时最容易犯的错误，是把某个函数从错误的模块里解构出来，
 * 这种错误只有运行到对应 IPC 才会暴露。这里从 Electron 的真实入口递归
 * 收集可达模块，再核对 `const { a, b } = require('./x.cjs')` 的导出名。
 * 不被入口引用的旧实现不会继续出现在测试图里。
 *
 * 只检查本地相对路径模块；目标模块如果依赖 electron（非纯模块）就跳过，
 * 因此不需要启动 Electron、也不读取用户配置。
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');
const ELECTRON_DIR = path.join(ROOT, 'electron/main');
// 名称部分不允许出现 } ; =，避免跨语句匹配到下一个 require。
const REQUIRE_PATTERN = /const\s*\{([^};=]*)\}\s*=\s*require\(\s*(['"])(\.[^'"]+)\2\s*\)/g;
const ANY_LOCAL_REQUIRE_PATTERN = /require\(\s*(['"])(\.[^'"]+)\1\s*\)/g;
const SOURCE_EXTENSIONS = new Set(['.cjs', '.mjs', '.js']);

/** 从一个文件的源码里取出所有解构导入：[{ file, target, names }]。 */
function collectImports(file) {
  const source = fs.readFileSync(file, 'utf8');
  const imports = [];
  for (const match of source.matchAll(REQUIRE_PATTERN)) {
    const names = match[1]
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => part.split(':')[0].trim());
    imports.push({ file, target: path.resolve(path.dirname(file), match[3]), names });
  }
  return imports;
}

function resolveLocal(fromFile, request) {
  const target = path.resolve(path.dirname(fromFile), request);
  for (const candidate of [
    target,
    `${target}.cjs`,
    `${target}.mjs`,
    `${target}.js`,
    path.join(target, 'index.cjs'),
  ]) {
    try {
      if (fs.statSync(candidate).isFile() && SOURCE_EXTENSIONS.has(path.extname(candidate))) {
        return candidate;
      }
    } catch {
      // Try the next supported extension.
    }
  }
  return undefined;
}

function reachableSources(entries) {
  const visited = new Set();
  const pending = [...entries];
  while (pending.length > 0) {
    const file = pending.pop();
    if (!file || visited.has(file)) continue;
    visited.add(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(ANY_LOCAL_REQUIRE_PATTERN)) {
      const target = resolveLocal(file, match[2]);
      if (target) pending.push(target);
    }
  }
  return [...visited];
}

function electronSources() {
  const pending = [ELECTRON_DIR];
  const sources = [];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(target);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        sources.push(target);
      }
    }
  }
  return sources;
}

/** 尝试加载目标模块；依赖 Electron 或缺失的模块返回 undefined（跳过）。 */
function loadModule(target) {
  for (const candidate of [target, `${target}.cjs`, `${target}.mjs`, path.join(target, 'index.cjs')]) {
    try {
      if (fs.statSync(candidate).isFile()) return require(candidate);
    } catch {
      // 继续尝试下一个候选路径
    }
  }
  return undefined;
}

test('local destructured imports point at real exports', () => {
  // Keep this entry list aligned with package.json main and contextBridge roots.
  // ipc/index is included so a domain file accidentally no longer required by
  // main still fails loudly during the refactor.
  const entries = [
    path.join(ELECTRON_DIR, 'index.cjs'),
    path.join(ELECTRON_DIR, '../preload/index.cjs'),
    path.join(ELECTRON_DIR, 'ipc', 'index.cjs'),
  ];
  const sources = reachableSources(entries);
  const imports = sources.flatMap(collectImports);
  assert.ok(imports.length > 0, 'expected to find local imports in electron/main/');

  const checked = [];
  for (const { file, target, names } of imports) {
    let exported;
    try {
      exported = loadModule(target);
    } catch {
      // 目标模块依赖 Electron / 原生模块：跳过（例如 core/state.cjs）
      continue;
    }
    if (!exported) continue;
    const relative = path.relative(ROOT, file);
    for (const name of names) {
      assert.ok(name in exported, `${relative}: '${name}' is not exported by ${path.relative(ROOT, target)}`);
    }
    checked.push(relative);
  }

  assert.ok(checked.length > 0, 'expected at least one import to be verifiable');
  // 防止正则或目录扫描失效后测试变成空跑。
  assert.ok(checked.some((file) => file.endsWith(path.join('runtime', 'conversations.cjs'))));
});

test('capability internals are imported only through their public index', () => {
  const violations = [];
  let checked = 0;

  // Built-in capability roots (each owns manifest.cjs / extension.cjs behind index.cjs).
  const capabilityRoots = [
    'domains/browser',
    'domains/desktop-control',
    'domains/harness',
    'domains/permissions',
    'domains/skills',
    'domains/subagents',
    'domains/tools',
    'domains/usage',
    'domains/coding/coding-tools',
    'domains/coding/filesystem',
    'domains/coding/image-fit',
    'domains/coding/long-task',
    'domains/coding/request-trace',
    'domains/coding/todo',
    'domains/coding/workbench',
  ];

  const capabilityRootFor = (relPosix) => capabilityRoots.find(
    (root) => relPosix === root || relPosix.startsWith(`${root}/`),
  );

  const PRIVATE_CAPABILITY_FILES = new Set(['manifest.cjs', 'extension.cjs']);

  for (const file of electronSources()) {
    const source = fs.readFileSync(file, 'utf8');
    const sourceRel = path.relative(ELECTRON_DIR, file).split(path.sep).join('/');
    const sourceRoot = capabilityRootFor(sourceRel);

    for (const match of source.matchAll(ANY_LOCAL_REQUIRE_PATTERN)) {
      const resolved = resolveLocal(file, match[2]);
      if (!resolved) continue;
      const targetRel = path.relative(ELECTRON_DIR, resolved).split(path.sep).join('/');
      const targetRoot = capabilityRootFor(targetRel);
      if (!targetRoot) continue;

      const subPath = targetRel.slice(targetRoot.length + 1);
      if (subPath === 'index.cjs') {
        checked += 1;
        continue;
      }
      if (sourceRoot !== targetRoot && PRIVATE_CAPABILITY_FILES.has(subPath)) {
        violations.push(
          `${path.relative(ROOT, file)} -> ${path.relative(ROOT, resolved)}`,
        );
      }
    }
  }

  assert.ok(checked > 0, 'expected capability imports in electron/main/');
  assert.deepEqual(
    violations,
    [],
    `capability internals must be accessed through index.cjs:\n${violations.join('\n')}`,
  );
});

test('core stays independent and business imports go through the target domain index.cjs', () => {
  const violations = [];
  let checked = 0;

  for (const file of electronSources()) {
    const sourceRel = path.relative(ELECTRON_DIR, file).split(path.sep).join('/');
    // ipc/index.cjs 负责组装各领域注册器，其余 IPC 处理器使用公共入口。
    if (sourceRel === 'ipc/index.cjs' || !/^(domains|core|services|runtime|ipc)\//.test(sourceRel)) continue;
    const sourceDomain = sourceRel.startsWith('domains/') ? sourceRel.split('/')[1] : null;
    const source = fs.readFileSync(file, 'utf8');

    for (const match of source.matchAll(ANY_LOCAL_REQUIRE_PATTERN)) {
      const resolved = resolveLocal(file, match[2]);
      if (!resolved) continue;
      const targetRel = path.relative(ELECTRON_DIR, resolved).split(path.sep).join('/');
      if (sourceRel.startsWith('core/') && !targetRel.startsWith('core/')) {
        violations.push(`${sourceRel} -> ${targetRel} (core must not depend on application layers)`);
        continue;
      }
      if (!targetRel.startsWith('domains/')) continue;
      const parts = targetRel.split('/');
      const targetDomain = parts[1];
      if (targetDomain === sourceDomain) continue;

      const isDomainIndex = parts.length === 3 && parts[2] === 'index.cjs';
      const isCodingCapabilityIndex = targetDomain === 'coding' && parts.length === 4 && parts[3] === 'index.cjs';
      if (isDomainIndex || isCodingCapabilityIndex) {
        checked += 1;
        continue;
      }
      violations.push(
        `${path.relative(ROOT, file)} -> ${path.relative(ROOT, resolved)}`,
      );
    }
  }

  assert.ok(checked > 0, 'expected cross-domain imports through index.cjs');
  assert.deepEqual(
    violations,
    [],
    `cross-domain imports must use the target domain index.cjs facade:\n${violations.join('\n')}`,
  );
});
