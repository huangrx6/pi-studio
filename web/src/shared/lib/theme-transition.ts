type Theme = 'light' | 'dark';
type ThemeChange = {
  target: Theme;
  transition: ViewTransition;
  fade?: Animation;
};
let active: ThemeChange | undefined;

function paint(root: HTMLElement, theme: Theme) {
  if (root.dataset.theme === theme) return;
  const initial = !root.dataset.theme;
  root.dataset.theme = theme;
  if (initial) return;

  // Both snapshots need fully painted controls. Leave layout, opacity and keyframes alone.
  for (const motion of root.getAnimations({ subtree: true })) {
    if (motion instanceof CSSTransition && /^(?:color|.+-color|box-shadow|text-shadow|fill|stroke)$/.test(motion.transitionProperty)) {
      motion.finish();
    }
  }
}

export function applyWindowTheme(theme: Theme, root = document.documentElement) {
  if ((active?.target ?? root.dataset.theme) === theme) return;
  const doc = root.ownerDocument;
  if (!root.dataset.theme || !doc?.startViewTransition || doc.visibilityState !== 'visible'
    || root.dataset.pageTransition || root.dataset.reducedMotion === 'true'
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    || (active && !active.fade)) {
    active?.transition.skipTransition();
    active = undefined;
    paint(root, theme);
    return;
  }

  // A second click can reverse the same two surfaces without showing either endpoint first.
  if (active?.fade) {
    active.target = theme;
    active.fade.reverse();
    return;
  }

  const change: ThemeChange = {
    target: theme,
    transition: doc.startViewTransition({
      types: ['weave-theme'],
      update: () => {
        if (active === change) paint(root, theme);
      },
    }),
  };
  active = change;
  void change.transition.ready.then(() => {
    if (active !== change) return;
    change.fade = doc.getAnimations().find(motion =>
      motion instanceof CSSAnimation && motion.animationName === 'weave-theme-fade');
  }, () => { /* A navigation or hidden window can skip the snapshot. */ });
  const finish = () => {
    if (active !== change) return;
    active = undefined;
    paint(root, change.target);
  };
  void change.transition.finished.then(finish, finish);
}
