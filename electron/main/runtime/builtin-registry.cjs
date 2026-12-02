const capabilityModules = Object.freeze([
  require('../domains/coding/coding-tools/index.cjs'),
  require('../domains/coding/filesystem/index.cjs'),
  require('../domains/coding/workbench/index.cjs'),
  require('../domains/browser/index.cjs'),
  require('../domains/desktop-control/index.cjs'),
  require('../domains/coding/todo/index.cjs'),
  require('../domains/coding/long-task/index.cjs'),
  require('../domains/harness/index.cjs'),
  require('../domains/tools/index.cjs'),
  require('../domains/skills/index.cjs'),
  require('../domains/coding/image-fit/index.cjs'),
  require('../domains/coding/request-trace/index.cjs'),
  require('../domains/permissions/index.cjs'),
  require('../domains/subagents/index.cjs'),
  require('../domains/team/index.cjs'),
  require('../domains/usage/index.cjs'),
  require('../domains/keep-awake/index.cjs'),
]);

const BUILTIN_MANIFESTS = Object.freeze(
  capabilityModules.flatMap((capability) => capability.manifests),
);

function assertRegistryIntegrity(manifests, extensions) {
  const manifestIds = manifests.map((manifest) => `builtin:${manifest.id}`);
  const knownIds = new Set(manifestIds);
  if (knownIds.size !== manifestIds.length) {
    throw new Error('内置能力注册表包含重复的 manifest ID');
  }
  if (extensions.size !== knownIds.size) {
    throw new Error('内置能力注册表生成的 extension 数量与 manifest 不一致');
  }

  const runtimeNames = new Set();
  for (const manifest of manifests) {
    const id = `builtin:${manifest.id}`;
    if (!extensions.has(id)) throw new Error(`内置能力缺少 extension：${id}`);
    const declaredNames = manifest.runtimeNames || [manifest.runtimeName];
    for (const name of declaredNames) {
      if (runtimeNames.has(name)) throw new Error(`内置能力包含重复 runtime：${name}`);
      runtimeNames.add(name);
    }
    for (const dependency of manifest.requires || []) {
      if (!knownIds.has(dependency)) {
        throw new Error(`${id} 依赖不存在的内置能力：${dependency}`);
      }
    }
  }
}

/**
 * Build the complete built-in extension map from explicit capability modules.
 * Static imports keep packaging, ordering, and dependency failures visible.
 */
function createStudioBuiltins(context) {
  const extensions = new Map();
  for (const capability of capabilityModules) {
    for (const [id, extension] of capability.create(context)) {
      if (extensions.has(id)) throw new Error(`内置能力重复注册：${id}`);
      extensions.set(id, extension);
    }
  }
  assertRegistryIntegrity(BUILTIN_MANIFESTS, extensions);
  return extensions;
}

module.exports = {
  BUILTIN_MANIFESTS,
  createStudioBuiltins,
};
