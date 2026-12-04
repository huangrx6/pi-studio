import assert from 'node:assert/strict';

export const frameForm = `
  <form id="order">
    <label>Customer <input id="customer" required></label>
    <label>Comment <textarea id="comment"></textarea></label>
    <label>Shipping <select id="shipping"><option value="">Standard</option><option value="express">Express</option></select></label>
    <label>Extras <select id="extras" multiple>
      <option value="gift">Gift</option><option value="tracking">Tracking</option>
    </select></label>
    <button id="commit">Place order</button>
  </form>
  <p id="receipt" role="status">Ready</p>
  <script>
    const evidence = window.frameActionEvidence = { submissions: 0, inputs: 0, changes: 0, keys: [] };
    document.addEventListener('input', () => evidence.inputs++);
    document.addEventListener('change', () => evidence.changes++);
    document.addEventListener('keydown', event => evidence.keys.push([event.target.id, event.key, event.isTrusted]));
    document.querySelector('#order').addEventListener('submit', event => {
      event.preventDefault();
      evidence.submissions++;
      parent.postMessage('frame-submit-decoy', '*');
      const customer = document.querySelector('#customer').value;
      document.querySelector('#receipt').textContent = 'Waiting for approval';
      if (customer === 'approve') setTimeout(() => { document.querySelector('#receipt').textContent = 'Approved order'; }, 55);
      if (customer === 'replace') setTimeout(() => { location.assign('/cross/next'); }, 55);
    });
    if (location.pathname.endsWith('/next')) document.querySelector('#receipt').textContent = 'Replacement approved';
  </script>`;

export const frameNames = { customer: 'Customer', comment: 'Comment', shipping: 'Shipping', extras: 'Extras' };

export async function verifyFrameActions({ tool, refs, sameRefs, inspect, policy, runInGuest, checks }) {
  const { customer, comment, shipping, extras } = refs;
  const type = (ref, text, options) => tool('browser_type', { ref, text, snapshot: false, ...options });
  const select = (ref, ...values) => tool('browser_select', { ref, values, snapshot: false });
  const press = (ref, key) => tool('browser_press', { ref, key, snapshot: false });
  const batch = (steps, options) => tool('browser_batch', { steps, snapshot: false, ...options });
  const start = await inspect();

  await policy('act', 'deny');
  await assert.rejects(type(customer, 'denied'), /拒绝 act/);
  await assert.rejects(select(shipping, 'Express'), /拒绝 act/);
  await assert.rejects(press(customer, 'Escape'), /拒绝 act/);
  await policy('act', 'allow');
  await policy('read', 'deny');
  await assert.rejects(type(customer, 'denied'), /拒绝 read/);
  await assert.rejects(select(shipping, 'Express'), /拒绝 read/);
  await assert.rejects(press(customer, 'Escape'), /拒绝 read/);
  await assert.rejects(batch([
    { action: 'type', ref: customer, text: 'denied', expect: { selector: '#receipt', textIncludes: 'Approved order' } },
  ]), /拒绝 read/);
  await policy('read', 'allow');
  assert.deepEqual(await inspect(), start);
  checks.push('frame type, select and press require independent iframe read and act permission, including revocation');

  await type(customer, '一号订单');
  await type(customer, '-追加', { clear: false });
  await tool('browser_type', { fields: [{ ref: comment, value: '跨域备注' }, { ref: shipping, value: 'Express' }], snapshot: false });
  assert.equal((await select(shipping, 'Standard')).value, '');
  assert.equal((await select(shipping, 'express')).value, 'express');
  assert.deepEqual((await select(extras, 'Tracking', 'Gift')).selected.sort(), ['gift', 'tracking']);
  await press(comment, 'Escape');
  await press(sameRefs.comment, 'Escape');
  const written = await inspect();
  const same = await inspect('same');
  assert.equal(written.customer, '一号订单-追加');
  assert.equal(written.comment, '跨域备注');
  assert.equal(written.shipping, 'express');
  assert.deepEqual(written.extras, ['gift', 'tracking']);
  assert.ok(written.inputs >= 6 && written.changes >= 6);
  assert.deepEqual(written.keys, [['comment', 'Escape', true]]);
  assert.deepEqual(same.keys, [['comment', 'Escape', true]]);
  assert.equal(same.customer, '');
  await assert.rejects(tool('browser_type', {
    fields: [{ ref: customer, value: 'should stay unchanged' }, { ref: sameRefs.comment, value: 'wrong frame' }], snapshot: false,
  }), /同一 AX 文档/);
  assert.deepEqual(await inspect(), written);
  assert.equal(await runInGuest("document.querySelector('#top-input').value"), '');
  checks.push('isolated frame refs fill and append text, fill grouped fields, select by label or value, and send trusted keys to the intended frames');

  await assert.rejects(type(customer, 'blocked', { submit: true }), /带有 expect/);
  await assert.rejects(press(customer, 'Enter'), /带有 expect/);
  assert.deepEqual(await inspect(), written);

  const expect = { selector: '#receipt', textIncludes: 'Approved order', timeoutMs: 350 };
  const fillAndSubmit = { action: 'type', ref: customer, text: 'pending', submit: true, expect };
  const pending = await batch([fillAndSubmit, fillAndSubmit], { stopOnError: false, snapshot: true });
  assert.equal(pending.status, 'unconfirmed');
  assert.equal(pending.stoppedAt, 1);
  assert.equal(pending.results.length, 1);
  assert.equal(pending.results[0].diagnostic.input, 'dispatched');
  assert.equal(pending.snapshot, undefined);
  assert.equal((await inspect()).submissions, 1);
  assert.equal((await inspect()).receipt, 'Waiting for approval');
  assert.equal(await runInGuest("document.querySelector('#receipt').textContent"), 'Approved order');

  const confirmed = await batch([
    { action: 'type', ref: customer, text: 'approve', waitFor: { selector: '#receipt', textIncludes: 'Waiting for approval' } },
    { action: 'press', ref: customer, key: 'Enter', expect: { ...expect, timeoutMs: 1500 } },
  ]);
  assert.equal(confirmed.results[1].status, 'confirmed');
  const approved = await inspect();
  assert.equal(approved.submissions, 2);
  assert.equal(approved.receipt, 'Approved order');
  assert.deepEqual(approved.keys.at(-1), ['customer', 'Enter', true]);
  await assert.rejects(batch([fillAndSubmit], { stopOnError: false }), /动作执行前已成立/);
  assert.deepEqual(await inspect(), approved);
  checks.push('iframe submissions use frame-local baseline, readiness and confirmation, stop without duplicate input, and ignore the parent result');

  const replace = { ...fillAndSubmit, text: 'replace', expect: { ...expect, textIncludes: 'Replacement approved', timeoutMs: 1500 } };
  const navigated = await batch([replace, replace], { stopOnError: false });
  assert.equal(navigated.status, 'unconfirmed');
  assert.equal(navigated.stoppedAt, 1);
  assert.equal(navigated.results.length, 1);
  assert.equal(navigated.results[0].diagnostic.input, 'dispatched');
  assert.equal(navigated.results[0].diagnostic.phases.at(-1).phase, 'verify');
  assert.equal(await runInGuest("document.querySelector('#receipt').dataset.submissions"), '3');
  assert.equal((await inspect('cross/next')).receipt, 'Replacement approved');
  checks.push('a new iframe document cannot confirm submission from the old document');
}
