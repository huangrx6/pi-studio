/**
 * Read-only Design System, CSS Cascade, Motion, Interactive State Diff,
 * and Scroll Choreography Inspector for the Studio workbench browser.
 *
 * Distills battle-tested extraction techniques from dembrandt (oklab/oklch
 * canvas normalization, semantic token clustering, typography/spacing/radius
 * scales, component fingerprinting), chrome-devtools-mcp (read-only CDP
 * CSS.getMatchedStylesForNode for cross-origin stylesheets), and modern
 * scroll/hover state diffing — while staying strictly within Pi Studio's
 * L1 read-only / no-arbitrary-eval / no-cookie security boundary.
 */
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');
const { assertSiteActionAllowed } = require('./site-policy.cjs');
const { beginBrowserActivity, endBrowserActivity, enqueueBrowserAction } = require('./queue.cjs');
const { requestRevealBrowserTab } = require('./commands.cjs');
const { getMatchedStylesCdp } = require('./cdp.cjs');

const INSPECT_MODES = new Set(['tokens', 'element', 'motion', 'scroll']);

const FIND_DEEP_SNIPPET = `
  const findPiRefDeep = (ref) => {
    if (!ref) return null;
    const selector = '[data-pi-ref=' + JSON.stringify(String(ref)) + ']';
    const search = (root) => {
      if (!root || typeof root.querySelector !== 'function') return null;
      try {
        const direct = root.querySelector(selector);
        if (direct) return direct;
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) {
            const hit = search(el.shadowRoot);
            if (hit) return hit;
          }
          if (el.tagName === 'IFRAME') {
            try { if (el.contentDocument) { const hit = search(el.contentDocument); if (hit) return hit; } } catch {}
          }
        }
      } catch {}
      return null;
    };
    return search(document);
  };
`;

/**
 * Modern CSS color resolver (inspired by dembrandt/lib/extractors/colors.ts):
 * Resolves oklab()/oklch()/color-mix()/hsl()/rgb() via 1x1 canvas while preserving
 * textual alpha before premultiplication.
 */
const COLOR_NORMALIZER_SNIPPET = `
  const _colorCanvas = document.createElement('canvas');
  _colorCanvas.width = _colorCanvas.height = 1;
  const _colorCtx = _colorCanvas.getContext('2d');
  const _modernColorRe = /^(?:oklab|oklch|lab|lch|hwb|color|color-mix)\\(/i;
  const _colorCache = new Map();
  const resolveColorHex = (raw) => {
    if (!raw || typeof raw !== 'string') return '';
    const str = raw.trim();
    if (!str || str === 'transparent' || str === 'rgba(0, 0, 0, 0)') return '';
    if (_colorCache.has(str)) return _colorCache.get(str);
    let out = str;
    const rgba = str.match(/^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)$/i);
    if (rgba) {
      const a = rgba[4] !== undefined ? parseFloat(rgba[4]) : 1;
      if (a < 0.04) { _colorCache.set(str, ''); return ''; }
      const hex = '#' + [rgba[1], rgba[2], rgba[3]].map((n) => parseInt(n, 10).toString(16).padStart(2, '0')).join('');
      out = a < 0.99 ? hex + ' (' + Math.round(a * 100) + '%)' : hex;
    } else if (/^#[0-9a-f]{6}$/i.test(str)) {
      out = str.toLowerCase();
    } else if (/^#[0-9a-f]{3}$/i.test(str)) {
      out = ('#' + str[1] + str[1] + str[2] + str[2] + str[3] + str[3]).toLowerCase();
    } else if (_colorCtx) {
      let alpha = 1;
      let opaque = str;
      if (_modernColorRe.test(str)) {
        const am = str.match(/\\/\\s*([\\d.]+%?)\\s*\\)$/);
        if (am) {
          alpha = am[1].endsWith('%') ? parseFloat(am[1]) / 100 : parseFloat(am[1]);
          opaque = str.slice(0, str.lastIndexOf('/')).trimEnd() + ')';
        }
      }
      if (alpha < 0.04) { _colorCache.set(str, ''); return ''; }
      try {
        _colorCtx.fillStyle = '#010203';
        _colorCtx.fillStyle = opaque;
        if (_colorCtx.fillStyle !== '#010203') {
          _colorCtx.clearRect(0, 0, 1, 1);
          _colorCtx.fillRect(0, 0, 1, 1);
          const [r, g, b, aByte] = _colorCtx.getImageData(0, 0, 1, 1).data;
          if (aByte > 8) {
            const hex = '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
            out = alpha < 0.99 ? hex + ' (' + Math.round(alpha * 100) + '%)' : hex;
          } else {
            out = '';
          }
        }
      } catch {}
    }
    _colorCache.set(str, out);
    return out;
  };
  const pureHex = (val) => {
    const m = String(val || '').match(/^#[0-9a-f]{6}/i);
    return m ? m[0].toLowerCase() : '';
  };
  const hexChroma = (hex) => {
    if (!hex || hex.length !== 7) return 0;
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min || l < 0.08 || l > 0.92) return 0;
    return l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
  };
  const hexHue = (hex) => {
    if (!hex || hex.length !== 7) return -1;
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return -1;
    let h = max === r ? (((g - b) / d) % 6 + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    return h < 0 ? h + 360 : h;
  };
`;

