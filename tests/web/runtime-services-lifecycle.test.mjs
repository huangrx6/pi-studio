import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import runtimeServices from '../../electron/main/domains/runtime-services/service.cjs';
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
const service = (id = 'A', extra = {}) => ({ id, pid: 42, port: 5173, startedAt: 1000, ownership: 'workspace', canStop: true, processName: `server-${id}`, url: 'http://localhost:5173', command: 'node serve', cwd: `/${id}`, evidence: [], ...extra });
const snapshot = (...services) => ({ services, scannedAt: Date.now(), supported: true, warning: '', summary: { related: services.filter(s => s.ownership === 'workspace').length, total: services.length } });

// Drive the real keyed component and effect lifetimes with deferred IPC. No
// discovery command or stop API ever reaches a real process.
function harness(initial = { cwd: '/A', workspace: '/A' }, hidden = false) {
  let slots = [], cursor = 0, effects = [], scopeKey, tree, dirty = false, nextTimer = 0;
  const scans = [], stops = [], confirmations = [], copies = [], toasts = [], intervals = new Map(), timeouts = new Map(), listeners = new Set();
  const changed = (before, after) => !before || after.some((value, i) => value !== before[i]);
  const react = {
    useState(initial) { const store = slots, i = cursor++; if (!(i in store)) store[i] = initial; return [store[i], value => { const next = typeof value === 'function' ? value(store[i]) : value; if (!Object.is(next, store[i])) dirty = true; store[i] = next; }]; },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useMemo(factory, deps) { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: factory() }; return slots[i].value; },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!slots[i] || changed(slots[i].deps, deps)) {
        const previous = slots[i];
        slots[i] = { deps };
        effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  const confirmation = { confirm(options) { const pending = deferred(); confirmations.push({ ...pending, options }); return pending.promise; }, dialog: null };
  const document = { hidden, addEventListener(type, fn) { assert.equal(type, 'visibilitychange'); listeners.add(fn); }, removeEventListener(type, fn) { listeners.delete(fn); } };
  const api = {
    runtimeServices(input) { const pending = deferred(); scans.push({ ...pending, input }); return pending.promise; },
    runtimeServiceStop(input) { const pending = deferred(); stops.push({ ...pending, input }); return pending.promise; },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const module = { exports: {} };
  const source = fs.readFileSync(new URL('../../web/src/features/runtime-services/RuntimeServicesStatus.tsx', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, {
    module, exports: module.exports, document,
    navigator: { clipboard: { writeText(text) { const pending = deferred(); copies.push({ ...pending, text }); return pending.promise; } } },
    window: { piApi: api, setInterval(fn, ms) { intervals.set(++nextTimer, { fn, ms }); return nextTimer; }, clearInterval(id) { intervals.delete(id); }, setTimeout(fn) { timeouts.set(++nextTimer, fn); return nextTimer; }, clearTimeout(id) { timeouts.delete(id); } },
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name.endsWith('ConfirmDialog')) return { useActionConfirmation: () => confirmation };
      if (name.endsWith('Toast')) {
        const toast = Object.assign((msg, tone) => toasts.push({ msg, tone }), {
          success: (msg) => toasts.push({ msg, tone: 'success' }),
          error: (msg) => toasts.push({ msg, tone: 'error' }),
          warning: (msg) => toasts.push({ msg, tone: 'warning' }),
          info: (msg) => toasts.push({ msg, tone: 'info' }),
          dismiss: () => {},
        });
        return { useToast: () => toast };
      }
      if (name.endsWith('error-text')) return { errorText: error => error.message };
      return {};
    },
  });
  let props = initial;
  function render(next) {
    props = { ...props, ...next };
    const scope = module.exports.RuntimeServicesStatus(props);
    if (scope.key !== scopeKey) { slots.forEach(slot => slot?.cleanup?.()); slots = []; scopeKey = scope.key; }
    do { dirty = false; cursor = 0; tree = scope.type(scope.props); effects.splice(0).forEach(effect => effect()); } while (dirty);
  }
  const nodes = node => !node || typeof node !== 'object' ? [] : [node, ...[node.props?.children].flat(Infinity).flatMap(nodes)];
  const toggle = open => { nodes(tree).find(node => node.props?.onOpenChange).props.onOpenChange(open); render(); };
  render();
  toggle(true);
  const renderOpen = next => { render(next); toggle(true); };
  return {
    scans, stops, confirmations, copies, toasts, intervals, timeouts, render: renderOpen, renderClosed: render, toggle,
    rows() { return nodes(tree).filter(node => node.props?.service); },
    button(label) { return nodes(tree).find(node => node.type === 'button' && (node.props['aria-label'] === label || node.props.children === label || (Array.isArray(node.props.children) && node.props.children[0] === label))); },
    text() { return JSON.stringify(tree); },
    poll() { for (const timer of [...intervals.values()]) if (timer.ms === 2500) timer.fn(); render(); },
    visible(value) { document.hidden = !value; for (const fn of listeners) fn(); render(); },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
    listenerCount() { return listeners.size; },
  };
}

