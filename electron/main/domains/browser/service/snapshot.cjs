/**
 * Build a bounded page snapshot for Agent read tools.
 * Runs inside the guest via executeJavaScript; keep the script self-contained.
 * Stamps data-pi-ref on visited elements so act tools can target them.
 *
 * Supports:
 * - mode: 'dom_lite' (default) | 'a11y' | 'ax' (Chromium accessibility) | 'text'
 * - viewportOnly: focus on elements visible in the current viewport
 * - selector: optional CSS selector scoping the snapshot subtree
 * - open Shadow DOM + same-origin iframe traversal
 */

const DEFAULT_MAX_CHARS = 12_000;
const ACTION_SNAPSHOT_OPTIONS = Object.freeze({ maxChars: 3_600, viewportOnly: true });
const MAX_NODES = 400;
const SNAPSHOT_MODES = new Set(['dom_lite', 'a11y', 'ax', 'text']);
const documentRevisions = new WeakMap();
let nextRefNumber = 0;

function allocateBrowserRef() {
  return `e${++nextRefNumber}`;
}

function documentRevision(contents) {
  let revision = documentRevisions.get(contents);
  if (revision === undefined) {
    revision = 0;
    documentRevisions.set(contents, revision);
    const advance = () => documentRevisions.set(contents, documentRevisions.get(contents) + 1);
    contents.on?.('did-navigate', advance);
    contents.on?.('render-process-gone', advance);
  }
  return revision;
}

const currentDocumentCheck = `
  const inCurrentDocument = (element) => {
    if (!element?.isConnected) return false;
    try {
      let doc = element.ownerDocument;
      while (doc && doc !== document) {
        const frame = doc.defaultView?.frameElement;
        if (!frame?.isConnected || frame.contentDocument !== doc) return false;
        doc = frame.ownerDocument;
      }
      return doc === document;
    } catch {
      return false;
    }
  };
`;

const { withTimeout } = require('../../../core/abortable.cjs');

const SCRIPT_EXEC_TIMEOUT_MS = 15_000;
const CAPTURE_PAGE_TIMEOUT_MS = 10_000;

function executeBrowserRefScript(contents, script, locator, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : SCRIPT_EXEC_TIMEOUT_MS;
  return withTimeout(
    contents.executeJavaScript(`(() => {
  const piDocumentRevision = ${documentRevision(contents)};
  ${currentDocumentCheck}
  ${locator ? `${elementSemantics}
${semanticTargetMatch}
const locator = ${JSON.stringify(locator)};` : ''}
  const findPiRef = (ref) => {
    const state = window.__piSnapshotRefs;
    if (state?.revision !== piDocumentRevision || state.document !== document) return null;
    const element = state.byRef.get(ref);
    if (!inCurrentDocument(element)) return null;
    ${locator ? 'if (ref === locator.ref && !matchesSemanticTarget(element, locator.target)) return null;' : ''}
    return element;
  };
  return ${script};
  })()`, true),
    timeoutMs,
    '页面脚本执行超时，页面可能正忙或无响应',
    options.signal,
  );
}

const elementRefRegistry = `
  function getElementRefState(revision, preserve, store) {
    const previous = window.__piSnapshotRefs;
    const sameDocument = previous?.document === document;
    if (sameDocument && previous.revision > revision) throw new Error('页面已导航，请重新 browser_snapshot');
    const state = preserve && sameDocument && previous.revision === revision
      ? previous
      : { revision, document, byElement: new WeakMap(), byRef: new Map() };
    if (store) {
      for (const [ref, element] of state.byRef) {
        if (!inCurrentDocument(element)) {
          state.byRef.delete(ref);
          state.byElement.delete(element);
        }
      }
      window.__piSnapshotRefs = state;
    }
    return state;
  }

  function recordElementRef(state, element, ref) {
    state.byRef.set(ref, element);
    state.byElement.set(element, ref);
    try {
      element.setAttribute('data-pi-ref', ref);
      return true;
    } catch {
      return false;
    }
  }
`;

const elementSemantics = `
  function roleOf(el) {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'input') {
      const type = String(el.type || 'text').toLowerCase();
      if (type === 'submit' || type === 'button' || type === 'reset') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'file') return 'button';
      return 'textbox';
    }
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'img') return 'image';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'nav') return 'navigation';
    if (tag === 'main') return 'main';
    if (tag === 'form') return 'form';
    if (tag === 'label') return 'label';
    if (tag === 'li') return 'listitem';
    if (tag === 'ul' || tag === 'ol') return 'list';
    if (tag === 'tr') return 'row';
    if (tag === 'table') return 'table';
    return tag;
  }

  function escapeAttrValue(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(String(value));
    }
    return String(value).split('\\\\').join('\\\\\\\\').split('"').join('\\\\"');
  }

  function nameOf(el) {
    const cleanName = (raw) => String(raw || '').replace(/[\\u200B\\u200C\\u200D\\u2060\\uFEFF]/g, '').replace(/\\s+/g, ' ').trim().slice(0, 120);
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      try {
        const root = el.getRootNode && el.getRootNode().getElementById ? el.getRootNode() : document;
        const parts = labelledBy.split(/\\s+/).map((id) => {
          const node = (root.getElementById && root.getElementById(id)) || document.getElementById(id);
          return node ? cleanName(node.innerText || node.textContent) : '';
        }).filter(Boolean);
        if (parts.length) return cleanName(parts.join(' '));
      } catch {
        // ignore
      }
    }
    const explicitLabel = cleanName(el.getAttribute('aria-label'));
    if (explicitLabel) return explicitLabel;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      const id = el.getAttribute('id');
      if (id) {
        try {
          const esc = escapeAttrValue(id);
          const root = el.getRootNode && el.getRootNode().querySelector ? el.getRootNode() : document;
          const label = root.querySelector('label[for="' + esc + '"]');
          if (label) {
            const text = (label.innerText || label.textContent || '').replace(/\\s+/g, ' ').trim();
            if (text) return text.slice(0, 120);
          }
        } catch {
          // ignore
        }
      }
      try {
        const wrappingLabel = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrappingLabel) {
          const clone = wrappingLabel.cloneNode(true);
          clone.querySelectorAll('select, input, textarea').forEach((node) => node.remove());
          const text = (clone.textContent || '').replace(/\\s+/g, ' ').trim();
          if (text) return text.slice(0, 120);
        }
      } catch {
        // ignore
      }
      if (el.tagName === 'SELECT') {
        const selOpt = el.selectedOptions && el.selectedOptions[0];
        const fallback = el.getAttribute('name')
          || (selOpt ? (selOpt.label || selOpt.textContent || '').replace(/\\s+/g, ' ').trim() : '');
        if (fallback) return fallback.slice(0, 120);
      }
    }
    const secondary = el.getAttribute('alt')
      || el.getAttribute('title')
      || el.getAttribute('placeholder')
      || '';
    if (secondary.trim()) return secondary.trim().slice(0, 120);
    const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
    return text.slice(0, 120);
  }
`;