function buildTokensInspectScript() {
  return `(() => {
    ${COLOR_NORMALIZER_SNIPPET}
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const docEl = document.documentElement;
    const body = document.body;
    const rootStyle = getComputedStyle(docEl);
    const bodyStyle = body ? getComputedStyle(body) : rootStyle;
    const rootPx = parseFloat(rootStyle.fontSize) || 16;

    // 1. Author CSS custom properties (filtering framework noise like dembrandt)
    const cssVariables = {};
    const skipPrefixes = ['--tw-', '--wp--preset', '--el-', '--p-', '--chakra-', '--mantine-', '--ant-', '--bs-', '--swiper-', '--toastify-'];
    const frameworkPalette = /^--(?:tw-)?colors?-(?:slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|\\d00|950)$/;
    for (const el of [docEl, body].filter(Boolean)) {
      const cs = getComputedStyle(el);
      for (let i = 0; i < cs.length; i += 1) {
        const prop = cs[i];
        if (!prop || !prop.startsWith('--')) continue;
        if (skipPrefixes.some((p) => prop.startsWith(p))) continue;
        if (frameworkPalette.test(prop)) continue;
        const val = cs.getPropertyValue(prop).trim();
        if (!val || val.length > 140) continue;
        if (Object.keys(cssVariables).length >= 60) break;
        if (!Object.prototype.hasOwnProperty.call(cssVariables, prop)) {
          const hex = /^(#|rgb|hsl|hwb|oklab|oklch|lab|lch|color)/i.test(val) ? resolveColorHex(val) : '';
          cssVariables[prop] = hex && hex !== val ? val + ' (' + hex + ')' : val;
        }
      }
    }

    // 2. Walk visible elements (bounded to 900 for speed)
    const allEls = Array.from(document.querySelectorAll('*')).slice(0, 900);
    const bgCounts = new Map();
    const textCounts = new Map();
    const ctaColors = new Map();
    const typoMap = new Map();
    const familyBodyWeights = new Map();
    const spacingMap = new Map();
    const radiusMap = new Map();
    const borderMap = new Map();
    const shadowMap = new Map();
    const backdropMap = new Map();
    const buttonSamples = [];
    const buttonSeen = new Set();
    const inputSamples = [];
    const inputSeen = new Set();
    const svgSummaries = [];
    const varAxes = new Set();
    const otFeatures = new Set();

    const bump = (map, key, inc = 1) => { if (key) map.set(key, (map.get(key) || 0) + inc); };
    const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'HEAD', 'TITLE', 'BR', 'PATH', 'G', 'DEFS', 'CLIPPATH', 'STOP', 'RECT', 'CIRCLE', 'LINE', 'POLYGON']);

    for (const el of allEls) {
      if (el.id === 'pi-agent-overlay-root' || el.id === 'pi-browser-highlight-label') continue;
      if (skipTags.has(el.tagName)) continue;
      let cs;
      let rect;
      try {
        cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
      } catch {
        continue;
      }

      const tag = el.tagName.toLowerCase();
      const role = String(el.getAttribute('role') || '').toLowerCase();
      const bg = resolveColorHex(cs.backgroundColor);
      const fg = resolveColorHex(cs.color);
      if (bg) bump(bgCounts, bg);
      if (fg) bump(textCounts, fg);

      if ((tag === 'button' || tag === 'a' || role === 'button') && rect.height >= 24 && rect.height <= 90 && rect.width >= 36 && rect.width <= 520) {
        const bgHex = pureHex(bg);
        if (bgHex) bump(ctaColors, bgHex, hexChroma(bgHex) > 0.2 ? 3 : 1);
        const btnText = norm(el.innerText || el.textContent).slice(0, 32);
        const hasBg = Boolean(bg) || (cs.backgroundImage && cs.backgroundImage !== 'none' && cs.backgroundImage.includes('gradient'));
        const bw = parseFloat(cs.borderTopWidth) || 0;
        const hasBorder = bw > 0 && Boolean(resolveColorHex(cs.borderTopColor));
        if (btnText && (hasBg || hasBorder) && buttonSamples.length < 6) {
          const fp = [bg, cs.backgroundImage !== 'none' ? 'grad' : '', fg, cs.borderRadius, cs.padding, cs.fontSize].join('|');
          if (!buttonSeen.has(fp)) {
            buttonSeen.add(fp);
            buttonSamples.push({
              text: btnText,
              ref: el.getAttribute('data-pi-ref') || undefined,
              bg: bg || (cs.backgroundImage !== 'none' ? cs.backgroundImage.slice(0, 90) : 'transparent'),
              color: fg,
              radius: cs.borderRadius,
              padding: cs.padding,
              border: hasBorder ? (cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + resolveColorHex(cs.borderTopColor)) : undefined,
              shadow: cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 100) : undefined,
              font: cs.fontSize + '/' + cs.fontWeight,
              transition: cs.transition !== 'all 0s ease 0s' && cs.transitionDuration !== '0s' ? cs.transition.slice(0, 100) : undefined,
            });
          }
        }
      }

      if ((tag === 'input' || tag === 'textarea' || tag === 'select' || role === 'combobox') && inputSamples.length < 4) {
        const fp = [tag, bg, cs.borderRadius, cs.borderTopWidth, cs.height].join('|');
        if (!inputSeen.has(fp)) {
          inputSeen.add(fp);
          inputSamples.push({
            tag,
            bg: bg || 'transparent',
            color: fg,
            radius: cs.borderRadius,
            border: (parseFloat(cs.borderTopWidth) || 0) > 0 ? (cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + resolveColorHex(cs.borderTopColor)) : undefined,
            height: Math.round(rect.height) + 'px',
            padding: cs.padding,
          });
        }
      }

      if (tag === 'svg' && svgSummaries.length < 12) {
        svgSummaries.push({
          viewBox: el.getAttribute('viewBox') || '',
          size: Math.round(rect.width) + 'x' + Math.round(rect.height),
          label: norm(el.getAttribute('aria-label') || el.closest('button, a')?.innerText || '').slice(0, 40) || undefined,
          paths: el.querySelectorAll('path, circle, rect, line, polygon').length,
        });
      }

      // Typography scale
      const primaryFamily = (cs.fontFamily || '').split(',')[0].replace(/['"]/g, '').trim();
      if (primaryFamily && (tag.match(/^h[1-6]$/) || tag === 'p' || tag === 'a' || tag === 'button' || tag === 'li' || tag === 'span' || tag === 'body')) {
        const directTextLen = Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3)
          .reduce((sum, n) => sum + norm(n.textContent).length, 0);
        if (directTextLen > 0) {
          if (tag === 'p' || tag === 'li' || tag === 'span' || tag === 'body') {
            bump(familyBodyWeights, primaryFamily, directTextLen);
          }
          const slot = tag.match(/^h[1-6]$/) ? tag : (tag === 'button' ? 'button' : 'body');
          const tKey = [slot, primaryFamily, cs.fontSize, cs.fontWeight, cs.lineHeight].join('|');
          const cur = typoMap.get(tKey) || {
            role: slot,
            family: primaryFamily,
            size: cs.fontSize,
            weight: cs.fontWeight,
            lineHeight: cs.lineHeight,
            letterSpacing: cs.letterSpacing !== 'normal' ? cs.letterSpacing : undefined,
            count: 0,
          };
          cur.count += 1;
          typoMap.set(tKey, cur);
        }
      }
      if (cs.fontVariationSettings && cs.fontVariationSettings !== 'normal') varAxes.add(cs.fontVariationSettings);
      if (cs.fontFeatureSettings && cs.fontFeatureSettings !== 'normal') otFeatures.add(cs.fontFeatureSettings);

      // Spacing, radius, borders, shadows, backdrop
      for (const prop of ['paddingTop', 'paddingBottom', 'marginTop', 'marginBottom', 'gap']) {
        const px = Math.round(parseFloat(cs[prop]));
        if (px > 0 && px <= 240) bump(spacingMap, px);
      }
      if (cs.borderRadius && cs.borderRadius !== '0px') {
        const r = cs.borderRadius;
        const entry = radiusMap.get(r) || { value: r, count: 0, contexts: new Set() };
        entry.count += 1;
        if (entry.contexts.size < 4) entry.contexts.add(role || tag);
        radiusMap.set(r, entry);
      }
      const bw = cs.borderTopWidth;
      const bs = cs.borderTopStyle;
      const bc = resolveColorHex(cs.borderTopColor);
      if (bw && bw !== '0px' && bs && bs !== 'none' && bc) {
        bump(borderMap, bw + ' ' + bs + ' ' + bc);
      }
      if (cs.boxShadow && cs.boxShadow !== 'none') bump(shadowMap, cs.boxShadow.slice(0, 140));
      const bf = cs.backdropFilter || cs.webkitBackdropFilter;
      if (bf && bf !== 'none') bump(backdropMap, bf.slice(0, 80));
    }

    // 3. Fonts & @media breakpoints from stylesheets
    const googleFonts = [];
    const customFonts = [];
    const breakpointSet = new Set();
    document.querySelectorAll('link[href*="fonts.googleapis.com"], link[href*="fonts.gstatic.com"]').forEach((l) => {
      const m = String(l.href || '').match(/family=([^&:%]+)/g) || [];
      m.forEach((raw) => {
        const name = decodeURIComponent(raw.replace('family=', '').split(':')[0]).replace(/\\+/g, ' ');
        if (name && !googleFonts.includes(name)) googleFonts.push(name);
      });
    });
    for (const sheet of Array.from(document.styleSheets || [])) {
      try {
        for (const rule of Array.from(sheet.cssRules || [])) {
          if (typeof CSSFontFaceRule !== 'undefined' && rule instanceof CSSFontFaceRule) {
            const fam = (rule.style.getPropertyValue('font-family') || '').replace(/['"]/g, '').trim();
            if (fam && !customFonts.includes(fam) && !googleFonts.includes(fam)) customFonts.push(fam);
          } else if (typeof CSSMediaRule !== 'undefined' && rule instanceof CSSMediaRule) {
            const text = rule.conditionText || rule.media?.mediaText || '';
            for (const m of text.matchAll(/(?:min|max)-width:\\s*(\\d+(?:\\.\\d+)?(?:px|em|rem))/gi)) {
              breakpointSet.add(m[0].toLowerCase().replace(/\\s+/g, ' '));
            }
          }
        }
      } catch {
        // Cross-origin stylesheet; computed styles still captured above.
      }
    }

    // 4. Semantic color summary
    const pageBg = resolveColorHex(bodyStyle.backgroundColor) || resolveColorHex(rootStyle.backgroundColor) || '#ffffff';
    const pageText = resolveColorHex(bodyStyle.color) || '#000000';
    const sortedCta = Array.from(ctaColors.entries()).sort((a, b) => b[1] - a[1]);
    const primaryColor = sortedCta.find(([h]) => hexChroma(h) > 0.18)?.[0] || sortedCta[0]?.[0] || '';
    const primaryHue = hexHue(primaryColor);
    const accentColor = sortedCta.find(([h]) => {
      if (h === primaryColor || hexChroma(h) < 0.18) return false;
      const hue = hexHue(h);
      if (primaryHue < 0 || hue < 0) return true;
      const diff = Math.abs(hue - primaryHue) % 360;
      return Math.min(diff, 360 - diff) >= 25;
    })?.[0] || '';

    const spacingVals = Array.from(spacingMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .sort((a, b) => a[0] - b[0])
      .map(([px, count]) => ({ px: px + 'px', rem: (px / rootPx).toFixed(2) + 'rem', count }));
    const totalSpacing = spacingVals.reduce((s, v) => s + v.count, 0);
    const stepShare = (step) => totalSpacing ? spacingVals.reduce((s, v) => (parseInt(v.px, 10) % step === 0 ? s + v.count : s), 0) / totalSpacing : 0;
    const spacingScale = stepShare(8) >= 0.6 ? '8px' : stepShare(4) >= 0.6 ? '4px' : 'custom';

    const uaDefaults = new Set(['times', 'times new roman', 'serif']);
    const bodyBaseFam = (bodyStyle.fontFamily || '').split(',')[0].replace(/['"]/g, '').trim();
    const topBodyFam = Array.from(familyBodyWeights.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const bodyFont = (bodyBaseFam && !uaDefaults.has(bodyBaseFam.toLowerCase()) && (familyBodyWeights.get(bodyBaseFam) || 0) > 0)
      ? bodyBaseFam
      : (topBodyFam || bodyBaseFam);

    return {
      url: location.href,
      title: document.title || '',
      viewport: { width: window.innerWidth, height: window.innerHeight, scrollHeight: Math.max(docEl.scrollHeight || 0, body?.scrollHeight || 0) },
      colorScheme: {
        declared: rootStyle.colorScheme || 'normal',
        prefersDark: Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches),
      },
      colors: {
        semantic: {
          background: pageBg,
          text: pageText,
          ...(primaryColor ? { primary: primaryColor } : {}),
          ...(accentColor ? { accent: accentColor } : {}),
        },
        backgrounds: Array.from(bgCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([color, count]) => ({ color, count })),
        texts: Array.from(textCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([color, count]) => ({ color, count })),
      },
      cssVariables,
      typography: {
        bodyFont,
        rootFontSize: rootStyle.fontSize,
        googleFonts,
        customFonts: customFonts.slice(0, 12),
        scale: Array.from(typoMap.values()).sort((a, b) => parseFloat(b.size) - parseFloat(a.size)).slice(0, 12),
        ...(varAxes.size ? { variableAxes: Array.from(varAxes).slice(0, 6) } : {}),
        ...(otFeatures.size ? { openTypeFeatures: Array.from(otFeatures).slice(0, 6) } : {}),
      },
      spacing: { baseGrid: spacingScale, values: spacingVals },
      radii: Array.from(radiusMap.values()).sort((a, b) => b.count - a.count).slice(0, 8).map((r) => ({ value: r.value, count: r.count, contexts: Array.from(r.contexts) })),
      borders: Array.from(borderMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([border, count]) => ({ border, count })),
      shadows: Array.from(shadowMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([shadow, count]) => ({ shadow, count })),
      ...(backdropMap.size ? { backdropFilters: Array.from(backdropMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([value, count]) => ({ value, count })) } : {}),
      breakpoints: Array.from(breakpointSet).slice(0, 12),
      components: { buttons: buttonSamples, inputs: inputSamples },
      svgs: svgSummaries,
    };
  })()`;
}

