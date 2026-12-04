import assert from 'node:assert/strict';

const headers = ['订单编号', '金额', '状态', '仓库', '渠道', '货品', '买家', '配送', '参考', '备注', '处理记录'];
const extraCells = [
  'East region warehouse / insured replenishment stock',
  'Marketplace fulfillment / merchant purchase desk',
  'Special edition parts / packaging sleeve included',
  'Sample account for repeatable browser QA fixture',
  'Consolidated ground parcel / proof of delivery',
  'Fulfillment reference issued by warehouse system',
  'Please verify packaging label and delivery address',
  'Order record imported from the sample settlement ledger',
];
const fields = [
  { name: 'id', type: 'string', column: '订单编号' },
  { name: 'amount', type: 'number', column: '金额' },
  { name: 'status', type: 'string', column: '状态', enum: ['已付款', '已发货'], required: false },
];
const rowSelectors = ['.id', '.amount', '.status'];
const selectorFields = fields.map(({ column, ...field }, index) => ({ ...field, selector: rowSelectors[index] }));

function order(index) {
  return { id: `QA-${1000 + index}`, amount: (12300 + index * 37) / 100, status: index % 7 ? (index % 2 ? '已付款' : '已发货') : null };
}

function orderTable(id, start, count, wide = true) {
  const rows = Array.from({ length: count }, (_, index) => {
    const { id, amount, status } = order(start + index);
    return `<tr><td class="id">${id}</td><td class="amount">${amount.toFixed(2)}</td><td class="status">${status ?? ''}</td>
      ${wide ? extraCells.map(value => `<td>${value}</td>`).join('') : ''}</tr>`;
  }).join('');
  const columns = wide ? headers : headers.slice(0, fields.length);
  return `<table id="${id}"><thead><tr>${columns.map(value => `<th>${value}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`;
}

export function serveBrowserExtractFixture(url, response, frameOrigin) {
  if (!['/extract-fixture', '/extract-benchmark'].includes(url)) return false;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (url === '/extract-benchmark') {
    response.end(`<!doctype html><meta charset="utf-8"><title>Order extraction benchmark</title>
      ${orderTable('small-orders', 0, 8)}
      ${orderTable('narrow-orders', 0, 8, false)}
      <main id="orders">${[0, 1, 2].map(region => orderTable(`region-${region}`, region * 15, 15)).join('')}</main>`);
    return true;
  }
  response.end(`<!doctype html><meta charset="utf-8"><title>Order extraction contract</title>
    <table id="merged">
      <thead><tr><th rowspan="2">订单编号</th><th colspan="2">财务</th><th rowspan="2">确认</th><th rowspan="2">隐列</th></tr>
      <tr><th>金额</th><th>状态</th></tr></thead>
      <tbody><tr><td rowspan="2">A-1</td><td>1,234.50</td><td>已付款</td><td>是</td><td hidden>HIDDEN-CELL</td></tr>
      <tr><td>¥12</td><td>未知状态</td><td>否</td><td hidden>HIDDEN-CELL</td></tr>
      <tr hidden><td>HIDDEN-ROW</td><td>1</td><td>已发货</td><td>是</td><td>HIDDEN-CELL</td></tr>
      <tr><td>A-2</td><td>10</td><td></td><td>maybe</td><td hidden>HIDDEN-CELL</td></tr></tbody>
    </table>
    <table id="duplicates"><thead><tr><th>状态</th><th>状态</th></tr></thead><tbody><tr><td>已付款</td><td>已发货</td></tr></tbody></table>
    <section id="cards">
      <article><b class="id">CARD-1</b><span class="status">已付款</span><span hidden class="status">HIDDEN-STATUS</span>
        <input class="password" type="password" value="SECRET-FIXTURE-VALUE"></article>
      <article><b class="id">CARD-2</b><span class="status">已发货</span><span class="status">已付款</span></article>
    </section>
    <p id="overlong">${'字'.repeat(257)}</p>
    <section id="large-cards">${Array.from({ length: 30 }, () => `<article><span class="item">${'字'.repeat(240)}</span></article>`).join('')}</section>
    <iframe title="Extract iframe" src="${frameOrigin}/cross"></iframe>
    <script>
      window.extractEvidence = { mutations: 0, input: 0, scroll: 0 };
      new MutationObserver(records => { window.extractEvidence.mutations += records.length; })
        .observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
      for (const name of ['input', 'scroll']) addEventListener(name, () => window.extractEvidence[name]++, true);
    </script>`);
  return true;
}

function textFrom(toolResult) {
  assert.ok(toolResult.output.every(part => part.type === 'text'));
  return toolResult.output.map(part => part.text).join('\n');
}

function parseSnapshot(text) {
  return text.split('\n').filter(line => /^\| QA-\d+ /.test(line)).map(line => {
    const [id, rawAmount, status] = line.split('|').slice(1, 4).map(value => value.trim());
    return { id, amount: Number(rawAmount), status: status || null };
  });
}

export async function runBrowserExtractQa({ iterations, visit, getGuestId, runInGuest, execute, tool, setSitePolicy, frameOrigin, result }) {
  const guestId = await getGuestId();
  await visit('/extract-fixture');
  const extract = options => tool('browser_extract', options);
  const watched = () => runInGuest('window.extractEvidence');
  const frameFields = [{ name: 'status', type: 'string', selector: '#status' }];
  const locked = await tool('browser_snapshot', { mode: 'ax' });
  const frameRef = Object.keys(locked.refs).find(ref => locked.refs[ref].role === 'iframe' && locked.refs[ref].frameOrigin === frameOrigin);
  assert.ok(frameRef);
  // Snapshot may stamp refs. Start counting after that setup and inspect before
  // extracting from a frame changes permissions.
  const before = await watched();
  const mergedFields = [...fields, { name: 'confirmed', type: 'boolean', column: '确认' }, { name: 'hidden', type: 'string', column: '隐列' }];
  const first = await extract({ selector: '#merged', fields: mergedFields, limit: 1 });
  assert.equal(first.nextOffset, 1);
  assert.equal(first.source.coordinates, 'table-1-based');
  assert.deepEqual(first.rows[0].values, { id: 'A-1', amount: 1234.5, status: '已付款', confirmed: true, hidden: null });
  assert.deepEqual(first.rows[0].sources.amount, [3, 2]);
  const rest = await extract({ selector: '#merged', fields: mergedFields, offset: first.nextOffset });
  assert.equal(rest.nextOffset, null);
  assert.equal(rest.rows.length, 2);
  assert.deepEqual(rest.rows[0].sources.id, [3, 1]);
  assert.deepEqual(rest.rows[0].sources.amount, [4, 1]);
  assert.deepEqual(rest.rows[0].issues, [
    { field: 'amount', reason: 'invalid_type', required: true },
    { field: 'status', reason: 'not_in_enum', required: false },
    { field: 'hidden', reason: 'missing', required: true },
  ]);
  assert.equal(rest.rows[0].values.confirmed, false);
  assert.equal(rest.rows[1].values.status, null);
  assert.equal(rest.rows[1].values.confirmed, null);
  assert.doesNotMatch(JSON.stringify([first, rest]), /HIDDEN/);
  const dup = await extract({ selector: '#duplicates', fields: [fields[2]] });
  assert.deepEqual(dup.rows[0].issues, [{ field: 'status', reason: 'ambiguous', required: false }]);
  result.checks.push('native tables preserve column and merged-cell provenance, pagination, visibility, and typed field failures');

  const cardFields = [selectorFields[0], selectorFields[2], { name: 'password', type: 'string', selector: '.password', required: false }];
  const cards = await extract({ selector: '#cards', rowSelector: 'article', fields: cardFields });
  assert.equal(cards.rows[0].at, ':scope > :nth-child(1)');
  assert.equal(cards.rows[0].sources.status, ':scope > :nth-child(2)');
  assert.equal(cards.rows[0].values.status, '已付款');
  assert.deepEqual(cards.rows[1].issues, [
    { field: 'status', reason: 'ambiguous', required: false },
    { field: 'password', reason: 'missing', required: false },
  ]);
  assert.doesNotMatch(JSON.stringify(cards), /SECRET-FIXTURE|HIDDEN/);
  const overlong = await extract({ selector: '#overlong', fields: [{ name: 'whole', type: 'string', selector: ':scope' }] });
  assert.equal(overlong.rows[0].values.whole, null);
  assert.equal(overlong.rows[0].sources.whole, ':scope');
  assert.deepEqual(overlong.rows[0].issues, [{ field: 'whole', reason: 'too_long', required: true }]);
  await assert.rejects(extract({ selector: '.id', fields: cardFields }), /范围匹配多个/);
  await assert.rejects(extract({ selector: '#cards', rowSelector: 'article:first-child', fields: [{ ...cardFields[0], selector: '[' }] }), /选择器无效/);
  const largeFields = Array.from({ length: 4 }, (_, index) => ({ name: `value${index}`, type: 'string', selector: '.item' }));
  const bounded = await execute('browser_extract', { selector: '#large-cards', rowSelector: 'article', fields: largeFields, limit: 30 });
  assert.ok(Buffer.byteLength(textFrom(bounded)) <= 20_000);
  assert.equal(JSON.parse(textFrom(bounded)).rows.length, bounded.details.rows.length);
  assert.ok(bounded.details.nextOffset > 0 && bounded.details.nextOffset < 30);
  assert.deepEqual(await watched(), before);
  result.checks.push('row selectors report local source paths and field issues; extraction does not read input values, mutate DOM or scroll, and paginates whole records');

  await assert.rejects(extract({ frameRef, fields: frameFields }), /要求确认 read/);
  await setSitePolicy(frameOrigin, 'read', 'allow');
  await setSitePolicy(frameOrigin, 'act', 'deny');
  const child = await extract({ frameRef, fields: frameFields });
  assert.equal(child.source.url, frameOrigin + '/cross');
  assert.equal(child.source.frameRef, frameRef);
  assert.match(child.rows[0].values.status, /private text/);
  await setSitePolicy(frameOrigin, 'read', 'deny');
  await assert.rejects(extract({ frameRef, fields: frameFields }), /拒绝 read/);
  await setSitePolicy(frameOrigin, 'read', 'allow');
  await runInGuest(`new Promise(resolve => {
    const frame = document.querySelector('iframe');
    frame.addEventListener('load', resolve, { once: true });
    frame.src = ${JSON.stringify(frameOrigin + '/cross/next')};
  }).then(() => true)`);
  await assert.rejects(extract({ frameRef, fields: frameFields }), /编号已失效/);
  result.checks.push('cross-origin extraction requires live frame read permission, works without act permission and rejects refs after navigation');

  await visit('/extract-benchmark');
  const wideDefault = await execute('browser_snapshot', { mode: 'text', selector: '#orders' });
  const wideDefaultComplete = parseSnapshot(textFrom(wideDefault)).filter((actual, index) => {
    const expected = order(index);
    return actual.id === expected.id && actual.amount === expected.amount && actual.status === expected.status;
  }).length;
  assert.equal(wideDefault.details.truncated, true);
  assert.ok(wideDefaultComplete < 45);

  const profiles = [
    { name: 'small', count: 8, baseline: ['#small-orders'], args: { selector: '#small-orders', fields } },
    { name: 'narrow', count: 8, baseline: ['#narrow-orders'], args: { selector: '#narrow-orders', fields } },
    { name: 'wide_default_budget', count: 45, baseline: ['#region-0', '#region-1', '#region-2'],
      args: { selector: '#orders', rowSelector: 'tbody > tr', fields: selectorFields, limit: 50 } },
    { name: 'wide_expanded_budget', count: 45, baseline: ['#orders'], maxChars: 40_000,
      args: { selector: '#orders', rowSelector: 'tbody > tr', fields: selectorFields, limit: 50 } },
  ];
  const samples = [];
  for (let round = 1; round <= iterations; round += 1) {
    for (const { name, count, baseline, maxChars, args } of profiles) {
      const expected = Array.from({ length: count }, (_, index) => order(index));
      const snapshotRecords = [];
      let snapshotBytes = 0;
      for (const selector of baseline) {
        const argv = maxChars ? { mode: 'text', selector, maxChars } : { mode: 'text', selector };
        const snapshot = await execute('browser_snapshot', argv);
        assert.equal(snapshot.isError, false);
        assert.equal(snapshot.details.truncated, false);
        const output = textFrom(snapshot);
        snapshotBytes += Buffer.byteLength(output, 'utf8');
        snapshotRecords.push(...parseSnapshot(output));
      }
      assert.deepEqual(snapshotRecords, expected);
      const extracted = await execute('browser_extract', args);
      assert.equal(extracted.isError, false);
      assert.equal(extracted.details.nextOffset, null);
      const output = textFrom(extracted);
      const compact = JSON.parse(output);
      assert.deepEqual(extracted.details.rows.map(row => row.values), expected);
      assert.deepEqual(compact.rows.map(row => Object.fromEntries(compact.fields.map((key, i) => [key, row.values[i]]))), expected);
      assert.ok(compact.rows.every(row => row.from[0] !== null && row.from[1] !== null));
      samples.push({ round, scenario: name, rows: count, snapshotCalls: baseline.length, extractCalls: 1,
        snapshotBytes, extractBytes: Buffer.byteLength(output, 'utf8') });
    }
  }
  assert.equal(await getGuestId(), guestId);
  result.benchmark = {
    iterations, wideDefaultComplete, samples,
    scenarios: Object.fromEntries(profiles.map(({ name }) => {
      const filtered = samples.filter(sample => sample.scenario === name);
      const { rows, snapshotCalls, extractCalls } = filtered[0];
      const median = key => filtered.map(sample => sample[key]).sort((a, b) => a - b)[Math.ceil(filtered.length / 2) - 1];
      const snapshotBytes = median('snapshotBytes');
      const extractBytes = median('extractBytes');
      return [name, { rows, snapshotCalls, extractCalls, snapshotBytes, extractBytes,
        byteReductionPercent: Math.round((snapshotBytes - extractBytes) / snapshotBytes * 1000) / 10 }];
    })),
  };
  result.checks.push('snapshot and extraction paths return the same requested facts for all benchmark profiles in one isolated guest');
}
