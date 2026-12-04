import assert from 'node:assert/strict';

const batches = [
  [['0001', 10], ['0002', 20]],
  [['0002', 99], ['0003', 30]],
  [['0004', 40]],
];

const orderIds = Array.from({ length: 15 }, (_, i) => String(i + 1).padStart(4, '0'));
const rows = entries => entries.map(([id, amount]) => `<tr><td>${id}</td><td>${amount}</td></tr>`).join('');

export function serveOrderBatchesFixture(url, response, frameOrigin) {
  const prefix = '/order-batches/';
  if (!url?.startsWith(prefix)) return false;
  const scenario = url.slice(prefix.length);
  const send = content => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(`<!doctype html><meta charset="utf-8"><title>Order batches</title>${content}`);

  if (scenario === 'embed') {
    send(`<iframe title="Batch orders" style="width:500px;height:410px" src="${frameOrigin}${prefix}scroll-frame"></iframe>
      <script>
        window.batchEvidence = { clicks: 0, scrolls: 0, loads: 0 };
        addEventListener('message', event => {
          if (event.origin === ${JSON.stringify(frameOrigin)} && event.source === document.querySelector('iframe').contentWindow) {
            window.batchEvidence = event.data;
          }
        });
      </script>`);
    return true;
  }

  const virtual = scenario.startsWith('virtual');
  const scroll = scenario.startsWith('scroll');
  const initial = virtual ? orderIds.slice(0, 5).map((id, i) => [id, (i + 1) * 10]) : batches[0];
  const table = `<table id="orders"><caption>订单批次</caption>
    <thead><tr><th>订单号</th><th>金额</th></tr></thead><tbody>${rows(initial)}</tbody></table>`;
  const target = scenario === 'scroll-document' ? table
    : `<div id="scroller" class="scroller">${virtual ? '<div style="height:360px"></div>' : ''}${table}</div>`;
  send(`<style>
      html, .scroller { overflow-anchor: none; }
      .scroller { position: relative; width: 310px; height: ${virtual ? 120 : 160}px; overflow-y: auto; }
      .scroller td { height: ${virtual ? 24 : 100}px; padding: 0; }
      ${virtual ? 'table { position:absolute; top:0; border-collapse:collapse; }' : ''}
      ${scenario === 'scroll-document' ? 'td { height: 800px; }' : ''}
    </style>
    ${target}<p id="end" ${scenario === 'scroll-end' ? '' : 'hidden'}>全部加载完毕</p>
    ${scenario === 'scroll-wrong' ? '<div id="other" class="scroller" style="height:50px"><div style="height:180px"></div></div>' : ''}
    ${scroll || virtual ? '' : `<div style="display:inline-block;position:relative">
      <button type="button" id="more">加载更多</button>
      ${scenario === 'load-covered' ? '<div style="position:absolute;inset:0;background:white">覆盖</div>' : ''}
    </div>`}
    <script>
      const scenario = ${JSON.stringify(scenario)};
      const table = document.querySelector('#orders');
      const scroller = document.querySelector('#scroller');
      const button = document.querySelector('#more');
      const evidence = window.batchEvidence = { clicks: 0, scrolls: 0, loads: 0 };
      if (scenario === 'scroll-replaced') {
        let inFlight = false;
        Object.defineProperty(window, '__piAgentInputInFlight', {
          get: () => inFlight,
          set(value) {
            inFlight = value;
            if (!value || !scroller.isConnected) return;
            const replacement = scroller.cloneNode();
            scroller.replaceWith(replacement);
            replacement.append(table);
            replacement.addEventListener('scroll', () => evidence.scrolls++);
          },
        });
      }
      let index = 0;
      const publish = () => { if (scenario === 'scroll-frame') parent.postMessage(evidence, '*'); };
      function load() {
        evidence.loads += 1;
        publish();
        if (scenario.endsWith('stall')) return;
        table.setAttribute('aria-busy','true');
        if (scenario === 'load-busy') return;
        if (button) button.disabled = true;
        setTimeout(() => {
          const next = ${JSON.stringify(batches.slice(1).map(rows))}[index++];
          table.tBodies[0].insertAdjacentHTML('beforeend', next);
          table.setAttribute('aria-busy','false');
          if (button) button.disabled = index === 2;
          if (index === 2) document.querySelector('#end').hidden = false;
        }, 270);
      }
      button?.addEventListener('click', event => { if (event.isTrusted) evidence.clicks++; load(); });
      if (${scroll}) {
        (scroller || window).addEventListener('scroll', () => {
          evidence.scrolls++;
          const host = scroller || document.scrollingElement;
          if (host.scrollHeight - host.clientHeight - host.scrollTop < 2 && index < 2 && table.getAttribute('aria-busy') !== 'true') load();
          publish();
        });
      }
      if (${virtual}) {
        scroller.addEventListener('scroll', () => {
          evidence.scrolls++;
          const ids = ${JSON.stringify(orderIds)};
          const start = scenario === 'virtual-gap' ? 10 : Math.min(10, Math.floor(scroller.scrollTop / 24));
          table.style.transform = 'translateY(' + start * 24 + 'px)';
          table.tBodies[0].innerHTML = ids.slice(start, start + 5).map((id, i) => '<tr><td>' + id + '</td><td>' + (start + i + 1) * 10 + '</td></tr>').join('');
          if (start === 10 && scenario !== 'virtual-gap') document.querySelector('#end').hidden = false;
        });
      }
    </script>`);
  return true;
}