const semanticTargetMatch = `
    const normalizeName = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const parent = (element) => element.parentElement || element.getRootNode().host || element.ownerDocument.defaultView?.frameElement;
    const matchesScope = (element, scope) => {
      for (let node = parent(element); node; node = parent(node)) {
        if ((!scope.role || roleOf(node) === scope.role) && (!scope.name || normalizeName(nameOf(node)) === scope.name)
          && (!scope.selector || node.matches(scope.selector))
          && (!scope.textIncludes || normalizeName(node.innerText).includes(scope.textIncludes))) return true;
      }
      return false;
    };
    const matchesSemanticTarget = (element, target) => roleOf(element) === target.role
      && normalizeName(nameOf(element)) === target.name
      && (!target.within || matchesScope(element, target.within));
`;

function snapshotNodeLimit(value) {
  return Math.floor(Math.min(800, Math.max(50, Number(value) || MAX_NODES)));
}

function buildTextSnapshotScript(options = {}) {
  const maxChars = Math.min(40_000, Math.max(1_000, Number(options.maxChars) || DEFAULT_MAX_CHARS));
  const viewportOnly = options.viewportOnly === true;
  const selector = typeof options.selector === 'string' ? options.selector.trim().slice(0, 300) : '';
  return `(() => {
  const maxChars = ${maxChars};
  const viewportOnly = ${viewportOnly ? 'true' : 'false'};
  const selector = ${JSON.stringify(selector)};
  const warnings = [];
  const docEl = document.documentElement;
  const vw = Math.max(1, window.innerWidth || docEl?.clientWidth || 0);
  const vh = Math.max(1, window.innerHeight || docEl?.clientHeight || 0);
  const scroll = {
    x: Math.round(window.scrollX || 0),
    y: Math.round(window.scrollY || 0),
    width: Math.round((docEl?.scrollWidth || document.body?.scrollWidth || vw)),
    height: Math.round((docEl?.scrollHeight || document.body?.scrollHeight || vh)),
    viewportWidth: Math.round(vw),
    viewportHeight: Math.round(vh),
  };

  let root = null;
  if (selector) {
    try { root = document.querySelector(selector); } catch { warnings.push('invalid selector'); }
    if (!root) warnings.push('selector not found: ' + selector);
  }
  if (!root) {
    root = document.querySelector('main, article, [role="main"]') || document.body || docEl;
  }
  if (!root) {
    return { url: location.href, title: document.title || '', mode: 'text', text: '', scroll, warnings, refs: {}, tree: [], omittedCount: 0, nodeCount: 0, stampedCount: 0 };
  }

  function isVisible(el) {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      if (viewportOnly) {
        if (rect.bottom < -40 || rect.top > vh + 40 || rect.right < -40 || rect.left > vw + 40) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function cleanText(raw) {
    return String(raw || '').replace(/\\s+/g, ' ').trim();
  }

  function formatTable(table) {
    const rows = Array.from(table.querySelectorAll('tr')).slice(0, 60);
    if (!rows.length) return '';
    const lines = [];
    rows.forEach((tr, rowIndex) => {
      const cells = Array.from(tr.children)
        .filter((cell) => cell.tagName === 'TH' || cell.tagName === 'TD')
        .map((cell) => cleanText(cell.innerText || cell.textContent || '').replace(/\\|/g, '/').slice(0, 80));
      if (!cells.length) return;
      lines.push('| ' + cells.join(' | ') + ' |');
      if (rowIndex === 0) {
        lines.push('| ' + cells.map(() => '---').join(' | ') + ' |');
      }
    });
    return lines.join('\\n');
  }

  const blocks = [];
  let charTotal = 0;
  let truncated = false;
  const skipTags = new Set(['script', 'style', 'noscript', 'svg', 'canvas', 'template', 'nav', 'aside', 'footer']);

  function pushBlock(line) {
    if (!line || truncated) return;
    if (charTotal + line.length + 2 > maxChars) {
      const remaining = Math.max(0, maxChars - charTotal - 20);
      if (remaining > 40) blocks.push(line.slice(0, remaining) + '...');
      truncated = true;
      warnings.push('text truncated to fit size budget');
      return;
    }
    blocks.push(line);
    charTotal += line.length + 2;
  }

  function walkText(node) {
    if (!node || node.nodeType !== 1 || truncated) return;
    const tag = node.tagName.toLowerCase();
    if (tag !== 'main' && tag !== 'article' && skipTags.has(tag) && node !== root) return;
    if (!isVisible(node) && node !== root) return;

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]) || 2;
      const text = cleanText(node.innerText || node.textContent || '');
      if (text) pushBlock('#'.repeat(level) + ' ' + text);
      return;
    }
    if (tag === 'table') {
      const md = formatTable(node);
      if (md) pushBlock(md);
      return;
    }
    if (tag === 'pre') {
      const code = String(node.innerText || node.textContent || '').trim().slice(0, 1200);
      if (code) pushBlock('\`\`\`\\n' + code + '\\n\`\`\`');
      return;
    }
    if (tag === 'p' || tag === 'li' || tag === 'blockquote' || tag === 'dt' || tag === 'dd') {
      const hasBlockChild = node.querySelector && node.querySelector('table, pre, ul, ol, h1, h2, h3, h4, h5, h6');
      if (!hasBlockChild) {
        const text = cleanText(node.innerText || node.textContent || '');
        if (text) pushBlock(tag === 'li' ? '- ' + text : text);
        return;
      }
    }

    const kids = [];
    if (node.shadowRoot) {
      for (const child of node.shadowRoot.children) kids.push(child);
    }
    for (const child of node.children) kids.push(child);
    if (!kids.length) {
      const text = cleanText(node.innerText || node.textContent || '');
      if (text) pushBlock(text);
      return;
    }
    for (const child of kids) {
      walkText(child);
      if (truncated) break;
    }
  }

  walkText(root);
  if (!blocks.length) {
    const fallback = cleanText(root.innerText || root.textContent || '');
    if (fallback) pushBlock(fallback.slice(0, maxChars));
  }

  return {
    url: location.href,
    title: document.title || '',
    mode: 'text',
    text: blocks.join('\\n\\n'),
    truncated,
    scroll,
    refs: {},
    tree: [],
    omittedCount: 0,
    nodeCount: blocks.length,
    stampedCount: 0,
    warnings: Array.from(new Set(warnings)),
  };
})()`;
}

