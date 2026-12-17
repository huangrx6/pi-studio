import { useLayoutEffect, useRef } from 'react';
import type { ProgressStep } from './board-progress';

/** Use panel-local CSS pixels, unaffected by board zoom. Measure again on
 * wrapping or a layout change, without replaying a completed stroke. */
export function ProgressLinks({ steps, all, live }: { steps: ProgressStep[]; all: ProgressStep[]; live: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const previous = useRef<{ live: boolean; states: Map<string, string> } | undefined>(undefined);
  const active = steps.find(step => step.state === 'running');
  const order = steps.map(s => s.key).join('/');
  useLayoutEffect(() => {
    const el = svg.current!;
    const diagram = el.parentElement!;
    const root = diagram.querySelector<HTMLElement>('.progress-symbol')!;
    const leaves = Array.from(diagram.querySelectorAll<HTMLElement>('.progress-leaves > li'));
    const draw = () => {
      const x = root.offsetLeft + root.offsetWidth / 2;
      const y = root.offsetTop + root.offsetHeight;
      const gap = leaves.length ? parseFloat(getComputedStyle(leaves[0].parentElement!).rowGap) : 0;
      let previousEnd = 0;
      let previousRail = 0;
      leaves.forEach((leaf, i) => {
        const end = leaf.offsetLeft + leaf.offsetWidth / 2;
        const rail = leaf.offsetTop - gap / 2;
        // Split the trunk into segments so a pending sibling cannot paint a
        // grey dashed line over an already illuminated branch.
        const from = previousRail === rail ? `M${previousEnd - 7} ${rail}`
          : `M${x} ${previousRail ? previousRail - 7 : y}V${rail - 7}q0 7 7 7`;
        const d = `${from}H${end - 7}q7 0 7 7V${leaf.offsetTop}`;
        previousEnd = end;
        previousRail = rail;
        const track = el.children[i];
        track.querySelectorAll('path[data-route]').forEach(path => path.setAttribute('d', d));
        const tip = track.querySelector<SVGGElement>('.progress-tip')!;
        tip.style.offsetPath = `path("${d}")`;
      });
    };
    const observer = new ResizeObserver(draw);
    [diagram, root.parentElement!, root, ...leaves].forEach(node => observer.observe(node));
    draw();
    return () => observer.disconnect();
  }, [order]);

  useLayoutEffect(() => {
    const el = svg.current!;
    const last = previous.current;
    const states = new Map(all.map(step => [step.key, step.state]));
    previous.current = { states, live };
    if ((!live && !last?.live) || document.documentElement.dataset.reducedMotion === 'true'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const leaves = el.parentElement!.querySelectorAll<HTMLElement>('.progress-leaves > li');
    if (steps.every(s => s.state === last?.states.get(s.key))) return;
    const writing = active ?? [...steps].reverse().find(s => s.state !== last?.states.get(s.key) && s.state !== 'idle' && s.state !== 'stopped');
    el.querySelectorAll('.progress-tip:not([data-active])').forEach(tip => tip.getAnimations().forEach(a => a.cancel()));
    for (const [i, step] of steps.entries()) {
      const before = last?.states.get(step.key);
      // Revisiting a range or switching tabs must not replay historical successes.
      if (before === step.state) continue;
      const track = el.children[i];
      const stroke = track.querySelector('.progress-ink')!;
      const tip = track.querySelector('.progress-tip')!;
      for (const target of [stroke, tip, leaves[i]]) target.getAnimations().forEach(a => a.cancel());
      if (step.state === 'idle' || step.state === 'stopped' || (!last && step.state !== 'running')) continue;
      const duration = step.state === 'running' ? 560 : 340;
      const timing = { duration, easing: 'cubic-bezier(.35,0,.2,1)' };
      stroke.animate([{ strokeDashoffset: '1' }, { strokeDashoffset: '0' }], timing);
      if (step === writing) tip.animate([
        { offsetDistance: '0%', opacity: 0 },
        { opacity: 1, offset: .1 },
        { opacity: 1, offset: .95 },
        { offsetDistance: '100%', opacity: step === active ? 1 : 0 },
      ], timing);
      // The button state and accessibility tree always reflect the snapshot
      // immediately. The light is only a short visual acknowledgement.
      const leaf = leaves[i];
      leaf.animate([
        { transform: 'scale(1)' }, { transform: 'scale(1.035)', offset: .45 }, { transform: 'scale(1)' },
      ], { duration: 360, delay: duration * .65, easing: 'ease-out' });
    }
  }, [steps, all, live, active]);

  return <svg ref={svg} className="progress-rails" aria-hidden="true">
    {steps.map(step => <g key={step.key} data-state={step.state}>
      <path data-route="" className="progress-track" />
      <path data-route="" className="progress-ink" pathLength="1" />
      <g className="progress-tip" data-active={step === active || undefined}>
        <circle r="4" fill="currentColor" />
        <path d="M0 0 2 -9 17 -24 Q20 -27 23 -24 L25 -22 Q27 -20 24 -17 L9 -2Z" />
        <path d="M2 -9 9 -2M15 -22 22 -15" fill="none" />
      </g>
    </g>)}
  </svg>;
}
