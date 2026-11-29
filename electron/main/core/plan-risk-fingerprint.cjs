/**
 * Risk acknowledgment fingerprint engine for Scheduled Plans.
 *
 * Captures every security-relevant dimension of an unattended plan:
 * - `policyVersion`: bumps whenever Pi Studio's unattended security policy changes
 * - `projectCwd`, `workdir`, `outputDir`
 * - `unmanagedRoots`: canonical sorted list of non-managed extra `readRoots`
 * - `promptSha256`: SHA-256 of the plan prompt so prompt edits invalidate prior ack
 * - `modelRef`: fixed model reference so switching models invalidates prior ack
 * - `mode`, full `capabilities` matrix (including `local_write`), and `allowUnmanagedReadWithShell`
 *
 * Whenever a plan requires elevated risk confirmation and its stored
 * `riskAckFingerprint` or `riskPolicyVersion` does not match, the plan
 * transitions into `needs_confirmation` and unattended scheduled runs are
 * blocked until the user explicitly re-confirms.
 */

const path = require('node:path');
const { createHash } = require('node:crypto');
const { isManagedPlanPath } = require('./plan-storage.cjs');
const {
  PLAN_CAPABILITY_KEYS,
  normalizePlanPermissionPolicy,
} = require('./plan-permission-policy.cjs');

/** Bump whenever unattended plan policy semantics tighten or change. */
const RISK_POLICY_VERSION = 1;

function sha256Hex(value) {
  return createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function normalizeAbsolute(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  return path.resolve(value.trim());
}

function extractUnmanagedRoots(readRoots, storageOptions) {
  if (!Array.isArray(readRoots) || !readRoots.length) return [];
  const unique = new Set();
  for (const item of readRoots) {
    const resolved = normalizeAbsolute(item);
    if (!resolved) continue;
    if (!isManagedPlanPath(resolved, storageOptions)) {
      unique.add(resolved);
    }
  }
  return [...unique].sort();
}

function parseJsonSafe(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw) return fallback;
  try { return JSON.parse(raw); }
  catch { return fallback; }
}

/**
 * Compute the canonical risk fingerprint and determine whether the plan
 * requires explicit human risk confirmation before unattended execution.
 */
function computePlanRiskFingerprint(input = {}, {
  policyVersion = RISK_POLICY_VERSION,
  storageOptions,
} = {}) {
  const projectCwd = input.projectCwd ?? input.project_cwd ?? null;
  const normalizedProjectCwd = projectCwd ? normalizeAbsolute(projectCwd) : null;
  const workdir = normalizeAbsolute(input.workdir || input.workspace || '');
  const outputDir = normalizeAbsolute(input.outputDir ?? input.output_dir ?? '');
  const readRoots = parseJsonSafe(input.readRoots ?? input.read_roots, []);
  const unmanagedRoots = extractUnmanagedRoots(readRoots, storageOptions);
  const prompt = String(input.prompt || '');
  const promptSha256 = sha256Hex(prompt);
  const modelRef = typeof (input.modelRef ?? input.model_ref) === 'string'
    ? String(input.modelRef ?? input.model_ref).trim()
    : '';
  const rawPolicy = parseJsonSafe(input.permissionPolicy ?? input.permission_policy, { mode: 'safe' });
  const effectivePolicy = normalizePlanPermissionPolicy(rawPolicy, {
    readRoots,
    storageOptions,
  });

  const capabilities = {};
  for (const key of PLAN_CAPABILITY_KEYS) {
    capabilities[key] = Boolean(effectivePolicy.allow[key]);
  }

  const canonicalPayload = {
    policyVersion: Number(policyVersion) || RISK_POLICY_VERSION,
    projectCwd: normalizedProjectCwd,
    workdir,
    outputDir,
    unmanagedRoots,
    promptSha256,
    modelRef,
    mode: effectivePolicy.mode,
    capabilities,
    allowUnmanagedReadWithShell: Boolean(effectivePolicy.allowUnmanagedReadWithShell),
  };

  const fingerprint = sha256Hex(JSON.stringify(canonicalPayload));

  // Determine elevated risks requiring explicit confirmation.
  const riskReasons = [];
  const hasNonManagedWorkdir = Boolean(workdir && !isManagedPlanPath(workdir, storageOptions));
  const hasNonManagedOutputDir = Boolean(outputDir && !isManagedPlanPath(outputDir, storageOptions));

  if (capabilities.shell) riskReasons.push('启用了命令执行（shell / bash，非 OS 级沙箱）');
  if (capabilities.external_write) riskReasons.push('启用了外部写入能力（external_write）');
  if (capabilities.messaging) riskReasons.push('启用了对外消息发送能力（messaging）');
  if (capabilities.external_read) riskReasons.push('启用了外部网络/MCP 读取能力（external_read）');
  if (capabilities.browser_interact) riskReasons.push('启用了浏览器交互能力（browser_interact）');
  if (capabilities.browser_external) riskReasons.push('启用了外部浏览器接管能力（browser_external）');
  if (capabilities.desktop_read || capabilities.desktop_control) {
    riskReasons.push('启用了桌面读取或界面操控能力（desktop）');
  }
  if (unmanagedRoots.length > 0) {
    riskReasons.push(`挂载了 ${unmanagedRoots.length} 个非托管额外可读目录`);
  }
  if (hasNonManagedOutputDir) {
    riskReasons.push(`指定了非托管外部输出目录（${outputDir}）`);
  }
  // In `safe` mode, writes are constrained to managed output/workdir. Writing directly
  // into a non-managed project workdir (`mode !== 'safe'` + `local_write`) is an elevated risk.
  if (capabilities.local_write && effectivePolicy.mode !== 'safe' && hasNonManagedWorkdir) {
    riskReasons.push('允许向项目工作目录写入本地文件（local_write）');
  }

  return {
    fingerprint,
    canonicalPayload,
    policyVersion: canonicalPayload.policyVersion,
    requiresConfirmation: riskReasons.length > 0,
    riskReasons,
    effectivePolicy,
  };
}

