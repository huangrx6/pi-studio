/**
 * 窗口底色。
 *
 * 原生窗口的 backgroundColor 必须和渲染进程一致（否则启动瞬间会闪一下），
 * 所以这里直接从 palette.css 解析外框使用的 --surface-chrome：窗口的四角、
 * 边缘和启动首帧都应该是外框的 chrome 底色，而不是内容画布色。
 */

const fs = require('node:fs');
const path = require('node:path');

// The native window uses the same palette as the renderer, including at startup.
const palette = fs.readFileSync(path.join(__dirname, '../../../../web/src/styles/palette.css'), 'utf8');
const typography = fs.readFileSync(path.join(__dirname, '../../../../web/src/styles/typography.css'), 'utf8');

/** Independent documents and in-page badges use the renderer's type scale on their own element. */
function scopedTypography(selector) {
  return typography.replaceAll(':root', selector);
}
function paletteBlock(selector) {
  return palette.slice(palette.indexOf(selector) + selector.length).split('}')[0];
}

/** 读取一个颜色令牌；允许一层 var(--x) 别名，因为语义令牌指向四级表面。 */
function readColor(block, name) {
  const raw = block.match(new RegExp(`--${name}:\\s*([^;]+);`, 'i'))?.[1]?.trim();
  if (!raw) return undefined;
  const alias = raw.match(/^var\(\s*--([\w-]+)\s*\)$/);
  return alias ? readColor(block, alias[1]) : (raw.match(/^#[\da-f]{6}$/i) ? raw : undefined);
}

const backgrounds = Object.fromEntries(['light', 'dark'].map((theme) => {
  const block = paletteBlock(theme === 'light' ? ':root {' : ':root[data-theme="dark"] {');
  const color = readColor(block, 'surface-chrome');
  if (!color) throw new Error(`Missing --surface-chrome in the ${theme} palette`);
  return [theme, color];
}));

const APPEARANCE_PALETTES = new Set(['ocean', 'teal', 'jade', 'gold', 'amber', 'rose', 'berry', 'slate']);
const APPEARANCE_RADII = new Set(['square', 'compact', 'standard', 'soft']);

function themeBackground(preference, systemDark) {
  return backgrounds[preference === 'system' ? (systemDark ? 'dark' : 'light') : preference];
}

function resolveWindowAppearance(nativeTheme) {
  let palette = '';
  let radiusStyle = '';
  let visualStyle = '';
  try {
    const { getStudioDatabase } = require('../../core/studio-db.cjs');
    const db = getStudioDatabase();
    if (typeof db?.getSetting === 'function') {
      palette = String(db.getSetting('studio.app.palette') || '');
      radiusStyle = String(db.getSetting('studio.app.radiusStyle') || '');
      visualStyle = String(db.getSetting('studio.app.visualStyle') || '');
    }
  } catch {
    // Fallback to defaults when the Studio database is not initialized.
  }
  const theme = nativeTheme?.shouldUseDarkColors ? 'dark' : 'light';
  return {
    theme,
    palette: APPEARANCE_PALETTES.has(palette) ? palette : '',
    radiusStyle: APPEARANCE_RADII.has(radiusStyle) ? radiusStyle : '',
    visualStyle: visualStyle === 'pop3d' || visualStyle === 'sculpture' ? visualStyle : '',
  };
}

module.exports = { themeBackground, scopedTypography, resolveWindowAppearance };
