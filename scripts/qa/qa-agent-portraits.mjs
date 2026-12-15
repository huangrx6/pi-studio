import { chromium } from 'playwright-core';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import portraits from '../../assets/settings/agent-avatars.json' with { type: 'json' };

const output = fileURLToPath(new URL('../../.qa/agent-review/', import.meta.url));
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 876, height: 980 }, deviceScaleFactor: 1 });
  const items = await Promise.all(Object.entries(portraits).map(async ([id, label]) => {
    const svg = await readFile(new URL(`../../web/src/features/subagents/avatars/${id}.svg`, import.meta.url));
    return `<figure><img alt="${label}" src="data:image/svg+xml;base64,${svg.toString('base64')}"><figcaption>${label.split(' · ')[0]}</figcaption></figure>`;
  }));
  await page.setContent(`<style>
    body{margin:0;background:#f8f9fc;color:#212d42;font:14px system-ui;padding:32px 42px}
    header{display:flex;align-items:center;gap:12px;margin:0 15px 26px;font-size:19px;font-weight:550}
    strong{font-size:24px;letter-spacing:-1px}i{color:#aeb7c8;font-style:normal}
    span{margin-left:auto;color:#59687f;font-size:13px;letter-spacing:1px}
    main{display:grid;grid-template-columns:repeat(6,1fr);row-gap:22px}
    img{width:96px;height:96px;border-radius:24px;display:block}
    figure{display:grid;justify-items:center;gap:7px;margin:0}
    figcaption{color:#495568;font-weight:500}
  </style><header><strong>Weave</strong><i>/</i>智能体头像<span>01 — 36</span></header><main>${items.join('')}</main>`);
  assert.equal(await page.locator('img').count(), 36);
  await page.evaluate(() => Promise.all(Array.from(document.images, img => img.decode())));
  await page.screenshot({ path: output + 'portraits.png', fullPage: true });
} finally {
  await browser.close();
}
