'use strict';

const { createHash } = require('node:crypto');
const { redactString } = require('../logs/index.cjs');
const { getCachedSecretValues } = require('../secrets/index.cjs');

const MAX_HTML_BYTES = 24 * 1024;
const TAGS = new Set((
  'div span p h1 h2 h3 h4 strong em small b i br hr header footer section main article aside figure figcaption ' +
  'ol ul li dl dt dd code pre sub sup label button input output select option meter progress fieldset legend ' +
  'table thead tbody tr th td caption canvas svg g defs clippath mask marker path line circle ellipse rect polyline ' +
  'polygon text tspan textpath title desc style lineargradient radialgradient stop pattern filter ' +
  'fedropshadow fegaussianblur feturbulence fedisplacementmap fecomposite femerge femergenode'
).split(' '));
const SVG_NS = 'http://www.w3.org/2000/svg';
// Reject risky constructs early to give the caller a usable fallback. The
// actual boundary is the opaque-origin iframe, its CSP and navigation policy.
const DISALLOWED = /\b(?:window|globalThis|self|parent|top|frames|opener|postMessage|frameElement|contentWindow|contentDocument|ownerDocument|defaultView|location|history|navigator|cookie|localStorage|sessionStorage|indexedDB|caches|storage|serviceWorker|fetch|XMLHttpRequest|WebSocket|WebTransport|EventSource|sendBeacon|RTC\w+|webkitRTC\w+|Worker|SharedWorker|BroadcastChannel|MessageChannel|Notification|FileReader|show\w+Picker|importScripts|import|export|require|process|electron|piApi|ipcRenderer|eval|Function|constructor|__proto__|prototype|innerHTML|outerHTML|insertAdjacentHTML|srcdoc|execCommand|DOMParser|createContextualFragment|open|print|alert|confirm|prompt|debugger|__piTick)\b/;
const DANGEROUS_URL = /(?:[a-z][\w+.-]{0,24}:\/\/|(?:file|javascript|vbscript|data|blob|pi-ext|pi-media|mailto):|@import|url\s*\(\s*[^#\s]|(?:^|[\s"'(])\/\/[\w-]+\.)/i;
const RAW_COLOR = /(?:#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|lab|lch)\s*\()/i;
// Only unqualified, local fragment references may be excluded from the
// URL and color checks. Never edit the actual markup or its script hash.
const LOCAL_PAINT = /\burl\s*\(\s*(["']?)#[\w-]+\1\s*\)/gi;
const cache = new Map();

function checkedScript(source) {
  if (!source.trim() || DISALLOWED.test(source) || /\\(?:u|x)|<\s*\/?script\b|\bwhile\s*\(/i.test(source)) return null;
  if (RAW_COLOR.test(source.replace(LOCAL_PAINT, '').replace(/querySelector(?:All)?\(\s*['"]#[\w-]+['"]\s*\)/g, ''))) return null;
  // Parse only. No model code is evaluated in the main process. Bound each
  // synchronous burst of iterations, including single-statement for loops.
  const ts = require('typescript');
  const file = ts.createSourceFile('widget.js', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  if (file.parseDiagnostics.length) return null;
  const edits = [];
  const check = (node, container) => {
    if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.ImportKeyword || ts.isWithStatement(node)) {
      throw new Error('unsupported widget script');
    }
    if (ts.isIdentifier(node) && node.text === 'document') {
      if (!ts.isPropertyAccessExpression(container) || container.expression !== node ||
          !/^(?:getElementById|querySelectorAll|querySelector|createElement|createElementNS|createTextNode|createDocumentFragment|body|documentElement|addEventListener)$/.test(container.name.text)) {
        throw new Error('unsupported document access');
      }
    }
    const visit = child => check(child, node);
    if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      if (ts.isForStatement(node) && !node.condition) throw new Error('unbounded loop');
      const body = node.statement;
      edits.push([body.getStart(file), '{__piTick();']);
      ts.forEachChild(node, visit);
      edits.push([body.end, '}']);
      return;
    }
    ts.forEachChild(node, visit);
  };
  check(file);
  for (const [offset, value] of edits.reverse()) source = source.slice(0, offset) + value + source.slice(offset);
  return source;
}

function compileWidget(html, reject = () => null) {
  const cached = cache.get(html);
  if (cached) return cached;
  if (DANGEROUS_URL.test(html.replaceAll(SVG_NS, '').replace(LOCAL_PAINT, '')) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(html)) return reject('url_or_control');
  const scripts = [];
  const markup = html.replace(/<script\s*>([\s\S]*?)<\/script\s*>/gi, (_, body) => {
    scripts.push(body);
    return '';
  }).replace(/<!doctype\s+html\s*>|<\/?(?:html|head|body)\b[^<>]*>/gi, '');
  const hasSvg = /<svg\b/i.test(markup);
  if (scripts.length > 1 || (scripts.length === 0 && !hasSvg) || !markup.trim() || /\\|&#|&(?:colon|tab|newline);/i.test(markup)) return reject('markup');
  // No nested documents, URL-bearing attributes, event handlers, file pickers
  // or declarative navigation. The allowed script is extracted, then hashed.
  for (const match of markup.matchAll(/<([^<>]*)/g)) {
    const tag = /^\/?([a-z][a-z0-9-]*)(?=[\s/>]|$)/i.exec(match[1]);
    if (!tag || !TAGS.has(tag[1].toLowerCase())) return reject('tag');
    const attrs = match[1].split('>', 1)[0];
    if (/[\s/](?:on[\w:-]+|(?:xlink:)?href|src\w*|ping|action|formaction|background|target|autofocus|contenteditable)\s*=/i.test(attrs)) return reject('attribute');
    if (tag[1].toLowerCase() === 'input' && !/\stype\s*=\s*["']?(?:range|number|checkbox|radio)(?=[\s"'/>]|$)/i.test(attrs)) return reject('input');
  }
  if (RAW_COLOR.test(markup.replace(/(?:id|for)=["'][^"']+["']/gi, '').replace(LOCAL_PAINT, ''))) return reject('color');
  const script = scripts.length === 1 ? checkedScript(scripts[0]) : '';
  if (scripts.length === 1 && !script) return reject('script');
  const result = { markup, script };
  if (cache.size >= 24) cache.delete(cache.keys().next().value);
  cache.set(html, result);
  return result;
}

function parseBoardWidget(input, onReject) {
  const reject = code => { onReject?.(code); return null; };
  try {
    if (typeof input === 'string' && Buffer.byteLength(input) > MAX_HTML_BYTES * 3) return reject('size_limit');
    const widget = typeof input === 'string' ? JSON.parse(input) : input;
    if (!widget || widget.version !== 1 || widget.kind !== 'widget' || Object.keys(widget).length !== 4) return reject('schema');
    const { alt, html } = widget;
    if (typeof alt !== 'string' || !alt.trim() || alt.length > 240 || /[<>\x00-\x1f]/.test(alt) || DANGEROUS_URL.test(alt)) return reject('alt');
    if (typeof html !== 'string' || Buffer.byteLength(html) > MAX_HTML_BYTES) return reject('size_limit');
    const data = alt + '\n' + html;
    if (redactString(data, { secretValues: getCachedSecretValues() }) !== data || /\{\{secret:/.test(data)) return reject('secret');
    const fragment = html.replace(/\r\n?/g, '\n').replace(/<(?:base|meta)\b[^<>]*>/gi, '').trim();
    if (!compileWidget(fragment, reject)) return null;
    return { version: 1, kind: 'widget', alt: alt.trim(), html: fragment };
  } catch {
    return reject('compile');
  }
}

const BASE_CSS = `
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;overflow:hidden;overflow-wrap:anywhere;color:var(--text);background:var(--sketch-card-bg)}
  body{display:flow-root;padding:6px 4px;font:15px/1.55 system-ui,sans-serif}
  input,button,select{font:inherit;color:inherit;accent-color:var(--accent);max-width:100%}
  button,select,input[type="number"]{padding:.35em .7em;background:var(--surface);border:1px solid var(--border);border-radius:.45em}
  button{cursor:pointer}button:hover{background:var(--accent-soft)}
  svg,canvas{max-width:100%;vertical-align:middle}svg{fill:currentColor}
  output{font-variant-numeric:tabular-nums;color:var(--accent)}
  [data-scene-label]{cursor:pointer;transition:opacity 140ms ease}[data-scene-label]:hover{opacity:.82}
  :focus-visible{outline:2px solid var(--accent);outline-offset:2px}`;

// Inlined into the isolated document. Keep all implementation details and
// host-side services out of this function. Height 0 signals a runtime error.
function widgetRuntime(tags, render) {
  'use strict';
  const send = height => parent.postMessage({ type: 'pi-widget:height', height }, '*');
  const fail = event => {
    event.preventDefault();
    send(0);
  };
  addEventListener('error', fail);
  addEventListener('unhandledrejection', fail);
  addEventListener('securitypolicyviolation', fail);
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport']) {
    Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
  }
  // Keep dynamic SVG creation and list rendering within the same vocabulary
  // as static markup. Never give a dynamic tag name a privileged fallback.
  const allowed = new Set(tags);
  for (const method of ['createElement', 'createElementNS']) {
    const create = Document.prototype[method];
    const index = method === 'createElement' ? 0 : 1;
    Object.defineProperty(Document.prototype, method, {
      configurable: false, writable: false,
      value(...args) {
        if (typeof args[index] !== 'string' || !allowed.has(args[index].toLowerCase())) throw new Error('Unsupported widget element');
        return Reflect.apply(create, this, args);
      },
    });
  }
  const root = document.documentElement;
  let running = false;
  let previous = 0;
  const measure = (requested = false) => {
    const height = Math.ceil(Math.max(document.body.getBoundingClientRect().height, document.body.scrollHeight));
    if (height && (requested || height !== previous)) send(previous = height);
  };
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'pi-widget:theme') return;
    const { vars, theme } = event.data;
    if (!vars || typeof vars !== 'object' || !['light','dark'].includes(theme)) return;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    for (const [key, color] of Object.entries(vars)) {
      if (/^--[a-z-]+$/.test(key) && typeof color === 'string' && color.length <= 256 && CSS.supports('color', color)) {
        root.style.setProperty(key, color);
      }
    }
    if (!running) {
      running = true;
      let budget = 0;
      render(() => {
        if (!budget) setTimeout(() => { budget = 0; }, 0);
        if (++budget > 100000) throw new Error('Widget iteration limit');
      });
      document.addEventListener('click', ev => {
        const el = ev.target && ev.target.closest ? ev.target.closest('[data-scene-label]') : null;
        if (!el) return;
        const label = (el.getAttribute('data-scene-label') || '').trim().slice(0, 120);
        if (!label) return;
        const id = (el.getAttribute('id') || label).slice(0, 48);
        parent.postMessage({ type: 'pi-widget:select', id, label }, '*');
      });
      new ResizeObserver(() => measure()).observe(document.body);
    } else dispatchEvent(new Event('resize'));
    measure(true);
  });
}

function projectBoardWidget(input) {
  const widget = parseBoardWidget(input);
  if (!widget) return null;
  const { markup, script } = compileWidget(widget.html);
  const runtime = '"use strict";(' + widgetRuntime.toString() + ')(' + JSON.stringify([...TAGS]) +
    ',function(__piTick){\n' + script + '\n});';
  const digest = createHash('sha256').update(runtime).digest('base64');
  const csp = [
    "default-src 'none'", "style-src 'unsafe-inline'", "script-src 'sha256-" + digest + "'",
    "script-src-attr 'none'", 'img-src data:', "connect-src 'none'", "worker-src 'none'",
    "base-uri 'none'", "form-action 'none'", "frame-src 'none'", "object-src 'none'",
  ].join('; ');
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    csp + '"><meta name="referrer" content="no-referrer"><style>' + BASE_CSS + '</style></head><body>' +
    markup + '<script>' + runtime + '</script></body></html>';
  return { ...widget, html };
}

module.exports = { parseBoardWidget, projectBoardWidget, MAX_HTML_BYTES };
