// Capture real frame boundaries before and after a desktop navigation click.
export const sampleLayoutChange = button => button.evaluate(async el => {
  const root = document.documentElement;
  const states = [], animations = new Set();
  const measure = () => {
    const width = selector => document.querySelector(selector)?.clientWidth ?? 0;
    const mode = document.querySelector('.studio-panel-frame')?.dataset.mode || 'closed';
    const state = [width('.studio-sidebar'), width('.spatial-stage'), width('.spatial-workspace'),
      width('.studio-panel-frame'), mode].join('/');
    if (states.at(-1) !== state) states.push(state);
    for (const a of document.getAnimations()) {
      if (a.effect.pseudoElement?.includes('studio-content')) animations.add(a.animationName);
    }
  };
  measure();
  el.click();
  const start = performance.now();
  do {
    await new Promise(requestAnimationFrame);
    measure();
  } while ((root.dataset.pageTransition || performance.now() - start < 100) && performance.now() - start < 2000);
  for (let i = 0; i < 3; i++) {
    await new Promise(requestAnimationFrame);
    measure();
  }
  return { states, animations: [...animations], pending: root.dataset.pageTransition };
});
