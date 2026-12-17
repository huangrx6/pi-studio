import { flushSync } from 'react-dom';

type Region = 'project' | 'workspace' | 'capabilities' | 'settings';
let active: ViewTransition | undefined;

/**
 * Only snapshot the changing surface. Run draft checks before this call, and
 * start data requests without awaiting them while the browser holds the frame.
 */
export function changeStudioPage(region: Region, commit: () => void) {
  const root = document.documentElement;
  active?.skipTransition();
  active = undefined;
  delete root.dataset.pageTransition;
  if (!document.startViewTransition || root.dataset.reducedMotion === 'true'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    || document.visibilityState !== 'visible' || document.querySelector('dialog:modal:not(.spatial-drawer)')) {
    commit();
    return;
  }

  root.dataset.pageTransition = region;
  const transition = document.startViewTransition(() => {
    // skipTransition still runs its update callback. A newer click owns the route.
    if (active === transition) flushSync(commit);
  });
  active = transition;
  // Chromium rejects ready when a second navigation skips a pending snapshot.
  void transition.ready.catch(() => {});
  const release = () => {
    if (active !== transition) return;
    active = undefined;
    delete root.dataset.pageTransition;
  };
  void transition.finished.then(release, release);
  return transition.updateCallbackDone;
}