function buildSnapshotScript(options = {}) {
  const mode = SNAPSHOT_MODES.has(String(options.mode || '').toLowerCase())
    ? String(options.mode).toLowerCase()
    : 'dom_lite';
  if (mode === 'text') {
    return buildTextSnapshotScript(options);
  }
  const maxNodes = snapshotNodeLimit(options.maxNodes);
  const includeIframes = options.includeIframes !== false;
  const viewportOnly = options.viewportOnly === true;
  const interactiveOnly = options.interactiveOnly === true;
  const stampRefs = options.stampRefs !== false;
  const preserveRefs = options.preserveRefs === true;
  const refBase = options.refBase ?? 0;
  const selector = typeof options.selector === 'string' ? options.selector.trim().slice(0, 300) : '';
  return `(() => {
  ${currentDocumentCheck}
  const maxNodes = ${maxNodes};
  const mode = ${JSON.stringify(mode)};
  const includeIframes = ${includeIframes ? 'true' : 'false'};
  const viewportOnly = ${viewportOnly ? 'true' : 'false'};
  const interactiveOnly = ${interactiveOnly ? 'true' : 'false'};
  const stampRefs = ${stampRefs ? 'true' : 'false'};
  const preserveRefs = ${preserveRefs ? 'true' : 'false'};
  const selector = ${JSON.stringify(selector)};
  const interesting = new Set([
    'a', 'button', 'input', 'textarea', 'select', 'option', 'label',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'td', 'th', 'summary',
    'img', 'nav', 'main', 'header', 'footer', 'form', 'section', 'article',
  ]);
  const interactiveTags = new Set(['a', 'button', 'input', 'textarea', 'select', 'option', 'summary']);
  const refs = {};
  const tree = [];
  const warnings = [];
  let count = 0;
  let seq = ${refBase};
  let omitted = 0;
  let stamped = 0;
  ${elementRefRegistry}
  const revision = ${options.revision ?? 0};
  const previous = window.__piSnapshotRefs;
  const refState = getElementRefState(revision, preserveRefs, stampRefs);

  function allocateRef(el) {
    count += 1;
    const existing = refState.byElement.get(el);
    if (existing) return existing;
    const ref = 'e' + (++seq);
    if (stampRefs && recordElementRef(refState, el, ref)) stamped += 1;
    return ref;
  }

  const docEl = document.documentElement;
  const vw = Math.max(1, window.innerWidth || docEl?.clientWidth || 0);
  const vh = Math.max(1, window.innerHeight || docEl?.clientHeight || 0);
  const scroll = {
    x: Math.round(window.scrollX || 0),
    y: Math.round(window.scrollY || 0),
    width: Math.round(docEl?.scrollWidth || document.body?.scrollWidth || vw),
    height: Math.round(docEl?.scrollHeight || document.body?.scrollHeight || vh),
    viewportWidth: Math.round(vw),
    viewportHeight: Math.round(vh),
  };

  function clearOldMarks(root) {
    if (!stampRefs || refState === previous || previous?.document !== document) return;
    try {
      root.querySelectorAll('[data-pi-ref]').forEach((el) => el.removeAttribute('data-pi-ref'));
      const all = root.querySelectorAll('*');
      for (const el of all) {
        if (el.shadowRoot) clearOldMarks(el.shadowRoot);
      }
    } catch {
      // Cross-origin or detached roots can throw.
    }
  }

  function childElementsOf(el) {
    const list = [];
    if (el && el.shadowRoot) {
      for (const child of el.shadowRoot.children) list.push(child);
    }
    if (el && el.children) {
      for (const child of el.children) list.push(child);
    }
    return list;
  }

  ${elementSemantics}

  function valueOf(el) {
    if (el.tagName === 'INPUT' && (el.type === 'password' || el.type === 'hidden')) return '';
    if ('value' in el && typeof el.value === 'string') return el.value.slice(0, 120);
    return '';
  }

  function isHiddenSubtree(el) {
    try {
      if (el.hidden) return true;
      const tag = el.tagName.toLowerCase();
      if (tag === 'dialog' && !el.open) return true;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return true;
      // Skip 1px visually-hidden form-mirror <select aria-hidden="true" tabindex="-1"> (Radix/Shadcn/Ark UI).
      if (tag === 'select' && el.getAttribute('aria-hidden') === 'true' && el.tabIndex < 0) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 2 || rect.height <= 2) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function boxOf(el) {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return null;
      if (style.display !== 'contents' && typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return rect;
    } catch {
      return null;
    }
  }

  function inViewport(rect) {
    if (!rect) return false;
    return rect.bottom >= -40 && rect.top <= vh + 40 && rect.right >= -40 && rect.left <= vw + 40;
  }

  function isClickablePointerLeaf(el) {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'div' && tag !== 'span') return false;
    if (el.hasAttribute('onclick')) return true;
    try {
      const style = window.getComputedStyle(el);
      if (style.cursor !== 'pointer') return false;
      const parent = el.parentElement;
      if (parent && window.getComputedStyle(parent).cursor === 'pointer') return false;
      if (el.querySelector && el.querySelector('a, button, input, select, textarea, [role="button"], [role="link"], [role="combobox"]')) {
        return false;
      }
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      return text.length > 0 && text.length <= 80;
    } catch {
      return false;
    }
  }

  function a11yInteresting(el) {
    const role = roleOf(el);
    const tag = el.tagName.toLowerCase();
    if (interesting.has(tag)) return true;
    if (el.getAttribute('role')) return true;
    if (el.tabIndex >= 0) return true;
    if (el.isContentEditable) return true;
    if (isClickablePointerLeaf(el)) return true;
    if (['link', 'button', 'textbox', 'checkbox', 'radio', 'combobox', 'menuitem', 'tab', 'switch'].includes(role)) {
      return true;
    }
    const name = nameOf(el);
    if (mode === 'a11y' && name && ['heading', 'navigation', 'main', 'form', 'img', 'image', 'listitem'].includes(role)) {
      return true;
    }
    return false;
  }

  function walk(el, depth, framePath) {
    if (!el || el.nodeType !== 1 || depth > 24) return null;
    if (count >= maxNodes) { omitted += 1; return null; }
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'svg' || tag === 'path' || tag === 'meta' || tag === 'link') {
      return null;
    }
    if (el.id === 'pi-agent-overlay-root' || el.id === 'pi-browser-highlight-label') {
      return null;
    }
    if (depth > 0 && tag !== 'option' && isHiddenSubtree(el)) {
      return null;
    }

    if (tag === 'iframe') {
      if (!includeIframes) {
        warnings.push('iframe:skipped');
        return null;
      }
      const rect = boxOf(el);
      if (viewportOnly && depth > 0 && !inViewport(rect)) return null;
      let childDoc = null;
      try {
        childDoc = el.contentDocument;
      } catch {
        childDoc = null;
      }
      if (!childDoc || !childDoc.documentElement) {
        warnings.push('iframe:cross-origin omitted');
        if (count >= maxNodes) { omitted += 1; return null; }
        const ref = allocateRef(el);
        const name = nameOf(el) || el.getAttribute('src') || 'iframe';
        refs[ref] = {
          role: 'iframe',
          name: String(name).slice(0, 120),
          tag: 'iframe',
          frame: framePath || 'top',
          crossOrigin: true,
        };
        return { ref, role: 'iframe', name: refs[ref].name };
      }
      if (count >= maxNodes) { omitted += 1; return null; }
      const ref = allocateRef(el);
      const frameName = nameOf(el) || el.getAttribute('name') || el.getAttribute('src') || ('frame-' + count);
      refs[ref] = {
        role: 'iframe',
        name: String(frameName).slice(0, 120),
        tag: 'iframe',
        frame: framePath || 'top',
      };
      const nextPath = (framePath || 'top') + '/' + ref;
      const body = childDoc.body || childDoc.documentElement;
      clearOldMarks(childDoc);
      const child = walk(body, 0, nextPath);
      return {
        ref,
        role: 'iframe',
        name: refs[ref].name,
        ...(child ? { children: [child] } : {}),
      };
    }

    const rect = boxOf(el);
    const kidsRaw = childElementsOf(el);
    // Do not prune 0x0 wrappers (display:contents, custom-element modal hosts, portals) — walk their children/shadowRoot.
    if (!rect && depth > 0 && tag !== 'option') {
      if (!kidsRaw.length) return null;
      const kids = [];
      for (const child of kidsRaw) {
        const node = walk(child, depth + 1, framePath);
        if (node) kids.push(node);
      }
      if (kids.length === 1) return kids[0];
      if (kids.length > 1) return { role: 'group', children: kids };
      return null;
    }

    const clickableLeaf = !interesting.has(tag) && !el.getAttribute('role') && isClickablePointerLeaf(el);
    const isInteractiveNode = interactiveTags.has(tag)
      || clickableLeaf
      || el.tabIndex >= 0
      || el.isContentEditable
      || ['link', 'button', 'textbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemradio', 'tab', 'switch', 'slider', 'searchbox', 'spinbutton'].includes(roleOf(el));
    const keep = interactiveOnly
      ? (isInteractiveNode || /^h[1-3]$/.test(tag) || tag === 'dialog')
      : mode === 'a11y'
        ? a11yInteresting(el)
        : (interesting.has(tag) || tag === 'dialog' || Boolean(el.getAttribute('role')) || el.tabIndex >= 0 || el.isContentEditable || clickableLeaf);

    // When viewportOnly is enabled, still traverse through containers so on-screen descendants are captured.
    const onScreen = !viewportOnly || depth === 0 || tag === 'option' || inViewport(rect);
    if (!keep && depth > 0) {
      const kids = [];
      for (const child of kidsRaw) {
        const node = walk(child, depth + 1, framePath);
        if (node) kids.push(node);
      }
      if (kids.length === 1) return kids[0];
      if (kids.length > 1) return { role: 'group', children: kids };
      return null;
    }

    if (!onScreen) {
      if (interactiveTags.has(tag) || !kidsRaw.length) return null;
      const kids = [];
      for (const child of kidsRaw) {
        const node = walk(child, depth + 1, framePath);
        if (node) kids.push(node);
      }
      if (kids.length === 1) return kids[0];
      if (kids.length > 1) return { role: 'group', children: kids };
      return null;
    }

    const children = [];
    const role = clickableLeaf ? 'button' : roleOf(el);
    const isContainerOnly = ['body', 'nav', 'main', 'header', 'footer', 'section', 'article', 'form', 'list', 'group'].includes(role)
      || ['body', 'nav', 'main', 'header', 'footer', 'section', 'article', 'form'].includes(tag);

    // Reserve ref budget for leaf/interactive/heading elements before wrapping containers when viewportOnly.
    if (viewportOnly && isContainerOnly && depth > 0 && kidsRaw.length > 0) {
      for (const child of kidsRaw) {
        const node = walk(child, depth + 1, framePath);
        if (node) children.push(node);
      }
      if (!children.length) return null;
      if (children.length === 1) return children[0];
      return { role, children };
    }

    const ref = allocateRef(el);
    const name = isContainerOnly ? (el.getAttribute('aria-label') || '') : nameOf(el);
    const value = valueOf(el);
    const states = [];
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') states.push('disabled');
    if (el.checked) states.push('checked');
    if (el.readOnly) states.push('readonly');
    if (el.getAttribute('aria-expanded') === 'true') states.push('expanded');
    if (el.getAttribute('aria-pressed') === 'true') states.push('pressed');
    if (el.getAttribute('aria-selected') === 'true' || (el.tagName === 'OPTION' && el.selected)) states.push('selected');
    if (mode === 'a11y' && el.getAttribute('aria-required') === 'true') states.push('required');

    refs[ref] = {
      role,
      name,
      ...(value ? { value } : {}),
      ...(states.length ? { states } : {}),
      tag,
      ...(framePath && framePath !== 'top' ? { frame: framePath } : {}),
    };

    // Redundant child pruning (inspired by browser-use): a named leaf button/link/option
    // does not need redundant non-interactive child text nodes duplicated underneath it.
    const pruneKids = (tag === 'button' || tag === 'a' || tag === 'option')
      && name
      && (!el.querySelector || !el.querySelector('a, button, input, select, textarea, [role="button"], [role="combobox"], [role="option"]'));
    if (!pruneKids) {
      for (const child of kidsRaw) {
        const node = walk(child, depth + 1, framePath);
        if (node) children.push(node);
      }
    }
    return {
      ref,
      role,
      name,
      ...(value ? { value } : {}),
      ...(states.length ? { states } : {}),
      ...(children.length ? { children } : {}),
    };
  }

  clearOldMarks(document);
  let rootEl = null;
  if (selector) {
    try { rootEl = document.querySelector(selector); } catch { warnings.push('invalid selector'); }
    if (!rootEl) warnings.push('selector not found: ' + selector);
  }
  if (!rootEl) rootEl = document.body || document.documentElement;
  const root = walk(rootEl, 0, 'top');
  if (root) tree.push(root);
  return {
    url: location.href,
    title: document.title || '',
    mode,
    viewportOnly,
    scroll,
    refs,
    tree,
    omittedCount: omitted,
    nodeCount: count,
    stampedCount: stamped,
    warnings: Array.from(new Set(warnings)),
  };
})()`;
}

