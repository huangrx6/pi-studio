'use strict';

const {
  CONTROL_CHARACTER_PATTERN,
  EXTENSION_REFERENCE_PATTERN,
  PUBLISHER_KEY_ID_PATTERN,
  assertSafeExtensionId,
  distributionError,
  normalizeDateTime,
  normalizeHttpsMetadataUrl,
  normalizeMetadataText,
  normalizeSha256,
} = require('./distribution-validation.cjs');
const { DEFAULT_ARCHIVE_LIMITS } = require('./extension-archive.cjs');
const {
  compareSemver,
  isValidSemverRange,
  parseSemver,
  satisfiesSemver,
} = require('./extension-semver.cjs');
const { normalizePublicKey } = require('./extension-signature.cjs');
const path = require('node:path');

const REGISTRY_SCHEMA_VERSION = 1;
const REGISTRY_ROOT_KEYS = new Set([
  '$schema',
  'schemaVersion',
  'name',
  'updatedAt',
  'extensions',
]);
const EXTENSION_METADATA_KEYS = new Set([
  'id',
  'name',
  'publisher',
  'publisherKey',
  'publisherKeyId',
  'summary',
  'repository',
  'homepage',
  'icon',
  'keywords',
  'versions',
]);
const VERSION_METADATA_KEYS = new Set([
  'version',
  'piStudio',
  'download',
  'sha256',
  'size',
  'permissions',
  'requires',
  'publishedAt',
  'deprecated',
  'minimumPiStudio',
]);
const VALID_PERMISSIONS = new Set([
  'agent.tools',
  'agent.sections',
  'agent.hooks',
  'agent.tasks',
  'ui.commands',
  'ui.panels',
  'ui.settings',
  'ui.data',
  'provider.credentials',
  'network',
]);

function parseChecksumFile(content, filename) {
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (match && path.basename(match[2]) === path.basename(filename)) return match[1].toLowerCase();
  }
  return undefined;
}

