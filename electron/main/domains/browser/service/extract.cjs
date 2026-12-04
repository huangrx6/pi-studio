const { randomUUID } = require('node:crypto');
const { boundedText, readBrowserDocument } = require('./read-document.cjs');

const MAX_FIELDS = 12;
const MAX_ROWS = 50;
const MAX_OFFSET = 10_000;
const MAX_FIELD_CHARS = 256;
const MAX_OUTPUT_BYTES = 20_000;
const FIELD_TYPES = new Set(['string', 'number', 'boolean']);
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeExtractOptions(args) {
  if (!Array.isArray(args.fields) || !args.fields.length || args.fields.length > MAX_FIELDS) {
    throw new Error(`fields 需要 1–${MAX_FIELDS} 个字段`);
  }
  const selector = args.selector === undefined ? 'body' : boundedText(args.selector, 512, 'selector');
  const candidateId = args.candidateId === undefined ? undefined : boundedText(args.candidateId, 64, 'candidateId');
  const rowSelector = args.rowSelector === undefined ? undefined : boundedText(args.rowSelector, 512, 'rowSelector');
  const limit = args.limit ?? 20;
  const offset = args.offset ?? 0;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ROWS) throw new Error(`limit 必须为 1–${MAX_ROWS} 的整数`);
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) throw new Error(`offset 必须为 0–${MAX_OFFSET} 的整数`);
  const names = new Set();
  const fields = args.fields.map((field, index) => {
    const name = boundedText(field?.name, 40, `fields[${index}].name`);
    if (!/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name) || RESERVED_KEYS.has(name) || names.has(name)) {
      throw new Error(`字段名称无效或重复：${name}`);
    }
    names.add(name);
    const type = field.type;
    if (!FIELD_TYPES.has(type)) throw new Error(`字段 ${name} 的 type 必须为 string、number 或 boolean`);
    if (field.required !== undefined && typeof field.required !== 'boolean') throw new Error(`${name}.required 必须为布尔值`);
    const usesColumn = field.column !== undefined || field.columnIndex !== undefined;
    if (usesColumn === (field.selector !== undefined)) {
      throw new Error(`字段 ${name} 需要选择行内 selector 或原生表格列`);
    }
    let location;
    if (usesColumn) {
      location = {};
      if (field.column !== undefined) location.column = boundedText(field.column, 128, `${name}.column`).replace(/\s+/g, ' ');
      if (field.columnIndex !== undefined) {
        if (!Number.isInteger(field.columnIndex) || field.columnIndex < 1 || field.columnIndex > 512) {
          throw new Error(`${name}.columnIndex 必须为 1–512 的整数`);
        }
        location.columnIndex = field.columnIndex - 1;
      }
    } else {
      location = { selector: boundedText(field.selector, 512, `${name}.selector`) };
    }
    let enumValues;
    if (field.enum !== undefined) {
      if (type !== 'string' || !Array.isArray(field.enum) || field.enum.length < 1 || field.enum.length > 20) {
        throw new Error(`${name}.enum 只支持 string 字段，需要 1–20 个允许值`);
      }
      enumValues = field.enum.map(value => boundedText(value, MAX_FIELD_CHARS, `${name}.enum`).replace(/\s+/g, ' '));
    }
    return { ...location, name, type, required: field.required !== false, enumValues };
  });
  const table = fields.some(field => field.selector === undefined);
  if (table && (fields.some(field => field.selector !== undefined) || !args.selector || rowSelector)) {
    throw new Error('按列提取时，selector 须定位一个原生 table，且每个字段均须指定列');
  }
  return { selector, rowSelector, offset, limit, fields, table, candidateId };
}

