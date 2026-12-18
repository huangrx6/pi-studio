export function motionEnabled() {
  return document.visibilityState === 'visible' && document.documentElement.dataset.reducedMotion !== 'true'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function localMotionEnabled() {
  return motionEnabled() && !document.documentElement.dataset.pageTransition
    && !document.documentElement.matches(':active-view-transition');
}

// Share one observer across active motions, including a change of preference mid-flight.
const listeners = new Set<() => void>();
let disconnect: (() => void) | undefined;
export function onMotionInterrupted(stop: () => void) {
  if (!listeners.size) {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const check = () => {
      if (!localMotionEnabled()) for (const listener of [...listeners]) listener();
    };
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduced-motion', 'data-page-transition'] });
    media.addEventListener('change', check);
    document.addEventListener('visibilitychange', check);
    disconnect = () => {
      observer.disconnect();
      media.removeEventListener('change', check);
      document.removeEventListener('visibilitychange', check);
    };
  }
  listeners.add(stop);
  return () => {
    listeners.delete(stop);
    if (!listeners.size) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}

const reveals = new WeakMap<Element, Animation>();
export function revealContent(element?: Element | null) {
  if (!element?.isConnected || !localMotionEnabled()) return;
  const last = reveals.get(element);
  const opacity = last ? Number(getComputedStyle(element).opacity) : .52;
  last?.cancel();
  const animation = element.animate([{ opacity }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  reveals.set(element, animation);
  const cancel = () => animation.cancel();
  const release = onMotionInterrupted(cancel);
  const done = () => {
    release();
    if (reveals.get(element) === animation) reveals.delete(element);
  };
  void animation.finished.then(done, done);
  return cancel;
}