function validateRegistry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw distributionError('INVALID_REGISTRY', 'registry 必须是对象');
  }
  for (const key of Object.keys(raw)) {
    if (!REGISTRY_ROOT_KEYS.has(key)) {
      throw distributionError('INVALID_REGISTRY', `registry 包含未知字段：${key}`);
    }
  }
  if (raw.schemaVersion !== REGISTRY_SCHEMA_VERSION) {
    throw distributionError('INVALID_REGISTRY', `不支持的 registry schemaVersion：${raw.schemaVersion}`);
  }
  if (!Array.isArray(raw.extensions)) throw distributionError('INVALID_REGISTRY', 'registry.extensions 必须是数组');
  if (raw.extensions.length > 5_000) {
    throw distributionError('INVALID_REGISTRY', 'registry.extensions 最多允许 5000 项');
  }
  if (
    raw.$schema !== undefined
    && (
      typeof raw.$schema !== 'string'
      || !raw.$schema
      || raw.$schema.length > 2_000
      || CONTROL_CHARACTER_PATTERN.test(raw.$schema)
    )
  ) {
    throw distributionError('INVALID_REGISTRY', 'registry.$schema 必须是有效字符串');
  }
  const registryName = raw.name === undefined
    ? undefined
    : normalizeMetadataText(raw.name, 'registry.name', 120);
  const updatedAt = normalizeDateTime(raw.updatedAt, 'registry.updatedAt');
  const ids = new Set();
  const extensions = raw.extensions.map((extension, extensionIndex) => {
    if (!extension || typeof extension !== 'object' || Array.isArray(extension)) {
      throw distributionError('INVALID_REGISTRY', `extensions[${extensionIndex}] 必须是对象`);
    }
    assertSafeExtensionId(extension.id);
    if (ids.has(extension.id)) throw distributionError('INVALID_REGISTRY', `registry 扩展 ID 重复：${extension.id}`);
    ids.add(extension.id);
    if (
      !Array.isArray(extension.versions)
      || extension.versions.length === 0
      || extension.versions.length > 1_000
    ) {
      throw distributionError('INVALID_REGISTRY', `${extension.id} 缺少 versions`);
    }
    if (typeof extension.publisher !== 'string' || !extension.publisher.trim()) {
      throw distributionError('INVALID_REGISTRY', `${extension.id} 缺少 publisher`);
    }
    for (const key of Object.keys(extension)) {
      if (!EXTENSION_METADATA_KEYS.has(key)) {
        throw distributionError('INVALID_REGISTRY', `${extension.id} 包含未知字段：${key}`);
      }
    }
    const name = normalizeMetadataText(extension.name, `${extension.id}.name`, 120, true);
    const publisher = normalizeMetadataText(
      extension.publisher,
      `${extension.id}.publisher`,
      80,
      true,
    );
    let publisherKey;
    let publisherKeyId;
    if (extension.publisherKey !== undefined) {
      try {
        const key = normalizePublicKey(extension.publisherKey);
        publisherKey = key.base64;
        publisherKeyId = key.keyId;
      } catch (error) {
        throw distributionError(
          'INVALID_REGISTRY',
          `${extension.id}.publisherKey 无效：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (extension.publisherKeyId !== undefined) {
      if (
        typeof extension.publisherKeyId !== 'string'
        || !PUBLISHER_KEY_ID_PATTERN.test(extension.publisherKeyId)
      ) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}.publisherKeyId 无效`);
      }
      if (!publisherKeyId || publisherKeyId !== extension.publisherKeyId) {
        throw distributionError(
          'INVALID_REGISTRY',
          `${extension.id}.publisherKeyId 与 publisherKey 不一致`,
        );
      }
    }
    const keywords = extension.keywords === undefined ? undefined : extension.keywords;
    if (
      keywords !== undefined
      && (
        !Array.isArray(keywords)
        || keywords.length > 12
        || keywords.some((keyword) => (
          typeof keyword !== 'string'
          || keyword.length < 1
          || keyword.length > 32
          || CONTROL_CHARACTER_PATTERN.test(keyword)
        ))
        || new Set(keywords).size !== keywords.length
      )
    ) {
      throw distributionError('INVALID_REGISTRY', `${extension.id}.keywords 无效`);
    }
    const seenVersions = new Set();
    const versions = extension.versions.map((entry, versionIndex) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}.versions[${versionIndex}] 必须是对象`);
      }
      for (const key of Object.keys(entry)) {
        if (!VERSION_METADATA_KEYS.has(key)) {
          throw distributionError(
            'INVALID_REGISTRY',
            `${extension.id}.versions[${versionIndex}] 包含未知字段：${key}`,
          );
        }
      }
      let version;
      try {
        version = parseSemver(entry.version).raw;
      } catch (error) {
        throw distributionError('INVALID_REGISTRY', `${extension.id} 包含无效版本：${error instanceof Error ? error.message : String(error)}`);
      }
      if (!isValidSemverRange(entry.piStudio)) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 的 piStudio 范围无效`);
      }
      let download;
      try {
        download = new URL(entry.download);
      } catch {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 的 download 不是 URL`);
      }
      if (download.protocol !== 'https:' || download.username || download.password) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 的 download 必须是 HTTPS URL`);
      }
      if (seenVersions.has(version)) {
        throw distributionError('INVALID_REGISTRY', `${extension.id} 版本重复：${version}`);
      }
      seenVersions.add(version);
      if (
        entry.size !== undefined
        && (
          !Number.isSafeInteger(entry.size)
          || entry.size < 1
          || entry.size > DEFAULT_ARCHIVE_LIMITS.maxArchiveBytes
        )
      ) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 的 size 无效`);
      }
      if (entry.deprecated !== undefined && typeof entry.deprecated !== 'boolean') {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 的 deprecated 必须是布尔值`);
      }
      const permissions = entry.permissions === undefined ? [] : entry.permissions;
      if (!Array.isArray(permissions) || permissions.some((permission) => !VALID_PERMISSIONS.has(permission))) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 包含无效 permissions`);
      }
      const requires = entry.requires === undefined ? [] : entry.requires;
      if (!Array.isArray(requires) || requires.some((requirement) => !EXTENSION_REFERENCE_PATTERN.test(requirement))) {
        throw distributionError('INVALID_REGISTRY', `${extension.id}@${version} 包含无效 requires`);
      }
      const publishedAt = normalizeDateTime(
        entry.publishedAt,
        `${extension.id}@${version} publishedAt`,
      );
      let minimumPiStudio;
      if (entry.minimumPiStudio !== undefined) {
        try {
          minimumPiStudio = parseSemver(entry.minimumPiStudio).raw;
        } catch {
          throw distributionError(
            'INVALID_REGISTRY',
            `${extension.id}@${version} 的 minimumPiStudio 必须是有效版本`,
          );
        }
      }
      return {
        version,
        piStudio: entry.piStudio || '*',
        download: download.toString(),
        sha256: normalizeSha256(entry.sha256, `${extension.id}@${version} sha256`),
        ...(entry.size !== undefined ? { size: entry.size } : {}),
        permissions: [...new Set(permissions)],
        requires: [...new Set(requires)],
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        ...(entry.deprecated !== undefined ? { deprecated: entry.deprecated } : {}),
        ...(entry.minimumPiStudio !== undefined
          ? { minimumPiStudio }
          : {}),
      };
    });
    return {
      id: extension.id,
      name,
      publisher,
      ...(extension.summary !== undefined
        ? { summary: normalizeMetadataText(extension.summary, `${extension.id}.summary`, 1_200) }
        : {}),
      ...(extension.repository !== undefined
        ? { repository: normalizeHttpsMetadataUrl(extension.repository, `${extension.id}.repository`) }
        : {}),
      ...(extension.homepage !== undefined
        ? { homepage: normalizeHttpsMetadataUrl(extension.homepage, `${extension.id}.homepage`) }
        : {}),
      ...(extension.icon !== undefined
        ? { icon: normalizeHttpsMetadataUrl(extension.icon, `${extension.id}.icon`) }
        : {}),
      ...(keywords !== undefined ? { keywords: [...keywords] } : {}),
      ...(publisherKey ? { publisherKey, publisherKeyId } : {}),
      versions,
    };
  });
  return {
    ...(raw.$schema !== undefined ? { $schema: raw.$schema } : {}),
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    ...(registryName !== undefined ? { name: registryName } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    extensions,
  };
}

function selectRegistryVersion(registry, extensionId, requestedVersion, appVersion, options = {}) {
  const extension = registry.extensions.find((item) => item.id === extensionId);
  if (!extension) throw distributionError('REGISTRY_NOT_FOUND', `registry 中没有扩展：${extensionId}`);
  if (requestedVersion) {
    const entry = extension.versions.find((item) => item.version === requestedVersion);
    if (!entry) throw distributionError('REGISTRY_VERSION_NOT_FOUND', `registry 中没有 ${extensionId}@${requestedVersion}`);
    if (!satisfiesSemver(appVersion, entry.piStudio)) {
      throw distributionError(
        'INCOMPATIBLE_PI_STUDIO',
        `${extensionId}@${requestedVersion} 要求 Pi Studio ${entry.piStudio}，当前为 ${appVersion}`,
      );
    }
    return entry;
  }
  const candidates = extension.versions
    .filter((entry) => !entry.deprecated && satisfiesSemver(appVersion, entry.piStudio))
    .filter((entry) => options.allowPrerelease || parseSemver(entry.version).prerelease.length === 0)
    .sort((left, right) => compareSemver(right.version, left.version));
  if (candidates.length === 0) {
    throw distributionError('NO_COMPATIBLE_VERSION', `没有兼容 Pi Studio ${appVersion} 的 ${extensionId} 版本`);
  }
  return candidates[0];
}

module.exports = {
  EXTENSION_METADATA_KEYS,
  REGISTRY_SCHEMA_VERSION,
  VERSION_METADATA_KEYS,
  parseChecksumFile,
  selectRegistryVersion,
  validateRegistry,
};
