import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkBoardReview(page, output) {
  const dialog = page.locator('.board-detail-modal');
  const review = page.getByRole('button', { name: '审阅计划' });
  const approve = dialog.getByRole('button', { name: /批准执行/ });
  const steps = dialog.locator('.decision-step-row');
  const strike = step => step.getByTitle('划掉或恢复步骤').click();
  for (const [theme, withAnswer] of [['dark', false], ['light', true]]) {
    await page.setViewportSize({ width: 1220, height: 800 });
    await page.evaluate(async ([theme, withAnswer]) => {
      document.documentElement.dataset.theme = theme;
      await window.reviewPlan(withAnswer);
    }, [theme, withAnswer]);
    await review.waitFor();
    assert.equal(await page.locator('.reading-review li').count(), 2);
    assert.doesNotMatch(await page.locator('.turn-content').innerText(), /正在准备|准备执行/);
    await page.locator('.turn-surface').screenshot({ path: path.join(output, 'review-preview-' + theme + '.png') });
    await review.click();
    await approve.waitFor();
    assert.equal(await steps.count(), 2);
    assert.doesNotMatch(await dialog.innerText(), /正在准备|准备执行/);
    assert.ok(await approve.isEnabled());
    assert.ok(await approve.evaluate(el => el.offsetHeight >= 30 && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
    await dialog.locator('.board-detail-reading').screenshot({ path: path.join(output, 'review-detail-' + theme + '.png') });
    await dialog.getByRole('tab', { name: '图解' }).click();
    await dialog.getByRole('button', { name: '审阅计划' }).click();
    await strike(steps.first());
    await dialog.getByRole('alert').filter({ hasText: '依赖步骤' }).waitFor();
    assert.ok(await approve.isDisabled());
    await strike(steps.first());
    await strike(steps.last());
    await steps.first().getByTitle('添加或修改便签').click();
    assert.ok(await approve.isDisabled());
    await dialog.getByLabel('步骤便签').fill('保留离线读取能力');
    await dialog.getByLabel('保存便签').click();
    assert.ok(await approve.isEnabled());
    assert.match(await approve.innerText(), /1 步/);
    await page.setViewportSize({ width: 420, height: 770 });
    assert.ok(await dialog.locator('.decision-gate-card').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await dialog.screenshot({ path: path.join(output, 'review-narrow-' + theme + '.png') });
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
  }
}
