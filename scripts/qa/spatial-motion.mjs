import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Opt-in: keep the visual audit fast unless a video and a layout trace are needed.
// Measure layout coordinates (before CSS transforms), separately from the captured animation.
export async function recordSpatialMotion(page, output) {
  const session = await page.context().newCDPSession(page);
  const frames = [];
  const pending = [];
  const folder = path.join(output, 'frames');
  await mkdir(folder, { recursive: true });
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    void session.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const file = String(frames.length).padStart(5, '0') + '.jpg';
    frames.push({ file, time: Math.round(metadata.timestamp * 1000) });
    pending.push(writeFile(path.join(folder, file), Buffer.from(data, 'base64')));
  });
  await page.addInitScript(() => {
    const trace = { frames: 0, shifts: [], changes: [] };
    window.__spatialTrace = trace;
    new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) {
        trace.shifts.push({ time: Math.round(entry.startTime), score: entry.value, input: entry.hadRecentInput,
          elements: entry.sources.map(({ node }) => [node?.parentElement?.getAttribute('class'),
            node?.getAttribute?.('class') || node?.nodeName].filter(Boolean).join(' > ')) });
      }
    }).observe({ type: 'layout-shift', buffered: true });
    const anchors = ['.spatial-brand-btn', '.spatial-location', '.spatial-header-right .spatial-pill-btn', '.plugin-catalog-search', '.t2-thread-tabs', '.spatial-quick-launch',
      '.spatial-subnav', '.spatial-settings-page', '.settings-search', '.studio-sidebar-toggle',
      '.t2-terminal-viewport', '.t2-thread-header', '.decision-intent'];
    let last;
    function sample() {
      trace.frames++;
      const positions = {};
      for (const selector of anchors) {
        const element = document.querySelector(selector);
        if (!element) continue;
        let x = 0, y = 0;
        for (let node = element; node; node = node.offsetParent) { x += node.offsetLeft; y += node.offsetTop; }
        positions[selector] = [x, y, element.offsetWidth, element.offsetHeight];
      }
      const scene = {
        width: innerWidth, height: innerHeight,
        page: document.querySelector('.spatial-workspace')?.dataset.page,
        section: (document.querySelector('.settings-nav-row.is-active') || document.querySelector('.spatial-subnav [aria-current]'))?.innerText,
        view: document.querySelector('.t2-thread-tabs')?.dataset.view,
        positions,
      };
      const hash = JSON.stringify(scene);
      if (last !== hash) {
        trace.changes.push({ time: Math.round(performance.now()), ...scene });
        last = hash;
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await session.send('Page.startScreencast', { format: 'jpeg', quality: 84, maxWidth: 1152, maxHeight: 760 });
  return async () => {
    await session.send('Page.stopScreencast');
    await Promise.all(pending);
    const trace = await page.evaluate(() => window.__spatialTrace);
    await writeFile(path.join(output, 'motion.json'), JSON.stringify({ ...trace, captures: frames }, null, 2));
    console.log('Motion audit', trace.frames, 'samples,', frames.length, 'captures,', trace.shifts.length, 'layout shifts');
    await session.detach();
  };
}
