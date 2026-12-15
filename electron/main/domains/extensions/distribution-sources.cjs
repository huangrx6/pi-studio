'use strict';

const { systemFetch } = require('../../core/http-fetch.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { isPathInside, pathExists, readJsonFile } = require('./distribution-files.cjs');
const { parseChecksumFile, selectRegistryVersion, validateRegistry } = require('./distribution-registry.cjs');
const {
  COMMIT_PATTERN, ExtensionDistributionError, SAFE_GITHUB_PART, SAFE_GITHUB_REF,
  assertSafeExtensionId, distributionError, normalizeSha256,
} = require('./distribution-validation.cjs');
const { sha256 } = require('./extension-archive.cjs');
const { parseSemver } = require('./extension-semver.cjs');

const MAX_REDIRECTS = 5;
const MAX_CHECKSUM_BYTES = 1024 * 1024;
const MAX_GITHUB_JSON_BYTES = 4 * 1024 * 1024;

// Resolve sources and verify download bytes without access to installation state.
class DistributionSources {
  constructor(options, appVersion, limits) {
    this.appVersion = appVersion;
    this.limits = limits;
    this.fetchImpl = options.fetchImpl || systemFetch;
    if (typeof this.fetchImpl !== 'function') throw new Error('当前运行时不支持 fetch');
    this.registryUrl = options.registryUrl;
    this.officialRoot = typeof options.officialRoot === 'string' && options.officialRoot
      ? path.resolve(options.officialRoot)
      : undefined;
    this.githubApiBase = (options.githubApiBase || 'https://api.github.com').replace(/\/$/, '');
    this.githubToken = typeof options.githubToken === 'string' ? options.githubToken : undefined;
    this.allowInsecureLocalhost = options.allowInsecureLocalhost === true;
    this.requestTimeoutMs = options.requestTimeoutMs || 30_000;
  }

  async request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    let currentUrl = String(url);
    try {
      for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
        this.assertSecureUrl(currentUrl, '请求地址');
        const response = await this.fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': `Pi-Studio/${this.appVersion} extension-installer`,
            ...(options.headers || {}),
          },
          signal,
        });
        if (![301, 302, 303, 307, 308].includes(response?.status)) return response;
        if (redirects === MAX_REDIRECTS) {
          throw distributionError('TOO_MANY_REDIRECTS', `请求重定向超过 ${MAX_REDIRECTS} 次：${url}`);
        }
        const location = response.headers?.get?.('location');
        if (!location) {
          throw distributionError('INVALID_REDIRECT', `请求返回了没有 Location 的重定向：${currentUrl}`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        this.assertSecureUrl(currentUrl, '重定向地址');
      }
      throw distributionError('TOO_MANY_REDIRECTS', `请求重定向超过 ${MAX_REDIRECTS} 次：${url}`);
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw distributionError('NETWORK_TIMEOUT', `请求超时：${url}`);
      }
      if (error instanceof ExtensionDistributionError) throw error;
      throw distributionError('NETWORK_ERROR', `请求失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async readResponse(response, maximum, label) {
    if (!response || typeof response !== 'object') {
      throw distributionError('INVALID_RESPONSE', `${label} 没有返回有效响应`);
    }
    if (!response.ok) {
      throw distributionError('HTTP_ERROR', `${label} 请求失败：HTTP ${response.status || 'unknown'}`);
    }
    const finalUrl = response.url || '';
    if (finalUrl && /^http:/i.test(finalUrl) && !this.isAllowedInsecureUrl(finalUrl)) {
      throw distributionError('INSECURE_REDIRECT', `${label} 被重定向到非 HTTPS 地址`);
    }
    const contentLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maximum) {
      throw distributionError('RESPONSE_TOO_LARGE', `${label} 超过 ${maximum} 字节上限`);
    }
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maximum) {
          try { await reader.cancel(); } catch { /* ignore cancellation failure */ }
          throw distributionError('RESPONSE_TOO_LARGE', `${label} 超过 ${maximum} 字节上限`);
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    }
    if (typeof response.arrayBuffer === 'function') {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > maximum) {
        throw distributionError('RESPONSE_TOO_LARGE', `${label} 超过 ${maximum} 字节上限`);
      }
      return buffer;
    }
    throw distributionError('INVALID_RESPONSE', `${label} 响应正文不可读取`);
  }

  isAllowedInsecureUrl(value) {
    if (!this.allowInsecureLocalhost) return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:'
        && ['127.0.0.1', '::1', 'localhost'].includes(parsed.hostname);
    } catch {
      return false;
    }
  }

  assertSecureUrl(value, label = 'URL') {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw distributionError('INVALID_URL', `${label} 不是有效 URL`);
    }
    if (parsed.username || parsed.password) {
      throw distributionError('INVALID_URL', `${label} 不能包含用户名或密码`);
    }
    if (parsed.protocol !== 'https:' && !this.isAllowedInsecureUrl(parsed.toString())) {
      throw distributionError('INSECURE_URL', `${label} 必须使用 HTTPS`);
    }
    return parsed;
  }

  async fetchJson(url, label, headers = {}) {
    const response = await this.request(url, { headers });
    const body = await this.readResponse(response, MAX_GITHUB_JSON_BYTES, label);
    try {
      const value = JSON.parse(body.toString('utf8'));
      if (!value || typeof value !== 'object') throw new Error('不是对象');
      return value;
    } catch (error) {
      throw distributionError('INVALID_JSON', `${label} 返回了无效 JSON：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async loadRegistry(location) {
    const registryLocation = location || this.registryUrl;
    if (!registryLocation) throw distributionError('REGISTRY_REQUIRED', '未配置扩展 registry URL');
    let raw;
    if (fs.existsSync(registryLocation)) {
      raw = readJsonFile(registryLocation, '扩展 registry');
    } else {
      const parsed = this.assertSecureUrl(registryLocation, 'registry URL');
      raw = await this.fetchJson(parsed.toString(), '扩展 registry');
    }
    return validateRegistry(raw);
  }

  parseGithubSource(source) {
    const match = /^github:([^/@]+)\/([^@]+)@(.+)$/.exec(source);
    if (!match || !SAFE_GITHUB_PART.test(match[1]) || !SAFE_GITHUB_PART.test(match[2]) || !SAFE_GITHUB_REF.test(match[3])) {
      throw distributionError(
        'INVALID_GITHUB_SOURCE',
        'GitHub 来源格式必须为 github:owner/repo@latest、tag 或 commit',
      );
    }
    return { owner: match[1], repo: match[2], ref: match[3] };
  }

  githubHeaders() {
    const headers = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.githubToken) headers.Authorization = `Bearer ${this.githubToken}`;
    return headers;
  }

  async resolveGithubCommit(owner, repo, ref) {
    const response = await this.request(
      `${this.githubApiBase}/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`,
      { headers: this.githubHeaders() },
    );
    const body = await this.readResponse(response, MAX_GITHUB_JSON_BYTES, 'GitHub commit');
    let value;
    try { value = JSON.parse(body.toString('utf8')); } catch {
      throw distributionError('INVALID_GITHUB_RESPONSE', 'GitHub commit 返回了无效 JSON');
    }
    const commit = typeof value.sha === 'string' ? value.sha.toLowerCase() : '';
    if (!COMMIT_PATTERN.test(commit)) {
      throw distributionError('INVALID_GITHUB_RESPONSE', 'GitHub commit 没有返回固定 commit SHA');
    }
    return commit;
  }

  async resolveGithub(source) {
    const { owner, repo, ref } = this.parseGithubSource(source);
    let release;
    try {
      release = await this.fetchJson(
        ref === 'latest'
          ? `${this.githubApiBase}/repos/${owner}/${repo}/releases/latest`
          : `${this.githubApiBase}/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(ref)}`,
        ref === 'latest' ? 'GitHub latest Release' : 'GitHub Release',
        this.githubHeaders(),
      );
    } catch (error) {
      if (!/HTTP 404/.test(error?.message || '')) throw error;
    }
    if (release) {
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const archives = assets.filter((asset) => (
        typeof asset?.name === 'string'
        && /\.pi-extension\.zip$/i.test(asset.name)
        && typeof asset.browser_download_url === 'string'
      ));
      if (archives.length !== 1) {
        throw distributionError(
          'INVALID_GITHUB_RELEASE',
          `GitHub Release ${ref} 必须发布且只发布一个 .pi-extension.zip`,
        );
      }
      const archive = archives[0];
      let expectedSha256 = /^sha256:([a-f0-9]{64})$/i.exec(archive.digest || '')?.[1]?.toLowerCase();
      const checksumAssets = assets.filter((asset) => (
        typeof asset?.name === 'string'
        && /^(?:sha256sums|checksums)(?:\.txt)?$/i.test(asset.name)
        && typeof asset.browser_download_url === 'string'
      ));
      if (!expectedSha256 && checksumAssets.length > 0) {
        for (const checksumAsset of checksumAssets) {
          const response = await this.request(checksumAsset.browser_download_url);
          const body = await this.readResponse(response, MAX_CHECKSUM_BYTES, 'GitHub checksums');
          const hash = parseChecksumFile(body.toString('utf8'), archive.name);
          if (hash) {
            expectedSha256 = hash;
            break;
          }
        }
      }
      if (!expectedSha256) {
        throw distributionError(
          'MISSING_REMOTE_INTEGRITY',
          `GitHub Release ${ref} 的扩展包缺少 SHA-256 digest 或 checksums 文件`,
        );
      }
      return {
        kind: 'github-release',
        uri: archive.browser_download_url,
        resolvedRef: release.tag_name || ref,
        stableSource: source,
        expectedSha256,
        needsDownload: true,
        requireIntegrity: true,
        publisher: release.author?.login || owner,
      };
    }

    if (ref === 'latest') {
      throw distributionError(
        'INVALID_GITHUB_RELEASE',
        `GitHub 仓库 ${owner}/${repo} 没有可用的 latest Release`,
      );
    }
    const commit = COMMIT_PATTERN.test(ref)
      ? ref
      : await this.resolveGithubCommit(owner, repo, ref);
    return {
      kind: 'github-commit',
      uri: `https://codeload.github.com/${owner}/${repo}/zip/${commit}`,
      resolvedRef: commit,
      stableSource: source,
      needsDownload: true,
      requireIntegrity: false,
      publisher: owner,
    };
  }

  async resolveRegistry(source, options = {}) {
    const match = /^registry:([a-z0-9][a-z0-9._-]{1,63})(?:@(.+))?$/.exec(source);
    if (!match) throw distributionError('INVALID_REGISTRY_SOURCE', 'registry 来源格式必须为 registry:id@version');
    const registry = await this.loadRegistry(options.registryUrl);
    const requestedVersion = match[2] ? parseSemver(match[2]).raw : undefined;
    const entry = selectRegistryVersion(
      registry,
      match[1],
      requestedVersion,
      this.appVersion,
      options,
    );
    return {
      kind: 'registry',
      uri: entry.download,
      resolvedRef: `${match[1]}@${entry.version}`,
      stableSource: `registry:${match[1]}`,
      expectedSha256: entry.sha256,
      expectedSize: entry.size,
      needsDownload: true,
      requireIntegrity: true,
      publisher: registry.extensions.find((item) => item.id === match[1])?.publisher,
      publisherKey: registry.extensions.find((item) => item.id === match[1])?.publisherKey,
      publisherKeyId: registry.extensions.find((item) => item.id === match[1])?.publisherKeyId,
    };
  }

  resolveOfficial(source) {
    const match = /^official:([a-z0-9][a-z0-9._-]{1,63})$/.exec(source);
    if (!match) {
      throw distributionError('INVALID_OFFICIAL_SOURCE', '官方扩展来源格式必须为 official:id');
    }
    if (!this.officialRoot) {
      throw distributionError('OFFICIAL_CATALOG_UNAVAILABLE', '当前构建没有提供官方扩展目录');
    }
    const id = assertSafeExtensionId(match[1]);
    const directory = path.join(this.officialRoot, id);
    if (!pathExists(directory) || !fs.lstatSync(directory).isDirectory()) {
      throw distributionError('OFFICIAL_EXTENSION_NOT_FOUND', `官方扩展目录中不存在：${id}`);
    }
    const realRoot = fs.realpathSync(this.officialRoot);
    const realDirectory = fs.realpathSync(directory);
    if (!isPathInside(realRoot, realDirectory)) {
      throw distributionError('UNSAFE_MANAGED_PATH', '官方扩展目录越过了应用资源边界');
    }
    return {
      id,
      directory: realDirectory,
      stableSource: source,
    };
  }

  directHttpsSource(source, options) {
    const parsed = this.assertSecureUrl(source, '扩展下载 URL');
    const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
    const fragmentHash = fragment.get('sha256');
    const expected = options.expectedSha256 || fragmentHash;
    if (!expected) {
      throw distributionError(
        'MISSING_REMOTE_INTEGRITY',
        'HTTPS 扩展 URL 必须通过 expectedSha256 或 #sha256=<digest> 提供外部摘要',
      );
    }
    if (options.expectedSha256 && fragmentHash
      && normalizeSha256(options.expectedSha256) !== normalizeSha256(fragmentHash)) {
      throw distributionError('INVALID_INTEGRITY', 'URL 与 expectedSha256 给出了不同的摘要');
    }
    parsed.hash = '';
    return {
      kind: 'https',
      uri: parsed.toString(),
      resolvedRef: parsed.toString(),
      stableSource: source,
      expectedSha256: normalizeSha256(expected),
      needsDownload: true,
      requireIntegrity: true,
    };
  }

  async downloadSource(source, options = {}) {
    const response = await this.request(source.uri, { signal: options.signal });
    const archive = await this.readResponse(response, this.limits.maxArchiveBytes, '扩展包');
    if (source.expectedSize !== undefined && archive.length !== source.expectedSize) {
      throw distributionError(
        'INTEGRITY_MISMATCH',
        `扩展包长度不一致：期望 ${source.expectedSize}，实际 ${archive.length}`,
      );
    }
    const digest = sha256(archive);
    if (source.expectedSha256 && digest !== source.expectedSha256) {
      throw distributionError(
        'INTEGRITY_MISMATCH',
        `扩展包 SHA-256 不一致：期望 ${source.expectedSha256}，实际 ${digest}`,
      );
    }
    return { archive, digest };
  }
}

module.exports = { DistributionSources };
