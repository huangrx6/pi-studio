import { flushSync } from 'react-dom';
import type { ToolWindowState } from '../../types/tool-window';

function activeGroup(state: ToolWindowState) {
  return state.groups.find(group => group.context.key === state.key);
}

// IPC also publishes titles, URLs and agent progress. Only moving between tabs
// in the same visible surface should take a snapshot.
export function createToolStateReceiver(commit: (state: ToolWindowState) => void) {
  let current: ToolWindowState | undefined;
  let transition: ViewTransition | undefined;
  let pending: ToolWindowState | undefined;

  function cancel() {
    transition?.skipTransition();
    transition = undefined;
    pending = undefined;
  }

  function receive(next: ToolWindowState) {
    const before = current && activeGroup(current);
    const after = activeGroup(next);
    const sameSurface = current?.visible && next.visible && !next.browserStage
      && current.detached === next.detached && !current.closing && !next.closing
      && current.detachedTitleBar === next.detachedTitleBar
      && before && after && before.mountId === after.mountId;
    current = next;
    if (!sameSurface) {
      cancel();
      commit(next);
      return;
    }
    // Coalesce updates while Chromium is capturing the old frame. A skipped
    // transition still invokes its callback, so never commit a stale snapshot.
    if (pending) {
      pending = next;
      return;
    }
    if (before.active === after.active) {
      commit(next);
      return;
    }
    cancel();
    if (!document.startViewTransition || document.visibilityState !== 'visible'
      || document.documentElement.dataset.reducedMotion === 'true'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches
      || document.documentElement.matches(':active-view-transition-type(weave-theme)')
      || after.tabs.some(tab => tab.id === after.active && tab.agentOwnerKey)) {
      commit(next);
      return;
    }
    pending = next;
    const change = document.startViewTransition({
      types: ['tool-content'],
      update: () => {
        if (transition !== change || !pending) return;
        const latest = pending;
        pending = undefined;
        flushSync(() => commit(latest));
      },
    });
    transition = change;
    void change.ready.catch(() => {});
    const release = () => { if (transition === change) transition = undefined; };
    void change.finished.then(release, release);
  }
  return { receive, cancel };
}