// Keep a default script export for older tests that inspect SNAPSHOT_SCRIPT.
const SNAPSHOT_SCRIPT = buildSnapshotScript({ mode: 'dom_lite', maxNodes: MAX_NODES });

/**
 * Render a snapshot tree into a compact indented outline (similar to ARIA YAML)
 * so the LLM receives rich structure + ref IDs in ~1/3 the character budget of dual JSON.
 */
function formatSnapshotOutline(snapshot, maxChars = DEFAULT_MAX_CHARS) {
  const refs = snapshot?.refs || {};
  const tree = Array.isArray(snapshot?.tree) ? snapshot.tree : [];
  const lines = [];
  let length = 0;
  let truncated = false;

  function append(line) {
    if (truncated) return false;
    if (length + line.length + 1 > maxChars) {
      truncated = true;
      return false;
    }
    lines.push(line);
    length += line.length + 1;
    return true;
  }

  function visit(node, depth) {
    if (!node || typeof node !== 'object' || truncated) return;
    const indent = '  '.repeat(Math.min(depth, 10));
    const refMeta = node.ref ? refs[node.ref] : null;
    const role = node.role || refMeta?.role || 'group';
    const rawName = typeof node.name === 'string' && node.name ? node.name : (refMeta?.name || '');
    const name = rawName ? rawName.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    const value = typeof node.value === 'string' && node.value ? node.value : (refMeta?.value || '');
    const states = Array.isArray(node.states) && node.states.length
      ? node.states
      : (Array.isArray(refMeta?.states) ? refMeta.states : []);

    // Collapse anonymous wrapper groups to save indentation and tokens.
    if (!node.ref && role === 'group' && !name && Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, depth);
        if (truncated) return;
      }
      return;
    }

    const parts = [`${indent}- ${role}`];
    if (name) parts.push(JSON.stringify(name));
    if (node.ref) parts.push(`[${node.ref}]`);
    if (value) parts.push(`val=${JSON.stringify(value.slice(0, 60))}`);
    if (states.length) parts.push(`(${states.join(',')})`);
    if (!append(parts.join(' '))) return;

    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        visit(child, depth + 1);
        if (truncated) return;
      }
    }
  }

  for (const root of tree) {
    visit(root, 0);
    if (truncated) break;
  }

  if (!lines.length && Object.keys(refs).length > 0) {
    for (const [ref, meta] of Object.entries(refs)) {
      const parts = [`- ${meta.role || 'node'}`];
      if (meta.name) parts.push(JSON.stringify(String(meta.name).slice(0, 100)));
      parts.push(`[${ref}]`);
      if (meta.value) parts.push(`val=${JSON.stringify(String(meta.value).slice(0, 60))}`);
      if (Array.isArray(meta.states) && meta.states.length) parts.push(`(${meta.states.join(',')})`);
      if (!append(parts.join(' '))) break;
    }
  }

  if (truncated) lines.push('... (outline truncated; use viewportOnly: true, selector, or mode: "text" for focused reads)');
  return lines.join('\n');
}

