const { setTimeout: delay } = require('node:timers/promises');
const { withAgentInputFlag } = require('./actions.cjs');
const { clickNativePagination, readNativeRef, refreshPaginationFrame } = require('./accessibility.cjs');
const { requestRevealBrowserTab } = require('./commands.cjs');
const { discoverBrowserFields, paginationDiscoverySeed } = require('./discover-fields.cjs');
const { normalizeExtractOptions, readPaginationExtract, triggerPaginationScroll } = require('./extract.cjs');
const { assertNotPaused, beginBrowserActivity, endBrowserActivity, enqueueBrowserAction } = require('./queue.cjs');
const { boundedText } = require('./read-document.cjs');
const { allocateBrowserRef, documentRevision } = require('./snapshot.cjs');
const { getTabWebContents, resolveBrowserTab } = require('./tabs.cjs');

const MAX_PAGES = 10;
const MAX_ROWS = 200;
const MAX_ACCUMULATED_ROWS = 500;
const MAX_OUTPUT_BYTES = 40_000;
const STABLE_MS = 160;
const POLL_MS = 80;
const TERMINAL_READ_ERRORS = new Set([
  'paused_by_user', 'pagination_cancelled', 'pagination_scope_changed', 'browser_ref_stale',
  'pagination_rediscovery_blocked', 'site_policy_deny', 'site_policy_ask',
]);
const stoppedPagers = new WeakMap();

function stopRun(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizePages(args) {
  if (!args.extract || typeof args.extract !== 'object' || Array.isArray(args.extract)) throw new Error('需要 extract 提取参数');
  if (args.extract.offset !== undefined || args.extract.limit !== undefined) throw new Error('逐页提取按整页读取，extract 不需要 offset 或 limit');
  const orderField = boundedText(args.orderField, 40, 'orderField');
  const mode = args.mode ?? 'next';
  if (!['next', 'load_more', 'infinite_scroll'].includes(mode)) throw new Error('不支持的订单加载模式');
  const rowLimit = mode === 'next' ? MAX_ROWS : MAX_ACCUMULATED_ROWS;
  const config = { ...normalizeExtractOptions(args.extract), limit: rowLimit };
  if (!args.extract.selector || (!config.table && !config.rowSelector)) {
    throw new Error('逐页提取需要明确的表格范围。按行内选择器提取时还需要 rowSelector');
  }
  if (!config.fields.some(field => field.name === orderField && field.type === 'string')) {
    throw new Error('orderField 必须指向 extract.fields 中的字符串字段，以保留订单号原样');
  }
  const scrollMode = mode === 'infinite_scroll';
  if ((scrollMode && args.nextSelector !== undefined) || (!scrollMode && (args.scrollSelector !== undefined || args.virtualized !== undefined))) {
    throw new Error('nextSelector 用于点击加载。scrollSelector 和 virtualized 用于滚动加载');
  }
  if (args.virtualized !== undefined && typeof args.virtualized !== 'boolean') throw new Error('virtualized 必须为布尔值');
  const selectors = { mode, virtualized: args.virtualized === true };
  for (const key of ['nextSelector', 'scrollSelector', 'markerSelector', 'readySelector', 'endSelector']) {
    if (args[key] !== undefined || (key === 'nextSelector' && !scrollMode)) selectors[key] = boundedText(args[key], 512, key);
  }
  const maxPages = args.maxPages ?? 5;
  const timeoutMs = args.timeoutMs ?? 5000;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES) throw new Error(`maxPages 须为 1–${MAX_PAGES} 的整数`);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 15_000) throw new Error('timeoutMs 须为 250–15000 的整数');
  return { config, mode, rowLimit, orderField, maxPages, timeoutMs, selectors };
}

function pageKeys(page, orderField) {
  if (!page.page.ready || page.hasMore || !page.rows.length) return null;
  const ids = page.rows.map(row => row.values[orderField]);
  if (ids.some(id => typeof id !== 'string' || !id)) return null;
  const ordered = [...new Set(ids)];
  return { ordered, unique: new Set(ordered), signature: JSON.stringify([...ordered].sort()) };
}

