import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';

export async function checkProgress(page, output, scene, partial) {
  const record = process.argv.includes('--motion');
  const frames = path.join(output, 'progress-frames');
  if (record) {
    await rm(frames, { recursive: true, force: true });
    await mkdir(frames);
  }
  await page.setViewportSize({ width: 820, height: 504 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'false' }));
  const progress = page.locator('.progress-diagram');
  const update = async (payload, live = true) => {
    await page.evaluate(([payload, live]) => window.execution(payload, live), [payload, live]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const tasks = ['检查排序逻辑', '调整同分顺序', '验证精确匹配', '整理结果'];
  const forms = ['正在检查排序逻辑', '正在调整同分笔记的顺序', '正在验证标题精确匹配', '正在整理验证结果'];
  const data = n => ({ todos: tasks.map((title, i) => ({
    id: i + 1, title, status: i < n ? 'completed' : i === n ? 'in_progress' : 'pending', activeForm: forms[i],
  })) });
  const runningPens = () => progress.locator('.progress-tip').evaluateAll(tips =>
    tips.flatMap(tip => tip.getAnimations()).filter(a => a.playState === 'running').length);
  let frame = 0;
  const take = async (ms, start = 0) => {
    if (!record) return;
    for (let time = start; time < ms + start; time += 80) {
      // Sample the actual browser animations at regular intervals, independent of CPU load.
      await page.evaluate(time => {
        for (const animation of document.getAnimations()) {
          if (animation.playState === 'paused' && animation.currentTime >= animation.effect.getComputedTiming().endTime) continue;
          animation.pause();
          animation.currentTime = time;
        }
      }, time);
      await page.screenshot({ path: path.join(frames, String(++frame).padStart(4, '0') + '.png'),
        clip: { x: 0, y: 0, width: 820, height: 368 } });
    }
  };
  const shot = name => page.screenshot({ path: path.join(output, name + '.png') });
  await update(data(0));
  assert.equal(await runningPens(), 1);
  await take(950);
  await update(data(1));
  assert.equal(await runningPens(), 1, 'one pen for a batched completion and start');
  await page.evaluate(() => {
    window.stroke = document.querySelector('.progress-rails [data-state=running] .progress-ink').getAnimations()[0];
  });
  await update(data(1));
  assert.ok(await page.evaluate(() => window.stroke && document.querySelector('.progress-rails [data-state=running] .progress-ink')
    .getAnimations()[0] === window.stroke), 'an unchanged snapshot must preserve the active stroke');
  await take(1050);
  await update(data(2));
  assert.equal(await progress.locator('li[data-state=done]').count(), 2);
  assert.equal(await progress.locator('li[data-state=idle]').count(), 1);
  await take(200);
  await shot('progress-drawing');
  await take(850, 240);
  await update(data(3));
  await take(1050);
  await update(data(4));
  await take(600);
  await update({ ...data(4), boardPresentation: { kind: 'diagram', outcome: 'pending', scene: partial } }, false);
  await page.locator('.studio-openui[aria-busy=true] .answer-panel').first().waitFor();
  assert.equal(await progress.locator('li[data-state=done]').count(), 4);
  await take(900);
  await update({ ...data(4), boardPresentation: { kind: 'diagram', outcome: 'applied', scene } }, false);
  await page.locator('.answer-panel').nth(3).waitFor();
  await take(2200);
  await shot('progress-result');
  assert.equal(await progress.locator('li[data-state=done]').count(), 4);
  assert.equal(await progress.getAttribute('data-tone'), 'complete');
  await page.evaluate(() => document.documentElement.dataset.reducedMotion = 'true');
  await update(data(0));
  assert.equal(await runningPens(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => document.documentElement.dataset.reducedMotion = 'false');
  await update(data(1));
  assert.equal(await runningPens(), 0);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  await update(data(2));
  await shot('progress-narrow');
  const geometry = await progress.evaluate(el => {
    const leaves = [...el.querySelectorAll('li')];
    return [...el.querySelectorAll('.progress-ink')].map((line, i) => {
      const pt = line.getPointAtLength(line.getTotalLength());
      return Math.abs(pt.x - leaves[i].offsetLeft - leaves[i].offsetWidth / 2) < 1 && Math.abs(pt.y - leaves[i].offsetTop) < 1;
    });
  });
  assert.deepEqual(geometry, [true, true, true, true]);
  const read = { id: 'a', kind: 'tool', name: 'read', summary: '/private/work/test.ts', status: 'completed' };
  await update({ steps: [read, { ...read, id: 'b', status: 'running' }] });
  assert.equal(await progress.locator('li').count(), 2);
  assert.doesNotMatch(await progress.innerText(), /private/);
  await update({ steps: [read, { ...read, id: 'b', status: 'failed' }, { ...read, id: 'c', status: 'running' }] }, false);
  assert.deepEqual(await progress.locator('li').evaluateAll(nodes => nodes.map(n => n.dataset.state)), ['done', 'failed', 'stopped']);
  assert.equal(await progress.getAttribute('data-tone'), 'issue');
  await page.evaluate(() => document.documentElement.dataset.reducedMotion = 'true');
  await checkCallLayout(page, output, progress);
}

const edit = 'test_stage2_members_and_admins.py';

export function longCallHistory() {
  const calls = Array.from({ length: 48 }, (_, i) => ({
    id: String(i), kind: 'tool', status: 'done', name: 'bash',
    summary: ['git status', 'rg notes', 'cat notes', 'pnpm test'][i % 4],
  }));
  for (const i of [10, 11, 12, 14, 15, 17, 18, 19, 25, 26, 30, 31, 32, 33, 35, 40, 45]) {
    calls[i].name = 'edit';
    calls[i].summary = '/private/work/' + (i === 33 ? 'test_stage2_todos_privacy.py' : edit);
  }
  calls[34].summary = 'rg members';
  calls[36].summary = calls[37].summary = calls[46].summary = 'python run.py';
  calls[46].status = 'running';
  return calls;
}

async function checkCallLayout(page, output, progress) {
  const calls = longCallHistory();
  const show = async (n, active, preview = false, todos) => {
    const steps = calls.slice(0, n).map((call, i) => i === active ? { ...call, status: 'running' } : call);
    await page.evaluate(([steps, preview, todos]) => window.execution({ steps, todos }, true, preview), [steps, preview, todos]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const shot = async (name, maxHeight) => {
    await page.mouse.move(0, 0);
    await progress.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    const height = (await progress.boundingBox()).height;
    assert.ok(height <= maxHeight, name + ' height ' + height);
    assert.ok(await progress.evaluate(el => {
      const routes = el.querySelectorAll('.progress-ink');
      return el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('.progress-leaves li')].every((li, i) => {
        const line = routes[i];
        const end = line.getPointAtLength(line.getTotalLength());
        const icon = li.querySelector('svg').getBoundingClientRect();
        const text = li.querySelector('.progress-label').getBoundingClientRect();
        return li.offsetHeight <= 30 && li.scrollWidth <= li.clientWidth
          && Math.abs(icon.top + icon.height / 2 - text.top - text.height / 2) < 1
          && Math.abs(end.x - li.offsetLeft - li.offsetWidth / 2) < 1 && Math.abs(end.y - li.offsetTop) < 1;
      });
    }), name + ': keep labels in one row and branches centered');
  };
  await page.setViewportSize({ width: 1110, height: 940 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  const actions = progress.locator('.progress-leaves button');
  const toggle = progress.locator('.progress-root button[aria-expanded]');
  await show(38, 37);
  assert.equal(await actions.count(), 5);
  assert.equal(await actions.nth(2).innerText(), '编辑文件');
  assert.ok((await actions.nth(2).getAttribute('title')).includes(edit));
  await shot('calls-recent', 110);
  await actions.nth(2).click();
  await progress.locator('.progress-inspect').getByText(edit).waitFor();
  assert.match(await progress.locator('.progress-inspect').innerText(), /第 36 次调用/);
  await shot('calls-selected', 145);
  await toggle.click();
  await show(48, 46);
  assert.equal(await actions.count(), 48);
  assert.equal(await actions.evaluateAll(nodes => new Set(nodes.map(n => n.getBoundingClientRect().left)).size), 8);
  await shot('calls-expanded', 370);
  await toggle.click();
  await show(36, 35, true);
  await page.setViewportSize({ width: 390, height: 500 });
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
  assert.equal(await progress.locator('h4 code').textContent(), edit);
  await shot('calls-narrow', 216);
  calls[35].summary = '/private/work/20261216_180000_9c8d7e6f5a4b_' + edit;
  await show(36, 35, true, [{ title: '核验记录', status: 'in_progress' }]);
  await progress.locator('.progress-switch').getByText(/次调用/).click();
  await actions.last().press('Enter');
  assert.doesNotMatch(await progress.innerText(), /private/);
  await shot('calls-switch', 340);
}
