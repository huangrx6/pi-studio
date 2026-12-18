export const MIN_PANEL_WIDTH = 340;
export const MIN_SPLIT_WIDTH = 780;

// Existing explicit pixel preferences survive window and sidebar changes.
// With no preference the inspector follows the workspace, leaving room for the source.
export function normalizePanelWidth(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.max(MIN_PANEL_WIDTH, Math.round(value))
    : null;
}

export function panelDimensions(available: number, preferred: number | null) {
  const compact = available < MIN_SPLIT_WIDTH;
  const panelMaxWidth = compact ? available : Math.min(available - 390, Math.floor(available * .56));
  const panelWidth = compact ? available : Math.min(preferred ?? Math.round(available * .46), panelMaxWidth);
  return { compact, panelMaxWidth, panelWidth };
}