function trimSnapshot(snapshot, maxChars = DEFAULT_MAX_CHARS) {
  const base = {
    url: snapshot.url || '',
    title: snapshot.title || '',
    mode: snapshot.mode || 'dom_lite',
    ...(snapshot.viewportOnly ? { viewportOnly: true } : {}),
    ...(snapshot.scroll ? { scroll: snapshot.scroll } : {}),
    ...(typeof snapshot.text === 'string' ? { text: snapshot.text } : {}),
    truncated: Boolean(snapshot.truncated),
    omittedCount: Number(snapshot.omittedCount) || 0,
    stampedCount: Number(snapshot.stampedCount) || 0,
    refs: snapshot.refs || {},
    tree: snapshot.tree || [],
    warnings: Array.isArray(snapshot.warnings) ? [...snapshot.warnings] : [],
  };
  if (base.mode === 'text') {
    const textBody = String(base.text || '');
    if (textBody.length > maxChars) {
      base.text = `${textBody.slice(0, Math.max(0, maxChars - 24))}...`;
      base.truncated = true;
      base.warnings.push('text truncated to fit size budget');
    }
    return { ...base, charCount: base.text.length };
  }
  let text = JSON.stringify(base);
  if (text.length <= maxChars) return { ...base, charCount: text.length };
  const compact = structuredClone(base);
  function prune(nodes, depth) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (depth >= 2) delete node.children;
      else if (node.children) prune(node.children, depth + 1);
      if (typeof node.name === 'string' && node.name.length > 40) node.name = `${node.name.slice(0, 37)}...`;
    }
  }
  prune(compact.tree, 0);
  for (const ref of Object.values(compact.refs)) {
    if (typeof ref.name === 'string' && ref.name.length > 40) ref.name = `${ref.name.slice(0, 37)}...`;
    if (typeof ref.value === 'string' && ref.value.length > 40) ref.value = `${ref.value.slice(0, 37)}...`;
  }
  text = JSON.stringify(compact);
  if (text.length <= maxChars) {
    return {
      ...compact,
      truncated: true,
      charCount: text.length,
      warnings: [...compact.warnings, 'snapshot compacted to fit size budget'],
    };
  }
  let keys = Object.keys(compact.refs).slice(0, 80);
  const slim = {
    url: compact.url,
    title: compact.title,
    mode: compact.mode,
    ...(compact.viewportOnly ? { viewportOnly: true } : {}),
    ...(compact.scroll ? { scroll: compact.scroll } : {}),
    truncated: true,
    omittedCount: compact.omittedCount + Math.max(0, Object.keys(compact.refs).length - keys.length),
    stampedCount: compact.stampedCount,
    refs: {},
    tree: compact.tree.slice(0, 20),
    warnings: [...compact.warnings, 'snapshot truncated to fit size budget'],
  };
  for (const key of keys) slim.refs[key] = compact.refs[key];
  text = JSON.stringify(slim);
  while (text.length > maxChars && slim.tree.length > 0) {
    slim.tree.pop();
    text = JSON.stringify(slim);
  }
  while (text.length > maxChars && keys.length > 0) {
    keys = keys.slice(0, Math.max(0, keys.length - 10));
    slim.refs = {};
    for (const key of keys) slim.refs[key] = compact.refs[key];
    slim.omittedCount = compact.omittedCount + Math.max(0, Object.keys(compact.refs).length - keys.length);
    text = JSON.stringify(slim);
  }
  if (text.length > maxChars) {
    slim.refs = {};
    slim.tree = [];
    slim.warnings = [...slim.warnings, 'snapshot reduced to metadata only'];
    text = JSON.stringify(slim);
  }
  return { ...slim, charCount: text.length };
}