function buildElementInspectScript({ ref = '', selector = '', includeSvg = true } = {}) {
  return `(() => {
    ${FIND_DEEP_SNIPPET}
    ${COLOR_NORMALIZER_SNIPPET}
    const targetRef = ${JSON.stringify(String(ref || ''))};
    const targetSel = ${JSON.stringify(String(selector || ''))};
    let el = null;
    if (targetRef) {
      el = findPiRefDeep(targetRef);
    } else if (targetSel) {
      try { el = document.querySelector(targetSel); } catch { return { ok: false, error: '无效的 CSS selector' }; }
    }
    if (!el) return { ok: false, error: targetRef ? '找不到 ref，请重新 browser_snapshot' : '找不到匹配元素：' + targetSel };

    const win = el.ownerDocument?.defaultView || window;
    const cs = win.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const isTopDoc = el.ownerDocument === document && el.getRootNode?.() === document;
    let cdpSelector = '';
    if (isTopDoc) {
      document.querySelectorAll('[data-pi-inspect-target="1"]').forEach((n) => n.removeAttribute('data-pi-inspect-target'));
      el.setAttribute('data-pi-inspect-target', '1');
      cdpSelector = '[data-pi-inspect-target="1"]';
    }

    const pickStyle = (style) => {
      const out = {
        display: style.display,
        position: style.position,
        boxSizing: style.boxSizing,
        color: resolveColorHex(style.color) || style.color,
        backgroundColor: resolveColorHex(style.backgroundColor) || 'transparent',
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        padding: style.padding,
        margin: style.margin,
        borderRadius: style.borderRadius,
      };
      if (style.letterSpacing && style.letterSpacing !== 'normal') out.letterSpacing = style.letterSpacing;
      if (style.backgroundImage && style.backgroundImage !== 'none') out.backgroundImage = style.backgroundImage.slice(0, 240);
      if (parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderBottomWidth) > 0) {
        out.border = style.borderTopWidth + ' ' + style.borderTopStyle + ' ' + (resolveColorHex(style.borderTopColor) || style.borderTopColor);
      }
      if (style.display.includes('flex')) {
        out.flex = { direction: style.flexDirection, justify: style.justifyContent, align: style.alignItems, wrap: style.flexWrap, gap: style.gap };
      }
      if (style.display.includes('grid')) {
        out.grid = { columns: style.gridTemplateColumns, rows: style.gridTemplateRows, gap: style.gap };
      }
      if (style.boxShadow && style.boxShadow !== 'none') out.boxShadow = style.boxShadow;
      if (style.opacity !== '1') out.opacity = style.opacity;
      if (style.overflow !== 'visible') out.overflow = style.overflow;
      if (style.zIndex && style.zIndex !== 'auto') out.zIndex = style.zIndex;
      if (style.transform && style.transform !== 'none') out.transform = style.transform;
      if (style.transformOrigin && style.transform !== 'none') out.transformOrigin = style.transformOrigin;
      if (style.transitionDuration && style.transitionDuration !== '0s') {
        out.transition = style.transition;
      }
      if (style.animationName && style.animationName !== 'none') {
        out.animation = style.animation;
      }
      const bf = style.backdropFilter || style.webkitBackdropFilter;
      if (bf && bf !== 'none') out.backdropFilter = bf;
      if (style.filter && style.filter !== 'none') out.filter = style.filter;
      if (style.cursor && style.cursor !== 'auto') out.cursor = style.cursor;
      return out;
    };

    const readPseudo = (pseudo) => {
      try {
        const ps = win.getComputedStyle(el, pseudo);
        if (!ps || !ps.content || ps.content === 'none' || ps.content === 'normal') return null;
        return { content: ps.content, ...pickStyle(ps) };
      } catch {
        return null;
      }
    };

    let svgMarkup = '';
    if (${includeSvg ? 'true' : 'false'}) {
      const svgEl = el.tagName.toLowerCase() === 'svg' ? el : (el.querySelector ? el.querySelector('svg') : null);
      if (svgEl) svgMarkup = String(svgEl.outerHTML || '').slice(0, 4000);
    }

    const attrs = {};
    for (const name of ['id', 'class', 'role', 'href', 'type', 'aria-label', 'aria-expanded', 'data-state']) {
      const val = el.getAttribute(name);
      if (val) attrs[name] = val.slice(0, 160);
    }

    return {
      ok: true,
      cdpSelector,
      element: {
        tag: el.tagName.toLowerCase(),
        ref: el.getAttribute('data-pi-ref') || targetRef || undefined,
        text: String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140),
        attrs,
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) },
        computed: pickStyle(cs),
        ...(readPseudo('::before') ? { before: readPseudo('::before') } : {}),
        ...(readPseudo('::after') ? { after: readPseudo('::after') } : {}),
        ...(svgMarkup ? { svg: svgMarkup } : {}),
        ...(el.tagName === 'IMG' ? { image: { src: el.currentSrc || el.src || '', naturalWidth: el.naturalWidth, naturalHeight: el.naturalHeight } } : {}),
      },
    };
  })()`;
}

