import { useLayoutEffect, useRef } from 'react';
import { createLayout } from 'animejs/layout';
import { localMotionEnabled, onMotionInterrupted } from '../lib/motion';

// Record only on a user-initiated move. React owns the order, including the
// asynchronous save. Never animate insertions, filtering or responsive reflow.
export function useReorderMotion<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const pending = useRef<{ rows: HTMLElement[]; width: number; layout: ReturnType<typeof createLayout> }>();
  const dispose = useRef<() => void>();
  useLayoutEffect(() => () => dispose.current?.(), []);
  useLayoutEffect(() => {
    const saved = pending.current;
    if (!saved) return;
    const list = ref.current;
    if (!list || !localMotionEnabled() || list.clientWidth !== saved.width ||
      list.children.length !== saved.rows.length || saved.rows.some(row => row.parentElement !== list)) {
      dispose.current?.();
    } else if (saved.rows.some((row, i) => list.children[i] !== row)) {
      pending.current = undefined;
      const release = dispose.current;
      saved.layout.animate({ onComplete: () => {
        // Let Anime restore the node styles before dropping the recorded rows.
        queueMicrotask(() => { if (dispose.current === release) release?.(); });
      } });
    }
  });
  const record = () => {
    dispose.current?.();
    const list = ref.current;
    if (!list || !localMotionEnabled() || !list.clientWidth || list.children.length > 48) return;
    const rows = Array.from(list.children) as HTMLElement[];
    if (rows.length < 2) return;
    const layout = createLayout(list, { children: rows, duration: 180, ease: 'outCubic' });
    pending.current = { rows, width: list.clientWidth, layout };
    const stop = () => {
      release();
      pending.current = undefined;
      dispose.current = undefined;
      layout.revert();
    };
    const release = onMotionInterrupted(stop);
    dispose.current = stop;
  };
  return { ref, record, cancel: () => dispose.current?.() };
}