async function captureBrowserSnapshot(contents, options = {}) {
  if (!contents || contents.isDestroyed()) throw new Error('浏览器标签尚未就绪');
  const maxChars = Math.min(40_000, Math.max(2_000, Number(options.maxChars) || DEFAULT_MAX_CHARS));
  const mode = SNAPSHOT_MODES.has(String(options.mode || '').toLowerCase())
    ? String(options.mode).toLowerCase()
    : 'dom_lite';
  const scope = {
    mode,
    maxChars,
    maxNodes: snapshotNodeLimit(options.maxNodes),
    includeIframes: options.includeIframes !== false,
    viewportOnly: options.viewportOnly === true,
    interactiveOnly: options.interactiveOnly === true,
    selector: typeof options.selector === 'string' ? options.selector.trim().slice(0, 300) : '',
  };
  const frameRef = typeof options.frameRef === 'string' ? options.frameRef.trim() : '';
  if (frameRef && mode !== 'ax') throw new Error('frameRef 仅用于 mode="ax" 的原生无障碍快照');
  if (mode === 'ax') {
    const { captureAccessibilitySnapshot } = require('./accessibility.cjs');
    const snapshot = await captureAccessibilitySnapshot(contents, {
      ...scope, frameRef, tabId: options.tabId, allocateRef: allocateBrowserRef,
    });
    snapshot.outline = formatSnapshotOutline(snapshot, maxChars);
    snapshot.outlineScope = JSON.stringify([contents.id, documentRevision(contents), { ...scope, frameRef }]);
    return snapshot;
  }
  const revision = documentRevision(contents);
  // Reserve disjoint ranges before dispatch, including when captures overlap a navigation.
  const refBase = nextRefNumber;
  if (mode !== 'text') nextRefNumber += scope.maxNodes;
  const script = buildSnapshotScript({
    ...scope,
    refBase,
    revision,
    stampRefs: options.stampRefs !== false,
    preserveRefs: options.preserveRefs !== false,
  });
  const raw = await contents.executeJavaScript(script, true);
  if (documentRevision(contents) !== revision) throw new Error('采集快照时页面已导航，请重新 browser_snapshot');
  // Keep raw tree/refs intact for outline formatting up to a generous internal budget, then apply outline budget.
  const structuredBudget = mode === 'text' ? maxChars : Math.max(maxChars * 3, 36_000);
  const snapshot = trimSnapshot(raw && typeof raw === 'object' ? raw : {}, structuredBudget);
  if (raw?.url && !snapshot.url) snapshot.url = raw.url;
  snapshot.mode = mode;
  if (mode !== 'text') {
    snapshot.outline = formatSnapshotOutline(snapshot, maxChars);
    snapshot.outlineScope = JSON.stringify([contents.id, revision, scope]);
  }
  return snapshot;
}

