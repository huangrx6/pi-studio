// macOS 14+, with the development helper already allowed to capture and type.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');

function imageBytes(result) {
  const shot = result.screenshot || result;
  const images = [shot, ...(shot.panels || [])];
  return images.reduce((total, image) => {
    const data = image.data || image.imageDataUrl?.split(',')[1];
    return total + (data ? Buffer.byteLength(data, 'base64') : 0);
  }, 0);
}

async function benchmark({ iterations, searchOnce, service, target, state, stateFile, nativeCalls, out, coldHelperMs }) {
  let commandId = 0;
  async function command(name) {
    const value = `${name} ${++commandId}`;
    fs.writeFileSync(`${stateFile}.next`, value);
    fs.renameSync(`${stateFile}.next`, `${stateFile}.command`);
    for (let i = 0; i < 100; i++) {
      const current = state();
      if (current.stoppedForFocus) return false;
      if (current.command === value) return true;
      await wait(20);
    }
    throw new Error(`Fixture did not acknowledge ${name}`);
  }

  const applyCoordinates = { normX: 210, normY: 845 };
  async function checkSearch(call, expectedText, detached) {
    const result = await call('act', { searchField: true, actions: [{ type: 'type', text: expectedText }] });
    const current = state();
    const shot = result.screenshot;
    const search = {
      queryApplied: current.text === expectedText,
      windowFocused: current.key && current.active,
      panelVisible: current.panelVisible,
      inlineVisible: current.inlineVisible,
      panelCaptured: Boolean(shot?.panels?.some(panel => panel.windowId === current.panelId)),
      hasImage: Boolean(shot?.data),
      overlayCount: shot?.overlayCount,
      captureMode: shot?.captureMode,
      observation: shot?.searchObservation,
      staged: result.staged,
    };
    const suggestionCaptured = detached ? search.panelVisible && search.panelCaptured
      : search.inlineVisible && search.hasImage && search.overlayCount === 0;
    return { ok: result.ok && search.queryApplied && suggestionCaptured, search };
  }
  const cases = {
    async 'semantic-batch'(call) {
      const snapshot = await call('snapshot');
      const button = snapshot.nodes.find(n => n.role === 'AXButton' && n.name === 'Apply fixture');
      assert.ok(button, 'fixture button missing from snapshot');
      const operations = [{ type: 'click', ref: button.ref }, { type: 'click', ref: button.ref }];
      const result = await call('act', { actions: operations });
      return result.ok && Boolean(result.screenshot?.data) && state().applied === 2;
    },
    async 'visual-and-preview'(call) {
      const shot = await call('screenshot');
      const result = await call('act', { actions: [{ type: 'click', ...applyCoordinates, frameId: shot.frameId }] });
      const beforePreview = nativeCalls.length;
      const preview = { ifUpdatedAfter: result.screenshot?.capturedAt };
      const [first, second] = await Promise.all([call('previewCapture', preview), call('previewCapture', preview)]);
      return { ok: result.ok && Boolean(result.screenshot?.data && (first.imageDataUrl || first.unchanged) && (second.imageDataUrl || second.unchanged)) && state().applied === 1,
        previewCaptures: nativeCalls.slice(beforePreview).filter(row => row.method === 'captureWindow').length };
    },
    async 'detached-search'(call) {
      return checkSearch(call, 'panel', true);
    },
    async 'inline-search'(call) {
      return checkSearch(call, 'inline', false);
    },
    async 'stale-control'(call) {
      const snapshot = await call('snapshot');
      const button = snapshot.nodes.find(n => n.role === 'AXButton' && n.name === 'Apply fixture');
      assert.ok(button, 'fixture button missing from snapshot');
      await command('replace');
      const result = await call('act', { actions: [{ type: 'click', ref: button.ref }], screenshot: false });
      return !result.ok && result.failedStep?.code === 'desktop_target_not_found';
    },
    async 'stale-frame'(call) {
      const shot = await call('screenshot');
      await command('move');
      try {
        const result = await call('act', { actions: [{ type: 'click', ...applyCoordinates, frameId: shot.frameId }], screenshot: false });
        return !result.ok && result.failedStep?.code === 'desktop_frame_changed';
      } catch (error) {
        if (error.code === 'desktop_frame_changed') return true;
        throw error;
      }
    },
  };

  const samples = [];
  function record(row) {
    samples.push(row);
    fs.appendFileSync(path.join(out, 'samples.ndjson'), `${JSON.stringify(row)}\n`);
  }
  const selected = searchOnce === 'inline' ? [['inline-search', cases['inline-search']]]
    : Object.entries(cases).filter(([name]) => !searchOnce || name.endsWith('-search'));
  const focused = () => { const current = state(); return current.key && current.active && !current.stoppedForFocus; };
  let stoppedForFocus = false;
  trials: for (let i = 0; i < iterations; i++) {
    for (const [scenario, runCase] of selected) {
      if (!focused()) { stoppedForFocus = true; break trials; }
      if (!await command('reset') || !focused()) { stoppedForFocus = true; break trials; }
      const sessionId = `bench-${i}-${scenario}`;
      let observer;
      const calls = [];
      const startNative = nativeCalls.length;
      const started = performance.now();
      let result;
      let code;
      let transportCode;
      try {
        result = await service.withRun(sessionId, async hooks => {
          observer = hooks;
          return { value: { run: { first: 0 } }, detach() {} };
        }, () => runCase(async (method, options) => {
          const call = { method, ms: 0, bytes: 0 };
          calls.push(call);
          const start = performance.now();
          try {
            const response = await service[method]({ ...target, sessionId, ...options });
            call.bytes = imageBytes(response);
            call.code = response.failedStep?.code || response.screenshotError?.code;
            return response;
          } finally { call.ms = Math.round(performance.now() - start); }
        }));
      } catch (error) {
        code = error.code || error.message;
        transportCode = error.cause?.code;
      }
      const elapsedMs = Math.round(performance.now() - started);
      const current = state();
      const expected = scenario === 'semantic-batch' ? 2 : scenario === 'visual-and-preview' ? 1 : 0;
      const misoperations = current.wrong + Math.max(0, current.applied - expected);
      const native = nativeCalls.slice(startNative);
      const ok = (result === true || result?.ok === true) && misoperations === 0;
      const interrupted = searchOnce && !ok && (current.stoppedForFocus || !current.active || !current.key);
      const sample = { scenario, elapsedMs, ok, interrupted, misoperations, code, transportCode, calls, native,
        search: result?.search, previewCaptures: result?.previewCaptures };
      record(sample);
      const cleanupStart = performance.now();
      await observer?.end();
      sample.cleanupMs = Math.round(performance.now() - cleanupStart);
      const cleanupNative = nativeCalls.slice(startNative + native.length);
      sample.restoreMs = cleanupNative.filter(call => call.method === 'stageRelease').reduce((sum, call) => sum + call.ms, 0);
      fs.appendFileSync(path.join(out, 'cleanup.ndjson'), `${JSON.stringify({ sample: samples.length, cleanupMs: sample.cleanupMs,
        restoreMs: sample.restoreMs, native: cleanupNative })}\n`);
      if (!focused()) { stoppedForFocus = true; break trials; }
    }
    if (!searchOnce) console.log(`Desktop benchmark ${i + 1}/${iterations}`);
  }
  const percentile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];
  const summary = selected.map(([scenario]) => {
    const rows = samples.filter(row => row.scenario === scenario);
    const measured = rows.filter(row => !row.interrupted);
    const durations = measured.map(row => row.elapsedMs);
    const imageSizes = measured.map(row => row.calls.reduce((sum, call) => sum + call.bytes, 0));
    return { scenario, samples: rows.length, passed: rows.filter(row => row.ok).length,
      interrupted: rows.length - measured.length,
      misoperations: rows.reduce((sum, row) => sum + row.misoperations, 0),
      p50Ms: percentile(durations, 0.5), p95Ms: percentile(durations, 0.95), p50ImageBytes: percentile(imageSizes, 0.5),
      p50CleanupMs: percentile(measured.map(row => row.cleanupMs), 0.5),
      previewCaptures: rows.reduce((sum, row) => sum + (row.previewCaptures || 0), 0) };
  });
  if (searchOnce) console.table(samples.map(({ scenario, ok, interrupted, search, restoreMs, cleanupMs, code, elapsedMs, calls }) => ({
    scenario, ok, interrupted, waitMs: search?.observation?.waitMs, captureMs: search?.observation?.captureMs, restoreMs, cleanupMs, elapsedMs,
    code: code || calls.find(call => call.code)?.code,
  })));
  else console.table(summary);
  fs.writeFileSync(path.join(out, 'benchmark.json'), JSON.stringify({ platform: process.platform, arch: process.arch,
    release: os.release(), coldHelperMs, iterations, stoppedForFocus, summary, samples }, null, 2));
  console.log(`Desktop benchmark report: ${out}`);
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const qa = path.join(root, '.qa');
  fs.mkdirSync(qa, { recursive: true });
  const out = fs.mkdtempSync(path.join(qa, 'desktop-search-'));
  process.env.PI_STUDIO_USER_DATA = out;
  process.env.PI_STUDIO_DB = path.join(out, 'fixture.sqlite');
  const { createComputerUseHelperClient } = require('../../electron/main/domains/desktop-control/service/helper-client.cjs');
  const { createDesktopControlService } = require('../../electron/main/domains/desktop-control/service/index.cjs');
  const { setDesktopControlPreferences } = require('../../electron/main/domains/desktop-control/service/policy.cjs');
  const native = createComputerUseHelperClient();
  const nativeCalls = [];
  const args = process.argv.slice(2);
  const searchArgs = args.filter(arg => arg === '--search-once' || arg.startsWith('--search-once='));
  assert.ok(searchArgs.length <= 1, 'Choose one search-only mode');
  const searchModes = new Map([['--search-once', 'both'], ['--search-once=inline', 'inline']]);
  const searchOnce = searchModes.get(searchArgs[0]);
  assert.ok(!searchArgs.length || searchOnce, 'Use --search-once or --search-once=inline');
  const benchmarkArg = args.find(arg => arg.startsWith('--benchmark='));
  assert.ok(!(searchOnce && benchmarkArg), 'Choose one search-only run or a benchmark');
  const iterations = searchOnce ? 1 : (benchmarkArg ? Number(benchmarkArg.split('=')[1]) : 0);
  if (benchmarkArg) assert.ok(Number.isInteger(iterations) && iterations > 0, 'Use --benchmark=30 for 30 runs per case');
  const handle = { ...native };
  let searchDispatches = 0;
  const searchDispatchLimit = searchOnce === 'inline' ? 1 : 2;
  for (const method of ['exec', 'getPermissions', 'captureWindow', 'stageAct', 'stageRelease', 'accessibility'].filter(method => typeof native[method] === 'function')) {
    handle[method] = async (...params) => {
      const start = performance.now();
      try {
        if (searchOnce && method === 'stageAct') {
          const [options] = params;
          const [action] = options.actions;
          assert.ok(options.searchField && options.actions.length === 1 && action.type === 'type' && searchDispatches < searchDispatchLimit,
            'One-shot search only permits one typing action per selected case');
          if (searchOnce === 'inline') assert.equal(action.text, 'inline', 'Only the inline search case is enabled');
          searchDispatches++;
          return await native.stageAct({ ...options, requireSearchInPlace: true });
        }
        return await native[method](...params);
      }
      finally { if (iterations) nativeCalls.push({ method, ms: Math.round(performance.now() - start) }); }
    };
  }
  let fixture;
  try {
    const startHelper = performance.now();
    const permission = await handle.getPermissions();
    const coldHelperMs = Math.round(performance.now() - startHelper);
    assert.ok(permission.accessibility && permission.screenRecording === 'granted', 'The fixture needs an already-authorized Computer Use helper');
    if (searchOnce) assert.equal(permission.foregroundSearchGuard, true, 'The helper needs to support foreground-only search');
    const name = 'Dropdown Fixture';
    const bundleId = 'dev.pi.studio.qa.search-dropdown';
    const bundle = path.join(out, name + '.app');
    const contents = path.join(bundle, 'Contents');
    const executable = path.join(contents, 'MacOS', 'DropdownFixture');
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), `<plist version="1.0"><dict>
      <key>CFBundleIdentifier</key><string>${bundleId}</string><key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleName</key><string>${name}</string><key>CFBundleExecutable</key><string>DropdownFixture</string></dict></plist>`);
    execFileSync('/usr/bin/swiftc', ['-module-cache-path', path.join(os.tmpdir(), 'pi-studio-swift-module-cache'),
      path.join(__dirname, 'fixtures/desktop-search-dropdown.swift'), '-o', executable]);
    const stateFile = path.join(out, 'window.json');
    fixture = spawn(executable, [stateFile, ...(searchOnce ? ['--search-once'] : (iterations ? ['--benchmark'] : []))], { stdio: 'ignore' });
    const state = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    for (let i = 0; i < 100; i++) {
      const current = fs.existsSync(stateFile) ? state() : null;
      if (fixture.exitCode != null || current?.stoppedForFocus || (current?.key && (!searchOnce || current.active))) break;
      await wait(50);
    }
    const initial = state();
    assert.ok(initial.key && (!searchOnce || (initial.active && !initial.stoppedForFocus)), 'The fixture did not remain in foreground');
    const target = { appName: name, bundleId, windowId: initial.windowId };
    setDesktopControlPreferences({ enabled: true, alwaysAllow: [{ name, bundleId, path: bundle }] });
    const service = createDesktopControlService({ platform: 'darwin', helperClient: handle });
    if (iterations) return await benchmark({ iterations, searchOnce, service, target, state, stateFile, nativeCalls, out, coldHelperMs });
    const typed = await service.type({ ...target, searchField: true, text: 'panel' });
    assert.ok(typed.ok && !typed.staged, JSON.stringify(typed.screenshotError || typed.method));
    assert.equal(state().text, 'panel');
    const panel = typed.screenshot?.panels.find(item => item.windowId === state().panelId);
    assert.ok(panel?.data, 'expected the protruding panel image after typing');
    fs.writeFileSync(path.join(out, 'panel.png'), Buffer.from(panel.data, 'base64'));
    const again = await service.act({ ...target, actions: [{ type: 'wait', ms: 50 }] });
    assert.ok(again.screenshot?.panels.some(item => item.windowId === panel.windowId));
    const inline = await service.act({ ...target, searchField: true, actions: [{ type: 'type', clear: true, text: 'inline' }] });
    assert.ok(inline.ok && inline.screenshot?.data && !inline.staged);
    fs.writeFileSync(path.join(out, 'inline.png'), Buffer.from(inline.screenshot.data, 'base64'));
    assert.equal(state().text, 'inline');
    assert.equal(state().inlineVisible, true, JSON.stringify({ ...state(), overlays: inline.screenshot.overlayCount, out }));
    assert.equal(inline.screenshot.overlayCount, 0);
    assert.equal(state().blurred, initial.blurred);
    assert.equal(state().frame, initial.frame);
    assert.ok(state().key);
    console.log(`Captured detached and inline suggestions without a focus or display change: ${out}`);
  } finally {
    fixture?.kill();
    await handle.stop();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
