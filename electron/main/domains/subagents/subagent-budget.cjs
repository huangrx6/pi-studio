/**
 * Pure subagent budget projection shared by settings and the runtime guard.
 *
 * Keep settled usage separate from reserved and unconfirmed estimates. Zero disables a limit.
 */

function nonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function evaluateSubagentBudget(config = {}, usage = {}) {
  const tokens = nonNegative(usage.tokens);
  const costUsd = nonNegative(usage.costUsd ?? usage.cost);
  const requests = nonNegative(usage.requests);
  const budgetTokens = nonNegative(config.budgetTokens);
  const budgetCostUsd = nonNegative(config.budgetCostUsd);
  const budgetAction = config.budgetAction === 'stop' ? 'stop' : 'warn';
  const reservedTokens = nonNegative(usage.reservedTokens), reservedCostUsd = nonNegative(usage.reservedCostUsd);
  const unconfirmedTokens = nonNegative(usage.unconfirmedTokens), unconfirmedCostUsd = nonNegative(usage.unconfirmedCostUsd);
  return {
    reservedTokens, reservedCostUsd, unconfirmedTokens, unconfirmedCostUsd,
    tokens,
    costUsd,
    requests,
    budgetTokens,
    budgetCostUsd,
    budgetAction,
    exceeded: Boolean(
      (budgetTokens > 0 && tokens + reservedTokens + unconfirmedTokens >= budgetTokens)
      || (budgetCostUsd > 0 && costUsd + reservedCostUsd + unconfirmedCostUsd >= budgetCostUsd)
    ),
  };
}

module.exports = {
  evaluateSubagentBudget,
};