async function resolveBrowserActionTarget(contents, { target, ref, requireEnabled }) {
  const revision = documentRevision(contents);
  const newRef = target ? `e${++nextRefNumber}` : '';
  const result = await executeBrowserRefScript(contents, `(() => {
    ${elementSemantics}
    ${elementRefRegistry}
    const target = ${JSON.stringify(target || null)};
    ${semanticTargetMatch}
    const visible = (element) => element.getClientRects().length > 0 && element.checkVisibility({
      opacityProperty: true, visibilityProperty: true,
    });
    function* elementsIn(root) {
      for (const element of root.querySelectorAll('*')) {
        yield element;
        if (element.shadowRoot) yield* elementsIn(element.shadowRoot);
        if (element.tagName === 'IFRAME' && element.contentDocument && visible(element)) {
          yield* elementsIn(element.contentDocument);
        }
      }
    }
    let element = null;
    if (target) {
      if (target.within?.selector) {
        try { document.querySelector(target.within.selector); }
        catch { return { code: 'browser_locator_invalid', error: 'target.within.selector 无效' }; }
      }
      for (const candidate of elementsIn(document)) {
        if (!matchesSemanticTarget(candidate, target) || !visible(candidate)) continue;
        if (element) return { code: 'browser_locator_ambiguous', error: '语义目标匹配多个元素，请缩小 within 范围' };
        element = candidate;
      }
      if (!element) return { pending: '语义目标尚未出现', reason: 'target_missing' };
    } else {
      element = findPiRef(${JSON.stringify(ref || '')});
      if (!element) return { code: 'browser_ref_stale', error: '元素引用已失效，请重新 browser_snapshot' };
      if (!visible(element)) return { pending: '目标元素尚不可见', reason: 'target_hidden' };
    }
    if (${Boolean(requireEnabled)}) {
      const control = element.control || element;
      if (control.matches(':disabled') || control.closest('[inert], [aria-disabled="true"]')) {
        return { pending: '目标元素尚未启用', reason: 'target_disabled' };
      }
    }
    if (!target) return { ref: ${JSON.stringify(ref || '')} };
    const state = getElementRefState(piDocumentRevision, true, true);
    const existing = state.byElement.get(element);
    if (existing) return { ref: existing };
    recordElementRef(state, element, ${JSON.stringify(newRef)});
    return { ref: ${JSON.stringify(newRef)} };
  })()`);
  if (documentRevision(contents) !== revision) {
    throw Object.assign(new Error('定位时页面已导航，请重新确认目标'), { code: 'browser_document_changed' });
  }
  return result;
}

/**
 * Compact line-level snapshot diff (inspired by vercel-labs/agent-browser diff.rs)
 * so routine actions return only added/removed lines instead of repeating the whole page.
 */
const lastOutlineByTab = new Map();

function rememberTabOutline(tabId, url, outline, scope) {
  const key = String(tabId || '');
  if (!key || typeof outline !== 'string') return;
  if (lastOutlineByTab.size > 64 && !lastOutlineByTab.has(key)) {
    const oldest = lastOutlineByTab.keys().next().value;
    if (oldest !== undefined) lastOutlineByTab.delete(oldest);
  }
  lastOutlineByTab.set(key, { url: String(url || ''), outline, scope });
}

function clearTabOutline(tabId) {
  lastOutlineByTab.delete(String(tabId || ''));
}

function diffSnapshotOutlines(beforeText, afterText) {
  const before = String(beforeText || '');
  const after = String(afterText || '');
  if (before === after) {
    return { changed: false, additions: 0, removals: 0, diff: '' };
  }
  const aLines = before ? before.split('\n') : [];
  const bLines = after ? after.split('\n') : [];
  // Fast bounded LCS for <= 260 lines; fallback to multiset diff for huge outlines.
  if (aLines.length <= 260 && bLines.length <= 260) {
    const m = aLines.length;
    const n = bLines.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i][j] = aLines[i] === bLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    let additions = 0;
    let removals = 0;
    while (i < m && j < n) {
      if (aLines[i] === bLines[j]) {
        ops.push({ tag: ' ', line: aLines[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ tag: '-', line: aLines[i] });
        removals += 1;
        i += 1;
      } else {
        ops.push({ tag: '+', line: bLines[j] });
        additions += 1;
        j += 1;
      }
    }
    while (i < m) { ops.push({ tag: '-', line: aLines[i] }); removals += 1; i += 1; }
    while (j < n) { ops.push({ tag: '+', line: bLines[j] }); additions += 1; j += 1; }
    const diffLines = [];
    for (let idx = 0; idx < ops.length; idx += 1) {
      const op = ops[idx];
      if (op.tag !== ' ') {
        diffLines.push(`${op.tag} ${op.line}`);
      } else {
        const nearChange = (idx > 0 && ops[idx - 1].tag !== ' ')
          || (idx + 1 < ops.length && ops[idx + 1].tag !== ' ');
        if (nearChange) diffLines.push(`  ${op.line}`);
      }
    }
    return {
      changed: additions > 0 || removals > 0,
      additions,
      removals,
      diff: diffLines.join('\n'),
    };
  }
  const aSet = new Set(aLines);
  const bSet = new Set(bLines);
  const removed = aLines.filter((l) => !bSet.has(l)).map((l) => `- ${l}`);
  const added = bLines.filter((l) => !aSet.has(l)).map((l) => `+ ${l}`);
  return {
    changed: added.length > 0 || removed.length > 0,
    additions: added.length,
    removals: removed.length,
    diff: [...removed, ...added].join('\n'),
  };
}

