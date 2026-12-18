import { flushSync } from 'react-dom';

import { motionEnabled } from './motion';
export { motionEnabled } from './motion';

type Region = 'project' | 'workspace' | 'capabilities' | 'settings' | 'rail' | 'panel';
let active: ViewTransition | undefined;
let committing = false;
let routeRevision = 0;

function skipSnapshot() {
  active?.skipTransition();
  active = undefined;
  delete document.documentElement.dataset.pageTransition;
  delete document.documentElement.dataset.spaceDirection;
}

export function cancelStudioPageTransition() {
  routeRevision++;
  skipSnapshot();
}

export function changePanelSelection<T>(current: T, next: T, select: (value: T) => void) {
  if (current === next) return;
  // A stable inspector owns its body transition. Do not snapshot the source
  // list on every selection. Booleans can change the file pane layout.
  if (typeof current === 'string' && current && typeof next === 'string' && next
    && document.querySelector('.studio-panel-frame:not([data-mode="source"]) > .pi-side-drawer')) {
    select(next);
    return;
  }
  void changeStudioPage('panel', () => select(next));
}

// Give a lazy module and its first local read one bounded opportunity to finish.
// Never wait on a loading mask in a preserved, hidden workspace.
function waitForContent() {
  const workspace = document.querySelector('.spatial-workspace');
  const loading = () => workspace?.querySelector('.spatial-settings-page .page-mask[data-loading=true], .spatial-base:not([hidden]) .page-mask[data-loading=true]');
  if (!workspace || !loading()) return;
  return new Promise<void>(resolve => {
    const finish = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      resolve();
    };
    const observer = new MutationObserver(() => { if (!loading()) finish(); });
    const timer = window.setTimeout(finish, 120);
    observer.observe(workspace, { attributes: true, attributeFilter: ['data-loading'], subtree: true, childList: true });
  });
}


/** Capture the stable outer bounds, then commit the target grid before the first animated frame.
 * Run draft/permission checks before calling. Nested panels join their parent's update. */
export function changeStudioPage(region: Region, commit: () => void) {
  if (committing) {
    commit();
    return;
  }
  const root = document.documentElement;
  const navigation = region !== 'rail' && region !== 'panel';
  if (navigation) routeRevision++;
  const revision = routeRevision;
  skipSnapshot();
  if (!document.startViewTransition || !motionEnabled() || document.querySelector('dialog:modal:not(.spatial-drawer)')) {
    commit();
    return;
  }

  const rail = region === 'workspace' ? document.querySelector<HTMLElement>('.studio-sidebar') : null;
  const previous = Number(rail?.dataset.spaceIndex);
  root.dataset.pageTransition = region;
  const transition = document.startViewTransition(() => {
    // skipTransition still runs its update callback. Drop stale routes, but never
    // lose independent rail toggles or a drawer's accepted close callback.
    if (navigation && revision !== routeRevision) return;
    committing = true;
    try {
      flushSync(commit);
    } finally {
      committing = false;
    }
    if (active !== transition) return;
    const next = Number(rail?.dataset.spaceIndex);
    if (rail?.isConnected && previous !== next) {
      root.dataset.spaceDirection = next > previous ? 'forward' : 'backward';
    }
    if (region === 'capabilities' || region === 'settings' || region === 'workspace') return waitForContent();
  });
  active = transition;
  void transition.ready.catch(() => {});
  const release = () => {
    if (active !== transition) return;
    active = undefined;
    delete root.dataset.pageTransition;
    delete root.dataset.spaceDirection;
  };
  void transition.finished.then(release, release);
  return transition.updateCallbackDone;
}
