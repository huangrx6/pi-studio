'use strict';

const { DistributionSources } = require('./distribution-sources.cjs');
const {
  extensionDataDirectory,
  extensionStateDirectory,
  projectDataDirectoryName,
  quarantineDirectory,
} = require('../../core/studio-paths.cjs');
const {
  assertManagedPathInside,
  atomicWriteFile,
  atomicWriteJson,
  ensureContainedDirectory,
  ensurePrivateDirectory,
  fileSizeWithin,
  isPathInside,
  pathEndsWithSegments,
  pathExists,
  readJsonFile,
  recoverManagedExtensionPaths,
  removeDirectoryIfEmpty,
  removeManagedExtensionPaths,
  withInstallLock,
} = require('./distribution-files.cjs');
const {
  EXTENSION_METADATA_KEYS,
  REGISTRY_SCHEMA_VERSION,
  VERSION_METADATA_KEYS,
  parseChecksumFile,
  selectRegistryVersion,
  validateRegistry,
} = require('./distribution-registry.cjs');
const {
  ExtensionDistributionError,
  PUBLISHER_KEY_ID_PATTERN,
  SAFE_ID,
  assertSafeExtensionId,
  distributionError,
  normalizeSha256,
} = require('./distribution-validation.cjs');
const { DEFAULT_ARCHIVE_LIMITS, extractZipArchive, sha256 } = require('./extension-archive.cjs');
const { requireExtensionConsentAsync } = require('./extension-consent.cjs');
const { migrateExtensionDataV1 } = require('./extension-data-migration.cjs');
const {
  INTEGRITY_NAME,
  createExtensionPackage,
  integrityFromFiles,
  readIntegrity,
  validateExtensionDirectory,
  walkPackageFiles,
} = require('./extension-package.cjs');
const { compareSemver, parseSemver, satisfiesSemver } = require('./extension-semver.cjs');
const { verifyExtensionDirectory } = require('./extension-signature.cjs');
const { ExtensionTrustStore } = require('./extension-trust.cjs');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const INSTALL_STATE_VERSION = 1;
const UNINSTALL_JOURNAL_VERSION = 1;
const PREPARED_TTL_MS = 30 * 60 * 1_000;

class ExtensionDistributionService {
  constructor(options = {}) {
    if (typeof options.userDataPath !== 'string' || !options.userDataPath) {
      throw new Error('ExtensionDistributionService 需要 userDataPath');
    }
    this.userDataPath = path.resolve(options.userDataPath);
    ensurePrivateDirectory(this.userDataPath);
    this.userDataPath = fs.realpathSync(this.userDataPath);
    this.appVersion = options.appVersion || '0.0.0';
    parseSemver(this.appVersion);
    this.now = options.now || Date.now;
    this.maxHistory = Number.isSafeInteger(options.maxHistory) && options.maxHistory > 1
      ? Math.min(options.maxHistory, 128)
      : 32;
    this.normalizeManifest = options.normalizeManifest;
    this.recordExecutionTrust = options.recordExecutionTrust;
    this.dependencyResolver = options.dependencyResolver;
    this.isExtensionInstalled = typeof options.isExtensionInstalled === 'function'
      ? options.isExtensionInstalled
      : undefined;
    this.trustStore = options.trustStore || new ExtensionTrustStore({
      userDataPath: this.userDataPath,
    });
    this.limits = { ...DEFAULT_ARCHIVE_LIMITS, ...(options.limits || {}) };
    this.sources = new DistributionSources(options, this.appVersion, this.limits);
    this.prepared = new Map();
    this.claimedPrepared = new Set();
    this.quarantineRoot = quarantineDirectory('extensions', this.userDataPath);
    this.stateRoot = extensionStateDirectory(this.userDataPath);
    this.dataRoot = extensionDataDirectory(this.userDataPath);
    this.uninstallRecoveryErrors = [];
  }

