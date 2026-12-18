import { createAnimatable } from 'animejs/animatable';
import { useLayoutEffect, useRef } from 'react';
import { localMotionEnabled, onMotionInterrupted, revealContent } from '../lib/motion';
import '../styles/tab-indicator.css';

// The line lives in the scrollable strip. It never contributes to its width,
// and a new selection retargets the same line instead of queuing animations.
export function TabIndicator() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const line = ref.current!;
    const strip = line.parentElement!;
    const move = createAnimatable(line, { translateX: 150, scaleX: 150, ease: 'outCubic' });
    let previous: HTMLElement | null = null;
    let x = 0, y = 0, width = 0;
    const finish = () => {
      move.animations.translateX.complete();
      move.animations.scaleX.complete();
    };
    const measure = () => {
      const button = strip.querySelector<HTMLElement>(':scope > button:is([aria-selected=true],[aria-pressed=true])');
      if (!button?.offsetWidth) {
        line.hidden = true;
        previous = null;
        return;
      }
      const top = button.offsetTop + button.offsetHeight - 2;
      const changed = previous && previous !== button;
      if (!changed && previous && x === button.offsetLeft && y === top && width === button.offsetWidth) return;
      const follow = changed && top === y && localMotionEnabled();
      previous = button;
      x = button.offsetLeft;
      y = top;
      width = button.offsetWidth;
      line.style.top = y + 'px';
      line.hidden = false;
      move.translateX(x);
      move.scaleX(width);
      if (!follow) finish();
      if (changed && strip.classList.contains('panel-tabs')) {
        revealContent(strip.closest('.pi-side-drawer')?.querySelector('[data-panel-content], [role="tabpanel"], .detail-body'));
      }
    };
    const resize = new ResizeObserver(measure);
    const observe = () => {
      resize.disconnect();
      resize.observe(strip);
      for (const el of strip.children) if (el !== line) resize.observe(el);
      measure();
    };
    const observer = new MutationObserver(records => {
      if (records.some(record => record.type === 'childList' && record.target === strip)) observe();
      else measure();
    });
    observer.observe(strip, { childList: true, subtree: true, attributeFilter: ['aria-pressed', 'aria-selected'] });
    const release = onMotionInterrupted(finish);
    observe();
    return () => {
      release();
      observer.disconnect();
      resize.disconnect();
      move.revert();
    };
  }, []);
  return <span className="tab-indicator" ref={ref} aria-hidden="true" />;
}