test('scope switches immediately discard old rows and busy locks; late old success/error cannot affect new scope', async () => {
  const h = harness(); assert.equal(h.scans.length, 1);
  h.render({ cwd: '/B', workspace: '/B' }); assert.equal(h.scans.length, 2); assert.equal(h.rows().length, 0);
  h.scans[1].resolve(snapshot(service('B'))); await flush(); h.render();
  h.scans[0].resolve(snapshot(service('A'))); await flush(); h.render(); assert.equal(h.rows()[0].props.service.id, 'B');
  h.poll(); h.render({ cwd: '/C', workspace: '/C' }); assert.equal(h.rows().length, 0);
  h.scans[2].reject(new Error('old B error')); await flush(); h.render(); assert.doesNotMatch(h.text(), /old B error/);
  assert.equal(h.scans[3].input.cwd, '/C');
});

test('hidden panels stop polling, resume immediately, and never overlap same-scope scans', async () => {
  const h = harness(undefined, true); assert.equal(h.scans.length, 0); assert.equal(h.intervals.size, 0);
  h.visible(true); assert.equal(h.scans.length, 1); assert.equal(h.intervals.size, 1);
  h.poll(); h.poll(); assert.equal(h.scans.length, 1);
  h.visible(false); assert.equal(h.intervals.size, 0);
  h.scans[0].resolve(snapshot(service())); await flush(); h.render();
  h.visible(true); assert.equal(h.scans.length, 2); h.unmount();
  assert.equal(h.intervals.size, 0); assert.equal(h.listenerCount(), 0);
});

test('failed first scan never claims empty services; failed refresh explicitly retains previous results and retry recovers', async () => {
  const h = harness(); h.scans[0].reject(new Error('scan offline')); await flush(); h.render();
  assert.match(h.text(), /scan offline/); assert.doesNotMatch(h.text(), /暂无相关服务|没有发现监听端口/);
  h.button('重试').props.onClick(); h.scans[1].resolve(snapshot(service())); await flush(); h.render(); assert.equal(h.rows().length, 1);
  h.poll(); h.scans[2].reject(new Error('refresh offline')); await flush(); h.render();
  assert.equal(h.rows().length, 1); assert.match(h.text(), /以下显示上次扫描结果/);
  h.button('重试').props.onClick(); h.scans[3].resolve(snapshot()); await flush(); h.render();
  assert.match(h.text(), /暂无相关服务/); assert.doesNotMatch(h.text(), /refresh offline/);
});

test('scan warnings appear and clear even when the service list stays the same', async () => {
  const h = harness();
  const initial = snapshot(service());
  h.scans[0].resolve(initial); await flush(); h.render();
  h.poll();
  h.scans[1].resolve({ ...initial, warning: '扫描超时，显示上次结果' });
  await flush(); h.render();
  assert.match(h.text(), /扫描超时，显示上次结果/);
  assert.equal(h.rows().length, 1);
  h.poll();
  h.scans[2].resolve(initial); await flush(); h.render();
  assert.doesNotMatch(h.text(), /扫描超时/);
});

// Feed deterministic OS command output through discovery and into the real panel.
function scannerForDirectories(directories) {
  const pids = directories.map((_, i) => 1000 + i);
  const batches = [];
  const scanner = runtimeServices.createRuntimeServiceScanner({
    platform: 'darwin', processId: 10, userId: 501,
    execute: async (command, args) => {
      if (command === 'ps') return pids.map(pid => `${pid} 1 501 00:30 server`).join('\n');
      if (args.includes('-FpcPn')) {
        // Two listening ports for every PID must count as a single directory lookup.
        return pids.map(pid => `p${pid}\nn*:${pid}\nn*:${pid + 2000}`).join('\n');
      }
      assert.equal(command, 'lsof');
      const batch = args[args.indexOf('-p') + 1].split(',').map(Number);
      batches.push(batch);
      return batch.map(pid => directories[pid - 1000] ? `p${pid}\nn${directories[pid - 1000]}` : '').join('\n');
    },
  });
  return { scanner, batches };
}

