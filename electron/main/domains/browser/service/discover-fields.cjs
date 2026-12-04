const { randomUUID } = require('node:crypto');
const { boundedText, readBrowserDocument } = require('./read-document.cjs');

const MAX_TABLES = 8;
const MAX_COLUMNS = 32;
const MAX_OFFSET = 10_000;
const MAX_OUTPUT_BYTES = 22_000;

function withinRange(value, minimum, maximum, label) {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label} 必须为 ${minimum}–${maximum} 的整数`);
  }
  return value;
}

function normalizeDiscoveryOptions(args) {
  const selector = boundedText(args.selector ?? 'body', 512, 'selector');
  const tableHint = args.tableHint === undefined ? undefined : boundedText(args.tableHint, 128, 'tableHint');
  const offset = withinRange(args.offset ?? 0, 0, MAX_OFFSET, 'offset');
  const limit = withinRange(args.limit ?? 5, 1, MAX_TABLES, 'limit');
  const columnOffset = withinRange(args.columnOffset ?? 0, 0, 511, 'columnOffset');
  const columnLimit = withinRange(args.columnLimit ?? 16, 1, MAX_COLUMNS, 'columnLimit');
  const fields = args.fields ?? [];
  if (!Array.isArray(fields) || fields.length > 12) throw new Error('fields 最多包含 12 项');
  const names = new Set();
  const requests = fields.map(field => {
    const name = boundedText(field?.name, 40, 'fields.name');
    if (!/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name) || names.has(name)) {
      throw new Error(`字段名称无效或重复：${name}`);
    }
    names.add(name);
    const labels = field.labels ?? [name];
    if (!Array.isArray(labels) || !labels.length || labels.length > 8) throw new Error(`${name}.labels 需要 1–8 个确切别名`);
    const type = field.type ?? 'string';
    if (!['string', 'number', 'boolean'].includes(type)) throw new Error(`${name}.type 不受支持`);
    return { name, labels: labels.map(label => boundedText(label, 128, `${name}.labels`)), type };
  });
  return { selector, tableHint, offset, limit, columnOffset, columnLimit, requests };
}

function collectCandidates(config, readers) {
  const { visible, textOf, matches, pathTo, openNativeTable, openAriaTable, rememberCandidate, candidateElement, candidateDiscovery } = readers;
  const headingSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const gridSelector = 'table,[role="table"],[role="grid"],[role="treegrid"]';
  const normalized = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const distinct = values => [...new Set(values.filter(Boolean))];
  const preview = value => value.length > 128 ? value.slice(0, 127) + '…' : value;
  const requests = config.requests.map(field => ({ ...field, labels: field.labels.map(normalized) }));
  const hint = normalized(config.tableHint);
  const exactLabel = normalized(config.exactTableLabel);
  const sectionHeadings = new WeakMap();

  let scopes;
  try { scopes = new Set(Array.from(document.querySelectorAll(config.selector)).filter(visible)); } catch { return { error: 'invalid_selector' }; }

  function tableLabels(element) {
    const references = (element.getAttribute('aria-labelledby') || '').trim().split(/\s+/).slice(0, 4);
    const headings = references.flatMap(id => {
      if (!id) return [];
      const hits = document.querySelectorAll('#' + CSS.escape(id));
      return hits.length === 1 && visible(hits[0]) ? [textOf(hits[0])] : [];
    });
    const section = element.closest('section,article,[role="region"]');
    const sibling = element.previousElementSibling;
    if (sibling?.matches(headingSelector) && visible(sibling)) headings.push(textOf(sibling));
    if (section) {
      if (!sectionHeadings.has(section)) {
        const ownHeadings = Array.from(section.querySelectorAll(headingSelector)).filter(node =>
          visible(node) && !node.closest(gridSelector) && node.closest('section,article,[role="region"]') === section);
        sectionHeadings.set(section, ownHeadings.length === 1 ? textOf(ownHeadings[0]) : '');
      }
      headings.push(sectionHeadings.get(section));
    }
    return distinct([
      element.caption && visible(element.caption) ? textOf(element.caption) : '',
      element.getAttribute('aria-label')?.trim(),
      ...headings,
    ]);
  }

  function scopeSelector(element) {
    if (element.id) {
      const idSelector = '#' + CSS.escape(element.id);
      if (idSelector.length <= 512 && document.querySelectorAll(idSelector).length === 1) return idSelector;
    }
    try {
      const bodyPath = pathTo(element, document.body).replace(/^:scope/, 'body');
      return bodyPath.length <= 512 ? bodyPath : null;
    } catch {
      return null;
    }
  }

  function nativeColumns(element) {
    const table = openNativeTable(element);
    let width = table.headers.length;
    let sampledRows = 0;
    for (const { slots } of table.rows()) {
      width = Math.max(width, slots.length);
      if (++sampledRows === 3) break;
    }
    return Array.from({ length: width }, (_, ordinal) => {
      const labels = distinct((table.headers[ordinal] ?? []).map(textOf));
      const name = labels.at(-1);
      return { index: ordinal + 1, labels, extractField: {
        columnIndex: ordinal + 1, ...(name && name.length <= 128 ? { column: name } : {}),
      } };
    });
  }

  function ariaColumns(layout) {
    const { headers, cellSelector, indexed, consistentPositions, columnIndex, headerLabel, dataRows } = layout;
    const indexedCells = new Set();
    if (indexed) for (const row of dataRows) {
      for (const cell of row.children) if (cell.matches(cellSelector)) indexedCells.add(columnIndex(cell));
    }
    const columns = new Map();
    headers.forEach((cell, ordinal) => {
      const index = indexed ? columnIndex(cell) : consistentPositions
        ? Array.prototype.indexOf.call(cell.parentElement.children, cell) + 1 : ordinal + 1;
      const current = columns.get(index) ?? { index, labels: [], extractField: null };
      const label = headerLabel(cell);
      if (label && !current.labels.includes(label)) current.labels.push(label);
      if (indexed && indexedCells.has(index)) {
        current.extractField = { selector: `:scope > :is(${cellSelector})[aria-colindex="${index}"]` };
      } else if (consistentPositions) {
        current.extractField = { selector: `:scope > :nth-child(${index}):is(${cellSelector})` };
      }
      columns.set(index, current);
    });
    return [...columns.values()].sort((left, right) => left.index - right.index);
  }

  function inScope(element) {
    for (let current = element; current; current = current.parentElement) if (scopes.has(current)) return true;
    return false;
  }

  if (config.seed) {
    const { selector, candidateId, fields } = config.seed;
    const roots = matches(document, selector);
    const table = roots.length === 1 && roots[0].matches(gridSelector) ? roots[0] : null;
    if (!table || (candidateId && candidateElement(candidateId) !== table)) return { error: 'stale_candidate' };
    const columns = table.localName === 'table' ? nativeColumns(table) : ariaColumns(openAriaTable(table));
    const previous = candidateId && candidateDiscovery(candidateId);
    const requested = fields.map(field => {
      const column = field.selector ? columns.find(c => c.extractField?.selector === field.selector)
        : columns.find(c => field.columnIndex === undefined ? c.labels.includes(field.column) : c.index === field.columnIndex + 1);
      const label = field.column || column?.labels.at(-1);
      if (!label || label.length > 128) return null;
      const aliases = previous?.requests.find(request => request.name === field.name)?.labels;
      return { name: field.name, type: field.type, labels: aliases?.some(alias => normalized(alias) === normalized(label)) ? aliases : [label] };
    });
    if (requested.some(field => !field)) return { recipe: null };
    const labels = tableLabels(table);
    const tableHint = previous?.tableHint;
    const namedHint = tableHint && (!labels.length || labels.some(label => normalized(label).includes(normalized(tableHint))));
    return { recipe: { fields: requested, tableHint: namedHint ? tableHint : undefined, exactTableLabel: labels[0] } };
  }

  if (config.rediscovery && document.readyState === 'loading') return { error: 'loading' };

  const candidates = [];
  let matchedTables = 0;
  for (const element of scopes.size ? document.querySelectorAll(gridSelector) : []) {
    if (!inScope(element) || !visible(element) || element.matches('[role="presentation"],[role="none"]')) continue;
    const hintedLabels = hint || exactLabel ? tableLabels(element) : null;
    if (hint && ![...hintedLabels, element.id].some(label => normalized(label).includes(hint))) continue;
    if (!hint && exactLabel && !hintedLabels.some(label => normalized(label) === exactLabel)) continue;
    if (matchedTables++ < config.offset || candidates.length >= config.limit) continue;

    const labels = hintedLabels ?? tableLabels(element);
    const native = element.localName === 'table';
    const selector = scopeSelector(element);
    let columns;
    let aria;
    try {
      if (!native) aria = openAriaTable(element);
      columns = native ? nativeColumns(element) : ariaColumns(aria);
    } catch (error) {
      if (!['table_limit', 'invalid_table_grid'].includes(error.message)) throw error;
      candidates.push({ kind: native ? 'table' : 'aria-grid',
        labels: labels.slice(0, 4).map(preview), selector, issue: error.message, columns: [], columnCount: 0 });
      continue;
    }
    const id = `${config.requestId}:${candidates.length}`;
    const scoping = selector && (native || columns.some(column => column.extractField))
      ? { selector, candidateId: id, ...(native ? {} : { rowSelector: aria.rowSelector }) }
      : null;
    if (scoping) rememberCandidate(id, element, aria?.signature, { tableHint: config.tableHint, requests: config.requests });
    const handoff = [];
    const fieldMatches = requests.map(request => {
      const matching = columns.filter(column => column.labels.some(label => request.labels.includes(normalized(label))));
      let status = 'missing';
      if (matching.length > 1) status = 'ambiguous';
      if (matching.length === 1) {
        status = matching[0].extractField ? 'matched' : 'unavailable';
        if (status === 'matched') handoff.push({ name: request.name, type: request.type, ...matching[0].extractField });
      }
      return { name: request.name, status, count: matching.length, columns: matching.slice(0, 128).map(column => column.index) };
    });
    candidates.push({
      kind: native ? 'table' : 'aria-grid',
      labels: labels.slice(0, 4).map(preview),
      selector,
      extractScope: scoping,
      columnCount: columns.length,
      columns: columns.slice(config.columnOffset, config.columnOffset + config.columnLimit)
        .map(column => ({ ...column, labels: column.labels.slice(0, 3).map(preview) })),
      ...(requests.length ? { fieldMatches } : {}),
      ...(scoping && requests.length && handoff.length === requests.length ? { handoff } : {}),
    });
  }
  return { url: location.href, matchedScopes: scopes.size, matchedTables, candidates };
}

async function discoverBrowserFields(args, { readOptions, recipe } = {}) {
  const config = normalizeDiscoveryOptions(args);
  const { tabId, raw } = await readBrowserDocument(args, collectCandidates, {
    ...config, requestId: randomUUID(), ...(recipe ? { rediscovery: true, exactTableLabel: recipe.exactTableLabel } : {}),
  }, '发现字段', readOptions);
  if (raw.error === 'invalid_selector') throw new Error('字段发现的范围选择器无效');
  if (raw.error === 'loading') throw new Error('新 iframe 文档正在加载');

  const scope = { tabId, ...(args.frameRef ? { frameRef: args.frameRef } : {}) };
  const soleCandidate = raw.matchedTables === 1 ? raw.candidates[0] : undefined;
  let status = 'missing';
  if (raw.matchedTables > 1 || soleCandidate?.fieldMatches?.some(field => field.status === 'ambiguous')) status = 'ambiguous';
  else if (soleCandidate) status = config.requests.length && !soleCandidate.handoff ? 'incomplete' : 'unique';
  const details = {
    source: { url: raw.url, selector: config.selector, ...scope },
    status,
    matchedScopes: raw.matchedScopes,
    matchedTables: raw.matchedTables,
    offset: config.offset,
    candidates: [],
    nextOffset: null,
  };
  const budget = MAX_OUTPUT_BYTES - 64;
  for (const candidate of raw.candidates) {
    const { handoff, ...display } = candidate;
    if (candidate.extractScope) display.extractScope = { ...scope, ...candidate.extractScope };
    details.candidates.push(display);
    if (raw.matchedTables === 1 && handoff) details.extractArgs = { ...display.extractScope, fields: handoff };
    function paginateColumns() {
      const end = config.columnOffset + display.columns.length;
      display.nextColumnOffset = end < display.columnCount ? end : null;
    }
    paginateColumns();
    if (Buffer.byteLength(JSON.stringify(details), 'utf8') <= budget) continue;
    if (details.candidates.length > 1) {
      details.candidates.pop();
      break;
    }
    while (display.columns.length > 1 && Buffer.byteLength(JSON.stringify(details), 'utf8') > budget) {
      display.columns.pop();
      paginateColumns();
    }
  }
  const next = config.offset + details.candidates.length;
  if (next < raw.matchedTables && next <= MAX_OFFSET) details.nextOffset = next;
  else if (next < raw.matchedTables) details.offsetLimitReached = true;
  const text = JSON.stringify(details);
  if (Buffer.byteLength(text, 'utf8') > MAX_OUTPUT_BYTES) throw new Error('字段发现结果超过输出上限，请缩小范围或减少字段别名');
  return { text, details };
}

async function paginationDiscoverySeed(args, config, readOptions) {
  const { raw } = await readBrowserDocument(args, collectCandidates, {
    selector: 'body', requests: [], seed: { selector: config.selector, candidateId: config.candidateId, fields: config.fields },
  }, '记录分页字段', readOptions);
  if (raw.error === 'stale_candidate') throw new Error('表格候选已失效，请重新发现字段');
  return raw.recipe;
}

module.exports = { discoverBrowserFields, paginationDiscoverySeed };
