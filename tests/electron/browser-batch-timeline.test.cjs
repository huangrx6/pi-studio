const assert = require('node:assert/strict');
const test = require('node:test');
const {
  beginBatchTimeline, readBatchTimeline, subscribeBatchTimeline,
} = require('../../electron/main/domains/browser/service/batch-timeline.cjs');

test('batch timeline keeps safe step metadata and publishes the settled history once per tick', async () => {
  const guest = { isDestroyed: () => false };
  const changes = [];
  const stop = subscribeBatchTimeline((contents, id) => changes.push([contents, id]));
  try {
    const run = beginBatchTimeline(guest, 'browser:a', 2);
    const phase = { phase: 'wait', status: 'running', message: 'private page text' };
    const diagnostic = {
      durationMs: 12, target: { kind: 'semantic', ref: 'e27', name: 'private target name' },
      input: 'not_dispatched', phases: [phase],
    };
    run.updateStep({ step: 1, action: 'click', status: 'running', scope: 'page', diagnostic, error: 'private failure' });
    phase.status = 'failed';
    phase.durationMs = 25;
    phase.code = 'browser_precondition_timeout';
    phase.reason = 'target_disabled';
    assert.equal(readBatchTimeline(guest, 'browser:a')[0].steps[0].phases[0].status, 'running');
    run.updateStep({ step: 1, action: 'click', status: 'failed', scope: 'page', diagnostic, code: phase.code });
    run.finish('failed');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(changes, [[guest, 'browser:a']]);
    const [batch] = readBatchTimeline(guest, 'browser:a');
    assert.equal(batch.status, 'failed');
    assert.equal(batch.total, 2);
    assert.equal(batch.steps.length, 1);
    assert.equal(batch.steps[0].phases[0].reason, 'target_disabled');
    assert.doesNotMatch(JSON.stringify(batch), /private/);
  } finally {
    stop();
  }
});

test('batch history is limited to 20 runs and stays bound to the exact guest and tab', () => {
  const guest = { isDestroyed: () => false };
  for (let index = 0; index < 23; index += 1) {
    beginBatchTimeline(guest, 'browser:a', index + 1).finish('completed');
  }
  const batches = readBatchTimeline(guest, 'browser:a');
  assert.equal(batches.length, 20);
  assert.equal(batches[0].total, 23);
  assert.equal(batches.at(-1).total, 4);
  assert.deepEqual(readBatchTimeline(guest, 'browser:b'), []);
  assert.deepEqual(readBatchTimeline({ isDestroyed: () => false }, 'browser:a'), []);
  beginBatchTimeline(guest, 'browser:b', 1);
  assert.deepEqual(readBatchTimeline(guest, 'browser:a'), []);
});