function buildMotionInspectScript() {
  return `(() => {
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const durations = new Map();
    const easings = new Map();
    const contexts = {};
    const animatedElements = [];
    const bump = (map, key) => { if (key) map.set(key, (map.get(key) || 0) + 1); };

    // Context + easing classification inspired by dembrandt/lib/extractors/breakpoints.ts
    const getContext = (el) => {
      const tag = el.tagName.toLowerCase();
      const role = String(el.getAttribute('role') || '').toLowerCase();
      const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
      const id = String(el.id || '').toLowerCase();
      const hint = cls + ' ' + id + ' ' + role;
      if (tag === 'button' || role === 'button' || hint.includes('btn')) return 'button';
      if (tag === 'a' || role === 'link') return 'link';
      if (tag === 'nav' || role === 'navigation' || hint.includes('nav') || hint.includes('menu')) return 'nav';
      if (hint.includes('modal') || hint.includes('dialog') || hint.includes('drawer')) return 'modal';
      if (hint.includes('card') || hint.includes('tile')) return 'card';
      if (hint.includes('hero') || hint.includes('banner') || hint.includes('header')) return 'hero';
      if (hint.includes('tooltip') || hint.includes('popover') || hint.includes('dropdown')) return 'overlay';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || role === 'combobox') return 'input';
      if (tag === 'img' || tag === 'video' || hint.includes('media')) return 'media';
      return 'other';
    };
    const parseDurationMs = (val) => {
      if (!val || val === '0s') return 0;
      return val.endsWith('ms') ? parseFloat(val) : parseFloat(val) * 1000;
    };
    const classifyEasing = (val) => {
      if (!val) return 'custom';
      if (['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'].includes(val)) return val;
      const m = val.match(/cubic-bezier\\(([\\d.]+),\\s*([\\d.-]+),\\s*([\\d.]+),\\s*([\\d.-]+)\\)/);
      if (m) {
        const x1 = parseFloat(m[1]), y1 = parseFloat(m[2]), y2 = parseFloat(m[4]);
        if (y1 < 0 || y1 > 1 || y2 < 0 || y2 > 1) return 'spring';
        if (x1 < 0.2) return 'ease-out';
        if (x1 > 0.6) return 'ease-in';
      }
      return 'custom';
    };

    const splitTop = (raw) => {
      const parts = [];
      let depth = 0, start = 0;
      const str = String(raw || '');
      for (let i = 0; i < str.length; i += 1) {
        if (str[i] === '(') depth += 1;
        else if (str[i] === ')') depth = Math.max(0, depth - 1);
        else if (str[i] === ',' && depth === 0) { parts.push(str.slice(start, i).trim()); start = i + 1; }
      }
      parts.push(str.slice(start).trim());
      return parts.filter(Boolean);
    };

    const allEls = Array.from(document.querySelectorAll('*')).slice(0, 1200);
    for (const el of allEls) {
      if (el.id === 'pi-agent-overlay-root' || el.id === 'pi-browser-highlight-label') continue;
      let cs;
      let rect;
      try {
        cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
      } catch {
        continue;
      }
      const tdurs = splitTop(cs.transitionDuration).filter((d) => d && d !== '0s' && parseDurationMs(d) > 0);
      const teases = splitTop(cs.transitionTimingFunction);
      const tprops = splitTop(cs.transitionProperty);
      const adurs = splitTop(cs.animationDuration).filter((d) => d && d !== '0s' && parseDurationMs(d) > 0);
      const aeases = splitTop(cs.animationTimingFunction);
      const hasAnim = Boolean(cs.animationName && cs.animationName !== 'none');
      const hasTrans = tdurs.length > 0 && tprops.some((p) => p !== 'none');
      const hasTransform = Boolean(cs.transform && cs.transform !== 'none');
      const ctx = getContext(el);

      tdurs.forEach((d) => {
        const entry = durations.get(d) || { value: d, ms: Math.round(parseDurationMs(d)), count: 0 };
        entry.count += 1;
        durations.set(d, entry);
      });
      if (hasTrans) {
        teases.forEach((e) => {
          const entry = easings.get(e) || { value: e, type: classifyEasing(e), count: 0 };
          entry.count += 1;
          easings.set(e, entry);
        });
        if (ctx !== 'other') {
          if (!contexts[ctx]) contexts[ctx] = { durations: new Map(), easings: new Map(), props: new Map(), count: 0 };
          const cx = contexts[ctx];
          cx.count += 1;
          tdurs.forEach((d) => bump(cx.durations, d));
          teases.forEach((e) => bump(cx.easings, e));
          tprops.forEach((p) => { if (p && p !== 'all' && p !== 'none') bump(cx.props, p); });
        }
      }
      if (hasAnim) {
        adurs.forEach((d) => {
          const entry = durations.get(d) || { value: d, ms: Math.round(parseDurationMs(d)), count: 0 };
          entry.count += 1;
          durations.set(d, entry);
        });
        aeases.forEach((e) => {
          const entry = easings.get(e) || { value: e, type: classifyEasing(e), count: 0 };
          entry.count += 1;
          easings.set(e, entry);
        });
      }

      if ((hasAnim || hasTrans || hasTransform) && animatedElements.length < 30) {
        animatedElements.push({
          tag: el.tagName.toLowerCase(),
          context: ctx,
          ref: el.getAttribute('data-pi-ref') || undefined,
          text: norm(el.getAttribute('aria-label') || el.innerText || '').slice(0, 48) || undefined,
          ...(hasTrans ? { transition: cs.transition.slice(0, 140) } : {}),
          ...(hasAnim ? { animation: cs.animation.slice(0, 140) } : {}),
          ...(hasTransform ? { transform: cs.transform } : {}),
          ...(cs.willChange && cs.willChange !== 'auto' ? { willChange: cs.willChange } : {}),
        });
      }
    }

    const contextProfiles = {};
    for (const [k, cx] of Object.entries(contexts)) {
      const topEasing = Array.from(cx.easings.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      contextProfiles[k] = {
        count: cx.count,
        durations: Array.from(cx.durations.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([v]) => v),
        easing: topEasing,
        easingType: topEasing ? classifyEasing(topEasing) : null,
        props: Array.from(cx.props.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([v]) => v),
      };
    }

    // Active Web Animations API entries
    const activeAnimations = [];
    if (typeof document.getAnimations === 'function') {
      try {
        for (const anim of document.getAnimations().slice(0, 25)) {
          const timing = anim.effect?.getTiming?.() || {};
          const target = anim.effect?.target;
          activeAnimations.push({
            name: anim.animationName || anim.transitionProperty || anim.id || 'web-animation',
            playState: anim.playState,
            duration: timing.duration,
            delay: timing.delay || 0,
            easing: timing.easing,
            iterations: timing.iterations === Infinity ? 'infinite' : timing.iterations,
            target: target ? {
              tag: target.tagName?.toLowerCase(),
              ref: target.getAttribute?.('data-pi-ref') || undefined,
              text: norm(target.innerText || target.getAttribute?.('aria-label') || '').slice(0, 40) || undefined,
            } : undefined,
          });
        }
      } catch {}
    }

    // @keyframes from accessible stylesheets
    const keyframes = [];
    const seenKf = new Set();
    for (const sheet of Array.from(document.styleSheets || [])) {
      try {
        for (const rule of Array.from(sheet.cssRules || [])) {
          if (typeof CSSKeyframesRule !== 'undefined' && rule instanceof CSSKeyframesRule) {
            if (seenKf.has(rule.name) || keyframes.length >= 20) continue;
            seenKf.add(rule.name);
            keyframes.push({
              name: rule.name,
              steps: Array.from(rule.cssRules || []).slice(0, 8).map((step) => ({
                offset: step.keyText,
                css: String(step.style?.cssText || '').slice(0, 180),
              })),
            });
          }
        }
      } catch {}
    }

    return {
      url: location.href,
      durations: Array.from(durations.values()).sort((a, b) => a.ms - b.ms).slice(0, 10),
      easings: Array.from(easings.values()).sort((a, b) => b.count - a.count).slice(0, 10),
      contexts: contextProfiles,
      activeAnimations,
      keyframes,
      animatedElements,
    };
  })()`;
}

