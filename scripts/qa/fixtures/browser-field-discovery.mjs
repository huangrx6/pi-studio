import assert from 'node:assert/strict';

export const fieldDiscoveryFrame = `<!doctype html><meta charset="utf-8"><title>Frame order table</title>
  <table id="frame-orders"><caption>框内订单表</caption>
  <thead><tr><th>订单号</th><th>状态</th></tr></thead>
  <tbody><tr><td>FRAME-RECORD</td><td>处理中</td></tr></tbody></table>`;

export function serveFieldDiscoveryFixture(url, response, frameOrigin) {
  if (url !== '/field-discovery') return false;
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><meta charset="utf-8"><title>Discover visible order fields</title>
    <main>
      <section id="active">
        <h2>日常履约</h2>
        <table id="open-orders">
          <caption>待发货订单</caption>
          <thead><tr><th>订单号</th><th>金额</th><th>状态</th><th>状态</th></tr></thead>
          <tbody><tr><td>RECORD-A1</td><td>32.50</td><td>已付款</td><td>待发货</td></tr></tbody>
        </table>
      </section>
      <section><table id="closed-orders" aria-labelledby="archive-title">
        <caption id="archive-title">历史订单</caption>
        <thead><tr><th>Order ID</th><th>结算金额</th><th>最终状态</th></tr></thead>
        <tbody><tr><td>RECORD-B1</td><td>1,005.50</td><td>已发货</td></tr></tbody>
      </table></section>
      <section><h2>库存</h2><table>
        <thead><tr><th>物品</th><th>现有数量</th></tr></thead><tbody><tr><td>RECORD-INVENTORY</td><td>4</td></tr></tbody>
      </table></section>
      <table hidden><caption>不可见订单</caption><thead><tr><th>隐藏列</th></tr></thead></table>
      <div id="support-grid" role="grid" aria-label="售后面板">
        <div role="row"><span role="columnheader" aria-colindex="2">编号</span><span role="columnheader" aria-colindex="4">处理状态</span></div>
        <div role="rowgroup"><div role="row"><span role="gridcell" aria-colindex="2">RECORD-G1</span><span role="gridcell" aria-colindex="4">处理中</span></div></div>
      </div>
      <div id="irregular-grid" role="table" aria-label="非规则表格">
        <div role="row"><span role="columnheader">编号</span><span role="columnheader">渠道</span></div>
        <div role="row"><span role="cell">RECORD-G2</span></div>
      </div>
      <div id="positional-grid" role="grid" aria-label="按位表格">
        <div role="row"><span role="columnheader">编号</span><span role="columnheader">仓库</span></div>
        <div role="row"><span role="gridcell">RECORD-G3</span><span role="gridcell">北仓</span></div>
      </div>
      <iframe title="Discovery iframe" src="${frameOrigin}/discover-fields"></iframe>
      <script>
        window.discoveryEvidence = { mutations: 0, clicks: 0, scroll: 0 };
        new MutationObserver(records => { window.discoveryEvidence.mutations += records.length; })
          .observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
        addEventListener('click', () => window.discoveryEvidence.clicks++, true);
        addEventListener('scroll', () => window.discoveryEvidence.scroll++, true);
      </script>
    </main>`);
  return true;
}

export async function runFieldDiscoveryQa({ visit, getGuestId, runInGuest, tool, setSitePolicy, origin, frameOrigin, result }) {
  const guest = await getGuestId();
  await visit('/field-discovery');
  const discover = options => tool('browser_discover_fields', options);
  const extract = options => tool('browser_extract', options);
  const evidence = () => runInGuest('window.discoveryEvidence');
  const before = await evidence();
  const fields = [
    { name: 'id', labels: ['订单号', 'ｏｒｄｅｒ ＩＤ'] },
    { name: 'amount', type: 'number', labels: ['金额', '结算金额'] },
  ];
  const page = await discover({});
  assert.equal(page.status, 'ambiguous');
  assert.equal(page.matchedTables, 6);
  assert.equal(page.extractArgs, undefined);
  assert.ok(page.candidates.some(candidate => candidate.labels.includes('库存') && candidate.selector.startsWith('body >')));
  assert.deepEqual(page.candidates.find(candidate => candidate.selector === '#open-orders').columns.map(column => column.labels[0]),
    ['订单号', '金额', '状态', '状态']);
  const overlapping = await discover({ selector: 'section, section table' });
  assert.equal(overlapping.status, 'ambiguous');
  assert.equal(overlapping.matchedScopes, 6);
  assert.equal(overlapping.matchedTables, 3);
  assert.equal(overlapping.extractArgs, undefined);
  const absent = await discover({ selector: '#not-on-the-page' });
  assert.equal(absent.status, 'missing');
  assert.deepEqual(absent.candidates, []);
  assert.doesNotMatch(JSON.stringify(page), /RECORD-|不可见订单|隐藏列/);
  const orders = await discover({ tableHint: '订单', fields, limit: 1, columnLimit: 1 });
  assert.equal(orders.status, 'ambiguous');
  assert.equal(orders.matchedTables, 2);
  assert.equal(orders.nextOffset, 1);
  assert.equal(orders.candidates[0].nextColumnOffset, 1);
  assert.equal(orders.extractArgs, undefined);
  const others = await discover({ tableHint: '订单', fields, offset: orders.nextOffset });
  assert.equal(others.status, 'ambiguous');
  assert.equal(others.candidates[0].selector, '#closed-orders');
  assert.equal(others.extractArgs, undefined);
  assert.deepEqual(await evidence(), before);
  result.checks.push('read-only discovery lists visible and unnamed table candidates without returning record values or selecting a table through pagination');

  const active = await discover({ tableHint: '待发货订单', fields: [...fields, { name: 'status', labels: ['状态'] }] });
  assert.equal(active.status, 'ambiguous');
  assert.equal(active.matchedTables, 1);
  assert.equal(active.extractArgs, undefined);
  const [open] = active.candidates;
  assert.deepEqual(open.fieldMatches.at(-1), { name: 'status', status: 'ambiguous', count: 2, columns: [3, 4] });
  const shipping = open.columns.find(column => column.index === 4);
  const deliberate = await extract({ ...open.extractScope, fields: [{ name: 'status', type: 'string', ...shipping.extractField }] });
  assert.equal(deliberate.rows[0].values.status, '待发货');
  assert.deepEqual(deliberate.rows[0].sources.status, [2, 4]);
  const fuzzy = await discover({ tableHint: '待发货订单', fields: [{ name: 'amount', labels: ['金'] }] });
  assert.equal(fuzzy.status, 'incomplete');
  assert.equal(fuzzy.candidates[0].fieldMatches[0].status, 'missing');
  assert.equal(fuzzy.extractArgs, undefined);
  result.checks.push('duplicate labels retain both columns, explicit choice extracts the intended cell, and partial labels do not become a guess');

  const archive = await discover({ tableHint: '历史订单', fields });
  assert.equal(archive.status, 'unique');
  assert.ok(archive.extractArgs.candidateId);
  const closed = await extract(archive.extractArgs);
  assert.deepEqual(closed.rows[0].values, { id: 'RECORD-B1', amount: 1005.5 });
  const grid = await discover({ tableHint: '售后面板', fields: [{ name: 'state', labels: ['处理状态'] }] });
  assert.equal(grid.status, 'unique');
  assert.equal(grid.candidates[0].kind, 'aria-grid');
  assert.equal((await extract(grid.extractArgs)).rows[0].values.state, '处理中');
  await runInGuest("document.querySelector('#support-grid [aria-colindex=\"4\"][role=\"columnheader\"]').textContent = '配送状态';");
  await assert.rejects(extract(grid.extractArgs), /表格候选已失效/);
  const positional = await discover({ tableHint: '按位表格', fields: [{ name: 'warehouse', labels: ['仓库'] }] });
  assert.equal((await extract(positional.extractArgs)).rows[0].values.warehouse, '北仓');
  await runInGuest("document.querySelector('#positional-grid [role=\"gridcell\"]').remove();");
  await assert.rejects(extract(positional.extractArgs), /表格候选已失效/);
  const irregular = await discover({ tableHint: '非规则表格', fields: [{ name: 'id', labels: ['编号'] }] });
  assert.equal(irregular.status, 'incomplete');
  assert.equal(irregular.candidates[0].fieldMatches[0].status, 'unavailable');
  assert.equal(irregular.extractArgs, undefined);
  await runInGuest("document.querySelector('#closed-orders thead th:nth-child(2)').textContent = '改名金额'");
  const changedHeader = await extract(archive.extractArgs);
  assert.equal(changedHeader.rows[0].values.amount, null);
  assert.ok(changedHeader.rows[0].issues.some(issue => issue.reason === 'header_changed'));
  await runInGuest("const old = document.querySelector('#closed-orders'); old.replaceWith(old.cloneNode(true));");
  await assert.rejects(extract(archive.extractArgs), /表格候选已失效/);
  result.checks.push('unique native and indexed ARIA fields hand off to extract, while unstable layouts, changed headers and replaced tables cannot silently reuse the match');

  await setSitePolicy(origin, 'read', 'deny');
  await assert.rejects(discover({}), /拒绝 read/);
  await setSitePolicy(origin, 'read', 'allow');
  const ax = await tool('browser_snapshot', { mode: 'ax' });
  const frameRef = Object.keys(ax.refs).find(ref => ax.refs[ref].role === 'iframe' && ax.refs[ref].frameOrigin === frameOrigin);
  assert.ok(frameRef);
  await assert.rejects(discover({ frameRef }), /要求确认 read/);
  await setSitePolicy(frameOrigin, 'read', 'allow');
  await setSitePolicy(frameOrigin, 'act', 'deny');
  const frame = await discover({ frameRef, fields: [{ name: 'id', labels: ['订单号'] }] });
  assert.equal(frame.status, 'unique');
  assert.equal(frame.source.url, frameOrigin + '/discover-fields');
  assert.equal(frame.extractArgs.frameRef, frameRef);
  assert.equal((await extract(frame.extractArgs)).rows[0].values.id, 'FRAME-RECORD');
  await setSitePolicy(frameOrigin, 'read', 'deny');
  await assert.rejects(discover({ frameRef }), /拒绝 read/);
  await assert.rejects(extract(frame.extractArgs), /拒绝 read/);
  await setSitePolicy(frameOrigin, 'read', 'allow');
  await runInGuest(`new Promise(resolve => {
    const iframe = document.querySelector('iframe');
    iframe.addEventListener('load', resolve, { once: true });
    iframe.src = ${JSON.stringify(frameOrigin + '/discover-fields/next')};
  }).then(() => true)`);
  await assert.rejects(discover({ frameRef }), /编号已失效/);
  assert.equal(await getGuestId(), guest);
  result.checks.push('frame discovery requires read authorization, supports the exact handoff and rejects stale frame references across navigation in the same guest');
}