function computeTabOutlineDelta(tabId, url, nextOutline, scope) {
  const key = String(tabId || '');
  const prev = key ? lastOutlineByTab.get(key) : null;
  const nextUrl = String(url || '');
  const outline = String(nextOutline || '');
  rememberTabOutline(key, nextUrl, outline, scope);
  if (!prev || prev.url !== nextUrl || prev.scope !== scope || !prev.outline) {
    return { mode: 'full', changed: true, text: outline };
  }
  const result = diffSnapshotOutlines(prev.outline, outline);
  if (!result.changed) {
    return { mode: 'unchanged', changed: false, additions: 0, removals: 0, text: '' };
  }
  if (result.diff.length > 0 && result.diff.length < outline.length * 0.65) {
    return {
      mode: 'diff',
      changed: true,
      additions: result.additions,
      removals: result.removals,
      text: result.diff,
    };
  }
  return {
    mode: 'full',
    changed: true,
    additions: result.additions,
    removals: result.removals,
    text: outline,
  };
}

const MAX_SCREENSHOT_BYTES = 380_000;
const MAX_SCREENSHOT_EDGE = 1_440;

async function captureBrowserScreenshot(contents, options = {}) {
  if (!contents || contents.isDestroyed()) throw new Error('浏览器标签尚未就绪');
  const { withScreenshotFrameAccess } = require('./accessibility.cjs');
  return withScreenshotFrameAccess(contents, () => captureApprovedScreenshot(contents, options));
}

async function captureApprovedScreenshot(contents, options) {
  if (options.fullPage === true && !options.rect) {
    const { captureFullPageScreenshotCdp } = require('./cdp.cjs');
    return captureFullPageScreenshotCdp(contents, options.tabId || contents.id, {
      maxWidth: MAX_SCREENSHOT_EDGE,
      maxHeight: options.maxHeight || 6400,
      quality: 76,
      signal: options.signal,
    });
  }
  const rect = options.rect
    && Number.isFinite(options.rect.width)
    && Number.isFinite(options.rect.height)
    && options.rect.width > 0
    && options.rect.height > 0
    ? {
      x: Math.max(0, Math.round(Number(options.rect.x) || 0)),
      y: Math.max(0, Math.round(Number(options.rect.y) || 0)),
      width: Math.max(1, Math.round(options.rect.width)),
      height: Math.max(1, Math.round(options.rect.height)),
    }
    : undefined;
  const captureTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : CAPTURE_PAGE_TIMEOUT_MS;
  let image;
  try {
    image = await withTimeout(
      rect ? contents.capturePage(rect) : contents.capturePage(),
      captureTimeoutMs,
      '页面截图超时，正在尝试备用截图通道',
      options.signal,
    );
  } catch (error) {
    if (error?.name === 'AbortError' || options.signal?.aborted) throw error;
    // Electron's capturePage() can stall indefinitely when a background/occluded
    // WebContents has no active compositor frame. Fall back to bounded CDP capture.
    if (error?.code === 'ETIMEDOUT' && !contents.isDestroyed() && contents.debugger) {
      const { captureViewportScreenshotCdp } = require('./cdp.cjs');
      return captureViewportScreenshotCdp(contents, options.tabId || contents.id, {
        rect,
        quality: 76,
        signal: options.signal,
      });
    }
    throw error;
  }
  if (!image || image.isEmpty()) throw new Error('无法截取当前页面');
  let working = image;
  // Cap Retina 2x captures to logical 1x desktop edge (<=1440px) so vision turns stay fast and crisp.
  const initialSize = working.getSize();
  const longestEdge = Math.max(initialSize.width || 0, initialSize.height || 0);
  if (longestEdge > MAX_SCREENSHOT_EDGE) {
    const downscale = MAX_SCREENSHOT_EDGE / longestEdge;
    working = working.resize({
      width: Math.max(1, Math.round(initialSize.width * downscale)),
      height: Math.max(1, Math.round(initialSize.height * downscale)),
      quality: 'good',
    });
  }
  let encoded = working.toJPEG(78);
  for (let attempt = 0; attempt < 5 && encoded.length > MAX_SCREENSHOT_BYTES; attempt += 1) {
    const size = working.getSize();
    const scale = attempt === 0 ? 0.8 : 0.72;
    working = working.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: 'good',
    });
    encoded = working.toJPEG(Math.max(58, 74 - attempt * 4));
  }
  if (!encoded.length || encoded.length > MAX_SCREENSHOT_BYTES * 2) {
    throw new Error('截图过大，请缩小窗口或滚动到关键区域后再试');
  }
  return {
    mimeType: 'image/jpeg',
    data: encoded.toString('base64'),
    width: working.getSize().width,
    height: working.getSize().height,
    fullPage: Boolean(options.fullPage),
  };
}

module.exports = {
  ACTION_SNAPSHOT_OPTIONS,
  allocateBrowserRef,
  DEFAULT_MAX_CHARS,
  MAX_NODES,
  MAX_SCREENSHOT_BYTES,
  SNAPSHOT_MODES,
  SNAPSHOT_SCRIPT,
  buildSnapshotScript,
  captureBrowserScreenshot,
  captureBrowserSnapshot,
  clearTabOutline,
  computeTabOutlineDelta,
  diffSnapshotOutlines,
  documentRevision,
  executeBrowserRefScript,
  formatSnapshotOutline,
  rememberTabOutline,
  resolveBrowserActionTarget,
  trimSnapshot,
};