test('13 registered workspaces show the actual unscanned count and include the thirteenth when requested', async () => {
  const roots = Array.from({ length: 13 }, (_, i) => `/work/project-${i + 1}`);
  const { scanner } = scannerForDirectories([roots.at(-1)]);
  const h = harness({ cwd: roots[0], workspace: roots[0] });
  const scanRoots = requested => scanner.scan(runtimeServices.selectRegisteredWorkspaceScope(
    [...requested, requested[0], '/unregistered'], [...roots, roots[0]],
  ));
  h.scans[0].resolve(await scanRoots(h.scans[0].input.roots)); await flush(); h.render();
  assert.match(h.text(), /已扫描 1\/13 个工作区，12 个在当前范围外未扫描/);
  h.poll(); h.scans[1].resolve(await scanRoots(roots.slice(0, 12))); await flush(); h.render();
  assert.match(h.text(), /已扫描 12\/13 个工作区，1 个在当前范围外未扫描/);
  assert.equal(h.rows().length, 0);
  assert.doesNotMatch(h.text(), /暂无相关服务|没有发现监听端口/);
  h.poll(); h.scans[2].resolve(await scanRoots(roots)); await flush(); h.render();
  assert.match(h.text(), /已扫描 13\/13 个工作区，0 个在当前范围外未扫描/);
  assert.equal(h.rows()[0].props.service.cwd, roots[12]);
  h.unmount();
});

test('81 listener PIDs show one unreadable directory, then identify the service in the last batch on refresh', async () => {
  const directories = Array(81).fill('/elsewhere');
  directories[80] = undefined;
  const { scanner, batches } = scannerForDirectories(directories);
  const h = harness();
  const initial = await scanner.scan(h.scans[0].input);
  assert.deepEqual(batches.map(batch => batch.length), [80, 1]);
  assert.equal(initial.summary.total, 162);
  h.scans[0].resolve(initial); await flush(); h.render();
  assert.match(h.text(), /已检查 81 个监听 PID，1 个未读到工作目录/);
  assert.equal(h.rows().length, 0);
  assert.doesNotMatch(h.text(), /暂无相关服务|没有发现监听端口/);
  h.button('本机全部').props.onClick(); h.render(); assert.equal(h.rows().length, 162);
  h.button('相关服务').props.onClick(); h.render();
  directories[80] = '/A';
  h.poll(); h.scans[1].resolve(await scanner.scan({ ...h.scans[1].input, mode: 'refresh' })); await flush(); h.render();
  assert.match(h.text(), /已检查 81 个监听 PID，0 个未读到工作目录/);
  assert.equal(h.rows().length, 2);
  assert.ok(h.rows().every(row => row.props.service.pid === 1080));
  h.unmount();
});

test('late confirmation after scope change never invokes stop; already-issued stop cannot refresh or error in another scope', async () => {
  const h = harness(); h.scans[0].resolve(snapshot(service())); await flush(); h.render();
  h.rows()[0].props.onStop(); h.render({ cwd: '/B', workspace: '/B' });
  h.confirmations[0].resolve(true); await flush(); assert.equal(h.stops.length, 0);
  h.scans[1].resolve(snapshot(service('B'))); await flush(); h.render();
  h.rows()[0].props.onStop(); h.confirmations[1].resolve(true); await flush();
  assert.equal(h.stops.length, 1); assert.deepEqual(JSON.parse(JSON.stringify(h.stops[0].input)), { pid: 42, port: 5173, startedAt: 1000 });
  h.render({ cwd: '/C', workspace: '/C' }); const calls = h.scans.length;
  h.stops[0].reject(new Error('old stop error')); await flush(); h.render();
  assert.equal(h.scans.length, calls); assert.doesNotMatch(h.text(), /old stop error/);
});

test('confirmed stop refresh supersedes pre-stop scan, preserves multiport/external risk and persistent stop errors', async () => {
  const h = harness(); h.scans[0].resolve(snapshot(service('A', { ownership: 'other' }), service('A2', { ownership: 'other', port: 5174 }))); await flush(); h.render();
  h.button('本机全部').props.onClick(); h.render();
  h.poll(); const preStop = h.scans[1];
  h.rows()[0].props.onStop(); h.rows()[0].props.onStop(); assert.equal(h.confirmations.length, 1);
  assert.match(h.confirmations[0].options.description, /当前工作区以外/);
  assert.match(h.confirmations[0].options.description, /5173、5174/); assert.match(h.confirmations[0].options.description, /强制结束/);
  h.confirmations[0].resolve(true); await flush(); h.stops[0].resolve({ ok: true }); await flush();
  assert.equal(h.scans.length, 3, 'post-stop read must not be swallowed by old pending scan');
  h.scans[2].resolve(snapshot()); await flush(); h.render(); preStop.resolve(snapshot(service())); await flush(); h.render(); assert.equal(h.rows().length, 0);
  h.poll(); h.scans[3].resolve(snapshot(service())); await flush(); h.render();
  h.rows()[0].props.onStop(); h.confirmations[1].resolve(true); await flush(); h.stops[1].reject(new Error('cannot stop')); await flush(); h.render();
  h.poll(); h.scans[4].resolve(snapshot(service())); await flush(); h.render(); assert.match(h.text(), /cannot stop/);
});

