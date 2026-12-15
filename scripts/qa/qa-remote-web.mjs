import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const output = path.resolve('.qa/remote-web');
await mkdir(output, { recursive: true });
const server = await preview({
  configFile: 'remote/web/vite.config.ts',
  preview: { host: '127.0.0.1', port: 0 },
});
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });
  for (const [width, height, colorScheme] of [[375, 667, 'light'], [412, 915, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height }, colorScheme, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    await page.getByText(/能力中心 → 扫码配对/).waitFor();
    await page.getByLabel('27 位配对码', { exact: true }).fill('invalid');
    await page.getByRole('button', { name: '建立端到端配对' }).click();
    const error = await page.getByRole('alert').innerText();
    assert.match(error, /配对码/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(output, colorScheme + '.png'), fullPage: true });
    assert.deepEqual(errors, []);
    await page.close();
    console.log('配对输入校验通过', width, height, colorScheme);
  }
} finally {
  await browser?.close();
  await server.close();
}