/**
 * Verify whether a plan's stored risk acknowledgment matches its current
 * canonical risk fingerprint and policy version.
 */
function verifyPlanRiskAcknowledgment(planLike = {}, {
  policyVersion = RISK_POLICY_VERSION,
  storageOptions,
} = {}) {
  const computed = computePlanRiskFingerprint(planLike, { policyVersion, storageOptions });
  const acknowledgedFingerprint = String(
    planLike.riskAckFingerprint ?? planLike.risk_ack_fingerprint ?? '',
  ).trim();
  const acknowledgedPolicyVersion = Number(
    planLike.riskPolicyVersion ?? planLike.risk_policy_version ?? 0,
  ) || 0;

  if (!computed.requiresConfirmation) {
    return {
      ok: true,
      needsConfirmation: false,
      expectedFingerprint: computed.fingerprint,
      acknowledgedFingerprint,
      policyVersion: computed.policyVersion,
      acknowledgedPolicyVersion,
      reason: '',
      riskReasons: [],
      computed,
    };
  }

  if (!acknowledgedFingerprint) {
    return {
      ok: false,
      needsConfirmation: true,
      expectedFingerprint: computed.fingerprint,
      acknowledgedFingerprint,
      policyVersion: computed.policyVersion,
      acknowledgedPolicyVersion,
      reason: '该计划包含高风险无人值守能力，尚未完成风险确认。',
      riskReasons: computed.riskReasons,
      computed,
    };
  }

  if (acknowledgedPolicyVersion !== computed.policyVersion) {
    return {
      ok: false,
      needsConfirmation: true,
      expectedFingerprint: computed.fingerprint,
      acknowledgedFingerprint,
      policyVersion: computed.policyVersion,
      acknowledgedPolicyVersion,
      reason: `安全策略版本已升级（v${acknowledgedPolicyVersion} -> v${computed.policyVersion}），需重新确认计划风险。`,
      riskReasons: computed.riskReasons,
      computed,
    };
  }

  if (acknowledgedFingerprint !== computed.fingerprint) {
    return {
      ok: false,
      needsConfirmation: true,
      expectedFingerprint: computed.fingerprint,
      acknowledgedFingerprint,
      policyVersion: computed.policyVersion,
      acknowledgedPolicyVersion,
      reason: '计划的指令、模型、目录或权限配置已变更（风险指纹失配），需重新确认后才可定时运行。',
      riskReasons: computed.riskReasons,
      computed,
    };
  }

  return {
    ok: true,
    needsConfirmation: false,
    expectedFingerprint: computed.fingerprint,
    acknowledgedFingerprint,
    policyVersion: computed.policyVersion,
    acknowledgedPolicyVersion,
    reason: '',
    riskReasons: computed.riskReasons,
    computed,
  };
}

module.exports = {
  RISK_POLICY_VERSION,
  computePlanRiskFingerprint,
  extractUnmanagedRoots,
  sha256Hex,
  verifyPlanRiskAcknowledgment,
};
