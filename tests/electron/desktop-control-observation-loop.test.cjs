const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createDesktopControlService } = require('../../electron/main/domains/desktop-control/service/index.cjs');

const target = { appName: 'Fixture', name: 'Fixture', bundleId: 'com.example.fixture', windowId: 41, sessionId: 'observation-test' };

function fixture() {
  const window = { ...target, pid: 421, bounds: { x: 20, y: 60, width: 300, height: 220 }, visible: true };
  const log = { captures: 0, clicks: 0, reads: 0 };
  let state = 'initial';
  const service = createDesktopControlService({
    platform: 'darwin',
    helperClient: { getPermissions: async () => ({ screenRecording: 'granted', accessibility: true }) },
    listRunningApps: async () => [target],
    listWindows: async () => [window],
    click: async () => { log.clicks++; return { ok: true, windowId: 41 }; },
    getWindowFrame: async () => window,
    captureScreenshot: async () => {
      log.captures++;
      await new Promise(resolve => setImmediate(resolve));
      return { data: 'eA==', bounds: { ...window.bounds }, windowId: 41, imageWidth: 600, imageHeight: 440 };
    },
    captureSnapshot: async () => {
      log.reads++;
      return { windowId: 41, nodeCount: 1, nodes: [{ ref: 'n1', name: 'Result', value: state, bounds: window.bounds }] };
    },
  });
  service.setPreferences({ enabled: true, alwaysAllow: [target] });
  return { service, window, log, setState: value => { state = value; } };
}

function inRun(service, work) {
  let hooks;
  return service.withRun(target.sessionId, observer => {
    hooks = observer;
    return { value: { run: { first: 0 } }, detach() {} };
  }, work).finally(() => hooks?.end());
}

test('frame-bound clicks reject an equal-size moved window and a different owner', async () => {
  const { service, window, log } = fixture();
  await inRun(service, async () => {
    const shot = await service.screenshot(target);
    const click = { ...target, frameId: shot.frameId, normX: 250, normY: 250 };
    await service.click(click);
    window.bounds.x += 5;
    await assert.rejects(service.click(click), { code: 'desktop_frame_changed' });
    window.bounds.x -= 5;
    window.pid++;
    await assert.rejects(service.click(click), { code: 'desktop_frame_changed' });
    assert.equal(log.clicks, 1);
  });
});

test('an already displayed model frame avoids recapture and parallel preview reads share a capture', async () => {
  const { service, log } = fixture();
  await inRun(service, async () => {
    const shot = await service.screenshot(target);
    assert.equal((await service.previewCapture({ ...target, ifUpdatedAfter: shot.capturedAt })).unchanged, true);
    assert.equal(log.captures, 1);
    const frames = await Promise.all([service.previewCapture(target), service.previewCapture(target)]);
    assert.ok(frames.every(frame => frame.imageDataUrl));
    assert.equal(log.captures, 2);
    service.setPreferences({ enabled: false });
    await assert.rejects(service.previewCapture({ ...target, ifUpdatedAfter: shot.capturedAt }));
    assert.equal(log.captures, 2);
  });
});

test('bounded waits stop later actions and snapshots can return only changed controls', async () => {
  const { service, log, setState } = fixture();
  await inRun(service, async () => {
    const initial = await service.snapshot(target);
    const unchanged = await service.snapshot({ ...target, since: initial.observationId });
    assert.deepEqual(unchanged.nodes, []);
    setState('ready');
    const changed = await service.snapshot({ ...target, since: unchanged.observationId });
    assert.deepEqual(changed.nodes.map(node => node.value), ['ready']);
    const waitFor = { name: 'Result', state: 'value', value: 'ready' };
    const result = await service.act({ ...target, actions: [{ type: 'wait', ms: 300, waitFor }], screenshot: false });
    assert.equal(result.steps[0].effect, 'confirmed');
    const failed = await service.act({ ...target, actions: [
      { type: 'wait', ms: 30, waitFor: { ...waitFor, value: 'never' } }, { type: 'click', x: 35, y: 80 },
    ], screenshot: false });
    assert.equal(failed.failedStep.code, 'desktop_wait_timeout');
    assert.equal(log.clicks, 0);
  });
});
