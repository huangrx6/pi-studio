'use strict';

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SAFE_GITHUB_PART = /^[A-Za-z0-9_.-]{1,100}$/;
const SAFE_GITHUB_REF = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/;
const EXTENSION_REFERENCE_PATTERN = /^(?:builtin|user|project):[a-z0-9][a-z0-9._-]{1,63}$/;
const PUBLISHER_KEY_ID_PATTERN = /^sha256:[a-f0-9]{64}$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

class ExtensionDistributionError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ExtensionDistributionError';
    this.code = code;
    this.details = details;
  }
}

function distributionError(code, message, details) {
  return new ExtensionDistributionError(code, message, details);
}

function assertSafeExtensionId(id) {
  if (typeof id !== 'string' || !SAFE_ID.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)) {
    throw distributionError('INVALID_EXTENSION_ID', '扩展 ID 无效');
  }
  return id;
}

function normalizeSha256(value, label = 'SHA-256') {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value.toLowerCase())) {
    throw distributionError('INVALID_INTEGRITY', `${label} 必须是 64 位十六进制字符串`);
  }
  return value.toLowerCase();
}

function normalizeMetadataText(value, label, maximum, required = false) {
  if (value === undefined && !required) return undefined;
  if (
    typeof value !== 'string'
    || !value.trim()
    || value.length > maximum
    || CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    throw distributionError(
      'INVALID_REGISTRY',
      `${label} 必须是 1–${maximum} 个字符且不含控制字符的字符串`,
    );
  }
  return value.trim();
}

function normalizeDateTime(value, label, required = false) {
  if (value === undefined && !required) return undefined;
  if (
    typeof value !== 'string'
    || !value
    || value.length > 64
    || CONTROL_CHARACTER_PATTERN.test(value)
    || !Number.isFinite(Date.parse(value))
  ) {
    throw distributionError('INVALID_REGISTRY', `${label} 必须是有效日期时间`);
  }
  return new Date(value).toISOString();
}

function normalizeHttpsMetadataUrl(value, label) {
  if (value === undefined) return undefined;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw distributionError('INVALID_REGISTRY', `${label} 不是 URL`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || value.length > 2_000) {
    throw distributionError('INVALID_REGISTRY', `${label} 必须是无凭据的 HTTPS URL`);
  }
  return parsed.toString();
}

module.exports = {
  COMMIT_PATTERN,
  CONTROL_CHARACTER_PATTERN,
  EXTENSION_REFERENCE_PATTERN,
  ExtensionDistributionError,
  PUBLISHER_KEY_ID_PATTERN,
  SAFE_GITHUB_PART,
  SAFE_GITHUB_REF,
  SAFE_ID,
  assertSafeExtensionId,
  distributionError,
  normalizeDateTime,
  normalizeHttpsMetadataUrl,
  normalizeMetadataText,
  normalizeSha256,
};
