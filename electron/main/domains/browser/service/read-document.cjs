const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');
const { readNativeRef, withNativeFrame } = require('./accessibility.cjs');
const { assertSiteActionAllowed } = require('./site-policy.cjs');
const { documentRevision } = require('./snapshot.cjs');
const { paginationControl } = require('./pagination-control.cjs');
const { paginationScroll } = require('./pagination-scroll.cjs');

const READ_WORLD = 1004;

function boundedText(value, maxLength, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`${label} 必须为 1–${maxLength} 字符的非空字符串`);
  }
  return value.trim();
}

// Stringified into the Chromium isolated world together with the reader.
function createPageReaders(paginationControl, paginationScroll) {
  const visible = element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const textOf = element => String(element.innerText || '').replace(/\s+/g, ' ').trim();
  function matches(root, css) {
    if (css === ':scope' && root.nodeType === Node.ELEMENT_NODE) return [root];
    const matching = [];
    for (const element of root.querySelectorAll(css)) {
      if (visible(element)) matching.push(element);
      if (matching.length === 2) break;
    }
    return matching;
  }
  function pathTo(element, root) {
    const path = [];
    for (let node = element; node !== root; node = node.parentElement) {
      if (path.length === 64) throw new Error('source_depth');
      const index = Array.prototype.indexOf.call(node.parentElement.children, node) + 1;
      path.unshift(`:nth-child(${index})`);
    }
    return [':scope', ...path].join(' > ');
  }

  function* sectionGrid(rows) {
    const occupied = [];
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      if (!visible(row)) continue;
      const slots = occupied.map(entry => entry?.end > index ? entry.cell : undefined);
      let column = 0;
      for (const cell of row.cells) {
        while (slots[column]) column += 1;
        const end = cell.rowSpan === 0 ? rows.length : index + cell.rowSpan;
        if (column + cell.colSpan > 512) throw new Error('table_limit');
        for (let span = 0; span < cell.colSpan; span += 1) {
          if (slots[column]) throw new Error('invalid_table_grid');
          slots[column] = cell;
          occupied[column] = { cell, end };
          column += 1;
        }
      }
      yield { row, slots };
    }
  }

  function* nativeTableGrid(table) {
    const head = table.tHead?.rows;
    let readingHeaders = !head?.length;
    if (!readingHeaders) {
      for (const entry of sectionGrid(head)) yield { ...entry, header: true };
    }
    for (const body of table.tBodies) {
      for (const entry of sectionGrid(body.rows)) {
        readingHeaders = readingHeaders && entry.row.cells.length > 0 && Array.from(entry.row.cells).every(cell =>
          cell.localName === 'th' && cell.scope !== 'row' && cell.scope !== 'rowgroup');
        yield { ...entry, header: readingHeaders };
      }
    }
  }

  function openNativeTable(table) {
    const grid = nativeTableGrid(table);
    const headers = [];
    let first = grid.next();
    while (!first.done && first.value.header) {
      first.value.slots.forEach((cell, index) => {
        headers[index] ??= [];
        if (!cell || cell.localName !== 'th' || !visible(cell) || cell.scope === 'row' || cell.scope === 'rowgroup') return;
        if (!headers[index].includes(cell)) headers[index].push(cell);
      });
      first = grid.next();
    }
    return {
      headers,
      *rows() {
        if (!first.done) yield first.value;
        yield* grid;
      },
    };
  }

  function openAriaTable(element) {
    const rowPaths = [':scope > [role="row"]', ':scope > [role="rowgroup"] > [role="row"]'];
    const cellSelector = '[role="cell"],[role="gridcell"],[role="rowheader"]';
    const rowSelector = rowPaths.map(path => `${path}:has(> :is(${cellSelector}))`).join(', ');
    const rows = Array.from(element.querySelectorAll(rowPaths.join(', '))).filter(visible);
    const groups = rows.map(row => Array.from(row.children)).filter(children =>
      children.some(cell => cell.getAttribute('role') === 'columnheader' && visible(cell)));
    const headerRows = groups.map(children => children.filter(cell => cell.getAttribute('role') === 'columnheader' && visible(cell)));
    const headers = headerRows.flat();
    if (headers.length > 512) throw new Error('table_limit');
    const dataRows = Array.from(element.querySelectorAll(rowSelector)).filter(visible);
    const columnIndex = cell => {
      const raw = cell.getAttribute('aria-colindex');
      return /^[1-9]\d{0,2}$/.test(raw || '') ? Number(raw) : null;
    };
    const headerLabel = cell => textOf(cell) || cell.getAttribute('aria-label')?.trim() || '';
    const unspanned = cell => !['aria-rowspan', 'aria-colspan'].some(attr =>
      cell.hasAttribute(attr) && cell.getAttribute(attr) !== '1');
    const consistentPositions = groups.length === 1 && dataRows.length > 0
      && groups[0].every(cell => cell.getAttribute('role') === 'columnheader'
        && !cell.hasAttribute('aria-colindex') && unspanned(cell))
      && dataRows.every(row => row.children.length === groups[0].length
        && Array.from(row.children).every(cell => cell.matches(cellSelector) && !cell.hasAttribute('aria-colindex') && unspanned(cell)));
    const indexed = headers.length > 0 && headers.every(cell => columnIndex(cell) && unspanned(cell))
      && headerRows.every(cells => new Set(cells.map(columnIndex)).size === cells.length);
    const signature = JSON.stringify([indexed, consistentPositions, headerRows.map(cells => cells.map(cell => [
      Array.prototype.indexOf.call(cell.parentElement.children, cell), columnIndex(cell), headerLabel(cell),
    ]))]);
    return { headers, dataRows, cellSelector, rowSelector, columnIndex, headerLabel, consistentPositions, indexed, signature };
  }

  function rememberCandidate(id, element, ariaSignature, discovery) {
    const candidates = globalThis.__piExtractionCandidates ??= new Map();
    for (const [key, entry] of candidates) if (!entry.element.isConnected) candidates.delete(key);
    candidates.set(id, { element, ariaSignature, discovery });
    if (candidates.size > 64) candidates.delete(candidates.keys().next().value);
  }

  function candidateElement(id) {
    const entry = globalThis.__piExtractionCandidates?.get(id);
    if (!entry || entry.element.ownerDocument !== document || !entry.element.isConnected) return null;
    if (entry.ariaSignature !== undefined) {
      try { if (openAriaTable(entry.element).signature !== entry.ariaSignature) return null; } catch { return null; }
    }
    return entry.element;
  }

  const candidateDiscovery = id => globalThis.__piExtractionCandidates?.get(id)?.discovery;
  return { visible, textOf, matches, pathTo, openNativeTable, openAriaTable, rememberCandidate, candidateElement, candidateDiscovery, paginationControl, paginationScroll };
}

