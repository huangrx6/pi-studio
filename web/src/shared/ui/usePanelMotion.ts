import { useLayoutEffect, useRef, type RefObject } from 'react';
import '../styles/panel-motion.css';

/** Measure before changing the portal owner, then resize the live panel from its
 * last visible bounds. Keep text at its natural scale, including on reversal. */
export function usePanelMotion(
  frame: RefObject<HTMLElement | null>,
  expanded: boolean,
  closing: boolean,
  onExited: () => void,
) {
  const from = useRef<DOMRect | null>(null);
  const resize = useRef<Animation | null>(null);
  const finish = useRef(onExited);
  finish.current = onExited;

  function rememberBounds() {
    const el = frame.current;
    if (!el || closing) return;
    from.current = el.getBoundingClientRect();
    // Reparenting into a native dialog must not replay the slide-in.
    el.dataset.resizing = '';
  }

  useLayoutEffect(() => {
    const el = frame.current;
    const start = from.current;
    from.current = null;
    if (!el || !start) return;
    resize.current?.cancel();
    const end = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    // The production CSS optimizer may shorten milliseconds to seconds.
    const time = style.getPropertyValue('--studio-panel-duration').trim();
    const duration = parseFloat(time) * (time.endsWith('ms') ? 1 : 1000);
    if (!duration || !end.width || !start.width) {
      delete el.dataset.resizing;
      return;
    }
    const rawDx = (start.left + start.width / 2) - (end.left + end.width / 2);
    const rawDy = (start.top + start.height / 2) - (end.top + end.height / 2);
    const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
    const animDuration = expanded ? Math.min(duration, 220) : Math.min(duration, 200);
    const easing = expanded
      ? 'cubic-bezier(0.16, 1, 0.3, 1)'
      : 'cubic-bezier(0.22, 1, 0.36, 1)';
    const keyframes: Keyframe[] = expanded
      ? [
          {
            opacity: 0.72,
            transform: `translate3d(${clamp(rawDx * 0.14, 36)}px, ${clamp(rawDy * 0.12, 14)}px, 0) scale(0.96)`,
          },
          {
            opacity: 1,
            transform: 'translate3d(0, 0, 0) scale(1)',
          },
        ]
      : [
          {
            opacity: 0.78,
            transform: `translate3d(${clamp(rawDx * 0.12, 28)}px, ${clamp(rawDy * 0.08, 10)}px, 0) scale(0.985)`,
          },
          {
            opacity: 1,
            transform: 'translate3d(0, 0, 0) scale(1)',
          },
        ];
    const animation = el.animate(keyframes, { duration: animDuration, easing });
    resize.current = animation;
    const release = () => {
      if (resize.current !== animation) return;
      resize.current = null;
      delete el.dataset.resizing;
    };
    void animation.finished.then(release, release);
  }, [expanded, frame]);

  useLayoutEffect(() => {
    if (!closing) {
      if (resize.current?.playState === 'paused') resize.current.play();
      return;
    }
    // Keep the current size if the close action interrupts a zoom.
    resize.current?.pause();
    let current = true;
    const exits = frame.current?.getAnimations().filter(animation =>
      animation instanceof CSSTransition && animation.transitionProperty === 'opacity') ?? [];
    // No timer: a reversed entrance, reduced motion and a detached panel can
    // all finish earlier than the nominal duration.
    void Promise.allSettled(exits.map(animation => animation.finished)).then(() => {
      if (current) finish.current();
    });
    return () => { current = false; };
  }, [closing, frame]);

  return rememberBounds;
}

