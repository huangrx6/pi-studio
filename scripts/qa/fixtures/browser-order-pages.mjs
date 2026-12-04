import assert from 'node:assert/strict';

const records = [
  [['0001', 10], ['0002', 20]],
  [['0002', 999], ['0003', 30]],
  [['0004', 40]],
];

function table(rows, { id = 'orders', reordered = false, ambiguous = false } = {}) {
  const headers = reordered ? ['金额', ambiguous ? '金额' : '单据号'] : ['订单号', '金额'];
  return `<table id="${id}"><caption>订单明细</caption>
    <thead><tr>${headers.map(label => `<th>${label}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(values => `<tr>${(reordered ? values.toReversed() : values).map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export function serveOrderPagesFixture(url, response, frameOrigin) {
  const prefix = '/order-pages/';
  if (!url?.startsWith(prefix)) return false;
  const scenario = url.slice(prefix.length);
  const send = body => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(`<!doctype html><meta charset="utf-8"><title>Order pages</title>${body}`);
  if (scenario === 'embed' || scenario.startsWith('embed-navigation/')) {
    const route = scenario.split('/')[1];
    const fixture = scenario === 'embed' ? 'frame' : `frame-route/${route}/1`;
    send(`<iframe title="Frame orders" style="width:450px;height:300px" src="${frameOrigin}${prefix}${fixture}"></iframe>
      <script>
        window.orderClicks = [];
        addEventListener('message', e => {
          if (e.origin !== ${JSON.stringify(frameOrigin)} || e.source !== document.querySelector('iframe').contentWindow) return;
          orderClicks.push(e.data);
          if (${JSON.stringify(route)} === 'replace') {
            const old = document.querySelector('iframe');
            const replacement = old.cloneNode();
            replacement.src = ${JSON.stringify(`${frameOrigin}${prefix}frame-route/replace/2`)};
            old.replaceWith(replacement);
          }
        });
      </script>`);
    return true;
  }
  if (scenario.startsWith('route/')) {
    const page = Number(scenario.at(-1));
    const next = page === 1 ? '<a id="next" href="/order-pages/route/2">下一页</a>' : '<button id="next" disabled>下一页</button>';
    send(`${table(records[page - 1])}<p id="marker">第 ${page} 页</p>${next}`);
    return true;
  }
  if (scenario.startsWith('frame-route/')) {
    const [, route, number] = scenario.split('/');
    const page = Number(number);
    if (route === 'redirect' && page === 2) {
      response.writeHead(302, { Location: `${frameOrigin}${prefix}frame-route/redirected/2` }).end();
      return true;
    }
    const nextUrl = `${route === 'cross' ? frameOrigin : ''}${prefix}frame-route/${route}/${page + 1}`;
    const next = page === 3 ? '<button id="next" disabled>下一页</button>'
      : route === 'replace' && page === 1 ? '<button id="next" type="button" onclick="parent.postMessage([this.id,event.isTrusted],\'*\')">下一页</button>'
        : `<a id="next" href="${nextUrl}">下一页</a>`;
    const rows = (route === 'duplicate' && page === 2) ? records[0] : records[page - 1];
    const marker = route === 'idle-marker' ? 1 : page;
    send(`${table(rows, { id: page === 1 ? 'orders' : 'replacement-orders', reordered: page > 1, ambiguous: route === 'ambiguous-fields' && page === 2 })}
      ${route === 'ambiguous-tables' && page === 2 ? table(rows, { id: 'decoy' }) : ''}
      <p id="marker">第 ${marker} 页</p>${next}`);
    return true;
  }
  const pages = scenario === 'cycle' ? [...records.slice(0, 2), records[0]] : records;
  const next = scenario === 'foreign'
    ? `<a id="next" href="${frameOrigin}${prefix}frame">下一页</a>`
    : '<button id="next" type="button">下一页</button>';
  send(`${table(scenario === 'missing-id' ? [['', 10]] : records[0])}<p id="marker">第 1 页</p>
    <div style="display:inline-block;position:relative">${next}
    ${scenario === 'ambiguous' ? '<button id="other-next">下一页</button>' : ''}
    ${scenario === 'covered' ? '<div style="position:absolute;inset:0;background:white">浮层</div>' : ''}</div>
    <script>
      window.orderClicks = [];
      const scenario = ${JSON.stringify(scenario)};
      const templates = ${JSON.stringify(pages.map(table))};
      let index = 0;
      document.addEventListener('click', e => {
        orderClicks.push([e.target.id, e.isTrusted]);
        if (scenario === 'frame') parent.postMessage([e.target.id, e.isTrusted], '*');
      }, true);
      const next = document.querySelector('#next');
      next.addEventListener('click', () => {
        if (scenario === 'idle') return;
        index++;
        if (scenario !== 'missing-marker') document.querySelector('#marker').textContent = '第 ' + (index + 1) + ' 页';
        if (scenario === 'same') return;
        setTimeout(() => {
          document.querySelector('#orders').outerHTML = templates[index];
          if (index === templates.length - 1) next.disabled = true;
        }, index === 1 ? 360 : 30);
      });
    </script>`);
  return true;
}

export async function runOrderPagesQa({ visit, getGuestId, runInGuest, tool, setSitePolicy, origin, frameOrigin, sameProcessOrigin, result }) {
  const guest = await getGuestId();
  const active = () => runInGuest('window.orderClicks');
  const discover = async options => {
    const found = await tool('browser_discover_fields', { tableHint: '订单明细', fields: [
      { name: 'id', labels: ['订单号', '单据号'] }, { name: 'amount', type: 'number', labels: ['金额'] },
    ], ...options });
    assert.equal(found.status, 'unique');
    assert.ok(found.extractArgs.candidateId);
    return found.extractArgs;
  };
  const extractPages = (extract, options) => tool('browser_extract_pages', {
    extract, orderField: 'id', nextSelector: '#next', markerSelector: '#marker', timeoutMs: 1700, ...options,
  });
  const clicked = Array.from({ length: 2 }, () => ['next', true]);

  await visit('/order-pages/async');
  const args = await discover();
  const success = await extractPages(args);
  assert.equal(success.status, 'completed', JSON.stringify(success));
  assert.deepEqual(success.pages.map(page => [page.page, page.marker, page.rows, page.added]), [[1, '第 1 页', 2, 2], [2, '第 2 页', 2, 1], [3, '第 3 页', 1, 1]]);
  assert.deepEqual(success.records.map(record => record.values), [
    { id: '0001', amount: 10 }, { id: '0002', amount: 20 }, { id: '0003', amount: 30 }, { id: '0004', amount: 40 },
  ]);
  assert.deepEqual(success.records[1].sources, [{ page: 1, at: 3, fields: { id: [3, 1], amount: [3, 2] } }, { page: 2, at: 2, fields: { id: [2, 1], amount: [2, 2] } }]);
  assert.deepEqual(success.flips.map(flip => [flip.input, flip.outcome]), [['dispatched', 'confirmed'], ['dispatched', 'confirmed']]);
  assert.deepEqual(await active(), clicked);
  await assert.rejects(extractPages(args), /表格候选已失效/);
  result.checks.push('Discovery handoff reads 3 SPA pages, waits through a leading marker update and replaced tables, deduplicates literal order numbers with provenance, and stops at disabled Next');

  for (const [scenario, status, pages, clicks] of [
    ['idle', 'unconfirmed', 1, 1], ['missing-marker', 'unconfirmed', 1, 1],
    ['same', 'duplicate_page', 1, 1], ['cycle', 'duplicate_page', 2, 2],
  ]) {
    await visit(`/order-pages/${scenario}`);
    const run = await extractPages(await discover());
    assert.equal(run.status, status, JSON.stringify({ scenario, run }));
    assert.equal(run.pages.length, pages);
    assert.deepEqual(await active(), clicked.slice(0, clicks));
    if (scenario !== 'missing-marker') {
      const repeat = await extractPages(await discover());
      assert.equal(repeat.status, 'previous_stop', JSON.stringify({ scenario, repeat }));
      assert.deepEqual(repeat.flips, []);
      assert.deepEqual(await active(), clicked.slice(0, clicks));
    }
  }
  result.checks.push('An unchanged page, a missing advance marker, repeated rows, and a page cycle stop at the observed click count. A fresh tool call cannot click an unchanged stopped page again');

  await visit('/order-pages/route/1');
  const navigated = await extractPages(await discover(), { markerSelector: undefined });
  assert.equal(navigated.status, 'completed', JSON.stringify(navigated));
  assert.deepEqual(navigated.pages.map(page => page.url), [origin + '/order-pages/route/1', origin + '/order-pages/route/2']);
  assert.deepEqual(navigated.records[1].sources.map(source => source.page), [1, 2]);
  assert.equal(result.requests.filter(url => url === '/order-pages/route/2').length, 1);
  assert.equal(await getGuestId(), guest);
  result.checks.push('A same-origin native Next link confirms a real navigation once and retains both source URLs in the original guest');

  for (const [scenario, status, options] of [
    ['ambiguous', 'next_blocked', { nextSelector: '#next,#other-next' }], ['covered', 'next_blocked'],
    ['foreign', 'next_blocked'], ['missing-id', 'invalid_order_key'], ['async', 'page_limit', { maxPages: 1 }],
  ]) {
    await visit(`/order-pages/${scenario}`);
    const run = await extractPages(await discover(), options);
    assert.equal(run.status, status, JSON.stringify({ scenario, run }));
    assert.deepEqual(await active(), []);
  }
  result.checks.push('Ambiguous and covered controls, a cross-origin Next link, a missing order key, and a page budget boundary never dispatch a click');

  await visit('/order-pages/embed');
  await setSitePolicy(origin, 'read', 'allow');
  await setSitePolicy(origin, 'act', 'allow');
  await setSitePolicy(frameOrigin, 'read', 'allow');
  await setSitePolicy(frameOrigin, 'act', 'deny');
  const ax = await tool('browser_snapshot', { mode: 'ax' });
  const frameRef = Object.keys(ax.refs).find(ref => ax.refs[ref].role === 'iframe' && ax.refs[ref].frameOrigin === frameOrigin);
  assert.ok(frameRef, JSON.stringify(ax.refs));
  const inFrame = await discover({ frameRef });
  const denied = await extractPages(inFrame);
  assert.equal(denied.status, 'next_blocked', JSON.stringify(denied));
  assert.deepEqual(await active(), []);
  await setSitePolicy(frameOrigin, 'act', 'allow');
  const allowed = await extractPages(inFrame);
  assert.equal(allowed.status, 'completed', JSON.stringify(allowed));
  assert.deepEqual(allowed.pages.map(page => page.url), Array(3).fill(frameOrigin + '/order-pages/frame'));
  assert.deepEqual(await active(), clicked);
  assert.equal(await getGuestId(), guest);
  result.checks.push('A cross-origin iframe uses its own read and act policies, and SPA paging stays in the original guest');

  const visitFrameRoute = async route => {
    await visit(`/order-pages/embed-navigation/${route}`);
    const snapshot = await tool('browser_snapshot', { mode: 'ax' });
    const frameRef = Object.keys(snapshot.refs).find(ref => snapshot.refs[ref].role === 'iframe' && snapshot.refs[ref].frameOrigin === frameOrigin);
    assert.ok(frameRef);
    return discover({ frameRef });
  };
  const requestsFor = (route, n) => result.frameRequests.filter(({ url }) => url === `/order-pages/frame-route/${route}/${n}`);
  const navScope = await visitFrameRoute('same');
  const frameNavigated = await extractPages(navScope);
  assert.equal(frameNavigated.status, 'completed', JSON.stringify(frameNavigated));
  assert.deepEqual(frameNavigated.pages.map(page => page.selector), ['#orders', '#replacement-orders', '#replacement-orders']);
  assert.equal(new Set(frameNavigated.pages.map(page => page.frameRef)).size, 3);
  assert.deepEqual(frameNavigated.records.map(row => row.values), success.records.map(row => row.values));
  assert.deepEqual(frameNavigated.records[1].sources[1], { page: 2, at: 2, fields: { id: [2, 2], amount: [2, 1] } });
  assert.equal(requestsFor('same', 2).length, 1);
  assert.equal(requestsFor('same', 3).length, 1);
  await assert.rejects(extractPages(navScope), /编号已失效/);
  result.checks.push('Full iframe navigation renews the frame reference and discovers renamed tables, an exact header alias and moved columns on each new document');

  await setSitePolicy(sameProcessOrigin, 'read', 'deny');
  await setSitePolicy(sameProcessOrigin, 'act', 'allow');
  const crossScope = await visitFrameRoute('cross');
  const crossReadDenied = await extractPages(crossScope);
  assert.equal(crossReadDenied.status, 'next_blocked', JSON.stringify(crossReadDenied));
  assert.match(crossReadDenied.reason, /拒绝 read/);
  assert.equal(requestsFor('cross', 2).length, 0);
  await setSitePolicy(sameProcessOrigin, 'read', 'allow');
  await setSitePolicy(sameProcessOrigin, 'act', 'deny');
  const crossActDenied = await extractPages(crossScope);
  assert.equal(crossActDenied.status, 'next_blocked', JSON.stringify(crossActDenied));
  assert.match(crossActDenied.reason, /拒绝 act/);
  assert.equal(requestsFor('cross', 2).length, 0);
  await setSitePolicy(sameProcessOrigin, 'act', 'allow');
  const crossAllowed = await extractPages(crossScope, { timeoutMs: 3200 });
  assert.equal(crossAllowed.status, 'completed', JSON.stringify(crossAllowed));
  assert.deepEqual(crossAllowed.pages.map(page => new URL(page.url).origin), [frameOrigin, sameProcessOrigin, sameProcessOrigin]);
  assert.equal(requestsFor('cross', 2).length, 1);
  assert.equal(requestsFor('cross', 3).length, 1);
  result.checks.push('A known cross-origin destination requires its own read and act authorization before input, and approved pagination follows the same iframe across a renderer swap');

  for (const action of ['read', 'act']) {
    await setSitePolicy(sameProcessOrigin, action, 'deny');
    const count = requestsFor('redirect', 2).length;
    const redirected = await extractPages(await visitFrameRoute('redirect'));
    assert.equal(redirected.status, 'unconfirmed', JSON.stringify(redirected));
    assert.match(redirected.reason, new RegExp(`拒绝 ${action}`));
    assert.equal(redirected.pages.length, 1);
    assert.deepEqual(redirected.flips, [{ fromPage: 1, input: 'dispatched', outcome: 'unconfirmed' }]);
    assert.equal(requestsFor('redirect', 2).length, count + 1);
    assert.equal(requestsFor('redirected', 3).length, 0);
    await setSitePolicy(sameProcessOrigin, action, 'allow');
  }
  result.checks.push('A redirected frame destination is reauthorized before discovery and reading, and denial leaves the first page with only one dispatched click');

  for (const [route, status] of [
    ['ambiguous-tables', 'unconfirmed'], ['ambiguous-fields', 'unconfirmed'], ['idle-marker', 'unconfirmed'],
    ['duplicate', 'duplicate_page'], ['replace', 'unconfirmed'],
  ]) {
    const run = await extractPages(await visitFrameRoute(route));
    assert.equal(run.status, status, JSON.stringify({ route, run }));
    assert.equal(run.pages.length, 1);
    assert.equal(run.flips.length, 1);
    assert.equal(run.flips[0].input, 'dispatched');
    assert.equal(requestsFor(route, 2).length, 1);
    assert.equal(requestsFor(route, 3).length, 0);
    if (route.startsWith('ambiguous')) assert.match(run.reason, /匹配不唯一/);
    if (route === 'ambiguous-tables') {
      const frameSnapshot = await tool('browser_snapshot', { mode: 'ax' });
      const frameRef = Object.keys(frameSnapshot.refs).find(ref => frameSnapshot.refs[ref].role === 'iframe');
      const explicit = await discover({ frameRef, selector: '#replacement-orders' });
      const repeat = await extractPages(explicit);
      assert.equal(repeat.status, 'previous_stop', JSON.stringify(repeat));
      assert.deepEqual(repeat.flips, []);
      assert.equal(requestsFor(route, 3).length, 0);
    }
  }
  assert.equal(await getGuestId(), guest);
  result.checks.push('Ambiguous tables and columns, missing advance evidence, duplicate orders and a replacement iframe all stop without a second click');
  result.orderPages = { success, navigated, denied, allowed, frameNavigated, crossAllowed, guest };
}
