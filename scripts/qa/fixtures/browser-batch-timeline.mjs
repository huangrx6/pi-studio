import assert from 'node:assert/strict';

export async function verifyBrowserBatchTimeline({ page, origin, visit, tool, execute, runInGuest, screenshot, checks }) {
  const panel = page.locator('.browser-panel:visible');
  const view = () => panel.locator('webview').evaluate(guest => ({
    id: guest.getWebContentsId(), width: guest.getBoundingClientRect().width,
  }));
  const timelineButton = panel.getByRole('button', { name: '操作时间线', exact: true });
  const timeline = panel.getByRole('complementary', { name: '操作时间线' });
  const steps = () => timeline.locator('.browser-timeline-step');
  const target = name => ({ role: 'button', name });
  const batch = (steps, options) => tool('browser_batch', { steps, snapshot: false, ...options });
  const evidence = id => runInGuest(`Number(document.getElementById(${JSON.stringify(id)}).dataset.triggers || 0)`);

  await visit('/batch-actions');
  const guest = await view();
  await timelineButton.click();
  await timeline.getByText('此标签页暂无批量操作').waitFor();
  assert.deepEqual(await view(), guest);
  const delayed = batch([{ action: 'click', target: target('延迟启用'), waitFor: { timeoutMs: 4000 } }]);
  await steps().first().getByTestId('browser-timeline-blocker').filter({ hasText: '定位与等待' }).waitFor();
  await steps().first().locator('summary').press('Enter');
  await steps().first().getByText('语义定位', { exact: true }).waitFor();
  await steps().first().getByText('目标就绪 · 最长 4 秒').waitFor();
  await steps().first().getByText('未发送', { exact: true }).waitFor();
  await runInGuest("document.querySelector('#delayed').disabled = false");
  const delayedResult = await delayed;
  assert.equal(delayedResult.completed, 1);
  await steps().first().getByText(delayedResult.results[0].diagnostic.target.ref, { exact: true }).waitFor();
  await steps().first().getByText('已发送', { exact: true }).waitFor();
  assert.equal(await evidence('delayed'), 1);
  checks.push('timeline shows live waiting, then resolves the target and reports sent input in the expanded step');

  const submit = await batch([{
    action: 'click', target: target('提交订单'),
    expect: { selector: '#submit-status', textIncludes: '订单 B-3001 已确认' },
  }]);
  assert.equal(submit.results[0].status, 'confirmed');
  await steps().first().getByText('结果已确认', { exact: true }).waitFor();
  await steps().first().locator('summary').click();
  await steps().first().getByRole('list', { name: '动作阶段' }).getByText('结果验证').waitFor();
  assert.doesNotMatch(await timeline.innerText(), /订单 B-3001|submit-status/);
  assert.equal(await evidence('submit'), 1);
  checks.push('confirmed submission shows a completed result phase without exposing condition values');

  await visit('/click-safety');
  const snapshot = await tool('browser_snapshot', {});
  const oldRef = Object.keys(snapshot.refs).find(ref => snapshot.refs[ref].name === 'Original action');
  assert.ok(oldRef);
  const blocked = await execute('browser_batch', { snapshot: false, steps: [{ action: 'click', ref: oldRef }] });
  assert.equal(blocked.isError, true);
  await steps().first().getByTestId('browser-timeline-blocker').filter({ hasText: '点击命中检查 · 目标被遮挡或无法接收点击' }).waitFor();
  await steps().first().locator('summary').click();
  await steps().first().getByText('browser_target_blocked', { exact: true }).first().waitFor();
  await steps().first().getByText('未发送', { exact: true }).waitFor();
  assert.equal(await runInGuest("document.querySelector('#action').dataset.clicked"), undefined);

  await visit('/batch-actions');
  const expired = await execute('browser_batch', { snapshot: false, steps: [{ action: 'click', ref: oldRef }] });
  assert.equal(expired.isError, true);
  await steps().first().getByTestId('browser-timeline-blocker').filter({ hasText: '点击命中检查 · 元素编号已失效' }).waitFor();
  checks.push('obstruction and stale-reference failures appear on collapsed rows and retain their previous batches across navigation');

  const retry = { action: 'click', target: target('提交另一订单') };
  const result = batch([
    { ...retry, expect: { selector: '#unconfirmed-status', textIncludes: '待核对的私有订单状态', timeoutMs: 1200 } },
    retry,
  ], { stopOnError: false });
  await steps().first().getByTestId('browser-timeline-blocker').filter({ hasText: /^结果验证$/ }).waitFor();
  await steps().first().locator('summary').click();
  await steps().first().getByText('已发送', { exact: true }).waitFor();
  const pending = await result;
  assert.equal(pending.status, 'unconfirmed');
  await timeline.getByRole('status').getByText(/1\/2 步 · 1 步已跳过/).waitFor();
  await steps().first().getByText('browser_confirmation_timeout', { exact: true }).waitFor();
  await steps().first().getByTestId('browser-timeline-blocker').filter({ hasText: '期望文本尚未出现' }).waitFor();
  assert.equal(await steps().count(), 1);
  assert.equal(await evidence('unconfirmed'), 1);
  assert.doesNotMatch(await timeline.innerText(), /待核对的私有订单状态|unconfirmed-status/);
  assert.deepEqual(await view(), guest);
  await screenshot('01-timeline-light');
  checks.push('unconfirmed submission shows the verification failure and skipped step, with only one real click');

  const picker = timeline.getByRole('button', { name: '操作批次' });
  const menu = page.getByRole('listbox', { name: '操作批次' });
  async function assertPickerAlignment() {
    const [trigger, popup] = await Promise.all([picker.boundingBox(), menu.boundingBox()]);
    assert.ok(trigger && popup && Math.abs(trigger.width - popup.width) <= 2);
    assert.ok(Math.abs(trigger.x - popup.x) <= 2);
  }
  await picker.click();
  const options = menu.getByRole('option');
  await options.nth(3).waitFor();
  await assertPickerAlignment();
  assert.equal(new Set(await options.locator('.pi-select-option-label').allTextContents()).size, await options.count());
  await screenshot('02-batch-picker-light');
  await options.nth(3).click();
  await steps().first().getByText('结果已确认', { exact: true }).waitFor();
  await timeline.getByRole('button', { name: '关闭操作时间线' }).press('Escape');
  assert.equal(await timelineButton.getAttribute('aria-expanded'), 'false');
  assert.equal(await timelineButton.evaluate(button => document.activeElement === button), true);
  await timelineButton.click();
  await steps().first().getByText('结果未确认', { exact: true }).waitFor();

  await page.getByRole('button', { name: '新建工具标签页', exact: true }).click();
  await page.getByRole('menuitem', { name: /新浏览器标签页/ }).click();
  await panel.locator('webview').waitFor();
  await timelineButton.click();
  await timeline.getByText('此标签页暂无批量操作').waitFor();
  assert.notEqual((await view()).id, guest.id);
  await page.getByRole('navigation', { name: '工具标签页' }).getByRole('button', { name: 'Batch actions', exact: true }).click();
  await steps().first().getByText('结果未确认', { exact: true }).waitFor();
  assert.equal((await view()).id, guest.id);
  assert.equal(await panel.locator('webview').evaluate(guest => guest.getURL()), origin + '/batch-actions');
  checks.push('batch picker, keyboard dismissal and switching tabs preserve the original guest and isolate each tab history');

  await page.setViewportSize({ width: 400, height: 640 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await steps().first().locator('summary').click();
  await steps().first().getByText('browser_confirmation_timeout', { exact: true }).waitFor();
  const box = await timeline.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1);
  assert.ok(box && box.y >= 0 && box.y + box.height <= viewport.height + 1);
  await screenshot('03-timeline-dark-narrow');
  await picker.click();
  await options.first().waitFor();
  await assertPickerAlignment();
  await screenshot('04-batch-picker-dark-narrow');
  checks.push('the shared picker and timeline fit the light desktop and narrow dark layouts');
}