// Reads rendered DOM in a Chromium isolated world. Only the private pagination
// scroll action can move a bound scroll container after verifying its witness.
function collectExtraction(config, readers) {
  const { selector, rowSelector, table, fields, offset, limit, maxFieldChars, candidateId, pagination } = config;
  const { visible, textOf, matches, pathTo, openNativeTable, openAriaTable, candidateElement, paginationControl, paginationScroll } = readers;
  function readValue(element, at) {
    const text = textOf(element);
    if (!text) return { issue: 'missing', at };
    if (text.length > maxFieldChars) return { issue: 'too_long', at };
    return { text, at };
  }

  let roots;
  try { roots = matches(document, selector); } catch { return { error: 'invalid_selector' }; }
  if (roots.length !== 1) return { error: roots.length ? 'ambiguous_scope' : 'missing_scope' };
  const root = roots[0];
  if (candidateId && candidateElement(candidateId) !== root) return { error: 'stale_candidate' };
  if (table && root.localName !== 'table') return { error: 'not_table' };

  let native;
  let scroll;
  function readPageState() {
    const { mode, nextSelector, markerSelector, readySelector, endSelector, scrollSelector, virtualized } = pagination;
    const marker = markerSelector ? matches(document, markerSelector) : [];
    const end = endSelector ? matches(document, endSelector) : [];
    const ready = (!readySelector || matches(document, readySelector).length === 1)
      && !root.closest('[aria-busy="true"]') && (!markerSelector || marker.length === 1 && Boolean(textOf(marker[0])));
    const markerText = marker.length === 1 ? textOf(marker[0]).slice(0, 160) : null;
    if (mode === 'infinite_scroll') scroll = paginationScroll(root, scrollSelector, virtualized, matches);
    const status = end.length > 1 ? 'ambiguous_end' : end.length === 1 ? 'end'
      : scroll?.status ?? paginationControl(nextSelector, pagination.inFrame, mode === 'load_more').status;
    let schema;
    if (root.localName === 'table') {
      native = openNativeTable(root);
      schema = JSON.stringify(native.headers.map(cells => cells.map(cell => textOf(cell).slice(0, 256))));
    } else if (root.matches('[role="grid"],[role="table"],[role="treegrid"]')) {
      schema = openAriaTable(root).signature;
    } else {
      return { error: 'not_table' };
    }
    return { page: { ready, marker: markerText, next: status, schema, ...(scroll?.top !== undefined ? { scrollTop: scroll.top } : {}) } };
  }

  function* tableRows() {
    native ??= openNativeTable(root);
    const columns = fields.map(field => {
      const matches = [];
      native.headers.forEach((cells, index) => {
        if (field.column !== undefined && cells.some(cell => textOf(cell) === field.column)) matches.push(index);
      });
      return matches;
    });
    for (const { row, slots } of native.rows()) {
      yield {
        at: row.rowIndex + 1,
        cells: () => fields.map((field, fieldIndex) => {
          const indices = columns[fieldIndex];
          let column = field.columnIndex;
          if (column === undefined) {
            if (!indices.length) return { issue: 'missing' };
            if (indices.length > 1) return { issue: 'ambiguous' };
            [column] = indices;
          } else if (field.column !== undefined && !indices.includes(column)) {
            return { issue: 'header_changed' };
          }
          const cell = slots[column];
          if (!cell || !visible(cell)) return { issue: 'missing' };
          return readValue(cell, [cell.parentElement.rowIndex + 1, cell.cellIndex + 1]);
        }),
      };
    }
  }

  function* selectedRows() {
    const rows = rowSelector ? root.querySelectorAll(rowSelector) : [root];
    for (const row of rows) {
      if (!visible(row)) continue;
      yield {
        at: () => pathTo(row, root),
        cells: () => fields.map(field => {
          const hits = matches(row, field.selector);
          if (hits.length !== 1) return { issue: hits.length ? 'ambiguous' : 'missing' };
          return readValue(hits[0], pathTo(hits[0], row));
        }),
      };
    }
  }

  // Validate field selectors even when there are no matching records.
  if (!table) {
    try {
      if (rowSelector) root.querySelector(rowSelector);
      for (const field of fields) root.querySelector(field.selector);
    } catch { return { error: 'invalid_selector' }; }
  }
  let scanned = 0;
  let hasMore = false;
  const records = [];
  let page;
  try {
    if (pagination) {
      const state = readPageState();
      if (state.error) return state;
      page = state.page;
      if (!page.ready) return { url: location.href, records, hasMore, page };
    }
    for (const entry of table ? tableRows() : selectedRows()) {
      if (scanned++ < offset) continue;
      if (records.length >= limit) { hasMore = true; break; }
      records.push({ at: table ? entry.at : entry.at(), cells: entry.cells() });
    }
  } catch (error) {
    if (pagination && error.name === 'SyntaxError') return { error: 'invalid_selector' };
    if (['table_limit', 'invalid_table_grid', 'source_depth'].includes(error.message)) return { error: error.message };
    throw error;
  }
  if (scroll) {
    const witness = globalThis.__piOrderScrollWitness;
    const canScroll = page.ready && page.next === 'ready' && !hasMore && records.length;
    const signature = canScroll && JSON.stringify([location.href, page, scroll.target, scroll.max, records]);
    if (pagination.scrollFrom) {
      if (witness?.token === pagination.scrollFrom) delete globalThis.__piOrderScrollWitness;
      if (!canScroll || witness?.token !== pagination.scrollFrom || witness.root !== root
          || witness.host !== scroll.host || witness.signature !== signature) {
        return { input: 'not_dispatched', error: 'scroll_state_changed' };
      }
      scroll.host.scrollTo({ top: scroll.target, behavior: 'instant' });
      return { input: 'dispatched' };
    }
    if (canScroll) globalThis.__piOrderScrollWitness = { token: pagination.scrollToken, root, host: scroll.host, signature };
    else delete globalThis.__piOrderScrollWitness;
  }
  return { url: location.href, records, hasMore, page };
}

const EXTRACT_ERRORS = {
  invalid_selector: '提取选择器无效',
  ambiguous_scope: '提取范围匹配多个元素，请缩小 selector',
  missing_scope: '没有找到可见的提取范围',
  not_table: '按列提取需要原生 table 元素',
  table_limit: '表格列数超过提取上限',
  invalid_table_grid: '表格的合并单元格存在重叠，无法确定列来源',
  source_depth: '来源路径过深，请缩小提取范围',
  stale_candidate: '表格候选已失效，请重新发现字段',
};

