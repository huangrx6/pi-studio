/**
 * Public domain boundary for Plans (`electron/main/domains/plans`).
 * Cross-domain consumers depend ONLY on this entrypoint.
 */

const { defineLazyFacade } = require('../../core/domain-facade.cjs');
const {
  PLAN_ICON_EXTENSIONS,
  PLAN_ICON_HOST,
  discardPlanIconMedia,
  importPlanIconMedia,
  isPlanIconUrl,
  planIconMimeTypeForPath,
  resolvePlanIconMediaPath,
} = require('./plan-icon-media.cjs');

module.exports = defineLazyFacade({
  PLAN_ICON_EXTENSIONS,
  PLAN_ICON_HOST,
  discardPlanIconMedia,
  importPlanIconMedia,
  isPlanIconUrl,
  planIconMimeTypeForPath,
  resolvePlanIconMediaPath,
}, [
  [() => require('./plan-action-audit.cjs'), [
    'beginPlanActionAudit',
    'checkPlanActionLock',
    'completePlanActionAudit',
    'extractRedactedActionTarget',
    'isAuditedExternalAction',
    'recordBlockedPlanAction',
  ]],
  [() => require('./plan-permission-policy.cjs'), [
    'MANUAL_PLAN_CONFIRM_TIMEOUT_MS',
    'evaluateUnattendedPlanPolicy',
  ]],
  [() => require('./plan-path-boundary.cjs'), [
    'validatePlanToolPathCall',
  ]],
  [() => require('./plan-storage.cjs'), [
    'isManagedPlanPath',
  ]],
  [() => require('./scheduler.cjs'), [
    'planScheduler',
  ]],
]);