async function readBrowserDocument(args, collect, config, operation, { assertScope, requireAct = false, pagination = false, beforeEvaluate } = {}) {
  const entry = resolveBrowserTab(args.tabId);
  const contents = getTabWebContents(entry);
  if (!contents || contents.isLoadingMainFrame?.()) throw new Error('浏览器标签尚未就绪，请等待页面加载');
  const url = contents.getURL() || entry.url;
  assertScope?.(contents, url);
  assertSiteActionAllowed(url, 'read');
  const revision = documentRevision(contents);
  const expression = `(${collect.toString()})(${JSON.stringify(config)}, (${createPageReaders.toString()})(${paginationControl.toString()}, ${paginationScroll.toString()}))`;
  let raw;
  if (args.frameRef) {
    const frame = readNativeRef(contents, args.frameRef);
    if (!frame || frame.nodeId !== null) {
      throw Object.assign(new Error('iframe 编号已失效或类型不符，请重新获取 AX 快照'), { code: 'browser_ref_stale' });
    }
    raw = await withNativeFrame(contents, entry.id, frame, requireAct ? 'act' : 'read', context => {
      beforeEvaluate?.();
      return context.evaluate(expression);
    }, { pagination });
  } else {
    if (requireAct) assertSiteActionAllowed(url, 'act');
    beforeEvaluate?.();
    raw = await contents.executeJavaScriptInIsolatedWorld(READ_WORLD, [{ code: expression }]);
  }
  const current = getTabWebContents(resolveBrowserTab(entry.id));
  if (current !== contents || documentRevision(contents) !== revision || contents.getURL() !== url
      || contents.isLoadingMainFrame?.()) throw new Error(`${operation}期间页面已导航，请重新读取`);
  assertSiteActionAllowed(url, 'read');
  if (!raw) throw new Error(`浏览器没有返回${operation}结果`);
  return { raw, tabId: entry.id, revision };
}

module.exports = { boundedText, readBrowserDocument };
