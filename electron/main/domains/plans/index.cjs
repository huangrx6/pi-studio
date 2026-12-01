/**
 * Public domain boundary for Plans (`electron/main/domains/plans`).
 * Cross-domain consumers depend ONLY on this entrypoint.
 */

const {
  PLAN_ICON_EXTENSIONS,
  PLAN_ICON_HOST,
  discardPlanIconMedia,
  importPlanIconMedia,
  isPlanIconUrl,
  planIconMimeTypeForPath,
  resolvePlanIconMediaPath,
} = require('./plan-icon-media.cjs');

module.exports = {
  PLAN_ICON_EXTENSIONS,
  PLAN_ICON_HOST,
  discardPlanIconMedia,
  importPlanIconMedia,
  isPlanIconUrl,
  planIconMimeTypeForPath,
  resolvePlanIconMediaPath,
};
