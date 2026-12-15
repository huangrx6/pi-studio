/** Source-level shared UI harness. No application, IPC, saved profile, or production build. */
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
const root = fileURLToPath(new URL('../..', import.meta.url));
const output = path.join(root, '.qa/shared-interactions'); await mkdir(output, { recursive: true });
const result = { scope: 'Isolated source-level Chromium component harness; synthetic component keys plus CDP IME composition and trusted Escape', checks: [], errors: [] };
const server = await createServer({ configFile: false, root, esbuild: { jsx: 'automatic' }, server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'qa-fixture', configureServer(server) { server.middlewares.use((req, res, next) => { if (req.url !== '/') return next(); res.setHeader('Content-Type', 'text/html'); res.end('<html data-theme="light" data-palette="jade"><div id="root"></div><script type="module" src="/scripts/qa/fixtures/shared-interactions.tsx"></script></html>'); }); } }] });
await server.listen(); let browser; let page;
const focusIs = async (locator) => { const node = await locator.elementHandle(); await page.waitForFunction(node => node === document.activeElement, node); };
const ime = async (locator, key) => locator.dispatchEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true });
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 980, height: 720 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => result.errors.push(error.message)); page.setDefaultTimeout(8000);
  await page.goto(server.resolvedUrls.local[0]);
  const openConfirm = page.getByRole('button', { name: '打开确认', exact: true });
  await openConfirm.click(); let modal = page.getByRole('dialog', { name: '丢弃修改？', exact: true });
  await modal.waitFor();
  await page.screenshot({ path: path.join(output, 'confirmation.png') });
  await page.keyboard.press('Shift+Tab'); await focusIs(modal.getByRole('button', { name: '丢弃', exact: true }));
  await page.keyboard.press('Tab'); await focusIs(modal.getByRole('button', { name: '关闭确认', exact: true }));
  await ime(modal, 'Escape'); assert.equal(await modal.count(), 1);
  await page.keyboard.press('Escape'); await modal.waitFor({ state: 'detached' }); await focusIs(openConfirm);
  const outline = locator => locator.evaluate(node => getComputedStyle(node).outlineStyle);
  assert.equal(await outline(openConfirm), 'none', 'Escape returns to a pointer opener without a ring, even after Tab inside the dialog');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab'); await focusIs(openConfirm);
  assert.equal(await outline(openConfirm), 'solid');
  await page.keyboard.press('Enter'); await modal.waitFor();
  await page.keyboard.press('Escape'); await modal.waitFor({ state: 'detached' }); await focusIs(openConfirm);
  assert.equal(await outline(openConfirm), 'solid', 'a keyboard opener keeps its focus ring on return');
  result.checks.push('confirmation traps Tab, respects IME and restores the original pointer or keyboard focus indication on Escape');
  await page.getByRole('button', { name: '打开表单', exact: true }).click();
  const outer = page.getByRole('dialog', { name: '测试表单', exact: true });
  const imeInput = outer.getByRole('textbox', { name: '编辑名称', exact: true });
  await focusIs(imeInput);
  const { dimensions, fieldHeight, compactHeight, settingsHeight, rowHeight } = await outer.evaluate(dialog => {
    const height = selector => dialog.querySelector(selector).getBoundingClientRect().height;
    const styles = getComputedStyle(dialog);
    return {
      dimensions: {
        text: height('input[aria-label="编辑名称"]'),
        select: height('.pi-select-trigger'),
        date: height('.pi-date-trigger'),
        stepper: height('.settings-stepper'),
        action: height('.dialog-footer > button[type="submit"]'),
        disclosure: height('.pi-accordion-trigger'),
      },
      fieldHeight: parseFloat(styles.getPropertyValue('--control')),
      compactHeight: parseFloat(styles.getPropertyValue('--control-sm')),
      settingsHeight: parseFloat(styles.getPropertyValue('--settings-control-height')),
      rowHeight: parseFloat(styles.getPropertyValue('--settings-row-height')),
    };
  });
  assert.deepEqual(dimensions, {
    text: fieldHeight, select: fieldHeight, date: fieldHeight,
    stepper: settingsHeight, action: compactHeight, disclosure: rowHeight,
  });
  result.checks.push('dialog fields, picker and stepper, footer action and disclosure each use their shared control height');
  await page.evaluate(() => {
    window.__nativeImeLog = [];
    for (const type of ['compositionstart', 'compositionend', 'keydown', 'cancel']) document.addEventListener(type, event => {
      window.__nativeImeLog.push(event);
    }, true);
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '拼音', selectionStart: 2, selectionEnd: 2 });
  await page.keyboard.press('Escape');
  result.nativeImeEvents = await page.evaluate(() => window.__nativeImeLog.map(event => ({ type: event.type, key: event.key, composing: event.isComposing, trusted: event.isTrusted, prevented: event.defaultPrevented })));
  assert.equal(await outer.count(), 1, 'native IME Escape must not close the dialog');
  assert.ok(result.nativeImeEvents.some(event => event.type === 'keydown' && event.key === 'Escape' && event.composing && event.trusted), 'verify trusted composing Escape, not dispatchEvent');
  assert.ok(result.nativeImeEvents.some(event => event.type === 'cancel' && event.prevented), 'only the dialog cancel default is blocked');
  assert.ok(result.nativeImeEvents.some(event => event.type === 'keydown' && event.composing && !event.prevented), 'IME key itself retains its normal default');
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
  await cdp.detach();
  result.checks.push('CDP composition + trusted Escape does not cancel native dialog');
  const select = outer.getByRole('button', { name: '测试选择', exact: true });
  await select.click(); const list = page.getByRole('listbox', { name: '测试选择', exact: true });
  await focusIs(list.getByRole('option', { name: '选项 A', exact: true }));
  await page.keyboard.press('End'); await focusIs(list.getByRole('option', { name: '选项 C', exact: true }));
  await page.keyboard.press('Home'); await focusIs(list.getByRole('option', { name: '选项 A', exact: true }));
  await ime(list.getByRole('option', { name: '选项 A', exact: true }), 'ArrowDown'); await focusIs(list.getByRole('option', { name: '选项 A', exact: true }));
  await ime(list, 'Escape'); assert.equal(await list.count(), 1);
  await page.keyboard.press('Tab'); await list.waitFor({ state: 'detached' }); await focusIs(outer.getByRole('button', { name: '打开嵌套确认', exact: true }));
  await select.click(); await page.keyboard.press('Shift+Tab'); await focusIs(outer.getByRole('textbox', { name: '编辑名称', exact: true }));
  await select.click(); await page.keyboard.press('Escape'); await list.waitFor({ state: 'detached' }); await focusIs(select); assert.equal(await outer.count(), 1);
  result.checks.push('Select disabled-selected fallback, Home/End, IME arrows/Escape, Tab and reverse Tab follow owning form order, Escape does not close parent');
  const nestedOpener = outer.getByRole('button', { name: '打开嵌套确认', exact: true }); await nestedOpener.click();
  modal = page.getByRole('dialog', { name: '嵌套确认', exact: true }); await modal.waitFor();
  await page.keyboard.press('Shift+Tab'); await focusIs(modal.getByRole('button', { name: '继续', exact: true }));
  await page.keyboard.press('Escape'); await modal.waitFor({ state: 'detached' }); await focusIs(nestedOpener); assert.equal(await outer.count(), 1);
  const dateTrigger = outer.getByRole('button', { name: /^测试日期/ });
  const dateBorder = () => dateTrigger.evaluate(async node => {
    await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    return getComputedStyle(node).borderColor;
  });
  const idleDateBorder = await dateBorder();
  await dateTrigger.click(); const calendar = page.getByRole('dialog', { name: '选择测试日期', exact: true }); await calendar.waitFor();
  await page.mouse.move(0, 0);
  await ime(calendar, 'Escape'); assert.equal(await calendar.count(), 1); await page.keyboard.press('Escape'); await calendar.waitFor({ state: 'detached' }); await focusIs(dateTrigger);
  assert.equal(await dateBorder(), idleDateBorder, 'pointer return also suppresses a focus indicator drawn with a border');
  const summary = outer.locator('summary').filter({ hasText: '展开高级选项' });
  await page.keyboard.press('Tab'); await focusIs(summary);
  await page.keyboard.press('Tab'); await focusIs(outer.getByRole('button', { name: '表单末字段', exact: true }));
  await page.keyboard.press('Shift+Tab'); await focusIs(summary);
  await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); await focusIs(outer.getByRole('button', { name: '折叠内操作', exact: true }));
  await page.keyboard.press('Shift+Tab'); await focusIs(summary);
  await page.keyboard.press('Shift+Tab'); await focusIs(dateTrigger);
  assert.notEqual(await dateBorder(), idleDateBorder, 'Shift+Tab restores the keyboard border on the date picker');
  result.checks.push('native summary participates in forward and reverse modal Tab order; collapsed content is skipped and expanded controls remain reachable');
  const stepValue = outer.getByRole('button', { name: /^行高：/ });
  await outer.getByRole('button', { name: '增加行高', exact: true }).click();
  assert.equal(await stepValue.innerText(), '1.3');
  await stepValue.click();
  const stepInput = outer.getByRole('textbox', { name: '行高数值' });
  await stepInput.fill('1.7'); await stepInput.press('Escape'); await focusIs(stepValue);
  assert.equal(await stepValue.innerText(), '1.3');
  await stepValue.click(); await stepInput.fill(''); await stepInput.press('Enter'); await focusIs(stepValue);
  assert.equal(await stepValue.innerText(), '1.3');
  result.checks.push('form skips collapsed fields on entry; fractional steppers preserve values, cancel on Escape and return focus after keyboard editing');
  await page.keyboard.press('Escape');
  const discard = page.getByRole('alertdialog', { name: '放弃对「测试表单」的修改？', exact: true });
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click();
  await outer.waitFor({ state: 'detached' });
  result.checks.push('nested native confirmation is reachable above parent and restores its opener; DatePicker IME and ordinary Escape keep outer form');
  const menuOpener = page.getByRole('button', { name: '打开操作', exact: true }); await menuOpener.click();
  let menu = page.getByRole('menu'); await menu.waitFor(); await page.keyboard.press('End');
  await page.getByRole('button', { name: '刷新父组件', exact: true }).evaluate(node => node.click());
  await focusIs(menu.getByRole('menuitem', { name: '最后一项', exact: true }));
  await ime(menu, 'Escape'); assert.equal(await menu.count(), 1);
  await page.keyboard.press('Enter'); await menu.waitFor({ state: 'detached' }); await focusIs(page.getByRole('button', { name: '下一控件', exact: true }));
  await menuOpener.click(); await page.keyboard.press('Tab'); await menu.waitFor({ state: 'detached' }); await focusIs(page.getByRole('button', { name: '下一控件', exact: true }));
  await menuOpener.click(); await page.keyboard.press('Shift+Tab'); await menu.waitFor({ state: 'detached' }); await focusIs(openConfirm);
  result.checks.push('ActionMenu activation retains deliberate destination focus; Tab exits in either direction; IME Escape ignored');
  await page.getByRole('button', { name: '工具确认', exact: true }).click();
  const toolDialog = page.getByRole('dialog', { name: '修改工作区文件', exact: true });
  await toolDialog.waitFor();
  const centerOffsets = await toolDialog.evaluate(dialog => ['.confirm-target', '.confirm-risk'].map(selector => {
    const [leading, text] = dialog.querySelector(selector).children;
    const center = node => {
      const { top, height } = node.getBoundingClientRect();
      return top + height / 2;
    };
    return Math.abs(center(leading) - center(text));
  }));
  assert.ok(centerOffsets.every(offset => offset <= 0.5), `confirmation row center offsets: ${centerOffsets}`);
  await toolDialog.locator('.confirm-card').screenshot({ path: path.join(output, 'tool-confirmation-alignment.png') });
  result.checks.push('tool name and target share a center line, as do the warning icon and risk label');
  await toolDialog.getByRole('button', { name: '记住选择范围', exact: true }).click();
  const remember = page.getByRole('listbox', { name: '记住选择范围', exact: true }); await remember.waitFor();
  assert.equal(await remember.evaluate(node => node.closest('dialog')?.getAttribute('aria-label')), '修改工作区文件');
  await page.keyboard.press('Escape'); await remember.waitFor({ state: 'detached' }); assert.equal(await toolDialog.count(), 1);
  await toolDialog.getByRole('button', { name: '取消', exact: true }).click(); await toolDialog.waitFor({ state: 'detached' });
  result.checks.push('permission confirmation Select portals into its native modal; first Escape dismisses only the Select');
  await page.setViewportSize({ width: 980, height: 640 });
  await page.getByRole('button', { name: '新对话工作区', exact: true }).click();
  const workspaces = page.getByRole('listbox', { name: '新对话工作区' });
  const browse = workspaces.getByRole('option', { name: /打开其他文件夹/ });
  await focusIs(workspaces.getByRole('option').first());
  await page.keyboard.press('End');
  await focusIs(browse);
  const canvas = await page.locator('main.main').boundingBox();
  const popup = await workspaces.boundingBox();
  const last = await browse.boundingBox();
  assert.ok(popup.y >= canvas.y && popup.y + popup.height <= canvas.y + canvas.height, 'workspace menu fits inside the conversation');
  assert.ok(await workspaces.evaluate(node => node.scrollTop > 0), 'long workspace list scrolls internally');
  assert.ok(last.y >= popup.y && last.y + last.height <= popup.y + popup.height, 'last action is fully visible');
  await browse.click();
  assert.equal(await page.locator('output').innerText(), 'browse');
  result.checks.push('short-window workspace menu stays within the conversation and can scroll to the final folder action');
  assert.equal(await page.getByLabel('测试减动效').evaluate(node => getComputedStyle(node).animationName), 'none');
  result.checks.push('reduced-motion disables shared spinner animation');
  assert.deepEqual(result.errors, []); result.passed = true;
  await page.screenshot({ path: path.join(output, 'shared-controls.png') });
  await rm(path.join(output, 'failure.png'), { force: true });
} catch (error) { result.failure = String(error.stack || error); if (page) await page.screenshot({ path: path.join(output, 'failure.png') }); throw error; }
finally { await writeFile(path.join(output, 'results.json'), JSON.stringify(result, null, 2)); await browser?.close(); await server.close(); }
console.log(JSON.stringify(result, null, 2));