function convertValue(text, field) {
  if (field.type === 'string') {
    return field.enumValues && !field.enumValues.includes(text) ? { issue: 'not_in_enum' } : { value: text };
  }
  if (field.type === 'number') {
    const pattern = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
    const value = pattern.test(text) ? Number(text.replace(/,/g, '')) : NaN;
    return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? { value } : { issue: 'invalid_type' };
  }
  const word = text.toLowerCase();
  if (['true', 'yes', '是'].includes(word)) return { value: true };
  if (['false', 'no', '否'].includes(word)) return { value: false };
  return { issue: 'invalid_type' };
}

function formatRecord(record, fields) {
  const values = {};
  const sources = {};
  const issues = [];
  const data = [];
  const sourceCells = [];
  fields.forEach((field, index) => {
    const cell = record.cells[index];
    const converted = cell.issue ? cell : convertValue(cell.text, field);
    values[field.name] = converted.value ?? null;
    sources[field.name] = cell.at ?? null;
    data.push(values[field.name]);
    sourceCells.push(sources[field.name]);
    if (converted.issue) issues.push({ field: field.name, reason: converted.issue, required: field.required });
  });
  const compact = { at: record.at, values: data, from: sourceCells };
  if (issues.length) compact.issues = issues;
  return { row: { at: record.at, values, sources, issues }, compact };
}

async function extractBrowserData(args) {
  const config = normalizeExtractOptions(args);
  const { raw } = await readBrowserDocument(args, collectExtraction, { ...config, maxFieldChars: MAX_FIELD_CHARS }, '提取');
  if (raw.error) throw new Error(EXTRACT_ERRORS[raw.error] || '无法读取结构化数据');

  const source = {
    url: raw.url,
    selector: config.selector,
    ...(args.frameRef ? { frameRef: args.frameRef } : {}),
    ...(config.rowSelector ? { rowSelector: config.rowSelector } : {}),
    coordinates: config.table ? 'table-1-based' : 'scope-css',
  };
  const fields = config.fields.map(field => field.name);
  const compact = { source, fields, offset: config.offset, rows: [], nextOffset: null };
  const pageBudget = MAX_OUTPUT_BYTES - 64;
  if (Buffer.byteLength(JSON.stringify(compact), 'utf8') > pageBudget) {
    throw new Error('提取来源超过输出上限');
  }
  const rows = [];
  for (const record of raw.records) {
    const formatted = formatRecord(record, config.fields);
    compact.rows.push(formatted.compact);
    if (Buffer.byteLength(JSON.stringify(compact), 'utf8') > pageBudget) {
      compact.rows.pop();
      break;
    }
    rows.push(formatted.row);
  }
  if (!rows.length && raw.records.length) throw new Error('单条记录超过输出上限，请减少字段或缩短提取范围');
  if (rows.length < raw.records.length || raw.hasMore) {
    const next = config.offset + rows.length;
    if (next <= MAX_OFFSET) compact.nextOffset = next;
    else compact.offsetLimitReached = true;
  }
  return { text: JSON.stringify(compact), details: { ...compact, rows } };
}

async function readPaginationExtract(args, config, pagination, readOptions) {
  const scrollToken = pagination.mode === 'infinite_scroll' ? randomUUID() : undefined;
  const { raw, revision } = await readBrowserDocument(args, collectExtraction,
    { ...config, maxFieldChars: MAX_FIELD_CHARS, pagination: { ...pagination, scrollToken, inFrame: Boolean(args.frameRef) } }, '分页读取', readOptions);
  if (raw.error) throw Object.assign(new Error(EXTRACT_ERRORS[raw.error] || '无法读取分页记录'), { code: raw.error });
  const rows = raw.records.map(record => formatRecord(record, config.fields).row);
  return { url: raw.url, page: raw.page, hasMore: raw.hasMore, rows, revision, scrollToken };
}

async function triggerPaginationScroll(args, config, pagination, scrollFrom, { beforeInput, onInput, assertScope }) {
  const { raw } = await readBrowserDocument(args, collectExtraction, {
    ...config, maxFieldChars: MAX_FIELD_CHARS, pagination: { ...pagination, scrollFrom, inFrame: Boolean(args.frameRef) },
  }, '滚动加载', { assertScope, requireAct: true, pagination: true, beforeEvaluate() {
    beforeInput();
    onInput('unknown');
  } });
  onInput(raw.input === 'dispatched' ? 'dispatched' : 'not_dispatched');
  if (raw.input !== 'dispatched') throw new Error(EXTRACT_ERRORS[raw.error] || '滚动前订单表或滚动区域已变化');
}

module.exports = { extractBrowserData, normalizeExtractOptions, readPaginationExtract, triggerPaginationScroll };