function buildScrollChoreographyScript({ stops = 5 } = {}) {
  const count = Math.min(8, Math.max(3, Number(stops) || 5));
  return `(async () => {
    ${COLOR_NORMALIZER_SNIPPET}
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const docEl = document.documentElement;
    const body = document.body;
    const origX = window.scrollX || 0;
    const origY = window.scrollY || 0;
    const vh = Math.max(1, window.innerHeight || docEl?.clientHeight || 0);
    const totalH = Math.max(docEl?.scrollHeight || 0, body?.scrollHeight || 0, vh);
    const maxScroll = Math.max(0, totalH - vh);

    const stopYs = [];
    const numStops = maxScroll < 40 ? 1 : ${count};
    for (let i = 0; i < numStops; i += 1) {
      stopYs.push(numStops === 1 ? 0 : Math.round((maxScroll * i) / (numStops - 1)));
    }

    // Collect key structural/visual candidates
    const raw = Array.from(document.querySelectorAll(
      'header, nav, section, article, main > *, h1, h2, [data-pi-ref], img, video, canvas, [style*="transform"], [class*="sticky"], [class*="fixed"], [class*="parallax"], [class*="hero"]'
    ));
    const seen = new Set();
    const candidates = [];
    for (const el of raw) {
      if (seen.has(el) || el.id === 'pi-agent-overlay-root' || el.id === 'pi-browser-highlight-label') continue;
      seen.add(el);
      const cs = getComputedStyle(el);
      if (cs.display === 'none') continue;
      candidates.push(el);
      if (candidates.length >= 80) break;
    }

    const labelOf = (el) => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? '#' + el.id : '';
      const ref = el.getAttribute('data-pi-ref') ? ' [' + el.getAttribute('data-pi-ref') + ']' : '';
      const txt = norm(el.getAttribute('aria-label') || el.innerText || '').slice(0, 36);
      return tag + id + ref + (txt ? ' "' + txt + '"' : '');
    };

    const records = candidates.map((el) => ({ el, label: labelOf(el), samples: [] }));
    const waitFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    try {
      for (const y of stopYs) {
        window.scrollTo({ top: y, left: origX, behavior: 'instant' });
        await waitFrames();
        for (const rec of records) {
          try {
            const cs = getComputedStyle(rec.el);
            const r = rec.el.getBoundingClientRect();
            rec.samples.push({
              scrollY: y,
              top: Math.round(r.top),
              height: Math.round(r.height),
              position: cs.position,
              transform: cs.transform || 'none',
              opacity: Number(parseFloat(cs.opacity).toFixed(2)),
              bg: resolveColorHex(cs.backgroundColor) || 'transparent',
              backdrop: (cs.backdropFilter || cs.webkitBackdropFilter || 'none').slice(0, 60),
              shadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 80) : 'none',
            });
          } catch {}
        }
      }
    } finally {
      window.scrollTo({ top: origY, left: origX, behavior: 'instant' });
      await waitFrames();
    }

    const stickyOrFixed = [];
    const transformMotion = [];
    const opacityReveals = [];
    const styleTransitions = [];

    for (const rec of records) {
      const s = rec.samples;
      if (s.length < 2) continue;
      const first = s[0];
      const positions = new Set(s.map((x) => x.position));
      if (positions.has('sticky') || positions.has('fixed')) {
        const pinnedTops = [...new Set(s.map((x) => x.top))];
        if (pinnedTops.length <= 2 || s.some((x, idx) => idx > 0 && Math.abs(x.top - s[idx - 1].top) <= 2)) {
          stickyOrFixed.push({
            element: rec.label,
            position: positions.has('sticky') ? 'sticky' : 'fixed',
            pinnedTop: first.top,
            heightRange: [Math.min(...s.map((x) => x.height)), Math.max(...s.map((x) => x.height))],
          });
        }
      }
      const uniqueTransforms = [...new Set(s.map((x) => x.transform))];
      if (uniqueTransforms.length > 1) {
        transformMotion.push({
          element: rec.label,
          keyframes: s.map((x) => ({ scrollY: x.scrollY, transform: x.transform, top: x.top })),
        });
      }
      const uniqueOpacities = [...new Set(s.map((x) => x.opacity))];
      if (uniqueOpacities.length > 1) {
        opacityReveals.push({
          element: rec.label,
          keyframes: s.map((x) => ({ scrollY: x.scrollY, opacity: x.opacity })),
        });
      }
      const changedStyles = [];
      if (new Set(s.map((x) => x.bg)).size > 1) changedStyles.push({ prop: 'backgroundColor', values: [...new Set(s.map((x) => x.bg))] });
      if (new Set(s.map((x) => x.backdrop)).size > 1) changedStyles.push({ prop: 'backdropFilter', values: [...new Set(s.map((x) => x.backdrop))] });
      if (new Set(s.map((x) => x.shadow)).size > 1) changedStyles.push({ prop: 'boxShadow', values: [...new Set(s.map((x) => x.shadow))] });
      if (Math.max(...s.map((x) => x.height)) - Math.min(...s.map((x) => x.height)) >= 4) {
        changedStyles.push({ prop: 'height', values: [...new Set(s.map((x) => x.height + 'px'))] });
      }
      if (changedStyles.length) {
        styleTransitions.push({ element: rec.label, changes: changedStyles });
      }
    }

    return {
      url: location.href,
      pageHeight: totalH,
      viewportHeight: vh,
      sampledScrollYs: stopYs,
      stickyOrFixed: stickyOrFixed.slice(0, 12),
      transformMotion: transformMotion.slice(0, 15),
      opacityReveals: opacityReveals.slice(0, 15),
      styleTransitions: styleTransitions.slice(0, 12),
    };
  })()`;
}