function agreesWithScrollWindow(page, prior, keys, virtualized) {
  if (!virtualized) return [...prior.keys.unique].every(id => keys.unique.has(id));
  if (!(page.page.scrollTop > prior.page.scrollTop)) return false;
  // The next rendered window must begin with a suffix of the previous one.
  const start = prior.keys.ordered.indexOf(keys.ordered[0]);
  if (start < 0) return false;
  const overlap = prior.keys.ordered.slice(start);
  return overlap.length < keys.ordered.length && overlap.every((id, index) => keys.ordered[index] === id);
}

async function readBeforeDeadline(read, deadline) {
  let timer;
  try {
    return await Promise.race([
      read(),
      new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, Math.ceil(deadline - performance.now()))); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function confirmNextPage(read, prior, config, records, assertRunning) {
  const deadline = performance.now() + config.timeoutMs;
  let stableKey;
  let stableSince;
  let repeatedPrior;
  let lastGoodLoad;
  let reason = '尚未观察到稳定的新一批订单';
  const loadingMore = config.mode !== 'next';
  while (performance.now() < deadline) {
    assertRunning();
    let page;
    try {
      page = await readBeforeDeadline(read, deadline);
    } catch (error) {
      if (TERMINAL_READ_ERRORS.has(error.code)) throw error;
      reason = error.message;
    }
    assertRunning();
    const now = performance.now();
    if (now >= deadline) break;
    const keys = page && pageKeys(page, config.orderField);
    const newFrameDocument = page?.binding.frame && page.binding.frame.loaderId !== prior.binding.frame?.loaderId;
    const markerChanged = !config.selectors.markerSelector || page?.page.marker !== prior.page.marker;
    const sameSchema = page && page.page.schema === prior.page.schema;
    const hasNew = keys && [...keys.unique].some(id => !records.has(id));
    const compatible = keys && (sameSchema || newFrameDocument) && (markerChanged || (!hasNew && (newFrameDocument || loadingMore)));
    lastGoodLoad = undefined;
    if (compatible) {
      const observation = JSON.stringify([page.binding.frame?.loaderId, page.binding.config.selector, page.url, page.page.schema,
        page.page.marker, page.page.scrollTop, page.page.next, page.rows]);
      if (observation !== stableKey) {
        stableKey = observation;
        stableSince = now;
        repeatedPrior = undefined;
      } else if (now - stableSince >= STABLE_MS) {
        if (loadingMore) {
          lastGoodLoad = { ...page, keys };
          if (hasNew) {
            if (config.mode !== 'infinite_scroll' || agreesWithScrollWindow(page, prior, keys, config.selectors.virtualized)) {
              return { page: lastGoodLoad };
            }
            reason = config.selectors.virtualized ? '新旧滚动窗口缺少连续重叠，无法确认订单没有跳过' : '滚动后已有订单离开渲染范围，无法确认追加加载';
          }
        } else if (keys.signature !== prior.keys.signature) {
          if (!hasNew) {
            return { status: 'duplicate_page', reason: '新页面的订单号均已读取', stoppedPage: { ...page, keys } };
          }
          return { page: { ...page, keys } };
        }
        // A pager can advance its label before replacing old table rows.
        // Only classify those rows as repeated after the confirmation window.
        if (newFrameDocument || page.url !== prior.url || page.page.marker !== prior.page.marker) repeatedPrior = { ...page, keys };
      }
    } else {
      stableKey = undefined;
      repeatedPrior = undefined;
      if (page?.hasMore) reason = `当前订单范围超过 ${config.rowLimit} 条记录，无法完整确认`;
      else if (page && !page.page.ready) reason = '等待新页面订单表就绪';
      else if (page && !markerChanged) reason = '尚未观察到页码标记变化';
      else if (page?.page.ready && !sameSchema && !newFrameDocument) reason = '翻页后表格结构或表头未保持一致';
      else if (page?.page.ready && page.rows.length && !keys) reason = '翻页后存在缺失或无效订单号';
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await delay(Math.min(POLL_MS, remaining));
  }
  if (lastGoodLoad) {
    if ([...lastGoodLoad.keys.unique].every(id => records.has(id))) {
      return { status: 'no_new_orders', reason: '加载后未出现新的订单号', stoppedPage: lastGoodLoad };
    }
    return { status: 'unconfirmed', reason, stoppedPage: lastGoodLoad };
  }
  return repeatedPrior ? { status: 'duplicate_page', reason: '页码或网址已变化，订单仍与上一页重复', stoppedPage: repeatedPrior }
    : { status: 'unconfirmed', reason };
}

function rowLocation(row, orderField) {
  return JSON.stringify([row.values[orderField], row.at, row.sources]);
}

function appendPage(records, page, pageNumber, { orderField, mode, selectors }, prior) {
  const staged = new Map(records);
  const carried = prior && mode !== 'next' && !selectors.virtualized
    ? new Set(prior.rows.map(row => rowLocation(row, orderField))) : null;
  for (const row of page.rows) {
    const id = row.values[orderField];
    if (mode !== 'next' && (selectors.virtualized ? records.has(id) : carried?.has(rowLocation(row, orderField)))) continue;
    const previous = staged.get(id);
    const source = { page: pageNumber, at: row.at, fields: row.sources };
    staged.set(id, previous
      ? { ...previous, sources: [...previous.sources, source] }
      : { values: row.values, issues: row.issues, sources: [source] });
  }
  return staged;
}

async function rediscoverPageBinding(tabId, binding, recipe, originalFields, assertScope) {
  if (!recipe) throw stopRun('pagination_rediscovery_blocked', '原订单字段没有可用于重新匹配的表头');
  const { details: discovered } = await discoverBrowserFields({
    tabId, frameRef: binding.frameRef, tableHint: recipe.tableHint, fields: recipe.fields,
  }, { recipe, readOptions: { assertScope, requireAct: true, pagination: true } });
  if (discovered.status === 'ambiguous') {
    throw stopRun('pagination_rediscovery_blocked', '新 iframe 文档中的订单表或字段匹配不唯一');
  }
  if (!discovered.extractArgs) throw new Error('新 iframe 文档尚未找到完整的订单字段');
  const fields = discovered.extractArgs.fields.map(location => {
    const field = originalFields.find(field => field.name === location.name);
    return { ...location, required: field.required, enum: field.enumValues };
  });
  return {
    ...binding, rediscovered: true,
    config: { ...normalizeExtractOptions({ ...discovered.extractArgs, fields }), limit: MAX_ROWS },
  };
}

async function extractBrowserPages(args, { signal } = {}) {
  const options = normalizePages(args);
  const entry = resolveBrowserTab(args.extract.tabId);
  const { id } = entry;
  const contents = getTabWebContents(entry);
  if (!contents) throw new Error('浏览器标签尚未就绪');
  const startUrl = URL.parse(contents.getURL());
  if (!startUrl || !['http:', 'https:'].includes(startUrl.protocol)) throw new Error('逐页提取需要已打开的 HTTP(S) 订单表');
  const startRevision = documentRevision(contents);
  const extract = { ...args.extract, tabId: id };
  return enqueueBrowserAction(id, async () => {
    if (getTabWebContents(resolveBrowserTab(id)) !== contents || documentRevision(contents) !== startRevision || contents.getURL() !== startUrl.href) {
      throw stopRun('pagination_scope_changed', '等待操作期间页面已变化，请重新发现字段');
    }
    const assertScope = (guest, url) => {
    if (guest !== contents || URL.parse(url)?.origin !== startUrl.origin
          || ((extract.frameRef || options.mode !== 'next') && documentRevision(contents) !== startRevision)) {
        throw stopRun('pagination_scope_changed', '浏览器标签或页面来源已变化');
      }
    };
    const assertRunning = () => {
      if (signal?.aborted) throw stopRun('pagination_cancelled', '逐页提取已取消');
      assertNotPaused(id);
      assertScope(getTabWebContents(resolveBrowserTab(id)), contents.getURL());
    };
    const activity = beginBrowserActivity({ tabId: id, action: 'extract_pages', label: options.mode === 'next' ? '逐页读取订单' : '逐批读取订单' });
    const initialFrame = extract.frameRef ? readNativeRef(contents, extract.frameRef) : undefined;
    const pagerKey = JSON.stringify([initialFrame?.frameId ?? options.config.selector,
      options.mode === 'infinite_scroll' ? ['scroll', options.selectors.scrollSelector ?? null] : options.selectors.nextSelector]);
    const rememberStop = (page, observedFrame = page.binding.frame) => {
      if (!stoppedPagers.has(contents)) stoppedPagers.set(contents, new Map());
      const stops = stoppedPagers.get(contents);
      const sameDocument = observedFrame?.loaderId === page.binding.frame?.loaderId;
      stops.set(pagerKey, {
        loaderId: observedFrame?.loaderId, revision: page.revision,
        ...(sameDocument ? { url: page.url, signature: page.keys.signature } : {}),
      });
      if (stops.size > 32) stops.delete(stops.keys().next().value);
    };
    let records = new Map();
    const details = {
      tabId: id, orderField: options.orderField, selector: options.config.selector,
      ...(options.mode !== 'next' ? { mode: options.mode } : {}),
      ...(options.selectors.scrollSelector ? { scrollSelector: options.selectors.scrollSelector } : {}),
      ...(extract.frameRef ? { frameRef: extract.frameRef } : {}),
      ...(options.config.rowSelector ? { rowSelector: options.config.rowSelector } : {}),
      pages: [], flips: [], records: [],
    };
    const finish = (status, reason) => {
      details.status = status;
      if (reason) details.reason = reason.slice(0, 320);
      return details;
    };
    const stopped = (error, fallback) => error.code === 'paused_by_user' ? 'paused'
      : error.code === 'pagination_cancelled' ? 'cancelled' : fallback;
    const read = async (binding, useCandidate) => {
      assertRunning();
      const config = useCandidate ? binding.config : { ...binding.config, candidateId: undefined };
      const page = await readPaginationExtract({ tabId: id, frameRef: binding.frameRef }, config, options.selectors,
        { assertScope, requireAct: binding.rediscovered, pagination: true });
      return { ...page, binding };
    };
    const rediscover = binding => {
      assertRunning();
      return rediscoverPageBinding(id, binding, recipe, options.config.fields, assertScope);
    };
    let recipe;
    try {
      let prior;
      let page = await read({ frameRef: extract.frameRef, frame: initialFrame, config: options.config }, true);
      if (!page.page.ready) return finish('not_ready', '当前页尚未就绪');
      if (page.hasMore) return finish('row_limit', `当前订单范围超过 ${options.rowLimit} 条记录，请缩小范围`);
      if (!page.rows.length) return finish('empty', '当前页没有可读取的订单');
      page.keys = pageKeys(page, options.orderField);
      if (!page.keys) return finish('invalid_order_key', '当前页包含缺失或无效的订单号');
      recipe = initialFrame && options.mode === 'next' && page.page.next === 'ready' && options.maxPages > 1
        ? await paginationDiscoverySeed(extract, options.config, { assertScope, pagination: true }) : undefined;

      for (let number = 1; number <= options.maxPages; number += 1) {
        const staged = appendPage(records, page, number, options, prior);
        const info = {
          page: number, url: page.url, marker: page.page.marker, rows: page.rows.length,
          added: staged.size - records.size,
          ...(page.page.scrollTop !== undefined ? { scrollTop: page.page.scrollTop } : {}),
          ...(page.binding.frameRef ? {
            frameRef: page.binding.frameRef, selector: page.binding.config.selector,
            ...(page.binding.config.rowSelector ? { rowSelector: page.binding.config.rowSelector } : {}),
          } : {}),
        };
        details.pages.push(info);
        const projected = [...staged.values()];
        if (Buffer.byteLength(JSON.stringify({ ...details, records: projected }), 'utf8') > MAX_OUTPUT_BYTES - 2000) {
          details.pages.pop();
          return finish('output_limit', '当前页未能完整放入输出，已停止翻页');
        }
        records = staged;
        details.records = projected;

        const previousStop = stoppedPagers.get(contents)?.get(pagerKey);
        if (previousStop && previousStop.revision === page.revision && previousStop.loaderId === page.binding.frame?.loaderId
            && (previousStop.signature === undefined || (previousStop.url === page.url && previousStop.signature === page.keys.signature))) {
          return finish('previous_stop', '当前状态已有一次未确认或无新订单的加载，请先检查页面');
        }

        if (['missing', 'disabled'].includes(page.page.next)) {
          return finish('completed', page.page.next === 'missing' ? '当前没有可见的加载控件' : '加载控件已禁用');
        }
        if (page.page.next === 'end') return finish('completed', '已观察到列表结束或滚动区域已到底');
        if (page.page.next !== 'ready') {
          const reasons = {
            ambiguous: '加载选择器匹配多个可见目标', ambiguous_end: '结束标记匹配多个可见元素',
            invalid_scroll_target: '找不到唯一包含订单表的可滚动区域',
          };
          return finish('next_blocked', reasons[page.page.next] || '加载控件无法安全点击');
        }
        if (number === options.maxPages) return finish('page_limit', '达到本次页数上限');

        const flip = { fromPage: number, input: 'not_dispatched' };
        details.flips.push(flip);
        let observedFrame = page.binding.frame;
        const beforeInput = () => {
          assertRunning();
          if (page.revision !== documentRevision(contents)) throw stopRun('pagination_scope_changed', '加载前页面已导航');
        };
        try {
          beforeInput();
          requestRevealBrowserTab(id);
          const onInput = state => { flip.input = state; };
          const bindingArgs = { tabId: id, frameRef: page.binding.frameRef };
          const beforePress = async () => {
            const current = await readBeforeDeadline(async () => {
              const binding = page.binding.rediscovered ? await rediscover(page.binding) : page.binding;
              return read(binding, true);
            }, performance.now() + options.timeoutMs);
            const keys = current && pageKeys(current, options.orderField);
            if (!keys || keys.signature !== page.keys.signature || current.url !== page.url
                || current.page.marker !== page.page.marker || current.page.schema !== page.page.schema
                || current.binding.config.selector !== page.binding.config.selector
                || current.page.next !== 'ready') throw new Error('点击前表格或页码已变化');
          };
          const anchor = await withAgentInputFlag(contents, () => options.mode === 'infinite_scroll'
            ? triggerPaginationScroll(bindingArgs, page.binding.config, options.selectors, page.scrollToken, { beforeInput, onInput, assertScope })
            : clickNativePagination(contents, id, page.binding.frame, options.selectors.nextSelector, {
              beforeInput, beforePress, onInput, loadMore: options.mode === 'load_more',
            }));
          let binding = page.binding;
          const readNext = async () => {
            const observe = async () => {
              if (binding !== page.binding) binding = await rediscover(binding);
              return read(binding, binding !== page.binding);
            };
            try {
              return await observe();
            } catch (error) {
              if (!anchor || !['browser_ref_stale', 'stale_candidate'].includes(error.code)) throw error;
            }
            assertRunning();
            const renewed = await refreshPaginationFrame(contents, id, anchor, allocateBrowserRef);
            observedFrame = renewed.record;
            binding = { frameRef: renewed.ref, frame: renewed.record };
            try {
              return await observe();
            } catch (error) {
              if (['browser_ref_stale', 'stale_candidate'].includes(error.code)) throw new Error('iframe 文档或订单表仍在变化');
              throw error;
            }
          };
          const confirmation = await confirmNextPage(readNext, page, options, records, assertRunning);
          if (!confirmation.page) {
            flip.outcome = confirmation.status;
            rememberStop(confirmation.stoppedPage ?? page, observedFrame);
            return finish(confirmation.status, confirmation.reason);
          }
          flip.outcome = 'confirmed';
          const accepted = confirmation.page;
          if (accepted.binding === page.binding && page.binding.config.candidateId) {
            accepted.binding = { ...accepted.binding, config: { ...accepted.binding.config, candidateId: undefined } };
          }
          prior = page;
          page = accepted;
        } catch (error) {
          const status = stopped(error, flip.input === 'not_dispatched' ? 'next_blocked' : 'unconfirmed');
          if (flip.input !== 'not_dispatched') rememberStop(page, observedFrame);
          flip.outcome = status;
          return finish(status, error.message || '下一页结果未确认');
        }
      }
    } finally {
      endBrowserActivity(activity);
    }
  });
}

module.exports = { extractBrowserPages };