  scopeKey(scope, cwd) {
    if (scope === 'user') return 'user';
    if (scope !== 'project') throw distributionError('INVALID_SCOPE', '扩展 scope 只能是 user 或 project');
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) {
      throw distributionError('INVALID_WORKSPACE', '项目扩展需要绝对 cwd');
    }
    const workspace = fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd);
    return `project-${sha256(Buffer.from(workspace)).slice(0, 24)}`;
  }

  installTarget(scopeValue, cwdValue) {
    const scope = scopeValue === undefined ? 'user' : scopeValue;
    if (scope === 'user') {
      return { scope: 'user', cwd: undefined };
    }
    if (scope !== 'project') {
      throw distributionError('INVALID_SCOPE', '扩展 scope 只能是 user 或 project');
    }
    if (typeof cwdValue !== 'string' || !path.isAbsolute(cwdValue)) {
      throw distributionError('INVALID_WORKSPACE', '项目扩展需要绝对 cwd');
    }
    if (!fs.existsSync(cwdValue)) {
      throw distributionError('INVALID_WORKSPACE', '项目工作区不存在');
    }
    return { scope, cwd: fs.realpathSync(cwdValue) };
  }

  codeRoot(scope, cwd) {
    if (scope === 'user') return path.join(this.userDataPath, 'extensions');
    if (scope !== 'project') throw distributionError('INVALID_SCOPE', '扩展 scope 只能是 user 或 project');
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) {
      throw distributionError('INVALID_WORKSPACE', '项目扩展需要绝对 cwd');
    }
    const workspace = fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd);
    return path.join(workspace, projectDataDirectoryName(), 'extensions');
  }

  stateDirectory(scope, cwd, create = false) {
    const directory = path.join(this.stateRoot, this.scopeKey(scope, cwd));
    if (create) return ensureContainedDirectory(directory, this.userDataPath);
    assertManagedPathInside(this.userDataPath, directory, '扩展状态目录');
    return directory;
  }

  stateFile(scope, cwd, id) {
    assertSafeExtensionId(id);
    const file = path.join(this.stateDirectory(scope, cwd, false), `${id}.json`);
    assertManagedPathInside(this.userDataPath, file, '扩展安装状态');
    return file;
  }

  dataDirectory(scope, cwd, id, create = true) {
    assertSafeExtensionId(id);
    const directory = path.join(this.dataRoot, this.scopeKey(scope, cwd), id);
    if (create) return ensureContainedDirectory(directory, this.userDataPath);
    assertManagedPathInside(this.userDataPath, directory, '扩展数据目录');
    return directory;
  }

  migrateUnmanagedData(id, scope, cwd, codeDirectory) {
    const legacy = path.join(codeDirectory, '.data');
    if (!fs.lstatSync(legacy, { throwIfNoEntry: false })) return;
    const root = this.codeRoot(scope, cwd);
    const source = path.join(root, path.basename(codeDirectory), '.data');
    const boundary = scope === 'project' ? fs.realpathSync(cwd) : this.userDataPath;
    assertManagedPathInside(boundary, source, '旧扩展数据目录');
    const destination = this.dataDirectory(scope, cwd, id, false);
    ensureContainedDirectory(path.dirname(destination), this.userDataPath);
    migrateExtensionDataV1(source, destination);
  }

  uninstallJournalRoot() {
    return ensureContainedDirectory(
      path.join(this.stateRoot, '.uninstall-journal'),
      this.userDataPath,
    );
  }

  readUninstallJournal(file) {
    const raw = readJsonFile(file, '扩展卸载恢复记录');
    if (!raw || raw.schemaVersion !== UNINSTALL_JOURNAL_VERSION) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '扩展卸载恢复记录版本无效');
    }
    if (
      typeof raw.stableId !== 'string'
      || !/^(?:user|project):[a-z0-9][a-z0-9._-]{1,63}$/.test(raw.stableId)
      || typeof raw.id !== 'string'
      || !SAFE_ID.test(raw.id)
      || typeof raw.durableCommit !== 'boolean'
      || !Number.isFinite(raw.createdAt)
      || raw.createdAt <= 0
    ) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '扩展卸载恢复记录内容无效');
    }
    const [scope, manifestId] = raw.stableId.split(':');
    if (
      raw.scope !== scope
      || raw.id !== manifestId
      || (scope === 'project' && (typeof raw.cwd !== 'string' || !path.isAbsolute(raw.cwd)))
    ) {
      throw distributionError('INVALID_UNINSTALL_JOURNAL', '扩展卸载恢复记录范围无效');
    }
    return raw;
  }

  recoverPendingUninstalls() {
    this.uninstallRecoveryErrors = [];
    const journalPath = path.join(this.stateRoot, '.uninstall-journal');
    if (!fs.existsSync(journalPath)) return [];
    let directory;
    let names;
    try {
      directory = this.uninstallJournalRoot();
      names = fs.readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}\.json$/.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      this.uninstallRecoveryErrors.push({
        path: directory || journalPath,
        message: error instanceof Error ? error.message : String(error),
      });
      return [...this.uninstallRecoveryErrors];
    }
    for (const name of names) {
      const file = path.join(directory, name);
      try {
        const record = this.readUninstallJournal(file);
        let rollback = !record.durableCommit;
        if (record.durableCommit) {
          if (!this.isExtensionInstalled) {
            throw distributionError(
              'UNINSTALL_RECOVERY_UNAVAILABLE',
              '无法确认扩展卸载提交状态，暂不恢复受管目录',
            );
          }
          rollback = this.isExtensionInstalled(record.stableId) === true;
        }
        recoverManagedExtensionPaths(record.entries, rollback ? 'rollback' : 'cleanup');
        fs.rmSync(file, { force: true });
      } catch (error) {
        this.uninstallRecoveryErrors.push({
          path: file,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return [...this.uninstallRecoveryErrors];
  }

  removeManagedPathsForUninstall(options) {
    const {
      id,
      stableId,
      entries,
      commit,
      scope,
      cwd,
    } = options;
    assertSafeExtensionId(id);
    if (typeof stableId !== 'string' || !/^(?:user|project):[a-z0-9][a-z0-9._-]{1,63}$/.test(stableId)) {
      throw distributionError('INVALID_EXTENSION_ID', '扩展稳定标识无效');
    }
    const journalDirectory = this.uninstallJournalRoot();
    const journalFile = path.join(journalDirectory, `${crypto.randomUUID()}.json`);
    let journalWritten = false;
    let outcome;
    try {
      outcome = removeManagedExtensionPaths(entries, commit, {
        beforeStage: (plans) => {
          atomicWriteJson(journalFile, {
            schemaVersion: UNINSTALL_JOURNAL_VERSION,
            id,
            stableId,
            scope,
            cwd,
            durableCommit: typeof commit === 'function',
            createdAt: this.now(),
            entries: plans,
          });
          journalWritten = true;
        },
        afterRollback: () => {
          if (journalWritten) {
            try { fs.rmSync(journalFile, { force: true }); } catch { /* retain for next recovery */ }
          }
        },
      });
    } catch (error) {
      throw error;
    }
    if (journalWritten && outcome.cleanupErrors.length === 0) {
      try { fs.rmSync(journalFile, { force: true }); } catch { /* retain for next recovery */ }
    }
    return outcome;
  }

  removeUnmanagedExtension(id, options = {}) {
    const {
      stableId,
      target,
      boundary,
      scope,
      cwd,
      commit,
    } = options;
    const entries = [{ target, boundary }];
    if (options.preserveData === false) {
      const data = this.dataDirectory(scope, cwd, id, false);
      if (fs.lstatSync(data, { throwIfNoEntry: false })) {
        entries.push({ target: data, boundary: this.userDataPath });
      }
    } else {
      this.migrateUnmanagedData(id, scope, cwd, target);
    }
    return this.removeManagedPathsForUninstall({
      id,
      stableId,
      scope,
      cwd,
      commit,
      entries,
    });
  }

  /**
   * Forget host-owned state for a project workspace. Extension code under the
   * workspace itself is intentionally left on disk; removing the workspace
   * from Studio must not delete the user's project.
   */
  purgeProjectWorkspace(cwd) {
    const key = this.scopeKey('project', cwd);
    for (const root of [this.stateRoot, this.dataRoot]) {
      const target = path.join(root, key);
      assertManagedPathInside(root, target, '项目扩展状态');
      fs.rmSync(target, { recursive: true, force: true });
    }
  }

  copyDirectoryToQuarantine(sourceDirectory, destination, scope = 'user') {
    const validated = validateExtensionDirectory(sourceDirectory, {
      scope,
      integrity: 'ignore',
      requirePublisher: false,
      normalizeManifest: this.normalizeManifest,
      limits: this.limits,
    });
    ensurePrivateDirectory(destination);
    for (const file of validated.files) {
      const target = path.join(destination, ...file.path.split('/'));
      ensurePrivateDirectory(path.dirname(target));
      fs.copyFileSync(file.absolute, target, fs.constants.COPYFILE_EXCL);
      try { fs.chmodSync(target, 0o600); } catch { /* best effort */ }
    }
    return validated;
  }

  writeGeneratedIntegrity(directory) {
    const files = walkPackageFiles(directory, { limits: this.limits });
    const integrity = integrityFromFiles(directory, files);
    atomicWriteJson(path.join(directory, INTEGRITY_NAME), integrity);
    return integrity;
  }

  checkCompatibility(manifest) {
    const range = manifest.engines?.piStudio;
    if (range && !satisfiesSemver(this.appVersion, range)) {
      throw distributionError(
        'INCOMPATIBLE_PI_STUDIO',
        `${manifest.name} ${manifest.version} 要求 Weave ${range}，当前为 ${this.appVersion}`,
      );
    }
  }

  inspectSignature(directory, scope, resolved) {
    const result = verifyExtensionDirectory(directory, {
      scope,
      normalizeManifest: this.normalizeManifest,
      expectedPublicKey: resolved.publisherKey,
      expectedPublisher: resolved.publisherKey ? resolved.publisher : undefined,
      required: Boolean(resolved.publisherKey),
    });
    if (result.status === 'unsigned') {
      return {
        status: 'unsigned',
        identityTrusted: false,
        requiresTrust: false,
        verification: result,
      };
    }
    const signature = result.signature;
    const trustedKey = this.trustStore.lookup(signature.publisher, signature.keyId);
    if (trustedKey?.status === 'revoked') {
      throw distributionError(
        'REVOKED_PUBLISHER_KEY',
        `发布者 ${signature.publisher} 的公钥已被本机撤销：${signature.keyId}`,
        {
          publisher: signature.publisher,
          keyId: signature.keyId,
        },
      );
    }
    const identityTrusted = trustedKey?.status === 'trusted';
    return {
      status: identityTrusted ? 'trusted' : 'valid',
      publisher: signature.publisher,
      keyId: signature.keyId,
      publicKey: signature.publicKey,
      identityTrusted,
      requiresTrust: !identityTrusted,
      verification: result,
    };
  }

  /**
   * 上一次安装已建立签名信任，新包却换了密钥或干脆没有签名。
   * 这类降级必须让用户重新确认，否则供应链防护只在第一次安装时有效。
   */
  isSignatureDowngrade(existing, signature) {
    if (!existing) return false;
    const previousStatus = existing.signatureStatus || 'unsigned';
    if (previousStatus !== 'trusted' && previousStatus !== 'valid') return false;
    const next = signature || { status: 'unsigned' };
    if (next.status === 'unsigned') return true;
    return Boolean(next.keyId && existing.signatureKeyId && next.keyId !== existing.signatureKeyId);
  }

  assertSignatureDowngrade(existing, signature, options = {}) {
    if (!this.isSignatureDowngrade(existing, signature)) return;
    if (options.acceptedSignatureDowngrade === true) return;
    const unsigned = !signature || signature.status === 'unsigned';
    throw distributionError(
      'SIGNATURE_DOWNGRADE',
      unsigned
        ? `${existing.id} 已由 ${existing.signaturePublisher || existing.publisher || '发布者'} 签名并通过确认；新版本没有签名，请确认后再安装`
        : `${existing.id} 已由发布者签名并通过确认；新版本更换了签名密钥（${signature.keyId}），请重新确认发布者`,
      {
        previous: {
          status: existing.signatureStatus || 'unsigned',
          keyId: existing.signatureKeyId || null,
          publisher: existing.signaturePublisher || null,
        },
        next: {
          status: signature?.status || 'unsigned',
          keyId: signature?.keyId || null,
        },
      },
    );
  }

  assertPreparedPublisherTrust(prepared, options = {}) {
    const signature = prepared.signature;
    if (!signature || signature.status === 'unsigned') return signature;
    const checked = this.inspectSignature(
      prepared.packageDirectory,
      prepared.validated.manifest.scope || prepared.target.scope,
      prepared.archiveSource,
    );
    if (checked.status === 'unsigned') {
      throw distributionError(
        'SIGNATURE_CHANGED',
        '扩展包在安装预览后丢失了发布者签名，请重新校验来源',
      );
    }
    if (checked.keyId !== signature.keyId || checked.publisher !== signature.publisher) {
      throw distributionError(
        'SIGNATURE_CHANGED',
        '扩展包在安装预览后更换了发布者签名，请重新校验来源',
      );
    }
    if (checked.requiresTrust) {
      if (options.acceptedPublisherKey !== true) {
        throw distributionError(
          'PUBLISHER_TRUST_REQUIRED',
          `请先确认发布者公钥指纹：${checked.keyId}`,
          {
            publisher: checked.publisher,
            keyId: checked.keyId,
          },
        );
      }
      this.trustStore.trust({
        publisher: checked.publisher,
        publicKey: checked.publicKey,
        keyId: checked.keyId,
        source: prepared.summary.source,
      });
    }
    return {
      ...signature,
      status: 'trusted',
      identityTrusted: true,
      requiresTrust: false,
    };
  }

  permissionDiff(previousPermissions, nextPermissions) {
    const previous = new Set(previousPermissions || []);
    return [...new Set(nextPermissions || [])].filter((permission) => !previous.has(permission));
  }

  stringListDiff(previousValues, nextValues) {
    const previous = new Set(previousValues || []);
    return [...new Set(nextValues || [])].filter((value) => !previous.has(value));
  }

  capabilityChanges(previousManifest, nextManifest) {
    const previous = previousManifest || {};
    const next = nextManifest || {};
    return {
      addedPermissions: this.permissionDiff(previous.permissions, next.permissions),
      addedProviderAccess: this.stringListDiff(previous.providerAccess, next.providerAccess),
      addedRequirements: this.stringListDiff(previous.requires, next.requires),
      executableExpansion: Boolean(
        previousManifest
        && !previous.runtime?.durableEntry
        && next.runtime?.durableEntry
      ),
    };
  }

  validateInstalledManifest(installed, scope) {
    if (!installed) return undefined;
    return validateExtensionDirectory(installed.activeCodePath, {
      scope,
      integrity: 'required',
      requirePublisher: true,
      normalizeManifest: this.normalizeManifest,
      limits: this.limits,
    }).manifest;
  }

  /**
   * Read only the capability fields needed to authorize an upgrade.
   *
   * An extension installed by an older Studio may no longer satisfy the current
   * manifest schema. That must not prevent a newer, fully validated package
   * from repairing it. In that case verify the old package and integrity, then
   * read the capability fields from its raw manifest. If even that fails, use
   * the metadata recorded at install time and force a conservative consent
   * check for fields the metadata cannot prove.
   */
  installedCapabilityBaseline(installed, scope) {
    if (!installed) return { manifest: undefined, complete: true };
    try {
      return {
        manifest: this.validateInstalledManifest(installed, scope),
        complete: true,
      };
    } catch {
      try {
        const legacy = validateExtensionDirectory(installed.activeCodePath, {
          scope,
          integrity: 'required',
          requirePublisher: false,
          normalizeManifest(raw) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
              throw new Error('扩展 manifest 必须是对象');
            }
            return raw;
          },
          limits: this.limits,
        });
        if (legacy.treeSha256 !== installed.sha256) {
          throw new Error('旧版扩展内容与安装校验值不一致');
        }
        if (
          legacy.raw.id !== installed.id
          || legacy.raw.version !== installed.version
        ) {
          throw new Error('旧版扩展 manifest 与安装状态不一致');
        }
        return {
          manifest: {
            permissions: legacy.raw.permissions,
            providerAccess: legacy.raw.providerAccess,
            requires: legacy.raw.requires,
            runtime: legacy.raw.runtime,
          },
          complete: true,
        };
      } catch {
        return {
          manifest: {
            permissions: installed.permissions,
            providerAccess: installed.providerAccess,
            requires: installed.requires,
            runtime: installed.runtime,
          },
          complete: false,
        };
      }
    }
  }

  capabilityChangesFromInstalled(installed, scope, nextManifest) {
    const baseline = this.installedCapabilityBaseline(installed, scope);
    const changes = this.capabilityChanges(baseline.manifest, nextManifest);
    if (!baseline.complete) {
      changes.addedProviderAccess = [...new Set(nextManifest.providerAccess || [])];
      changes.executableExpansion = Boolean(nextManifest.runtime?.durableEntry);
    }
    return changes;
  }

  getInstalledCapabilityManifest(id, scope = 'user', cwd = undefined) {
    return this.installedCapabilityBaseline(
      this.getInstalled(id, scope, cwd),
      scope,
    ).manifest;
  }

  dependencyInstalled(requirement, scope, cwd) {
    const separator = requirement.indexOf(':');
    const dependencyScope = requirement.slice(0, separator);
    const dependencyId = requirement.slice(separator + 1);
    if (dependencyScope === 'builtin') {
      return typeof this.dependencyResolver === 'function'
        && this.dependencyResolver(requirement) === true;
    }
    if (dependencyScope === 'user') return Boolean(this.getInstalled(dependencyId, 'user'));
    if (dependencyScope === 'project' && scope === 'project') {
      return Boolean(this.getInstalled(dependencyId, 'project', cwd));
    }
    return false;
  }

  dependencyState(manifest, scope, cwd) {
    const requirements = manifest.requires || [];
    const missing = requirements.filter((requirement) => !this.dependencyInstalled(requirement, scope, cwd));
    const nodes = new Map();
    const readNode = (requirement) => {
      const separator = requirement.indexOf(':');
      const dependencyScope = requirement.slice(0, separator);
      const dependencyId = requirement.slice(separator + 1);
      if (dependencyScope === 'builtin') return { requires: [] };
      const installed = dependencyScope === 'project'
        ? this.getInstalled(dependencyId, 'project', cwd)
        : this.getInstalled(dependencyId, 'user');
      return installed ? { requires: installed.requires || [] } : undefined;
    };
    nodes.set(`${scope}:${manifest.id}`, { requires: requirements });
    for (const requirement of requirements) {
      if (nodes.has(requirement)) continue;
      const node = readNode(requirement);
      if (node) nodes.set(requirement, node);
    }
    const visiting = new Set();
    const visited = new Set();
    const visit = (id, stack) => {
      if (visiting.has(id)) {
        const cycle = [...stack, id];
        throw distributionError(
          'DEPENDENCY_CYCLE',
          `扩展依赖形成循环：${cycle.join(' → ')}`,
          { cycle },
        );
      }
      if (visited.has(id)) return;
      visiting.add(id);
      if (!nodes.has(id)) {
        const loaded = readNode(id);
        if (loaded) nodes.set(id, loaded);
      }
      const node = nodes.get(id);
      for (const requirement of node?.requires || []) {
        if (nodes.has(requirement)) visit(requirement, [...stack, id]);
      }
      visiting.delete(id);
      visited.add(id);
    };
    visit(`${scope}:${manifest.id}`, []);
    return {
      requires: requirements,
      missing,
    };
  }

  async prepare(source, options = {}) {
    await this.prunePrepared();
    if (typeof source !== 'string' || !source.trim()) {
      throw distributionError('INVALID_SOURCE', '扩展来源不能为空');
    }
    const target = this.installTarget(options.scope, options.cwd);
    const { scope, cwd } = target;
    const token = crypto.randomUUID();
    const quarantine = path.join(this.quarantineRoot, token);
    const packageDirectory = path.join(quarantine, 'package');
    let resolved;
    let sourceDigest;
    let sourceKind;
    try {
      ensureContainedDirectory(quarantine, this.userDataPath);
      ensureContainedDirectory(packageDirectory, this.userDataPath);
      if (source.startsWith('official:')) {
        if (scope !== 'user') {
          throw distributionError(
            'OFFICIAL_USER_SCOPE_REQUIRED',
            'Weave 官方目录扩展只能安装到全局范围',
          );
        }
        sourceKind = 'official';
        const official = this.sources.resolveOfficial(source);
        this.copyDirectoryToQuarantine(official.directory, packageDirectory, scope);
        this.writeGeneratedIntegrity(packageDirectory);
        resolved = {
          kind: 'official',
          uri: `official:${official.id}`,
          resolvedRef: `official:${official.id}`,
          stableSource: `official:${official.id}`,
          requireIntegrity: true,
          publisher: 'Weave',
        };
      } else if (source.startsWith('github:')) {
        resolved = await this.sources.resolveGithub(source);
      } else if (source.startsWith('registry:')) {
        resolved = await this.sources.resolveRegistry(source, options);
      } else if (/^https:\/\//i.test(source) || /^http:\/\//i.test(source)) {
        resolved = this.sources.directHttpsSource(source, options);
      } else {
        const local = path.resolve(source.replace(/^~(?=$|\/)/, os.homedir()));
        if (!pathExists(local)) throw distributionError('SOURCE_NOT_FOUND', `扩展来源不存在：${local}`);
        const stat = fs.lstatSync(local);
        if (stat.isSymbolicLink()) throw distributionError('SYMLINK_NOT_ALLOWED', '扩展来源不能是符号链接');
        if (stat.isDirectory()) {
          sourceKind = 'local-directory';
          this.copyDirectoryToQuarantine(local, packageDirectory, scope);
          this.writeGeneratedIntegrity(packageDirectory);
          resolved = {
            kind: sourceKind,
            uri: null,
            resolvedRef: null,
            stableSource: local,
            requireIntegrity: true,
            publisher: undefined,
          };
        } else if (stat.isFile()) {
          sourceKind = 'archive';
          fileSizeWithin(local, this.limits.maxArchiveBytes);
          const archive = fs.readFileSync(local);
          sourceDigest = sha256(archive);
          if (options.expectedSha256 && sourceDigest !== normalizeSha256(options.expectedSha256)) {
            throw distributionError('INTEGRITY_MISMATCH', '本地扩展包 SHA-256 不一致');
          }
          extractZipArchive(archive, packageDirectory, { limits: this.limits });
          resolved = {
            kind: sourceKind,
            uri: local,
            resolvedRef: null,
            stableSource: local,
            needsDownload: false,
            requireIntegrity: true,
            publisher: undefined,
          };
        } else {
          throw distributionError('INVALID_SOURCE', '扩展来源必须是目录或 .pi-extension.zip');
        }
      }

      if (resolved.needsDownload) {
        sourceKind = resolved.kind;
        const downloaded = await this.sources.downloadSource(resolved, options);
        sourceDigest = downloaded.digest;
        extractZipArchive(downloaded.archive, packageDirectory, { limits: this.limits });
      }

      if (resolved.requireIntegrity === false) this.writeGeneratedIntegrity(packageDirectory);
      const validated = validateExtensionDirectory(packageDirectory, {
        scope,
        integrity: 'required',
        requirePublisher: true,
        normalizeManifest: this.normalizeManifest,
        limits: this.limits,
      });
      this.checkCompatibility(validated.manifest);
      if (
        resolved.kind === 'registry'
        && resolved.publisher
        && validated.manifest.publisher
        && resolved.publisher.toLocaleLowerCase('en-US')
          !== validated.manifest.publisher.toLocaleLowerCase('en-US')
      ) {
        throw distributionError(
          'PUBLISHER_MISMATCH',
          `registry publisher 与扩展 manifest publisher 不一致：${resolved.publisher} / ${validated.manifest.publisher}`,
        );
      }
      const signature = this.inspectSignature(packageDirectory, scope, resolved);
      const existing = this.getInstalled(validated.manifest.id, scope, cwd);
      if (resolved.kind === 'official' && existing && existing.sourceKind !== 'official') {
        throw distributionError(
          'OFFICIAL_SOURCE_CONFLICT',
          `扩展 ${validated.manifest.id} 已由 ${existing.sourceKind} 来源安装；请先卸载该版本，再安装官方目录版本`,
        );
      }
      if (
        existing
        && !options.allowDowngrade
        && compareSemver(validated.manifest.version, existing.version) < 0
      ) {
        throw distributionError(
          'VERSION_DOWNGRADE',
          `不允许从 ${existing.version} 降级安装 ${validated.manifest.version}；如需降级请使用回滚`,
        );
      }
      if (
        existing?.version === validated.manifest.version
        && existing.sha256 !== validated.treeSha256
      ) {
        throw distributionError(
          'VERSION_COLLISION',
          `${validated.manifest.id}@${validated.manifest.version} 已安装但内容不同；请提升扩展版本号`,
        );
      }
      const dependencies = this.dependencyState(validated.manifest, scope, cwd);
      const changes = this.capabilityChangesFromInstalled(
        existing,
        scope,
        validated.manifest,
      );
      const integrity = readIntegrity(packageDirectory);
      const prepared = {
        token,
        target,
        packageDirectory,
        archiveSource: resolved,
        sourceDigest: sourceDigest || validated.treeSha256,
        sourceKind,
        validated,
        existing,
        createdAt: this.now(),
        expiresAt: this.now() + PREPARED_TTL_MS,
        summary: {
          token,
          scope,
          id: validated.manifest.id,
          name: validated.manifest.name,
          version: validated.manifest.version,
          publisher: validated.manifest.publisher,
          description: validated.manifest.description,
          permissions: validated.manifest.permissions,
          providerAccess: validated.manifest.providerAccess,
          requires: validated.manifest.requires,
          addedRequirements: changes.addedRequirements,
          missingDependencies: dependencies.missing,
          addedPermissions: changes.addedPermissions,
          addedProviderAccess: changes.addedProviderAccess,
          executable: Boolean(validated.manifest.runtime?.durableEntry),
          executableExpansion: changes.executableExpansion,
          sourceKind,
          source: resolved.stableSource || resolved.uri || source,
          resolvedRef: resolved.resolvedRef || null,
          archiveSha256: sourceDigest || null,
          treeSha256: validated.treeSha256,
          integrityFileSha256: sha256(
            Buffer.from(`${JSON.stringify(integrity, null, 2)}\n`),
          ),
          signatureStatus: signature.status,
          signaturePublisher: signature.publisher,
          signatureKeyId: signature.keyId,
          publisherTrust: signature.status === 'unsigned'
            ? 'not-applicable'
            : signature.identityTrusted
              ? 'trusted'
              : 'untrusted',
          requiresPublisherTrust: signature.requiresTrust,
          // 已信任的签名不能被一次「不带签名的升级」静默抹掉。
          signatureDowngrade: this.isSignatureDowngrade(existing, signature),
          upgrade: Boolean(
            existing
            && compareSemver(validated.manifest.version, existing.version) > 0
          ),
          alreadyInstalled: Boolean(
            existing?.version === validated.manifest.version
            && existing.sha256 === validated.treeSha256
          ),
          installedVersion: existing?.version,
          requiresPermissionConsent: changes.addedPermissions.length > 0,
          requiresCapabilityConsent: changes.addedPermissions.length > 0
            || changes.addedProviderAccess.length > 0
            || changes.addedRequirements.length > 0
            || changes.executableExpansion
            || signature.requiresTrust,
        },
        signature,
      };
      this.prepared.set(token, prepared);
      return structuredClone(prepared.summary);
    } catch (error) {
      fs.rmSync(quarantine, { recursive: true, force: true });
      throw error;
    }
  }

  disposePrepared(token, options = {}) {
    const prepared = this.prepared.get(token);
    if (prepared) {
      if (this.claimedPrepared.has(token) && options.allowClaimed !== true) {
        return false;
      }
      fs.rmSync(path.dirname(prepared.packageDirectory), { recursive: true, force: true });
      this.prepared.delete(token);
    }
    if (options.allowClaimed === true || !prepared) this.claimedPrepared.delete(token);
    return true;
  }

  takePrepared(token) {
    const prepared = this.prepared.get(token);
    if (!prepared) throw distributionError('PREPARED_NOT_FOUND', '扩展安装预览已失效，请重新选择来源');
    if (prepared.expiresAt < this.now()) {
      this.disposePrepared(token);
      throw distributionError('PREPARED_EXPIRED', '扩展安装预览已过期，请重新选择来源');
    }
    if (this.claimedPrepared.has(token)) {
      throw distributionError('PREPARED_CLAIMED', '扩展安装预览正在被另一个安装操作使用');
    }
    this.claimedPrepared.add(token);
    return prepared;
  }

  assertPermissionConsent(permissions, acceptedPermissions) {
    const accepted = new Set(Array.isArray(acceptedPermissions) ? acceptedPermissions : []);
    const missing = permissions.filter((permission) => !accepted.has(permission));
    if (missing.length > 0) {
      throw distributionError(
        'PERMISSION_CONSENT_REQUIRED',
        `扩展新增权限需要确认：${missing.join(', ')}`,
        { permissions: missing },
      );
    }
  }

  assertCapabilityConsent(changes, options = {}) {
    if ((changes.addedRequirements || []).length > 0 && options.acceptedRequirements !== true) {
      throw distributionError(
        'REQUIREMENTS_CONSENT_REQUIRED',
        `扩展新增依赖需要确认：${changes.addedRequirements.join(', ')}`,
        { requirements: changes.addedRequirements },
      );
    }
    const acceptedProviderAccess = new Set(
      Array.isArray(options.acceptedProviderAccess) ? options.acceptedProviderAccess : [],
    );
    const missingProviderAccess = (changes.addedProviderAccess || [])
      .filter((providerId) => !acceptedProviderAccess.has(providerId));
    if (missingProviderAccess.length > 0) {
      throw distributionError(
        'PROVIDER_ACCESS_CONSENT_REQUIRED',
        `扩展新增模型来源凭证访问需要确认：${missingProviderAccess.join(', ')}`,
        { providerAccess: missingProviderAccess },
      );
    }
    if (changes.executableExpansion && options.acceptedExecution !== true) {
      throw distributionError(
        'EXECUTION_CONSENT_REQUIRED',
        '扩展将从纯声明式 UI 变为可执行 Agent 代码，需要重新确认',
      );
    }
  }

  /**
   * 把安装状态里记录的绝对路径对齐到当前受管目录。
   *
   * 数据目录从 `~/Library/Application Support/pi-studio` 换成 `~/.weave` 时
   * 是整体复制，状态文件里的 dataPath / codePath 还写着旧根，校验会判成
   * 「不在受管位置」。这里按受管规则重建一遍：只有目标确实存在才改，
   * 不把路径指向空目录。
   */
  reconcileManagedPaths(state, scope, cwd) {
    if (!state || typeof state !== 'object') return { state, changed: false };
    let changed = false;
    const expectedDataPath = path.join(this.dataRoot, this.scopeKey(scope, cwd), state.id);
    if (path.resolve(state.dataPath || '') !== path.resolve(expectedDataPath)
      && pathEndsWithSegments(state.dataPath, ['extension-data', this.scopeKey(scope, cwd), state.id])
      && fs.existsSync(expectedDataPath)) {
      state.dataPath = expectedDataPath;
      changed = true;
    }
    const codeParent = path.join(this.codeRoot(scope, cwd), state.id);
    for (const entry of Array.isArray(state.history) ? state.history : []) {
      if (!entry || typeof entry !== 'object' || typeof entry.version !== 'string') continue;
      const expectedCodePath = path.join(codeParent, entry.version);
      if (path.resolve(entry.codePath || '') === path.resolve(expectedCodePath)) continue;
      if (!pathEndsWithSegments(entry.codePath, [state.id, entry.version]) || !fs.existsSync(expectedCodePath)) continue;
      entry.codePath = expectedCodePath;
      changed = true;
    }
    return { state, changed };
  }

  readState(scope, cwd, id) {
    const file = this.stateFile(scope, cwd, id);
    const raw = readJsonFile(file, '扩展安装状态');
    if (!raw) return undefined;
    if (raw.schemaVersion !== INSTALL_STATE_VERSION || raw.id !== id || raw.scope !== scope) {
      throw distributionError('INVALID_INSTALL_STATE', `扩展安装状态损坏：${id}`);
    }
    const { state, changed } = this.reconcileManagedPaths(raw, scope, cwd);
    if (changed) {
      try {
        atomicWriteJson(file, state);
      } catch {
        // 写不回去也只影响下次：本轮已经用修正后的路径加载。
      }
    }
    return state;
  }

  hydrateState(state, scope = 'user', cwd = undefined) {
    if (!state) return undefined;
    if (
      state.schemaVersion !== INSTALL_STATE_VERSION
      || !Number.isSafeInteger(state.activeHistoryIndex)
      || !Array.isArray(state.history)
      || state.history.length === 0
      || state.activeHistoryIndex < 0
      || state.activeHistoryIndex >= state.history.length
    ) {
      throw distributionError('INVALID_INSTALL_STATE', `扩展安装状态损坏：${state.id || '(unknown)'}`);
    }
    const codeParent = path.join(this.codeRoot(scope, cwd), state.id);
    const expectedDataPath = path.join(this.dataRoot, this.scopeKey(scope, cwd), state.id);
    if (path.resolve(state.dataPath || '') !== path.resolve(expectedDataPath)) {
      throw distributionError('INVALID_INSTALL_STATE', `扩展数据目录不在受管位置：${state.id}`);
    }
    const versions = new Set();
    for (const entry of state.history) {
      if (!entry || typeof entry !== 'object' || typeof entry.version !== 'string') {
        throw distributionError('INVALID_INSTALL_STATE', `扩展安装历史损坏：${state.id}`);
      }
      if (versions.has(entry.version)) {
        throw distributionError('INVALID_INSTALL_STATE', `扩展安装历史版本重复：${state.id}@${entry.version}`);
      }
      versions.add(entry.version);
      const expectedCodePath = path.join(codeParent, entry.version);
      if (path.resolve(entry.codePath || '') !== path.resolve(expectedCodePath)) {
        throw distributionError('INVALID_INSTALL_STATE', `扩展代码目录不在受管位置：${state.id}@${entry.version}`);
      }
      assertManagedPathInside(codeParent, entry.codePath, `扩展 ${state.id}@${entry.version} 代码目录`);
      if (!fs.existsSync(entry.codePath)) {
        throw distributionError('INVALID_INSTALL_STATE', `扩展版本目录不存在：${state.id}@${entry.version}`);
      }
    }
    assertManagedPathInside(this.dataRoot, state.dataPath, `扩展 ${state.id} 数据目录`);
    const active = state.history[state.activeHistoryIndex];
    return {
      ...state,
      ...active,
      activeCodePath: active.codePath,
      dataPath: state.dataPath,
    };
  }

  getInstalled(id, scope = 'user', cwd = undefined) {
    assertSafeExtensionId(id);
    return this.hydrateState(this.readState(scope, cwd, id), scope, cwd);
  }

  getInstalledManifest(id, scope = 'user', cwd = undefined) {
    return this.validateInstalledManifest(this.getInstalled(id, scope, cwd), scope);
  }

  publisherTrustSnapshot() {
    const store = this.trustStore.list();
    return {
      schemaVersion: store.schemaVersion,
      publishers: store.publishers.map((publisher) => ({
        publisher: publisher.publisher,
        keys: publisher.keys.map((key) => ({
          keyId: key.keyId,
          status: key.status,
          source: key.source,
          createdAt: key.createdAt,
          updatedAt: key.updatedAt,
          revokedAt: key.revokedAt,
        })),
      })),
    };
  }

  revokePublisherKey({ publisher, keyId } = {}) {
    if (typeof keyId !== 'string' || !PUBLISHER_KEY_ID_PATTERN.test(keyId)) {
      throw distributionError('INVALID_PUBLISHER_KEY', '发布者公钥指纹无效');
    }
    this.trustStore.revoke({ publisher, keyId });
    return this.publisherTrustSnapshot();
  }

  resolveActiveDirectory(id, scope = 'user', cwd = undefined) {
    return this.getInstalled(id, scope, cwd)?.activeCodePath;
  }

  listInstalled(scope = 'user', cwd = undefined) {
    const directory = this.stateDirectory(scope, cwd, false);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory)
      .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
      .map((name) => this.getInstalled(name.slice(0, -5), scope, cwd))
      .filter(Boolean)
      .sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  }

  listInstalledDetailed(scope = 'user', cwd = undefined) {
    const directory = this.stateDirectory(scope, cwd, false);
    if (!fs.existsSync(directory)) return { installed: [], errors: [] };
    const installed = [];
    const errors = [];
    for (const name of fs.readdirSync(directory).filter((entry) => (
      entry.endsWith('.json') && !entry.startsWith('.')
    ))) {
      const id = name.slice(0, -5);
      try {
        const item = this.getInstalled(id, scope, cwd);
        if (item) installed.push(item);
      } catch (error) {
        errors.push({
          id,
          path: path.join(directory, name),
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    installed.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
    return { installed, errors };
  }

  copyValidatedPackage(source, destination) {
    ensurePrivateDirectory(destination);
    for (const file of walkPackageFiles(source, { limits: this.limits })) {
      const relative = file.path.split('/');
      const target = path.join(destination, ...relative);
      ensurePrivateDirectory(path.dirname(target));
      fs.copyFileSync(file.absolute, target, fs.constants.COPYFILE_EXCL);
      try { fs.chmodSync(target, 0o600); } catch { /* best effort */ }
    }
    const integritySource = path.join(source, INTEGRITY_NAME);
    if (fs.existsSync(integritySource)) {
      const integrityTarget = path.join(destination, INTEGRITY_NAME);
      fs.copyFileSync(integritySource, integrityTarget, fs.constants.COPYFILE_EXCL);
      try { fs.chmodSync(integrityTarget, 0o600); } catch { /* best effort */ }
    }
  }

  async installPrepared(token, options = {}) {
    const prepared = this.takePrepared(token);
    try {
      const target = this.installTarget(options.scope, options.cwd);
      if (
        target.scope !== prepared.target.scope
        || target.cwd !== prepared.target.cwd
      ) {
        throw distributionError(
          'TARGET_MISMATCH',
          '安装预览的生效范围或工作区已经变化，请重新校验扩展',
        );
      }
      const { scope, cwd } = target;
      const id = prepared.summary.id;
      const version = prepared.summary.version;
      this.assertPermissionConsent(prepared.summary.addedPermissions, options.acceptedPermissions);
      this.assertCapabilityConsent(prepared.summary, options);
      if (prepared.summary.executable) {
        await requireExtensionConsentAsync(options.confirmExecution, {
          ...prepared.summary, cwd, contentHash: prepared.validated.treeSha256,
        });
        if (typeof this.recordExecutionTrust !== 'function') throw new Error('无法记录扩展授权，安装已取消。');
      }
      const verifiedSignature = this.assertPreparedPublisherTrust(prepared, options);
      const lock = path.join(this.stateDirectory(scope, cwd, true), `.${id}.lock`);
      return await withInstallLock(lock, async () => {
      const dependencies = this.dependencyState(prepared.validated.manifest, scope, cwd);
      if (dependencies.missing.length > 0) {
        throw distributionError(
          'MISSING_DEPENDENCY',
          `请先安装依赖扩展：${dependencies.missing.join(', ')}`,
          { dependencies: dependencies.missing },
        );
      }
      const existingState = this.readState(scope, cwd, id);
      let existing;
      if (existingState) existing = this.hydrateState(existingState, scope, cwd);
      this.assertSignatureDowngrade(existing, verifiedSignature, options);
      if (
        prepared.sourceKind === 'official'
        && existing
        && existing.sourceKind !== 'official'
      ) {
        throw distributionError(
          'OFFICIAL_SOURCE_CONFLICT',
          `扩展 ${id} 已由 ${existing.sourceKind} 来源安装；请先卸载该版本，再安装官方目录版本`,
        );
      }
      const contentChanged = !existing || existing.sha256 !== prepared.validated.treeSha256;
      const currentChanges = this.capabilityChangesFromInstalled(
        existing,
        scope,
        prepared.validated.manifest,
      );
      this.assertPermissionConsent(
        currentChanges.addedPermissions,
        options.acceptedPermissions,
      );
      this.assertCapabilityConsent(currentChanges, options);
      if (existing && !options.allowDowngrade && compareSemver(version, existing.version) < 0) {
        throw distributionError(
          'VERSION_DOWNGRADE',
          `不允许从 ${existing.version} 降级安装 ${version}；如需降级请明确允许或使用回滚`,
        );
      }
      if (existing && version === existing.version && prepared.validated.treeSha256 !== existing.sha256) {
        throw distributionError(
          'VERSION_COLLISION',
          `${id}@${version} 已安装但内容不同；请提升扩展版本号`,
        );
      }

      const workspaceBoundary = scope === 'project' ? cwd : this.userDataPath;
      const codeRoot = ensureContainedDirectory(this.codeRoot(scope, cwd), workspaceBoundary);
      const codeParent = path.join(codeRoot, id);
      const versionPath = path.join(codeParent, version);
      const staging = path.join(codeParent, `.staging-${crypto.randomUUID()}`);
      ensureContainedDirectory(codeParent, workspaceBoundary);
      for (const entry of fs.readdirSync(codeParent, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith('.staging-')) {
          fs.rmSync(path.join(codeParent, entry.name), { recursive: true, force: true });
        }
      }
      this.copyValidatedPackage(prepared.packageDirectory, staging);
      const staged = validateExtensionDirectory(staging, {
        scope,
        integrity: 'required',
        requirePublisher: true,
        normalizeManifest: this.normalizeManifest,
        limits: this.limits,
      });
      if (
        staged.manifest.id !== id
        || staged.manifest.version !== version
        || staged.treeSha256 !== prepared.validated.treeSha256
      ) {
        fs.rmSync(staging, { recursive: true, force: true });
        throw distributionError('PACKAGE_CHANGED', '安装预览后扩展包内容发生变化');
      }

      let newVersionCreated = false;
      const stateFile = this.stateFile(scope, cwd, id);
      const currentFile = path.join(codeParent, 'current.json');
      const previousPointer = fs.existsSync(currentFile) ? fs.readFileSync(currentFile) : undefined;
      const previousState = existingState;
      let stateUpdated = false;
      let pointerUpdated = false;
      try {
        if (fs.existsSync(versionPath)) {
          const installed = validateExtensionDirectory(versionPath, {
            scope,
            integrity: 'required',
            requirePublisher: true,
            normalizeManifest: this.normalizeManifest,
            limits: this.limits,
          });
          if (installed.treeSha256 !== staged.treeSha256) {
            throw distributionError(
              'VERSION_COLLISION',
              `${id}@${version} 已存在且内容不同；请提升扩展版本号`,
            );
          }
          fs.rmSync(staging, { recursive: true, force: true });
        } else {
          fs.renameSync(staging, versionPath);
          newVersionCreated = true;
        }

        const dataPath = this.dataDirectory(scope, cwd, id);
        const now = this.now();
        const history = (existingState?.history || [])
          .filter((entry) => entry.version !== version);
        history.push({
          version,
          sha256: staged.treeSha256,
          source: prepared.summary.source,
          archiveSource: prepared.archiveSource.uri || null,
          sourceKind: prepared.sourceKind,
          resolvedRef: prepared.archiveSource.resolvedRef || null,
          publisher: staged.manifest.publisher,
          signatureStatus: verifiedSignature.status,
          signaturePublisher: verifiedSignature.publisher,
          signatureKeyId: verifiedSignature.keyId,
          permissions: staged.manifest.permissions,
          providerAccess: staged.manifest.providerAccess,
          requires: staged.manifest.requires,
          runtime: staged.manifest.runtime,
          trusted: Boolean(staged.manifest.runtime?.durableEntry) || options.trusted === true,
          codePath: versionPath,
          activatedAt: now,
        });
        const trimmed = history.slice(-this.maxHistory);
        const state = {
          schemaVersion: INSTALL_STATE_VERSION,
          id,
          name: staged.manifest.name,
          scope,
          workspace: scope === 'project' ? fs.realpathSync(cwd) : undefined,
          dataPath,
          activeHistoryIndex: trimmed.length - 1,
          history: trimmed,
          installedAt: existingState?.installedAt || now,
          updatedAt: now,
        };
        atomicWriteJson(stateFile, state);
        stateUpdated = true;
        atomicWriteJson(currentFile, {
          schemaVersion: INSTALL_STATE_VERSION,
          version,
          sha256: staged.treeSha256,
          updatedAt: now,
        });
        pointerUpdated = true;
        if (staged.manifest.runtime?.durableEntry) {
          this.recordExecutionTrust(`${scope}:${id}`, path.join(versionPath, 'pi-studio.extension.json'), staged.treeSha256, 'install', cwd);
        }
        const retainedPaths = new Set(trimmed.map((entry) => path.resolve(entry.codePath)));
        for (const entry of fs.readdirSync(codeParent, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
          const candidate = path.resolve(codeParent, entry.name);
          if (!retainedPaths.has(candidate)) {
            try { fs.rmSync(candidate, { recursive: true, force: true }); } catch { /* retry on next install */ }
          }
        }
        this.disposePrepared(token, { allowClaimed: true });
        return {
          ...this.hydrateState(state, scope, cwd),
          contentChanged,
        };
      } catch (error) {
        const recoveryErrors = [];
        const recover = (action) => {
          try {
            action();
          } catch (recoveryError) {
            recoveryErrors.push(
              recoveryError instanceof Error ? recoveryError.message : String(recoveryError),
            );
          }
        };
        if (stateUpdated) {
          recover(() => (
            previousState
              ? atomicWriteJson(stateFile, previousState)
              : fs.rmSync(stateFile, { force: true })
          ));
        }
        if (pointerUpdated) {
          recover(() => (
            previousPointer
              ? atomicWriteFile(currentFile, previousPointer)
              : fs.rmSync(currentFile, { force: true })
          ));
        }
        recover(() => fs.rmSync(staging, { recursive: true, force: true }));
        if (newVersionCreated) {
          recover(() => fs.rmSync(versionPath, { recursive: true, force: true }));
        }
        if (recoveryErrors.length > 0) {
          throw distributionError(
            'TRANSACTION_RECOVERY_FAILED',
            '扩展安装失败，且旧版本状态未能完整恢复；请重启应用并检查扩展安装状态',
            {
              operation: error instanceof Error ? error.message : String(error),
              recoveryErrors,
            },
          );
        }
        throw error;
      }
      });
    } catch (error) {
      // Consent or dependency errors can be corrected without rebuilding the
      // quarantine. A concurrent caller must still wait for this claim.
      this.claimedPrepared.delete(token);
      throw error;
    }
  }

  async rollback(id, options = {}) {
    assertSafeExtensionId(id);
    const { scope, cwd } = this.installTarget(options.scope, options.cwd);
    const lock = path.join(this.stateDirectory(scope, cwd, true), `.${id}.lock`);
    return withInstallLock(lock, async () => {
      const state = this.readState(scope, cwd, id);
      if (!state) throw distributionError('EXTENSION_NOT_INSTALLED', `扩展未安装：${id}`);
      this.hydrateState(state, scope, cwd);
      let targetIndex = state.activeHistoryIndex - 1;
      while (targetIndex >= 0 && !fs.existsSync(state.history[targetIndex].codePath)) targetIndex -= 1;
      if (targetIndex < 0) throw distributionError('NO_ROLLBACK_VERSION', `没有可回滚的 ${id} 版本`);
      const target = state.history[targetIndex];
      const dependencies = this.dependencyState({
        id,
        requires: target.requires || [],
      }, scope, cwd);
      if (dependencies.missing.length > 0) {
        throw distributionError(
          'MISSING_DEPENDENCY',
          `回滚目标缺少依赖：${dependencies.missing.join(', ')}`,
          { dependencies: dependencies.missing },
        );
      }
      const next = {
        ...state,
        activeHistoryIndex: targetIndex,
        updatedAt: this.now(),
      };
      const stateFile = this.stateFile(scope, cwd, id);
      const workspaceBoundary = scope === 'project' ? cwd : this.userDataPath;
      const codeDirectory = ensureContainedDirectory(
        path.join(this.codeRoot(scope, cwd), id),
        workspaceBoundary,
      );
      const currentFile = path.join(codeDirectory, 'current.json');
      const previousPointer = fs.existsSync(currentFile)
        ? fs.readFileSync(currentFile)
        : undefined;
      let stateUpdated = false;
      let pointerUpdated = false;
      try {
        atomicWriteJson(stateFile, next);
        stateUpdated = true;
        atomicWriteJson(currentFile, {
          schemaVersion: INSTALL_STATE_VERSION,
          version: target.version,
          sha256: target.sha256,
          updatedAt: next.updatedAt,
        });
        pointerUpdated = true;
        return {
          ...this.hydrateState(next, scope, cwd),
          contentChanged: true,
        };
      } catch (error) {
        const recoveryErrors = [];
        const recover = (action) => {
          try {
            action();
          } catch (recoveryError) {
            recoveryErrors.push(
              recoveryError instanceof Error ? recoveryError.message : String(recoveryError),
            );
          }
        };
        if (stateUpdated) recover(() => atomicWriteJson(stateFile, state));
        if (pointerUpdated) {
          recover(() => (
            previousPointer
              ? atomicWriteFile(currentFile, previousPointer)
              : fs.rmSync(currentFile, { force: true })
          ));
        }
        if (recoveryErrors.length > 0) {
          throw distributionError(
            'TRANSACTION_RECOVERY_FAILED',
            '扩展回滚失败，且旧版本状态未能完整恢复；请重启应用并检查扩展安装状态',
            {
              operation: error instanceof Error ? error.message : String(error),
              recoveryErrors,
            },
          );
        }
        throw error;
      }
    });
  }

  async uninstall(id, options = {}) {
    assertSafeExtensionId(id);
    const { scope, cwd } = this.installTarget(options.scope, options.cwd);
    const lock = path.join(this.stateDirectory(scope, cwd, true), `.${id}.lock`);
    return withInstallLock(lock, async () => {
      const state = this.readState(scope, cwd, id);
      if (!state) return { removed: false, dataPreserved: false };
      this.hydrateState(state, scope, cwd);
      const preserveData = options.preserveData !== false;
      const stableId = `${scope}:${id}`;
      const dependents = this.listInstalled(scope, cwd)
        .filter((item) => item.id !== id && (item.requires || []).includes(stableId))
        .map((item) => item.id);
      if (dependents.length > 0 && options.force !== true) {
        throw distributionError(
          'EXTENSION_REQUIRED_BY',
          `扩展仍被依赖：${dependents.join(', ')}`,
          { dependents },
        );
      }
      const workspaceBoundary = scope === 'project'
        ? (fs.existsSync(cwd) ? fs.realpathSync(cwd) : path.resolve(cwd))
        : this.userDataPath;
      const codeDirectory = path.join(this.codeRoot(scope, cwd), id);
      if (fs.existsSync(codeDirectory)) {
        ensureContainedDirectory(codeDirectory, workspaceBoundary);
      }
      const result = {
        removed: true,
        dataPreserved: preserveData && fs.existsSync(state.dataPath),
        dataPath: state.dataPath,
      };
      this.removeManagedPathsForUninstall({
        id,
        stableId,
        scope,
        cwd,
        commit: options.commit,
        entries: [
          { target: codeDirectory, boundary: workspaceBoundary },
          { target: this.stateFile(scope, cwd, id), boundary: this.userDataPath },
          ...(!preserveData ? [{ target: state.dataPath, boundary: this.userDataPath }] : []),
        ],
      });
      return result;
    });
  }

  async checkUpdates(options = {}) {
    const { scope, cwd } = this.installTarget(options.scope, options.cwd);
    const installed = this.listInstalledDetailed(scope, cwd);
    const queue = installed.installed.filter((item) => (
      typeof item.source === 'string'
      && (
        item.source.startsWith('registry:')
        || item.source.startsWith('github:')
        || item.source.startsWith('official:')
        || /^https:\/\//i.test(item.source)
      )
    ));
    const updates = [];
    let index = 0;
    const worker = async () => {
      while (index < queue.length) {
        const currentIndex = index;
        index += 1;
        const item = queue[currentIndex];
        try {
          const preview = await this.prepare(item.source, {
            scope,
            cwd,
            registryUrl: options.registryUrl,
            allowPrerelease: options.allowPrerelease === true,
          });
          try {
            const available = compareSemver(preview.version, item.version) > 0;
            updates[currentIndex] = {
              id: item.id,
              name: item.name,
              installedVersion: item.version,
              latestVersion: preview.version,
              source: item.source,
              status: available ? 'update-available' : 'current',
              updateAvailable: available,
              requiresCapabilityConsent: preview.requiresCapabilityConsent,
              addedPermissions: preview.addedPermissions,
              addedProviderAccess: preview.addedProviderAccess,
              addedRequirements: preview.addedRequirements,
              executableExpansion: preview.executableExpansion,
            };
          } finally {
            this.disposePrepared(preview.token, { allowClaimed: true });
          }
        } catch (error) {
          updates[currentIndex] = {
            id: item.id,
            name: item.name,
            installedVersion: item.version,
            source: item.source,
            status: 'error',
            updateAvailable: false,
            message: error instanceof Error ? error.message : String(error),
            code: error?.code,
          };
        }
      }
    };
    await Promise.all(Array.from(
      { length: Math.min(3, queue.length) },
      () => worker(),
    ));
    return {
      scope,
      checkedAt: this.now(),
      updates: updates.filter(Boolean),
      errors: installed.errors,
      skipped: installed.installed
        .filter((item) => !queue.some((candidate) => candidate.id === item.id))
        .map((item) => ({
          id: item.id,
          installedVersion: item.version,
          reason: '这个安装来源不能自动检查更新',
        })),
    };
  }

  async pack(sourceDirectory, options = {}) {
    return createExtensionPackage(sourceDirectory, {
      ...options,
      normalizeManifest: this.normalizeManifest,
      limits: this.limits,
    });
  }

  async prunePrepared() {
    const now = this.now();
    for (const [token, prepared] of this.prepared) {
      if (prepared.expiresAt < now) this.disposePrepared(token);
    }
    if (!fs.existsSync(this.quarantineRoot)) return;
    for (const entry of fs.readdirSync(this.quarantineRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || this.prepared.has(entry.name)) continue;
      const candidate = path.join(this.quarantineRoot, entry.name);
      try {
        const stat = fs.statSync(candidate);
        if (now - stat.mtimeMs > PREPARED_TTL_MS) fs.rmSync(candidate, { recursive: true, force: true });
      } catch {
        // A concurrent installer may have just moved or removed the quarantine.
      }
    }
    removeDirectoryIfEmpty(this.quarantineRoot);
    removeDirectoryIfEmpty(path.dirname(this.quarantineRoot));
    removeDirectoryIfEmpty(path.dirname(path.dirname(this.quarantineRoot)));
  }
}

function createExtensionDistributionService(options) {
  return new ExtensionDistributionService(options);
}

module.exports = {
  ExtensionDistributionError,
  ExtensionDistributionService,
  INSTALL_STATE_VERSION,
  REGISTRY_SCHEMA_VERSION,
  createExtensionDistributionService,
  removeManagedExtensionPaths,
  EXTENSION_METADATA_KEYS,
  parseChecksumFile,
  selectRegistryVersion,
  VERSION_METADATA_KEYS,
  validateRegistry,
};