async function captureInteractiveStateDiff(contents, { ref, trigger = 'hover' }) {
  const target = String(ref || '').trim();
  if (!target) return null;
  const readStyleScript = `(() => {
    ${FIND_DEEP_SNIPPET}
    ${COLOR_NORMALIZER_SNIPPET}
    const el = findPiRefDeep(${JSON.stringify(target)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const win = el.ownerDocument?.defaultView || window;
    const cs = win.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const keys = [
      'color', 'backgroundColor', 'backgroundImage', 'borderColor', 'borderRadius',
      'boxShadow', 'opacity', 'transform', 'scale', 'translate', 'outline',
      'textDecorationLine', 'filter', 'backdropFilter', 'transition', 'animation',
    ];
    const styles = {};
    for (const k of keys) {
      const v = cs[k];
      styles[k] = (k === 'color' || k === 'backgroundColor' || k === 'borderColor')
        ? (resolveColorHex(v) || v)
        : String(v || '');
    }
    let topX = rect.left + rect.width / 2;
    let topY = rect.top + rect.height / 2;
    let curWin = win;
    while (curWin && curWin !== window && curWin.frameElement) {
      const fr = curWin.frameElement.getBoundingClientRect();
      topX += fr.left;
      topY += fr.top;
      curWin = curWin.frameElement.ownerDocument?.defaultView;
    }
    return {
      tag: el.tagName.toLowerCase(),
      className: typeof el.className === 'string' ? el.className : '',
      ariaExpanded: el.getAttribute('aria-expanded'),
      dataState: el.getAttribute('data-state'),
      styles,
      topX: Math.round(topX),
      topY: Math.round(topY),
      animCount: typeof document.getAnimations === 'function' ? document.getAnimations().length : 0,
    };
  })()`;

  const before = await contents.executeJavaScript(readStyleScript, true);
  if (!before) return { ok: false, error: `找不到元素 ${target}` };

  const zoom = typeof contents.getZoomFactor === 'function' ? (Number(contents.getZoomFactor()) || 1) : 1;
  const ix = Math.max(0, Math.round(before.topX * zoom));
  const iy = Math.max(0, Math.round(before.topY * zoom));

  try {
    await contents.executeJavaScript('window.__piAgentInputInFlight = true;', true).catch(() => {});
    if (trigger === 'hover') {
      if (typeof contents.sendInputEvent === 'function') {
        contents.sendInputEvent({ type: 'mouseMove', x: ix, y: iy });
      }
      await contents.executeJavaScript(`(() => {
        ${FIND_DEEP_SNIPPET}
        const el = findPiRefDeep(${JSON.stringify(target)});
        if (!el) return;
        const opts = { bubbles: true, cancelable: true, clientX: ${before.topX}, clientY: ${before.topY} };
        el.dispatchEvent(new PointerEvent('pointerover', { ...opts, pointerType: 'mouse', isPrimary: true }));
        el.dispatchEvent(new MouseEvent('mouseover', opts));
        el.dispatchEvent(new MouseEvent('mouseenter', { ...opts, bubbles: false }));
      })()`, true);
    } else if (trigger === 'focus') {
      await contents.executeJavaScript(`(() => {
        ${FIND_DEEP_SNIPPET}
        const el = findPiRefDeep(${JSON.stringify(target)});
        if (el && typeof el.focus === 'function') el.focus();
      })()`, true);
    } else if (trigger === 'click') {
      if (typeof contents.sendInputEvent === 'function') {
        contents.sendInputEvent({ type: 'mouseMove', x: ix, y: iy });
        contents.sendInputEvent({ type: 'mouseDown', x: ix, y: iy, button: 'left', clickCount: 1 });
        contents.sendInputEvent({ type: 'mouseUp', x: ix, y: iy, button: 'left', clickCount: 1 });
      }
    }
    await new Promise((r) => setTimeout(r, 120));
    const after = await contents.executeJavaScript(readStyleScript, true);
    const styleDiff = {};
    if (after?.styles) {
      for (const [k, afterVal] of Object.entries(after.styles)) {
        if (before.styles[k] !== afterVal) {
          styleDiff[k] = { before: before.styles[k], after: afterVal };
        }
      }
    }
    return {
      ok: true,
      trigger,
      ref: target,
      tag: before.tag,
      transition: after?.styles?.transition || before.styles.transition || '',
      styleDiff,
      classChanged: after ? before.className !== after.className : false,
      ...(after && before.ariaExpanded !== after.ariaExpanded ? { ariaExpanded: { before: before.ariaExpanded, after: after.ariaExpanded } } : {}),
      ...(after && before.dataState !== after.dataState ? { dataState: { before: before.dataState, after: after.dataState } } : {}),
      newAnimations: after ? Math.max(0, after.animCount - before.animCount) : 0,
    };
  } finally {
    if (trigger === 'hover' && typeof contents.sendInputEvent === 'function') {
      try { contents.sendInputEvent({ type: 'mouseMove', x: 0, y: 0 }); } catch {}
    } else if (trigger === 'focus') {
      await contents.executeJavaScript('document.activeElement?.blur?.();', true).catch(() => {});
    }
    await contents.executeJavaScript('window.__piAgentInputInFlight = false;', true).catch(() => {});
  }
}

