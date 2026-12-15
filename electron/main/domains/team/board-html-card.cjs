'use strict';

// Controlled semantic HTML Card compiler, sanitizer, streaming fragment
// auto-closer, Weave Canvas UI Kit CSS, and signed persistent sandbox shell.
//
// Security model:
// - Strictly zero inline <script> inside HTML card fragments; all interactive
//   behaviors (option selection, approval, branch deep-dive, checklists,
//   element quoting, <details> folding) are powered by our host-signed
//   declarative event bridge inside an opaque-origin CSP-locked iframe.
// - Raw hex/rgb/hsl colors and external URLs are rejected so cards stay both
//   sandboxed and visually unified with Weave light/dark themes and palettes.
// - Database stores ONLY the unwrapped semantic fragment (`body_text`), never
//   the compiled shell or Weave UI Kit CSS.

const { createHash } = require('node:crypto');
const { redactString } = require('../logs/index.cjs');
const { getCachedSecretValues } = require('../secrets/index.cjs');

const MAX_HTML_CARD_BYTES = 96 * 1024;
const SVG_NS = 'http://www.w3.org/2000/svg';

const HTML_CARD_TAGS = new Set((
  'div span p h1 h2 h3 h4 h5 strong em small b i u s mark br hr blockquote ' +
  'header footer section main article aside figure figcaption details summary ' +
  'ol ul li dl dt dd code pre sub sup kbd abbr label button input output meter progress ' +
  'table thead tbody tfoot tr th td caption ' +
  'svg g defs clippath mask marker path line circle ellipse rect polyline polygon ' +
  'text tspan textpath title desc style lineargradient radialgradient stop pattern ' +
  'filter fedropshadow fegaussianblur feturbulence fedisplacementmap fecomposite femerge femergenode'
).split(' '));

const VOID_TAGS = new Set((
  'br hr input path line circle ellipse rect polyline polygon stop fegaussianblur ' +
  'feturbulence fedisplacementmap fecomposite femergenode fedropshadow'
).split(' '));

