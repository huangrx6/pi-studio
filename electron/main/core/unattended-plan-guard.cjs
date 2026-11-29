/**
 * Compatibility facade over `plan-permission-policy.cjs` for unattended
 * scheduled plan runs.
 *
 * Delegates all tool classification, strict allowlist checks, and Rule B
 * 3-way exfiltration guards to `plan-permission-policy.cjs` so there is a
 * single authoritative classification table across runtime, audit, and tests.
 */

const {
  INTERACTIVE_TOOLS,
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  classifyBashCapability,
  classifyToolForPlan,
  evaluateUnattendedPlanPolicy,
} = require('./plan-permission-policy.cjs');

function classifyToolCapability(call) {
  return classifyToolForPlan(call);
}

/**
 * Evaluate whether an unattended (`trigger === 'scheduled'`) plan run must block
 * this tool call under the run's frozen `configSnapshot` allowlist and Rule B.
 * Returns `null` when allowed, or `{ category, reason, block, ... }` when blocked.
 */
function evaluateUnattendedScheduledGuard(call, options = {}) {
  const verdict = evaluateUnattendedPlanPolicy({
    call,
    configSnapshot: options.configSnapshot,
    effectiveOutputDir: options.effectiveOutputDir,
    availableTools: options.availableTools,
    storageOptions: options.storageOptions,
  });
  if (verdict.allowed) return null;
  return {
    category: verdict.category,
    reason: verdict.reason,
    block: verdict.block,
    exfiltration: verdict.exfiltration,
  };
}

module.exports = {
  INTERACTIVE_TOOLS,
  MANUAL_PLAN_CONFIRM_TIMEOUT_MS,
  classifyBashCapability,
  classifyToolCapability,
  evaluateUnattendedScheduledGuard,
};