async function sampleInteractiveHoverDeltas(contents) {
  if (!contents || typeof contents.sendInputEvent !== 'function') return [];
  const candidates = await contents.executeJavaScript(`(() => {
    ${COLOR_NORMALIZER_SNIPPET}
    const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const els = Array.from(document.querySelectorAll('button, a[href], [role="button"]'));
    const out = [];
    const seenFp = new Set();
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    for (const el of els) {
      if (out.length >= 6) break;
      try {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 18 || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
        const text = norm(el.getAttribute('aria-label') || el.innerText || '').slice(0, 32);
        const bg = resolveColorHex(cs.backgroundColor) || 'transparent';
        const fp = el.tagName + '|' + bg + '|' + cs.borderRadius + '|' + cs.transitionDuration;
        if (seenFp.has(fp)) continue;
        seenFp.add(fp);
        const id = 'pi_hs_' + out.length;
        el.setAttribute('data-pi-hover-sample', id);
        out.push({
          id,
          tag: el.tagName.toLowerCase(),
          ref: el.getAttribute('data-pi-ref') || undefined,
          text,
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          before: {
            bg,
            color: resolveColorHex(cs.color) || cs.color,
            transform: cs.transform || 'none',
            opacity: cs.opacity,
            boxShadow: cs.boxShadow || 'none',
            borderColor: resolveColorHex(cs.borderTopColor) || cs.borderTopColor,
            transition: cs.transitionDuration !== '0s' ? cs.transition.slice(0, 120) : '',
          },
        });
      } catch {}
    }
    return out;
  })()`, true);
  if (!Array.isArray(candidates) || !candidates.length) return [];
  const zoom = typeof contents.getZoomFactor === 'function' ? (Number(contents.getZoomFactor()) || 1) : 1;
  const deltas = [];
  try {
    await contents.executeJavaScript('window.__piAgentInputInFlight = true;', true).catch(() => {});
    for (const item of candidates) {
      contents.sendInputEvent({ type: 'mouseMove', x: Math.max(0, Math.round(item.x * zoom)), y: Math.max(0, Math.round(item.y * zoom)) });
      await new Promise((r) => setTimeout(r, 85));
      const after = await contents.executeJavaScript(`(() => {
        ${COLOR_NORMALIZER_SNIPPET}
        const el = document.querySelector('[data-pi-hover-sample=' + JSON.stringify(${JSON.stringify(item.id)}) + ']');
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          bg: resolveColorHex(cs.backgroundColor) || 'transparent',
          color: resolveColorHex(cs.color) || cs.color,
          transform: cs.transform || 'none',
          opacity: cs.opacity,
          boxShadow: cs.boxShadow || 'none',
          borderColor: resolveColorHex(cs.borderTopColor) || cs.borderTopColor,
        };
      })()`, true).catch(() => null);
      if (!after) continue;
      const diff = {};
      for (const k of ['bg', 'color', 'transform', 'opacity', 'boxShadow', 'borderColor']) {
        if (after[k] !== item.before[k]) diff[k] = { from: item.before[k], to: after[k] };
      }
      if (Object.keys(diff).length > 0) {
        let pattern = 'color-shift';
        if (diff.transform) {
          const t = String(diff.transform.to || '');
          const m = t.match(/matrix\(([\d.-]+),\s*[\d.-]+,\s*[\d.-]+,\s*[\d.-]+,\s*([\d.-]+),\s*([\d.-]+)\)/);
          if (m) {
            const sx = parseFloat(m[1]), tx = parseFloat(m[2]), ty = parseFloat(m[3]);
            if (Math.abs(sx - 1) > 0.01) pattern = sx > 1 ? 'scale-up' : 'scale-down';
            else if (Math.abs(ty) > 0.5) pattern = 'slide-y';
            else if (Math.abs(tx) > 0.5) pattern = 'slide-x';
            else pattern = 'transform';
          } else pattern = 'transform';
        } else if (diff.boxShadow) {
          pattern = 'shadow-lift';
        } else if (diff.opacity) {
          pattern = parseFloat(diff.opacity.to) > parseFloat(diff.opacity.from) ? 'fade-in' : 'fade-out';
        }
        deltas.push({
          tag: item.tag,
          ...(item.ref ? { ref: item.ref } : {}),
          text: item.text,
          pattern,
          ...(item.before.transition ? { transition: item.before.transition } : {}),
          delta: diff,
        });
      }
    }
  } finally {
    try { contents.sendInputEvent({ type: 'mouseMove', x: 0, y: 0 }); } catch {}
    await contents.executeJavaScript(`(() => {
      window.__piAgentInputInFlight = false;
      document.querySelectorAll('[data-pi-hover-sample]').forEach((n) => n.removeAttribute('data-pi-hover-sample'));
    })()`, true).catch(() => {});
  }
  return deltas;
}

