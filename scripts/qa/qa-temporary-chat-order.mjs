/** Browser interaction check against the built renderer and isolated fixture data. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { installConversationFixture } from './fixtures/conversation-refinement.mjs';
import { serveProductionRenderer } from './fixtures/production-renderer-server.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const server = await serveProductionRenderer(root);
const pageErrors = [];
let browser;
let page;

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', route => (
    route.request().url().startsWith(server.origin + '/') || /^(data|blob):/.test(route.request().url())
      ? route.continue()
      : route.abort()
  ));
  await page.addInitScript(installConversationFixture);
  await page.goto(server.origin);

  const temporaryNav = page.getByRole('button', { name: '临时对话', exact: true });
  const temporarySidebar = page.getByRole('region', { name: '临时对话菜单' });
  const temporaryRow = (title) => temporarySidebar.getByTitle(title, { exact: true });
  const activeTitles = temporarySidebar.getByRole('list', { name: '临时对话记录' }).locator('.session-title');
  const archivedTitles = temporarySidebar.getByRole('region', { name: '已归档临时对话' }).locator('.session-title');
  const temporarySearch = temporarySidebar.getByRole('searchbox', { name: '筛选临时对话' });
  const archiveToggle = temporarySidebar.getByRole('button', { name: /^已归档/ });
  const review = '整理评审会的问题';
  const release = '核对发布说明';
  const summary = '汇总评审结论';
  const archivedDraft = '归档：旧草稿';
  const archivedOutline = '归档：讨论提纲';

  await temporaryNav.click();
  await temporaryRow(review).waitFor();
  assert.deepEqual(await activeTitles.allTextContents(), [review, release, summary]);
  await temporarySearch.fill('评审');
  await temporaryRow(summary).dragTo(temporaryRow(review));
  assert.deepEqual(await activeTitles.allTextContents(), [summary, review]);
  assert.equal(await temporaryRow(summary).getAttribute('aria-current'), null);
  await temporarySearch.fill('');
  assert.deepEqual(await activeTitles.allTextContents(), [summary, review, release]);
  await temporaryRow(review).dragTo(temporaryRow(release));
  assert.deepEqual(await activeTitles.allTextContents(), [summary, release, review]);

  await archiveToggle.click();
  await temporaryRow(archivedDraft).dragTo(temporaryRow(archivedOutline));
  assert.deepEqual(await archivedTitles.allTextContents(), [archivedOutline, archivedDraft]);
  await temporaryRow(summary).dragTo(temporaryRow(archivedDraft));
  assert.deepEqual(await activeTitles.allTextContents(), [summary, release, review]);
  assert.deepEqual(await archivedTitles.allTextContents(), [archivedOutline, archivedDraft]);
  await temporaryRow(review).click();
  await page.getByText('评审会上有哪些问题值得先讨论？', { exact: true }).waitFor();

  await page.reload();
  await temporaryNav.click();
  await temporaryRow(review).waitFor();
  assert.deepEqual(await activeTitles.allTextContents(), [summary, release, review]);
  await archiveToggle.click();
  assert.deepEqual(await archivedTitles.allTextContents(), [archivedOutline, archivedDraft]);

  await page.evaluate(() => {
    const { temporaryRows } = window.__conversationQa;
    temporaryRows.unshift({ ...temporaryRows[0], id: 'temporary-new', title: '新增临时记录', updatedAt: Date.now() });
  });
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await temporaryNav.click();
  await temporaryRow('新增临时记录').waitFor();
  assert.deepEqual(await activeTitles.allTextContents(), ['新增临时记录', summary, release, review]);
  assert.deepEqual(pageErrors, []);
  console.log('Temporary chat QA passed: filtered drag, archive grouping, reload and history refresh.');
} catch (error) {
  if (page) {
    const output = path.join(root, '.qa/temporary-chat-order');
    await mkdir(output, { recursive: true });
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
