import assert from 'node:assert/strict';

const prefix = '/browser-batch-benchmark';
const timeoutMs = 300;
const targetName = 'Benchmark action';
const successText = 'Order confirmed';

export function serveBrowserBatchBenchmark(url, response) {
  if (!url.startsWith(`${prefix}/`)) return false;
  const fixture = url.slice(prefix.length + 1);
  if (fixture === 'ack') {
    response.writeHead(202, { 'Content-Type': 'text/plain' }).end('Waiting for confirmation');
    return true;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><title>Browser batch benchmark</title>
    <style>
      #controls { position: relative; width: max-content; }
      #cover { position: absolute; inset: 0; background: white; }
    </style>
    <div id="controls">
      <button id="action">${targetName}</button>
      ${fixture === 'covered' ? '<div id="cover"></div>' : ''}
    </div>
    <p id="status" role="status">Ready</p>
    <script>
      const counts = window.benchmarkEvents = { presses: 0, clicks: 0, actionClicks: 0, acknowledgements: 0 };
      document.addEventListener('pointerdown', () => counts.presses++, true);
      document.addEventListener('click', () => counts.clicks++, true);
      document.querySelector('#action').addEventListener('click', async () => {
        counts.actionClicks++;
        if (${fixture === 'submit'}) {
          const ack = await fetch('${prefix}/ack', { method: 'POST' });
          document.querySelector('#status').textContent = await ack.text();
          counts.acknowledgements++;
        }
      });
    </script>`);
  return true;
}

function percentile(samples, fraction, field) {
  const sorted = samples.map(sample => sample[field]).sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

export async function runBrowserBatchBenchmark({
  iterations, visit, actionRef, runInGuest, getGuestId, runBatch, result,
}) {
  const guestId = await getGuestId();
  const events = () => runInGuest('window.benchmarkEvents');
  const acknowledgedEvents = () => runInGuest(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 2000;
    function check() {
      if (window.benchmarkEvents.acknowledgements) resolve(window.benchmarkEvents);
      else if (performance.now() > deadline) reject(new Error('No acknowledgement received'));
      else setTimeout(check, 10);
    }
    check();
  })`);
  const go = fixture => visit(`${prefix}/${fixture}`);
  const snapshotRef = () => actionRef(targetName);
  const zero = { presses: 0, clicks: 0, actionClicks: 0, acknowledgements: 0 };
  const clickOnce = { ...zero, presses: 1, clicks: 1, actionClicks: 1 };
  const ackOnce = { ...clickOnce, acknowledgements: 1 };
  const readStatus = () => runInGuest("document.querySelector('#status').textContent");
  const click = ref => ({ action: 'click', ref });
  const submit = ref => ({
    ...click(ref),
    expect: { selector: '#status', textIncludes: successText, timeoutMs },
  });
  const { samples } = result.benchmark = {
    iterations, confirmationTimeoutMs: timeoutMs, samples: [],
  };

  function record(scenario, iteration, measured, input, phase, code, observedEvents) {
    const { details, output, durationMs, isError } = measured;
    assert.equal(details.results.length, 1, 'subsequent batch steps must not run');
    assert.equal(details.snapshot, undefined);
    const [step] = details.results;
    assert.equal(step.ok, false);
    assert.equal(step.diagnostic.input, input);
    assert.ok(step.diagnostic.phases.some(entry => entry.phase === phase && entry.status === 'failed' && entry.code === code));
    for (const entry of [step.diagnostic, ...step.diagnostic.phases]) {
      assert.ok(Number.isInteger(entry.durationMs) && entry.durationMs >= 0);
    }
    assert.doesNotMatch(JSON.stringify(step.diagnostic), /#status|Order confirmed|Benchmark action|http:\/\//);
    assert.ok(output.every(item => item.type === 'text'));
    const modelText = output.map(item => item.text).join('\n');
    assert.match(modelText, new RegExp(`\\[${code}\\]`));
    samples.push({
      scenario, iteration, durationMs, modelTextBytes: Buffer.byteLength(modelText, 'utf8'),
      input, phase, code, toolError: isError, observedEvents,
    });
  }

  for (let iteration = 1; iteration <= iterations; iteration += 1) {
    await go('covered');
    const coveredRef = await snapshotRef();
    const covered = await runBatch([click(coveredRef)]);
    assert.equal(covered.isError, true);
    const coveredEvents = await events();
    assert.deepEqual(coveredEvents, zero);
    record('covered', iteration, covered, 'not_dispatched', 'probe', 'browser_target_blocked', coveredEvents);
    await runInGuest("document.querySelector('#cover').remove()");
    const uncovered = await runBatch([click(coveredRef)]);
    assert.equal(uncovered.details.ok, true);
    assert.equal(uncovered.details.results[0].diagnostic.input, 'dispatched');
    assert.deepEqual(await events(), clickOnce);

    await go('before-navigation');
    const staleRef = await snapshotRef();
    await go('after-navigation');
    // Deliberately use the old ref before taking any snapshot of the new page.
    const stale = await runBatch([click(staleRef)]);
    assert.equal(stale.isError, true);
    const staleEvents = await events();
    assert.deepEqual(staleEvents, zero);
    record('stale_after_navigation', iteration, stale, 'not_dispatched', 'probe', 'browser_ref_stale', staleEvents);
    const newRef = await snapshotRef();
    assert.notEqual(newRef, staleRef);
    assert.equal((await runBatch([click(newRef)])).details.ok, true);
    assert.deepEqual(await events(), clickOnce);

    await go('submit');
    const submitRef = await snapshotRef();
    const unconfirmed = await runBatch([submit(submitRef), click(submitRef)], { stopOnError: false, snapshot: true });
    assert.equal(unconfirmed.isError, false);
    assert.equal(unconfirmed.details.status, 'unconfirmed');
    assert.equal(unconfirmed.details.stoppedAt, 1);
    assert.equal(unconfirmed.details.results[0].status, 'unconfirmed');
    const submitEvents = await acknowledgedEvents();
    assert.deepEqual(submitEvents, ackOnce);
    assert.equal(await readStatus(), 'Waiting for confirmation');
    record('async_submit_unconfirmed', iteration, unconfirmed, 'dispatched', 'verify', 'browser_confirmation_timeout', submitEvents);
  }

  // The real mouseUp is sent before the QA shim throws. The page sees a
  // click, but the tool cannot acknowledge it and must skip the next step.
  await go('submit');
  const uncertainRef = await snapshotRef();
  const uncertain = await runBatch([submit(uncertainRef), click(uncertainRef)], { stopOnError: false }, guestId);
  assert.equal(uncertain.details.status, 'unconfirmed');
  assert.equal(uncertain.details.stoppedAt, 1);
  assert.equal(uncertain.details.results.length, 1);
  assert.equal(uncertain.details.results[0].diagnostic.input, 'unknown');
  assert.ok(uncertain.details.results[0].diagnostic.phases.some(entry => entry.phase === 'action' && entry.status === 'failed'));
  // A later read can observe the first click; the measured call never repeats it.
  assert.deepEqual(await acknowledgedEvents(), ackOnce);
  assert.equal(await getGuestId(), guestId);

  result.benchmark.scenarios = Object.fromEntries([...new Set(samples.map(sample => sample.scenario))].map(scenario => {
    const selected = samples.filter(sample => sample.scenario === scenario);
    return [scenario, {
      runs: selected.length,
      batchCalls: selected.length,
      screenshots: 0,
      clickEvents: selected.reduce((sum, sample) => sum + sample.observedEvents.clicks, 0),
      durationMs: { p50: percentile(selected, 0.50, 'durationMs'), p95: percentile(selected, 0.95, 'durationMs') },
      modelTextBytes: { p50: percentile(selected, 0.50, 'modelTextBytes'), p95: percentile(selected, 0.95, 'modelTextBytes') },
    }];
  }));
  result.checks.push('covered targets and stale references receive zero pointer presses and clicks; the positive controls click once');
  result.checks.push('async submit with a pending acknowledgement stops after one click despite stopOnError=false');
  result.checks.push('lost input acknowledgement stops after one physical click and exposes input=unknown');
  result.checks.push('all samples and controls reuse the same isolated Electron guest');
}