export async function runOrderBatchesQa({ visit, tool, runInGuest, getGuestId, setSitePolicy, origin, frameOrigin, result }) {
  const guest = await getGuestId();
  const evidence = () => runInGuest('window.batchEvidence');
  const discover = async frameRef => {
    const found = await tool('browser_discover_fields', { frameRef, tableHint: '订单批次', fields: [
      { name: 'id', labels: ['订单号'] }, { name: 'amount', type: 'number', labels: ['金额'] },
    ] });
    assert.equal(found.status, 'unique');
    assert.ok(found.extractArgs.candidateId);
    return found.extractArgs;
  };
  const extractBatches = (extract, options) => tool('browser_extract_pages', {
    extract, orderField: 'id', timeoutMs: 1300, maxPages: 8, endSelector: '#end', ...options,
  });
  const clickMode = { mode: 'load_more', nextSelector: '#more' };
  const scrollMode = { mode: 'infinite_scroll', scrollSelector: '#scroller' };
  const expectedValues = [{ id: '0001', amount: 10 }, { id: '0002', amount: 20 }, { id: '0003', amount: 30 }, { id: '0004', amount: 40 }];

  await visit('/order-batches/load-append');
  const loaded = await extractBatches(await discover(), clickMode);
  assert.equal(loaded.status, 'completed', JSON.stringify(loaded));
  assert.deepEqual(loaded.records.map(row => row.values), expectedValues);
  assert.deepEqual(loaded.pages.map(page => [page.rows, page.added]), [[2, 2], [4, 1], [5, 1]]);
  assert.deepEqual(loaded.records[1].sources.map(source => [source.page, source.at]), [[1, 3], [2, 4]]);
  assert.deepEqual(loaded.records[0].sources.map(source => source.page), [1]);
  assert.deepEqual(await evidence(), { clicks: 2, scrolls: 0, loads: 2 });
  result.checks.push('Load more receives two trusted clicks and preserves first values, literal order IDs, and the provenance of newly appended rows');

  for (const [scenario, options, status, counts] of [
    ['load-stall', clickMode, 'no_new_orders', { clicks: 1, scrolls: 0, loads: 1 }],
    ['load-busy', clickMode, 'unconfirmed', { clicks: 1, scrolls: 0, loads: 1 }],
    ['scroll-stall', scrollMode, 'no_new_orders', { clicks: 0, scrolls: 1, loads: 1 }],
  ]) {
    await visit(`/order-batches/${scenario}`);
    const args = await discover();
    const stopped = await extractBatches(args, options);
    assert.equal(stopped.status, status, JSON.stringify(stopped));
    assert.equal(stopped.pages.length, 1);
    assert.deepEqual(stopped.flips, [{ fromPage: 1, input: 'dispatched', outcome: status }]);
    assert.deepEqual(await evidence(), counts);
    if (scenario !== 'load-busy') {
      assert.equal((await extractBatches(args, options)).status, 'previous_stop');
      assert.deepEqual(await evidence(), counts);
    }
  }
  result.checks.push('Unacknowledged loads and stable rows without a new order stop after one click or scroll, including on a repeat call');

  for (const [scenario, options] of [
    ['scroll-append', scrollMode], ['scroll-document', { mode: 'infinite_scroll' }],
  ]) {
    await visit(`/order-batches/${scenario}`);
    const extracted = await extractBatches(await discover(), options);
    assert.equal(extracted.status, 'completed', JSON.stringify(extracted));
    assert.deepEqual(extracted.records.map(row => row.values), expectedValues);
    assert.ok(extracted.pages[1].scrollTop > 0 && extracted.pages[2].scrollTop > extracted.pages[1].scrollTop);
    assert.deepEqual(extracted.records[3].sources.map(source => source.page), [3]);
    assert.deepEqual(await evidence(), { clicks: 0, scrolls: 2, loads: 2 });
  }
  result.checks.push('Infinite loading scrolls the chosen ancestor or document exactly once per append and records batch URL, position and order source');

  await visit('/order-batches/virtual');
  const virtualized = await extractBatches(await discover(), { ...scrollMode, virtualized: true });
  assert.equal(virtualized.status, 'completed', JSON.stringify(virtualized));
  assert.deepEqual(virtualized.records.map(row => row.values.id), orderIds);
  assert.equal((await evidence()).scrolls, virtualized.flips.length);
  assert.ok(virtualized.records.every(row => row.sources.length === 1));
  await visit('/order-batches/virtual-gap');
  const gapArgs = await discover();
  const gap = await extractBatches(gapArgs, { ...scrollMode, virtualized: true });
  assert.equal(gap.status, 'unconfirmed', JSON.stringify(gap));
  assert.match(gap.reason, /连续重叠/);
  assert.deepEqual(gap.records.map(row => row.values.id), orderIds.slice(0, 5));
  assert.equal((await extractBatches(gapArgs, { ...scrollMode, virtualized: true })).status, 'previous_stop');
  assert.deepEqual(await evidence(), { clicks: 0, scrolls: 1, loads: 0 });
  result.checks.push('Virtualized orders are read through overlapping windows without reusing row positions as IDs, and gaps stop without another scroll');

  for (const [scenario, options, status] of [
    ['scroll-wrong', { ...scrollMode, scrollSelector: '#other' }, 'next_blocked'],
    ['scroll-wrong', { ...scrollMode, scrollSelector: '.scroller' }, 'next_blocked'],
    ['scroll-replaced', scrollMode, 'next_blocked'],
    ['scroll-end', scrollMode, 'completed'], ['load-covered', clickMode, 'next_blocked'],
  ]) {
    await visit(`/order-batches/${scenario}`);
    assert.equal((await extractBatches(await discover(), options)).status, status);
    assert.deepEqual(await evidence(), { clicks: 0, scrolls: 0, loads: 0 });
  }
  result.checks.push('An unrelated, ambiguous, or replaced scroller, an explicit end marker, and an obscured control dispatch zero inputs');

  await visit('/order-batches/embed');
  await setSitePolicy(origin, 'read', 'allow');
  await setSitePolicy(origin, 'act', 'allow');
  await setSitePolicy(frameOrigin, 'read', 'allow');
  await setSitePolicy(frameOrigin, 'act', 'deny');
  const snapshot = await tool('browser_snapshot', { mode: 'ax' });
  const frameRef = Object.keys(snapshot.refs).find(ref => snapshot.refs[ref].role === 'iframe' && snapshot.refs[ref].frameOrigin === frameOrigin);
  assert.ok(frameRef);
  const extract = await discover(frameRef);
  const denied = await extractBatches(extract, scrollMode);
  assert.equal(denied.status, 'next_blocked', JSON.stringify(denied));
  assert.match(denied.reason, /拒绝 act/);
  assert.deepEqual(await evidence(), { clicks: 0, scrolls: 0, loads: 0 });
  await setSitePolicy(frameOrigin, 'act', 'allow');
  const frame = await extractBatches(extract, scrollMode);
  assert.equal(frame.status, 'completed', JSON.stringify(frame));
  assert.deepEqual(frame.records.map(row => row.values), expectedValues);
  assert.ok(frame.pages.every(page => page.frameRef === frameRef && page.url === frameOrigin + '/order-batches/scroll-frame'));
  assert.deepEqual(await evidence(), { clicks: 0, scrolls: 2, loads: 2 });
  assert.equal(await getGuestId(), guest);
  result.checks.push('Cross-origin iframe scrolls require the frame’s act authorization and preserve the original guest and frame sources');
  result.orderBatches = { loaded, virtualized, frame, guest };
}