const DANGEROUS_URL = /(?:[a-z][\w+.-]{0,24}:\/\/|(?:file|javascript|vbscript|data|blob|pi-ext|pi-media|mailto):|@import|url\s*\(\s*[^#\s]|(?:^|[\s"'(])\/\/[\w-]+\.)/i;
const RAW_COLOR = /(?:#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|lab|lch)\s*\()/i;
const LOCAL_PAINT = /\burl\s*\(\s*(["']?)#[\w-]+\1\s*\)/gi;
const DISALLOWED_ATTR = /[\s/](?:on[\w:-]+|(?:xlink:)?href|src\w*|ping|action|formaction|background|target|autofocus|contenteditable)\s*=/i;

const WEAVE_CARD_KIT_CSS = `
*{box-sizing:border-box}
html,body{margin:0;padding:0;overflow:hidden;overflow-wrap:anywhere;color:var(--text);background:var(--sketch-card-bg,var(--surface))}
body{display:flow-root;padding:18px 20px 22px;font:14px/1.6 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
/* The enclosing board already supplies the gutter for inline reading fragments and free-form diagrams. */
html:has(#stage > .w-diagram),body:has(#stage > .w-diagram){background:transparent}
body:has(#stage > .w-reading){padding:0}
body:has(#stage > .w-diagram){padding:2px 0 8px}
.w-diagram{display:flex;flex-direction:column;gap:12px;min-width:0}
.w-diagram[data-look="blueprint"]{padding:14px;border-radius:10px;border:1px solid var(--cat-1-border,var(--border));background-image:radial-gradient(color-mix(in srgb,var(--cat-1,var(--accent)) 18%,transparent) 1px,transparent 1px);background-size:18px 18px}
.w-diagram[data-look="instrument"]{font-variant-numeric:tabular-nums;letter-spacing:-.005em}
.w-diagram[data-look="paper"]{padding:12px;border-radius:10px;background:var(--surface-subtle,var(--surface))}
.w-reading > .w-callout{background:none;border:0;border-radius:0;padding:0;font-size:14px;line-height:1.7;font-weight:500}
h1,h2,h3,h4,h5,p,ul,ol,dl,figure,blockquote,pre{margin:0}
svg{max-width:100%;height:auto;display:block}
svg text{font-family:inherit}
button,input{font:inherit;color:inherit}
#stage{display:flex;flex-direction:column;gap:14px;min-width:0}

/* Layout primitives */
.w-stack{display:flex;flex-direction:column;gap:12px;min-width:0}
.w-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.w-grid,.w-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;min-width:0}
.w-grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;min-width:0}
.w-split{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:14px;align-items:start;min-width:0}
@media (max-width:620px){.w-grid,.w-grid-2,.w-grid-3,.w-split{grid-template-columns:minmax(0,1fr)}}

/* Typography & Hero */
.w-hero{display:flex;flex-direction:column;gap:5px;padding-bottom:10px;border-bottom:1px solid var(--divider,var(--border))}
.w-kicker{font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--accent)}
.w-title,h1,h2{font-size:18px;font-weight:700;line-height:1.3;letter-spacing:-.015em;color:var(--text)}
h3{font-size:14.5px;font-weight:650;line-height:1.38;color:var(--text)}
h4{font-size:13px;font-weight:600;line-height:1.4;color:var(--text)}
.w-lead{font-size:13.5px;line-height:1.58;color:var(--muted)}
.w-prose{display:flex;flex-direction:column;gap:8px;font-size:13.5px;line-height:1.62;color:var(--text)}
.w-prose p{color:var(--text)}
.w-prose ul,.w-prose ol{padding-left:18px;display:flex;flex-direction:column;gap:4px}
.w-prose li{color:var(--text)}
.w-prose code,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;padding:1px 5px;border-radius:5px;background:var(--surface-subtle,var(--surface));border:1px solid var(--divider,var(--border));color:var(--text)}
pre{padding:11px 13px;border-radius:10px;background:var(--surface-subtle,var(--surface));border:1px solid var(--divider,var(--border));overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.52;white-space:pre-wrap;word-break:break-word}
pre code{padding:0;border:0;background:transparent}
.w-quote,blockquote{padding:8px 12px;border-left:3px solid var(--accent);border-radius:0 8px 8px 0;background:color-mix(in srgb,var(--accent-soft,var(--surface-subtle)) 55%,transparent);color:var(--muted);font-size:13px;line-height:1.55}

/* Surface Cards & Callouts */
.w-card{display:flex;flex-direction:column;gap:7px;padding:13px 14px;border-radius:12px;background:var(--surface);border:1px solid var(--border);min-width:0;transition:border-color 150ms ease,background-color 150ms ease,transform 150ms ease}
.w-card.is-subtle{background:var(--surface-subtle,var(--surface));border-color:var(--divider,var(--border))}
.w-card.is-accent{background:color-mix(in srgb,var(--accent-soft,var(--surface)) 52%,var(--surface));border-color:var(--accent-soft-border,var(--border))}
.w-card.is-success{background:color-mix(in srgb,var(--success) 9%,var(--surface));border-color:color-mix(in srgb,var(--success) 32%,var(--border))}
.w-card.is-warning{background:color-mix(in srgb,var(--warning) 10%,var(--surface));border-color:color-mix(in srgb,var(--warning) 34%,var(--border))}
.w-card.is-error{background:color-mix(in srgb,var(--error) 9%,var(--surface));border-color:color-mix(in srgb,var(--error) 32%,var(--border))}
.w-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.w-card-desc{font-size:12.5px;line-height:1.55;color:var(--muted)}

.w-callout{display:flex;flex-direction:column;gap:4px;padding:11px 14px;border-radius:11px;border:1px solid var(--accent-soft-border,var(--border));background:color-mix(in srgb,var(--accent-soft,var(--surface)) 65%,var(--surface));font-size:13px;line-height:1.55}
.w-callout.is-success{border-color:color-mix(in srgb,var(--success) 35%,var(--border));background:color-mix(in srgb,var(--success) 10%,var(--surface))}
.w-callout.is-warning{border-color:color-mix(in srgb,var(--warning) 38%,var(--border));background:color-mix(in srgb,var(--warning) 11%,var(--surface))}
.w-callout.is-error{border-color:color-mix(in srgb,var(--error) 35%,var(--border));background:color-mix(in srgb,var(--error) 10%,var(--surface))}

/* Badges & Pills */
.w-badge,.w-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:1.5;background:var(--surface-subtle,var(--surface));color:var(--muted);border:1px solid var(--divider,var(--border));white-space:nowrap}
.w-badge.is-accent,.w-pill.is-accent{background:var(--accent-soft,var(--surface));color:var(--accent);border-color:var(--accent-soft-border,var(--border))}
.w-badge.is-success,.w-pill.is-success{background:color-mix(in srgb,var(--success) 13%,transparent);color:var(--success);border-color:color-mix(in srgb,var(--success) 32%,transparent)}
.w-badge.is-warning,.w-pill.is-warning{background:color-mix(in srgb,var(--warning) 14%,transparent);color:var(--warning);border-color:color-mix(in srgb,var(--warning) 34%,transparent)}
.w-badge.is-error,.w-pill.is-error{background:color-mix(in srgb,var(--error) 13%,transparent);color:var(--error);border-color:color-mix(in srgb,var(--error) 32%,transparent)}

/* KPI Metrics */
.w-kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
.w-kpi{display:flex;flex-direction:column;gap:3px;padding:11px 13px;border-radius:11px;background:var(--surface);border:1px solid var(--divider,var(--border))}
.w-kpi-label{font-size:11.5px;color:var(--muted)}
.w-kpi-value{font-size:21px;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums;color:var(--text);letter-spacing:-.02em}
.w-kpi-sub{font-size:11.5px;color:var(--accent)}

/* Steps / Timeline */
.w-steps{display:flex;flex-direction:column;gap:8px;counter-reset:wstep}
.w-step{display:grid;grid-template-columns:24px minmax(0,1fr);gap:10px;align-items:start;padding:10px 12px;border-radius:10px;background:var(--surface);border:1px solid var(--divider,var(--border))}
.w-step::before{counter-increment:wstep;content:counter(wstep);display:grid;place-items:center;width:22px;height:22px;border-radius:999px;background:var(--accent-soft,var(--surface-subtle));color:var(--accent);font-size:11.5px;font-weight:700;font-variant-numeric:tabular-nums}
.w-step-body{display:flex;flex-direction:column;gap:2px;min-width:0}

/* Tables & Comparison Matrices */
.w-table-wrap{border-radius:11px;border:1px solid var(--divider,var(--border));overflow:hidden;background:var(--surface)}
table,.w-table{width:100%;border-collapse:collapse;font-size:12.5px;line-height:1.48}
th,td{padding:8px 11px;text-align:left;border-bottom:1px solid var(--divider,var(--border));vertical-align:top}
thead th{background:var(--surface-subtle,var(--surface));font-weight:650;color:var(--text);font-size:12px}
tbody tr:last-child td{border-bottom:0}
tbody td{color:var(--text)}

/* Figures & Inline SVG */
.w-figure{display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:12px;background:var(--surface);border:1px solid var(--divider,var(--border))}
.w-figure figcaption{font-size:12px;color:var(--muted);text-align:center}

/* Collapsible Details */
details,.w-details{border-radius:10px;border:1px solid var(--divider,var(--border));background:var(--surface);padding:9px 12px}
details>summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--text);list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;user-select:none}
details>summary::-webkit-details-marker{display:none}
details>summary::after{content:"▾";color:var(--muted);font-size:12px;transition:transform 140ms ease}
details[open]>summary::after{transform:rotate(180deg)}
details[open]>summary{margin-bottom:8px;padding-bottom:7px;border-bottom:1px solid var(--divider,var(--border))}

/* Interactive Decision Options & Approval Bar */
.w-decision{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
.w-option{position:relative;display:flex;flex-direction:column;gap:6px;width:100%;padding:13px 14px;border-radius:12px;border:1.5px solid var(--border);background:var(--surface);text-align:left;cursor:pointer;transition:border-color 140ms ease,background-color 140ms ease,box-shadow 140ms ease,transform 140ms ease}
.w-option:hover{border-color:var(--accent);background:color-mix(in srgb,var(--accent-soft,var(--surface)) 42%,var(--surface));transform:translateY(-1px)}
.w-option[data-selected="true"]{border-color:var(--accent);background:color-mix(in srgb,var(--accent-soft,var(--surface)) 72%,var(--surface));box-shadow:0 0 0 1px var(--accent)}
.w-option[data-selected="true"]::after{content:"已选";position:absolute;top:10px;right:10px;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:650;background:var(--accent);color:var(--surface)}

.w-approve-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border-radius:12px;background:var(--surface-subtle,var(--surface));border:1px solid var(--border)}
.w-approve-meta{display:flex;flex-direction:column;gap:2px;font-size:12.5px;color:var(--muted);min-width:0}
.w-approve-meta strong{color:var(--text);font-size:13px}
.w-approve-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.w-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:6px 13px;border-radius:9px;border:1px solid var(--border);background:var(--surface);color:var(--text);font-size:12.5px;font-weight:600;cursor:pointer;transition:background-color 140ms ease,border-color 140ms ease,opacity 140ms ease}
.w-btn:hover{background:var(--surface-hover,var(--accent-soft));border-color:var(--accent-soft-border,var(--border))}
.w-btn.is-primary{background:var(--accent);border-color:var(--accent);color:var(--surface)}
.w-btn.is-primary:hover{opacity:.9}
.w-btn.is-danger{color:var(--error);border-color:color-mix(in srgb,var(--error) 35%,var(--border))}
.w-btn.is-danger:hover{background:color-mix(in srgb,var(--error) 10%,var(--surface))}
.w-btn[data-active="true"]{box-shadow:0 0 0 2px var(--accent-soft-border,var(--accent))}

/* Checklist */
.w-checklist{display:flex;flex-direction:column;gap:6px}
.w-check-item{display:flex;align-items:flex-start;gap:9px;padding:8px 11px;border-radius:9px;background:var(--surface);border:1px solid var(--divider,var(--border));cursor:pointer;font-size:13px;line-height:1.5;transition:background-color 130ms ease}
.w-check-item:hover{background:var(--surface-subtle,var(--surface))}
.w-check-item input[type="checkbox"]{margin:3px 0 0;width:15px;height:15px;accent-color:var(--accent);flex:none;cursor:pointer}
.w-check-item[data-checked="true"]{color:var(--muted)}
.w-check-item[data-checked="true"] span{text-decoration:line-through;opacity:.75}

/* Clickable element quoting & branch actions */
[data-scene-label],[data-action="branch"]{cursor:pointer}
[data-scene-label]:hover{border-color:var(--accent-soft-border,var(--accent))}
[data-scene-label][data-selected="true"]{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:6px}

/* Streaming enter animation */
@keyframes w-fade-up{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:translateY(0)}}
#stage[data-streaming="true"] .w-enter{animation:w-fade-up 200ms cubic-bezier(.2,.7,.2,1) both}
@media (prefers-reduced-motion:reduce){#stage[data-streaming="true"] .w-enter{animation:none}}
`;

function containsSecret(text) {
  if (!text) return false;
  if (/\{\{secret:/.test(text)) return true;
  try {
    return redactString(text, { secretValues: getCachedSecretValues() }) !== text;
  } catch {
    return true;
  }
}

function stripOuterDoc(html) {
  return String(html || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<!doctype\s+html\s*>/gi, '')
    .replace(/<\/?(?:html|head|body|base|meta|link)\b[^<>]*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, '')
    .trim();
}

function validateStrictHtmlCardFragment(rawHtml, reject = () => null) {
  const fragment = stripOuterDoc(rawHtml);
  if (!fragment) return reject('empty');
  if (Buffer.byteLength(fragment, 'utf8') > MAX_HTML_CARD_BYTES) return reject('size_limit');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(fragment)) return reject('control');
  if (DANGEROUS_URL.test(fragment.replaceAll(SVG_NS, '').replace(LOCAL_PAINT, ''))) return reject('url');
  if (/&#|&(?:colon|tab|newline);/i.test(fragment)) return reject('entity');

  for (const match of fragment.matchAll(/<([^<>]*)/g)) {
    const inside = match[1];
    if (inside.startsWith('!--')) continue;
    const tag = /^\/?([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(inside);
    if (!tag || !HTML_CARD_TAGS.has(tag[1].toLowerCase())) return reject('tag');
    const attrs = inside.split('>', 1)[0];
    if (DISALLOWED_ATTR.test(attrs) || /\\/.test(attrs)) return reject('attribute');
    if (tag[1].toLowerCase() === 'input' && !/\stype\s*=\s*["']?(?:checkbox|radio)(?=[\s"'/>]|$)/i.test(attrs)) {
      return reject('input');
    }
  }

  // Reject CSS escapes and raw color literals inside <style> blocks and inline style attributes,
  // while permitting semantic CSS variables, currentColor, transparent, color-mix().
  const styleBlocks = [];
  for (const m of fragment.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) styleBlocks.push(m[1]);
  for (const m of fragment.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) styleBlocks.push(m[1] || m[2] || '');
  for (const css of styleBlocks) {
    if (/\\/.test(css)) return reject('entity');
    if (RAW_COLOR.test(css.replace(LOCAL_PAINT, ''))) return reject('color');
  }
  // Also reject raw colors in SVG fill/stroke/stop-color attributes.
  for (const m of fragment.matchAll(/\s(?:fill|stroke|stop-color|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const val = (m[1] || m[2] || '').replace(LOCAL_PAINT, '');
    if (RAW_COLOR.test(val)) return reject('color');
  }

  return fragment;
}

/**
 * Tolerant streaming sanitizer: strips incomplete trailing tag tokens, removes
 * disallowed tags/attributes/URLs/colors, and auto-closes any unclosed tags so
 * the fragment can be morphed into the live sandbox without flicker or breakage.
 */
function sanitizeStreamingHtmlFragment(rawHtml) {
  if (typeof rawHtml !== 'string' || !rawHtml.trim()) return '';
  let text = rawHtml
    .replace(/\r\n?/g, '\n')
    .slice(0, MAX_HTML_CARD_BYTES)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<!doctype\s+html\s*>/gi, '')
    .replace(/<\/?(?:html|head|body|base|meta|link)\b[^<>]*>/gi, '');

  // Hold back an incomplete trailing <tag... that has not received its closing '>'.
  const lastOpen = text.lastIndexOf('<');
  const lastClose = text.lastIndexOf('>');
  if (lastOpen > lastClose) {
    text = text.slice(0, lastOpen);
  }
  // Hold back an incomplete <style> block until </style> arrives.
  const openStyle = text.toLowerCase().lastIndexOf('<style');
  const closeStyle = text.toLowerCase().lastIndexOf('</style');
  if (openStyle > closeStyle) {
    text = text.slice(0, openStyle);
  }

  if (containsSecret(text)) return '';

  // Tokenize tags and text, drop disallowed tags/attrs, and maintain an open stack.
  const out = [];
  const stack = [];
  const tokenRe = /<[^>]*>|[^<]+/g;
  for (const match of text.matchAll(tokenRe)) {
    const token = match[0];
    if (!token.startsWith('<')) {
      out.push(token);
      continue;
    }
    const closing = token.startsWith('</');
    const nameMatch = /^<\/?([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(token);
    if (!nameMatch) continue;
    const tag = nameMatch[1].toLowerCase();
    if (!HTML_CARD_TAGS.has(tag)) continue;

    if (closing) {
      const idx = stack.lastIndexOf(tag);
      if (idx >= 0) {
        while (stack.length > idx) {
          out.push(`</${stack.pop()}>`);
        }
      }
      continue;
    }

    const selfClosing = token.endsWith('/>') || VOID_TAGS.has(tag);
    const attrSlice = token.slice(nameMatch[0].length, selfClosing && token.endsWith('/>') ? -2 : -1);
    if (
      DISALLOWED_ATTR.test(' ' + attrSlice)
      || DANGEROUS_URL.test(attrSlice.replaceAll(SVG_NS, '').replace(LOCAL_PAINT, ''))
      || (tag === 'input' && !/\stype\s*=\s*["']?(?:checkbox|radio)(?=[\s"'/>]|$)/i.test(' ' + attrSlice))
    ) {
      continue;
    }
    // Strip raw colors from inline style/SVG paint attributes during streaming.
    const safeAttrSlice = attrSlice.replace(
      /\s(style|fill|stroke|stop-color|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
      (full, name, d, s) => {
        const val = d ?? s ?? '';
        return RAW_COLOR.test(val.replace(LOCAL_PAINT, '')) ? '' : full;
      },
    );
    out.push(`<${tag}${safeAttrSlice}${selfClosing && token.endsWith('/>') ? '/>' : '>'}`);
    if (!selfClosing) stack.push(tag);
  }

  while (stack.length > 0) {
    out.push(`</${stack.pop()}>`);
  }

  const assembled = out.join('').trim();
  if (!assembled) return '';
  if (DANGEROUS_URL.test(assembled.replaceAll(SVG_NS, '').replace(LOCAL_PAINT, ''))) return '';
  return assembled;
}

const RAW_COLOR_GLOBAL = /(?:#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|lab|lch)\s*\([^)]*\))/gi;

function sanitizeDiagramCssColors(css) {
  return String(css || '').replace(
    /([a-z-]+)\s*:\s*([^;{}]+)/gi,
    (full, prop, val) => {
      if (!RAW_COLOR.test(val.replace(LOCAL_PAINT, ''))) return full;
      const p = prop.toLowerCase();
      const replacement = p.includes('background') || p === 'fill'
        ? 'var(--surface-subtle)'
        : p.includes('border') || p.includes('outline') || p === 'stroke'
          ? 'var(--border)'
          : p.includes('shadow')
            ? 'transparent'
            : 'var(--accent)';
      const cleaned = val.replace(RAW_COLOR_GLOBAL, replacement);
      return `${prop}: ${cleaned}`;
    },
  );
}

function normalizeDiagramColors(fragment) {
  let out = String(fragment || '');
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (_m, attrs, css) => (
    `<style${attrs}>${sanitizeDiagramCssColors(css)}</style>`
  ));
  out = out.replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_m, d, s) => (
    ` style="${sanitizeDiagramCssColors(d ?? s ?? '').replace(/"/g, "'")}"`
  ));
  out = out.replace(/\s(fill|stroke|stop-color|color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, attr, d, s) => {
    const val = (d ?? s ?? '').replace(LOCAL_PAINT, '');
    if (!RAW_COLOR.test(val)) return full;
    const name = attr.toLowerCase();
    const mapped = name === 'fill'
      ? 'var(--accent-soft)'
      : name === 'color'
        ? 'var(--text)'
        : 'var(--accent)';
    return ` ${attr}="${mapped}"`;
  });
  return out;
}

/**
 * Compile a free-form HTML + CSS + SVG diagram generated by the board observer.
 * Hard-rejects any security violation (secrets, <script>, dangerous URLs,
 * disallowed attributes/tags, control chars, entities, oversized payloads).
 * If rejected ONLY due to stray raw hex/rgb/hsl colors, maps those colors to
 * host semantic CSS variables and re-validates strictly.
 */
function compileBoardHtmlDiagram(rawHtml, alt, onReject) {
  const reject = code => { onReject?.(code); return null; };
  if (typeof rawHtml !== 'string' || !rawHtml.trim()) return reject('empty');
  if (/<script\b/i.test(rawHtml)) return reject('tag');
  const safeAlt = String(alt || '内容图解').replace(/[<>\x00-\x1f]/g, '').trim().slice(0, 240) || '内容图解';
  if (containsSecret(safeAlt + '\n' + rawHtml)) return reject('secret');
  let rejectCode = '';
  const direct = parseBoardHtmlCard({ version: 1, kind: 'html', alt: safeAlt, html: rawHtml }, code => { rejectCode = code; });
  if (direct) return direct;
  if (rejectCode !== 'color') return reject(rejectCode || 'rejected');
  const normalized = normalizeDiagramColors(stripOuterDoc(rawHtml));
  let secondCode = '';
  const retried = parseBoardHtmlCard({ version: 1, kind: 'html', alt: safeAlt, html: normalized }, code => { secondCode = code; });
  if (retried) return retried;
  return reject(secondCode || 'rejected');
}

function parseBoardHtmlCard(input, onReject) {
  const reject = code => { onReject?.(code); return null; };
  try {
    if (typeof input === 'string' && Buffer.byteLength(input, 'utf8') > MAX_HTML_CARD_BYTES * 3) {
      return reject('size_limit');
    }
    const card = typeof input === 'string' ? JSON.parse(input) : input;
    if (!card || typeof card !== 'object' || Array.isArray(card)) return reject('schema');
    if (card.version !== 1 || card.kind !== 'html') return reject('schema');
    const keys = Object.keys(card);
    if (!keys.every(k => ['version', 'kind', 'alt', 'html'].includes(k))) return reject('schema');
    const { alt, html } = card;
    if (typeof alt !== 'string' || !alt.trim() || alt.length > 240 || /[<>\x00-\x1f]/.test(alt) || DANGEROUS_URL.test(alt)) {
      return reject('alt');
    }
    if (typeof html !== 'string' || Buffer.byteLength(html, 'utf8') > MAX_HTML_CARD_BYTES) {
      return reject('size_limit');
    }
    if (containsSecret(alt + '\n' + html)) return reject('secret');
    const fragment = validateStrictHtmlCardFragment(html, reject);
    if (!fragment) return null;
    return { version: 1, kind: 'html', alt: alt.trim(), html: fragment };
  } catch {
    return reject('compile');
  }
}

// Persistent sandbox runtime injected ONCE per iframe via `pi-sandbox:init`.
// Supports incremental DOM morphing (`pi-card:patch`), live theme sync
// (`pi-widget:theme`), persistent interactive state reflection, and
// declarative host action bridging (`pi-card:action`, `pi-widget:select`).
function htmlCardSandboxRuntime(allowedTags) {
  'use strict';
  const send = payload => parent.postMessage(payload, '*');
  const reportHeight = (height) => send({ type: 'pi-widget:height', height });
  const fail = event => {
    event.preventDefault();
    reportHeight(0);
  };
  addEventListener('error', fail);
  addEventListener('unhandledrejection', fail);
  addEventListener('securitypolicyviolation', fail);

  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport']) {
    try {
      Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
    } catch { /* ignore */ }
  }

  const allowed = new Set(allowedTags);
  const root = document.documentElement;
  const stage = document.getElementById('stage');
  let previousHeight = 0;
  let lastHtml = '';
  let currentState = {};
  let activeSelectedLabel = '';
  let captureWheel = false;

  const measure = (force = false) => {
    const rect = document.body.getBoundingClientRect();
    const height = Math.ceil(Math.max(rect.height, document.body.scrollHeight));
    if (height && (force || height !== previousHeight)) {
      previousHeight = height;
      reportHeight(height);
    }
  };

  const syncAttrs = (target, source) => {
    const keep = new Set();
    for (const attr of Array.from(source.attributes)) {
      keep.add(attr.name);
      if (target.getAttribute(attr.name) !== attr.value) {
        target.setAttribute(attr.name, attr.value);
      }
    }
    for (const attr of Array.from(target.attributes)) {
      if (keep.has(attr.name)) continue;
      if (attr.name === 'open' && target.tagName === 'DETAILS') continue;
      if (attr.name === 'data-selected' || attr.name === 'data-active' || attr.name === 'data-checked') continue;
      target.removeAttribute(attr.name);
    }
  };

  const scrubSubtree = (node) => {
    if (node.nodeType !== 1) return;
    if (!allowed.has(node.tagName.toLowerCase())) {
      node.remove();
      return;
    }
    for (const attr of Array.from(node.attributes)) {
      if (/^(?:on[\w:-]+|(?:xlink:)?href|src\w*|ping|action|formaction|background|target|autofocus|contenteditable)$/i.test(attr.name)) {
        node.removeAttribute(attr.name);
      }
    }
    for (const child of Array.from(node.childNodes)) scrubSubtree(child);
  };

  const morphChildren = (parentEl, nextParent, markEnter) => {
    const curNodes = Array.from(parentEl.childNodes);
    const nextNodes = Array.from(nextParent.childNodes);
    const maxLen = Math.max(curNodes.length, nextNodes.length);

    for (let i = 0; i < maxLen; i++) {
      const cur = curNodes[i];
      const next = nextNodes[i];
      if (!next) {
        if (cur) cur.remove();
        continue;
      }
      if (!cur) {
        const imported = document.importNode(next, true);
        if (markEnter && imported.nodeType === 1) imported.classList.add('w-enter');
        parentEl.appendChild(imported);
        continue;
      }
      if (cur.nodeType !== next.nodeType) {
        const imported = document.importNode(next, true);
        if (markEnter && imported.nodeType === 1) imported.classList.add('w-enter');
        cur.replaceWith(imported);
        continue;
      }
      if (cur.nodeType === 3) {
        if (cur.nodeValue !== next.nodeValue) cur.nodeValue = next.nodeValue;
        continue;
      }
      if (cur.nodeType === 1) {
        if (cur.tagName !== next.tagName || cur.namespaceURI !== next.namespaceURI) {
          const imported = document.importNode(next, true);
          if (markEnter) imported.classList.add('w-enter');
          cur.replaceWith(imported);
          continue;
        }
        syncAttrs(cur, next);
        // SVG elements are replaced when inner markup changes to guarantee namespace fidelity.
        if (cur.namespaceURI === 'http://www.w3.org/2000/svg') {
          if (cur.outerHTML !== next.outerHTML) {
            cur.replaceWith(document.importNode(next, true));
          }
        } else {
          morphChildren(cur, next, false);
        }
      }
    }
  };

  const applyInteractiveState = () => {
    const chosen = currentState && currentState.chosen;
    const chosenId = chosen && typeof chosen.actionId === 'string' ? chosen.actionId : '';
    const chosenVal = chosen && typeof chosen.value === 'string' ? chosen.value : '';
    for (const el of stage.querySelectorAll('[data-action="choose"]')) {
      const aid = el.getAttribute('data-action-id') || el.getAttribute('id') || '';
      const val = el.getAttribute('data-value') || el.getAttribute('data-label') || '';
      const matched = Boolean((chosenId && aid === chosenId) || (!chosenId && chosenVal && val === chosenVal));
      if (matched) el.setAttribute('data-selected', 'true');
      else el.removeAttribute('data-selected');
    }

    const decision = currentState && currentState.decision;
    const decStatus = decision && typeof decision.status === 'string' ? decision.status : '';
    for (const el of stage.querySelectorAll('[data-action="approve"], [data-action="reject"]')) {
      const act = el.getAttribute('data-action');
      const matched = (act === 'approve' && decStatus === 'approved') || (act === 'reject' && decStatus === 'rejected');
      if (matched) el.setAttribute('data-active', 'true');
      else el.removeAttribute('data-active');
    }

    const checks = (currentState && currentState.checks) || {};
    for (const box of stage.querySelectorAll('input[type="checkbox"][data-check-id]')) {
      const cid = box.getAttribute('data-check-id') || '';
      if (Object.prototype.hasOwnProperty.call(checks, cid)) {
        box.checked = Boolean(checks[cid]);
      }
      const item = box.closest('.w-check-item');
      if (item) {
        if (box.checked) item.setAttribute('data-checked', 'true');
        else item.removeAttribute('data-checked');
      }
    }

    for (const el of stage.querySelectorAll('[data-scene-label]')) {
      if (el.getAttribute('data-action') === 'choose') continue;
      const lbl = (el.getAttribute('data-scene-label') || '').trim();
      if (activeSelectedLabel && lbl === activeSelectedLabel) el.setAttribute('data-selected', 'true');
      else el.removeAttribute('data-selected');
    }
  };

  stage.addEventListener('change', event => {
    const input = event.target && event.target.closest ? event.target.closest('input[type="checkbox"][data-check-id]') : null;
    if (!input) return;
    const checkId = (input.getAttribute('data-check-id') || '').trim().slice(0, 80);
    if (!checkId) return;
    const checked = Boolean(input.checked);
    currentState = { ...currentState, checks: { ...(currentState.checks || {}), [checkId]: checked } };
    applyInteractiveState();
    send({ type: 'pi-card:action', action: 'check', checkId, checked });
  });

  stage.addEventListener('click', event => {
    if (event.target && event.target.closest && event.target.closest('input[type="checkbox"]')) return;
    const actionEl = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
    if (actionEl) {
      const action = (actionEl.getAttribute('data-action') || '').trim().toLowerCase();
      if (!['choose', 'approve', 'reject', 'branch', 'quote'].includes(action)) return;
      const actionId = (actionEl.getAttribute('data-action-id') || actionEl.getAttribute('id') || '').trim().slice(0, 80);
      const label = (actionEl.getAttribute('data-label') || actionEl.getAttribute('data-scene-label') || actionEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      const value = (actionEl.getAttribute('data-value') || label).trim().slice(0, 240);
      const prompt = (actionEl.getAttribute('data-prompt') || '').trim().slice(0, 400);
      if (action === 'choose') {
        currentState = { ...currentState, chosen: { actionId, value, label, at: Date.now() } };
        applyInteractiveState();
      } else if (action === 'approve' || action === 'reject') {
        currentState = { ...currentState, decision: { status: action === 'approve' ? 'approved' : 'rejected', at: Date.now() } };
        applyInteractiveState();
      }
      send({ type: 'pi-card:action', action, actionId, value, label, prompt });
      return;
    }

    const labelEl = event.target && event.target.closest ? event.target.closest('[data-scene-label]') : null;
    if (!labelEl) return;
    const label = (labelEl.getAttribute('data-scene-label') || '').trim().slice(0, 120);
    if (!label) return;
    const id = (labelEl.getAttribute('id') || label).slice(0, 48);
    activeSelectedLabel = activeSelectedLabel === label ? '' : label;
    applyInteractiveState();
    send({ type: 'pi-widget:select', id, label });
  });

  addEventListener('wheel', event => {
    if (!captureWheel) return;
    const scroller = event.target && event.target.closest ? event.target.closest('pre, .w-table-wrap') : null;
    if (scroller && !event.ctrlKey && !event.metaKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      if (scroller.scrollWidth > scroller.clientWidth + 1) return;
    }
    event.preventDefault();
    send({
      type: 'pi-card:wheel',
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      clientX: event.clientX,
      clientY: event.clientY,
    });
  }, { passive: false });

  addEventListener('keydown', event => {
    if (!captureWheel) return;
    const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || (event.target && event.target.isContentEditable)) return;
    if (event.code === 'Space' && !event.repeat) {
      event.preventDefault();
      send({ type: 'pi-card:key', code: 'Space', down: true });
    } else if (!event.metaKey && !event.ctrlKey && !event.altKey && (event.key === 'h' || event.key === 'H' || event.key === 'v' || event.key === 'V')) {
      event.preventDefault();
      send({ type: 'pi-card:key', code: event.key.toLowerCase(), down: true });
    }
  });

  addEventListener('keyup', event => {
    if (!captureWheel) return;
    if (event.code === 'Space') {
      send({ type: 'pi-card:key', code: 'Space', down: false });
    }
  });

  addEventListener('blur', () => {
    if (!captureWheel) return;
    send({ type: 'pi-card:key', code: 'Space', down: false });
  });

  new ResizeObserver(() => measure(false)).observe(document.body);

  addEventListener('message', event => {
    if (event.source !== parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'pi-widget:theme') {
      const { vars, theme } = data;
      if (!vars || typeof vars !== 'object' || !['light', 'dark'].includes(theme)) return;
      root.dataset.theme = theme;
      root.style.colorScheme = theme;
      for (const [key, color] of Object.entries(vars)) {
        if (/^--[a-z-]+$/.test(key) && typeof color === 'string' && color.length <= 256 && CSS.supports('color', color)) {
          root.style.setProperty(key, color);
        }
      }
      measure(true);
      return;
    }

    if (data.type === 'pi-card:patch') {
      const html = typeof data.html === 'string' ? data.html : '';
      const streaming = Boolean(data.streaming);
      captureWheel = Boolean(data.captureWheel);
      if (data.state && typeof data.state === 'object' && !Array.isArray(data.state)) {
        currentState = data.state;
      }
      if (typeof data.selectedLabel === 'string') {
        activeSelectedLabel = data.selectedLabel;
      }
      stage.setAttribute('data-streaming', streaming ? 'true' : 'false');
      if (html !== lastHtml) {
        const tpl = document.createElement('template');
        tpl.innerHTML = html;
        for (const child of Array.from(tpl.content.childNodes)) scrubSubtree(child);
        morphChildren(stage, tpl.content, streaming && lastHtml.length > 0);
        lastHtml = html;
      }
      applyInteractiveState();
      measure(true);
    }
  });

  send({ type: 'pi-card:ready' });
}

let cachedShellDocument = null;

/**
 * Build the signed, CSP-locked persistent HTML Card sandbox shell once.
 * Reused across all live and settled HTML cards so the iframe never reloads
 * between streaming chunks.
 */
function buildHtmlCardShellDocument() {
  if (cachedShellDocument) return cachedShellDocument;
  const runtime = '"use strict";(' + htmlCardSandboxRuntime.toString() + ')(' + JSON.stringify([...HTML_CARD_TAGS]) + ');';
  const digest = createHash('sha256').update(runtime).digest('base64');
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "script-src 'sha256-" + digest + "'",
    "script-src-attr 'none'",
    'img-src data:',
    "connect-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
  ].join('; ');
  cachedShellDocument =
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp + '"><meta name="referrer" content="no-referrer"><style>' + WEAVE_CARD_KIT_CSS +
    '</style></head><body><main id="stage"></main><script>' + runtime + '</script></body></html>';
  return cachedShellDocument;
}

/**
 * Project a validated HTML card scene at the IPC boundary: attaches the signed
 * sandbox shell document so the renderer can boot the persistent sandbox once
 * and patch `html` + `state` cleanly without ever trusting model JS.
 */
function projectBoardHtmlCard(input) {
  const card = parseBoardHtmlCard(input);
  if (!card) return null;
  return {
    ...card,
    shellHtml: buildHtmlCardShellDocument(),
  };
}

function projectLiveHtmlCard(rawHtml, alt = '实时画板卡片') {
  const safeHtml = sanitizeStreamingHtmlFragment(rawHtml);
  if (!safeHtml) return null;
  const safeAlt = String(alt || '实时画板卡片').replace(/[<>\x00-\x1f]/g, '').trim().slice(0, 240) || '实时画板卡片';
  return {
    version: 1,
    kind: 'html',
    alt: safeAlt,
    html: safeHtml,
    shellHtml: buildHtmlCardShellDocument(),
  };
}

function htmlCardTranscript(card) {
  if (!card || typeof card.html !== 'string') return '';
  const text = card.html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');
  try {
    return redactString(text.slice(0, MAX_HTML_CARD_BYTES), { secretValues: getCachedSecretValues() })
      .replace(/\{\{secret:[^}]+\}\}/g, '[凭据]');
  } catch {
    return '';
  }
}

module.exports = {
  MAX_HTML_CARD_BYTES,
  WEAVE_CARD_KIT_CSS,
  HTML_CARD_TAGS,
  parseBoardHtmlCard,
  compileBoardHtmlDiagram,
  sanitizeStreamingHtmlFragment,
  buildHtmlCardShellDocument,
  projectBoardHtmlCard,
  projectLiveHtmlCard,
  htmlCardTranscript,
};
