import { useLayoutEffect, useRef, type RefObject } from 'react';
import { createTimeline } from 'animejs/timeline';
import { localMotionEnabled, onMotionInterrupted } from '../../shared/lib/motion';

// The editor and its caret always use the final geometry. Only the decorative
// surface scales. The project list compensates for one layout change via translate.
export function useComposerMotion(formRef: RefObject<HTMLFormElement | null>, variant: 'board' | 'launch' | 'chat', expanded: boolean) {
  const previous = useRef<{ width: number; height: number; expanded: boolean } | null>(null);
  const active = useRef<() => void>();
  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form || variant === 'chat') return;
    const measure = () => {
      if (form.offsetWidth) previous.current = { expanded: form.dataset.expanded === 'true', width: form.offsetWidth, height: form.offsetHeight };
    };
    const observer = new ResizeObserver(measure);
    observer.observe(form);
    return () => {
      observer.disconnect();
      active.current?.();
      previous.current = null;
    };
  }, [formRef, variant]);

  useLayoutEffect(() => {
    const form = formRef.current;
    const shell = form?.querySelector<HTMLElement>('.weave-composer-shell');
    if (!form || !shell) return;
    const old = previous.current;
    const width = form.offsetWidth, height = form.offsetHeight;
    previous.current = { expanded, width, height };
    if (!old || old.expanded === expanded || !width || !height || !old.width || !localMotionEnabled() || form.dataset.dictating) {
      active.current?.();
      return;
    }

    // A second click can interrupt the previous timeline before it settles.
    const transform = getComputedStyle(shell).transform;
    const scale = new DOMMatrix(transform === 'none' ? undefined : transform);
    active.current?.();
    const list = variant === 'launch' ? form.closest('.project-gallery-stage')?.querySelector<HTMLElement>('.gallery-scroll') : null;
    const controls = form.querySelectorAll<HTMLElement>(expanded ? '.weave-composer-tray, .weave-composer--launch > .weave-composer-footer' : '.weave-composer-collapsed-actions');
    const duration = expanded ? 200 : 160;
    const timeline = createTimeline({ autoplay: false, defaults: { ease: 'outCubic' } });
    timeline.add(shell, {
      scaleX: [(old.width - 2) * scale.a / (width - 2), 1],
      scaleY: [(old.height - 2) * scale.d / (height - 2), 1],
      duration,
    }, 0);
    if (list) timeline.add(list, { translateY: [(old.height - 2) * scale.d - (height - 2), 0], duration }, 0);
    if (controls.length) timeline.add(controls, { opacity: [0, 1], duration: duration - 80 }, 80);

    const stop = () => {
      release();
      delete form.dataset.morphing;
      timeline.revert();
      active.current = undefined;
    };
    const release = onMotionInterrupted(stop);
    active.current = stop;
    timeline.onComplete = stop;
    // Anime defers the first write until its next tick unless explicitly reset.
    // Paint the inverse transform before React releases this frame.
    form.dataset.morphing = '';
    timeline.reset().play();
  }, [expanded, formRef, variant]);
}