async function inspectBrowserPage(tabId, options = {}) {
  const mode = INSPECT_MODES.has(String(options.mode || '').trim().toLowerCase())
    ? String(options.mode).trim().toLowerCase()
    : 'tokens';
  const entry = resolveBrowserTab(tabId);
  const needsAct = mode === 'scroll' || Boolean(options.hoverRef || options.focusRef || options.clickRef);
  assertSiteActionAllowed(entry.url, needsAct ? 'act' : 'read');

  return enqueueBrowserAction(entry.id, async () => {
    const live = resolveBrowserTab(entry.id);
    assertSiteActionAllowed(live.url, needsAct ? 'act' : 'read');
    const contents = getTabWebContents(live);
    if (!contents) throw new Error('浏览器标签尚未就绪');
    if (needsAct) {
      try { requestRevealBrowserTab(live.id); } catch {}
    }
    const token = beginBrowserActivity({
      tabId: live.id,
      action: 'inspect',
      label: `分析页面（${mode}）`,
    });
    try {
      if (mode === 'tokens') {
        const data = await contents.executeJavaScript(buildTokensInspectScript(), true);
        return { ok: true, tabId: live.id, mode, ...data };
      }
      if (mode === 'element') {
        const ref = String(options.ref || '').trim();
        const selector = String(options.selector || '').trim().slice(0, 300);
        if (!ref && !selector) throw new Error('element 模式需要提供 ref 或 selector');
        const raw = await contents.executeJavaScript(
          buildElementInspectScript({ ref, selector, includeSvg: options.includeSvg !== false }),
          true,
        );
        if (!raw?.ok) throw new Error(raw?.error || '元素检查失败');
        let matchedCss = null;
        if (raw.cdpSelector && options.includeMatchedCss !== false) {
          matchedCss = await getMatchedStylesCdp(contents, live.id, raw.cdpSelector);
          await contents.executeJavaScript(
            "document.querySelectorAll('[data-pi-inspect-target=\"1\"]').forEach((n) => n.removeAttribute('data-pi-inspect-target'));",
            true,
          ).catch(() => {});
        }
        return {
          ok: true,
          tabId: live.id,
          url: live.url,
          mode,
          element: raw.element,
          ...(matchedCss ? { matchedCss } : {}),
        };
      }
      if (mode === 'motion') {
        const base = await contents.executeJavaScript(buildMotionInspectScript(), true);
        let interactionDiff = null;
        let interactiveDeltas = [];
        if (options.hoverRef) {
          interactionDiff = await captureInteractiveStateDiff(contents, { ref: options.hoverRef, trigger: 'hover' });
        } else if (options.focusRef) {
          interactionDiff = await captureInteractiveStateDiff(contents, { ref: options.focusRef, trigger: 'focus' });
        } else if (options.clickRef) {
          interactionDiff = await captureInteractiveStateDiff(contents, { ref: options.clickRef, trigger: 'click' });
        } else if (options.sampleHover !== false) {
          interactiveDeltas = await sampleInteractiveHoverDeltas(contents);
        }
        return {
          ok: true,
          tabId: live.id,
          mode,
          ...base,
          ...(interactionDiff ? { interactionDiff } : {}),
          ...(interactiveDeltas.length ? { interactiveDeltas } : {}),
        };
      }
      // mode === 'scroll'
      const scrollData = await contents.executeJavaScript(
        buildScrollChoreographyScript({ stops: options.stops }),
        true,
      );
      return { ok: true, tabId: live.id, mode, ...scrollData };
    } finally {
      endBrowserActivity(token);
    }
  });
}

module.exports = {
  INSPECT_MODES,
  buildElementInspectScript,
  buildMotionInspectScript,
  buildScrollChoreographyScript,
  buildTokensInspectScript,
  inspectBrowserPage,
};
