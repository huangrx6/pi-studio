/**
 * The agent stage is a native WebContentsView layered above the whole tool renderer, so any tool-view-level
 * overlay rendered in the DOM (menus, toasts, dialogs) would be covered. The stage is hidden while one is open.
 * BrowserPanel's own popups live inside the stage renderer and are not affected.
 */
const TOOL_VIEW_OVERLAY_SELECTOR = '[role="menu"], .pi-toast-layer, dialog[open], [role="dialog"]:not([hidden])';

export function isToolViewOverlayPresent(root: ParentNode = document): boolean {
  return Boolean(root.querySelector(TOOL_VIEW_OVERLAY_SELECTOR));
}
