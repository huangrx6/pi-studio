// macOS desktop icon exports. Run with Node on a Mac with Chrome and iconutil.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = fileURLToPath(new URL('../../assets/', import.meta.url));
const source = await readFile(join(assets, 'pi-mark.svg'), 'utf8');
const paths = source.slice(source.indexOf('<path'), source.indexOf('</svg>'));
const temp = await mkdtemp(join(tmpdir(), 'weave-'));
const iconset = join(temp, 'Weave.iconset');
await mkdir(iconset);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  async function raster(svg, size, file) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent('<style>body{margin:0}svg{display:block;width:100%;height:100%}</style>' + svg);
    await page.screenshot({ path: file, omitBackground: true });
  }
  for (const dark of [false, true]) {
    const ink = dark ? '#70a1ff' : '#356bd7';
    const fill = dark ? '#28292e' : '#f7f7f8';
    const edge = dark ? '#46474e' : '#d4d5d9';
    const variant = dark ? 'Dark' : 'Light';
    const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-16 -16 96 96" width="1024" height="1024" fill="' + ink + '">\n  ' + paths + '</svg>\n';
    await writeFile(join(assets, 'AppIcon.icon/Assets/Pi-' + variant + '.svg'), mark);
    const tile = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">'
      + '<rect x="105" y="105" width="814" height="814" rx="201" fill="' + fill + '" stroke="' + edge + '" stroke-width="10"/>'
      + '<g transform="translate(237.33 237.33) scale(8.5833)" fill="' + ink + '">' + paths + '</g></svg>';
    await raster(tile, 1024, join(assets, 'icon' + (dark ? '' : '-light') + '.png'));
    if (!dark) {
      for (const size of [16, 32, 128, 256, 512]) {
        for (const scale of [1, 2]) await raster(tile, size * scale,
          join(iconset, 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'));
      }
      execFileSync('iconutil', ['-c', 'icns', '-o', join(assets, 'icon.icns'), iconset]);
    }
  }
  for (const running of [false, true]) {
    const tray = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -8 72 72">' + paths
      + (running ? '<circle cx="58" cy="0" r="5"/>' : '') + '</svg>';
    for (const scale of [1, 2]) await raster(tray, 18 * scale, join(assets, 'tray' + (running ? 'Running' : '') + 'Template' + (scale === 2 ? '@2x' : '') + '.png'));
  }
} finally {
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