test('clipboard completions and cleanup stay scoped; missing process identity cannot stop', async () => {
  const h = harness(); h.scans[0].resolve(snapshot(service('A', { startedAt: undefined }))); await flush(); h.render();
  h.rows()[0].props.onStop(); assert.equal(h.confirmations.length, 0);
  h.rows()[0].props.onCopy(); h.render({ cwd: '/B', workspace: '/B' }); h.copies[0].reject(new Error('clipboard failure')); await flush(); h.render();
  assert.doesNotMatch(h.text(), /复制失败/); assert.equal(h.toasts.length, 0); assert.equal(h.timeouts.size, 0);
  h.scans[1].resolve(snapshot(service('B'))); await flush(); h.render(); h.rows()[0].props.onCopy(); h.copies[1].resolve(); await flush(); h.render();
  assert.equal(h.timeouts.size, 1); h.unmount(); assert.equal(h.timeouts.size, 0);
});

test('stop completing while hidden invalidates older scan and resumes a fresh visible read', async () => {
  const h = harness(); h.scans[0].resolve(snapshot(service())); await flush(); h.render();
  h.poll(); const stale = h.scans[1];
  h.rows()[0].props.onStop(); h.confirmations[0].resolve(true); await flush();
  h.visible(false); h.stops[0].resolve({ ok: true }); await flush();
  assert.equal(h.scans.length, 2, 'hidden completion never starts background discovery');
  h.visible(true); assert.equal(h.scans.length, 3, 'old pre-stop read cannot block visible refresh');
  h.scans[2].resolve(snapshot()); await flush(); h.render();
  stale.resolve(snapshot(service())); await flush(); h.render(); assert.equal(h.rows().length, 0);
});

test('a collapsed service counter uses a single slower poll and shares an in-flight read when opened', async () => {
  const h = harness(); h.toggle(false);
  assert.equal(h.scans.length, 1);
  assert.equal(h.scans[0].input.mode, 'summary');
  assert.deepEqual([...h.intervals.values()].map(timer => timer.ms), [60_000]);
  h.toggle(true);
  assert.equal(h.scans.length, 1);
  assert.deepEqual([...h.intervals.values()].map(timer => timer.ms), [2500]);
  h.unmount();
});

test('switching menus in the same workspace keeps the status and avoids repeat scans', async () => {
  const h = harness();
  h.scans[0].resolve(snapshot(service())); await flush(); h.render();
  h.toggle(false);
  h.renderClosed({ cwd: '' });
  h.renderClosed({ cwd: '/A' });
  assert.equal(h.scans.length, 1);
  assert.match(h.text(), /"count":1/);
  h.unmount();
});

test('reopening and polling retain the service list and only manual refresh signals activity', async () => {
  const h = harness();
  const refresh = () => h.button('刷新运行服务').props;
  const stable = () => {
    assert.match(h.text(), /自动刷新/);
    assert.doesNotMatch(h.text(), /正在读取运行服务|正在扫描|刚刚|秒前/);
    assert.equal(h.rows()[0].props.service.id, 'A');
  };
  h.scans[0].resolve(snapshot(service())); await flush(); h.render();
  h.toggle(false); assert.equal(h.scans.length, 1);
  h.toggle(true); assert.equal(h.scans.length, 2);
  stable(); assert.equal(refresh()['aria-busy'], false);
  h.scans[1].resolve(snapshot(service())); await flush(); h.render();
  h.poll(); stable(); assert.equal(refresh()['aria-busy'], false);
  refresh().onClick(); h.render(); stable();
  assert.equal(h.scans.length, 3, 'manual refresh joins an in-flight poll');
  assert.equal(refresh()['aria-busy'], true);
  h.scans[2].resolve(snapshot(service())); await flush(); h.render();
  stable(); assert.equal(refresh()['aria-busy'], false);
  h.unmount();
});
